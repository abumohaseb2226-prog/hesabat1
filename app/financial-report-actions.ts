'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import {
  ensureStandardChartAccounts,
  postPurchaseInvoiceToLedger,
  postSalesOrderToLedger,
  postSalesReturnToLedger,
  postPaymentToLedger,
  postFixedAssetToLedger,
  postCheckActionToLedger,
  postOtherAccountToLedger,
  postInventoryAuditToLedger,
} from '@/lib/accounting-engine'

async function checkAccountingAuth() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.image) {
    throw new Error('يرجى تسجيل الدخول أولاً')
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.image as string },
  })

  if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
    throw new Error('التقارير المحاسبية والقوائم المالية قاصرة على المحاسبين والإدارة فقط')
  }

  return user
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

// =========================================================================
// 1. مزامنة وترحيل العمليات التاريخية السابقة إلى دفتر الأستاذ (ERP Backfill)
// =========================================================================
export async function syncHistoricalLedgerFromOperations() {
  try {
    const user = await checkAccountingAuth()
    const defaultUserId = user.id

    let stats = {
      purchases: 0,
      orders: 0,
      returns: 0,
      payments: 0,
      assets: 0,
      checks: 0,
      loans: 0,
      audits: 0,
    }

    await prisma.$transaction(async (tx) => {
      await ensureStandardChartAccounts(tx)
    })

    // 1. المشتريات ومرتجعات المشتريات
    const purchases = await prisma.purchaseInvoice.findMany({
      include: { vendor: { select: { name: true } }, safe: { select: { name: true } } },
      orderBy: { date: 'asc' },
    })
    for (const pur of purchases) {
      const exists = await prisma.journalEntry.findFirst({ where: { reference: `PUR-${pur.invoiceNo}` } })
      if (!exists && pur.totalAmount > 0) {
        await prisma.$transaction(async (tx) => {
          await postPurchaseInvoiceToLedger(tx, {
            invoiceNo: pur.invoiceNo,
            invoiceId: pur.id,
            invoiceType: (pur.invoiceType === 'RETURN' ? 'RETURN' : 'PURCHASE'),
            vendorId: pur.vendorId,
            vendorName: pur.vendor?.name || 'مورد',
            totalAmount: pur.totalAmount,
            isCash: pur.paymentStatus === 'CASH',
            safeId: pur.safeId,
            safeName: pur.safe?.name,
            date: pur.date || pur.createdAt,
            userId: pur.userId || defaultUserId,
          })
        })
        stats.purchases++
      }
    }

    // 2. أوردرات المبيعات (العادية والبازار)
    const orders = await prisma.order.findMany({
      include: {
        customer: { select: { name: true, source: true } },
        safe: { select: { name: true } },
        items: { include: { product: { select: { cost: true } } } },
      },
      orderBy: { createdAt: 'asc' },
    })
    for (const ord of orders) {
      const exists = await prisma.journalEntry.findFirst({ where: { reference: `ORD-${ord.orderNo}` } })
      if (!exists && ord.totalAmount !== 0) {
        const cogsAmount = ord.items.reduce(
          (s, it) => s + (it.product?.cost || 0) * Math.max(0, it.quantity || 0),
          0
        )
        const isBazaar = ord.customer?.name === 'البازار' || ord.customer?.source === 'BAZAAR' || (ord.notes || '').includes('بازار')

        await prisma.$transaction(async (tx) => {
          await postSalesOrderToLedger(tx, {
            orderId: ord.id,
            orderNo: ord.orderNo,
            customerId: ord.customerId,
            customerName: ord.customer?.name || 'عميل',
            totalAmount: ord.totalAmount,
            discountAmount: ord.discount || 0,
            depositPaid: ord.deposit || 0,
            safeId: ord.safeId,
            safeName: ord.safe?.name,
            cogsAmount,
            isBazaar,
            date: ord.createdAt,
            userId: ord.userId || defaultUserId,
          })
        })
        stats.orders++
      }
    }

    // 3. مرتجعات المبيعات
    const returns = await prisma.returnOrder.findMany({
      where: { status: { not: 'CANCELLED' } },
      include: {
        originalOrder: { include: { customer: { select: { name: true } } } },
        safe: { select: { name: true } },
        items: { include: { product: { select: { cost: true } } } },
      },
      orderBy: { createdAt: 'asc' },
    })
    for (const ret of returns) {
      const exists = await prisma.journalEntry.findFirst({ where: { reference: `RET-${ret.returnNo}` } })
      if (!exists && ret.totalRefund > 0) {
        const cogsAmount = ret.items.reduce((s, it) => s + (it.product?.cost || 0) * (it.quantity || 0), 0)
        await prisma.$transaction(async (tx) => {
          await postSalesReturnToLedger(tx, {
            returnNo: ret.returnNo,
            returnId: ret.id,
            customerId: ret.originalOrder.customerId,
            customerName: ret.originalOrder.customer?.name || 'عميل',
            refundAmount: ret.totalRefund,
            isCash: ret.refundMethod === 'CASH',
            safeId: ret.safeId,
            safeName: ret.safe?.name,
            cogsAmount,
            date: ret.date || ret.createdAt,
            userId: ret.userId || defaultUserId,
          })
        })
        stats.returns++
      }
    }

    // 4. السندات النقدية المستقلة والمصروفات
    const payments = await prisma.payment.findMany({
      where: {
        safeId: { not: null },
        checkRefId: null,
        NOT: [
          { description: { contains: 'أوردر' } },
          { description: { contains: 'فاتورة مشتريات' } },
          { description: { contains: 'مرتجع مبيعات' } },
          { description: { contains: 'أصل ثابت' } },
          { description: { contains: 'شراء أصل' } },
          { description: { contains: 'سلفة/قرض' } },
          { description: { contains: 'رد سداد' } },
          { description: { contains: 'قيد #' } },
        ],
      },
      include: {
        customer: { select: { name: true } },
        vendor: { select: { name: true } },
        safe: { select: { name: true } },
        targetSafe: { select: { name: true } },
      },
      orderBy: { createdAt: 'asc' },
    })
    for (const pay of payments) {
      const exists = await prisma.journalEntry.findFirst({ where: { reference: `PAY-${pay.receiptNo}` } })
      if (!exists && pay.safeId && pay.amount > 0) {
        let partyType: 'CUSTOMER' | 'VENDOR' | 'EMPLOYEE' | 'EXPENSE' = 'EXPENSE'
        let partyName = ''

        if (pay.customerId) {
          partyType = 'CUSTOMER'
          partyName = pay.customer?.name || 'عميل'
        } else if (pay.vendorId) {
          partyType = 'VENDOR'
          partyName = pay.vendor?.name || 'مورد'
        } else if (pay.description && (pay.description.includes('سلفة') || pay.description.includes('راتب') || pay.description.includes('موظف'))) {
          partyType = 'EMPLOYEE'
          partyName = 'موظف'
        }

        await prisma.$transaction(async (tx) => {
          await postPaymentToLedger(tx, {
            receiptNo: pay.receiptNo,
            paymentId: pay.id,
            type: (pay.type === 'PAYMENT_COLLECTION' ? 'IN' : pay.type) as 'IN' | 'OUT' | 'TRANSFER',
            partyType,
            partyId: pay.customerId || pay.vendorId || null,
            partyName,
            amount: pay.amount,
            currency: pay.currency,
            safeId: pay.safeId!,
            safeName: pay.safe?.name || 'الخزنة',
            targetSafeId: pay.targetSafeId,
            targetSafeName: pay.targetSafe?.name,
            description: pay.description,
            date: pay.createdAt,
            userId: pay.userId || defaultUserId,
          })
        })
        stats.payments++
      }
    }

    // 5. الأصول الثابتة
    const assets = await prisma.fixedAsset.findMany({
      include: {
        safe: { select: { name: true } },
        bankAccount: { select: { bankName: true } },
        creditorAccount: { select: { name: true } },
        vendor: { select: { name: true } },
      },
    })
    for (const ast of assets) {
      const exists = await prisma.journalEntry.findFirst({ where: { reference: `AST-${ast.assetCode}` } })
      if (!exists && ast.purchaseCost > 0) {
        const targetId = ast.safeId || ast.bankAccountId || ast.creditorAccountId || ast.vendorId || ''
        const targetName = ast.safe?.name || ast.bankAccount?.bankName || ast.creditorAccount?.name || ast.vendor?.name || ''
        if (targetId) {
          await prisma.$transaction(async (tx) => {
            await postFixedAssetToLedger(tx, {
              assetId: ast.id,
              assetCode: ast.assetCode,
              assetName: ast.name,
              category: ast.category,
              cost: ast.purchaseCost,
              paymentMethod: ast.paymentMethod as any,
              paymentTargetId: targetId,
              paymentTargetName: targetName,
              date: ast.purchaseDate,
              userId: ast.userId || defaultUserId,
            })
          })
          stats.assets++
        }
      }
    }

    // 6. الشيكات
    const checks = await prisma.check.findMany({
      include: {
        customer: { select: { name: true } },
        vendor: { select: { name: true } },
        collectedBank: { select: { bankName: true } },
        collectedSafe: { select: { name: true } },
      },
    })
    for (const chk of checks) {
      const suffix = chk.id.slice(-4)
      const createRef = `CHK-NEW-${chk.checkNo}-${suffix}`
      const hasCreate = await prisma.journalEntry.findFirst({ where: { reference: createRef } })
      const partyName = chk.customer?.name || chk.vendor?.name || 'طرف'
      const partyId = chk.customerId || chk.vendorId || ''

      if (!hasCreate && partyId) {
        await prisma.$transaction(async (tx) => {
          await postCheckActionToLedger(tx, {
            action: 'CREATE',
            checkId: chk.id,
            checkNo: chk.checkNo,
            checkType: chk.type as 'RECEIVABLE' | 'PAYABLE',
            amount: chk.amount,
            partyType: chk.partyType as 'CUSTOMER' | 'VENDOR',
            partyId,
            partyName,
            date: chk.issueDate,
            userId: chk.userId || defaultUserId,
          })
        })
        stats.checks++
      }

      if (chk.status === 'COLLECTED' && (chk.collectedBankId || chk.collectedSafeId)) {
        const colRef = `CHK-COL-${chk.checkNo}-${suffix}`
        const hasCol = await prisma.journalEntry.findFirst({ where: { reference: colRef } })
        if (!hasCol) {
          await prisma.$transaction(async (tx) => {
            await postCheckActionToLedger(tx, {
              action: 'COLLECT',
              checkId: chk.id,
              checkNo: chk.checkNo,
              checkType: chk.type as 'RECEIVABLE' | 'PAYABLE',
              amount: chk.amount,
              partyType: chk.partyType as 'CUSTOMER' | 'VENDOR',
              partyId,
              partyName,
              destinationType: chk.collectedBankId ? 'BANK' : 'SAFE',
              destinationId: chk.collectedBankId || chk.collectedSafeId || '',
              destinationName: chk.collectedBank?.bankName || chk.collectedSafe?.name || '',
              date: chk.collectedDate || chk.updatedAt,
              userId: chk.userId || defaultUserId,
            })
          })
        }
      }
    }

    // 7. القروض والشركاء والدائنين
    const accTrans = await prisma.accountTransaction.findMany({
      where: { type: { in: ['LOAN_IN', 'LOAN_OUT', 'DIRECT_VENDOR_SETTLEMENT'] } },
      include: {
        account: true,
        safe: { select: { name: true } },
        bankAccount: { select: { bankName: true } },
        vendor: { select: { name: true } },
      },
    })
    for (const t of accTrans) {
      const ref =
        t.type === 'LOAN_IN'
          ? `ACC-IN-${t.id.slice(-6)}`
          : t.type === 'LOAN_OUT'
          ? `ACC-OUT-${t.id.slice(-6)}`
          : `ACC-VND-${t.id.slice(-6)}`
      const exists = await prisma.journalEntry.findFirst({ where: { reference: ref } })
      if (!exists) {
        await prisma.$transaction(async (tx) => {
          await postOtherAccountToLedger(tx, {
            action: t.type === 'DIRECT_VENDOR_SETTLEMENT' ? 'DIRECT_VENDOR' : (t.type as any),
            accountId: t.accountId,
            accountName: t.account.name,
            accountCategory: t.account.type as any,
            amount: t.amount,
            channelType: t.bankAccountId ? 'BANK' : 'SAFE',
            channelId: t.bankAccountId || t.safeId || undefined,
            channelName: t.bankAccount?.bankName || t.safe?.name || '',
            vendorId: t.vendorId || undefined,
            vendorName: t.vendor?.name || '',
            reference: ref,
            description: t.description || t.account.name,
            date: t.transactionDate,
            userId: t.userId || defaultUserId,
          })
        })
        stats.loans++
      }
    }

    // 8. تسويات الجرد المعتمدة
    const audits = await prisma.inventoryAudit.findMany({
      where: { status: 'RECONCILED' },
      include: { warehouse: { select: { name: true } }, items: true },
    })
    for (const aud of audits) {
      const exists = await prisma.journalEntry.findFirst({ where: { reference: `AUD-${aud.auditNo}` } })
      if (!exists) {
        const netCostDiff = aud.items.reduce((s, it) => s + it.difference * (it.costAtAudit || 0), 0)
        if (Math.abs(netCostDiff) > 0.01) {
          await prisma.$transaction(async (tx) => {
            await postInventoryAuditToLedger(tx, {
              auditId: aud.id,
              auditNo: aud.auditNo,
              warehouseName: aud.warehouse?.name || 'جرد شامل',
              netCostDiff,
              date: aud.reconciledAt || aud.updatedAt,
              userId: aud.userId || defaultUserId,
            })
          })
          stats.audits++
        }
      }
    }

    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    const totalMigrated =
      stats.purchases + stats.orders + stats.returns + stats.payments + stats.assets + stats.checks + stats.loans + stats.audits

    return {
      success: true,
      stats,
      message:
        totalMigrated > 0
          ? `تم بنجاح ترحيل ${totalMigrated} عملية تاريخية إلى دفتر الأستاذ العام (مبيعات: ${stats.orders} | مشتريات: ${stats.purchases} | سندات: ${stats.payments} | مرتجعات: ${stats.returns} | أصول: ${stats.assets} | شيكات: ${stats.checks} | قروض: ${stats.loans} | جرد: ${stats.audits})`
          : 'جميع العمليات التاريخية مرحلة بالفعل ومتطابقة 100% مع دفتر الأستاذ العام ✅',
    }
  } catch (error: any) {
    console.error('Error backfilling historical ledger:', error)
    return { success: false, error: error.message || 'فشل ترحيل العمليات التاريخية' }
  }
}

