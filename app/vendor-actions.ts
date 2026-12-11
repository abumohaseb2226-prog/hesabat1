'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import { ERP_CODES, postManualVendorPurchaseToLedger, postOpeningBalanceToLedger, removeAutoEntriesByReferences } from '@/lib/accounting-engine'

// =========================================================================
// 1. جلب كل الموردين مع احتساب الرصيد الصافي الحالي لكل مورد بدقة
// =========================================================================
export async function getVendors() {
  try {
    const vendors = await prisma.vendor.findMany({
      include: {
        _count: {
          select: { products: true },
        },
        transactions: {
          select: {
            type: true,
            amount: true,
            reference: true,
            description: true
          }
        },
        payments: {
          where: { type: 'OUT' },
          select: {
            amount: true,
            checkRefId: true,
            description: true
          }
        },
        checks: {
          where: { type: 'PAYABLE', status: { not: 'CANCELLED' } },
          select: {
            amount: true,
            checkNo: true
          }
        }
      },
      orderBy: { createdAt: 'desc' },
    })

    const vendorsWithBalance = vendors.map(vendor => {
      const groupedTrans = new Map<string, { type: string, amount: number, description?: string | null }>()
      vendor.transactions.forEach(t => {
        const refKey = t.reference ? `${t.type}_${t.reference}` : `single_${Math.random()}`
        if (groupedTrans.has(refKey)) {
          groupedTrans.get(refKey)!.amount += t.amount
        } else {
          groupedTrans.set(refKey, { type: t.type, amount: t.amount, description: t.description })
        }
      })

      let purchasesTotal = 0
      let returnsTotal = 0
      let transactionPayments = 0
      let refundsInTotal = 0
      let openingCreditTotal = 0
      let openingDebitTotal = 0

      groupedTrans.forEach((t, refKey) => {
        const isCashRefund = t.type === 'REFUND_IN' || 
                             t.type === 'RECEIPT' || 
                             refKey.includes('استرداد') || 
                             (t.description && t.description.includes('استرداد نقدي'));

        if (t.type === 'OPENING_CREDIT') {
          openingCreditTotal += t.amount
        } else if (t.type === 'OPENING_DEBIT') {
          openingDebitTotal += t.amount
        } else if (isCashRefund) {
          refundsInTotal += t.amount
        } else if (t.type === 'PURCHASE') {
          purchasesTotal += t.amount
        } else if (t.type === 'RETURN') {
          returnsTotal += t.amount
        } else if (t.type === 'PAYMENT' || t.type.includes('CHECK')) {
          transactionPayments += t.amount
        }
      })

      let cashPaymentsTotal = 0
      vendor.payments.forEach(p => {
        if (p.checkRefId || (p.description && p.description.includes('شيك #'))) {
          return
        }
        cashPaymentsTotal += p.amount
      })

      let additionalChecksTotal = 0
      const existingRefs = new Set(Array.from(groupedTrans.keys()))
      vendor.checks.forEach(chk => {
        const refKey = `PAYMENT_شيك #${chk.checkNo}`
        if (!existingRefs.has(refKey) && !existingRefs.has(`single_شيك #${chk.checkNo}`)) {
          additionalChecksTotal += chk.amount
        }
      })

      const totalCredits = openingCreditTotal + purchasesTotal + refundsInTotal
      const totalDebits = openingDebitTotal + returnsTotal + transactionPayments + cashPaymentsTotal + additionalChecksTotal

      const balance = Math.round((totalCredits - totalDebits) * 100) / 100

      return {
        id: vendor.id,
        name: vendor.name,
        code: vendor.code,
        phone: vendor.phone,
        phone2: vendor.phone2,
        address: vendor.address,
        notes: vendor.notes,
        source: vendor.source,
        productsCount: vendor._count.products,
        balance,
        totalPurchases: purchasesTotal,
        totalPayments: totalDebits,
        totalReturns: returnsTotal
      }
    })

    return JSON.parse(JSON.stringify(vendorsWithBalance))
  } catch (error) {
    console.error('Error fetching vendors with balance:', error)
    return []
  }
}

