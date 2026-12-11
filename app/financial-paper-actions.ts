'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import { ERP_CODES, postCheckActionToLedger, postOpeningBalanceToLedger, removeAutoEntriesByReferences } from '@/lib/accounting-engine'

async function checkAuthorizedUser() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.image) {
    throw new Error('غير مصرح لك، يرجى تسجيل الدخول')
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.image as string },
  })

  if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
    throw new Error('صلاحية إدارة الأوراق المالية قاصرة على المحاسب والمدير فقط')
  }

  return user
}

export async function searchParties(query: string = '') {
  try {
    await checkAuthorizedUser()
    const q = query.trim()

    const customers = await prisma.customer.findMany({
      where: q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { code: { contains: q, mode: 'insensitive' } },
              { phone: { contains: q, mode: 'insensitive' } },
            ],
          }
        : undefined,
      select: { id: true, name: true, code: true, phone: true },
      take: 20,
    })

    const vendors = await prisma.vendor.findMany({
      where: q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { code: { contains: q, mode: 'insensitive' } },
              { phone: { contains: q, mode: 'insensitive' } },
            ],
          }
        : undefined,
      select: { id: true, name: true, code: true, phone: true },
      take: 20,
    })

    const combined = [
      ...customers.map((c) => ({
        id: c.id,
        name: c.name,
        code: c.code,
        phone: c.phone,
        partyType: 'CUSTOMER' as const,
        label: `${c.name} (عميل)`,
      })),
      ...vendors.map((v) => ({
        id: v.id,
        name: v.name,
        code: v.code,
        phone: v.phone,
        partyType: 'VENDOR' as const,
        label: `${v.name} (مورد)`,
      })),
    ]

    return { success: true, parties: combined }
  } catch (error: any) {
    console.error('Error searching parties:', error)
    return { success: false, error: error.message }
  }
}

