'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import {
  postSalesReturnToLedger,
  createAutoJournalEntry,
  ensureStandardChartAccounts,
  ERP_CODES,
} from '@/lib/accounting-engine'

async function checkAuthUser() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.image) {
    throw new Error('يرجى تسجيل الدخول أولاً')
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.image as string },
  })

  if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT', 'EMPLOYEE'].includes(user.role)) {
    throw new Error('غير مصرح لك بالقيام بهذه العملية')
  }

  return user
}

export async function getCustomerOrdersForReturn(customerId: string, searchNo: string = '') {
  try {
    await checkAuthUser()

    if (!customerId) return { success: true, orders: [] }

    const whereClause: any = {
      customerId: customerId,
    }

    if (searchNo.trim()) {
      const parsedNo = parseInt(searchNo.trim(), 10)
      if (!isNaN(parsedNo)) {
        whereClause.orderNo = parsedNo
      }
    }

    const orders = await prisma.order.findMany({
      where: whereClause,
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                modelNo: true,
                color: true,
                price: true,
                cost: true,
                currentStock: true,
                description: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    })

    const formattedOrders = orders.map((ord) => ({
      id: ord.id,
      orderNo: ord.orderNo,
      date: ord.createdAt.toISOString().split('T')[0],
      totalAmount: ord.totalAmount,
      deposit: ord.deposit,
      items: ord.items.map((it) => ({
        orderItemId: it.id,
        productId: it.productId,
        modelNo: it.product.modelNo,
        color: it.product.color,
        description: it.product.description || '',
        price: it.price,
        cost: it.product.cost || 0,
        quantity: it.quantity,
        maxQuantity: it.quantity,
        discountPercent: it.discountPercent || 0,
      })),
    }))

    return { success: true, orders: formattedOrders }
  } catch (error: any) {
    console.error('Error fetching customer orders for return:', error)
    return { success: false, error: error.message, orders: [] }
  }
}