// ========================================
// 2. جلب مورد واحد
// ========================================
export async function getVendorById(vendorId: string) {
  try {
    const vendor = await prisma.vendor.findUnique({
      where: { id: vendorId },
      include: {
        products: {
          select: {
            id: true,
            modelNo: true,
            color: true,
            currentStock: true,
            price: true,
          },
        },
        transactions: {
          include: {
            product: true,
            user: true,
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    })
    return vendor
  } catch (error) {
    console.error('Error fetching vendor:', error)
    return null
  }
}

// ========================================
// 3. إضافة مورد جديد مع دعم الرصيد الافتتاحي المالي
// ========================================
export async function addVendor(data: {
  name: string
  phone?: string
  phone2?: string
  code?: string
  address?: string
  notes?: string
  initialBalance?: number
  initialBalanceType?: 'CREDIT' | 'DEBIT'
}) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.image) {
      return { success: false, error: 'غير مصرح' }
    }

    let code = data.code?.trim()
    if (!code) {
      const lastVendor = await prisma.vendor.findFirst({
        orderBy: { createdAt: 'desc' },
      })
      const lastNumber = lastVendor?.code ? parseInt(lastVendor.code.replace('V', '')) : 0
      code = `V${String(lastNumber + 1).padStart(4, '0')}`
    }

    const initBal = Number(data.initialBalance) || 0
    const isCredit = data.initialBalanceType !== 'DEBIT'

    const vendor = await prisma.$transaction(async (tx) => {
      const createdVendor = await tx.vendor.create({
        data: {
          name: data.name.trim(),
          code,
          phone: data.phone?.trim() || null,
          phone2: data.phone2?.trim() || null,
          address: data.address?.trim() || null,
          notes: data.notes?.trim() || null,
        },
      })

      if (initBal > 0) {
        const openingDate = new Date('2020-01-01T00:00:00.000Z')
        const openingTransaction = await tx.vendorTransaction.create({
          data: {
            vendorId: createdVendor.id,
            type: isCredit ? 'OPENING_CREDIT' : 'OPENING_DEBIT',
            amount: initBal,
            reference: 'رصيد افتتاحي',
            description: isCredit
              ? `رصيد افتتاحي سابق للمورد (دائن - له علينا)`
              : `رصيد افتتاحي سابق للمورد (مدين - عليه لنا)`,
            userId: session.user.image as string,
            createdAt: openingDate
          }
        })

        await postOpeningBalanceToLedger(tx, {
          reference: `OPEN-VENDOR-${openingTransaction.id}`,
          sourceId: openingTransaction.id,
          description: `رصيد افتتاحي للمورد: ${createdVendor.name}`,
          accountCode: isCredit ? ERP_CODES.VENDORS : ERP_CODES.VENDOR_ADVANCES,
          accountName: `مورد: ${createdVendor.name}`,
          accountType: 'VENDOR',
          accountId: createdVendor.id,
          amount: initBal,
          balanceType: isCredit ? 'CREDIT' : 'DEBIT',
          date: openingDate,
          userId: session.user.image as string,
        })
      }

      return createdVendor
    })

    return { success: true, vendor }
  } catch (error: any) {
    console.error('Error adding vendor:', error)
    return { success: false, error: error.message }
  }
}

// ========================================
// 4. تحديث مورد
// ========================================
export async function updateVendor(vendorId: string, data: any) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.image) {
      return { success: false, error: 'غير مصرح' }
    }

    const vendor = await prisma.vendor.update({
      where: { id: vendorId },
      data,
    })

    return { success: true, vendor }
  } catch (error: any) {
    console.error('Error updating vendor:', error)
    return { success: false, error: error.message }
  }
}

