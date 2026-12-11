import { Prisma } from '@prisma/client'

// أكواد شجرة الحسابات القياسية (المستوى الرابع القابل للترحيل)
export const ERP_CODES = {
  // 1. الأصول
  SAFE_MAIN: '110101',
  SAFE_BAZAAR: '110102',
  SAFE_WALLETS: '110103',
  BANKS_MAIN: '110201',
  CUSTOMERS: '110301',
  CHECKS_RECEIVABLE: '110302',
  CHECKS_BOUNCED: '110303',
  INVENTORY_FINISHED: '110401',
  INVENTORY_RAW: '110402',
  EMPLOYEE_ADVANCES: '110501',
  OTHER_DEBTORS: '110502',
  VENDOR_ADVANCES: '110503',
  ASSET_MACHINERY: '120101',
  ASSET_VEHICLES: '120102',
  ASSET_ELECTRONICS: '120103',
  ASSET_FURNITURE: '120104',
  ACCUMULATED_DEPRECIATION: '120105',

  // 2. الخصوم
  VENDORS: '210101',
  CHECKS_PAYABLE: '210102',
  SALARIES_PAYABLE: '210201',
  CUSTOMER_DEPOSITS: '210202',
  LOANS_CREDITORS: '210203',
  ACCRUED_EXPENSES: '210204',

  // 3. حقوق الملكية
  CAPITAL: '310101',
  PARTNERS_CURRENT: '310102',
  RETAINED_EARNINGS: '320101',
  INCOME_SUMMARY: '320102',

  // 4. الإيرادات
  SALES_SHOWROOM: '410101',
  SALES_BAZAAR: '410102',
  SALES_RETURNS: '420101',
  SALES_DISCOUNT: '420102',
  OTHER_REVENUE_SURPLUS: '430101',

  // 5. التكاليف والمصروفات
  COGS: '510101',
  PURCHASE_DISCOUNT: '510102',
  INVENTORY_SHORTAGE: '510103',
  EXP_SALARIES: '520101',
  EXP_RENT: '520102',
  EXP_UTILITIES: '520103',
  EXP_SHIPPING: '520104',
  EXP_MARKETING: '520105',
  EXP_MAINTENANCE: '520106',
  EXP_GENERAL: '520107',
  EXP_DEPRECIATION: '520108',
  EXP_BANK_FEES: '520109',
  EXP_ASSET_LOSS: '520110',
} as const

// للتوافق مع أي كود قديم
export const STANDARD_ACCOUNTS = {
  CASH_MAIN: { code: ERP_CODES.SAFE_MAIN, name: 'الخزنة الرئيسية', category: 'ASSET', type: 'DEBIT', parentCode: '1101' },
  BANK_ACCOUNTS: { code: ERP_CODES.BANKS_MAIN, name: 'الحسابات البنكية الجارية', category: 'ASSET', type: 'DEBIT', parentCode: '1102' },
  CUSTOMERS: { code: ERP_CODES.CUSTOMERS, name: 'ذمم العملاء التجارية', category: 'ASSET', type: 'DEBIT', parentCode: '1103' },
  INVENTORY: { code: ERP_CODES.INVENTORY_FINISHED, name: 'مخزون الإنتاج التام والبضائع', category: 'ASSET', type: 'DEBIT', parentCode: '1104' },
  VENDORS: { code: ERP_CODES.VENDORS, name: 'موردو البضائع والخامات', category: 'LIABILITY', type: 'CREDIT', parentCode: '2101' },
  CHECKS_PAYABLE: { code: ERP_CODES.CHECKS_PAYABLE, name: 'أوراق دفع', category: 'LIABILITY', type: 'CREDIT', parentCode: '2101' },
  PARTNERS_CAPITAL: { code: ERP_CODES.PARTNERS_CURRENT, name: 'جاري الشركاء', category: 'EQUITY', type: 'CREDIT', parentCode: '3101' },
  RETAINED_EARNINGS: { code: ERP_CODES.RETAINED_EARNINGS, name: 'أرباح وخسائر مرحلة', category: 'EQUITY', type: 'CREDIT', parentCode: '3201' },
  SALES_REVENUE: { code: ERP_CODES.SALES_SHOWROOM, name: 'مبيعات المعرض والجملة', category: 'REVENUE', type: 'CREDIT', parentCode: '4101' },
  SALES_RETURNS_ALLOWANCES: { code: ERP_CODES.SALES_RETURNS, name: 'مردودات ومسموحات المبيعات', category: 'REVENUE', type: 'DEBIT', parentCode: '4201' },
  COGS: { code: ERP_CODES.COGS, name: 'تكلفة البضاعة المباعة', category: 'EXPENSE', type: 'DEBIT', parentCode: '5101' },
  OPERATING_EXPENSES: { code: ERP_CODES.EXP_GENERAL, name: 'مصروفات نثرية وإدارية', category: 'EXPENSE', type: 'DEBIT', parentCode: '5201' },
  SALARIES_EXPENSES: { code: ERP_CODES.EXP_SALARIES, name: 'رواتب وأجور وحوافز الموظفين', category: 'EXPENSE', type: 'DEBIT', parentCode: '5201' },
}

export interface AccountingLineInput {
  chartAccountId?: string | null
  accountCode?: string
  accountName: string
  accountType: 'CUSTOMER' | 'VENDOR' | 'SAFE' | 'BANK' | 'EMPLOYEE' | 'OTHER_ACCOUNT' | 'EXPENSE' | 'REVENUE' | 'CHART_ACCOUNT'
  accountId?: string | null
  costCenterId?: string | null
  debit: number
  credit: number
  currency?: string
  exchangeRate?: number
  notes?: string | null
}

export interface CreateAutoEntryParams {
  date: Date
  description: string
  reference: string
  sourceType?: string
  sourceId?: string | null
  userId: string
  lines: AccountingLineInput[]
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

/**
 * تحديد كود حساب الخزنة المناسب تلقائياً أو من حقل chartAccountId
 */
async function resolveSafeChartAccount(
  tx: Prisma.TransactionClient,
  safeId?: string | null,
  safeName?: string | null
): Promise<{ id: string | null; code: string; name: string }> {
  if (safeId) {
    const safe = await tx.safe.findUnique({
      where: { id: safeId },
      select: { name: true, chartAccountId: true, chartAccount: { select: { id: true, code: true, name: true } } },
    })
    if (safe?.chartAccount) {
      return { id: safe.chartAccount.id, code: safe.chartAccount.code, name: safe.chartAccount.name }
    }
    safeName = safeName || safe?.name || ''
  }

  const sName = (safeName || '').trim()
  let targetCode: string = ERP_CODES.SAFE_MAIN
  if (sName.includes('بازار')) {
    targetCode = ERP_CODES.SAFE_BAZAAR
  } else if (sName.includes('كاش') || sName.includes('انستا') || sName.includes('إنستا') || sName.includes('محفظ')) {
    targetCode = ERP_CODES.SAFE_WALLETS
  }

  const acc = await tx.chartAccount.findUnique({ where: { code: targetCode } })
  return { id: acc?.id ?? null, code: targetCode, name: sName ? `خزنة: ${sName}` : (acc?.name ?? 'الخزنة الرئيسية') }
}

/**
 * تحديد حساب البنك في الشجرة
 */
async function resolveBankChartAccount(
  tx: Prisma.TransactionClient,
  bankAccountId?: string | null,
  bankName?: string | null
): Promise<{ id: string | null; code: string; name: string }> {
  if (bankAccountId) {
    const bank = await tx.bankAccount.findUnique({
      where: { id: bankAccountId },
      select: { bankName: true, chartAccount: { select: { id: true, code: true, name: true } } },
    })
    if (bank?.chartAccount) {
      return { id: bank.chartAccount.id, code: bank.chartAccount.code, name: bank.chartAccount.name }
    }
    bankName = bankName || bank?.bankName || ''
  }

  const acc = await tx.chartAccount.findUnique({ where: { code: ERP_CODES.BANKS_MAIN } })
  return { id: acc?.id ?? null, code: ERP_CODES.BANKS_MAIN, name: bankName ? `بنك: ${bankName}` : (acc?.name ?? 'الحسابات البنكية') }
}

/**
 * جلب معرف حساب في شجرة الحسابات بالكود (مع دعم أكواد المستوى 3 كبديل احتياطي)
 */
async function resolveAccountIdByCode(tx: Prisma.TransactionClient, code?: string): Promise<string | null> {
  if (!code) return null
  const exact = await tx.chartAccount.findUnique({ where: { code }, select: { id: true, isGroup: true } })
  if (exact && !exact.isGroup) return exact.id

  // إذا كان الكود قديماً (4 أرقام)، ابحث عن أول حساب فرعي غير تجميعي تحته
  const child = await tx.chartAccount.findFirst({
    where: { parentCode: code, isGroup: false },
    orderBy: { code: 'asc' },
    select: { id: true },
  })
  return child?.id ?? exact?.id ?? null
}

/**
 * التحقق من أن الفترة المالية لتاريخ القيد غير مقفلة
 */
export async function validateOpenFiscalPeriod(tx: Prisma.TransactionClient, date: Date): Promise<string | null> {
  const period = await tx.fiscalPeriod.findFirst({
    where: {
      startDate: { lte: date },
      endDate: { gte: date },
    },
    select: { id: true, name: true, isClosed: true },
  })

  if (period?.isClosed) {
    throw new Error(`لا يمكن تنفيذ قيد أو تعديله في فترة مالية مقفلة (${period.name}). يرجى فتح الفترة أولاً من شجرة الحسابات.`)
  }

  return period?.id ?? null
}

/**
 * التأكد من وجود الحسابات القياسية (للتوافق مع backfill-ledger.ts)
 */
export async function ensureStandardChartAccounts(tx: Prisma.TransactionClient) {
  const count = await tx.chartAccount.count({ where: { level: 4 } })
  if (count > 0) return

  for (const acc of Object.values(STANDARD_ACCOUNTS)) {
    const existing = await tx.chartAccount.findUnique({ where: { code: acc.code } })
    if (!existing) {
      await tx.chartAccount.create({
        data: {
          code: acc.code,
          name: acc.name,
          category: acc.category,
          type: acc.type,
          parentCode: acc.parentCode,
          level: 4,
          isGroup: false,
          isSystem: true,
          reportType: acc.category === 'REVENUE' || acc.category === 'EXPENSE' ? 'INCOME_STATEMENT' : 'BALANCE_SHEET',
          balance: 0,
          description: acc.name,
        },
      })
    }
  }
}

/**
 * تحديث رصيد حساب الشجرة
 */
export async function applyChartAccountDelta(
  tx: Prisma.TransactionClient,
  chartAccountId: string,
  debit: number,
  credit: number,
  reverse = false
) {
  const acc = await tx.chartAccount.findUnique({
    where: { id: chartAccountId },
    select: { id: true, type: true },
  })
  if (!acc) return

  const sign = reverse ? -1 : 1
  const delta = acc.type === 'DEBIT' ? (debit - credit) * sign : (credit - debit) * sign
  if (Math.abs(delta) < 0.001) return

  await tx.chartAccount.update({
    where: { id: acc.id },
    data: { balance: { increment: round2(delta) } },
  })
}

/**
 * محرك إنشاء قيد اليومية الآلي المتزن
 */
export async function createAutoJournalEntry(tx: Prisma.TransactionClient, params: CreateAutoEntryParams) {
  if (params.reference) {
    const existing = await tx.journalEntry.findFirst({
      where: { reference: params.reference, status: { not: 'REVERSED' } },
    })
    if (existing) return existing
  }

  const fiscalPeriodId = await validateOpenFiscalPeriod(tx, params.date)

  // تصفية السطور وتحويل العملة للعملة الأساسية (EGP)
  const preparedLines: Array<{
    chartAccountId: string | null
    costCenterId: string | null
    accountType: string
    accountId: string | null
    accountName: string
    debit: number
    credit: number
    currency: string
    exchangeRate: number
    foreignDebit: number
    foreignCredit: number
    notes: string | null
  }> = []

  for (const l of params.lines) {
    const rate = l.exchangeRate && l.exchangeRate > 0 ? l.exchangeRate : 1
    const curr = l.currency || 'EGP'
    const fDebit = round2(l.debit)
    const fCredit = round2(l.credit)
    const baseDebit = round2(fDebit * rate)
    const baseCredit = round2(fCredit * rate)

    if (baseDebit <= 0 && baseCredit <= 0) continue

    const resolvedChartId = l.chartAccountId || (await resolveAccountIdByCode(tx, l.accountCode))

    preparedLines.push({
      chartAccountId: resolvedChartId,
      costCenterId: l.costCenterId || null,
      accountType: l.accountType,
      accountId: l.accountId || null,
      accountName: l.accountName,
      debit: baseDebit,
      credit: baseCredit,
      currency: curr,
      exchangeRate: rate,
      foreignDebit: fDebit,
      foreignCredit: fCredit,
      notes: l.notes || null,
    })
  }

  if (preparedLines.length < 2) return null

  const totalDebit = round2(preparedLines.reduce((s, l) => s + l.debit, 0))
  const totalCredit = round2(preparedLines.reduce((s, l) => s + l.credit, 0))

  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    throw new Error(
      `فشل ترحيل القيد المحاسبي (${params.reference}): القيد غير متزن! المدين (${totalDebit}) ≠ الدائن (${totalCredit})`
    )
  }