// =========================================================================
// 2. ميزان المراجعة بالمجاميع والأرصدة (Trial Balance)
// =========================================================================
export async function getTrialBalance(startDateStr?: string, endDateStr?: string, costCenterId?: string) {
  try {
    await checkAccountingAuth()

    const now = new Date()
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0]
    const today = now.toISOString().split('T')[0]

    const startStr = startDateStr || firstDay
    const endStr = endDateStr || today

    const startDate = new Date(startStr + 'T00:00:00')
    const endDate = new Date(endStr + 'T23:59:59.999')

    const accounts = await prisma.chartAccount.findMany({
      where: { isGroup: false, isActive: true },
      orderBy: { code: 'asc' },
    })

    const openingWhere: any = {
      chartAccountId: { not: null },
      entry: { status: 'POSTED', date: { lt: startDate } },
    }
    const periodWhere: any = {
      chartAccountId: { not: null },
      entry: { status: 'POSTED', date: { gte: startDate, lte: endDate } },
    }
    if (costCenterId && costCenterId !== 'ALL') {
      openingWhere.costCenterId = costCenterId
      periodWhere.costCenterId = costCenterId
    }

    const [openingSums, periodSums] = await Promise.all([
      prisma.journalEntryLine.groupBy({
        by: ['chartAccountId'],
        where: openingWhere,
        _sum: { debit: true, credit: true },
      }),
      prisma.journalEntryLine.groupBy({
        by: ['chartAccountId'],
        where: periodWhere,
        _sum: { debit: true, credit: true },
      }),
    ])

    const openingMap = new Map<string, { debit: number; credit: number }>()
    openingSums.forEach((r) => {
      if (r.chartAccountId) openingMap.set(r.chartAccountId, { debit: Number(r._sum.debit) || 0, credit: Number(r._sum.credit) || 0 })
    })

    const periodMap = new Map<string, { debit: number; credit: number }>()
    periodSums.forEach((r) => {
      if (r.chartAccountId) periodMap.set(r.chartAccountId, { debit: Number(r._sum.debit) || 0, credit: Number(r._sum.credit) || 0 })
    })

    let totalOpeningDebit = 0
    let totalOpeningCredit = 0
    let totalPeriodDebit = 0
    let totalPeriodCredit = 0
    let totalClosingDebit = 0
    let totalClosingCredit = 0

    const rows = accounts
      .map((acc) => {
        const op = openingMap.get(acc.id) || { debit: 0, credit: 0 }
        const pr = periodMap.get(acc.id) || { debit: 0, credit: 0 }

        const opNet = round2(op.debit - op.credit)
        const openingDebit = opNet > 0 ? opNet : 0
        const openingCredit = opNet < 0 ? Math.abs(opNet) : 0

        const periodDebit = round2(pr.debit)
        const periodCredit = round2(pr.credit)

        const closingNet = round2(opNet + periodDebit - periodCredit)
        const closingDebit = closingNet > 0 ? closingNet : 0
        const closingCredit = closingNet < 0 ? Math.abs(closingNet) : 0

        totalOpeningDebit = round2(totalOpeningDebit + openingDebit)
        totalOpeningCredit = round2(totalOpeningCredit + openingCredit)
        totalPeriodDebit = round2(totalPeriodDebit + periodDebit)
        totalPeriodCredit = round2(totalPeriodCredit + periodCredit)
        totalClosingDebit = round2(totalClosingDebit + closingDebit)
        totalClosingCredit = round2(totalClosingCredit + closingCredit)

        return {
          id: acc.id,
          code: acc.code,
          name: acc.name,
          category: acc.category,
          type: acc.type,
          openingDebit,
          openingCredit,
          periodDebit,
          periodCredit,
          closingDebit,
          closingCredit,
          hasActivity: openingDebit > 0 || openingCredit > 0 || periodDebit > 0 || periodCredit > 0,
        }
      })
      .filter((r) => r.hasActivity)

    const isBalanced =
      Math.abs(totalClosingDebit - totalClosingCredit) < 0.05 &&
      Math.abs(totalPeriodDebit - totalPeriodCredit) < 0.05

    return {
      success: true,
      data: {
        dateRange: { start: startStr, end: endStr },
        rows,
        totals: {
          openingDebit: totalOpeningDebit,
          openingCredit: totalOpeningCredit,
          periodDebit: totalPeriodDebit,
          periodCredit: totalPeriodCredit,
          closingDebit: totalClosingDebit,
          closingCredit: totalClosingCredit,
          isBalanced,
          difference: round2(totalClosingDebit - totalClosingCredit),
        },
      },
    }
  } catch (error: any) {
    console.error('Error generating trial balance:', error)
    return { success: false, error: error.message || 'فشل توليد ميزان المراجعة' }
  }
}