// ========================================
// 5. حذف مورد
// ========================================
export async function deleteVendor(vendorId: string) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.image) {
      return { success: false, error: 'غير مصرح' }
    }

    const productsCount = await prisma.product.count({
      where: { vendorId },
    })

    if (productsCount > 0) {
      return { success: false, error: 'لا يمكن حذف مورد لديه منتجات مرتبطة' }
    }

    await prisma.vendor.delete({
      where: { id: vendorId },
    })

    return { success: true }
  } catch (error: any) {
    console.error('Error deleting vendor:', error)
    return { success: false, error: error.message }
  }
}

// ========================================
// 6. تسجيل حركة مورد (استلام بضاعة)
// ========================================
export async function recordVendorPurchase(data: {
  vendorId: string
  productId?: string
  quantity?: number
  amount: number
  description?: string
  reference?: string
  warehouseId?: string
}, userId: string) {
  try {
    const amount = Math.abs(Number(data.amount) || 0)
    if (!data.vendorId || amount <= 0 || !userId) {
      return { success: false, error: 'بيانات فاتورة الشراء غير مكتملة' }
    }

    const transaction = await prisma.$transaction(async (tx) => {
      const vendor = await tx.vendor.findUnique({ where: { id: data.vendorId } })
      if (!vendor) throw new Error('المورد غير موجود')

      const createdTransaction = await tx.vendorTransaction.create({
        data: {
          vendorId: data.vendorId,
          productId: data.productId,
          quantity: data.quantity,
          amount,
          description: data.description,
          reference: data.reference,
          type: 'PURCHASE',
          userId,
        },
      })

      if (data.productId && Number(data.quantity) > 0) {
        const quantity = Number(data.quantity)
        await tx.product.update({
          where: { id: data.productId },
          data: {
            stockQty: { increment: quantity },
            currentStock: { increment: quantity },
          },
        })

        const warehouse = data.warehouseId
          ? await tx.warehouse.findUnique({ where: { id: data.warehouseId } })
          : await tx.warehouse.findFirst({ where: { isDefault: true } })
        if (warehouse) {
          await tx.warehouseStock.upsert({
            where: {
              warehouseId_productId: {
                warehouseId: warehouse.id,
                productId: data.productId,
              },
            },
            update: { quantity: { increment: quantity } },
            create: {
              warehouseId: warehouse.id,
              productId: data.productId,
              quantity,
            },
          })
        }
      }

      await postManualVendorPurchaseToLedger(tx, {
        transactionId: createdTransaction.id,
        vendorId: vendor.id,
        vendorName: vendor.name,
        amount,
        description: data.description || data.reference || null,
        date: createdTransaction.createdAt,
        userId,
      })

      return createdTransaction
    })

    revalidatePath('/admin/vendors')
    revalidatePath(`/admin/vendors/${data.vendorId}`)
    revalidatePath('/admin/products')
    revalidatePath('/admin/warehouses')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/reports/financial')
    return { success: true, transaction }
  } catch (error: any) {
    console.error('Error recording purchase:', error)
    return { success: false, error: error.message }
  }
}


// ========================================
// 7. حساب رصيد المورد
// ========================================
export async function getVendorBalance(vendorId: string) {
  try {
    const transactions = await prisma.vendorTransaction.findMany({
      where: { vendorId },
    })

    let credit = 0
    let debit = 0

    transactions.forEach(t => {
      const isCashRefund = t.type === 'REFUND_IN' || 
                           t.type === 'RECEIPT' || 
                           (t.reference && t.reference.includes('استرداد')) ||
                           (t.description && t.description.includes('استرداد نقدي'));

      if (t.type === 'OPENING_CREDIT' || isCashRefund || t.type === 'PURCHASE') {
        credit += t.amount
      } else if (t.type === 'OPENING_DEBIT' || t.type === 'PAYMENT' || t.type === 'RETURN') {
        debit += t.amount
      }
    })

    const balance = credit - debit

    return {
      success: true,
      balance,
      credit,
      debit,
      transactionsCount: transactions.length,
    }
  } catch (error: any) {
    console.error('Error calculating balance:', error)
    return { success: false, error: error.message }
  }
}