  const entry = await tx.journalEntry.create({
    data: {
      date: params.date,
      description: params.description,
      reference: params.reference,
      totalAmount: totalDebit,
      status: 'POSTED',
      sourceType: params.sourceType || 'SYSTEM',
      sourceId: params.sourceId || null,
      fiscalPeriodId,
      userId: params.userId,
      lines: {
        create: preparedLines,
      },
    },
  })

  for (const line of preparedLines) {
    if (line.chartAccountId) {
      await applyChartAccountDelta(tx, line.chartAccountId, line.debit, line.credit, false)
    }
  }

  return entry
}

/**
 * حذف القيود الآلية المرتبطة بمرجع (عند تعديل أو إلغاء فاتورة) مع عكس أثرها على أرصدة الشجرة
 */
export async function removeAutoEntriesByReferences(tx: Prisma.TransactionClient, references: string[]) {
  if (!references || references.length === 0) return

  const entries = await tx.journalEntry.findMany({
    where: { reference: { in: references } },
    include: { lines: true },
  })

  for (const entry of entries) {
    if (entry.fiscalPeriodId) {
      const period = await tx.fiscalPeriod.findUnique({ where: { id: entry.fiscalPeriodId } })
      if (period?.isClosed) {
        throw new Error(`لا يمكن تعديل أو حذف قيد #${entry.entryNo} لانتمائه لفترة مالية مقفلة (${period.name})`)
      }
    }

    if (entry.status === 'POSTED') {
      for (const line of entry.lines) {
        if (line.chartAccountId) {
          await applyChartAccountDelta(tx, line.chartAccountId, line.debit, line.credit, true)
        }
      }
    }

    await tx.journalEntry.delete({ where: { id: entry.id } })
  }
}

// =========================================================================
// دوال الترحيل المتخصصة لجميع عمليات النظام
// =========================================================================

/**
 * 1. ترحيل فاتورة مبيعات (معرض أو بازار، مع دعم المرتجع السالب بالبازار والخصومات)
 */
export async function postSalesOrderToLedger(
  tx: Prisma.TransactionClient,
  data: {
    orderId: string
    orderNo: number
    customerId: string
    customerName: string
    totalAmount: number
    discountAmount?: number
    depositPaid: number
    safeId?: string | null
    safeName?: string | null
    cogsAmount: number
    isBazaar?: boolean
    costCenterId?: string | null
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)

  const isBazaarOrder = data.isBazaar ?? (data.customerName.includes('بازار') || (data.safeName || '').includes('بازار'))
  const revenueCode = isBazaarOrder ? ERP_CODES.SALES_BAZAAR : ERP_CODES.SALES_SHOWROOM
  const safeInfo = await resolveSafeChartAccount(tx, data.safeId, data.safeName)

  // حالة مرتجع بازار بالسالب
  if (data.totalAmount < 0) {
    const absRefund = Math.abs(round2(data.totalAmount))
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `مرتجع مبيعات بازار سريع أوردر #${data.orderNo}`,
      reference: `ORD-${data.orderNo}`,
      sourceType: isBazaarOrder ? 'BAZAAR' : 'ORDER',
      sourceId: data.orderId,
      userId: data.userId,
      lines: [
        {
          accountCode: ERP_CODES.SALES_RETURNS,
          accountName: 'مردودات ومسموحات المبيعات',
          accountType: 'REVENUE',
          costCenterId: data.costCenterId,
          debit: absRefund,
          credit: 0,
          notes: `مرتجع أوردر #${data.orderNo}`,
        },
        {
          chartAccountId: safeInfo.id,
          accountCode: safeInfo.code,
          accountName: safeInfo.name,
          accountType: 'SAFE',
          accountId: data.safeId || null,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: absRefund,
          notes: `رد نقدي لمرتجع أوردر #${data.orderNo}`,
        },
      ],
    })
    return
  }

  const netTotal = round2(data.totalAmount)
  if (netTotal <= 0) return

  const discountVal = round2(data.discountAmount || 0)
  const grossSales = round2(netTotal + discountVal)
  const paidVal = Math.min(netTotal, Math.max(0, round2(data.depositPaid)))
  const netDue = round2(netTotal - paidVal)

  const lines: AccountingLineInput[] = []

  if (paidVal > 0) {
    lines.push({
      chartAccountId: safeInfo.id,
      accountCode: safeInfo.code,
      accountName: safeInfo.name,
      accountType: 'SAFE',
      accountId: data.safeId || null,
      costCenterId: data.costCenterId,
      debit: paidVal,
      credit: 0,
      notes: `تحصيل نقدي أوردر #${data.orderNo}`,
    })
  }

  if (netDue > 0) {
    lines.push({
      accountCode: ERP_CODES.CUSTOMERS,
      accountName: `عميل: ${data.customerName}`,
      accountType: 'CUSTOMER',
      accountId: data.customerId,
      costCenterId: data.costCenterId,
      debit: netDue,
      credit: 0,
      notes: `مبيعات آجلة أوردر #${data.orderNo}`,
    })
  }

  if (discountVal > 0) {
    lines.push({
      accountCode: ERP_CODES.SALES_DISCOUNT,
      accountName: 'خصم مسموح به للعملاء',
      accountType: 'REVENUE',
      costCenterId: data.costCenterId,
      debit: discountVal,
      credit: 0,
      notes: `خصم فاتورة #${data.orderNo}`,
    })
  }

  lines.push({
    accountCode: revenueCode,
    accountName: isBazaarOrder ? 'مبيعات البازار المباشرة' : 'مبيعات المعرض والجملة',
    accountType: 'REVENUE',
    costCenterId: data.costCenterId,
    debit: 0,
    credit: grossSales,
    notes: `إيراد مبيعات أوردر #${data.orderNo}`,
  })

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: `فاتورة بيع أوردر #${data.orderNo} للعميل: ${data.customerName}`,
    reference: `ORD-${data.orderNo}`,
    sourceType: isBazaarOrder ? 'BAZAAR' : 'ORDER',
    sourceId: data.orderId,
    userId: data.userId,
    lines,
  })

  if (data.cogsAmount > 0) {
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `تكلفة البضاعة المباعة لأوردر #${data.orderNo}`,
      reference: `COGS-ORD-${data.orderNo}`,
      sourceType: isBazaarOrder ? 'BAZAAR' : 'ORDER',
      sourceId: data.orderId,
      userId: data.userId,
      lines: [
        {
          accountCode: ERP_CODES.COGS,
          accountName: 'تكلفة البضاعة المباعة (COGS)',
          accountType: 'EXPENSE',
          costCenterId: data.costCenterId,
          debit: round2(data.cogsAmount),
          credit: 0,
          notes: `تكلفة مبيعات أوردر #${data.orderNo}`,
        },
        {
          accountCode: ERP_CODES.INVENTORY_FINISHED,
          accountName: 'مخزون الإنتاج التام والبضائع',
          accountType: 'CHART_ACCOUNT',
          costCenterId: data.costCenterId,
          debit: 0,
          credit: round2(data.cogsAmount),
          notes: `خصم بضاعة أوردر #${data.orderNo} من المخزون`,
        },
      ],
    })
  }
}