// =========================================================================
// 3. دفتر الأستاذ العام (كشف حساب تفصيلي لأي حساب في الشجرة)
// =========================================================================
export async function getGeneralLedgerStatement(
  chartAccountId: string,
  startDateStr?: string,
  endDateStr?: string,
  costCenterId?: string
) {
  try {
    await checkAccountingAuth()

    const account = await prisma.chartAccount.findUnique({ where: { id: chartAccountId } })
    if (!account) return { success: false, error: 'الحساب غير موجود' }

    const now = new Date()
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0]
    const today = now.toISOString().split('T')[0]

    const startStr = startDateStr || firstDay
    const endStr = endDateStr || today

    const startDate = new Date(startStr + 'T00:00:00')
    const endDate = new Date(endStr + 'T23:59:59.999')

    const ccFilter = costCenterId && costCenterId !== 'ALL' ? { costCenterId } : {}

    const openingAgg = await prisma.journalEntryLine.aggregate({
      where: {
        chartAccountId,
        ...ccFilter,
        entry: { status: 'POSTED', date: { lt: startDate } },
      },
      _sum: { debit: true, credit: true },
    })

    const opDebit = Number(openingAgg._sum.debit) || 0
    const opCredit = Number(openingAgg._sum.credit) || 0
    const openingBalance = round2(account.type === 'DEBIT' ? opDebit - opCredit : opCredit - opDebit)

    const lines = await prisma.journalEntryLine.findMany({
      where: {
        chartAccountId,
        ...ccFilter,
        entry: { status: 'POSTED', date: { gte: startDate, lte: endDate } },
      },
      include: {
        entry: { select: { id: true, entryNo: true, date: true, description: true, reference: true, sourceType: true } },
        costCenter: { select: { name: true } },
      },
      orderBy: [{ entry: { date: 'asc' } }, { entry: { entryNo: 'asc' } }],
    })

    let runningBalance = openingBalance
    let totalDebit = 0
    let totalCredit = 0

    const movements = lines.map((l) => {
      const d = round2(l.debit)
      const c = round2(l.credit)
      totalDebit = round2(totalDebit + d)
      totalCredit = round2(totalCredit + c)
      runningBalance = round2(runningBalance + (account.type === 'DEBIT' ? d - c : c - d))

      return {
        id: l.id,
        entryNo: l.entry.entryNo,
        date: l.entry.date,
        reference: l.entry.reference || '-',
        sourceType: l.entry.sourceType,
        description: l.notes || l.entry.description,
        accountName: l.accountName,
        costCenterName: l.costCenter?.name || '-',
        debit: d,
        credit: c,
        balance: runningBalance,
      }
    })

    return {
      success: true,
      data: {
        account: { id: account.id, code: account.code, name: account.name, type: account.type, category: account.category },
        dateRange: { start: startStr, end: endStr },
        openingBalance,
        totalDebit,
        totalCredit,
        closingBalance: runningBalance,
        movements,
      },
    }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل جلب كشف حساب الأستاذ' }
  }
}