// =========================================================================
// 8. جلب كشف حساب المورد (دفتر الأستاذ)
// =========================================================================
export async function getVendorLedger(vendorId: string) {
  try {
    const vendor = await prisma.vendor.findUnique({
      where: { id: vendorId },
    })

    if (!vendor) {
      return { success: false, error: 'المورد غير موجود' }
    }

    const productsCount = await prisma.product.count({
      where: {
        OR: [
          { vendorId: vendor.id },
          { vendor: vendor.name },
        ],
      },
    })

    // حركات المورد المالية
    const transactions = await prisma.vendorTransaction.findMany({
      where: { vendorId },
      include: {
        product: true,
        user: true,
      },
      orderBy: { createdAt: 'asc' },
    })

    const checks = await prisma.check.findMany({
      where: { vendorId },
      include: {
        user: true,
        collectedBank: true,
        collectedSafe: true,
      },
      orderBy: { issueDate: 'asc' },
    })

    const payments = await prisma.payment.findMany({
      where: { 
        vendorId,
        type: 'OUT',
      },
      include: {
        safe: true,
        user: true,
      },
      orderBy: { createdAt: 'asc' },
    })

    const ledger: any[] = []

    transactions.forEach(t => {
      const isCashRefundFromVendor = t.type === 'REFUND_IN' || 
                                     t.type === 'RECEIPT' || 
                                     (t.reference && t.reference.includes('استرداد')) ||
                                     (t.description && t.description.includes('استرداد نقدي'));

      if (t.type === 'OPENING_CREDIT') {
        ledger.push({
          id: t.id,
          type: 'OPENING_BALANCE',
          date: t.createdAt,
          reference: t.reference || 'رصيد افتتاحي',
          description: t.description || 'رصيد افتتاحي سابق للمورد (دائن - له علينا)',
          debit: 0,
          credit: t.amount,
          quantity: null,
          user: t.user?.name || 'مدير النظام',
          isFromProducts: false,
          isOpeningBalance: true,
        })
      } else if (t.type === 'OPENING_DEBIT') {
        ledger.push({
          id: t.id,
          type: 'OPENING_BALANCE',
          date: t.createdAt,
          reference: t.reference || 'رصيد افتتاحي',
          description: t.description || 'رصيد افتتاحي سابق للمورد (مدين - عليه لنا)',
          debit: t.amount,
          credit: 0,
          quantity: null,
          user: t.user?.name || 'مدير النظام',
          isFromProducts: false,
          isOpeningBalance: true,
        })
      } else if (isCashRefundFromVendor) {
        ledger.push({
          id: t.id,
          type: 'REFUND_IN',
          date: t.createdAt,
          reference: t.reference || 'سند استرداد نقدي',
          description: t.description || 'استرداد نقدي من المورد (وارد للخزينة)',
          debit: 0,
          credit: t.amount,
          quantity: null,
          user: t.user?.name || 'غير معروف',
          isFromProducts: false,
        })
      } else if (t.type === 'PURCHASE') {
        ledger.push({
          id: t.id,
          type: 'PURCHASE',
          date: t.createdAt,
          reference: t.reference,
          description: t.description,
          debit: 0,
          credit: t.amount,
          quantity: t.quantity,
          user: t.user?.name || 'غير معروف',
          isFromProducts: false,
        })
      } else if (t.type === 'RETURN') {
        ledger.push({
          id: t.id,
          type: 'RETURN',
          date: t.createdAt,
          reference: t.reference,
          description: t.description,
          debit: t.amount,
          credit: 0,
          quantity: t.quantity,
          user: t.user?.name || 'غير معروف',
          isFromProducts: false,
        })
      } else if (t.type === 'PAYMENT' || t.type.includes('CHECK')) {
        ledger.push({
          id: t.id,
          type: 'PAYMENT',
          date: t.createdAt,
          reference: t.reference,
          description: t.description,
          debit: t.amount,
          credit: 0,
          quantity: null,
          user: t.user?.name || 'غير معروف',
          safe: null,
          isFromProducts: false,
        })
      }
    })

    // إضافة الشيكات
    const existingReferences = new Set(ledger.map(l => l.reference))

    checks.forEach(chk => {
      const checkRefText = `شيك #${chk.checkNo}`
      if (!existingReferences.has(checkRefText) && !existingReferences.has(chk.checkNo)) {
        const isPayable = chk.type === 'PAYABLE'
        const statusArabic = chk.status === 'COLLECTED' 
          ? 'تم التحصيل بالبنك' 
          : chk.status === 'BOUNCED' 
          ? 'مرتد ومرفوض' 
          : 'تحت الصرف بالمحفظة'

        ledger.push({
          id: chk.id,
          type: 'PAYMENT',
          date: chk.issueDate,
          reference: checkRefText,
          description: `${isPayable ? 'إصدار شيك دفع' : 'شيك قبض'} #${chk.checkNo} مسحوب على بنك ${chk.drawnBank} (استحقاق: ${new Date(chk.dueDate).toLocaleDateString('ar-EG')}) [${statusArabic}]`,
          debit: isPayable ? chk.amount : 0,
          credit: isPayable ? 0 : chk.amount,
          quantity: null,
          user: chk.user?.name || 'غير معروف',
          safe: chk.collectedBank ? chk.collectedBank.bankName : (chk.collectedSafe?.name || 'شيك بنكي'),
          isFromProducts: false,
          isCheck: true,
          checkStatus: chk.status
        })
      }
    })

    // إضافة سندات الصرف النقدية
    payments.forEach(p => {
      if (p.checkRefId || (p.description && p.description.includes('شيك #'))) {
        return
      }
      ledger.push({
        id: p.id,
        type: 'PAYMENT',
        date: p.createdAt,
        reference: `سند دفع #${p.receiptNo}`,
        description: p.description || 'دفع للمورد',
        debit: p.amount,
        credit: 0,
        quantity: null,
        user: p.user?.name || 'غير معروف',
        safe: p.safe?.name || 'غير محدد',
        isFromProducts: false,
      })
    })

    // ترتيب السطور تاريخياً
    ledger.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())

    // حساب الرصيد التراكمي الدقيق (دائن - مدين)
    let runningBalance = 0
    const ledgerWithBalance = ledger.map(t => {
      runningBalance += (Number(t.credit || 0) - Number(t.debit || 0))
      return { ...t, balance: runningBalance }
    })

    const totalPurchases = ledger
      .filter(t => t.type === 'PURCHASE')
      .reduce((sum, t) => sum + (Number(t.credit) || 0), 0)

    const totalReturns = ledger
      .filter(t => t.type === 'RETURN')
      .reduce((sum, t) => sum + (Number(t.debit) || 0), 0)

    const totalPayments = ledger
      .filter(t => t.type === 'PAYMENT')
      .reduce((sum, t) => sum + (Number(t.debit) || 0), 0)

    const summary = {
      totalPurchasesFromProducts: 0,
      totalPurchasesFromInvoices: totalPurchases,
      totalPurchases,
      totalReturns,
      totalPayments,
      currentBalance: runningBalance,
      productsCount,
    }

    return {
      success: true,
      data: {
        vendor,
        ledger: JSON.parse(JSON.stringify(ledgerWithBalance)),
        summary,
      },
    }
  } catch (error: any) {
    console.error('Error in getVendorLedger:', error)
    return { success: false, error: error.message }
  }
}

