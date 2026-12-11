'use client'

import { useState } from 'react'
import Link from 'next/link'
import {
  applyLedgerBackfill,
  getLedgerReconciliationReport,
  previewLedgerBackfill,
  type LedgerBackfillCategory,
} from '@/app/ledger-backfill-actions'

const CATEGORIES: Array<{
  key: LedgerBackfillCategory
  label: string
  hint: string
}> = [
  { key: 'manualReversed', label: 'قيود يدوية معكوسة قديماً', hint: 'إصلاح حالة القيد الأصلي حتى يصفّر مع العكسي' },
  { key: 'vendorOpening', label: 'أرصدة موردين افتتاحية', hint: 'أرصدة افتتاحية لم تدخل شجرة الحسابات' },
  { key: 'bankOpening', label: 'أرصدة بنوك افتتاحية', hint: 'أرصدة بنكية افتتاحية لم تدخل الشجرة' },
  { key: 'otherOpening', label: 'أرصدة مدينين ودائنين وشركاء', hint: 'أرصدة افتتاحية للحسابات الأخرى' },
  { key: 'orders', label: 'أوردرات بيع قديمة', hint: 'أوردرات لا يوجد لها قيد بيع وتكلفة' },
  { key: 'returns', label: 'مرتجعات قديمة', hint: 'مرتجعات لا يوجد لها قيد مردودات' },
  { key: 'payments', label: 'مدفوعات مستقلة قديمة', hint: 'سندات قبض وصرف وتحويل لا يوجد لها قيد' },
  { key: 'salary', label: 'استحقاقات رواتب قديمة', hint: 'رواتب مستحقة لم تدخل الشجرة' },
  { key: 'vendorPurchases', label: 'فواتير مورد يدوية', hint: 'راجع أمثلتها جيداً قبل الترحيل' },
  { key: 'inventoryVariance', label: 'فرق قيمة المخزون', hint: 'استخدمه أخيراً فقط بعد ترحيل باقي الفئات' },
]