// =========================================================================
// 4. قائمة الدخل والأرباح والخسائر (100% من دفتر الأستاذ العام)
// =========================================================================
export async function getIncomeStatement(startDateStr?: string, endDateStr?: string, costCenterId?: string) {
  try {
    await checkAccountingAuth()

    const now = new Date()
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0]
    const today = now.toISOString().split('T')[0]

    const startStr = startDateStr || firstDay
    const endStr = endDateStr || today

    const startDate = new Date(startStr + 'T00:00:00')
    const endDate = new Date(endStr + 'T23:59:59.999')

    const glWhere: any = {
      chartAccountId: { not: null },
      entry: {
        status: 'POSTED',
        sourceType: { not: 'CLOSING' },
        date: { gte: startDate, lte: endDate },
      },
    }
    if (costCenterId && costCenterId !== 'ALL') glWhere.costCenterId = costCenterId

    const [accounts, glSums, ordersCount] = await Promise.all([
      prisma.chartAccount.findMany({
        where: { category: { in: ['REVENUE', 'EXPENSE'] }, isGroup: false },
        orderBy: { code: 'asc' },
      }),
      prisma.journalEntryLine.groupBy({
        by: ['chartAccountId'],
        where: glWhere,
        _sum: { debit: true, credit: true },
      }),
      prisma.order.count({ where: { createdAt: { gte: startDate, lte: endDate } } }),
    ])

    const sumMap = new Map<string, { debit: number; credit: number }>()
    glSums.forEach((s) => {
      if (s.chartAccountId) sumMap.set(s.chartAccountId, { debit: Number(s._sum.debit) || 0, credit: Number(s._sum.credit) || 0 })
    })

    let grossSalesRevenue = 0
    let showroomSales = 0
    let bazaarSales = 0
    let totalReturnsRevenue = 0
    let totalDiscountsAllowed = 0
    let otherRevenues = 0

    let grossCOGS = 0
    let purchaseDiscounts = 0
    let inventoryShortage = 0

    const expenseBreakdown: { id: string; code: string; name: string; amount: number }[] = []
    let totalSalariesExpenses = 0
    let totalOperatingExpenses = 0

    accounts.forEach((acc) => {
      const s = sumMap.get(acc.id) || { debit: 0, credit: 0 }
      const netVal = round2(acc.type === 'CREDIT' ? s.credit - s.debit : s.debit - s.credit)

      if (acc.code.startsWith('41')) {
        grossSalesRevenue = round2(grossSalesRevenue + netVal)
        if (acc.code === '410102') bazaarSales = round2(bazaarSales + netVal)
        else showroomSales = round2(showroomSales + netVal)
      } else if (acc.code === '420101') {
        totalReturnsRevenue = round2(totalReturnsRevenue + netVal)
      } else if (acc.code === '420102') {
        totalDiscountsAllowed = round2(totalDiscountsAllowed + netVal)
      } else if (acc.code.startsWith('42')) {
        totalReturnsRevenue = round2(totalReturnsRevenue + netVal)
      } else if (acc.code.startsWith('43')) {
        otherRevenues = round2(otherRevenues + netVal)
      } else if (acc.code === '510101') {
        grossCOGS = round2(grossCOGS + netVal)
      } else if (acc.code === '510102') {
        purchaseDiscounts = round2(purchaseDiscounts + netVal)
      } else if (acc.code === '510103') {
        inventoryShortage = round2(inventoryShortage + netVal)
      } else if (acc.code.startsWith('52') || acc.code.startsWith('5')) {
        if (Math.abs(netVal) > 0.001) {
          expenseBreakdown.push({ id: acc.id, code: acc.code, name: acc.name, amount: netVal })
        }
        if (acc.code === '520101') {
          totalSalariesExpenses = round2(totalSalariesExpenses + netVal)
        } else {
          totalOperatingExpenses = round2(totalOperatingExpenses + netVal)
        }
      }
    })

    const netSalesRevenue = round2(grossSalesRevenue - totalReturnsRevenue - totalDiscountsAllowed)
    const netCOGS = round2(grossCOGS - purchaseDiscounts + inventoryShortage)
    const grossProfit = round2(netSalesRevenue - netCOGS)
    const grossProfitMargin = netSalesRevenue > 0 ? round2((grossProfit / netSalesRevenue) * 100) : 0

    const totalExpenses = round2(totalOperatingExpenses + totalSalariesExpenses)
    const netProfit = round2(grossProfit + otherRevenues - totalExpenses)
    const netProfitMargin = netSalesRevenue > 0 ? round2((netProfit / netSalesRevenue) * 100) : 0

    return {
      success: true,
      data: {
        dateRange: { start: startStr, end: endStr },
        sales: {
          grossSalesRevenue,
          showroomSales,
          bazaarSales,
          totalReturnsRevenue,
          totalDiscountsAllowed,
          otherRevenues,
          netSalesRevenue,
          ordersCount,
        },
        cogs: {
          grossCOGS,
          totalDiscountsReceived: purchaseDiscounts,
          inventoryShortage,
          netCOGS,
        },
        profitability: {
          grossProfit,
          grossProfitMargin,
          totalOperatingExpenses,
          totalSalariesExpenses,
          totalExpenses,
          netProfit,
          netProfitMargin,
        },
        expenseBreakdown,
      },
    }
  } catch (error: any) {
    console.error('Error generating income statement:', error)
    return { success: false, error: error.message || 'فشل توليد قائمة الدخل' }
  }
}