// ========================================
// 9. البحث عن الموردين
// ========================================
export async function searchVendors(query: string) {
  try {
    const vendors = await prisma.vendor.findMany({
      where: {
        OR: [
          { name: { contains: query, mode: 'insensitive' } },
          { code: { contains: query, mode: 'insensitive' } },
          { phone: { contains: query, mode: 'insensitive' } },
        ],
      },
      take: 10,
    })
    return vendors
  } catch (error) {
    console.error('Error searching vendors:', error)
    return []
  }
}

// ========================================
// 10. حساب إجمالي مشتريات المورد من المنتجات
// ========================================
export async function getVendorPurchasesFromProducts(vendorId: string) {
  try {
    const products = await prisma.product.findMany({
      where: { vendorId },
      select: {
        id: true,
        modelNo: true,
        color: true,
        stockQty: true,
        cost: true,
      },
    })

    let totalAmount = 0
    const productsList = products.map(p => {
      const amount = p.stockQty * p.cost
      totalAmount += amount
      return {
        id: p.id,
        modelNo: p.modelNo,
        color: p.color,
        quantity: p.stockQty,
        cost: p.cost,
        total: amount,
      }
    })

    return {
      success: true,
      data: {
        products: productsList,
        totalAmount,
        productsCount: products.length,
      },
    }
  } catch (error: any) {
    console.error('Error in getVendorPurchasesFromProducts:', error)
    return { success: false, error: error.message }
  }
}

