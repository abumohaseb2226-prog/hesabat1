'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import { postAssetDisposalToLedger, postDepreciationToLedger, postFixedAssetToLedger, removeAutoEntriesByReferences } from '@/lib/accounting-engine'

async function checkAccountingAuth() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.image) {
    throw new Error('يرجى تسجيل الدخول أولاً')
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.image as string },
  })

  if (!user || !['ADMIN', 'OWNER', 'ACCOUNTANT'].includes(user.role)) {
    throw new Error('صلاحية إدارة الأصول الثابتة قاصرة على المحاسبين والإدارة فقط')
  }

  return user
}

export async function getFixedAssets() {
  try {
    await checkAccountingAuth()

    const assets = await prisma.fixedAsset.findMany({
      include: {
        safe: { select: { id: true, name: true } },
        bankAccount: { select: { id: true, bankName: true } },
        creditorAccount: { select: { id: true, name: true } },
        vendor: { select: { id: true, name: true } },
        user: { select: { id: true, name: true } },
      },
      orderBy: { purchaseDate: 'desc' },
    })

    const totalAssetsValue = assets.reduce((sum, a) => sum + (Number(a.currentValue) || 0), 0)
    const totalPurchaseCost = assets.reduce((sum, a) => sum + (Number(a.purchaseCost) || 0), 0)

    return {
      success: true,
      assets: JSON.parse(JSON.stringify(assets)),
      summary: {
        count: assets.length,
        totalAssetsValue,
        totalPurchaseCost,
      },
    }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function createFixedAsset(data: {
  name: string
  assetCode?: string
  category: string
  purchaseCost: number
  purchaseDate?: string
  depreciationRate?: number
  location?: string
  notes?: string
  paymentMethod: 'CASH_SAFE' | 'BANK' | 'DEBTOR_CREDIT' | 'VENDOR_CREDIT'
  paymentTargetId: string
}) {
  try {
    const user = await checkAccountingAuth()
    const cost = Number(data.purchaseCost) || 0

    if (!data.name.trim() || cost <= 0) {
      return { success: false, error: 'اسم الأصل وتكلفة الشراء مطلوبان' }
    }

    const code = data.assetCode?.trim() || `AST-${Date.now().toString().slice(-5)}`
    const pDate = data.purchaseDate ? new Date(data.purchaseDate) : new Date()

    const asset = await prisma.$transaction(async (tx) => {
      const newAsset = await tx.fixedAsset.create({
        data: {
          assetCode: code,
          name: data.name.trim(),
          category: data.category,
          purchaseDate: pDate,
          purchaseCost: cost,
          currentValue: cost,
          depreciationRate: Number(data.depreciationRate) || 0,
          location: data.location || 'المصنع / المعرض',
          notes: data.notes || '',
          paymentMethod: data.paymentMethod,
          safeId: data.paymentMethod === 'CASH_SAFE' ? data.paymentTargetId : null,
          bankAccountId: data.paymentMethod === 'BANK' ? data.paymentTargetId : null,
          creditorAccountId: data.paymentMethod === 'DEBTOR_CREDIT' ? data.paymentTargetId : null,
          vendorId: data.paymentMethod === 'VENDOR_CREDIT' ? data.paymentTargetId : null,
          userId: user.id,
        },
      })

      let targetName = ''

      if (data.paymentMethod === 'CASH_SAFE') {
        const s = await tx.safe.findUnique({ where: { id: data.paymentTargetId }, select: { name: true } })
        targetName = s?.name || ''
        await tx.payment.create({
          data: {
            type: 'OUT',
            amount: cost,
            currency: 'EGP',
            safeId: data.paymentTargetId,
            userId: user.id,
            description: `شراء أصل ثابت رأسمالي: ${data.name.trim()} (كود: ${code})`,
            createdAt: pDate,
          },
        })
      } else if (data.paymentMethod === 'BANK') {
        const b = await tx.bankAccount.update({
          where: { id: data.paymentTargetId },
          data: { balance: { decrement: cost } },
          select: { bankName: true },
        })
        targetName = b?.bankName || ''
        await tx.bankTransaction.create({
          data: {
            bankAccountId: data.paymentTargetId,
            type: 'WITHDRAWAL',
            amount: cost,
            description: `شراء أصل ثابت: ${data.name.trim()}`,
            transactionDate: pDate,
          },
        })
      } else if (data.paymentMethod === 'DEBTOR_CREDIT') {
        const oa = await tx.otherAccount.update({
          where: { id: data.paymentTargetId },
          data: { balance: { increment: cost } },
          select: { name: true },
        })
        targetName = oa?.name || ''
        await tx.accountTransaction.create({
          data: {
            accountId: data.paymentTargetId,
            type: 'LOAN_IN',
            amount: cost,
            description: `تمويل شراء أصل ثابت: ${data.name.trim()} (كود: ${code})`,
            userId: user.id,
            transactionDate: pDate,
          },
        })
      } else if (data.paymentMethod === 'VENDOR_CREDIT') {
        const v = await tx.vendor.findUnique({ where: { id: data.paymentTargetId }, select: { name: true } })
        targetName = v?.name || ''
        await tx.vendorTransaction.create({
          data: {
            vendorId: data.paymentTargetId,
            type: 'PURCHASE',
            amount: cost,
            reference: code,
            description: `شراء أصل ثابت بالآجل: ${data.name.trim()}`,
            userId: user.id,
            createdAt: pDate,
          },
        })
      }

      // ترحيل القيد المحاسبي للأصل الثابت في دفتر الأستاذ العام
      await postFixedAssetToLedger(tx, {
        assetId: newAsset.id,
        assetCode: code,
        assetName: data.name.trim(),
        category: data.category,
        cost,
        paymentMethod: data.paymentMethod,
        paymentTargetId: data.paymentTargetId,
        paymentTargetName: targetName,
        date: pDate,
        userId: user.id,
      })

      return newAsset
    })

    revalidatePath('/admin/assets')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return {
      success: true,
      asset,
      message: `تم تسجيل وشراء الأصل الثابت (${data.name}) بقيمة ${cost.toLocaleString()} ج.م وترحيله في شجرة الحسابات بنجاح`,
    }
  } catch (error: any) {
    console.error('Error creating fixed asset:', error)
    return { success: false, error: error.message || 'فشل تسجيل الأصل' }
  }
}

export async function updateAssetStatus(assetId: string, status: string, notes?: string) {
  try {
    await checkAccountingAuth()

    if (['SOLD', 'DISPOSED', 'SCRAPPED'].includes(status)) {
      return {
        success: false,
        error: 'بيع أو استبعاد الأصل يجب أن يتم من عملية الاستبعاد المحاسبية حتى يُرحّل مجمع الإهلاك والحصيلة والربح أو الخسارة.',
      }
    }

    await prisma.fixedAsset.update({
      where: { id: assetId },
      data: {
        status,
        ...(notes && { notes }),
      },
    })
    revalidatePath('/admin/assets')
    return { success: true, message: 'تم تحديث حالة الأصل' }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function runMonthlyDepreciation(year: number, month: number) {
  try {
    const user = await checkAccountingAuth()
    if (!year || month < 1 || month > 12) {
      return { success: false, error: 'السنة أو الشهر غير صحيح' }
    }

    const periodEnd = new Date(year, month, 0, 12, 0, 0)
    const periodKey = `${year}-${String(month).padStart(2, '0')}`

    const result = await prisma.$transaction(async (tx) => {
      const assets = await tx.fixedAsset.findMany({
        where: {
          status: { notIn: ['SOLD', 'DISPOSED', 'SCRAPPED'] },
          depreciationRate: { gt: 0 },
          currentValue: { gt: 0 },
          purchaseDate: { lte: periodEnd },
        },
      })

      let postedCount = 0
      let skippedCount = 0
      let totalDepreciation = 0

      for (const asset of assets) {
        const reference = `DEP-${asset.assetCode}-${periodKey}`
        const existing = await tx.journalEntry.findFirst({ where: { reference } })
        if (existing) {
          skippedCount++
          continue
        }

        const monthlyAmount = Math.min(
          asset.currentValue,
          Math.round(((asset.purchaseCost * asset.depreciationRate) / 100 / 12) * 100) / 100
        )
        if (monthlyAmount <= 0) {
          skippedCount++
          continue
        }

        await postDepreciationToLedger(tx, {
          assetId: asset.id,
          assetCode: asset.assetCode,
          assetName: asset.name,
          amount: monthlyAmount,
          reference,
          date: periodEnd,
          userId: user.id,
        })

        await tx.fixedAsset.update({
          where: { id: asset.id },
          data: { currentValue: { decrement: monthlyAmount } },
        })

        postedCount++
        totalDepreciation += monthlyAmount
      }

      return { postedCount, skippedCount, totalDepreciation }
    })

    revalidatePath('/admin/assets')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/reports/financial')

    return {
      success: true,
      ...result,
      message: `تم ترحيل إهلاك ${result.postedCount} أصل عن شهر ${periodKey} بإجمالي ${result.totalDepreciation.toLocaleString()} ج.م`,
    }
  } catch (error: any) {
    console.error('Error running depreciation:', error)
    return { success: false, error: error.message || 'فشل ترحيل الإهلاك الشهري' }
  }
}

export async function disposeFixedAsset(
  assetId: string,
  data: {
    saleAmount?: number
    safeId?: string | null
    bankAccountId?: string | null
    date?: string
    notes?: string
  }
) {
  try {
    const user = await checkAccountingAuth()
    const saleAmount = Math.max(0, Number(data.saleAmount) || 0)
    const disposalDate = data.date ? new Date(data.date) : new Date()

    if (saleAmount > 0 && !data.safeId && !data.bankAccountId) {
      return { success: false, error: 'يجب اختيار خزنة أو حساب بنكي لحصيلة بيع الأصل' }
    }
    if (data.safeId && data.bankAccountId) {
      return { success: false, error: 'اختر خزنة أو حساباً بنكياً واحداً لحصيلة البيع' }
    }

    const asset = await prisma.$transaction(async (tx) => {
      const existingAsset = await tx.fixedAsset.findUnique({ where: { id: assetId } })
      if (!existingAsset) throw new Error('الأصل غير موجود')
      if (['SOLD', 'DISPOSED', 'SCRAPPED'].includes(existingAsset.status)) {
        throw new Error('الأصل مستبعد بالفعل')
      }

      const existingDisposal = await tx.journalEntry.findFirst({
        where: { reference: `DISP-${existingAsset.assetCode}` },
      })
      if (existingDisposal) throw new Error('قيد استبعاد الأصل موجود بالفعل')

      const [safe, bank] = await Promise.all([
        data.safeId
          ? tx.safe.findUnique({ where: { id: data.safeId }, select: { id: true, name: true } })
          : Promise.resolve(null),
        data.bankAccountId
          ? tx.bankAccount.findUnique({
              where: { id: data.bankAccountId },
              select: { id: true, bankName: true },
            })
          : Promise.resolve(null),
      ])
      if (data.safeId && !safe) throw new Error('الخزنة غير موجودة')
      if (data.bankAccountId && !bank) throw new Error('الحساب البنكي غير موجود')

      await postAssetDisposalToLedger(tx, {
        assetId: existingAsset.id,
        assetCode: existingAsset.assetCode,
        assetName: existingAsset.name,
        category: existingAsset.category,
        purchaseCost: existingAsset.purchaseCost,
        currentValue: existingAsset.currentValue,
        saleAmount,
        safeId: data.safeId || null,
        safeName: safe?.name,
        bankAccountId: data.bankAccountId || null,
        bankName: bank?.bankName,
        date: disposalDate,
        userId: user.id,
      })

      if (saleAmount > 0 && data.safeId) {
        await tx.payment.create({
          data: {
            type: 'IN',
            amount: saleAmount,
            currency: 'EGP',
            safeId: data.safeId,
            userId: user.id,
            description: `حصيلة بيع أصل ثابت: ${existingAsset.name} (كود: ${existingAsset.assetCode})`,
            createdAt: disposalDate,
          },
        })
      }

      if (saleAmount > 0 && data.bankAccountId) {
        await tx.bankAccount.update({
          where: { id: data.bankAccountId },
          data: { balance: { increment: saleAmount } },
        })
        await tx.bankTransaction.create({
          data: {
            bankAccountId: data.bankAccountId,
            type: 'DEPOSIT',
            amount: saleAmount,
            description: `حصيلة بيع أصل ثابت: ${existingAsset.name} (كود: ${existingAsset.assetCode})`,
            reference: `DISP-${existingAsset.assetCode}`,
            transactionDate: disposalDate,
          },
        })
      }

      return tx.fixedAsset.update({
        where: { id: assetId },
        data: {
          status: saleAmount > 0 ? 'SOLD' : 'DISPOSED',
          currentValue: 0,
          notes: data.notes || existingAsset.notes,
        },
      })
    })

    revalidatePath('/admin/assets')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/chart-of-accounts')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/reports/financial')

    return {
      success: true,
      asset,
      message: `تم استبعاد الأصل (${asset.name}) وترحيل قيد الاستبعاد بنجاح`,
    }
  } catch (error: any) {
    console.error('Error disposing fixed asset:', error)
    return { success: false, error: error.message || 'فشل استبعاد الأصل' }
  }
}


export async function deleteFixedAsset(assetId: string) {
  try {
    await checkAccountingAuth()

    const asset = await prisma.fixedAsset.findUnique({
      where: { id: assetId },
    })

    if (!asset) {
      return { success: false, error: 'الأصل غير موجود' }
    }

    if (['SOLD', 'DISPOSED', 'SCRAPPED'].includes(asset.status)) {
      return {
        success: false,
        error: 'لا يمكن حذف أصل مستبعد لأن له قيد بيع أو استبعاد وحصيلة نقدية مرتبطة.',
      }
    }

    await prisma.$transaction(async (tx) => {
      if (asset.paymentMethod === 'CASH_SAFE') {
        await tx.payment.deleteMany({
          where: { description: { contains: asset.assetCode } },
        })
      } else if (asset.paymentMethod === 'BANK' && asset.bankAccountId) {
        await tx.bankAccount.update({
          where: { id: asset.bankAccountId },
          data: { balance: { increment: asset.purchaseCost } },
        })
        await tx.bankTransaction.deleteMany({
          where: { description: { contains: asset.name } },
        })
      } else if (asset.paymentMethod === 'DEBTOR_CREDIT' && asset.creditorAccountId) {
        await tx.otherAccount.update({
          where: { id: asset.creditorAccountId },
          data: { balance: { decrement: asset.purchaseCost } },
        })
        await tx.accountTransaction.deleteMany({
          where: { description: { contains: asset.assetCode } },
        })
      } else if (asset.paymentMethod === 'VENDOR_CREDIT' && asset.vendorId) {
        await tx.vendorTransaction.deleteMany({
          where: { reference: asset.assetCode },
        })
      }

      // حذف قيود شراء وإهلاك الأصل وعكس أثرها على شجرة الحسابات
      const assetJournals = await tx.journalEntry.findMany({
        where: {
          OR: [
            { sourceId: asset.id },
            { reference: `AST-${asset.assetCode}` },
            { reference: { startsWith: `DEP-${asset.assetCode}-` } },
          ],
        },
        select: { reference: true },
      })
      await removeAutoEntriesByReferences(
        tx,
        assetJournals.map((entry) => entry.reference).filter(Boolean) as string[]
      )

      await tx.fixedAsset.delete({
        where: { id: asset.id },
      })
    })

    revalidatePath('/admin/assets')
    revalidatePath('/admin/cash-management')
    revalidatePath('/admin/reports')
    revalidatePath('/admin/reports/financial')
    revalidatePath('/admin/journal-entries')
    revalidatePath('/admin/chart-of-accounts')

    return { success: true, message: `تم حذف الأصل (${asset.name}) وعكس أثر سداده وقيده المحاسبي بنجاح` }
  } catch (error: any) {
    console.error('Error deleting fixed asset:', error)
    return { success: false, error: error.message || 'فشل حذف الأصل' }
  }
}