/**
 * 2. ترحيل فاتورة مشتريات أو مرتجع مشتريات من مورد
 */
export async function postPurchaseInvoiceToLedger(
  tx: Prisma.TransactionClient,
  data: {
    invoiceNo: string
    invoiceId?: string
    invoiceType?: 'PURCHASE' | 'RETURN'
    vendorId: string
    vendorName: string
    totalAmount: number
    isCash: boolean
    safeId?: string | null
    safeName?: string | null
    costCenterId?: string | null
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const amt = round2(data.totalAmount)
  if (amt <= 0) return

  const isReturn = data.invoiceType === 'RETURN'
  const safeInfo = data.isCash && data.safeId ? await resolveSafeChartAccount(tx, data.safeId, data.safeName) : null

  if (!isReturn) {
    const lines: AccountingLineInput[] = [
      {
        accountCode: ERP_CODES.INVENTORY_FINISHED,
        accountName: 'مخزون الإنتاج التام والبضائع',
        accountType: 'CHART_ACCOUNT',
        costCenterId: data.costCenterId,
        debit: amt,
        credit: 0,
        notes: `إضافة مخزون مشتريات فاتورة #${data.invoiceNo}`,
      },
      safeInfo
        ? {
            chartAccountId: safeInfo.id,
            accountCode: safeInfo.code,
            accountName: safeInfo.name,
            accountType: 'SAFE',
            accountId: data.safeId || null,
            costCenterId: data.costCenterId,
            debit: 0,
            credit: amt,
            notes: `سداد نقدي فاتورة مشتريات #${data.invoiceNo}`,
          }
        : {
            accountCode: ERP_CODES.VENDORS,
            accountName: `مورد: ${data.vendorName}`,
            accountType: 'VENDOR',
            accountId: data.vendorId,
            costCenterId: data.costCenterId,
            debit: 0,
            credit: amt,
            notes: `استحقاق آجل فاتورة مشتريات #${data.invoiceNo}`,
          },
    ]

    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `فاتورة مشتريات #${data.invoiceNo} من المورد: ${data.vendorName}`,
      reference: `PUR-${data.invoiceNo}`,
      sourceType: 'PURCHASE',
      sourceId: data.invoiceId || data.invoiceNo,
      userId: data.userId,
      lines,
    })
  } else {
    // مرتجع مشتريات لمورد
    const lines: AccountingLineInput[] = [
      safeInfo
        ? {
            chartAccountId: safeInfo.id,
            accountCode: safeInfo.code,
            accountName: safeInfo.name,
            accountType: 'SAFE',
            accountId: data.safeId || null,
            costCenterId: data.costCenterId,
            debit: amt,
            credit: 0,
            notes: `استرداد نقدي لمرتجع مشتريات #${data.invoiceNo}`,
          }
        : {
            accountCode: ERP_CODES.VENDORS,
            accountName: `مورد: ${data.vendorName}`,
            accountType: 'VENDOR',
            accountId: data.vendorId,
            costCenterId: data.costCenterId,
            debit: amt,
            credit: 0,
            notes: `تخفيض حساب المورد لمرتجع مشتريات #${data.invoiceNo}`,
          },
      {
        accountCode: ERP_CODES.INVENTORY_FINISHED,
        accountName: 'مخزون الإنتاج التام والبضائع',
        accountType: 'CHART_ACCOUNT',
        costCenterId: data.costCenterId,
        debit: 0,
        credit: amt,
        notes: `خروج بضاعة مرتجع مشتريات #${data.invoiceNo}`,
      },
    ]

    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `مرتجع مشتريات #${data.invoiceNo} للمورد: ${data.vendorName}`,
      reference: `PUR-${data.invoiceNo}`,
      sourceType: 'PURCHASE_RETURN',
      sourceId: data.invoiceId || data.invoiceNo,
      userId: data.userId,
      lines,
    })
  }
}

/**
 * 3. ترحيل مرتجع مبيعات
 */
export async function postSalesReturnToLedger(
  tx: Prisma.TransactionClient,
  data: {
    returnNo: number
    returnId?: string
    customerId: string
    customerName: string
    refundAmount: number
    isCash: boolean
    safeId?: string | null
    safeName?: string | null
    cogsAmount: number
    costCenterId?: string | null
    currency?: string
    exchangeRate?: number
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const amt = round2(data.refundAmount)
  const currency = data.currency || 'EGP'
  const exchangeRate = currency === 'EGP' ? 1 : data.exchangeRate && data.exchangeRate > 0 ? data.exchangeRate : 1
  if (amt <= 0) return

  const safeInfo = data.isCash && data.safeId ? await resolveSafeChartAccount(tx, data.safeId, data.safeName) : null

  const lines: AccountingLineInput[] = [
    {
      accountCode: ERP_CODES.SALES_RETURNS,
      accountName: 'مردودات ومسموحات المبيعات',
      accountType: 'REVENUE',
      costCenterId: data.costCenterId,
      debit: amt,
      credit: 0,
      notes: `مردودات مبيعات إيصال #${data.returnNo}`,
      currency,
      exchangeRate,
    },
    safeInfo
      ? {
          chartAccountId: safeInfo.id,
          accountCode: safeInfo.code,
          accountName: safeInfo.name,
          accountType: 'SAFE',
          accountId: data.safeId || null,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: amt,
          notes: `رد نقدية لمرتجع مبيعات #${data.returnNo}`,
          currency,
          exchangeRate,
        }
      : {
          accountCode: ERP_CODES.CUSTOMERS,
          accountName: `عميل: ${data.customerName}`,
          accountType: 'CUSTOMER',
          accountId: data.customerId,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: amt,
          notes: `تخفيض مديونية العميل لمرتجع #${data.returnNo}`,
          currency,
          exchangeRate,
        },
  ]

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: `مرتجع مبيعات #${data.returnNo} للعميل: ${data.customerName}`,
    reference: `RET-${data.returnNo}`,
    sourceType: 'SALES_RETURN',
    sourceId: data.returnId || String(data.returnNo),
    userId: data.userId,
    lines,
  })

  if (data.cogsAmount > 0) {
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `إعادة بضاعة مرتجع #${data.returnNo} إلى المخزون`,
      reference: `COGS-RET-${data.returnNo}`,
      sourceType: 'SALES_RETURN',
      sourceId: data.returnId || String(data.returnNo),
      userId: data.userId,
      lines: [
        {
          accountCode: ERP_CODES.INVENTORY_FINISHED,
          accountName: 'مخزون الإنتاج التام والبضائع',
          accountType: 'CHART_ACCOUNT',
          costCenterId: data.costCenterId,
          debit: round2(data.cogsAmount),
          credit: 0,
          notes: `إرجاع بضاعة مرتجع #${data.returnNo} للمخزون`,
        },
        {
          accountCode: ERP_CODES.COGS,
          accountName: 'تكلفة البضاعة المباعة (COGS)',
          accountType: 'EXPENSE',
          costCenterId: data.costCenterId,
          debit: 0,
          credit: round2(data.cogsAmount),
          notes: `تخفيض تكلفة المبيعات لمرتجع #${data.returnNo}`,
        },
      ],
    })
  }
}

/**
 * 4. ترحيل سندات القبض والصرف والمصروفات والتحويلات (مع دعم اختيار حساب المصروف ومركز التكلفة والعملة)
 */