// ========================================
// 11. تسجيل فاتورة شراء للمورد (يدوي)
// ========================================
export async function recordVendorInvoice(data: {
  vendorId: string
  invoiceNo: string
  amount: number
  date?: string
  notes?: string
}, userId: string) {
  try {
    const amount = Math.abs(Number(data.amount) || 0)
    if (!data.vendorId || !data.invoiceNo || amount <= 0 || !userId) {
      return { success: false, error: 'بيانات فاتورة الشراء غير مكتملة' }
    }

    const transaction = await prisma.$transaction(async (tx) => {
      const vendor = await tx.vendor.findUnique({ where: { id: data.vendorId } })
      if (!vendor) throw new Error('المورد غير موجود')

      const invoiceDate = data.date ? new Date(data.date) : new Date()
      const description = data.notes || `فاتورة شراء رقم ${data.invoiceNo}`
      const createdTransaction = await tx.vendorTransaction.create({
        data: {
          vendorId: data.vendorId,
          amount,
          description,
          reference: data.invoiceNo,
          type: 'PURCHASE',
          userId,
          createdAt: invoiceDate,
        },
      })

      await postManualVendorPurchaseToLedger(tx, {
        transactionId: createdTransaction.id,
        vendorId: vendor.id,
        vendorName: vendor.name,
        amount,
        description,
        date: invoiceDate,
        userId,
      })

      return createdTransaction
    })

    revalidatePath('/admin/vendors')
    revalidatePath(`/admin/vendors/${data.vendorId}`)
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/reports/financial')
    return { success: true, transaction }
  } catch (error: any) {
    console.error('Error recording invoice:', error)
    return { success: false, error: error.message }
  }
}


