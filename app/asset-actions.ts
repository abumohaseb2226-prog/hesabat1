'use server'

import { prisma } from '@/lib/prisma'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/auth'
import { revalidatePath } from 'next/cache'
import { postFixedAssetToLedger, removeAutoEntriesByReferences } from '@/lib/accounting-engine'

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

export async function deleteFixedAsset(assetId: string) {
  try {
    await checkAccountingAuth()

    const asset = await prisma.fixedAsset.findUnique({
      where: { id: assetId },
    })

    if (!asset) {
      return { success: false, error: 'الأصل غير موجود' }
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

      // حذف قيد الأصل وعكس أثره على شجرة الحسابات
      await removeAutoEntriesByReferences(tx, [`AST-${asset.assetCode}`])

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