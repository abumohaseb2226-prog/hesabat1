'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import {
  ERP_CODES,
  postInventoryAdjustmentToLedger,
  postManualVendorPurchaseToLedger,
  postOpeningBalanceToLedger,
  postPaymentToLedger,
  postRegularSalesOrderToLedger,
  postSalaryAccrualToLedger,
  postSalesReturnToLedger,
} from '@/lib/accounting-engine'

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

async function checkAccountingAuth() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.image) throw new Error('يرجى تسجيل الدخول أولاً')
  const user = await prisma.user.findUnique({
    where: { id: session.user.image as string },
  })
  if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
    throw new Error('ترحيل ومطابقة البيانات القديمة قاصر على المحاسبين والإدارة فقط')
  }
  return user
}

async function journalReferences() {
  const entries = await prisma.journalEntry.findMany({
    where: { reference: { not: null } },
    select: { reference: true },
  })
  return new Set(entries.map((e) => e.reference as string))
}

function isOrderDepositPayment(description: string | null) {
  return !!description && description.includes('للأوردر رقم #')
}

function isExcludedStandalonePayment(p: {
  type: string
  description: string | null
}) {
  const d = p.description || ''
  return (
    p.type === 'VOUCHER' ||
    p.type === 'PAYMENT_COLLECTION' ||
    isOrderDepositPayment(d) ||
    d.includes('استرداد مرتجع') ||
    d.includes('شراء أصل ثابت') ||
    d.includes('حصيلة بيع أصل ثابت') ||
    d.startsWith('قيد #')
  )
}