// =========================================================================
// 5. قائمة المركز المالي (Balance Sheet) في أي تاريخ محدد 100% من دفتر الأستاذ
// =========================================================================
export async function getBalanceSheet(asOfDateStr?: string) {
  try {
    await checkAccountingAuth()

    const asOfStr = asOfDateStr || new Date().toISOString().split('T')[0]
    const asOfDate = new Date(asOfStr + 'T23:59:59.999')

    const [accounts, glSums] = await Promise.all([
      prisma.chartAccount.findMany({
        where: { isGroup: false, isActive: true },
        orderBy: { code: 'asc' },
      }),
      prisma.journalEntryLine.groupBy({
        by: ['chartAccountId'],
        where: {
          chartAccountId: { not: null },
          entry: { status: 'POSTED', date: { lte: asOfDate } },
        },
        _sum: { debit: true, credit: true },
      }),
    ])

    const sumMap = new Map<string, { debit: number; credit: number }>()
    glSums.forEach((s) => {
      if (s.chartAccountId) sumMap.set(s.chartAccountId, { debit: Number(s._sum.debit) || 0, credit: Number(s._sum.credit) || 0 })
    })

    const currentAssetsList: { id: string; code: string; name: string; balance: number }[] = []
    const fixedAssetsList: { id: string; code: string; name: string; balance: number }[] = []
    const liabilitiesList: { id: string; code: string; name: string; balance: number }[] = []
    const equityList: { id: string; code: string; name: string; balance: number }[] = []

    let totalCurrentAssets = 0
    let totalFixedAssets = 0
    let totalLiabilities = 0
    let totalCapitalAndRetained = 0

    let totalRevenuesAll = 0
    let totalExpensesAll = 0

    accounts.forEach((acc) => {
      const s = sumMap.get(acc.id) || { debit: 0, credit: 0 }
      const rawNetDebit = round2(s.debit - s.credit)
      const rawNetCredit = round2(s.credit - s.debit)

      if (acc.category === 'ASSET') {
        if (acc.code.startsWith('11')) {
          totalCurrentAssets = round2(totalCurrentAssets + rawNetDebit)
          if (Math.abs(rawNetDebit) > 0.001) {
            currentAssetsList.push({ id: acc.id, code: acc.code, name: acc.name, balance: rawNetDebit })
          }
        } else if (acc.code.startsWith('12')) {
          totalFixedAssets = round2(totalFixedAssets + rawNetDebit)
          if (Math.abs(rawNetDebit) > 0.001) {
            fixedAssetsList.push({ id: acc.id, code: acc.code, name: acc.name, balance: rawNetDebit })
          }
        }
      } else if (acc.category === 'LIABILITY') {
        totalLiabilities = round2(totalLiabilities + rawNetCredit)
        if (Math.abs(rawNetCredit) > 0.001) {
          liabilitiesList.push({ id: acc.id, code: acc.code, name: acc.name, balance: rawNetCredit })
        }
      } else if (acc.category === 'EQUITY') {
        totalCapitalAndRetained = round2(totalCapitalAndRetained + rawNetCredit)
        if (Math.abs(rawNetCredit) > 0.001) {
          equityList.push({ id: acc.id, code: acc.code, name: acc.name, balance: rawNetCredit })
        }
      } else if (acc.category === 'REVENUE') {
        totalRevenuesAll = round2(totalRevenuesAll + rawNetCredit)
      } else if (acc.category === 'EXPENSE') {
        totalExpensesAll = round2(totalExpensesAll + rawNetDebit)
      }
    })

    const currentPeriodNetProfit = round2(totalRevenuesAll - totalExpensesAll)
    const totalAssets = round2(totalCurrentAssets + totalFixedAssets)
    const totalEquity = round2(totalCapitalAndRetained + currentPeriodNetProfit)
    const totalLiabilitiesAndEquity = round2(totalLiabilities + totalEquity)
    const imbalanceDiff = round2(totalAssets - totalLiabilitiesAndEquity)
    const isBalanced = Math.abs(imbalanceDiff) < 0.05

    return {
      success: true,
      data: {
        date: asOfStr,
        assets: {
          currentAssetsList,
          fixedAssetsList,
          totalCurrentAssets,
          totalFixedAssets,
          totalAssets,
        },
        liabilities: {
          liabilitiesList,
          totalLiabilities,
        },
        equity: {
          equityList,
          currentPeriodNetProfit,
          totalEquity,
          totalLiabilitiesAndEquity,
        },
        auditCheck: {
          isBalanced,
          imbalanceDiff,
        },
      },
    }
  } catch (error: any) {
    console.error('Error generating balance sheet:', error)
    return { success: false, error: error.message || 'فشل توليد قائمة المركز المالي' }
  }
}