export async function postPaymentToLedger(
  tx: Prisma.TransactionClient,
  data: {
    receiptNo: number
    paymentId?: string
    type: 'IN' | 'OUT' | 'TRANSFER'
    partyType: 'CUSTOMER' | 'VENDOR' | 'EMPLOYEE' | 'EXPENSE'
    partyId?: string | null
    partyName?: string | null
    amount: number
    currency?: string
    exchangeRate?: number
    safeId: string
    safeName: string
    targetSafeId?: string | null
    targetSafeName?: string | null
    expenseChartAccountId?: string | null
    expenseAccountName?: string | null
    costCenterId?: string | null
    description?: string | null
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)

  const amt = round2(data.amount)
  if (amt <= 0) return

  const safeFrom = await resolveSafeChartAccount(tx, data.safeId, data.safeName)
  const ref = `PAY-${data.receiptNo}`
  const lines: AccountingLineInput[] = []

  if (data.type === 'TRANSFER' && data.targetSafeId) {
    const safeTo = await resolveSafeChartAccount(tx, data.targetSafeId, data.targetSafeName)
    lines.push(
      {
        chartAccountId: safeTo.id,
        accountCode: safeTo.code,
        accountName: safeTo.name,
        accountType: 'SAFE',
        accountId: data.targetSafeId,
        costCenterId: data.costCenterId,
        debit: amt,
        credit: 0,
        currency: data.currency,
        exchangeRate: data.exchangeRate,
        notes: `تحويل وارد من ${data.safeName}`,
      },
      {
        chartAccountId: safeFrom.id,
        accountCode: safeFrom.code,
        accountName: safeFrom.name,
        accountType: 'SAFE',
        accountId: data.safeId,
        costCenterId: data.costCenterId,
        debit: 0,
        credit: amt,
        currency: data.currency,
        exchangeRate: data.exchangeRate,
        notes: `تحويل صادر إلى ${data.targetSafeName}`,
      }
    )
  } else if (data.partyType === 'CUSTOMER') {
    if (data.type === 'IN') {
      lines.push(
        {
          chartAccountId: safeFrom.id,
          accountCode: safeFrom.code,
          accountName: safeFrom.name,
          accountType: 'SAFE',
          accountId: data.safeId,
          costCenterId: data.costCenterId,
          debit: amt,
          credit: 0,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: `تحصيل نقدي من العميل: ${data.partyName}`,
        },
        {
          accountCode: ERP_CODES.CUSTOMERS,
          accountName: `عميل: ${data.partyName}`,
          accountType: 'CUSTOMER',
          accountId: data.partyId,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: amt,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: 'سداد مديونية العميل',
        }
      )
    } else {
      lines.push(
        {
          accountCode: ERP_CODES.CUSTOMERS,
          accountName: `عميل: ${data.partyName}`,
          accountType: 'CUSTOMER',
          accountId: data.partyId,
          costCenterId: data.costCenterId,
          debit: amt,
          credit: 0,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: 'صرف / رد نقدي للعميل',
        },
        {
          chartAccountId: safeFrom.id,
          accountCode: safeFrom.code,
          accountName: safeFrom.name,
          accountType: 'SAFE',
          accountId: data.safeId,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: amt,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: `صرف للعميل: ${data.partyName}`,
        }
      )
    }
  } else if (data.partyType === 'VENDOR') {
    if (data.type === 'OUT') {
      lines.push(
        {
          accountCode: ERP_CODES.VENDORS,
          accountName: `مورد: ${data.partyName}`,
          accountType: 'VENDOR',
          accountId: data.partyId,
          costCenterId: data.costCenterId,
          debit: amt,
          credit: 0,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: 'سداد مستحقات المورد',
        },
        {
          chartAccountId: safeFrom.id,
          accountCode: safeFrom.code,
          accountName: safeFrom.name,
          accountType: 'SAFE',
          accountId: data.safeId,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: amt,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: `صرف نقدي للمورد: ${data.partyName}`,
        }
      )
    } else {
      // استرداد نقدي من مورد
      lines.push(
        {
          chartAccountId: safeFrom.id,
          accountCode: safeFrom.code,
          accountName: safeFrom.name,
          accountType: 'SAFE',
          accountId: data.safeId,
          costCenterId: data.costCenterId,
          debit: amt,
          credit: 0,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: `استرداد نقدي من المورد: ${data.partyName}`,
        },
        {
          accountCode: ERP_CODES.VENDORS,
          accountName: `مورد: ${data.partyName}`,
          accountType: 'VENDOR',
          accountId: data.partyId,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: amt,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: 'استرداد نقدي من المورد',
        }
      )
    }
  } else if (data.partyType === 'EMPLOYEE') {
    if (data.type === 'OUT') {
      lines.push(
        {
          accountCode: ERP_CODES.EMPLOYEE_ADVANCES,
          accountName: `ذمم/سلف موظف: ${data.partyName}`,
          accountType: 'EMPLOYEE',
          accountId: data.partyId,
          costCenterId: data.costCenterId,
          debit: amt,
          credit: 0,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: data.description || 'سلفة / صرف نقدي للموظف',
        },
        {
          chartAccountId: safeFrom.id,
          accountCode: safeFrom.code,
          accountName: safeFrom.name,
          accountType: 'SAFE',
          accountId: data.safeId,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: amt,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: `صرف نقدية للموظف: ${data.partyName}`,
        }
      )
    } else {
      lines.push(
        {
          chartAccountId: safeFrom.id,
          accountCode: safeFrom.code,
          accountName: safeFrom.name,
          accountType: 'SAFE',
          accountId: data.safeId,
          costCenterId: data.costCenterId,
          debit: amt,
          credit: 0,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: `توريد / سداد سلفة من الموظف: ${data.partyName}`,
        },
        {
          accountCode: ERP_CODES.EMPLOYEE_ADVANCES,
          accountName: `ذمم/سلف موظف: ${data.partyName}`,
          accountType: 'EMPLOYEE',
          accountId: data.partyId,
          costCenterId: data.costCenterId,
          debit: 0,
          credit: amt,
          currency: data.currency,
          exchangeRate: data.exchangeRate,
          notes: 'سداد سلفة موظف',
        }
      )
    }
  } else if (data.partyType === 'EXPENSE') {
    // مصروف محدد من الشجرة أو عام
    lines.push(
      {
        chartAccountId: data.expenseChartAccountId || null,
        accountCode: data.expenseChartAccountId ? undefined : ERP_CODES.EXP_GENERAL,
        accountName: data.expenseAccountName || 'مصروفات نثرية وضيافة وإدارية',
        accountType: 'EXPENSE',
        costCenterId: data.costCenterId,
        debit: amt,
        credit: 0,
        currency: data.currency,
        exchangeRate: data.exchangeRate,
        notes: data.description || 'مصروفات تشغيلية',
      },
      {
        chartAccountId: safeFrom.id,
        accountCode: safeFrom.code,
        accountName: safeFrom.name,
        accountType: 'SAFE',
        accountId: data.safeId,
        costCenterId: data.costCenterId,
        debit: 0,
        credit: amt,
        currency: data.currency,
        exchangeRate: data.exchangeRate,
        notes: 'صرف مصروفات من الخزنة',
      }
    )
  }

  if (lines.length >= 2) {
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: data.description || `سند نقدي رقم #${data.receiptNo}`,
      reference: ref,
      sourceType: 'PAYMENT',
      sourceId: data.paymentId || String(data.receiptNo),
      userId: data.userId,
      lines,
    })
  }
}

/**
 * 5. ترحيل الأوراق المالية والشيكات (استلام/إصدار - تحصيل - ارتداد)
 */
export async function postCheckActionToLedger(
  tx: Prisma.TransactionClient,
  data: {
    action: 'CREATE' | 'COLLECT' | 'BOUNCE'
    checkId: string
    checkNo: string
    checkType: 'RECEIVABLE' | 'PAYABLE'
    amount: number
    partyType: 'CUSTOMER' | 'VENDOR'
    partyId: string
    partyName: string
    destinationType?: 'BANK' | 'SAFE'
    destinationId?: string
    destinationName?: string
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const amt = round2(data.amount)
  if (amt <= 0) return

  const isRec = data.checkType === 'RECEIVABLE'
  const partyLine =
    data.partyType === 'CUSTOMER'
      ? { accountCode: ERP_CODES.CUSTOMERS, accountName: `عميل: ${data.partyName}`, accountType: 'CUSTOMER' as const, accountId: data.partyId }
      : { accountCode: ERP_CODES.VENDORS, accountName: `مورد: ${data.partyName}`, accountType: 'VENDOR' as const, accountId: data.partyId }

  if (data.action === 'CREATE') {
    const checkAccCode = isRec ? ERP_CODES.CHECKS_RECEIVABLE : ERP_CODES.CHECKS_PAYABLE
    const checkAccName = isRec ? 'أوراق قبض بالمحفظة' : 'أوراق دفع (شيكات صادرة)'

    const lines: AccountingLineInput[] = isRec
      ? [
          { accountCode: checkAccCode, accountName: checkAccName, accountType: 'CHART_ACCOUNT', debit: amt, credit: 0, notes: `شيك قبض #${data.checkNo}` },
          { ...partyLine, debit: 0, credit: amt, notes: `شيك وارد #${data.checkNo}` },
        ]
      : [
          { ...partyLine, debit: amt, credit: 0, notes: `سداد بشيك صادر #${data.checkNo}` },
          { accountCode: checkAccCode, accountName: checkAccName, accountType: 'CHART_ACCOUNT', debit: 0, credit: amt, notes: `شيك دفع #${data.checkNo}` },
        ]

    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `${isRec ? 'استلام شيك قبض' : 'إصدار شيك دفع'} #${data.checkNo} - ${data.partyName}`,
      reference: `CHK-NEW-${data.checkNo}-${data.checkId.slice(-4)}`,
      sourceType: 'CHECK',
      sourceId: data.checkId,
      userId: data.userId,
      lines,
    })
  } else if (data.action === 'COLLECT' && data.destinationId) {
    const channel =
      data.destinationType === 'BANK'
        ? await resolveBankChartAccount(tx, data.destinationId, data.destinationName)
        : await resolveSafeChartAccount(tx, data.destinationId, data.destinationName)

    const channelType = data.destinationType === 'BANK' ? ('BANK' as const) : ('SAFE' as const)
    const checkAccCode = isRec ? ERP_CODES.CHECKS_RECEIVABLE : ERP_CODES.CHECKS_PAYABLE
    const checkAccName = isRec ? 'أوراق قبض بالمحفظة' : 'أوراق دفع (شيكات صادرة)'

    const lines: AccountingLineInput[] = isRec
      ? [
          { chartAccountId: channel.id, accountCode: channel.code, accountName: channel.name, accountType: channelType, accountId: data.destinationId, debit: amt, credit: 0, notes: `تحصيل شيك #${data.checkNo}` },
          { accountCode: checkAccCode, accountName: checkAccName, accountType: 'CHART_ACCOUNT', debit: 0, credit: amt, notes: `إقفال ورقة قبض #${data.checkNo}` },
        ]
      : [
          { accountCode: checkAccCode, accountName: checkAccName, accountType: 'CHART_ACCOUNT', debit: amt, credit: 0, notes: `صرف ورقة دفع #${data.checkNo}` },
          { chartAccountId: channel.id, accountCode: channel.code, accountName: channel.name, accountType: channelType, accountId: data.destinationId, debit: 0, credit: amt, notes: `خصم شيك #${data.checkNo}` },
        ]

    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `تحصيل وتسوية شيك #${data.checkNo}`,
      reference: `CHK-COL-${data.checkNo}-${data.checkId.slice(-4)}`,
      sourceType: 'CHECK',
      sourceId: data.checkId,
      userId: data.userId,
      lines,
    })
  } else if (data.action === 'BOUNCE') {
    const checkAccCode = isRec ? ERP_CODES.CHECKS_RECEIVABLE : ERP_CODES.CHECKS_PAYABLE
    const checkAccName = isRec ? 'أوراق قبض بالمحفظة' : 'أوراق دفع (شيكات صادرة)'

    const lines: AccountingLineInput[] = isRec
      ? [
          { ...partyLine, debit: amt, credit: 0, notes: `ارتداد شيك مرفوض #${data.checkNo}` },
          { accountCode: checkAccCode, accountName: checkAccName, accountType: 'CHART_ACCOUNT', debit: 0, credit: amt, notes: `إلغاء ورقة قبض مرتدة #${data.checkNo}` },
        ]
      : [
          { accountCode: checkAccCode, accountName: checkAccName, accountType: 'CHART_ACCOUNT', debit: amt, credit: 0, notes: `إلغاء ورقة دفع مرتدة #${data.checkNo}` },
          { ...partyLine, debit: 0, credit: amt, notes: `إعادة مديونية شيك مرفوض #${data.checkNo}` },
        ]

    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `ارتداد ورفض شيك #${data.checkNo} - ${data.partyName}`,
      reference: `CHK-BNC-${data.checkNo}-${data.checkId.slice(-4)}`,
      sourceType: 'CHECK',
      sourceId: data.checkId,
      userId: data.userId,
      lines,
    })
  }
}

/**
 * 6. ترحيل شراء أصل ثابت رأسمالي
 */
export async function postFixedAssetToLedger(
  tx: Prisma.TransactionClient,
  data: {
    assetId: string
    assetCode: string
    assetName: string
    category: string
    cost: number
    paymentMethod: 'CASH_SAFE' | 'BANK' | 'DEBTOR_CREDIT' | 'VENDOR_CREDIT'
    paymentTargetId: string
    paymentTargetName?: string
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const amt = round2(data.cost)
  if (amt <= 0) return

  let assetAccCode: string = ERP_CODES.ASSET_MACHINERY
  if (data.category.includes('سيار')) assetAccCode = ERP_CODES.ASSET_VEHICLES
  else if (data.category.includes('إلكترون')) assetAccCode = ERP_CODES.ASSET_ELECTRONICS
  else if (data.category.includes('أثاث')) assetAccCode = ERP_CODES.ASSET_FURNITURE

  let creditLine: AccountingLineInput
  if (data.paymentMethod === 'CASH_SAFE') {
    const safe = await resolveSafeChartAccount(tx, data.paymentTargetId, data.paymentTargetName)
    creditLine = { chartAccountId: safe.id, accountCode: safe.code, accountName: safe.name, accountType: 'SAFE', accountId: data.paymentTargetId, debit: 0, credit: amt }
  } else if (data.paymentMethod === 'BANK') {
    const bank = await resolveBankChartAccount(tx, data.paymentTargetId, data.paymentTargetName)
    creditLine = { chartAccountId: bank.id, accountCode: bank.code, accountName: bank.name, accountType: 'BANK', accountId: data.paymentTargetId, debit: 0, credit: amt }
  } else if (data.paymentMethod === 'DEBTOR_CREDIT') {
    creditLine = { accountCode: ERP_CODES.LOANS_CREDITORS, accountName: `دائن ممول: ${data.paymentTargetName || ''}`, accountType: 'OTHER_ACCOUNT', accountId: data.paymentTargetId, debit: 0, credit: amt }
  } else {
    creditLine = { accountCode: ERP_CODES.VENDORS, accountName: `مورد أصل: ${data.paymentTargetName || ''}`, accountType: 'VENDOR', accountId: data.paymentTargetId, debit: 0, credit: amt }
  }

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: `شراء أصل ثابت: ${data.assetName} (${data.assetCode})`,
    reference: `AST-${data.assetCode}`,
    sourceType: 'ASSET',
    sourceId: data.assetId,
    userId: data.userId,
    lines: [
      { accountCode: assetAccCode, accountName: `${data.category} (${data.assetName})`, accountType: 'CHART_ACCOUNT', debit: amt, credit: 0, notes: `إثبات أصل ${data.assetCode}` },
      creditLine,
    ],
  })
}

/**
 * 7. ترحيل حركات الدائنون والمدينون والشركاء والقروض
 */
export async function postOtherAccountToLedger(
  tx: Prisma.TransactionClient,
  data: {
    action: 'LOAN_IN' | 'LOAN_OUT' | 'DIRECT_VENDOR'
    accountId: string
    accountName: string
    accountCategory: 'CREDITOR' | 'DEBTOR' | 'PARTNER'
    amount: number
    channelType?: 'SAFE' | 'BANK'
    channelId?: string
    channelName?: string
    vendorId?: string
    vendorName?: string
    reference: string
    description: string
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const amt = round2(data.amount)
  if (amt <= 0) return

  const otherAccCode =
    data.accountCategory === 'PARTNER'
      ? ERP_CODES.PARTNERS_CURRENT
      : data.accountCategory === 'DEBTOR'
      ? ERP_CODES.OTHER_DEBTORS
      : ERP_CODES.LOANS_CREDITORS

  const otherLineBase = {
    accountCode: otherAccCode,
    accountName: `${data.accountName}`,
    accountType: 'OTHER_ACCOUNT' as const,
    accountId: data.accountId,
  }

  if (data.action === 'DIRECT_VENDOR' && data.vendorId) {
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: data.description,
      reference: data.reference,
      sourceType: 'PAYMENT',
      sourceId: data.accountId,
      userId: data.userId,
      lines: [
        { accountCode: ERP_CODES.VENDORS, accountName: `مورد: ${data.vendorName}`, accountType: 'VENDOR', accountId: data.vendorId, debit: amt, credit: 0, notes: 'سداد مباشر للمورد' },
        { ...otherLineBase, debit: 0, credit: amt, notes: `سداد نيابة عن الشركة` },
      ],
    })
    return
  }

  if (!data.channelId) return
  const channel =
    data.channelType === 'BANK'
      ? await resolveBankChartAccount(tx, data.channelId, data.channelName)
      : await resolveSafeChartAccount(tx, data.channelId, data.channelName)
  const channelType = data.channelType === 'BANK' ? ('BANK' as const) : ('SAFE' as const)

  const lines: AccountingLineInput[] =
    data.action === 'LOAN_IN'
      ? [
          { chartAccountId: channel.id, accountCode: channel.code, accountName: channel.name, accountType: channelType, accountId: data.channelId, debit: amt, credit: 0 },
          { ...otherLineBase, debit: 0, credit: amt },
        ]
      : [
          { ...otherLineBase, debit: amt, credit: 0 },
          { chartAccountId: channel.id, accountCode: channel.code, accountName: channel.name, accountType: channelType, accountId: data.channelId, debit: 0, credit: amt },
        ]

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: data.description,
    reference: data.reference,
    sourceType: 'PAYMENT',
    sourceId: data.accountId,
    userId: data.userId,
    lines,
  })
}

/**
 * 8. ترحيل تسوية الجرد المخزني (زيادة أو عجز مخزون)
 */
export async function postInventoryAuditToLedger(
  tx: Prisma.TransactionClient,
  data: {
    auditId: string
    auditNo: number
    warehouseName?: string
    netCostDiff: number // موجب = زيادة بالمخزون، سالب = عجز بالمخزون
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const absDiff = round2(Math.abs(data.netCostDiff))
  if (absDiff <= 0) return

  const isSurplus = data.netCostDiff > 0
  const lines: AccountingLineInput[] = isSurplus
    ? [
        { accountCode: ERP_CODES.INVENTORY_FINISHED, accountName: 'مخزون الإنتاج التام والبضائع', accountType: 'CHART_ACCOUNT', debit: absDiff, credit: 0, notes: `زيادة جرد #${data.auditNo}` },
        { accountCode: ERP_CODES.OTHER_REVENUE_SURPLUS, accountName: 'إيرادات متنوعة وزيادة جرد المخزون', accountType: 'REVENUE', debit: 0, credit: absDiff, notes: `تسوية زيادة جرد #${data.auditNo}` },
      ]
    : [
        { accountCode: ERP_CODES.INVENTORY_SHORTAGE, accountName: 'عجز وتوالف المخزون (تسويات الجرد)', accountType: 'EXPENSE', debit: absDiff, credit: 0, notes: `عجز جرد #${data.auditNo}` },
        { accountCode: ERP_CODES.INVENTORY_FINISHED, accountName: 'مخزون الإنتاج التام والبضائع', accountType: 'CHART_ACCOUNT', debit: 0, credit: absDiff, notes: `تسوية عجز جرد #${data.auditNo}` },
      ]

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: `تسوية جرد مخزني رقم #${data.auditNo} (${data.warehouseName || 'المخزن الرئيسي'})`,
    reference: `AUD-${data.auditNo}`,
    sourceType: 'AUDIT',
    sourceId: data.auditId,
    userId: data.userId,
    lines,
  })
}

/**
 * 9. ترحيل استحقاق راتب موظف
 */
export async function postSalaryAccrualToLedger(
  tx: Prisma.TransactionClient,
  data: {
    employeeId: string
    employeeName: string
    amount: number
    description: string
    date: Date
    userId: string
    reference: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const amt = round2(data.amount)
  if (amt <= 0) return

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: `${data.description} (${data.employeeName})`,
    reference: data.reference,
    sourceType: 'SYSTEM',
    sourceId: data.employeeId,
    userId: data.userId,
    lines: [
      { accountCode: ERP_CODES.EXP_SALARIES, accountName: 'رواتب وأجور وحوافز الموظفين', accountType: 'EXPENSE', debit: amt, credit: 0, notes: data.description },
      { accountCode: ERP_CODES.SALARIES_PAYABLE, accountName: `رواتب مستحقة: ${data.employeeName}`, accountType: 'EMPLOYEE', accountId: data.employeeId, debit: 0, credit: amt, notes: 'استحقاق راتب' },
    ],
  })
}


// =========================================================================
// Phase 1: Regular sales order posting with split deposits and return lines
// =========================================================================

export interface SalesDepositSplit {
  safeId: string
  safeName?: string | null
  amount: number // positive = cash received, negative = cash refunded
}

export interface PostRegularSalesOrderParams {
  orderId: string
  orderNo: number
  customerId: string
  customerName: string
  /** Net invoice total after discounts and after deducting negative return lines. */
  netTotalAmount: number
  /** Gross value of positive sale lines before discount. */
  grossSalesAmount: number
  /** Discount on positive sale lines. */
  salesDiscountAmount: number
  /** Gross value of negative return lines before their discount. */
  salesReturnsGrossAmount: number
  /** Discount that had been granted on the negative return lines. */
  salesReturnsDiscountAmount: number
  depositSplits: SalesDepositSplit[]
  cogsAmount: number
  returnedCogsAmount: number
  currency?: string
  exchangeRate?: number
  costCenterId?: string | null
  date: Date
  userId: string
}

/**
 * Posts a regular (non-bazaar) sales order to the general ledger.
 *
 * Journal 1 (ORD-<orderNo>):
 *   Dr Safes (each positive split) / Customer (net amount still due)
 *   Dr Sales returns (gross) / Sales discount granted
 *     Cr Sales revenue (gross)
 *     Cr Safes (each negative/refund split) / Customer (credit balance)
 *     Cr Sales discount reversed on returned lines
 *
 * Journal 2 (COGS-ORD-<orderNo>):
 *   Dr COGS / Cr Inventory for sold lines
 *   Dr Inventory / Cr COGS for returned lines
 */
export async function postRegularSalesOrderToLedger(
  tx: Prisma.TransactionClient,
  data: PostRegularSalesOrderParams
) {
  await ensureStandardChartAccounts(tx)

  const currency = data.currency || 'EGP'
  const exchangeRate = currency === 'EGP' ? 1 : data.exchangeRate && data.exchangeRate > 0 ? data.exchangeRate : 1
  const netTotal = round2(data.netTotalAmount)
  const grossSales = round2(data.grossSalesAmount)
  const salesDiscount = round2(data.salesDiscountAmount)
  const returnsGross = round2(data.salesReturnsGrossAmount)
  const returnsDiscount = round2(data.salesReturnsDiscountAmount)
  const depositNet = round2((data.depositSplits || []).reduce((sum, split) => sum + (Number(split.amount) || 0), 0))
  const customerDue = round2(netTotal - depositNet)

  const lines: AccountingLineInput[] = []

  for (const split of data.depositSplits || []) {
    const amount = round2(split.amount)
    if (amount === 0 || !split.safeId) continue
    const safeInfo = await resolveSafeChartAccount(tx, split.safeId, split.safeName)
    lines.push({
      chartAccountId: safeInfo.id,
      accountCode: safeInfo.code,
      accountName: safeInfo.name,
      accountType: 'SAFE',
      accountId: split.safeId,
      costCenterId: data.costCenterId,
      debit: amount > 0 ? amount : 0,
      credit: amount < 0 ? Math.abs(amount) : 0,
      currency,
      exchangeRate,
      notes: amount > 0 ? `تحصيل نقدي أوردر #${data.orderNo}` : `رد نقدي أوردر #${data.orderNo}`,
    })
  }

  if (customerDue > 0) {
    lines.push({
      accountCode: ERP_CODES.CUSTOMERS,
      accountName: `عميل: ${data.customerName}`,
      accountType: 'CUSTOMER',
      accountId: data.customerId,
      costCenterId: data.costCenterId,
      debit: customerDue,
      credit: 0,
      currency,
      exchangeRate,
      notes: `مبيعات آجلة أوردر #${data.orderNo}`,
    })
  } else if (customerDue < 0) {
    lines.push({
      accountCode: ERP_CODES.CUSTOMERS,
      accountName: `عميل: ${data.customerName}`,
      accountType: 'CUSTOMER',
      accountId: data.customerId,
      costCenterId: data.costCenterId,
      debit: 0,
      credit: Math.abs(customerDue),
      currency,
      exchangeRate,
      notes: `رصيد دائن للعميل من أوردر #${data.orderNo}`,
    })
  }

  if (returnsGross > 0) {
    lines.push({
      accountCode: ERP_CODES.SALES_RETURNS,
      accountName: 'مردودات ومسموحات المبيعات',
      accountType: 'REVENUE',
      costCenterId: data.costCenterId,
      debit: returnsGross,
      credit: 0,
      currency,
      exchangeRate,
      notes: `أصناف مرتجعة داخل أوردر #${data.orderNo}`,
    })
  }

  if (salesDiscount > 0) {
    lines.push({
      accountCode: ERP_CODES.SALES_DISCOUNT,
      accountName: 'خصم مسموح به للعملاء',
      accountType: 'REVENUE',
      costCenterId: data.costCenterId,
      debit: salesDiscount,
      credit: 0,
      currency,
      exchangeRate,
      notes: `خصم فاتورة #${data.orderNo}`,
    })
  }

  if (grossSales > 0) {
    lines.push({
      accountCode: ERP_CODES.SALES_SHOWROOM,
      accountName: 'مبيعات المعرض والجملة',
      accountType: 'REVENUE',
      costCenterId: data.costCenterId,
      debit: 0,
      credit: grossSales,
      currency,
      exchangeRate,
      notes: `إيراد مبيعات أوردر #${data.orderNo}`,
    })
  }

  if (returnsDiscount > 0) {
    lines.push({
      accountCode: ERP_CODES.SALES_DISCOUNT,
      accountName: 'خصم مسموح به للعملاء',
      accountType: 'REVENUE',
      costCenterId: data.costCenterId,
      debit: 0,
      credit: returnsDiscount,
      currency,
      exchangeRate,
      notes: `عكس خصم أصناف مرتجعة أوردر #${data.orderNo}`,
    })
  }

  if (lines.length >= 2) {
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `فاتورة بيع أوردر #${data.orderNo} للعميل: ${data.customerName}`,
      reference: `ORD-${data.orderNo}`,
      sourceType: 'ORDER',
      sourceId: data.orderId,
      userId: data.userId,
      lines,
    })
  }

  const cogs = round2(data.cogsAmount)
  const returnedCogs = round2(data.returnedCogsAmount)
  const cogsLines: AccountingLineInput[] = []

  if (cogs > 0) {
    cogsLines.push(
      {
        accountCode: ERP_CODES.COGS,
        accountName: 'تكلفة البضاعة المباعة (COGS)',
        accountType: 'EXPENSE',
        costCenterId: data.costCenterId,
        debit: cogs,
        credit: 0,
        currency: 'EGP',
        exchangeRate: 1,
        notes: `تكلفة مبيعات أوردر #${data.orderNo}`,
      },
      {
        accountCode: ERP_CODES.INVENTORY_FINISHED,
        accountName: 'مخزون الإنتاج التام والبضائع',
        accountType: 'CHART_ACCOUNT',
        costCenterId: data.costCenterId,
        debit: 0,
        credit: cogs,
        currency: 'EGP',
        exchangeRate: 1,
        notes: `خصم بضاعة أوردر #${data.orderNo} من المخزون`,
      }
    )
  }

  if (returnedCogs > 0) {
    cogsLines.push(
      {
        accountCode: ERP_CODES.INVENTORY_FINISHED,
        accountName: 'مخزون الإنتاج التام والبضائع',
        accountType: 'CHART_ACCOUNT',
        costCenterId: data.costCenterId,
        debit: returnedCogs,
        credit: 0,
        currency: 'EGP',
        exchangeRate: 1,
        notes: `إرجاع بضاعة أوردر #${data.orderNo} إلى المخزون`,
      },
      {
        accountCode: ERP_CODES.COGS,
        accountName: 'تكلفة البضاعة المباعة (COGS)',
        accountType: 'EXPENSE',
        costCenterId: data.costCenterId,
        debit: 0,
        credit: returnedCogs,
        currency: 'EGP',
        exchangeRate: 1,
        notes: `عكس تكلفة أصناف مرتجعة أوردر #${data.orderNo}`,
      }
    )
  }

  if (cogsLines.length >= 2) {
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `تكلفة البضاعة المباعة لأوردر #${data.orderNo}`,
      reference: `COGS-ORD-${data.orderNo}`,
      sourceType: 'ORDER',
      sourceId: data.orderId,
      userId: data.userId,
      lines: cogsLines,
    })
  }
}

// =========================================================================
// Phase 3: Exchange sale and exchange cash-difference posting
// =========================================================================

export async function postExchangeSaleToLedger(
  tx: Prisma.TransactionClient,
  data: {
    returnNo: number
    returnId: string
    customerId: string
    customerName: string
    exchangeAmount: number
    cogsAmount: number
    currency?: string
    exchangeRate?: number
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const amount = round2(data.exchangeAmount)
  const currency = data.currency || 'EGP'
  const exchangeRate = currency === 'EGP' ? 1 : data.exchangeRate && data.exchangeRate > 0 ? data.exchangeRate : 1

  if (amount > 0) {
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `صرف أصناف بديلة لاستبدال #${data.returnNo} للعميل: ${data.customerName}`,
      reference: `EXCH-${data.returnNo}`,
      sourceType: 'SALES_RETURN',
      sourceId: data.returnId,
      userId: data.userId,
      lines: [
        {
          accountCode: ERP_CODES.CUSTOMERS,
          accountName: `عميل: ${data.customerName}`,
          accountType: 'CUSTOMER',
          accountId: data.customerId,
          debit: amount,
          credit: 0,
          currency,
          exchangeRate,
          notes: `مبيعات استبدال #${data.returnNo}`,
        },
        {
          accountCode: ERP_CODES.SALES_SHOWROOM,
          accountName: 'مبيعات المعرض والجملة',
          accountType: 'REVENUE',
          debit: 0,
          credit: amount,
          currency,
          exchangeRate,
          notes: `إيراد استبدال #${data.returnNo}`,
        },
      ],
    })
  }

  const cogs = round2(data.cogsAmount)
  if (cogs > 0) {
    await createAutoJournalEntry(tx, {
      date: data.date,
      description: `تكلفة البضاعة البديلة لاستبدال #${data.returnNo}`,
      reference: `COGS-EXCH-${data.returnNo}`,
      sourceType: 'SALES_RETURN',
      sourceId: data.returnId,
      userId: data.userId,
      lines: [
        {
          accountCode: ERP_CODES.COGS,
          accountName: 'تكلفة البضاعة المباعة (COGS)',
          accountType: 'EXPENSE',
          debit: cogs,
          credit: 0,
          currency: 'EGP',
          exchangeRate: 1,
        },
        {
          accountCode: ERP_CODES.INVENTORY_FINISHED,
          accountName: 'مخزون الإنتاج التام والبضائع',
          accountType: 'CHART_ACCOUNT',
          debit: 0,
          credit: cogs,
          currency: 'EGP',
          exchangeRate: 1,
        },
      ],
    })
  }
}

export async function postExchangeDifferenceToLedger(
  tx: Prisma.TransactionClient,
  data: {
    returnNo: number
    returnId: string
    customerId: string
    customerName: string
    safeId: string
    safeName?: string | null
    differenceAmount: number // positive = customer pays, negative = customer is refunded
    currency?: string
    exchangeRate?: number
    date: Date
    userId: string
  }
) {
  const difference = round2(data.differenceAmount)
  if (difference === 0 || !data.safeId) return

  await ensureStandardChartAccounts(tx)
  const safeInfo = await resolveSafeChartAccount(tx, data.safeId, data.safeName)
  const amount = Math.abs(difference)
  const currency = data.currency || 'EGP'
  const exchangeRate = currency === 'EGP' ? 1 : data.exchangeRate && data.exchangeRate > 0 ? data.exchangeRate : 1

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: `تسوية فرق نقدي لاستبدال #${data.returnNo}`,
    reference: `EXCH-PAY-${data.returnNo}`,
    sourceType: 'SALES_RETURN',
    sourceId: data.returnId,
    userId: data.userId,
    lines:
      difference > 0
        ? [
            {
              chartAccountId: safeInfo.id,
              accountCode: safeInfo.code,
              accountName: safeInfo.name,
              accountType: 'SAFE',
              accountId: data.safeId,
              debit: amount,
              credit: 0,
              currency,
              exchangeRate,
              notes: `تحصيل فرق استبدال #${data.returnNo}`,
            },
            {
              accountCode: ERP_CODES.CUSTOMERS,
              accountName: `عميل: ${data.customerName}`,
              accountType: 'CUSTOMER',
              accountId: data.customerId,
              debit: 0,
              credit: amount,
              currency,
              exchangeRate,
              notes: `تسوية فرق استبدال #${data.returnNo}`,
            },
          ]
        : [
            {
              accountCode: ERP_CODES.CUSTOMERS,
              accountName: `عميل: ${data.customerName}`,
              accountType: 'CUSTOMER',
              accountId: data.customerId,
              debit: amount,
              credit: 0,
              currency,
              exchangeRate,
              notes: `تسوية فرق استبدال #${data.returnNo}`,
            },
            {
              chartAccountId: safeInfo.id,
              accountCode: safeInfo.code,
              accountName: safeInfo.name,
              accountType: 'SAFE',
              accountId: data.safeId,
              debit: 0,
              credit: amount,
              currency,
              exchangeRate,
              notes: `رد فرق استبدال #${data.returnNo}`,
            },
          ],
  })
}

// =========================================================================
// Phase 4: Employee salary payment / advance posting
// =========================================================================

export async function postEmployeePaymentToLedger(
  tx: Prisma.TransactionClient,
  data: {
    receiptNo: number
    paymentId: string
    employeeId: string
    employeeName: string
    amount: number
    payableAmount: number
    advanceAmount: number
    safeId: string
    safeName?: string | null
    description?: string | null
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const amount = round2(data.amount)
  const payableAmount = round2(data.payableAmount)
  const advanceAmount = round2(data.advanceAmount)
  if (amount <= 0) return

  const safeInfo = await resolveSafeChartAccount(tx, data.safeId, data.safeName)
  const lines: AccountingLineInput[] = []

  if (payableAmount > 0) {
    lines.push({
      accountCode: ERP_CODES.SALARIES_PAYABLE,
      accountName: `رواتب مستحقة: ${data.employeeName}`,
      accountType: 'EMPLOYEE',
      accountId: data.employeeId,
      debit: payableAmount,
      credit: 0,
      currency: 'EGP',
      exchangeRate: 1,
      notes: data.description || 'صرف راتب مستحق',
    })
  }

  if (advanceAmount > 0) {
    lines.push({
      accountCode: ERP_CODES.EMPLOYEE_ADVANCES,
      accountName: `ذمم/سلف موظف: ${data.employeeName}`,
      accountType: 'EMPLOYEE',
      accountId: data.employeeId,
      debit: advanceAmount,
      credit: 0,
      currency: 'EGP',
      exchangeRate: 1,
      notes: data.description || 'سلفة موظف',
    })
  }

  lines.push({
    chartAccountId: safeInfo.id,
    accountCode: safeInfo.code,
    accountName: safeInfo.name,
    accountType: 'SAFE',
    accountId: data.safeId,
    debit: 0,
    credit: amount,
    currency: 'EGP',
    exchangeRate: 1,
    notes: `صرف نقدية للموظف: ${data.employeeName}`,
  })

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: data.description || `صرف للموظف: ${data.employeeName}`,
    reference: `PAY-${data.receiptNo}`,
    sourceType: 'PAYMENT',
    sourceId: data.paymentId,
    userId: data.userId,
    lines,
  })
}

// =========================================================================
// Phase 5: Opening balances, manual vendor purchases, inventory adjustments
// =========================================================================

export async function postOpeningBalanceToLedger(
  tx: Prisma.TransactionClient,
  data: {
    reference: string
    sourceId: string
    description: string
    accountCode: string
    accountName: string
    accountType: AccountingLineInput['accountType']
    accountId?: string | null
    chartAccountId?: string | null
    amount: number
    balanceType: 'DEBIT' | 'CREDIT'
    currency?: string
    exchangeRate?: number
    date: Date
    userId: string
  }
) {
  const amount = round2(Math.abs(data.amount))
  if (amount <= 0) return
  await ensureStandardChartAccounts(tx)
  const currency = data.currency || 'EGP'
  const exchangeRate = currency === 'EGP' ? 1 : data.exchangeRate && data.exchangeRate > 0 ? data.exchangeRate : 1

  const accountLine: AccountingLineInput = {
    chartAccountId: data.chartAccountId || null,
    accountCode: data.accountCode,
    accountName: data.accountName,
    accountType: data.accountType,
    accountId: data.accountId || null,
    debit: data.balanceType === 'DEBIT' ? amount : 0,
    credit: data.balanceType === 'CREDIT' ? amount : 0,
    currency,
    exchangeRate,
    notes: data.description,
  }
  const openingLine: AccountingLineInput = {
    accountCode: ERP_CODES.RETAINED_EARNINGS,
    accountName: 'أرباح وخسائر مرحلة / أرصدة افتتاحية',
    accountType: 'CHART_ACCOUNT',
    debit: data.balanceType === 'CREDIT' ? amount : 0,
    credit: data.balanceType === 'DEBIT' ? amount : 0,
    currency,
    exchangeRate,
    notes: 'مقابل رصيد افتتاحي',
  }

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: data.description,
    reference: data.reference,
    sourceType: 'OPENING_BALANCE',
    sourceId: data.sourceId,
    userId: data.userId,
    lines: [accountLine, openingLine],
  })
}

