'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import { postInventoryAuditToLedger } from '@/lib/accounting-engine'

interface AuditItemInput {
  productId: string
  actualStock: number
}

export async function searchProductsForAudit(query: string) {
  try {
    if (!query || query.trim().length === 0) return []
    const q = query.trim()

    const products = await prisma.product.findMany({
      where: {
        OR: [
          { modelNo: { contains: q, mode: 'insensitive' } },
          { color: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        modelNo: true,
        color: true,
        description: true,
        currentStock: true,
        cost: true,
        warehouseStocks: {
          select: {
            warehouseId: true,
            quantity: true,
          },
        },
      },
      take: 25,
    })

    return JSON.parse(JSON.stringify(products))
  } catch (error) {
    console.error('Error searching products for audit:', error)
    return []
  }
}

export async function saveInventoryAudit(payload: {
  title?: string
  notes?: string
  warehouseId?: string
  items: AuditItemInput[]
}) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.image) {
      return { success: false, error: 'يرجى تسجيل الدخول أولاً' }
    }

    if (!payload.items || payload.items.length === 0) {
      return { success: false, error: 'لا توجد أصناف في وثيقة الجرد' }
    }

    const isAllWarehouses = !payload.warehouseId || payload.warehouseId === 'ALL'
    const targetWhId = isAllWarehouses ? null : payload.warehouseId

    const productIds = payload.items.map((i) => i.productId)

    const products = await prisma.product.findMany({
      where: { id: { in: productIds } },
      select: {
        id: true,
        currentStock: true,
        cost: true,
        warehouseStocks: targetWhId
          ? {
              where: { warehouseId: targetWhId },
              select: { quantity: true },
            }
          : false,
      },
    })

    const productMap = new Map<string, { systemStock: number; cost: number }>()
    products.forEach((p: any) => {
      let sysStock = p.currentStock
      if (targetWhId && p.warehouseStocks && p.warehouseStocks.length > 0) {
        sysStock = p.warehouseStocks[0].quantity || 0
      } else if (targetWhId) {
        sysStock = 0
      }
      productMap.set(p.id, { systemStock: sysStock, cost: p.cost })
    })

    const audit = await prisma.$transaction(async (tx) => {
      const newAudit = await tx.inventoryAudit.create({
        data: {
          title: payload.title || (isAllWarehouses ? 'جرد شامل (كل المخازن)' : 'جرد فرعي'),
          notes: payload.notes || '',
          warehouseId: targetWhId,
          userId: session.user.image as string,
          status: 'PENDING',
        },
      })

      for (const item of payload.items) {
        const prodData = productMap.get(item.productId) || { systemStock: 0, cost: 0 }
        const sysStock = prodData.systemStock
        const actStock = Number(item.actualStock) || 0
        const diff = actStock - sysStock

        await tx.inventoryAuditItem.create({
          data: {
            auditId: newAudit.id,
            productId: item.productId,
            systemStock: sysStock,
            actualStock: actStock,
            difference: diff,
            costAtAudit: prodData.cost,
          },
        })
      }

      return newAudit
    })

    revalidatePath('/admin/inventory-audits')
    revalidatePath('/admin/warehouses')

    return {
      success: true,
      auditNo: audit.auditNo,
      message: `تم حفظ الجرد رقم #${audit.auditNo} بنجاح دون المساس بالمخزون الحالي`,
    }
  } catch (error: any) {
    console.error('Error saving inventory audit:', error)
    return { success: false, error: error.message || 'حدث خطأ أثناء حفظ الجرد' }
  }
}

export async function getInventoryAudits() {
  try {
    const audits = await prisma.inventoryAudit.findMany({
      include: {
        user: { select: { id: true, name: true, role: true } },
        warehouse: { select: { id: true, name: true, code: true } },
        _count: { select: { items: true } },
      },
      orderBy: { createdAt: 'desc' },
    })

    return { success: true, audits: JSON.parse(JSON.stringify(audits)) }
  } catch (error: any) {
    console.error('Error fetching inventory audits:', error)
    return { success: false, error: error.message }
  }
}