// =========================================================================
// 6. قائمة التدفقات النقدية (Cash Flow Statement) عبر تصنيف حسابات الشجرة
// =========================================================================
export async function getCashFlowStatement(startDateStr?: string, endDateStr?: string) {
  try {
    await checkAccountingAuth()

    const now = new Date()
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0]
    const today = now.toISOString().split('T')[0]

    const startStr = startDateStr || firstDay
    const endStr = endDateStr || today

    const startDate = new Date(startStr + 'T00:00:00')
    const endDate = new Date(endStr + 'T23:59:59.999')

    const cashAccounts = await prisma.chartAccount.findMany({
      where: {
        isGroup: false,
        OR: [{ cashFlowType: 'CASH_EQUIVALENT' }, { code: { startsWith: '1101' } }, { code: { startsWith: '1102' } }],
      },
      select: { id: true },
    })
    const cashIdSet = new Set(cashAccounts.map((c) => c.id))

    const openingCashAgg = await prisma.journalEntryLine.aggregate({
      where: {
        chartAccountId: { in: Array.from(cashIdSet) },
        entry: { status: 'POSTED', date: { lt: startDate } },
      },
      _sum: { debit: true, credit: true },
    })
    const openingLiquidity = round2((Number(openingCashAgg._sum.debit) || 0) - (Number(openingCashAgg._sum.credit) || 0))

    const entriesWithCash = await prisma.journalEntry.findMany({
      where: {
        status: 'POSTED',
        date: { gte: startDate, lte: endDate },
        lines: { some: { chartAccountId: { in: Array.from(cashIdSet) } } },
      },
      include: {
        lines: {
          include: { chartAccount: { select: { id: true, code: true, cashFlowType: true, category: true } } },
        },
      },
    })

    let operatingInflows = 0
    let operatingOutflows = 0
    let investingInflows = 0
    let investingOutflows = 0
    let financingInflows = 0
    let financingOutflows = 0

    for (const entry of entriesWithCash) {
      let cashDelta = 0
      const counterLines: typeof entry.lines = []

      for (const l of entry.lines) {
        if (l.chartAccountId && cashIdSet.has(l.chartAccountId)) {
          cashDelta += (Number(l.debit) || 0) - (Number(l.credit) || 0)
        } else {
          counterLines.push(l)
        }
      }

      if (Math.abs(cashDelta) < 0.01 || counterLines.length === 0) continue // تحويل داخلي بين خزنتين/بنك

      // تحديد تصنيف التدفق من الحساب المقابل الأول
      const primaryCounter = counterLines[0]
      let cfType = primaryCounter.chartAccount?.cashFlowType || 'OPERATING'
      if (primaryCounter.chartAccount?.code?.startsWith('12')) cfType = 'INVESTING'
      else if (primaryCounter.chartAccount?.code?.startsWith('31') || primaryCounter.chartAccount?.code === '210203') cfType = 'FINANCING'

      if (cfType === 'INVESTING') {
        if (cashDelta > 0) investingInflows = round2(investingInflows + cashDelta)
        else investingOutflows = round2(investingOutflows + Math.abs(cashDelta))
      } else if (cfType === 'FINANCING') {
        if (cashDelta > 0) financingInflows = round2(financingInflows + cashDelta)
        else financingOutflows = round2(financingOutflows + Math.abs(cashDelta))
      } else {
        if (cashDelta > 0) operatingInflows = round2(operatingInflows + cashDelta)
        else operatingOutflows = round2(operatingOutflows + Math.abs(cashDelta))
      }
    }

    const netOperatingCashFlow = round2(operatingInflows - operatingOutflows)
    const netInvestingCashFlow = round2(investingInflows - investingOutflows)
    const netFinancingCashFlow = round2(financingInflows - financingOutflows)
    const netCashChange = round2(netOperatingCashFlow + netInvestingCashFlow + netFinancingCashFlow)
    const totalClosingLiquidity = round2(openingLiquidity + netCashChange)

    return {
      success: true,
      data: {
        dateRange: { start: startStr, end: endStr },
        operating: {
          inflows: operatingInflows,
          outflows: operatingOutflows,
          netOperatingCashFlow,
        },
        investing: {
          inflows: investingInflows,
          outflows: investingOutflows,
          netInvestingCashFlow,
        },
        financing: {
          inflows: financingInflows,
          outflows: financingOutflows,
          netFinancingCashFlow,
        },
        summary: {
          openingLiquidity,
          netCashChange,
          totalClosingLiquidity,
        },
      },
    }
  } catch (error: any) {
    console.error('Error generating cash flow statement:', error)
    return { success: false, error: error.message || 'فشل توليد قائمة التدفقات النقدية' }
  }
}

// =========================================================================
// 7. دوال مساعدة لإرجاع الشجرة ومراكز التكلفة لواجهة التقارير
// =========================================================================
export async function getFinancialReportFilterOptions() {
  try {
    await checkAccountingAuth()
    const [chartAccounts, costCenters] = await Promise.all([
      prisma.chartAccount.findMany({
        where: { isGroup: false, isActive: true },
        select: { id: true, code: true, name: true, category: true },
        orderBy: { code: 'asc' },
      }),
      prisma.costCenter.findMany({
        where: { isActive: true },
        select: { id: true, code: true, name: true },
        orderBy: { code: 'asc' },
      }),
    ])
    return {
      success: true,
      chartAccounts: JSON.parse(JSON.stringify(chartAccounts)),
      costCenters: JSON.parse(JSON.stringify(costCenters)),
    }
  } catch (error: any) {
    return { success: false, chartAccounts: [], costCenters: [] }
  }
}

export async function getChartOfAccounts() {
  try {
    await checkAccountingAuth()
    const accounts = await prisma.chartAccount.findMany({ orderBy: { code: 'asc' } })
    return { success: true, data: JSON.parse(JSON.stringify(accounts)) }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}