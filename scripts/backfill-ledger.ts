import { PrismaClient } from '@prisma/client'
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
} from '../lib/accounting-engine'

const prisma = new PrismaClient()

async function main() {
  console.log('🚀 بدء الترحيل الشامل للعمليات التاريخية إلى نظام الحسابات ERP...\n')

  const fallbackUser = await prisma.user.findFirst({ orderBy: { createdAt: 'asc' } })
  if (!fallbackUser) {
    console.error('❌ لا يوجد أي مستخدم مسجل في النظام!')
    return
  }
  const defaultUserId = fallbackUser.id

  await prisma.$transaction(async (tx) => {
    await ensureStandardChartAccounts(tx)
  })

  // 1. المشتريات ومرتجعات المشتريات
  const purchases = await prisma.purchaseInvoice.findMany({
    include: { vendor: { select: { name: true } }, safe: { select: { name: true } } },
    orderBy: { date: 'asc' },
  })
  let pCount = 0
  for (const pur of purchases) {
    const exists = await prisma.journalEntry.findFirst({ where: { reference: `PUR-${pur.invoiceNo}` } })
    if (!exists && pur.totalAmount > 0) {
      await prisma.$transaction(async (tx) => {
        await postPurchaseInvoiceToLedger(tx, {
          invoiceNo: pur.invoiceNo,
          invoiceId: pur.id,
          invoiceType: pur.invoiceType === 'RETURN' ? 'RETURN' : 'PURCHASE',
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
      pCount++
    }
  }
  console.log(`✅ فواتير المشتريات والمرتجعات: ${pCount}`)

  // 2. المبيعات (العادية والبازار)
  const orders = await prisma.order.findMany({
    include: {
      customer: { select: { name: true, source: true } },
      safe: { select: { name: true } },
      items: { include: { product: { select: { cost: true } } } },
    },
    orderBy: { createdAt: 'asc' },
  })
  let oCount = 0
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
      oCount++
    }
  }
  console.log(`✅ أوردرات المبيعات: ${oCount}`)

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
  let rCount = 0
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
      rCount++
    }
  }
  console.log(`✅ مرتجعات المبيعات: ${rCount}`)

  // 4. السندات المستقلة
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
  let payCount = 0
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
      payCount++
    }
  }
  console.log(`✅ السندات النقدية والمصروفات: ${payCount}`)

  // 5. الأصول الثابتة
  const assets = await prisma.fixedAsset.findMany({
    include: {
      safe: { select: { name: true } },
      bankAccount: { select: { bankName: true } },
      creditorAccount: { select: { name: true } },
      vendor: { select: { name: true } },
    },
  })
  let astCount = 0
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
        astCount++
      }
    }
  }
  console.log(`✅ الأصول الثابتة: ${astCount}`)

  // 6. الشيكات + 7. القروض + 8. تسويات الجرد
  const checks = await prisma.check.findMany({
    include: { customer: { select: { name: true } }, vendor: { select: { name: true } }, collectedBank: { select: { bankName: true } }, collectedSafe: { select: { name: true } } },
  })
  let chkCount = 0
  for (const chk of checks) {
    const suffix = chk.id.slice(-4)
    const partyName = chk.customer?.name || chk.vendor?.name || 'طرف'
    const partyId = chk.customerId || chk.vendorId || ''
    if (partyId && !(await prisma.journalEntry.findFirst({ where: { reference: `CHK-NEW-${chk.checkNo}-${suffix}` } }))) {
      await prisma.$transaction(async (tx) => {
        await postCheckActionToLedger(tx, {
          action: 'CREATE',
          checkId: chk.id,
          checkNo: chk.checkNo,
          checkType: chk.type as any,
          amount: chk.amount,
          partyType: chk.partyType as any,
          partyId,
          partyName,
          date: chk.issueDate,
          userId: chk.userId || defaultUserId,
        })
      })
      chkCount++
    }
  }
  console.log(`✅ الشيكات: ${chkCount}`)

  const accTrans = await prisma.accountTransaction.findMany({
    where: { type: { in: ['LOAN_IN', 'LOAN_OUT', 'DIRECT_VENDOR_SETTLEMENT'] } },
    include: { account: true, safe: { select: { name: true } }, bankAccount: { select: { bankName: true } }, vendor: { select: { name: true } } },
  })
  let loanCount = 0
  for (const t of accTrans) {
    const ref = t.type === 'LOAN_IN' ? `ACC-IN-${t.id.slice(-6)}` : t.type === 'LOAN_OUT' ? `ACC-OUT-${t.id.slice(-6)}` : `ACC-VND-${t.id.slice(-6)}`
    if (!(await prisma.journalEntry.findFirst({ where: { reference: ref } }))) {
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
      loanCount++
    }
  }
  console.log(`✅ القروض والشركاء: ${loanCount}`)

  const audits = await prisma.inventoryAudit.findMany({
    where: { status: 'RECONCILED' },
    include: { warehouse: { select: { name: true } }, items: true },
  })
  let audCount = 0
  for (const aud of audits) {
    if (!(await prisma.journalEntry.findFirst({ where: { reference: `AUD-${aud.auditNo}` } }))) {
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
        audCount++
      }
    }
  }
  console.log(`✅ تسويات الجرد: ${audCount}`)
  console.log('\n🎉 اكتمل الترحيل الشامل بنجاح!')
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })