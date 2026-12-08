'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

async function checkAccountingAuth() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.image) {
    throw new Error('يرجى تسجيل الدخول أولاً')
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.image as string },
  })

  if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
    throw new Error('صلاحية إدارة شجرة الحسابات قاصرة على المحاسبين والإدارة فقط')
  }

  return user
}

interface SeedAccountDef {
  code: string
  name: string
  type: 'DEBIT' | 'CREDIT'
  category: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE'
  parentCode: string | null
  level: number
  isGroup: boolean
  reportType: 'BALANCE_SHEET' | 'INCOME_STATEMENT'
  cashFlowType?: 'CASH_EQUIVALENT' | 'OPERATING' | 'INVESTING' | 'FINANCING'
  subLedgerType?: string
  description?: string
}

const ERP_STANDARD_COA: SeedAccountDef[] = [
  // ==================== 1. الأصول ====================
  { code: '1', name: 'الأصول', type: 'DEBIT', category: 'ASSET', parentCode: null, level: 1, isGroup: true, reportType: 'BALANCE_SHEET' },
  { code: '11', name: 'الأصول المتداولة', type: 'DEBIT', category: 'ASSET', parentCode: '1', level: 2, isGroup: true, reportType: 'BALANCE_SHEET' },

  { code: '1101', name: 'النقدية بالخزائن والمحافظ', type: 'DEBIT', category: 'ASSET', parentCode: '11', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'CASH_EQUIVALENT' },
  { code: '110101', name: 'الخزنة الرئيسية', type: 'DEBIT', category: 'ASSET', parentCode: '1101', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'CASH_EQUIVALENT', subLedgerType: 'SAFE' },
  { code: '110102', name: 'خزنة البازار', type: 'DEBIT', category: 'ASSET', parentCode: '1101', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'CASH_EQUIVALENT', subLedgerType: 'SAFE' },
  { code: '110103', name: 'محافظ إلكترونية (فودافون كاش / إنستاباي)', type: 'DEBIT', category: 'ASSET', parentCode: '1101', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'CASH_EQUIVALENT', subLedgerType: 'SAFE' },

  { code: '1102', name: 'النقدية بالبنوك', type: 'DEBIT', category: 'ASSET', parentCode: '11', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'CASH_EQUIVALENT' },
  { code: '110201', name: 'الحسابات البنكية الجارية', type: 'DEBIT', category: 'ASSET', parentCode: '1102', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'CASH_EQUIVALENT', subLedgerType: 'BANK' },

  { code: '1103', name: 'العملاء وأوراق القبض', type: 'DEBIT', category: 'ASSET', parentCode: '11', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '110301', name: 'ذمم العملاء التجارية (أستاذ مساعد)', type: 'DEBIT', category: 'ASSET', parentCode: '1103', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING', subLedgerType: 'CUSTOMER' },
  { code: '110302', name: 'أوراق قبض بالمحفظة (شيكات تحت التحصيل)', type: 'DEBIT', category: 'ASSET', parentCode: '1103', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '110303', name: 'شيكات مرتدة تحت التسوية', type: 'DEBIT', category: 'ASSET', parentCode: '1103', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },

  { code: '1104', name: 'المخزون السلعي', type: 'DEBIT', category: 'ASSET', parentCode: '11', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '110401', name: 'مخزون الإنتاج التام والبضائع', type: 'DEBIT', category: 'ASSET', parentCode: '1104', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '110402', name: 'مخزون أقمشة وخامات وإكسسوارات', type: 'DEBIT', category: 'ASSET', parentCode: '1104', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },

  { code: '1105', name: 'ذمم وعهد ومدينون متنوعون', type: 'DEBIT', category: 'ASSET', parentCode: '11', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '110501', name: 'سلف وعهد الموظفين', type: 'DEBIT', category: 'ASSET', parentCode: '1105', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING', subLedgerType: 'EMPLOYEE' },
  { code: '110502', name: 'مدينون متنوعون وعهد طرف الغير', type: 'DEBIT', category: 'ASSET', parentCode: '1105', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING', subLedgerType: 'OTHER_ACCOUNT' },
  { code: '110503', name: 'دفعات مقدمة للموردين', type: 'DEBIT', category: 'ASSET', parentCode: '1105', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },

  { code: '12', name: 'الأصول غير المتداولة (الثابتة)', type: 'DEBIT', category: 'ASSET', parentCode: '1', level: 2, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'INVESTING' },
  { code: '1201', name: 'الأصول الثابتة بالتكلفة', type: 'DEBIT', category: 'ASSET', parentCode: '12', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'INVESTING' },
  { code: '120101', name: 'آلات ومعدات المصنع', type: 'DEBIT', category: 'ASSET', parentCode: '1201', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'INVESTING', subLedgerType: 'FIXED_ASSET' },
  { code: '120102', name: 'سيارات ووسائل نقل', type: 'DEBIT', category: 'ASSET', parentCode: '1201', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'INVESTING', subLedgerType: 'FIXED_ASSET' },
  { code: '120103', name: 'أجهزة إلكترونية وأنظمة', type: 'DEBIT', category: 'ASSET', parentCode: '1201', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'INVESTING', subLedgerType: 'FIXED_ASSET' },
  { code: '120104', name: 'أثاث وتجهيزات المعرض والمصنع', type: 'DEBIT', category: 'ASSET', parentCode: '1201', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'INVESTING', subLedgerType: 'FIXED_ASSET' },

  { code: '1202', name: 'مجمع إهلاك الأصول الثابتة (-)', type: 'CREDIT', category: 'ASSET', parentCode: '12', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '120201', name: 'مجمع إهلاك الآلات والمعدات', type: 'CREDIT', category: 'ASSET', parentCode: '1202', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '120202', name: 'مجمع إهلاك السيارات', type: 'CREDIT', category: 'ASSET', parentCode: '1202', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '120203', name: 'مجمع إهلاك الأجهزة والأثاث', type: 'CREDIT', category: 'ASSET', parentCode: '1202', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },

  // ==================== 2. الخصوم والالتزامات ====================
  { code: '2', name: 'الخصوم والالتزامات', type: 'CREDIT', category: 'LIABILITY', parentCode: null, level: 1, isGroup: true, reportType: 'BALANCE_SHEET' },
  { code: '21', name: 'الالتزامات المتداولة', type: 'CREDIT', category: 'LIABILITY', parentCode: '2', level: 2, isGroup: true, reportType: 'BALANCE_SHEET' },

  { code: '2101', name: 'الموردون وأوراق الدفع', type: 'CREDIT', category: 'LIABILITY', parentCode: '21', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '210101', name: 'موردو البضائع والخامات (أستاذ مساعد)', type: 'CREDIT', category: 'LIABILITY', parentCode: '2101', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING', subLedgerType: 'VENDOR' },
  { code: '210102', name: 'أوراق دفع (شيكات صادرة تحت الصرف)', type: 'CREDIT', category: 'LIABILITY', parentCode: '2101', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },

  { code: '2102', name: 'ذمم ومستحقات دائنة أخرى', type: 'CREDIT', category: 'LIABILITY', parentCode: '21', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '210201', name: 'رواتب وأجور مستحقة للموظفين', type: 'CREDIT', category: 'LIABILITY', parentCode: '2102', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING', subLedgerType: 'EMPLOYEE' },
  { code: '210202', name: 'دفعات مقدمة من العملاء (عربون)', type: 'CREDIT', category: 'LIABILITY', parentCode: '2102', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },
  { code: '210203', name: 'قروض وسلف من الدائنين', type: 'CREDIT', category: 'LIABILITY', parentCode: '2102', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'FINANCING', subLedgerType: 'OTHER_ACCOUNT' },
  { code: '210204', name: 'مصروفات مستحقة وضرائب', type: 'CREDIT', category: 'LIABILITY', parentCode: '2102', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'OPERATING' },

  // ==================== 3. حقوق الملكية ====================
  { code: '3', name: 'حقوق الملكية', type: 'CREDIT', category: 'EQUITY', parentCode: null, level: 1, isGroup: true, reportType: 'BALANCE_SHEET' },
  { code: '31', name: 'رأس المال وجاري الشركاء', type: 'CREDIT', category: 'EQUITY', parentCode: '3', level: 2, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'FINANCING' },
  { code: '3101', name: 'رأس المال', type: 'CREDIT', category: 'EQUITY', parentCode: '31', level: 3, isGroup: true, reportType: 'BALANCE_SHEET', cashFlowType: 'FINANCING' },
  { code: '310101', name: 'رأس المال المدفوع', type: 'CREDIT', category: 'EQUITY', parentCode: '3101', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'FINANCING' },
  { code: '310102', name: 'جاري الشركاء', type: 'CREDIT', category: 'EQUITY', parentCode: '3101', level: 4, isGroup: false, reportType: 'BALANCE_SHEET', cashFlowType: 'FINANCING', subLedgerType: 'OTHER_ACCOUNT' },

  { code: '32', name: 'الأرباح المرحلة والنتائج', type: 'CREDIT', category: 'EQUITY', parentCode: '3', level: 2, isGroup: true, reportType: 'BALANCE_SHEET' },
  { code: '3201', name: 'الأرباح المحتجزة', type: 'CREDIT', category: 'EQUITY', parentCode: '32', level: 3, isGroup: true, reportType: 'BALANCE_SHEET' },
  { code: '320101', name: 'أرباح وخسائر مرحلة من سنوات سابقة', type: 'CREDIT', category: 'EQUITY', parentCode: '3201', level: 4, isGroup: false, reportType: 'BALANCE_SHEET' },
  { code: '320102', name: 'ملخص الدخل (إقفال العام)', type: 'CREDIT', category: 'EQUITY', parentCode: '3201', level: 4, isGroup: false, reportType: 'BALANCE_SHEET' },

  // ==================== 4. الإيرادات ====================
  { code: '4', name: 'الإيرادات', type: 'CREDIT', category: 'REVENUE', parentCode: null, level: 1, isGroup: true, reportType: 'INCOME_STATEMENT' },
  { code: '41', name: 'إيرادات المبيعات', type: 'CREDIT', category: 'REVENUE', parentCode: '4', level: 2, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '4101', name: 'مبيعات النشاط', type: 'CREDIT', category: 'REVENUE', parentCode: '41', level: 3, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '410101', name: 'مبيعات المعرض والجملة', type: 'CREDIT', category: 'REVENUE', parentCode: '4101', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '410102', name: 'مبيعات البازار المباشرة', type: 'CREDIT', category: 'REVENUE', parentCode: '4101', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },

  { code: '42', name: 'مردودات وخصومات المبيعات (-)', type: 'DEBIT', category: 'REVENUE', parentCode: '4', level: 2, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '4201', name: 'المردودات والخصم المسموح به', type: 'DEBIT', category: 'REVENUE', parentCode: '42', level: 3, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '420101', name: 'مردودات ومسموحات المبيعات', type: 'DEBIT', category: 'REVENUE', parentCode: '4201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '420102', name: 'خصم مسموح به للعملاء', type: 'DEBIT', category: 'REVENUE', parentCode: '4201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },

  { code: '43', name: 'إيرادات أخرى', type: 'CREDIT', category: 'REVENUE', parentCode: '4', level: 2, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '4301', name: 'إيرادات غير تشغيلية وفروق جرد', type: 'CREDIT', category: 'REVENUE', parentCode: '43', level: 3, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '430101', name: 'إيرادات متنوعة وزيادة جرد المخزون', type: 'CREDIT', category: 'REVENUE', parentCode: '4301', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },

  // ==================== 5. التكاليف والمصروفات ====================
  { code: '5', name: 'التكاليف والمصروفات', type: 'DEBIT', category: 'EXPENSE', parentCode: null, level: 1, isGroup: true, reportType: 'INCOME_STATEMENT' },
  { code: '51', name: 'تكلفة المبيعات', type: 'DEBIT', category: 'EXPENSE', parentCode: '5', level: 2, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '5101', name: 'تكلفة البضاعة المباعة وتسوياتها', type: 'DEBIT', category: 'EXPENSE', parentCode: '51', level: 3, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '510101', name: 'تكلفة البضاعة المباعة (COGS)', type: 'DEBIT', category: 'EXPENSE', parentCode: '5101', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '510102', name: 'خصم مكتسب من الموردين (-)', type: 'CREDIT', category: 'EXPENSE', parentCode: '5101', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '510103', name: 'عجز وتوالف المخزون (تسويات الجرد)', type: 'DEBIT', category: 'EXPENSE', parentCode: '5101', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },

  { code: '52', name: 'المصروفات التشغيلية والإدارية', type: 'DEBIT', category: 'EXPENSE', parentCode: '5', level: 2, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '5201', name: 'مصروفات عمومية وإدارية وتشغيلية', type: 'DEBIT', category: 'EXPENSE', parentCode: '52', level: 3, isGroup: true, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520101', name: 'رواتب وأجور وحوافز الموظفين', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520102', name: 'إيجارات المعرض والمصنع والمخازن', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520103', name: 'كهرباء ومياه وغاز وإنترنت', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520104', name: 'شحن ونقل ومشال بضائع', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520105', name: 'دعاية وإعلان ومعارض وبازارات', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520106', name: 'صيانة ماكينات ومعدات وتجهيزات', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520107', name: 'مصروفات نثرية وضيافة وإدارية', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520108', name: 'مصروف إهلاك الأصول الثابتة', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
  { code: '520109', name: 'عمولات ومصروفات بنكية', type: 'DEBIT', category: 'EXPENSE', parentCode: '5201', level: 4, isGroup: false, reportType: 'INCOME_STATEMENT', cashFlowType: 'OPERATING' },
]

export async function initializeErpChartOfAccounts() {
  try {
    await checkAccountingAuth()

    await prisma.$transaction(async (tx) => {
      const codeToId = new Map<string, string>()
      const sortedDefs = [...ERP_STANDARD_COA].sort((a, b) => a.level - b.level)

      for (const def of sortedDefs) {
        const parentId = def.parentCode ? (codeToId.get(def.parentCode) ?? null) : null

        const record = await tx.chartAccount.upsert({
          where: { code: def.code },
          update: {
            parentId,
            parentCode: def.parentCode,
            level: def.level,
            isGroup: def.isGroup,
            isSystem: true,
            reportType: def.reportType,
            cashFlowType: def.cashFlowType ?? null,
            subLedgerType: def.subLedgerType ?? null,
            // تصفير الرصيد المخزن على الحسابات التجميعية لأنها تُجمع من الأبناء
            ...(def.isGroup ? { balance: 0 } : {}),
          },
          create: {
            code: def.code,
            name: def.name,
            type: def.type,
            category: def.category,
            parentCode: def.parentCode,
            parentId,
            level: def.level,
            isGroup: def.isGroup,
            isSystem: true,
            isActive: true,
            reportType: def.reportType,
            cashFlowType: def.cashFlowType ?? null,
            subLedgerType: def.subLedgerType ?? null,
            balance: 0,
            description: def.description ?? def.name,
          },
        })

        codeToId.set(def.code, record.id)
      }

      // ترحيل أي سطور قيود قديمة لم تُربط بمستوى 4 أو كانت مربوطة بحساب تجميعي (مثل 1104)
      const legacyLines = await tx.journalEntryLine.findMany({
        where: {
          OR: [{ chartAccountId: null }, { chartAccount: { isGroup: true } }],
        },
        include: { entry: { select: { reference: true } } },
      })

      for (const line of legacyLines) {
        let targetCode = '520107'
        const name = (line.accountName || '').toLowerCase()
        const ref = (line.entry?.reference || '').toUpperCase()

        if (line.accountType === 'SAFE') {
          if (name.includes('بازار')) targetCode = '110102'
          else if (name.includes('كاش') || name.includes('انستا') || name.includes('إنستا') || name.includes('محفظ')) targetCode = '110103'
          else targetCode = '110101'
        } else if (line.accountType === 'BANK') {
          targetCode = '110201'
        } else if (line.accountType === 'CUSTOMER') {
          targetCode = '110301'
        } else if (line.accountType === 'VENDOR') {
          targetCode = '210101'
        } else if (line.accountType === 'EMPLOYEE') {
          targetCode = name.includes('راتب') ? '520101' : '110501'
        } else if (line.accountType === 'OTHER_ACCOUNT') {
          targetCode = '210203'
        } else if (line.accountType === 'REVENUE') {
          if (name.includes('مردود') || ref.startsWith('RET-')) targetCode = '420101'
          else if (name.includes('بازار')) targetCode = '410102'
          else targetCode = '410101'
        } else if (line.accountType === 'EXPENSE') {
          if (name.includes('تكلفة') || ref.startsWith('COGS-')) targetCode = '510101'
          else if (name.includes('راتب')) targetCode = '520101'
          else targetCode = '520107'
        } else if (line.accountType === 'CHART_ACCOUNT') {
          if (name.includes('مخزون') || ref.startsWith('PUR-') || ref.startsWith('COGS-')) targetCode = '110401'
        }

        const resolvedId = codeToId.get(targetCode)
        if (resolvedId) {
          await tx.journalEntryLine.update({
            where: { id: line.id },
            data: { chartAccountId: resolvedId },
          })
        }
      }

      // إعادة احتساب balance للحسابات الفرعية بدقة من دفتر الأستاذ
      const postingAccounts = await tx.chartAccount.findMany({ where: { isGroup: false } })
      const lineSums = await tx.journalEntryLine.groupBy({
        by: ['chartAccountId'],
        where: { chartAccountId: { not: null }, entry: { status: 'POSTED' } },
        _sum: { debit: true, credit: true },
      })
      const sumMap = new Map<string, { debit: number; credit: number }>()
      lineSums.forEach((s) => {
        if (s.chartAccountId) sumMap.set(s.chartAccountId, { debit: Number(s._sum.debit) || 0, credit: Number(s._sum.credit) || 0 })
      })

      for (const acc of postingAccounts) {
        const s = sumMap.get(acc.id) || { debit: 0, credit: 0 }
        const bal = round2(acc.type === 'DEBIT' ? s.debit - s.credit : s.credit - s.debit)
        await tx.chartAccount.update({
          where: { id: acc.id },
          data: { balance: bal },
        })
      }

      const customAccounts = await tx.chartAccount.findMany({
        where: { parentId: null, parentCode: { not: null } },
      })
      for (const acc of customAccounts) {
        if (acc.parentCode && codeToId.has(acc.parentCode)) {
          await tx.chartAccount.update({
            where: { id: acc.id },
            data: {
              parentId: codeToId.get(acc.parentCode),
              level: acc.parentCode.length >= 4 ? 4 : acc.parentCode.length + 1,
            },
          })
        }
      }

      const defaultCenters = [
        { code: 'CC-01', name: 'المعرض الرئيسي' },
        { code: 'CC-02', name: 'المصنع والإنتاج' },
        { code: 'CC-03', name: 'البازارات والمعارض الموسمية' },
        { code: 'CC-04', name: 'الإدارة العامة' },
      ]
      for (const cc of defaultCenters) {
        await tx.costCenter.upsert({
          where: { code: cc.code },
          update: {},
          create: cc,
        })
      }

      const currentYear = new Date().getFullYear()
      const yearName = String(currentYear)
      const existingYear = await tx.fiscalYear.findUnique({ where: { name: yearName } })

      if (!existingYear) {
        const arabicMonths = [
          'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
          'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
        ]
        await tx.fiscalYear.create({
          data: {
            name: yearName,
            startDate: new Date(currentYear, 0, 1, 0, 0, 0),
            endDate: new Date(currentYear, 11, 31, 23, 59, 59),
            periods: {
              create: arabicMonths.map((mName, idx) => ({
                name: `${mName} ${currentYear}`,
                monthIndex: idx + 1,
                startDate: new Date(currentYear, idx, 1, 0, 0, 0),
                endDate: new Date(currentYear, idx + 1, 0, 23, 59, 59),
              })),
            },
          },
        })
      }
    })

    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/reports/financial')

    return {
      success: true,
      message: 'تم بنجاح تهيئة شجرة الحسابات القياسية (ERP) وضبط أرصدة الحسابات التجميعية والفرعية',
    }
  } catch (error: any) {
    console.error('Error initializing ERP COA:', error)
    return { success: false, error: error.message || 'فشل تهيئة شجرة الحسابات' }
  }
}

export interface ChartAccountNode {
  id: string
  code: string
  name: string
  type: string
  category: string
  parentId: string | null
  parentCode: string | null
  level: number
  isGroup: boolean
  isSystem: boolean
  isActive: boolean
  reportType: string
  cashFlowType: string | null
  subLedgerType: string | null
  description: string | null
  directBalance: number
  totalBalance: number
  linesCount: number
  children: ChartAccountNode[]
}

export async function getErpChartTree() {
  try {
    await checkAccountingAuth()

    const accounts = await prisma.chartAccount.findMany({
      include: {
        _count: { select: { journalLines: true } },
      },
      orderBy: { code: 'asc' },
    })

    const glSums = await prisma.journalEntryLine.groupBy({
      by: ['chartAccountId'],
      where: {
        chartAccountId: { not: null },
        entry: { status: 'POSTED' },
      },
      _sum: { debit: true, credit: true },
    })

    const glMap = new Map<string, { debit: number; credit: number }>()
    glSums.forEach((row) => {
      if (row.chartAccountId) {
        glMap.set(row.chartAccountId, {
          debit: Number(row._sum.debit) || 0,
          credit: Number(row._sum.credit) || 0,
        })
      }
    })

    const nodeMap = new Map<string, ChartAccountNode>()
    const roots: ChartAccountNode[] = []

    accounts.forEach((acc) => {
      const gl = glMap.get(acc.id)
      // الحساب التجميعي رصيده المباشر صفر دائماً (يجمع من أبنائه فقط)
      const directBalance = acc.isGroup
        ? 0
        : gl
        ? acc.type === 'DEBIT'
          ? round2(gl.debit - gl.credit)
          : round2(gl.credit - gl.debit)
        : 0

      nodeMap.set(acc.id, {
        id: acc.id,
        code: acc.code,
        name: acc.name,
        type: acc.type,
        category: acc.category,
        parentId: acc.parentId,
        parentCode: acc.parentCode,
        level: acc.level,
        isGroup: acc.isGroup,
        isSystem: acc.isSystem,
        isActive: acc.isActive,
        reportType: acc.reportType,
        cashFlowType: acc.cashFlowType,
        subLedgerType: acc.subLedgerType,
        description: acc.description,
        directBalance,
        totalBalance: directBalance,
        linesCount: acc._count.journalLines,
        children: [],
      })
    })

    const codeLookup = new Map<string, ChartAccountNode>()
    nodeMap.forEach((n) => codeLookup.set(n.code, n))

    nodeMap.forEach((node) => {
      const parentNode =
        (node.parentId && nodeMap.get(node.parentId)) ||
        (node.parentCode && codeLookup.get(node.parentCode)) ||
        null

      if (parentNode && parentNode.id !== node.id) {
        parentNode.children.push(node)
      } else {
        roots.push(node)
      }
    })

    const rollUpBalance = (node: ChartAccountNode): number => {
      if (node.children.length === 0) return node.directBalance

      let sum = node.directBalance
      for (const child of node.children) {
        const childTotal = rollUpBalance(child)
        const sign = child.type === node.type ? 1 : -1
        sum += childTotal * sign
      }
      node.totalBalance = round2(sum)
      return node.totalBalance
    }

    roots.forEach(rollUpBalance)

    return {
      success: true,
      tree: roots,
      flatCount: accounts.length,
    }
  } catch (error: any) {
    console.error('Error getting ERP chart tree:', error)
    return { success: false, error: error.message, tree: [], flatCount: 0 }
  }
}

export async function createErpAccount(payload: {
  parentId: string
  name: string
  code?: string
  isGroup?: boolean
  type?: 'DEBIT' | 'CREDIT'
  cashFlowType?: string | null
  subLedgerType?: string | null
  description?: string
}) {
  try {
    await checkAccountingAuth()

    if (!payload.parentId || !payload.name?.trim()) {
      return { success: false, error: 'الحساب الأب واسم الحساب الجديد مطلوبان' }
    }

    const parent = await prisma.chartAccount.findUnique({
      where: { id: payload.parentId },
      include: { children: { orderBy: { code: 'desc' } } },
    })

    if (!parent) return { success: false, error: 'الحساب الأب غير موجود' }
    if (!parent.isGroup) {
      return { success: false, error: 'لا يمكن إضافة حساب فرعي تحت حساب تحليلي (يجب أن يكون الأب حساباً تجميعياً)' }
    }

    let nextCode = payload.code?.trim()
    if (!nextCode) {
      const siblingCount = parent.children.length
      if (siblingCount === 0) {
        nextCode = `${parent.code}01`
      } else {
        const maxSiblingCode = parent.children[0].code
        const suffix = maxSiblingCode.slice(parent.code.length)
        const num = parseInt(suffix, 10)
        const padLen = Math.max(2, suffix.length)
        nextCode = `${parent.code}${String((isNaN(num) ? siblingCount : num) + 1).padStart(padLen, '0')}`
      }
    }

    const existingCode = await prisma.chartAccount.findUnique({ where: { code: nextCode } })
    if (existingCode) {
      return { success: false, error: `الكود (${nextCode}) مستخدم مسبقاً لحساب: ${existingCode.name}` }
    }

    const created = await prisma.chartAccount.create({
      data: {
        code: nextCode,
        name: payload.name.trim(),
        type: payload.type || parent.type,
        category: parent.category,
        parentId: parent.id,
        parentCode: parent.code,
        level: parent.level + 1,
        isGroup: Boolean(payload.isGroup),
        isSystem: false,
        isActive: true,
        reportType: parent.reportType,
        cashFlowType: payload.cashFlowType ?? parent.cashFlowType,
        subLedgerType: payload.subLedgerType || null,
        description: payload.description?.trim() || '',
      },
    })

    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')

    return {
      success: true,
      account: created,
      message: `تمت إضافة الحساب (${created.code} - ${created.name}) بنجاح`,
    }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل إنشاء الحساب' }
  }
}

export async function updateErpAccount(payload: {
  id: string
  name: string
  isActive: boolean
  cashFlowType?: string | null
  description?: string
}) {
  try {
    await checkAccountingAuth()

    if (!payload.name?.trim()) {
      return { success: false, error: 'اسم الحساب مطلوب' }
    }

    const updated = await prisma.chartAccount.update({
      where: { id: payload.id },
      data: {
        name: payload.name.trim(),
        isActive: payload.isActive,
        cashFlowType: payload.cashFlowType ?? null,
        description: payload.description?.trim() ?? '',
      },
    })

    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')

    return { success: true, message: `تم تحديث بيانات الحساب (${updated.name}) بنجاح` }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل تعديل الحساب' }
  }
}

export async function deleteErpAccount(id: string) {
  try {
    await checkAccountingAuth()

    const account = await prisma.chartAccount.findUnique({
      where: { id },
      include: {
        _count: { select: { children: true, journalLines: true } },
      },
    })

    if (!account) return { success: false, error: 'الحساب غير موجود' }
    if (account.isSystem) return { success: false, error: 'لا يمكن حذف حساب قياسي أساسي في النظام' }
    if (account._count.children > 0) return { success: false, error: 'لا يمكن حذف حساب أب يحتوي على حسابات فرعية' }
    if (account._count.journalLines > 0) return { success: false, error: 'لا يمكن حذف حساب توجد عليه قيود محاسبية مسجلة' }
    if (Math.abs(account.balance) > 0.01) return { success: false, error: 'لا يمكن حذف حساب به رصيد مالي' }

    await prisma.chartAccount.delete({ where: { id } })

    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')

    return { success: true, message: `تم حذف الحساب (${account.name}) بنجاح` }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل حذف الحساب' }
  }
}

export async function getCostCenters() {
  try {
    await checkAccountingAuth()
    const centers = await prisma.costCenter.findMany({
      include: { _count: { select: { journalLines: true } } },
      orderBy: { code: 'asc' },
    })
    return { success: true, centers: JSON.parse(JSON.stringify(centers)) }
  } catch (error: any) {
    return { success: false, error: error.message, centers: [] }
  }
}

export async function createCostCenter(payload: { code?: string; name: string; description?: string }) {
  try {
    await checkAccountingAuth()
    if (!payload.name?.trim()) return { success: false, error: 'اسم مركز التكلفة مطلوب' }

    let code = payload.code?.trim()
    if (!code) {
      const count = await prisma.costCenter.count()
      code = `CC-${String(count + 1).padStart(2, '0')}`
    }

    const center = await prisma.costCenter.create({
      data: {
        code,
        name: payload.name.trim(),
        description: payload.description?.trim() || '',
      },
    })

    revalidatePath('/admin/chart-of-accounts')
    return { success: true, center, message: `تم إنشاء مركز التكلفة (${center.name}) بنجاح` }
  } catch (error: any) {
    return { success: false, error: 'الاسم أو الكود مسجل مسبقاً' }
  }
}

export async function toggleCostCenterStatus(id: string, isActive: boolean) {
  try {
    await checkAccountingAuth()
    await prisma.costCenter.update({ where: { id }, data: { isActive } })
    revalidatePath('/admin/chart-of-accounts')
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function getFiscalYears() {
  try {
    await checkAccountingAuth()
    const years = await prisma.fiscalYear.findMany({
      include: {
        periods: { orderBy: { monthIndex: 'asc' } },
      },
      orderBy: { startDate: 'desc' },
    })
    return { success: true, years: JSON.parse(JSON.stringify(years)) }
  } catch (error: any) {
    return { success: false, error: error.message, years: [] }
  }
}

export async function createFiscalYear(yearNumber: number) {
  try {
    await checkAccountingAuth()
    const yearName = String(yearNumber)
    const exists = await prisma.fiscalYear.findUnique({ where: { name: yearName } })
    if (exists) return { success: false, error: `السنة المالية ${yearName} مسجلة مسبقاً` }

    const arabicMonths = [
      'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
      'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
    ]

    await prisma.fiscalYear.create({
      data: {
        name: yearName,
        startDate: new Date(yearNumber, 0, 1, 0, 0, 0),
        endDate: new Date(yearNumber, 11, 31, 23, 59, 59),
        periods: {
          create: arabicMonths.map((mName, idx) => ({
            name: `${mName} ${yearNumber}`,
            monthIndex: idx + 1,
            startDate: new Date(yearNumber, idx, 1, 0, 0, 0),
            endDate: new Date(yearNumber, idx + 1, 0, 23, 59, 59),
          })),
        },
      },
    })

    revalidatePath('/admin/chart-of-accounts')
    return { success: true, message: `تم إنشاء السنة المالية ${yearName} بفتراتها الشهرية بنجاح` }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function toggleFiscalPeriodLock(periodId: string, isClosed: boolean) {
  try {
    await checkAccountingAuth()
    const updated = await prisma.fiscalPeriod.update({
      where: { id: periodId },
      data: { isClosed },
    })
    revalidatePath('/admin/chart-of-accounts')
    return {
      success: true,
      message: isClosed
        ? `تم قفل فترة (${updated.name}) ومنع التعديل أو الترحيل فيها`
        : `تم إعادة فتح فترة (${updated.name})`,
    }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}