// =========================================================================
// 12. تقرير أداء الموردين (ترتيب الأكثر مبيعاً مع تحليل أصناف كل مورد)
// =========================================================================
export async function getVendorsPerformanceReport(startDateStr?: string, endDateStr?: string) {
  try {
    const dateFilter: any = {}
    if (startDateStr) dateFilter.gte = new Date(startDateStr + 'T00:00:00')
    if (endDateStr) dateFilter.lte = new Date(endDateStr + 'T23:59:59.999')

    const vendors = await prisma.vendor.findMany({
      select: { id: true, name: true, code: true, phone: true }
    })

    const orderItems = await prisma.orderItem.findMany({
      where: Object.keys(dateFilter).length > 0 ? {
        order: { createdAt: dateFilter }
      } : undefined,
      select: {
        quantity: true,
        price: true,
        product: {
          select: {
            id: true,
            modelNo: true,
            color: true,
            description: true,
            vendor: true,
            vendorId: true,
            currentStock: true,
            cost: true,
            price: true
          }
        },
        returnItems: {
          select: { quantity: true, refundAmount: true }
        }
      }
    })

    const vendorById = new Map<string, any>()
    const vendorByName = new Map<string, any>()

    vendors.forEach(v => {
      const vData = {
        id: v.id,
        name: v.name,
        code: v.code,
        phone: v.phone,
        totalPiecesSold: 0,
        totalRevenue: 0,
        productsMap: new Map<string, any>()
      }
      vendorById.set(v.id, vData)
      vendorByName.set(v.name.trim().toLowerCase(), vData)
    })

    orderItems.forEach(oi => {
      if (!oi.product) return

      const p = oi.product
      const returnedQty = oi.returnItems.reduce((sum, ri) => sum + (ri.quantity || 0), 0)
      const returnedRefund = oi.returnItems.reduce((sum, ri) => sum + (ri.refundAmount || 0), 0)

      const netQty = (oi.quantity || 0) - returnedQty
      const netRevenue = ((oi.price || 0) * (oi.quantity || 0)) - returnedRefund

      if (netQty <= 0 && netRevenue <= 0) return

      let targetVendor: any = null
      if (p.vendorId && vendorById.has(p.vendorId)) {
        targetVendor = vendorById.get(p.vendorId)
      } else if (p.vendor && vendorByName.has(p.vendor.trim().toLowerCase())) {
        targetVendor = vendorByName.get(p.vendor.trim().toLowerCase())
      } else if (p.vendor && p.vendor.trim() !== '') {
        const cleanName = p.vendor.trim().toLowerCase()
        if (!vendorByName.has(cleanName)) {
          const newV = {
            id: `temp-${cleanName}`,
            name: p.vendor.trim(),
            code: 'NEW',
            phone: null,
            totalPiecesSold: 0,
            totalRevenue: 0,
            productsMap: new Map<string, any>()
          }
          vendorByName.set(cleanName, newV)
        }
        targetVendor = vendorByName.get(cleanName)
      }

      if (targetVendor) {
        targetVendor.totalPiecesSold += netQty
        targetVendor.totalRevenue += netRevenue

        const prodKey = p.id
        if (!targetVendor.productsMap.has(prodKey)) {
          targetVendor.productsMap.set(prodKey, {
            id: p.id,
            modelNo: p.modelNo,
            color: p.color,
            description: p.description || '',
            currentStock: p.currentStock || 0,
            price: p.price || oi.price,
            cost: p.cost || 0,
            soldQty: 0,
            revenue: 0
          })
        }

        const prodStats = targetVendor.productsMap.get(prodKey)
        prodStats.soldQty += netQty
        prodStats.revenue += netRevenue
      }
    })

    const allUniqueVendors = Array.from(new Set([...vendorById.values(), ...vendorByName.values()]))

    const sortedVendors = allUniqueVendors
      .filter(v => v.totalPiecesSold > 0 || v.totalRevenue > 0)
      .map(v => {
        const productsList = Array.from(v.productsMap.values())
          .sort((a: any, b: any) => b.soldQty - a.soldQty || b.revenue - a.revenue)

        return {
          id: v.id,
          name: v.name,
          code: v.code,
          phone: v.phone,
          totalPiecesSold: v.totalPiecesSold,
          totalRevenue: Math.round(v.totalRevenue * 100) / 100,
          modelsCount: productsList.length,
          topProducts: productsList
        }
      })
      .sort((a, b) => b.totalPiecesSold - a.totalPiecesSold || b.totalRevenue - a.totalRevenue)

    return {
      success: true,
      data: JSON.parse(JSON.stringify(sortedVendors))
    }
  } catch (error: any) {
    console.error('Error in getVendorsPerformanceReport:', error)
    return { success: false, error: error.message || 'فشل جلب تقرير أداء الموردين' }
  }
}