export async function postManualVendorPurchaseToLedger(
  tx: Prisma.TransactionClient,
  data: {
    transactionId: string
    vendorId: string
    vendorName: string
    amount: number
    description?: string | null
    date: Date
    userId: string
  }
) {
  const amount = round2(Math.abs(data.amount))
  if (amount <= 0) return
  await ensureStandardChartAccounts(tx)

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: data.description || `فاتورة شراء يدوية من المورد: ${data.vendorName}`,
    reference: `VPUR-${data.transactionId}`,
    sourceType: 'PURCHASE',
    sourceId: data.transactionId,
    userId: data.userId,
    lines: [
      {
        accountCode: ERP_CODES.INVENTORY_FINISHED,
        accountName: 'مخزون الإنتاج التام والبضائع',
        accountType: 'CHART_ACCOUNT',
        debit: amount,
        credit: 0,
        currency: 'EGP',
        exchangeRate: 1,
        notes: data.description || 'شراء بضاعة من مورد',
      },
      {
        accountCode: ERP_CODES.VENDORS,
        accountName: `مورد: ${data.vendorName}`,
        accountType: 'VENDOR',
        accountId: data.vendorId,
        debit: 0,
        credit: amount,
        currency: 'EGP',
        exchangeRate: 1,
        notes: data.description || 'مستحقات مورد عن فاتورة شراء',
      },
    ],
  })
}

export async function postInventoryAdjustmentToLedger(
  tx: Prisma.TransactionClient,
  data: {
    reference: string
    sourceId: string
    description: string
    amount: number // positive = inventory increase, negative = decrease
    counterpart: 'OPENING' | 'SURPLUS_SHORTAGE'
    date: Date
    userId: string
  }
) {
  const signedAmount = round2(data.amount)
  if (signedAmount === 0) return
  await ensureStandardChartAccounts(tx)
  const amount = Math.abs(signedAmount)
  const isIncrease = signedAmount > 0

  const counterpartLine: AccountingLineInput =
    data.counterpart === 'OPENING'
      ? {
          accountCode: ERP_CODES.RETAINED_EARNINGS,
          accountName: 'أرباح وخسائر مرحلة / أرصدة افتتاحية',
          accountType: 'CHART_ACCOUNT',
          debit: isIncrease ? 0 : amount,
          credit: isIncrease ? amount : 0,
          currency: 'EGP',
          exchangeRate: 1,
          notes: 'مقابل تسوية مخزون افتتاحية',
        }
      : isIncrease
        ? {
            accountCode: ERP_CODES.OTHER_REVENUE_SURPLUS,
            accountName: 'إيرادات أخرى وفائض مخزون',
            accountType: 'REVENUE',
            debit: 0,
            credit: amount,
            currency: 'EGP',
            exchangeRate: 1,
            notes: 'فائض تسوية مخزون',
          }
        : {
            accountCode: ERP_CODES.INVENTORY_SHORTAGE,
            accountName: 'عجز وتسويات مخزون',
            accountType: 'EXPENSE',
            debit: amount,
            credit: 0,
            currency: 'EGP',
            exchangeRate: 1,
            notes: 'عجز تسوية مخزون',
          }

  await createAutoJournalEntry(tx, {
    date: data.date,
    description: data.description,
    reference: data.reference,
    sourceType: 'INVENTORY_ADJUSTMENT',
    sourceId: data.sourceId,
    userId: data.userId,
    lines: [
      {
        accountCode: ERP_CODES.INVENTORY_FINISHED,
        accountName: 'مخزون الإنتاج التام والبضائع',
        accountType: 'CHART_ACCOUNT',
        debit: isIncrease ? amount : 0,
        credit: isIncrease ? 0 : amount,
        currency: 'EGP',
        exchangeRate: 1,
        notes: data.description,
      },
      counterpartLine,
    ],
  })
}

// =========================================================================
// Phase 6: Fixed-asset depreciation and disposal
// =========================================================================

export function fixedAssetAccountCode(category: string) {
  if (category.includes('سيار')) return ERP_CODES.ASSET_VEHICLES
  if (category.includes('إلكترون')) return ERP_CODES.ASSET_ELECTRONICS
  if (category.includes('أثاث')) return ERP_CODES.ASSET_FURNITURE
  return ERP_CODES.ASSET_MACHINERY
}

export async function postDepreciationToLedger(
  tx: Prisma.TransactionClient,
  data: {
    assetId: string
    assetCode: string
    assetName: string
    amount: number
    reference: string
    date: Date
    userId: string
  }
) {
  const amount = round2(data.amount)
  if (amount <= 0) return null
  await ensureStandardChartAccounts(tx)

  return createAutoJournalEntry(tx, {
    date: data.date,
    description: `إهلاك أصل ثابت: ${data.assetName} (${data.assetCode})`,
    reference: data.reference,
    sourceType: 'DEPRECIATION',
    sourceId: data.assetId,
    userId: data.userId,
    lines: [
      {
        accountCode: ERP_CODES.EXP_DEPRECIATION,
        accountName: 'مصروف إهلاك الأصول الثابتة',
        accountType: 'EXPENSE',
        debit: amount,
        credit: 0,
        currency: 'EGP',
        exchangeRate: 1,
        notes: `إهلاك ${data.assetCode}`,
      },
      {
        accountCode: ERP_CODES.ACCUMULATED_DEPRECIATION,
        accountName: 'مجمع إهلاك الأصول الثابتة',
        accountType: 'CHART_ACCOUNT',
        debit: 0,
        credit: amount,
        currency: 'EGP',
        exchangeRate: 1,
        notes: `مجمع إهلاك ${data.assetCode}`,
      },
    ],
  })
}

export async function postAssetDisposalToLedger(
  tx: Prisma.TransactionClient,
  data: {
    assetId: string
    assetCode: string
    assetName: string
    category: string
    purchaseCost: number
    currentValue: number
    saleAmount: number
    safeId?: string | null
    safeName?: string | null
    bankAccountId?: string | null
    bankName?: string | null
    date: Date
    userId: string
  }
) {
  await ensureStandardChartAccounts(tx)
  const cost = round2(data.purchaseCost)
  const bookValue = round2(Math.max(0, data.currentValue))
  const accumulated = round2(Math.max(0, cost - bookValue))
  const saleAmount = round2(Math.max(0, data.saleAmount))
  const gainLoss = round2(saleAmount - bookValue)
  const lines: AccountingLineInput[] = []

  if (accumulated > 0) {
    lines.push({
      accountCode: ERP_CODES.ACCUMULATED_DEPRECIATION,
      accountName: 'مجمع إهلاك الأصول الثابتة',
      accountType: 'CHART_ACCOUNT',
      debit: accumulated,
      credit: 0,
      currency: 'EGP',
      exchangeRate: 1,
      notes: `إقفال مجمع إهلاك ${data.assetCode}`,
    })
  }

  if (saleAmount > 0) {
    if (data.safeId) {
      const safe = await resolveSafeChartAccount(tx, data.safeId, data.safeName)
      lines.push({
        chartAccountId: safe.id,
        accountCode: safe.code,
        accountName: safe.name,
        accountType: 'SAFE',
        accountId: data.safeId,
        debit: saleAmount,
        credit: 0,
        currency: 'EGP',
        exchangeRate: 1,
        notes: `حصيلة بيع أصل ${data.assetCode}`,
      })
    } else if (data.bankAccountId) {
      const bank = await resolveBankChartAccount(tx, data.bankAccountId, data.bankName)
      lines.push({
        chartAccountId: bank.id,
        accountCode: bank.code,
        accountName: bank.name,
        accountType: 'BANK',
        accountId: data.bankAccountId,
        debit: saleAmount,
        credit: 0,
        currency: 'EGP',
        exchangeRate: 1,
        notes: `حصيلة بيع أصل ${data.assetCode}`,
      })
    } else {
      throw new Error('يجب اختيار خزنة أو حساب بنكي لحصيلة بيع الأصل')
    }
  }

  if (gainLoss < 0) {
    lines.push({
      accountCode: ERP_CODES.EXP_ASSET_LOSS,
      accountName: 'خسائر بيع واستبعاد أصول ثابتة',
      accountType: 'EXPENSE',
      debit: Math.abs(gainLoss),
      credit: 0,
      currency: 'EGP',
      exchangeRate: 1,
      notes: `خسارة استبعاد ${data.assetCode}`,
    })
  }

  lines.push({
    accountCode: fixedAssetAccountCode(data.category),
    accountName: `${data.category} (${data.assetName})`,
    accountType: 'CHART_ACCOUNT',
    debit: 0,
    credit: cost,
    currency: 'EGP',
    exchangeRate: 1,
    notes: `استبعاد أصل ${data.assetCode}`,
  })

  if (gainLoss > 0) {
    lines.push({
      accountCode: ERP_CODES.OTHER_REVENUE_SURPLUS,
      accountName: 'إيرادات أخرى وأرباح بيع أصول',
      accountType: 'REVENUE',
      debit: 0,
      credit: gainLoss,
      currency: 'EGP',
      exchangeRate: 1,
      notes: `ربح بيع ${data.assetCode}`,
    })
  }

  return createAutoJournalEntry(tx, {
    date: data.date,
    description: `بيع / استبعاد أصل ثابت: ${data.assetName} (${data.assetCode})`,
    reference: `DISP-${data.assetCode}`,
    sourceType: 'ASSET_DISPOSAL',
    sourceId: data.assetId,
    userId: data.userId,
    lines,
  })
}