export async function getBankAccounts() {
  try {
    await checkAuthorizedUser()
    const banks = await prisma.bankAccount.findMany({
      include: {
        _count: { select: { checks: true, transactions: true } },
      },
      orderBy: { bankName: 'asc' },
    })
    return { success: true, banks: JSON.parse(JSON.stringify(banks)) }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function createBankAccount(data: {
  bankName: string
  accountNumber: string
  branch?: string
  currency?: string
  initialBalance?: number
  exchangeRate?: number
}) {
  try {
    const user = await checkAccountingAuthSafe()

    if (!data.bankName || !data.accountNumber) {
      return { success: false, error: 'اسم البنك ورقم الحساب مطلوبان' }
    }

    const initialBal = Number(data.initialBalance) || 0
    const currency = data.currency || 'EGP'
    const exchangeRate = currency === 'EGP' ? 1 : Number(data.exchangeRate) || 0
    if (initialBal !== 0 && currency !== 'EGP' && exchangeRate <= 0) {
      return {
        success: false,
        error: 'يجب إدخال سعر صرف العملة قبل تسجيل رصيد بنكي افتتاحي بعملة أجنبية.',
      }
    }

    const bank = await prisma.$transaction(async (tx) => {
      const createdBank = await tx.bankAccount.create({
        data: {
          bankName: data.bankName.trim(),
          accountNumber: data.accountNumber.trim(),
          branch: data.branch?.trim() || '',
          currency,
          balance: initialBal,
        },
      })

      if (initialBal !== 0) {
        const openingDate = new Date()
        await tx.bankTransaction.create({
          data: {
            bankAccountId: createdBank.id,
            type: initialBal > 0 ? 'DEPOSIT' : 'WITHDRAWAL',
            amount: Math.abs(initialBal),
            description: 'رصيد افتتاحي للحساب البنكي',
            reference: `OPEN-BANK-${createdBank.id}`,
            transactionDate: openingDate,
          },
        })

        await postOpeningBalanceToLedger(tx, {
          reference: `OPEN-BANK-${createdBank.id}`,
          sourceId: createdBank.id,
          description: `رصيد افتتاحي للحساب البنكي: ${createdBank.bankName} - ${createdBank.accountNumber}`,
          accountCode: ERP_CODES.BANKS_MAIN,
          accountName: `بنك: ${createdBank.bankName} - ${createdBank.accountNumber}`,
          accountType: 'BANK',
          accountId: createdBank.id,
          chartAccountId: createdBank.chartAccountId,
          amount: Math.abs(initialBal),
          balanceType: initialBal > 0 ? 'DEBIT' : 'CREDIT',
          currency,
          exchangeRate,
          date: openingDate,
          userId: user.id,
        })
      }

      return createdBank
    })

    revalidatePath('/admin/financial-papers')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/reports/financial')
    return { success: true, bank }
  } catch (error: any) {
    return { success: false, error: error.message || 'رقم الحساب مسجل مسبقاً لهذا البنك' }
  }
}


async function checkAccountingAuthSafe() {
  return checkAuthorizedUser()
}

export async function createCheck(data: {
  checkNo: string
  type: 'RECEIVABLE' | 'PAYABLE'
  amount: number
  currency?: string
  drawnBank: string
  issueDate: string
  dueDate: string
  partyType: 'CUSTOMER' | 'VENDOR'
  partyId: string
  notes?: string
}) {
  try {
    const user = await checkAuthorizedUser()

    if (!data.checkNo || !data.amount || !data.drawnBank || !data.dueDate || !data.partyId) {
      return { success: false, error: 'يرجى استكمال جميع البيانات الأساسية للشيك' }
    }

    const isReceivable = data.type === 'RECEIVABLE'
    const isCustomer = data.partyType === 'CUSTOMER'

    let partyName = ''
    if (isCustomer) {
      const cust = await prisma.customer.findUnique({ where: { id: data.partyId }, select: { name: true } })
      partyName = cust?.name || 'عميل'
    } else {
      const vend = await prisma.vendor.findUnique({ where: { id: data.partyId }, select: { name: true } })
      partyName = vend?.name || 'مورد'
    }

    const check = await prisma.$transaction(async (tx) => {
      const newCheck = await tx.check.create({
        data: {
          checkNo: data.checkNo.trim(),
          type: data.type,
          status: 'PORTFOLIO',
          amount: Number(data.amount),
          currency: data.currency || 'EGP',
          drawnBank: data.drawnBank.trim(),
          issueDate: new Date(data.issueDate),
          dueDate: new Date(data.dueDate),
          partyType: data.partyType,
          customerId: isCustomer ? data.partyId : null,
          vendorId: !isCustomer ? data.partyId : null,
          notes: data.notes || '',
          userId: user.id,
        },
      })

      if (!isCustomer) {
        await tx.vendorTransaction.create({
          data: {
            vendorId: data.partyId,
            type: 'PAYMENT',
            amount: Number(data.amount),
            reference: `شيك #${data.checkNo}`,
            description: `${isReceivable ? 'استلام شيك قبض' : 'إصدار شيك دفع'} #${data.checkNo} على بنك ${data.drawnBank} (استحقاق: ${data.dueDate})`,
            userId: user.id,
            createdAt: new Date(data.issueDate),
          },
        })
      }

      // ترحيل استلام/إصدار الشيك لمحفظة الأوراق المالية بدفتر الأستاذ
      await postCheckActionToLedger(tx, {
        action: 'CREATE',
        checkId: newCheck.id,
        checkNo: newCheck.checkNo,
        checkType: data.type,
        amount: Number(data.amount),
        partyType: data.partyType,
        partyId: data.partyId,
        partyName,
        date: new Date(data.issueDate),
        userId: user.id,
      })

      return newCheck
    })

    revalidatePath('/admin/financial-papers')
    revalidatePath('/admin/vendors')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return {
      success: true,
      check,
      message: `تم بنجاح تسجيل ${isReceivable ? 'ورقة قبض (شيك وارد)' : 'ورقة دفع (شيك صادر)'} برقم #${data.checkNo} وترحيلها للشجرة`,
    }
  } catch (error: any) {
    console.error('Error creating check:', error)
    return { success: false, error: error.message || 'فشل تسجيل الشيك' }
  }
}

export async function clearAndCollectCheck(payload: {
  checkId: string
  destinationType: 'BANK' | 'SAFE'
  destinationId: string
  collectedDate: string
  notes?: string
}) {
  try {
    const user = await checkAuthorizedUser()

    const check = await prisma.check.findUnique({
      where: { id: payload.checkId },
      include: { customer: true, vendor: true },
    })

    if (!check) return { success: false, error: 'الشيك غير موجود' }
    if (check.status === 'COLLECTED') return { success: false, error: 'تم تحصيل هذا الشيك مسبقاً' }

    const isReceivable = check.type === 'RECEIVABLE'
    const clearedDate = new Date(payload.collectedDate)
    const partyName = check.customer?.name || check.vendor?.name || 'طرف'

    await prisma.$transaction(async (tx) => {
      await tx.check.update({
        where: { id: check.id },
        data: {
          status: 'COLLECTED',
          collectedDate: clearedDate,
          collectedBankId: payload.destinationType === 'BANK' ? payload.destinationId : null,
          collectedSafeId: payload.destinationType === 'SAFE' ? payload.destinationId : null,
          notes: payload.notes ? `${check.notes || ''}\n${payload.notes}` : check.notes,
        },
      })

      let destinationName = ''

      if (payload.destinationType === 'BANK') {
        const transType = isReceivable ? 'DEPOSIT' : 'WITHDRAWAL'
        const balChange = isReceivable ? check.amount : -check.amount

        const updatedBank = await tx.bankAccount.update({
          where: { id: payload.destinationId },
          data: { balance: { increment: balChange } },
          select: { bankName: true },
        })
        destinationName = updatedBank.bankName

        await tx.bankTransaction.create({
          data: {
            bankAccountId: payload.destinationId,
            type: transType,
            amount: check.amount,
            reference: check.checkNo,
            checkId: check.id,
            description: `تحصيل ${isReceivable ? 'شيك قبض' : 'شيك دفع'} #${check.checkNo} - ${partyName}`,
            transactionDate: clearedDate,
          },
        })
      }

      if (payload.destinationType === 'SAFE') {
        const safe = await tx.safe.findUnique({ where: { id: payload.destinationId }, select: { name: true } })
        destinationName = safe?.name || 'خزنة'
        const payType = isReceivable ? 'IN' : 'OUT'
        await tx.payment.create({
          data: {
            type: payType,
            amount: check.amount,
            currency: check.currency,
            safeId: payload.destinationId,
            customerId: check.customerId,
            vendorId: check.vendorId,
            userId: user.id,
            checkRefId: check.id,
            description: `تحصيل نقدي لشيك #${check.checkNo} (${check.drawnBank})`,
            createdAt: clearedDate,
          },
        })
      }

      if (check.customerId && isReceivable && payload.destinationType === 'BANK') {
        await tx.payment.create({
          data: {
            type: 'IN',
            amount: check.amount,
            currency: check.currency,
            customerId: check.customerId,
            userId: user.id,
            checkRefId: check.id,
            description: `تحصيل شيك بنكي #${check.checkNo} بحساب البنك`,
            createdAt: clearedDate,
          },
        })
      }

      // ترحيل التحصيل والتسوية من محفظة الشيكات إلى البنك/الخزنة
      await postCheckActionToLedger(tx, {
        action: 'COLLECT',
        checkId: check.id,
        checkNo: check.checkNo,
        checkType: check.type as 'RECEIVABLE' | 'PAYABLE',
        amount: check.amount,
        partyType: check.partyType as 'CUSTOMER' | 'VENDOR',
        partyId: check.customerId || check.vendorId || '',
        partyName,
        destinationType: payload.destinationType,
        destinationId: payload.destinationId,
        destinationName,
        date: clearedDate,
        userId: user.id,
      })
    })

    revalidatePath('/admin/financial-papers')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return { success: true, message: `تم بنجاح تحصيل الشيك #${check.checkNo} وتسوية الحساب ودفتر الأستاذ` }
  } catch (error: any) {
    console.error('Error collecting check:', error)
    return { success: false, error: error.message || 'فشل تحصيل الشيك' }
  }
}

export async function bounceCheck(checkId: string, reason: string) {
  try {
    const user = await checkAuthorizedUser()

    const check = await prisma.check.findUnique({
      where: { id: checkId },
      include: { vendor: true, customer: true },
    })

    if (!check) return { success: false, error: 'الشيك غير موجود' }

    const partyName = check.customer?.name || check.vendor?.name || 'طرف'

    await prisma.$transaction(async (tx) => {
      await tx.check.update({
        where: { id: check.id },
        data: {
          status: 'BOUNCED',
          bouncedReason: reason || 'عدم كفاية الرصيد / توقيع غير مطابق',
        },
      })

      if (check.vendorId) {
        await tx.vendorTransaction.create({
          data: {
            vendorId: check.vendorId,
            type: check.type === 'RECEIVABLE' ? 'RETURN' : 'PURCHASE',
            amount: check.amount,
            reference: `ارتداد شيك #${check.checkNo}`,
            description: `ارتداد ورفض شيك #${check.checkNo} - السبب: ${reason || 'مرفوض من البنك'}`,
            userId: user.id,
          },
        })
      }

      // ترحيل قيد ارتداد الشيك وإعادة المديونية
      await postCheckActionToLedger(tx, {
        action: 'BOUNCE',
        checkId: check.id,
        checkNo: check.checkNo,
        checkType: check.type as 'RECEIVABLE' | 'PAYABLE',
        amount: check.amount,
        partyType: check.partyType as 'CUSTOMER' | 'VENDOR',
        partyId: check.customerId || check.vendorId || '',
        partyName,
        date: new Date(),
        userId: user.id,
      })
    })

    revalidatePath('/admin/financial-papers')
    revalidatePath('/admin/vendors')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return { success: true, message: `تم تسجيل رفض وارتداد الشيك #${check.checkNo} وعكس أثره المالي والمحاسبي` }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل تسجيل رفض الشيك' }
  }
}

export async function deleteCheck(checkId: string) {
  try {
    await checkAuthorizedUser()

    const check = await prisma.check.findUnique({
      where: { id: checkId },
    })

    if (!check) return { success: false, error: 'الشيك غير موجود' }

    if (check.status === 'COLLECTED') {
      return { success: false, error: 'لا يمكن حذف شيك تم تحصيله وتسويته بالبنك، يرجى إلغاء التسوية أولاً' }
    }

    await prisma.$transaction(async (tx) => {
      await tx.vendorTransaction.deleteMany({
        where: { reference: { contains: check.checkNo } },
      })

      await tx.payment.deleteMany({
        where: { checkRefId: check.id },
      })

      // حذف قيود الشيك وعكس أثرها على الشجرة
      const suffix = check.id.slice(-4)
      await removeAutoEntriesByReferences(tx, [
        `CHK-NEW-${check.checkNo}-${suffix}`,
        `CHK-BNC-${check.checkNo}-${suffix}`,
      ])

      await tx.check.delete({
        where: { id: check.id },
      })
    })

    revalidatePath('/admin/financial-papers')
    revalidatePath('/admin/vendors')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return { success: true, message: `تم حذف الشيك #${check.checkNo} وعكس قيده المحاسبي بنجاح` }
  } catch (error: any) {
    return { success: false, error: error.message || 'فشل حذف الشيك' }
  }
}

export async function getChecks(filter?: {
  type?: 'RECEIVABLE' | 'PAYABLE' | 'ALL'
  status?: string
  startDate?: string
  endDate?: string
  search?: string
}) {
  try {
    await checkAuthorizedUser()

    const where: any = {}

    if (filter?.type && filter.type !== 'ALL') {
      where.type = filter.type
    }

    if (filter?.status && filter.status !== 'ALL') {
      where.status = filter.status
    }

    if (filter?.startDate || filter?.endDate) {
      where.dueDate = {}
      if (filter.startDate) where.dueDate.gte = new Date(filter.startDate)
      if (filter.endDate) where.dueDate.lte = new Date(filter.endDate + 'T23:59:59.999')
    }

    if (filter?.search) {
      const q = filter.search.trim()
      where.OR = [
        { checkNo: { contains: q, mode: 'insensitive' } },
        { drawnBank: { contains: q, mode: 'insensitive' } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { vendor: { name: { contains: q, mode: 'insensitive' } } },
      ]
    }

    const checks = await prisma.check.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        vendor: { select: { id: true, name: true, phone: true } },
        collectedBank: { select: { id: true, bankName: true, accountNumber: true } },
        collectedSafe: { select: { id: true, name: true } },
        user: { select: { id: true, name: true } },
      },
      orderBy: { dueDate: 'asc' },
    })

    return { success: true, checks: JSON.parse(JSON.stringify(checks)) }
  } catch (error: any) {
    console.error('Error fetching checks:', error)
    return { success: false, error: error.message }
  }
}