// =========================================================================
// 13. حذف الرصيد الافتتاحي السابق للمورد (مُصدّرة بـ export)
// =========================================================================
export async function deleteVendorOpeningBalance(transactionId: string) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.image) {
      return { success: false, error: 'غير مصرح' }
    }

    const trans = await prisma.vendorTransaction.findUnique({
      where: { id: transactionId }
    })

    if (!trans) {
      return { success: false, error: 'حركة الرصيد الافتتاحي غير موجودة' }
    }

    await prisma.$transaction(async (tx) => {
      await removeAutoEntriesByReferences(tx, [`OPEN-VENDOR-${transactionId}`])
      await tx.vendorTransaction.delete({ where: { id: transactionId } })
    })

    revalidatePath('/admin/vendors')
    revalidatePath(`/admin/vendors/${trans.vendorId}`)
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')

    return { success: true, message: 'تم حذف الرصيد الافتتاحي للمورد وتصفيره بنجاح' }
  } catch (error: any) {
    console.error('Error deleting vendor opening balance:', error)
    return { success: false, error: error.message || 'فشل حذف الرصيد الافتتاحي' }
  }
}

// =========================================================================
// 14. تعديل الرصيد الافتتاحي السابق للمورد (مُصدّرة بـ export)
// =========================================================================
export async function updateVendorOpeningBalance(payload: {
  transactionId: string
  amount: number
  type: 'OPENING_CREDIT' | 'OPENING_DEBIT'
  description?: string
}) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.image) {
      return { success: false, error: 'غير مصرح' }
    }

    const numAmt = Math.abs(Number(payload.amount))
    if (isNaN(numAmt) || numAmt <= 0) {
      return { success: false, error: 'المبلغ يجب أن يكون أكبر من صفر' }
    }

    const isCredit = payload.type === 'OPENING_CREDIT'

    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.vendorTransaction.findUnique({
        where: { id: payload.transactionId },
        include: { vendor: true },
      })
      if (!existing) throw new Error('حركة الرصيد الافتتاحي غير موجودة')

      const description = payload.description || (isCredit
        ? `رصيد افتتاحي سابق للمورد (دائن - له علينا)`
        : `رصيد افتتاحي سابق للمورد (مدين - عليه لنا)`)

      const updatedTransaction = await tx.vendorTransaction.update({
        where: { id: payload.transactionId },
        data: {
          type: payload.type,
          amount: numAmt,
          description,
        },
      })

      await removeAutoEntriesByReferences(tx, [`OPEN-VENDOR-${payload.transactionId}`])
      await postOpeningBalanceToLedger(tx, {
        reference: `OPEN-VENDOR-${payload.transactionId}`,
        sourceId: payload.transactionId,
        description: `رصيد افتتاحي للمورد: ${existing.vendor.name}`,
        accountCode: isCredit ? ERP_CODES.VENDORS : ERP_CODES.VENDOR_ADVANCES,
        accountName: `مورد: ${existing.vendor.name}`,
        accountType: 'VENDOR',
        accountId: existing.vendorId,
        amount: numAmt,
        balanceType: isCredit ? 'CREDIT' : 'DEBIT',
        date: existing.createdAt,
        userId: session.user.image as string,
      })

      return updatedTransaction
    })

    revalidatePath('/admin/vendors')
    revalidatePath(`/admin/vendors/${updated.vendorId}`)
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')

    return { success: true, message: 'تم تعديل الرصيد الافتتاحي للمورد بنجاح' }
  } catch (error: any) {
    console.error('Error updating vendor opening balance:', error)
    return { success: false, error: error.message || 'فشل تعديل الرصيد الافتتاحي' }
  }
}