async function collectBackfillCandidates() {
  const refs = await journalReferences()

  const [orders, returns, payments, employeeTxs, vendorTxs, bankTxs, otherTxs, reversedEntries] =
    await Promise.all([
      prisma.order.findMany({
        include: {
          customer: { select: { id: true, name: true } },
          safe: { select: { id: true, name: true } },
          items: { include: { product: { select: { cost: true } } } },
        },
        orderBy: { orderNo: 'asc' },
      }),
      prisma.returnOrder.findMany({
        where: { status: { not: 'CANCELLED' } },
        include: {
          originalOrder: {
            include: { customer: { select: { id: true, name: true } } },
          },
          safe: { select: { id: true, name: true } },
          items: { include: { product: { select: { cost: true } } } },
        },
        orderBy: { returnNo: 'asc' },
      }),
      prisma.payment.findMany({
        include: {
          customer: { select: { id: true, name: true } },
          vendor: { select: { id: true, name: true } },
          safe: { select: { id: true, name: true } },
          targetSafe: { select: { id: true, name: true } },
        },
        orderBy: { receiptNo: 'asc' },
      }),
      prisma.employeeTransaction.findMany({
        include: { employee: { select: { id: true, name: true } } },
        orderBy: { transactionDate: 'asc' },
      }),
      prisma.vendorTransaction.findMany({
        include: { vendor: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.bankTransaction.findMany({
        include: { bankAccount: true },
        orderBy: { transactionDate: 'asc' },
      }),
      prisma.accountTransaction.findMany({
        include: { account: true },
        orderBy: { transactionDate: 'asc' },
      }),
      prisma.journalEntry.findMany({
        where: { status: 'REVERSED', reversedById: { not: null } },
        orderBy: { entryNo: 'asc' },
      }),
    ])

  const missingOrders = orders.filter((o) => !refs.has(`ORD-${o.orderNo}`))
  const missingReturns = returns.filter((r) => !refs.has(`RET-${r.returnNo}`))
  const missingPayments = payments.filter(
    (p) =>
      !refs.has(`PAY-${p.receiptNo}`) &&
      !isExcludedStandalonePayment(p) &&
      ['IN', 'OUT', 'TRANSFER'].includes(p.type) &&
      !!p.safeId
  )
  const missingSalary = employeeTxs.filter(
    (tx) =>
      tx.amount > 0 &&
      !refs.has(`SAL-${tx.id}`) &&
      (tx.description.includes('راتب') || tx.description.includes('استحقاق'))
  )
  const vendorOpening = vendorTxs.filter(
    (tx) =>
      ['OPENING_CREDIT', 'OPENING_DEBIT'].includes(tx.type) &&
      !refs.has(`OPEN-VENDOR-${tx.id}`)
  )
  const vendorPurchases = vendorTxs.filter((tx) => {
    if (tx.type !== 'PURCHASE' || refs.has(`VPUR-${tx.id}`)) return false
    if (tx.reference && refs.has(`PUR-${tx.reference}`)) return false
    const d = tx.description || ''
    return !(
      d.includes('فاتورة مشتريات') ||
      d.includes('أصل ثابت') ||
      d.includes('شيك') ||
      d.startsWith('قيد يومية')
    )
  })
  const bankOpening = bankTxs.filter(
    (tx) =>
      (tx.description || '').includes('رصيد افتتاحي') &&
      !refs.has(`OPEN-BANK-${tx.bankAccountId}`)
  )
  const otherOpening = otherTxs.filter(
    (tx) =>
      (tx.description || '').includes('رصيد افتتاحي') &&
      !refs.has(`OPEN-OTHER-${tx.accountId}`)
  )

  return {
    refs,
    missingOrders,
    missingReturns,
    missingPayments,
    missingSalary,
    vendorOpening,
    vendorPurchases,
    bankOpening,
    otherOpening,
    reversedEntries,
  }
}

async function chartBalanceByCode(code: string) {
  const account = await prisma.chartAccount.findFirst({ where: { code } })
  if (!account) return 0
  const agg = await prisma.journalEntryLine.aggregate({
    where: { chartAccountId: account.id, journalEntry: { status: 'POSTED' } },
    _sum: { debit: true, credit: true },
  })
  return round2((agg._sum.debit || 0) - (agg._sum.credit || 0))
}

export async function previewLedgerBackfill() {
  try {
    await checkAccountingAuth()
    const c = await collectBackfillCandidates()

    const products = await prisma.product.findMany({
      select: { currentStock: true, cost: true },
    })
    const physicalInventoryValue = round2(
      products.reduce((sum, p) => sum + p.currentStock * (p.cost || 0), 0)
    )
    const chartInventoryValue = await chartBalanceByCode(ERP_CODES.INVENTORY_FINISHED)

    const summarize = (
      items: any[],
      amount: (item: any) => number,
      example: (item: any) => string
    ) => ({
      count: items.length,
      total: round2(items.reduce((sum, item) => sum + Math.abs(amount(item)), 0)),
      examples: items.slice(0, 10).map(example),
    })

    return {
      success: true,
      warning:
        'هذه معاينة فقط ولم يتم ترحيل أي قيد. خذ نسخة احتياطية قبل التطبيق، وراجع الأمثلة خصوصاً فواتير المورد اليدوية والمدفوعات القديمة.',
      categories: {
        orders: summarize(
          c.missingOrders,
          (o) => o.totalAmount,
          (o) => `أوردر #${o.orderNo} - ${o.customer.name} - ${o.totalAmount} ${o.currency}`
        ),
        returns: summarize(
          c.missingReturns,
          (r) => r.totalRefund,
          (r) => `مرتجع #${r.returnNo} - ${r.originalOrder.customer.name} - ${r.totalRefund}`
        ),
        payments: summarize(
          c.missingPayments,
          (p) => p.amount,
          (p) => `سند #${p.receiptNo} - ${p.type} - ${p.amount} ${p.currency} - ${p.description || ''}`
        ),
        salary: summarize(
          c.missingSalary,
          (tx) => tx.amount,
          (tx) => `${tx.employee.name} - ${tx.amount} - ${tx.description}`
        ),
        vendorOpening: summarize(
          c.vendorOpening,
          (tx) => tx.amount,
          (tx) => `${tx.vendor.name} - ${tx.type} - ${tx.amount}`
        ),
        vendorPurchases: summarize(
          c.vendorPurchases,
          (tx) => tx.amount,
          (tx) => `${tx.vendor.name} - ${tx.amount} - ${tx.reference || ''} - ${tx.description || ''}`
        ),
        bankOpening: summarize(
          c.bankOpening,
          (tx) => tx.amount,
          (tx) => `${tx.bankAccount.bankName} - ${tx.amount} ${tx.bankAccount.currency}`
        ),
        otherOpening: summarize(
          c.otherOpening,
          (tx) => tx.amount,
          (tx) => `${tx.account.name} - ${tx.account.type} - ${tx.amount}`
        ),
        manualReversed: summarize(
          c.reversedEntries,
          (e) => e.totalAmount,
          (e) => `قيد #${e.entryNo} - ${e.totalAmount} - ${e.description}`
        ),
        inventoryVariance: {
          count: Math.abs(physicalInventoryValue - chartInventoryValue) > 0.01 ? 1 : 0,
          total: round2(Math.abs(physicalInventoryValue - chartInventoryValue)),
          physicalInventoryValue,
          chartInventoryValue,
          variance: round2(physicalInventoryValue - chartInventoryValue),
          examples: [
            `قيمة المخزون الفعلية ${physicalInventoryValue}، وقيمة حساب المخزون في الشجرة ${chartInventoryValue}`,
          ],
        },
      },
    }
  } catch (error: any) {
    console.error('Error previewing ledger backfill:', error)
    return { success: false, error: error.message || 'فشلت معاينة الترحيل' }
  }
}

export type LedgerBackfillCategory =
  | 'orders'
  | 'returns'
  | 'payments'
  | 'salary'
  | 'vendorOpening'
  | 'vendorPurchases'
  | 'bankOpening'
  | 'otherOpening'
  | 'manualReversed'
  | 'inventoryVariance'

export async function applyLedgerBackfill(data: {
  categories: LedgerBackfillCategory[]
  confirmText: string
}) {
  try {
    const user = await checkAccountingAuth()
    if (data.confirmText !== 'ترحيل') {
      return { success: false, error: 'اكتب كلمة ترحيل للتأكيد بعد أخذ نسخة احتياطية ومراجعة المعاينة' }
    }
    if (!data.categories?.length) {
      return { success: false, error: 'اختر فئة واحدة على الأقل للترحيل' }
    }

    const c = await collectBackfillCandidates()
    const result: Record<string, { posted: number; skipped: number; errors: string[] }> = {}
    const init = (category: string) => {
      result[category] = { posted: 0, skipped: 0, errors: [] }
      return result[category]
    }

    if (data.categories.includes('orders')) {
      const r = init('orders')
      for (const order of c.missingOrders) {
        try {
          if (order.currency !== 'EGP') {
            r.skipped++
            r.errors.push(`أوردر #${order.orderNo}: عملة أجنبية من غير سعر صرف`)
            continue
          }

          const depositPayments = await prisma.payment.findMany({
            where: {
              description: { contains: `للأوردر رقم #${order.orderNo} ` },
              type: { in: ['PAYMENT_COLLECTION', 'OUT'] },
            },
            include: { safe: { select: { id: true, name: true } } },
          })

          let depositSplits = depositPayments
            .filter((p) => p.safeId)
            .map((p) => ({
              safeId: p.safeId as string,
              safeName: p.safe?.name,
              amount: p.type === 'OUT' ? -p.amount : p.amount,
            }))

          if (depositSplits.length === 0 && order.deposit !== 0) {
            const safe =
              order.safe ||
              (await prisma.safe.findFirst({
                orderBy: { createdAt: 'asc' },
                select: { id: true, name: true },
              }))
            if (!safe) throw new Error('لا توجد خزنة لعربون الأوردر')
            depositSplits = [{ safeId: safe.id, safeName: safe.name, amount: order.deposit }]
          }

          let grossSales = 0
          let salesDiscount = 0
          let returnsGross = 0
          let returnsDiscount = 0
          let cogs = 0
          let returnedCogs = 0

          for (const item of order.items) {
            const gross = Math.abs(item.quantity) * item.price
            const discount = gross * ((item.discountPercent || 0) / 100)
            const cost = Math.abs(item.quantity) * (item.product.cost || 0)
            if (item.quantity >= 0) {
              grossSales += gross
              salesDiscount += discount
              cogs += cost
            } else {
              returnsGross += gross
              returnsDiscount += discount
              returnedCogs += cost
            }
          }

          // Old orders did not always save total discount. Infer the
          // remaining discount from gross - returns - net total.
          const computedNet = grossSales - salesDiscount - (returnsGross - returnsDiscount)
          const inferredDiscount = round2(computedNet - order.totalAmount)
          if (inferredDiscount > 0) salesDiscount += inferredDiscount

          await prisma.$transaction(async (tx) => {
            const existing = await tx.journalEntry.findFirst({
              where: { reference: `ORD-${order.orderNo}` },
            })
            if (existing) return
            await postRegularSalesOrderToLedger(tx, {
              orderId: order.id,
              orderNo: order.orderNo,
              customerId: order.customerId,
              customerName: order.customer.name,
              netTotalAmount: order.totalAmount,
              grossSalesAmount: round2(grossSales),
              salesDiscountAmount: round2(salesDiscount),
              salesReturnsGrossAmount: round2(returnsGross),
              salesReturnsDiscountAmount: round2(returnsDiscount),
              depositSplits,
              cogsAmount: round2(cogs),
              returnedCogsAmount: round2(returnedCogs),
              currency: order.currency,
              date: order.createdAt,
              userId: order.userId || user.id,
            })
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`أوردر #${order.orderNo}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('returns')) {
      const r = init('returns')
      for (const ret of c.missingReturns) {
        try {
          const refundAmount = ret.totalRefund || ret.depositRefunded || 0
          if (refundAmount <= 0) {
            r.skipped++
            continue
          }
          const cogsAmount = ret.items.reduce(
            (sum, item) => sum + item.quantity * (item.product.cost || 0),
            0
          )
          await prisma.$transaction(async (tx) => {
            const existing = await tx.journalEntry.findFirst({
              where: { reference: `RET-${ret.returnNo}` },
            })
            if (existing) return
            await postSalesReturnToLedger(tx, {
              returnNo: ret.returnNo,
              returnId: ret.id,
              customerId: ret.originalOrder.customerId,
              customerName: ret.originalOrder.customer.name,
              refundAmount,
              isCash: ret.refundMethod === 'CASH' && !!ret.safeId,
              safeId: ret.safeId,
              safeName: ret.safe?.name,
              cogsAmount: round2(cogsAmount),
              date: ret.date,
              userId: ret.userId || user.id,
            })
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`مرتجع #${ret.returnNo}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('payments')) {
      const r = init('payments')
      for (const payment of c.missingPayments) {
        try {
          if (payment.currency !== 'EGP') {
            r.skipped++
            r.errors.push(`سند #${payment.receiptNo}: عملة أجنبية من غير سعر صرف`)
            continue
          }
          if (!payment.safeId || !payment.safe) throw new Error('لا توجد خزنة')
          const paymentSafe = payment.safe

          const partyType = payment.customerId
            ? 'CUSTOMER'
            : payment.vendorId
              ? 'VENDOR'
              : payment.type === 'TRANSFER'
                ? 'EXPENSE'
                : 'EXPENSE'

          await prisma.$transaction(async (tx) => {
            const existing = await tx.journalEntry.findFirst({
              where: { reference: `PAY-${payment.receiptNo}` },
            })
            if (existing) return
            await postPaymentToLedger(tx, {
              receiptNo: payment.receiptNo,
              paymentId: payment.id,
              type: payment.type as 'IN' | 'OUT' | 'TRANSFER',
              partyType,
              partyId: payment.customerId || payment.vendorId,
              partyName: payment.customer?.name || payment.vendor?.name,
              amount: payment.amount,
              currency: payment.currency,
              safeId: payment.safeId as string,
              safeName: paymentSafe.name,
              targetSafeId: payment.targetSafeId,
              targetSafeName: payment.targetSafe?.name,
              description: payment.description,
              date: payment.createdAt,
              userId: payment.userId || user.id,
            })
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`سند #${payment.receiptNo}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('salary')) {
      const r = init('salary')
      for (const txRow of c.missingSalary) {
        try {
          await prisma.$transaction(async (tx) => {
            const existing = await tx.journalEntry.findFirst({
              where: { reference: `SAL-${txRow.id}` },
            })
            if (existing) return
            await postSalaryAccrualToLedger(tx, {
              employeeId: txRow.employeeId,
              employeeName: txRow.employee.name,
              amount: txRow.amount,
              description: txRow.description,
              date: txRow.transactionDate,
              userId: txRow.createdById || user.id,
              reference: `SAL-${txRow.id}`,
            })
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`${txRow.employee.name}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('vendorOpening')) {
      const r = init('vendorOpening')
      for (const txRow of c.vendorOpening) {
        try {
          const isCredit = txRow.type === 'OPENING_CREDIT'
          await prisma.$transaction(async (tx) => {
            const existing = await tx.journalEntry.findFirst({
              where: { reference: `OPEN-VENDOR-${txRow.id}` },
            })
            if (existing) return
            await postOpeningBalanceToLedger(tx, {
              reference: `OPEN-VENDOR-${txRow.id}`,
              sourceId: txRow.id,
              description: `رصيد افتتاحي للمورد: ${txRow.vendor.name}`,
              accountCode: isCredit ? ERP_CODES.VENDORS : ERP_CODES.VENDOR_ADVANCES,
              accountName: `مورد: ${txRow.vendor.name}`,
              accountType: 'VENDOR',
              accountId: txRow.vendorId,
              amount: txRow.amount,
              balanceType: isCredit ? 'CREDIT' : 'DEBIT',
              date: txRow.createdAt,
              userId: txRow.userId || user.id,
            })
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`${txRow.vendor.name}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('vendorPurchases')) {
      const r = init('vendorPurchases')
      for (const txRow of c.vendorPurchases) {
        try {
          await prisma.$transaction(async (tx) => {
            const existing = await tx.journalEntry.findFirst({
              where: { reference: `VPUR-${txRow.id}` },
            })
            if (existing) return
            await postManualVendorPurchaseToLedger(tx, {
              transactionId: txRow.id,
              vendorId: txRow.vendorId,
              vendorName: txRow.vendor.name,
              amount: txRow.amount,
              description: txRow.description,
              date: txRow.createdAt,
              userId: txRow.userId || user.id,
            })
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`${txRow.vendor.name}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('bankOpening')) {
      const r = init('bankOpening')
      for (const txRow of c.bankOpening) {
        try {
          if (txRow.bankAccount.currency !== 'EGP') {
            r.skipped++
            r.errors.push(`${txRow.bankAccount.bankName}: رصيد افتتاحي بعملة أجنبية من غير سعر صرف`)
            continue
          }
          await prisma.$transaction(async (tx) => {
            const existing = await tx.journalEntry.findFirst({
              where: { reference: `OPEN-BANK-${txRow.bankAccountId}` },
            })
            if (existing) return
            await postOpeningBalanceToLedger(tx, {
              reference: `OPEN-BANK-${txRow.bankAccountId}`,
              sourceId: txRow.bankAccountId,
              description: `رصيد افتتاحي للحساب البنكي: ${txRow.bankAccount.bankName}`,
              accountCode: ERP_CODES.BANKS_MAIN,
              accountName: `بنك: ${txRow.bankAccount.bankName} - ${txRow.bankAccount.accountNumber}`,
              accountType: 'BANK',
              accountId: txRow.bankAccountId,
              chartAccountId: txRow.bankAccount.chartAccountId,
              amount: txRow.amount,
              balanceType: txRow.type === 'WITHDRAWAL' ? 'CREDIT' : 'DEBIT',
              currency: txRow.bankAccount.currency,
              date: txRow.transactionDate,
              userId: user.id,
            })
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`${txRow.bankAccount.bankName}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('otherOpening')) {
      const r = init('otherOpening')
      for (const txRow of c.otherOpening) {
        try {
          const isDebitBalance =
            txRow.account.type === 'DEBTOR'
              ? txRow.account.balance > 0
              : txRow.account.balance < 0
          await prisma.$transaction(async (tx) => {
            const existing = await tx.journalEntry.findFirst({
              where: { reference: `OPEN-OTHER-${txRow.accountId}` },
            })
            if (existing) return
            await postOpeningBalanceToLedger(tx, {
              reference: `OPEN-OTHER-${txRow.accountId}`,
              sourceId: txRow.accountId,
              description: `رصيد افتتاحي لحساب: ${txRow.account.name}`,
              accountCode:
                txRow.account.type === 'DEBTOR'
                  ? ERP_CODES.OTHER_DEBTORS
                  : txRow.account.type === 'PARTNER'
                    ? ERP_CODES.PARTNERS_CURRENT
                    : ERP_CODES.LOANS_CREDITORS,
              accountName: txRow.account.name,
              accountType: 'OTHER_ACCOUNT',
              accountId: txRow.accountId,
              amount: txRow.amount,
              balanceType: isDebitBalance ? 'DEBIT' : 'CREDIT',
              date: txRow.transactionDate,
              userId: txRow.userId || user.id,
            })
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`${txRow.account.name}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('manualReversed')) {
      const r = init('manualReversed')
      for (const entry of c.reversedEntries) {
        try {
          await prisma.journalEntry.update({
            where: { id: entry.id },
            data: { status: 'POSTED' },
          })
          r.posted++
        } catch (e: any) {
          r.errors.push(`قيد #${entry.entryNo}: ${e.message}`)
        }
      }
    }

    if (data.categories.includes('inventoryVariance')) {
      const r = init('inventoryVariance')
      try {
        const products = await prisma.product.findMany({
          select: { currentStock: true, cost: true },
        })
        const physicalValue = round2(
          products.reduce((sum, p) => sum + p.currentStock * (p.cost || 0), 0)
        )
        const chartValue = await chartBalanceByCode(ERP_CODES.INVENTORY_FINISHED)
        const variance = round2(physicalValue - chartValue)
        if (Math.abs(variance) <= 0.01) {
          r.skipped++
        } else {
          await prisma.$transaction(async (tx) => {
            await postInventoryAdjustmentToLedger(tx, {
              reference: `INV-RECON-${Date.now()}`,
              sourceId: 'inventory-reconciliation',
              description: 'تسوية مطابقة قيمة المخزون الفعلية مع شجرة الحسابات',
              amount: variance,
              counterpart: 'OPENING',
              date: new Date(),
              userId: user.id,
            })
          })
          r.posted++
        }
      } catch (e: any) {
        r.errors.push(e.message)
      }
    }

    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/products')
    revalidatePath('/admin/vendors')
    revalidatePath('/admin/cash-management')

    return {
      success: true,
      result,
      message:
        'انتهى ترحيل الفئات المختارة. شغّل المعاينة مرة ثانية؛ المفروض الفئات المرحلة تقل أو تختفي، وراجع أي أخطاء أو عناصر متخطاة.',
    }
  } catch (error: any) {
    console.error('Error applying ledger backfill:', error)
    return { success: false, error: error.message || 'فشل ترحيل البيانات القديمة' }
  }
}

export async function getLedgerReconciliationReport() {
  try {
    await checkAccountingAuth()

    const [products, banks, otherAccounts] = await Promise.all([
      prisma.product.findMany({ select: { currentStock: true, cost: true } }),
      prisma.bankAccount.findMany({ select: { balance: true, currency: true } }),
      prisma.otherAccount.findMany({ select: { balance: true, type: true } }),
    ])

    const physicalInventory = round2(
      products.reduce((sum, p) => sum + p.currentStock * (p.cost || 0), 0)
    )
    const chartInventory = await chartBalanceByCode(ERP_CODES.INVENTORY_FINISHED)
    const bankSubledger = round2(
      banks.filter((b) => b.currency === 'EGP').reduce((sum, b) => sum + b.balance, 0)
    )
    const chartBanks = await chartBalanceByCode(ERP_CODES.BANKS_MAIN)
    const otherDebtors = round2(
      otherAccounts
        .filter((a) => a.type === 'DEBTOR')
        .reduce((sum, a) => sum + a.balance, 0)
    )
    const chartOtherDebtors = await chartBalanceByCode(ERP_CODES.OTHER_DEBTORS)
    const creditors = round2(
      otherAccounts
        .filter((a) => a.type === 'CREDITOR')
        .reduce((sum, a) => sum + a.balance, 0)
    )
    const chartCreditors = round2(-(await chartBalanceByCode(ERP_CODES.LOANS_CREDITORS)))

    return {
      success: true,
      report: [
        {
          name: 'المخزون',
          subledger: physicalInventory,
          chart: chartInventory,
          variance: round2(physicalInventory - chartInventory),
        },
        {
          name: 'البنوك بالجنيه',
          subledger: bankSubledger,
          chart: chartBanks,
          variance: round2(bankSubledger - chartBanks),
        },
        {
          name: 'مدينون آخرون',
          subledger: otherDebtors,
          chart: chartOtherDebtors,
          variance: round2(otherDebtors - chartOtherDebtors),
        },
        {
          name: 'دائنون وقروض',
          subledger: creditors,
          chart: chartCreditors,
          variance: round2(creditors - chartCreditors),
        },
      ],
      note:
        'فرق غير صفري لا يعني دائماً خطأ واحداً؛ راجع معاينة الترحيل أولاً، خصوصاً قبل ترحيل الأوردرات والمرتجعات والمدفوعات القديمة.',
    }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل تقرير المطابقة' }
  }
}