export async function createUnifiedReturnOrder(payload: {
  customerId: string
  originalOrderId?: string | null
  warehouseId?: string | null
  returnType: 'FULL' | 'PARTIAL' | 'EXCHANGE'
  refundMethod: 'CASH' | 'CREDIT'
  safeId?: string | null
  reason?: string
  notes?: string
  returnItems: {
    productId: string
    orderItemId?: string | null
    quantity: number
    unitPrice: number
  }[]
  exchangeItems?: {
    productId: string
    quantity: number
    price: number
  }[]
}) {
  try {
    const user = await checkAuthUser()

    if (!payload.customerId) {
      return { success: false, error: 'يرجى تحديد العميل أولاً' }
    }

    if (!payload.returnItems || payload.returnItems.length === 0) {
      return { success: false, error: 'يجب إضافة صنف واحد على الأقل للمرتجع' }
    }

    const customer = await prisma.customer.findUnique({
      where: { id: payload.customerId },
    })
    if (!customer) return { success: false, error: 'العميل غير موجود' }

    let safeObj: any = null
    if (payload.safeId) {
      safeObj = await prisma.safe.findUnique({ where: { id: payload.safeId } })
    }

    const totalRefund = payload.returnItems.reduce((sum, it) => sum + it.quantity * it.unitPrice, 0)
    const totalExchange = (payload.exchangeItems || []).reduce((sum, it) => sum + it.quantity * it.price, 0)
    const exchangeDiff = totalExchange - totalRefund

    if (payload.refundMethod === 'CASH' && !payload.safeId && payload.returnType !== 'EXCHANGE') {
      return { success: false, error: 'يرجى اختيار الخزنة للصرف النقدي' }
    }

    const allProductIds = Array.from(
      new Set([
        ...payload.returnItems.map((i) => i.productId),
        ...(payload.exchangeItems || []).map((i) => i.productId),
      ])
    )
    const productsInDb = await prisma.product.findMany({
      where: { id: { in: allProductIds } },
      select: { id: true, cost: true },
    })
    const costMap = new Map<string, number>()
    productsInDb.forEach((p) => costMap.set(p.id, p.cost || 0))

    const totalCogsReturned = payload.returnItems.reduce(
      (sum, it) => sum + (costMap.get(it.productId) || 0) * it.quantity,
      0
    )
    const totalCogsExchanged = (payload.exchangeItems || []).reduce(
      (sum, it) => sum + (costMap.get(it.productId) || 0) * it.quantity,
      0
    )

    const result = await prisma.$transaction(async (tx) => {
      let targetWhId = payload.warehouseId || null
      if (!targetWhId) {
        const defWh = await tx.warehouse.findFirst({ where: { isDefault: true } })
        targetWhId = defWh?.id || null
      }

      let targetOrderId = payload.originalOrderId
      if (!targetOrderId) {
        const lastOrder = await tx.order.findFirst({
          where: { customerId: customer.id },
          orderBy: { createdAt: 'desc' },
        })

        if (lastOrder) {
          targetOrderId = lastOrder.id
        } else {
          const dummyOrder = await tx.order.create({
            data: {
              userId: user.id,
              customerId: customer.id,
              warehouseId: targetWhId,
              totalAmount: 0,
              deposit: 0,
              notes: 'أوردر مرجعي لمرتجع مبيعات حر',
            },
          })
          targetOrderId = dummyOrder.id
        }
      }

      const newReturn = await tx.returnOrder.create({
        data: {
          originalOrderId: targetOrderId,
          type: payload.returnType,
          reason: payload.reason || '',
          notes: payload.notes || '',
          totalRefund: payload.returnType === 'EXCHANGE' ? 0 : totalRefund,
          depositRefunded: 0,
          exchangeAmount: payload.returnType === 'EXCHANGE' ? exchangeDiff : 0,
          refundMethod: payload.returnType === 'EXCHANGE' ? 'CREDIT' : payload.refundMethod,
          safeId: payload.refundMethod === 'CASH' ? payload.safeId : null,
          warehouseId: targetWhId,
          userId: user.id,
          status: 'COMPLETED',
        },
      })

      for (const it of payload.returnItems) {
        let resolvedOrderItemId = it.orderItemId
        if (!resolvedOrderItemId) {
          const existingOi = await tx.orderItem.findFirst({
            where: { orderId: targetOrderId, productId: it.productId },
          })
          if (existingOi) {
            resolvedOrderItemId = existingOi.id
          } else {
            const dummyOi = await tx.orderItem.create({
              data: {
                orderId: targetOrderId,
                productId: it.productId,
                quantity: it.quantity,
                price: it.unitPrice,
              },
            })
            resolvedOrderItemId = dummyOi.id
          }
        }

        await tx.returnItem.create({
          data: {
            returnOrderId: newReturn.id,
            orderItemId: resolvedOrderItemId,
            productId: it.productId,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
            refundAmount: it.quantity * it.unitPrice,
          },
        })

        await tx.product.update({
          where: { id: it.productId },
          data: { currentStock: { increment: it.quantity } },
        })

        if (targetWhId) {
          await tx.warehouseStock.upsert({
            where: { warehouseId_productId: { warehouseId: targetWhId, productId: it.productId } },
            update: { quantity: { increment: it.quantity } },
            create: { warehouseId: targetWhId, productId: it.productId, quantity: it.quantity },
          })
        }
      }

      if (payload.returnType === 'EXCHANGE' && payload.exchangeItems && payload.exchangeItems.length > 0) {
        for (const exIt of payload.exchangeItems) {
          await tx.product.update({
            where: { id: exIt.productId },
            data: { currentStock: { decrement: exIt.quantity } },
          })

          if (targetWhId) {
            await tx.warehouseStock.upsert({
              where: { warehouseId_productId: { warehouseId: targetWhId, productId: exIt.productId } },
              update: { quantity: { decrement: exIt.quantity } },
              create: { warehouseId: targetWhId, productId: exIt.productId, quantity: -exIt.quantity },
            })
          }
        }
      }

      const returnDate = new Date()

      if (payload.refundMethod === 'CASH' && payload.safeId && totalRefund > 0 && payload.returnType !== 'EXCHANGE') {
        await tx.payment.create({
          data: {
            type: 'OUT',
            amount: totalRefund,
            currency: 'EGP',
            safeId: payload.safeId,
            customerId: customer.id,
            userId: user.id,
            description: `استرداد نقدي لمرتجع مبيعات #${newReturn.returnNo} للعميل: ${customer.name}`,
          },
        })
      }

      if (payload.returnType === 'EXCHANGE' && payload.safeId && Math.abs(exchangeDiff) > 0) {
        if (exchangeDiff > 0) {
          await tx.payment.create({
            data: {
              type: 'IN',
              amount: exchangeDiff,
              currency: 'EGP',
              safeId: payload.safeId,
              customerId: customer.id,
              userId: user.id,
              description: `تحصيل فرق سعر استبدال لمرتجع #${newReturn.returnNo} من العميل: ${customer.name}`,
            },
          })
        } else if (exchangeDiff < 0) {
          await tx.payment.create({
            data: {
              type: 'OUT',
              amount: Math.abs(exchangeDiff),
              currency: 'EGP',
              safeId: payload.safeId,
              customerId: customer.id,
              userId: user.id,
              description: `صرف فرق سعر استبدال لمرتجع #${newReturn.returnNo} للعميل: ${customer.name}`,
            },
          })
        }
      }

      // 1. ترحيل المرتجع نفسه
      await postSalesReturnToLedger(tx, {
        returnNo: newReturn.returnNo,
        returnId: newReturn.id,
        customerId: customer.id,
        customerName: customer.name,
        refundAmount: totalRefund,
        isCash: payload.returnType !== 'EXCHANGE' && payload.refundMethod === 'CASH',
        safeId: payload.returnType !== 'EXCHANGE' && payload.refundMethod === 'CASH' ? payload.safeId : null,
        safeName: safeObj?.name,
        cogsAmount: Math.max(0, totalCogsReturned),
        date: returnDate,
        userId: user.id,
      })

      // 2. في حالة الاستبدال: ترحيل الأصناف البديلة المباعة وتسوية فرق الخزنة
      if (payload.returnType === 'EXCHANGE' && totalExchange > 0) {
        await ensureStandardChartAccounts(tx)
        await createAutoJournalEntry(tx, {
          date: returnDate,
          description: `صرف أصناف بديلة لاستبدال #${newReturn.returnNo} للعميل: ${customer.name}`,
          reference: `EXCH-${newReturn.returnNo}`,
          sourceType: 'SALES_RETURN',
          sourceId: newReturn.id,
          userId: user.id,
          lines: [
            {
              accountCode: ERP_CODES.CUSTOMERS,
              accountName: `عميل: ${customer.name}`,
              accountType: 'CUSTOMER',
              accountId: customer.id,
              debit: totalExchange,
              credit: 0,
              notes: `مبيعات استبدال #${newReturn.returnNo}`,
            },
            {
              accountCode: ERP_CODES.SALES_SHOWROOM,
              accountName: 'مبيعات المعرض والجملة',
              accountType: 'REVENUE',
              debit: 0,
              credit: totalExchange,
              notes: `إيراد استبدال #${newReturn.returnNo}`,
            },
          ],
        })

        if (totalCogsExchanged > 0) {
          await createAutoJournalEntry(tx, {
            date: returnDate,
            description: `تكلفة البضاعة البديلة لاستبدال #${newReturn.returnNo}`,
            reference: `COGS-EXCH-${newReturn.returnNo}`,
            sourceType: 'SALES_RETURN',
            sourceId: newReturn.id,
            userId: user.id,
            lines: [
              { accountCode: ERP_CODES.COGS, accountName: 'تكلفة البضاعة المباعة (COGS)', accountType: 'EXPENSE', debit: totalCogsExchanged, credit: 0 },
              { accountCode: ERP_CODES.INVENTORY_FINISHED, accountName: 'مخزون الإنتاج التام والبضائع', accountType: 'CHART_ACCOUNT', debit: 0, credit: totalCogsExchanged },
            ],
          })
        }

        if (payload.safeId && Math.abs(exchangeDiff) > 0) {
          const absDiff = Math.abs(exchangeDiff)
          await createAutoJournalEntry(tx, {
            date: returnDate,
            description: `تسوية فرق نقدي لاستبدال #${newReturn.returnNo}`,
            reference: `EXCH-PAY-${newReturn.returnNo}`,
            sourceType: 'SALES_RETURN',
            sourceId: newReturn.id,
            userId: user.id,
            lines:
              exchangeDiff > 0
                ? [
                    { accountCode: ERP_CODES.SAFE_MAIN, accountName: `خزنة: ${safeObj?.name || 'الخزنة'}`, accountType: 'SAFE', accountId: payload.safeId, debit: absDiff, credit: 0 },
                    { accountCode: ERP_CODES.CUSTOMERS, accountName: `عميل: ${customer.name}`, accountType: 'CUSTOMER', accountId: customer.id, debit: 0, credit: absDiff },
                  ]
                : [
                    { accountCode: ERP_CODES.CUSTOMERS, accountName: `عميل: ${customer.name}`, accountType: 'CUSTOMER', accountId: customer.id, debit: absDiff, credit: 0 },
                    { accountCode: ERP_CODES.SAFE_MAIN, accountName: `خزنة: ${safeObj?.name || 'الخزنة'}`, accountType: 'SAFE', accountId: payload.safeId, debit: 0, credit: absDiff },
                  ],
          })
        }
      }

      return newReturn
    })

    revalidatePath('/admin/returns')
    revalidatePath('/orders/list')
    revalidatePath('/orders/return')
    revalidatePath('/admin/products')
    revalidatePath('/admin/warehouses')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath(`/admin/reports/customer/${customer.id}`)

    return {
      success: true,
      returnNo: result.returnNo,
      returnId: result.id,
      message: `تم بنجاح تسجيل المرتجع رقم #${result.returnNo} وتحديث المخزون ودفتر الأستاذ العام.`,
    }
  } catch (error: any) {
    console.error('Error creating unified return order:', error)
    return { success: false, error: error.message || 'فشل حفظ المرتجع' }
  }
}