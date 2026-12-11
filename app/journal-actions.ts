
'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import { applyChartAccountDelta, validateOpenFiscalPeriod } from '@/lib/accounting-engine'

async function checkAccountingAuth() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.image) {
    throw new Error('يرجى تسجيل الدخول أولاً')
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.image as string },
  })

  if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
    throw new Error('صلاحية قيود اليومية قاصرة على المحاسبين والإدارة فقط')
  }

  return user
}

export async function getJournalPrerequisites() {
  try {
    await checkAccountingAuth()

    const [customers, vendors, safes, banks, employees, otherAccounts, chartAccounts, costCenters] =
      await Promise.all([
        prisma.customer.findMany({ select: { id: true, name: true, code: true, phone: true }, take: 1500 }),
        prisma.vendor.findMany({ select: { id: true, name: true, code: true, phone: true }, take: 500 }),
        prisma.safe.findMany({ select: { id: true, name: true, chartAccountId: true } }),
        prisma.bankAccount.findMany({ select: { id: true, bankName: true, accountNumber: true, chartAccountId: true } }),
        prisma.employee.findMany({ select: { id: true, name: true } }),
        prisma.otherAccount.findMany({ select: { id: true, name: true, code: true, type: true } }),
        prisma.chartAccount.findMany({
          where: { isGroup: false, isActive: true },
          select: {
            id: true,
            code: true,
            name: true,
            type: true,
            category: true,
            subLedgerType: true,
            parentCode: true,
          },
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
      data: {
        customers: JSON.parse(JSON.stringify(customers)),
        vendors: JSON.parse(JSON.stringify(vendors)),
        safes: JSON.parse(JSON.stringify(safes)),
        banks: JSON.parse(JSON.stringify(banks)),
        employees: JSON.parse(JSON.stringify(employees)),
        otherAccounts: JSON.parse(JSON.stringify(otherAccounts)),
        chartAccounts: JSON.parse(JSON.stringify(chartAccounts)),
        costCenters: JSON.parse(JSON.stringify(costCenters)),
      },
    }
  } catch (error: any) {
    console.error('Error fetching journal prerequisites:', error)
    return { success: false, error: error.message }
  }
}

export interface JournalLineInput {
  chartAccountId: string
  chartAccountCode?: string
  accountType: 'CUSTOMER' | 'VENDOR' | 'SAFE' | 'BANK' | 'EMPLOYEE' | 'OTHER_ACCOUNT' | 'CHART_ACCOUNT'
  accountId?: string
  accountName: string
  costCenterId?: string
  debit: number
  credit: number
  currency?: string
  exchangeRate?: number
  notes?: string
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

/**
 * تطبيق الأثر المالي على الشجرة والأستاذ المساعد لسطور قيد يدوي عند الترحيل
 */
async function applyManualLinesEffect(
  tx: any,
  entryNo: number,
  entryDate: Date,
  entryDesc: string,
  userId: string,
  lines: Array<{
    chartAccountId: string | null
    accountType: string
    accountId: string | null
    debit: number
    credit: number
    currency: string
    notes: string | null
  }>
) {
  for (const line of lines) {
    const lineDebit = Number(line.debit) || 0
    const lineCredit = Number(line.credit) || 0
    const lineAmount = lineDebit > 0 ? lineDebit : lineCredit
    if (lineAmount <= 0) continue

    const lineDesc = line.notes?.trim() || entryDesc

    if (line.chartAccountId) {
      await applyChartAccountDelta(tx, line.chartAccountId, lineDebit, lineCredit, false)
    }

    if (line.accountType === 'SAFE' && line.accountId) {
      await tx.payment.create({
        data: {
          type: lineDebit > 0 ? 'IN' : 'OUT',
          amount: lineAmount,
          currency: line.currency || 'EGP',
          safeId: line.accountId,
          description: `قيد #${entryNo}: ${lineDesc}`,
          userId,
          createdAt: entryDate,
        },
      })
    } else if (line.accountType === 'BANK' && line.accountId) {
      const isDeposit = lineDebit > 0
      await tx.bankAccount.update({
        where: { id: line.accountId },
        data: { balance: { increment: isDeposit ? lineAmount : -lineAmount } },
      })
      await tx.bankTransaction.create({
        data: {
          bankAccountId: line.accountId,
          type: isDeposit ? 'DEPOSIT' : 'WITHDRAWAL',
          amount: lineAmount,
          reference: `قيد #${entryNo}`,
          description: `قيد يومية: ${lineDesc}`,
          transactionDate: entryDate,
        },
      })
    } else if (line.accountType === 'CUSTOMER' && line.accountId) {
      await tx.payment.create({
        data: {
          type: lineDebit > 0 ? 'OUT' : 'IN',
          amount: lineAmount,
          currency: line.currency || 'EGP',
          customerId: line.accountId,
          description: `قيد #${entryNo}: ${lineDesc}`,
          userId,
          createdAt: entryDate,
        },
      })
    } else if (line.accountType === 'VENDOR' && line.accountId) {
      await tx.vendorTransaction.create({
        data: {
          vendorId: line.accountId,
          type: lineCredit > 0 ? 'PURCHASE' : 'PAYMENT',
          amount: lineAmount,
          reference: `قيد #${entryNo}`,
          description: `قيد يومية: ${lineDesc}`,
          userId,
          createdAt: entryDate,
        },
      })
    } else if (line.accountType === 'EMPLOYEE' && line.accountId) {
      await tx.employeeTransaction.create({
        data: {
          employeeId: line.accountId,
          amount: lineDebit > 0 ? -lineAmount : lineAmount,
          description: `قيد #${entryNo}: ${lineDesc}`,
          createdById: userId,
          transactionDate: entryDate,
        },
      })
    } else if (line.accountType === 'OTHER_ACCOUNT' && line.accountId) {
      const isCredit = lineCredit > 0
      await tx.otherAccount.update({
        where: { id: line.accountId },
        data: { balance: { increment: isCredit ? lineAmount : -lineAmount } },
      })
      await tx.accountTransaction.create({
        data: {
          accountId: line.accountId,
          type: isCredit ? 'LOAN_IN' : 'LOAN_OUT',
          amount: lineAmount,
          description: `قيد #${entryNo}: ${lineDesc}`,
          userId,
          transactionDate: entryDate,
        },
      })
    }
  }
}

export async function postJournalEntry(payload: {
  date: string
  description: string
  reference?: string
  status?: 'DRAFT' | 'POSTED'
  lines: JournalLineInput[]
}) {
  try {
    const user = await checkAccountingAuth()

    if (!payload.description || !payload.description.trim()) {
      return { success: false, error: 'البيان العام للقيد مطلوب' }
    }

    if (!payload.lines || payload.lines.length < 2) {
      return { success: false, error: 'يجب أن يتكون القيد من طرفين على الأقل (مدين ودائن)' }
    }

    const preparedLines = payload.lines.map((l) => {
      const rate = l.exchangeRate && l.exchangeRate > 0 ? l.exchangeRate : 1
      const fDebit = round2(l.debit)
      const fCredit = round2(l.credit)
      return {
        chartAccountId: l.chartAccountId || null,
        costCenterId: l.costCenterId || null,
        accountType: l.accountType,
        accountId: l.accountId || null,
        accountName: l.accountName,
        debit: round2(fDebit * rate),
        credit: round2(fCredit * rate),
        currency: l.currency || 'EGP',
        exchangeRate: rate,
        foreignDebit: fDebit,
        foreignCredit: fCredit,
        notes: l.notes?.trim() || null,
      }
    })

    for (let i = 0; i < preparedLines.length; i++) {
      if (!preparedLines[i].chartAccountId) {
        return { success: false, error: `يرجى اختيار الحساب من شجرة الحسابات في السطر رقم (${i + 1})` }
      }
    }

    const totalDebit = round2(preparedLines.reduce((s, l) => s + l.debit, 0))
    const totalCredit = round2(preparedLines.reduce((s, l) => s + l.credit, 0))

    if (Math.abs(totalDebit - totalCredit) > 0.01) {
      return {
        success: false,
        error: `القيد غير متزن محاسبياً! إجمالي المدين (${totalDebit.toFixed(2)}) لا يتساوى مع إجمالي الدائن (${totalCredit.toFixed(2)})`,
      }
    }

    if (totalDebit <= 0) {
      return { success: false, error: 'قيمة القيد يجب أن تكون أكبر من الصفر' }
    }

    const entryDate = payload.date ? new Date(payload.date + 'T12:00:00') : new Date()
    const targetStatus = payload.status || 'POSTED'

    await prisma.$transaction(async (tx) => {
      const fiscalPeriodId = await validateOpenFiscalPeriod(tx, entryDate)

      const newEntry = await tx.journalEntry.create({
        data: {
          date: entryDate,
          description: payload.description.trim(),
          reference: payload.reference?.trim() || null,
          totalAmount: totalDebit,
          status: targetStatus,
          sourceType: 'MANUAL',
          fiscalPeriodId,
          userId: user.id,
          lines: {
            create: preparedLines,
          },
        },
      })

      if (targetStatus === 'POSTED') {
        await applyManualLinesEffect(tx, newEntry.entryNo, entryDate, payload.description.trim(), user.id, preparedLines)
      }
    })

    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')

    return {
      success: true,
      message:
        targetStatus === 'DRAFT'
          ? `تم حفظ مسودة القيد بنجاح بإجمالي ${totalDebit.toLocaleString()} ج.م (لم يُرحّل بعد)`
          : `تم ترحيل قيد اليومية بنجاح بإجمالي ${totalDebit.toLocaleString()} ج.م`,
    }
  } catch (error: any) {
    console.error('Error posting journal entry:', error)
    return { success: false, error: error.message || 'فشل حفظ وترحيل قيد اليومية' }
  }
}

export async function postDraftJournalEntry(entryId: string) {
  try {
    const user = await checkAccountingAuth()

    const entry = await prisma.journalEntry.findUnique({
      where: { id: entryId },
      include: { lines: true },
    })

    if (!entry) return { success: false, error: 'القيد غير موجود' }
    if (entry.status !== 'DRAFT') return { success: false, error: 'هذا القيد ليس في حالة مسودة' }

    await prisma.$transaction(async (tx) => {
      const fiscalPeriodId = await validateOpenFiscalPeriod(tx, entry.date)

      await tx.journalEntry.update({
        where: { id: entry.id },
        data: { status: 'POSTED', fiscalPeriodId },
      })

      await applyManualLinesEffect(tx, entry.entryNo, entry.date, entry.description, user.id, entry.lines)
    })

    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports/financial')

    return { success: true, message: `تم ترحيل القيد رقم #${entry.entryNo} بنجاح` }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل ترحيل المسودة' }
  }
}

export async function reverseManualJournalEntry(entryId: string) {
  try {
    const user = await checkAccountingAuth()

    const entry = await prisma.journalEntry.findUnique({
      where: { id: entryId },
      include: { lines: true },
    })

    if (!entry) return { success: false, error: 'القيد غير موجود' }
    if (entry.status !== 'POSTED') return { success: false, error: 'يمكن عكس القيود المرحلة فقط' }
    if (entry.reversedById) return { success: false, error: 'هذا القيد تم عكسه بالفعل' }
    if (entry.reference?.startsWith('REV-')) {
      return { success: false, error: 'لا يمكن عكس قيد عكسي؛ أنشئ قيداً يدوياً جديداً إذا احتجت إعادة الأثر' }
    }
    if (entry.sourceType !== 'MANUAL') {
      return {
        success: false,
        error: 'هذا قيد آلي مرتبط بعملية/فاتورة أصلية؛ يرجى تعديله أو إلغاؤه من شاشته الأصلية لضمان تطابق المخزون والأرصدة',
      }
    }

    await prisma.$transaction(async (tx) => {
      const today = new Date()
      const fiscalPeriodId = await validateOpenFiscalPeriod(tx, today)

      const reversedLines = entry.lines.map((l) => ({
        chartAccountId: l.chartAccountId,
        costCenterId: l.costCenterId,
        accountType: l.accountType,
        accountId: l.accountId,
        accountName: l.accountName,
        debit: l.credit,
        credit: l.debit,
        currency: l.currency,
        exchangeRate: l.exchangeRate,
        foreignDebit: l.foreignCredit,
        foreignCredit: l.foreignDebit,
        notes: `عكس قيد #${entry.entryNo}`,
      }))

      const reverseEntry = await tx.journalEntry.create({
        data: {
          date: today,
          description: `قيد عكسي لإلغاء القيد رقم #${entry.entryNo} (${entry.description})`,
          reference: `REV-${entry.entryNo}`,
          totalAmount: entry.totalAmount,
          status: 'POSTED',
          sourceType: 'MANUAL',
          fiscalPeriodId,
          userId: user.id,
          lines: {
            create: reversedLines,
          },
        },
      })

      // Keep the original entry POSTED. Chart and reports sum POSTED lines,
      // so the original and its reversal must both remain included to net
      // to zero. reversedById marks that it has already been reversed.
      await tx.journalEntry.update({
        where: { id: entry.id },
        data: { reversedById: reverseEntry.id },
      })

      await applyManualLinesEffect(
        tx,
        reverseEntry.entryNo,
        today,
        reverseEntry.description,
        user.id,
        reversedLines
      )
    })

    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports/financial')

    return { success: true, message: `تم إنشاء قيد عكسي لإلغاء القيد #${entry.entryNo} بنجاح` }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل عكس القيد' }
  }
}

export async function getJournalEntries(limit = 150) {
  try {
    await checkAccountingAuth()

    const entries = await prisma.journalEntry.findMany({
      take: limit,
      orderBy: { entryNo: 'desc' },
      include: {
        user: { select: { name: true } },
        lines: {
          include: {
            chartAccount: { select: { code: true, name: true } },
            costCenter: { select: { code: true, name: true } },
          },
        },
      },
    })

    return {
      success: true,
      entries: JSON.parse(
        JSON.stringify(
          entries.map((e) => ({
            ...e,
            status: e.reversedById ? 'REVERSED' : e.status,
            userName: e.user?.name || 'المحاسب',
          }))
        )
      ),
    }
  } catch (error: any) {
    console.error('Error fetching journal entries:', error)
    return { success: false, error: error.message, entries: [] }
  }
}

export async function deleteJournalEntry(entryId: string) {
  try {
    await checkAccountingAuth()

    const entry = await prisma.journalEntry.findUnique({
      where: { id: entryId },
      include: { lines: true },
    })

    if (!entry) return { success: false, error: 'القيد غير موجود' }

    // حماية القيود الآلية الناتجة عن الفواتير والسندات
    if (entry.sourceType !== 'MANUAL') {
      return {
        success: false,
        error: 'لا يمكن حذف قيد آلي ناتج عن فاتورة أو سند من هنا! يرجى حذفه أو تعديله من شاشته الأصلية.',
      }
    }

    if (entry.status === 'POSTED') {
      return {
        success: false,
        error: 'القيد المرحّل لا يُحذف مباشرة التزاماً بمعايير المراجعة؛ استخدم زر "عكس القيد 🔄" لإلغاء أثره بقيد عكسي.',
      }
    }

    // حذف المسودة فقط
    await prisma.journalEntry.delete({ where: { id: entry.id } })

    revalidatePath('/admin/journal-entries')
    return { success: true, message: `تم حذف مسودة القيد رقم #${entry.entryNo} بنجاح` }
  } catch (error: any) {
    console.error('Error deleting journal entry:', error)
    return { success: false, error: error.message || 'فشل حذف القيد' }
  }
}

