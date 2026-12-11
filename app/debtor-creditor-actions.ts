'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import { ERP_CODES, postOpeningBalanceToLedger, postOtherAccountToLedger } from '@/lib/accounting-engine'

async function checkAccountingAuth() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.image) {
    throw new Error('يرجى تسجيل الدخول أولاً')
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.image as string },
  })

  if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
    throw new Error('عفواً: هذه العمليات المالية والمحاسبية خاصة بالإدارة والمحاسبين فقط')
  }

  return user
}

export async function getOtherAccounts() {
  try {
    await checkAccountingAuth()
    const accounts = await prisma.otherAccount.findMany({
      include: {
        _count: { select: { transactions: true } },
      },
      orderBy: { createdAt: 'desc' },
    })
    return { success: true, accounts: JSON.parse(JSON.stringify(accounts)) }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function createOtherAccount(data: {
  name: string
  code?: string
  phone?: string
  type: 'CREDITOR' | 'DEBTOR' | 'PARTNER'
  initialBalance?: number
  notes?: string
}) {
  try {
    const user = await checkAccountingAuth()

    if (!data.name.trim()) {
      return { success: false, error: 'اسم الحساب مطلوب' }
    }

    let code = data.code?.trim()
    if (!code) {
      const prefix = data.type === 'CREDITOR' ? 'CRD' : data.type === 'DEBTOR' ? 'DBT' : 'PRT'
      code = `${prefix}-${Date.now().toString().slice(-5)}`
    }

    const initBal = Number(data.initialBalance) || 0

    const account = await prisma.$transaction(async (tx) => {
      const acc = await tx.otherAccount.create({
        data: {
          name: data.name.trim(),
          code,
          phone: data.phone?.trim() || '',
          type: data.type,
          notes: data.notes || '',
          balance: initBal,
        },
      })

      if (initBal !== 0) {
        const openingDate = new Date()
        await tx.accountTransaction.create({
          data: {
            accountId: acc.id,
            type: 'ADJUSTMENT',
            amount: Math.abs(initBal),
            description: 'رصيد افتتاحي لبداية التعامل',
            reference: `OPEN-OTHER-${acc.id}`,
            userId: user.id,
            transactionDate: openingDate,
          },
        })

        const isDebitBalance =
          data.type === 'DEBTOR' ? initBal > 0 : initBal < 0
        await postOpeningBalanceToLedger(tx, {
          reference: `OPEN-OTHER-${acc.id}`,
          sourceId: acc.id,
          description: `رصيد افتتاحي لحساب: ${acc.name}`,
          accountCode:
            data.type === 'DEBTOR'
              ? ERP_CODES.OTHER_DEBTORS
              : data.type === 'PARTNER'
                ? ERP_CODES.PARTNERS_CURRENT
                : ERP_CODES.LOANS_CREDITORS,
          accountName: acc.name,
          accountType: 'OTHER_ACCOUNT',
          accountId: acc.id,
          amount: Math.abs(initBal),
          balanceType: isDebitBalance ? 'DEBIT' : 'CREDIT',
          date: openingDate,
          userId: user.id,
        })
      }

      return acc
    })

    revalidatePath('/admin/debtors-creditors')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/reports/financial')
    return { success: true, account }
  } catch (error: any) {
    return { success: false, error: error.message || 'الكود مسجل مسبقاً' }
  }
}

export async function recordLoanReceipt(payload: {
  accountId: string
  amount: number
  destination: 'SAFE' | 'BANK'
  destinationId: string
  description?: string
  date?: string
}) {
  try {
    const user = await checkAccountingAuth()
    const amt = Number(payload.amount) || 0
    if (amt <= 0) return { success: false, error: 'المبلغ يجب أن يكون أكبر من الصفر' }

    const account = await prisma.otherAccount.findUnique({ where: { id: payload.accountId } })
    if (!account) return { success: false, error: 'الحساب غير موجود' }

    const transDate = payload.date ? new Date(payload.date) : new Date()

    await prisma.$transaction(async (tx) => {
      await tx.otherAccount.update({
        where: { id: account.id },
        data: { balance: { increment: amt } },
      })

      const accTrans = await tx.accountTransaction.create({
        data: {
          accountId: account.id,
          type: 'LOAN_IN',
          amount: amt,
          description: payload.description || `استلام قرض/سلفة من: ${account.name}`,
          safeId: payload.destination === 'SAFE' ? payload.destinationId : null,
          bankAccountId: payload.destination === 'BANK' ? payload.destinationId : null,
          userId: user.id,
          transactionDate: transDate,
        },
      })

      let channelName = ''
      if (payload.destination === 'SAFE') {
        const safe = await tx.safe.findUnique({ where: { id: payload.destinationId }, select: { name: true } })
        channelName = safe?.name || 'خزنة'
        await tx.payment.create({
          data: {
            type: 'IN',
            amount: amt,
            currency: 'EGP',
            safeId: payload.destinationId,
            userId: user.id,
            description: `استلام سلفة/قرض من: ${account.name} ${payload.description ? `(${payload.description})` : ''}`,
            createdAt: transDate,
          },
        })
      } else {
        const bank = await tx.bankAccount.update({
          where: { id: payload.destinationId },
          data: { balance: { increment: amt } },
          select: { bankName: true },
        })
        channelName = bank.bankName
        await tx.bankTransaction.create({
          data: {
            bankAccountId: payload.destinationId,
            type: 'DEPOSIT',
            amount: amt,
            description: `إيداع سلفة/قرض من: ${account.name}`,
            transactionDate: transDate,
          },
        })
      }

      // ترحيل القيد المحاسبي في دفتر الأستاذ العام
      await postOtherAccountToLedger(tx, {
        action: 'LOAN_IN',
        accountId: account.id,
        accountName: account.name,
        accountCategory: account.type as 'CREDITOR' | 'DEBTOR' | 'PARTNER',
        amount: amt,
        channelType: payload.destination,
        channelId: payload.destinationId,
        channelName,
        reference: `ACC-IN-${accTrans.id.slice(-6)}`,
        description: payload.description || `استلام قرض/تمويل من: ${account.name}`,
        date: transDate,
        userId: user.id,
      })
    })

    revalidatePath('/admin/debtors-creditors')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return {
      success: true,
      message: `تم استلام وإيداع مبلغ ${amt.toLocaleString()} ج.م وتثبيت المديونية وقيدها في شجرة الحسابات لحساب ${account.name}`,
    }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function recordLoanRepayment(payload: {
  accountId: string
  amount: number
  source: 'SAFE' | 'BANK'
  sourceId: string
  description?: string
  date?: string
}) {
  try {
    const user = await checkAccountingAuth()
    const amt = Number(payload.amount) || 0
    if (amt <= 0) return { success: false, error: 'المبلغ يجب أن يكون أكبر من الصفر' }

    const account = await prisma.otherAccount.findUnique({ where: { id: payload.accountId } })
    if (!account) return { success: false, error: 'الحساب غير موجود' }

    const transDate = payload.date ? new Date(payload.date) : new Date()

    await prisma.$transaction(async (tx) => {
      await tx.otherAccount.update({
        where: { id: account.id },
        data: { balance: { decrement: amt } },
      })

      const accTrans = await tx.accountTransaction.create({
        data: {
          accountId: account.id,
          type: 'LOAN_OUT',
          amount: amt,
          description: payload.description || `سداد سلفة/قرض لحساب: ${account.name}`,
          safeId: payload.source === 'SAFE' ? payload.sourceId : null,
          bankAccountId: payload.source === 'BANK' ? payload.sourceId : null,
          userId: user.id,
          transactionDate: transDate,
        },
      })

      let channelName = ''
      if (payload.source === 'SAFE') {
        const safe = await tx.safe.findUnique({ where: { id: payload.sourceId }, select: { name: true } })
        channelName = safe?.name || 'خزنة'
        await tx.payment.create({
          data: {
            type: 'OUT',
            amount: amt,
            currency: 'EGP',
            safeId: payload.sourceId,
            userId: user.id,
            description: `رد سداد سلفة/قرض لـ: ${account.name}`,
            createdAt: transDate,
          },
        })
      } else {
        const bank = await tx.bankAccount.update({
          where: { id: payload.sourceId },
          data: { balance: { decrement: amt } },
          select: { bankName: true },
        })
        channelName = bank.bankName
        await tx.bankTransaction.create({
          data: {
            bankAccountId: payload.sourceId,
            type: 'WITHDRAWAL',
            amount: amt,
            description: `سداد سلفة/قرض بنكياً لـ: ${account.name}`,
            transactionDate: transDate,
          },
        })
      }

      // ترحيل القيد المحاسبي في دفتر الأستاذ العام
      await postOtherAccountToLedger(tx, {
        action: 'LOAN_OUT',
        accountId: account.id,
        accountName: account.name,
        accountCategory: account.type as 'CREDITOR' | 'DEBTOR' | 'PARTNER',
        amount: amt,
        channelType: payload.source,
        channelId: payload.sourceId,
        channelName,
        reference: `ACC-OUT-${accTrans.id.slice(-6)}`,
        description: payload.description || `سداد سلفة/قرض لحساب: ${account.name}`,
        date: transDate,
        userId: user.id,
      })
    })

    revalidatePath('/admin/debtors-creditors')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return {
      success: true,
      message: `تم سداد مبلغ ${amt.toLocaleString()} ج.م وتخفيض رصيد حساب ${account.name} وترحيل القيد بنجاح`,
    }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function recordDirectVendorSettlement(payload: {
  accountId: string
  vendorId: string
  amount: number
  notes?: string
  date?: string
}) {
  try {
    const user = await checkAccountingAuth()
    const amt = Number(payload.amount) || 0
    if (amt <= 0) return { success: false, error: 'المبلغ غير صالح' }

    const account = await prisma.otherAccount.findUnique({ where: { id: payload.accountId } })
    const vendor = await prisma.vendor.findUnique({ where: { id: payload.vendorId } })

    if (!account || !vendor) return { success: false, error: 'الحساب الدائن أو المورد غير موجود' }

    const transDate = payload.date ? new Date(payload.date) : new Date()

    await prisma.$transaction(async (tx) => {
      await tx.otherAccount.update({
        where: { id: account.id },
        data: { balance: { increment: amt } },
      })

      const accTrans = await tx.accountTransaction.create({
        data: {
          accountId: account.id,
          type: 'DIRECT_VENDOR_SETTLEMENT',
          amount: amt,
          vendorId: vendor.id,
          description: `سداد مباشر للمورد (${vendor.name}) نيابة عنا ${payload.notes ? `(${payload.notes})` : ''}`,
          userId: user.id,
          transactionDate: transDate,
        },
      })

      await tx.vendorTransaction.create({
        data: {
          vendorId: vendor.id,
          type: 'PAYMENT',
          amount: amt,
          reference: `سداد مباشر طرف: ${account.name}`,
          description: `سداد مديونية مسددة مباشرة من طرف الدائن: ${account.name}`,
          userId: user.id,
          createdAt: transDate,
        },
      })

      // ترحيل القيد المحاسبي للسداد المباشر في دفتر الأستاذ العام
      await postOtherAccountToLedger(tx, {
        action: 'DIRECT_VENDOR',
        accountId: account.id,
        accountName: account.name,
        accountCategory: account.type as 'CREDITOR' | 'DEBTOR' | 'PARTNER',
        amount: amt,
        vendorId: vendor.id,
        vendorName: vendor.name,
        reference: `ACC-VND-${accTrans.id.slice(-6)}`,
        description: `سداد مباشر للمورد (${vendor.name}) من حساب (${account.name})`,
        date: transDate,
        userId: user.id,
      })
    })

    revalidatePath('/admin/debtors-creditors')
    revalidatePath('/admin/vendors')
    revalidatePath(`/admin/vendors/${vendor.id}`)
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return {
      success: true,
      message: `تم بنجاح تخفيض مديونية المورد (${vendor.name}) بقيمة ${amt.toLocaleString()} ج.م وتثبيتها لحساب (${account.name}) وترحيل القيد`,
    }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function getOtherAccountLedger(accountId: string) {
  try {
    await checkAccountingAuth()

    const account = await prisma.otherAccount.findUnique({
      where: { id: accountId },
      include: {
        transactions: {
          include: {
            safe: true,
            bankAccount: true,
            vendor: true,
            user: { select: { id: true, name: true } },
          },
          orderBy: { transactionDate: 'asc' },
        },
      },
    })

    if (!account) return { success: false, error: 'الحساب غير موجود' }

    let runningBalance = 0
    const ledger = account.transactions.map((t) => {
      let debit = 0
      let credit = 0

      if (t.type === 'LOAN_IN' || t.type === 'DIRECT_VENDOR_SETTLEMENT') {
        credit = t.amount
        runningBalance += t.amount
      } else if (t.type === 'LOAN_OUT') {
        debit = t.amount
        runningBalance -= t.amount
      } else if (t.type === 'ADJUSTMENT') {
        credit = t.amount
        runningBalance += t.amount
      }

      return {
        id: t.id,
        date: t.transactionDate,
        type: t.type,
        description: t.description,
        debit,
        credit,
        balance: runningBalance,
        safeName: t.safe?.name,
        bankName: t.bankAccount?.bankName,
        vendorName: t.vendor?.name,
        userName: t.user.name,
      }
    })

    return {
      success: true,
      account: { ...account, balance: runningBalance },
      ledger,
    }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