export default function LedgerBackfillPage() {
  const [preview, setPreview] = useState<any>(null)
  const [report, setReport] = useState<any>(null)
  const [result, setResult] = useState<any>(null)
  const [selected, setSelected] = useState<LedgerBackfillCategory[]>([])
  const [confirmText, setConfirmText] = useState('')
  const [backupConfirmed, setBackupConfirmed] = useState(false)
  const [loading, setLoading] = useState<'preview' | 'apply' | 'report' | null>(null)

  const loadPreview = async () => {
    setLoading('preview')
    setResult(null)
    const res = await previewLedgerBackfill()
    setLoading(null)
    if (!res.success) return alert('خطأ: ' + res.error)
    setPreview(res)
    setSelected(
      CATEGORIES.filter((c) => c.key !== 'inventoryVariance' && (res.categories?.[c.key]?.count || 0) > 0).map(
        (c) => c.key
      )
    )
  }

  const loadReport = async () => {
    setLoading('report')
    const res = await getLedgerReconciliationReport()
    setLoading(null)
    if (!res.success) return alert('خطأ: ' + res.error)
    setReport(res)
  }

  const toggleCategory = (key: LedgerBackfillCategory) => {
    setSelected((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    )
  }

  const applySelected = async () => {
    if (!backupConfirmed) return alert('أكد أولاً أنك أخذت نسخة احتياطية من قاعدة البيانات')
    if (confirmText !== 'ترحيل') return alert('اكتب كلمة ترحيل للتأكيد')
    if (selected.length === 0) return alert('اختر فئة واحدة على الأقل')
    if (
      !confirm(
        'سيتم ترحيل الفئات المختارة إلى شجرة الحسابات. هل راجعت المعاينة وأخذت نسخة احتياطية؟'
      )
    ) {
      return
    }

    setLoading('apply')
    const res = await applyLedgerBackfill({ categories: selected, confirmText })
    setLoading(null)
    if (!res.success) return alert('خطأ: ' + res.error)
    setResult(res)
    setConfirmText('')
    await loadPreview()
    await loadReport()
  }

  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 p-4 md:p-8 font-sans" dir="rtl">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-slate-800 border border-slate-700 p-6 rounded-2xl shadow-xl">
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-white">
              ترحيل البيانات القديمة والمطابقة
            </h1>
            <p className="text-slate-400 text-sm mt-2">
              عاين العمليات القديمة غير المرحلة أولاً، ثم اختر الفئات ورحّلها. لا يتم أي تغيير
              عند المعاينة.
            </p>
          </div>
          <Link
            href="/admin/chart-of-accounts"
            className="bg-slate-700 hover:bg-slate-600 text-white px-4 py-2 rounded-xl font-bold"
          >
            شجرة الحسابات
          </Link>
        </div>

        <div className="bg-amber-950 border border-amber-700 text-amber-100 p-5 rounded-2xl">
          <strong>قبل الترحيل:</strong> خذ نسخة احتياطية كاملة من قاعدة البيانات، وراجع أمثلة
          المدفوعات وفواتير المورد اليدوية. رحّل فرق المخزون أخيراً فقط.
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            onClick={loadPreview}
            disabled={loading !== null}
            className="bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white px-6 py-3 rounded-xl font-black"
          >
            {loading === 'preview' ? 'جاري المعاينة...' : '1. معاينة البيانات القديمة'}
          </button>
          <button
            onClick={loadReport}
            disabled={loading !== null}
            className="bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-white px-6 py-3 rounded-xl font-black"
          >
            {loading === 'report' ? 'جاري المطابقة...' : 'تقرير المطابقة'}
          </button>
        </div>

        {preview?.categories && (
          <div className="bg-slate-800 border border-slate-700 rounded-2xl p-5 space-y-4">
            <div>
              <h2 className="text-xl font-black">2. اختر الفئات المطلوب ترحيلها</h2>
              <p className="text-slate-400 text-sm mt-1">{preview.warning}</p>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              {CATEGORIES.map((category) => {
                const item = preview.categories[category.key]
                if (!item) return null
                return (
                  <label
                    key={category.key}
                    className="block bg-slate-900 border border-slate-700 rounded-xl p-4 cursor-pointer"
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={selected.includes(category.key)}
                        onChange={() => toggleCategory(category.key)}
                        className="mt-1 w-5 h-5"
                      />
                      <div className="flex-1">
                        <div className="flex justify-between gap-3">
                          <strong>{category.label}</strong>
                          <span className="text-sky-300 font-black">
                            {item.count} عملية - {Number(item.total || 0).toLocaleString()} ج.م
                          </span>
                        </div>
                        <p className="text-slate-400 text-sm mt-1">{category.hint}</p>
                        {item.examples?.length > 0 && (
                          <details className="mt-3 text-sm text-slate-300">
                            <summary className="cursor-pointer text-sky-300">عرض أمثلة</summary>
                            <ul className="list-disc pr-5 mt-2 space-y-1">
                              {item.examples.map((example: string, index: number) => (
                                <li key={index}>{example}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </div>
                    </div>
                  </label>
                )
              })}
            </div>

            <div className="bg-slate-900 border border-slate-700 rounded-xl p-5 space-y-4">
              <label className="flex items-center gap-3 font-bold">
                <input
                  type="checkbox"
                  checked={backupConfirmed}
                  onChange={(e) => setBackupConfirmed(e.target.checked)}
                  className="w-5 h-5"
                />
                أخذت نسخة احتياطية من قاعدة البيانات وراجعت المعاينة
              </label>
              <div className="flex flex-col md:flex-row gap-3">
                <input
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder="اكتب: ترحيل"
                  className="flex-1 bg-slate-800 border border-slate-600 rounded-xl px-4 py-3 text-white"
                />
                <button
                  onClick={applySelected}
                  disabled={loading !== null}
                  className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white px-8 py-3 rounded-xl font-black"
                >
                  {loading === 'apply' ? 'جاري الترحيل...' : '3. ترحيل الفئات المختارة'}
                </button>
              </div>
            </div>
          </div>
        )}

        {result?.result && (
          <div className="bg-emerald-950 border border-emerald-700 rounded-2xl p-5 space-y-3">
            <h2 className="text-xl font-black">نتيجة الترحيل</h2>
            <p>{result.message}</p>
            {Object.entries(result.result).map(([category, value]: [string, any]) => (
              <div key={category} className="bg-slate-900 rounded-xl p-4">
                <strong>{CATEGORIES.find((c) => c.key === category)?.label || category}</strong>
                <p className="text-slate-300 mt-1">
                  تم ترحيل {value.posted}، وتخطي {value.skipped}
                </p>
                {value.errors?.length > 0 && (
                  <ul className="list-disc pr-5 mt-2 text-amber-200 text-sm space-y-1">
                    {value.errors.map((error: string, index: number) => (
                      <li key={index}>{error}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}

        {report?.report && (
          <div className="bg-slate-800 border border-slate-700 rounded-2xl p-5">
            <h2 className="text-xl font-black mb-4">تقرير المطابقة</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-right">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-700">
                    <th className="p-3">الحساب</th>
                    <th className="p-3">الرصيد الفرعي</th>
                    <th className="p-3">شجرة الحسابات</th>
                    <th className="p-3">الفرق</th>
                  </tr>
                </thead>
                <tbody>
                  {report.report.map((row: any) => (
                    <tr key={row.name} className="border-b border-slate-700">
                      <td className="p-3 font-bold">{row.name}</td>
                      <td className="p-3">{Number(row.subledger).toLocaleString()}</td>
                      <td className="p-3">{Number(row.chart).toLocaleString()}</td>
                      <td
                        className={`p-3 font-black ${
                          Math.abs(row.variance) <= 0.01 ? 'text-emerald-300' : 'text-amber-300'
                        }`}
                      >
                        {Number(row.variance).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-slate-400 text-sm mt-4">{report.note}</p>
          </div>
        )}
      </div>
    </div>
  )
}