export async function getInventoryAuditDetails(auditId: string) {
  try {
    const audit = await prisma.inventoryAudit.findUnique({
      where: { id: auditId },
      include: {
        user: { select: { id: true, name: true, role: true } },
        warehouse: { select: { id: true, name: true, code: true } },
        items: {
          include: {
            product: {
              select: {
                id: true,
                modelNo: true,
                color: true,
                currentStock: true,
                cost: true,
                price: true,
                warehouseStocks: true,
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    })

    if (!audit) return { success: false, error: 'وثيقة الجرد غير موجودة' }

    return { success: true, audit: JSON.parse(JSON.stringify(audit)) }
  } catch (error: any) {
    console.error('Error fetching audit details:', error)
    return { success: false, error: error.message }
  }
}

export async function updateInventoryAuditItems(auditId: string, items: { id: string; actualStock: number }[]) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.image) return { success: false, error: 'غير مصرح' }

    const user = await prisma.user.findUnique({ where: { id: session.user.image as string } })
    if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
      return { success: false, error: 'صلاحية تعديل وثيقة الجرد قاصرة على المدير والمحاسب فقط' }
    }

    const audit = await prisma.inventoryAudit.findUnique({
      where: { id: auditId },
      include: { items: true },
    })

    if (!audit) return { success: false, error: 'وثيقة الجرد غير موجودة' }
    if (audit.status === 'RECONCILED') {
      return { success: false, error: 'لا يمكن تعديل جرد تمت تسويته واعتماده بالفعل' }
    }

    await prisma.$transaction(async (tx) => {
      for (const it of items) {
        const existingItem = audit.items.find((i) => i.id === it.id)
        if (existingItem) {
          const actStock = Number(it.actualStock) || 0
          const diff = actStock - existingItem.systemStock
          await tx.inventoryAuditItem.update({
            where: { id: it.id },
            data: {
              actualStock: actStock,
              difference: diff,
            },
          })
        }
      }
    })

    revalidatePath('/admin/inventory-audits')
    return { success: true, message: 'تم حفظ تعديلات كشف الجرد بنجاح' }
  } catch (error: any) {
    console.error('Error updating audit items:', error)
    return { success: false, error: error.message || 'فشل تحديث كشف الجرد' }
  }
}

export async function reconcileInventoryAudit(auditId: string) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.image) return { success: false, error: 'غير مصرح' }

    const user = await prisma.user.findUnique({ where: { id: session.user.image as string } })
    if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
      return { success: false, error: 'صلاحية تسوية الجرد قاصرة على المدير والمحاسب فقط' }
    }

    const audit = await prisma.inventoryAudit.findUnique({
      where: { id: auditId },
      include: {
        warehouse: { select: { name: true } },
        items: {
          include: {
            product: { select: { currentStock: true, cost: true } },
          },
        },
      },
    })

    if (!audit) return { success: false, error: 'وثيقة الجرد غير موجودة' }
    if (audit.status === 'RECONCILED') {
      return { success: false, error: 'تمت تسوية هذا الجرد مسبقاً بالفعل' }
    }

    const isSpecificWarehouse = Boolean(audit.warehouseId)

    await prisma.$transaction(async (tx) => {
      let netCostDiff = 0

      for (const item of audit.items) {
        const unitCost = item.costAtAudit || item.product?.cost || 0
        let delta = 0

        if (isSpecificWarehouse && audit.warehouseId) {
          const currentWhStock = await tx.warehouseStock.findUnique({
            where: {
              warehouseId_productId: {
                warehouseId: audit.warehouseId,
                productId: item.productId,
              },
            },
          })

          const oldQtyInThisWh = currentWhStock?.quantity || 0
          delta = item.actualStock - oldQtyInThisWh

          await tx.warehouseStock.upsert({
            where: {
              warehouseId_productId: {
                warehouseId: audit.warehouseId,
                productId: item.productId,
              },
            },
            update: {
              quantity: item.actualStock,
            },
            create: {
              warehouseId: audit.warehouseId,
              productId: item.productId,
              quantity: item.actualStock,
            },
          })

          await tx.product.update({
            where: { id: item.productId },
            data: {
              currentStock: { increment: delta },
            },
          })
        } else {
          const oldQty = item.product?.currentStock || 0
          delta = item.actualStock - oldQty

          await tx.product.update({
            where: { id: item.productId },
            data: {
              currentStock: item.actualStock,
            },
          })
        }

        netCostDiff += delta * unitCost
      }

      const reconciledAt = new Date()

      await tx.inventoryAudit.update({
        where: { id: auditId },
        data: {
          status: 'RECONCILED',
          reconciledAt,
        },
      })

      // ترحيل قيد تسوية الجرد (زيادة / عجز مخزون) إلى دفتر الأستاذ العام
      if (Math.abs(netCostDiff) > 0.01) {
        await postInventoryAuditToLedger(tx, {
          auditId: audit.id,
          auditNo: audit.auditNo,
          warehouseName: audit.warehouse?.name || 'جرد شامل (كل المخازن)',
          netCostDiff,
          date: reconciledAt,
          userId: user.id,
        })
      }
    })

    revalidatePath('/admin/products')
    revalidatePath('/admin/inventory-audits')
    revalidatePath('/admin/warehouses')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return {
      success: true,
      message: `تم بنجاح اعتماد الجرد رقم #${audit.auditNo} وتعديل رصيد المخزن وترحيل قيد التسوية لـ ${audit.items.length} صنف`,
    }
  } catch (error: any) {
    console.error('Error reconciling audit:', error)
    return { success: false, error: error.message || 'فشل تسوية الجرد' }
  }
}