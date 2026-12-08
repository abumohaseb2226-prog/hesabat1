'use client'

import { useState, useEffect, useMemo, useRef } from 'react'
import Link from 'next/link'
import {
  getJournalPrerequisites,
  postJournalEntry,
  postDraftJournalEntry,
  reverseManualJournalEntry,
  getJournalEntries,
  deleteJournalEntry,
  JournalLineInput,
} from '@/app/journal-actions'

const SOURCE_LABELS: Record<string, string> = {
  MANUAL: 'قيد يدوي',
  ORDER: 'فاتورة بيع',
  BAZAAR: 'مبيعات بازار',
  PURCHASE: 'فاتورة مشتريات',
  PURCHASE_RETURN: 'مرتجع مشتريات',
  SALES_RETURN: 'مرتجع مبيعات',
  PAYMENT: 'سند نقدية',
  CHECK: 'شيكات وأوراق مالية',
  ASSET: 'أصل ثابت',
  AUDIT: 'تسوية جرد',
  SYSTEM: 'ترحيل آلي',
}

export default function JournalEntriesPage() {
  const [activeTab, setActiveTab] = useState<'NEW_ENTRY' | 'ENTRIES_LOG'>('ENTRIES_LOG')
  const [loading, setLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'POSTED' | 'DRAFT' | 'REVERSED'>('ALL')
  const [logSearch, setLogSearch] = useState('')

  const [prereqs, setPrereqs] = useState<{
    customers: any[]
    vendors: any[]
    safes: any[]
    banks: any[]
    employees: any[]
    otherAccounts: any[]
    chartAccounts: any[]
    costCenters: any[]
  }>({
    customers: [],
    vendors: [],
    safes: [],
    banks: [],
    employees: [],
    otherAccounts: [],
    chartAccounts: [],
    costCenters: [],
  })

  const [entries, setEntries] = useState<any[]>([])
  const [selectedEntryToPrint, setSelectedEntryToPrint] = useState<any | null>(null)

  const [entryDate, setEntryDate] = useState(new Date().toISOString().split('T')[0])
  const [entryDescription, setEntryDescription] = useState('')
  const [entryReference, setEntryReference] = useState('')

  const [lines, setLines] = useState<JournalLineInput[]>([
    { chartAccountId: '', accountType: 'CHART_ACCOUNT', accountId: '', accountName: '', costCenterId: '', debit: 0, credit: 0, notes: '' },
    { chartAccountId: '', accountType: 'CHART_ACCOUNT', accountId: '', accountName: '', costCenterId: '', debit: 0, credit: 0, notes: '' },
  ])

  const [activeChartSearchIdx, setActiveChartSearchIdx] = useState<number | null>(null)
  const [chartSearchText, setChartSearchText] = useState('')
  const [activePartySearchIdx, setActivePartySearchIdx] = useState<number | null>(null)
  const [partySearchText, setPartySearchText] = useState('')
  const dropdownRef = useRef<HTMLDivElement>(null)

  const loadInitialData = async () => {
    setLoading(true)
    const [resPre, resEntries] = await Promise.all([
      getJournalPrerequisites(),
      getJournalEntries(150),
    ])

    if (resPre.success && resPre.data) {
      setPrereqs(resPre.data)
    }
    if (resEntries.success && resEntries.entries) {
      setEntries(resEntries.entries)
    }
    setLoading(false)
  }

  useEffect(() => {
    loadInitialData()

    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setActiveChartSearchIdx(null)
        setActivePartySearchIdx(null)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const totalDebit = useMemo(() => lines.reduce((s, l) => s + (Number(l.debit) || 0), 0), [lines])
  const totalCredit = useMemo(() => lines.reduce((s, l) => s + (Number(l.credit) || 0), 0), [lines])
  const difference = Math.round((totalDebit - totalCredit) * 100) / 100
  const isBalanced = isFinite(difference) && difference === 0 && totalDebit > 0

  const updateLine = (index: number, updates: Partial<JournalLineInput>) => {
    setLines((prev) => {
      const copy = [...prev]
      copy[index] = { ...copy[index], ...updates }
      return copy
    })
  }

  const addLine = () => {
    setLines((prev) => [
      ...prev,
      { chartAccountId: '', accountType: 'CHART_ACCOUNT', accountId: '', accountName: '', costCenterId: '', debit: 0, credit: 0, notes: '' },
    ])
  }

  const removeLine = (index: number) => {
    if (lines.length <= 2) return alert('يجب أن يتكون القيد من سطرين على الأقل')
    setLines((prev) => prev.filter((_, i) => i !== index))
  }

  const chartSearchResults = useMemo(() => {
    const q = chartSearchText.trim().toLowerCase()
    return prereqs.chartAccounts
      .filter((ca) => !q || ca.name.toLowerCase().includes(q) || ca.code.toLowerCase().includes(q))
      .slice(0, 25)
  }, [chartSearchText, prereqs.chartAccounts])

  const partySearchResults = useMemo(() => {
    if (activePartySearchIdx === null) return []
    const line = lines[activePartySearchIdx]
    const q = partySearchText.trim().toLowerCase()

    if (line.accountType === 'CUSTOMER') {
      return prereqs.customers
        .filter((c) => !q || c.name.toLowerCase().includes(q) || (c.phone && c.phone.includes(q)) || (c.code && c.code.toLowerCase().includes(q)))
        .slice(0, 20)
    }
    if (line.accountType === 'VENDOR') {
      return prereqs.vendors
        .filter((v) => !q || v.name.toLowerCase().includes(q) || (v.phone && v.phone.includes(q)) || (v.code && v.code.toLowerCase().includes(q)))
        .slice(0, 20)
    }
    return []
  }, [activePartySearchIdx, partySearchText, lines, prereqs.customers, prereqs.vendors])

  const handleSelectChartAccount = (idx: number, acc: any) => {
    const subType = (acc.subLedgerType || 'CHART_ACCOUNT') as JournalLineInput['accountType']
    let defaultSubId = ''
    let defaultDisplay = `${acc.code} - ${acc.name}`

    if (subType === 'SAFE' && prereqs.safes.length > 0) {
      defaultSubId = prereqs.safes[0].id
      defaultDisplay = `${acc.name} (${prereqs.safes[0].name})`
    } else if (subType === 'BANK' && prereqs.banks.length > 0) {
      defaultSubId = prereqs.banks[0].id
      defaultDisplay = `${acc.name} (${prereqs.banks[0].bankName})`
    } else if (subType === 'EMPLOYEE' && prereqs.employees.length > 0) {
      defaultSubId = prereqs.employees[0].id
      defaultDisplay = `${acc.name} (${prereqs.employees[0].name})`
    } else if (subType === 'OTHER_ACCOUNT' && prereqs.otherAccounts.length > 0) {
      defaultSubId = prereqs.otherAccounts[0].id
      defaultDisplay = `${acc.name} (${prereqs.otherAccounts[0].name})`
    } else if (subType === 'CUSTOMER' || subType === 'VENDOR') {
      defaultDisplay = `${acc.code} - ${acc.name}`
    }

    updateLine(idx, {
      chartAccountId: acc.id,
      chartAccountCode: acc.code,
      accountType: subType === 'FIXED_ASSET' as any ? 'CHART_ACCOUNT' : subType,
      accountId: defaultSubId,
      accountName: defaultDisplay,
    })
    setActiveChartSearchIdx(null)
  }

  const handleSaveEntry = async (targetStatus: 'POSTED' | 'DRAFT') => {
    if (!entryDescription.trim()) return alert('البيان العام للقيد مطلوب')
    if (!isBalanced) return alert(`لا يمكن الحفظ! القيد غير متزن والفرق: ${difference} ج.م`)

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      if (!l.chartAccountId) {
        return alert(`يرجى اختيار الحساب من شجرة الحسابات في السطر (${i + 1})`)
      }
      if ((l.debit <= 0 && l.credit <= 0) || (l.debit > 0 && l.credit > 0)) {
        return alert(`يرجى إدخال القيمة في خانة واحدة فقط (مدين أو دائن) في السطر (${i + 1})`)
      }
      if ((l.accountType === 'CUSTOMER' || l.accountType === 'VENDOR') && !l.accountId) {
        return alert(`يرجى تحديد العميل/المورد في السطر (${i + 1})`)
      }
    }

    setIsSubmitting(true)
    const res = await postJournalEntry({
      date: entryDate,
      description: entryDescription,
      reference: entryReference,
      status: targetStatus,
      lines,
    })
    setIsSubmitting(false)

    if (res.success) {
      alert(res.message)
      setEntryDescription('')
      setEntryReference('')
      setLines([
        { chartAccountId: '', accountType: 'CHART_ACCOUNT', accountId: '', accountName: '', costCenterId: '', debit: 0, credit: 0, notes: '' },
        { chartAccountId: '', accountType: 'CHART_ACCOUNT', accountId: '', accountName: '', costCenterId: '', debit: 0, credit: 0, notes: '' },
      ])
      await loadInitialData()
      setActiveTab('ENTRIES_LOG')
    } else {
      alert('❌ خطأ: ' + res.error)
    }
  }

  const handlePostDraft = async (entryId: string, entryNo: number) => {
    if (!confirm(`هل تريد ترحيل المسودة #${entryNo} واعتماد أثرها في الحسابات؟`)) return
    setBusyId(entryId)
    const res = await postDraftJournalEntry(entryId)
    setBusyId(null)
    if (res.success) {
      alert(res.message)
      loadInitialData()
    } else {
      alert('❌ ' + res.error)
    }
  }

  const handleReverseEntry = async (entryId: string, entryNo: number) => {
    if (!confirm(`هل تريد إنشاء قيد عكسي لإلغاء القيد رقم #${entryNo}؟`)) return
    setBusyId(entryId)
    const res = await reverseManualJournalEntry(entryId)
    setBusyId(null)
    if (res.success) {
      alert(res.message)
      loadInitialData()
    } else {
      alert('❌ ' + res.error)
    }
  }

  const handleDeleteDraft = async (entryId: string, entryNo: number) => {
    if (!confirm(`هل تريد حذف مسودة القيد رقم #${entryNo}؟`)) return
    setBusyId(entryId)
    const res = await deleteJournalEntry(entryId)
    setBusyId(null)
    if (res.success) {
      alert(res.message)
      loadInitialData()
    } else {
      alert('❌ ' + res.error)
    }
  }

  const filteredEntries = useMemo(() => {
    const q = logSearch.trim().toLowerCase()
    return entries.filter((e) => {
      if (statusFilter !== 'ALL' && e.status !== statusFilter) return false
      if (!q) return true
      return (
        String(e.entryNo).includes(q) ||
        e.description?.toLowerCase().includes(q) ||
        e.reference?.toLowerCase().includes(q) ||
        e.lines?.some((l: any) => l.accountName?.toLowerCase().includes(q))
      )
    })
  }, [entries, statusFilter, logSearch])

  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 p-4 md:p-8 font-sans pb-36" dir="rtl">
      <div className="max-w-7xl mx-auto flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-slate-800 border border-slate-700 p-6 rounded-2xl shadow-xl mb-6">
        <div>
          <div className="flex items-center gap-3">
            <span className="text-3xl">⚖️</span>
            <div>
              <h1 className="text-2xl md:text-3xl font-black text-white">قيود اليومية العامة (ERP)</h1>
              <p className="text-slate-400 text-xs mt-1">
                الترحيل المباشر على شجرة الحسابات ومراكز التكلفة مع دعم المسودات والقيود العكسية
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          <div className="bg-slate-900 p-1 rounded-xl border border-slate-700 flex gap-1">
            <button
              onClick={() => setActiveTab('ENTRIES_LOG')}
              className={`px-4 py-2 rounded-lg text-xs font-bold transition ${
                activeTab === 'ENTRIES_LOG' ? 'bg-blue-600 text-white shadow-md' : 'text-slate-400 hover:bg-slate-800'
              }`}
            >
              📋 سجل القيود ({entries.length})
            </button>

            <button
              onClick={() => setActiveTab('NEW_ENTRY')}
              className={`px-4 py-2 rounded-lg text-xs font-bold transition ${
                activeTab === 'NEW_ENTRY' ? 'bg-amber-600 text-white shadow-md' : 'text-slate-400 hover:bg-slate-800'
              }`}
            >
              ✏️ إنشاء قيد جديد
            </button>
          </div>

          <Link
            href="/admin/chart-of-accounts"
            className="text-xs text-teal-300 bg-teal-600/20 hover:bg-teal-600 hover:text-white border border-teal-500/40 px-3.5 py-2 rounded-xl font-bold transition"
          >
            🌳 شجرة الحسابات
          </Link>

          <Link href="/admin" className="text-xs text-slate-300 bg-slate-700 hover:bg-slate-600 px-3.5 py-2 rounded-xl font-bold transition">
            ← لوحة التحكم
          </Link>
        </div>
      </div>

      <div className="max-w-7xl mx-auto">
        {activeTab === 'NEW_ENTRY' && (
          <div className="space-y-6" ref={dropdownRef}>
            <div className="bg-slate-800 border border-slate-700 p-5 rounded-2xl shadow-lg grid grid-cols-1 md:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">📅 تاريخ القيد *</label>
                <input
                  type="date"
                  required
                  value={entryDate}
                  onChange={(e) => setEntryDate(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-white text-sm font-bold outline-none focus:border-amber-500"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-slate-300 mb-1">📝 البيان العام للقيد *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: سداد إيجار المعرض لشهر ديسمبر، قيد تسوية..."
                  value={entryDescription}
                  onChange={(e) => setEntryDescription(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-white text-sm font-bold outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">رقم مستند / مرجع (اختياري)</label>
                <input
                  type="text"
                  placeholder="مثال: DOC-201"
                  value={entryReference}
                  onChange={(e) => setEntryReference(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-white text-sm font-mono outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div className="bg-slate-800 border border-slate-700 rounded-2xl shadow-xl overflow-visible">
              <div className="p-4 bg-slate-900 border-b border-slate-700 flex justify-between items-center rounded-t-2xl">
                <h3 className="font-bold text-white text-sm">📑 بنود القيد المربوطة بشجرة الحسابات</h3>
                <button
                  type="button"
                  onClick={addLine}
                  className="bg-blue-600 hover:bg-blue-500 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition shadow"
                >
                  ➕ إضافة طرف
                </button>
              </div>

              <div className="p-4 overflow-x-auto min-h-[320px]">
                <table className="w-full text-right text-sm">
                  <thead className="text-xs font-bold text-slate-300 uppercase border-b border-slate-700">
                    <tr>
                      <th className="p-2.5 w-10 text-center">#</th>
                      <th className="p-2.5 min-w-[240px]">حساب الشجرة (بحث بالكود أو الاسم) *</th>
                      <th className="p-2.5 min-w-[200px]">الحساب المساعد (إن وجد)</th>
                      <th className="p-2.5 w-40">مركز التكلفة</th>
                      <th className="p-2.5 text-center w-32 text-emerald-400">مدين</th>
                      <th className="p-2.5 text-center w-32 text-rose-400">دائن</th>
                      <th className="p-2.5 w-40">ملاحظات</th>
                      <th className="p-2.5 w-10 text-center">حذف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-700/60">
                    {lines.map((line, idx) => {
                      const selectedAcc = prereqs.chartAccounts.find((a) => a.id === line.chartAccountId)
                      const isSearchingChart = activeChartSearchIdx === idx
                      const isSearchingParty = activePartySearchIdx === idx

                      return (
                        <tr key={idx} className="hover:bg-slate-700/20">
                          <td className="p-2 text-center text-xs font-bold text-slate-500">{idx + 1}</td>

                          {/* اختيار حساب الشجرة */}
                          <td className="p-2 relative">
                            <input
                              type="text"
                              placeholder="🔍 ابحث في شجرة الحسابات..."
                              value={
                                isSearchingChart
                                  ? chartSearchText
                                  : selectedAcc
                                  ? `${selectedAcc.code} - ${selectedAcc.name}`
                                  : ''
                              }
                              onFocus={() => {
                                setActiveChartSearchIdx(idx)
                                setActivePartySearchIdx(null)
                                setChartSearchText('')
                              }}
                              onChange={(e) => setChartSearchText(e.target.value)}
                              className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none focus:border-teal-500"
                            />

                            {isSearchingChart && (
                              <div className="absolute top-full right-0 left-0 z-50 bg-slate-950 border-2 border-teal-500 rounded-xl shadow-2xl mt-1 max-h-60 overflow-y-auto divide-y divide-slate-800">
                                {chartSearchResults.length === 0 ? (
                                  <div className="p-3 text-center text-xs text-slate-500">لا توجد حسابات مطابقة</div>
                                ) : (
                                  chartSearchResults.map((acc) => (
                                    <div
                                      key={acc.id}
                                      onClick={() => handleSelectChartAccount(idx, acc)}
                                      className="p-2.5 hover:bg-slate-800 cursor-pointer flex justify-between items-center text-xs"
                                    >
                                      <span className="font-bold text-white">{acc.name}</span>
                                      <span className="font-mono text-amber-400 text-[11px]">{acc.code}</span>
                                    </div>
                                  ))
                                )}
                              </div>
                            )}
                          </td>

                          {/* الأستاذ المساعد حسب الحساب المختار */}
                          <td className="p-2 relative">
                            {line.accountType === 'CUSTOMER' || line.accountType === 'VENDOR' ? (
                              <div className="relative">
                                <input
                                  type="text"
                                  placeholder={line.accountType === 'CUSTOMER' ? '🔍 اختر العميل...' : '🔍 اختر المورد...'}
                                  value={isSearchingParty ? partySearchText : line.accountId ? line.accountName : ''}
                                  onFocus={() => {
                                    setActivePartySearchIdx(idx)
                                    setActiveChartSearchIdx(null)
                                    setPartySearchText('')
                                  }}
                                  onChange={(e) => setPartySearchText(e.target.value)}
                                  className="w-full bg-slate-950 border border-blue-500/50 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
                                />
                                {isSearchingParty && (
                                  <div className="absolute top-full right-0 left-0 z-50 bg-slate-950 border-2 border-blue-500 rounded-xl shadow-2xl mt-1 max-h-52 overflow-y-auto divide-y divide-slate-800">
                                    {partySearchResults.map((item) => (
                                      <div
                                        key={item.id}
                                        onClick={() => {
                                          updateLine(idx, {
                                            accountId: item.id,
                                            accountName: `${selectedAcc?.name || ''}: ${item.name}`,
                                          })
                                          setActivePartySearchIdx(null)
                                        }}
                                        className="p-2.5 hover:bg-slate-800 cursor-pointer flex justify-between text-xs"
                                      >
                                        <span className="font-bold text-white">{item.name}</span>
                                        <span className="text-slate-400 font-mono text-[10px]">{item.code || item.phone}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ) : line.accountType === 'SAFE' ? (
                              <select
                                value={line.accountId || ''}
                                onChange={(e) => {
                                  const s = prereqs.safes.find((x) => x.id === e.target.value)
                                  updateLine(idx, {
                                    accountId: e.target.value,
                                    accountName: s ? `خزنة: ${s.name}` : selectedAcc?.name || '',
                                  })
                                }}
                                className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
                              >
                                {prereqs.safes.map((s) => (
                                  <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                              </select>
                            ) : line.accountType === 'BANK' ? (
                              <select
                                value={line.accountId || ''}
                                onChange={(e) => {
                                  const b = prereqs.banks.find((x) => x.id === e.target.value)
                                  updateLine(idx, {
                                    accountId: e.target.value,
                                    accountName: b ? `بنك: ${b.bankName}` : selectedAcc?.name || '',
                                  })
                                }}
                                className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
                              >
                                {prereqs.banks.map((b) => (
                                  <option key={b.id} value={b.id}>{b.bankName} - {b.accountNumber}</option>
                                ))}
                              </select>
                            ) : line.accountType === 'EMPLOYEE' ? (
                              <select
                                value={line.accountId || ''}
                                onChange={(e) => {
                                  const emp = prereqs.employees.find((x) => x.id === e.target.value)
                                  updateLine(idx, {
                                    accountId: e.target.value,
                                    accountName: emp ? `موظف: ${emp.name}` : selectedAcc?.name || '',
                                  })
                                }}
                                className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
                              >
                                {prereqs.employees.map((emp) => (
                                  <option key={emp.id} value={emp.id}>{emp.name}</option>
                                ))}
                              </select>
                            ) : line.accountType === 'OTHER_ACCOUNT' ? (
                              <select
                                value={line.accountId || ''}
                                onChange={(e) => {
                                  const oa = prereqs.otherAccounts.find((x) => x.id === e.target.value)
                                  updateLine(idx, {
                                    accountId: e.target.value,
                                    accountName: oa ? `${oa.name} (${oa.type})` : selectedAcc?.name || '',
                                  })
                                }}
                                className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
                              >
                                {prereqs.otherAccounts.map((oa) => (
                                  <option key={oa.id} value={oa.id}>{oa.name} ({oa.type})</option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-xs text-slate-500 px-2">حساب عام مباشر</span>
                            )}
                          </td>

                          {/* مركز التكلفة */}
                          <td className="p-2">
                            <select
                              value={line.costCenterId || ''}
                              onChange={(e) => updateLine(idx, { costCenterId: e.target.value })}
                              className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs text-slate-200 outline-none"
                            >
                              <option value="">بدون مركز</option>
                              {prereqs.costCenters.map((cc) => (
                                <option key={cc.id} value={cc.id}>{cc.name}</option>
                              ))}
                            </select>
                          </td>

                          <td className="p-2">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="0.00"
                              value={line.debit || ''}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0
                                updateLine(idx, { debit: val, ...(val > 0 && { credit: 0 }) })
                              }}
                              className="w-full bg-slate-950 border border-emerald-500/50 rounded-xl p-2.5 text-center font-mono font-bold text-emerald-400 text-sm outline-none"
                            />
                          </td>

                          <td className="p-2">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="0.00"
                              value={line.credit || ''}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value) || 0
                                updateLine(idx, { credit: val, ...(val > 0 && { debit: 0 }) })
                              }}
                              className="w-full bg-slate-950 border border-rose-500/50 rounded-xl p-2.5 text-center font-mono font-bold text-rose-400 text-sm outline-none"
                            />
                          </td>

                          <td className="p-2">
                            <input
                              type="text"
                              placeholder="ملاحظة..."
                              value={line.notes || ''}
                              onChange={(e) => updateLine(idx, { notes: e.target.value })}
                              className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2 text-xs text-slate-300 outline-none"
                            />
                          </td>

                          <td className="p-2 text-center">
                            <button type="button" onClick={() => removeLine(idx)} className="text-red-400 hover:text-red-300 font-bold">
                              ✕
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <div className="p-4 bg-slate-950 border-t border-slate-700 flex flex-col md:flex-row justify-between items-center gap-4 rounded-b-2xl">
                <div className="flex items-center gap-6 text-sm">
                  <div>
                    <span className="text-xs text-slate-400 block font-bold">إجمالي المدين:</span>
                    <span className="text-xl font-black font-mono text-emerald-400">{totalDebit.toLocaleString()} ج.م</span>
                  </div>

                  <div className="border-r border-slate-800 pr-6">
                    <span className="text-xs text-slate-400 block font-bold">إجمالي الدائن:</span>
                    <span className="text-xl font-black font-mono text-rose-400">{totalCredit.toLocaleString()} ج.م</span>
                  </div>

                  <div className="border-r border-slate-800 pr-6">
                    <span className="text-xs text-slate-400 block font-bold">التوازن:</span>
                    {isBalanced ? (
                      <span className="text-xs font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-3 py-1 rounded-full">
                        ✓ متزن تماماً
                      </span>
                    ) : (
                      <span className="text-xs font-bold text-rose-400 bg-rose-500/10 border border-rose-500/30 px-3 py-1 rounded-full">
                        ⚠️ فرق: {difference.toLocaleString()} ج.م
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={!isBalanced || isSubmitting}
                    onClick={() => handleSaveEntry('DRAFT')}
                    className="bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-white px-5 py-3 rounded-xl font-bold text-xs transition"
                  >
                    📝 حفظ كمسودة
                  </button>

                  <button
                    type="button"
                    disabled={!isBalanced || isSubmitting}
                    onClick={() => handleSaveEntry('POSTED')}
                    className="bg-amber-600 hover:bg-amber-500 disabled:bg-slate-700 disabled:opacity-40 text-white px-7 py-3 rounded-xl font-black text-sm shadow-xl transition"
                  >
                    {isSubmitting ? 'جاري الترحيل...' : '💾 اعتماد وترحيل القيد'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'ENTRIES_LOG' && (
          <div className="space-y-4">
            <div className="bg-slate-800 border border-slate-700 p-4 rounded-2xl flex flex-col md:flex-row justify-between items-center gap-3">
              <div className="flex gap-1.5 flex-wrap">
                {(['ALL', 'POSTED', 'DRAFT', 'REVERSED'] as const).map((st) => (
                  <button
                    key={st}
                    onClick={() => setStatusFilter(st)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                      statusFilter === st ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    {st === 'ALL' ? 'الكل' : st === 'POSTED' ? '✅ مرحّل' : st === 'DRAFT' ? '📝 مسودة' : '🔄 معكوس'}
                  </button>
                ))}
              </div>

              <input
                type="text"
                placeholder="🔍 بحث برقم القيد أو المرجع أو الحساب أو البيان..."
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                className="w-full md:w-80 bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none focus:border-blue-500"
              />
            </div>

            <div className="bg-slate-800 border border-slate-700 rounded-2xl shadow-xl overflow-hidden">
              <div className="divide-y divide-slate-700/60">
                {loading ? (
                  <div className="p-12 text-center text-slate-400 font-bold">جاري تحميل القيود...</div>
                ) : filteredEntries.length === 0 ? (
                  <div className="p-12 text-center text-slate-400 font-bold">لا توجد قيود مطابقة للبحث.</div>
                ) : (
                  filteredEntries.map((entry) => {
                    const isManual = entry.sourceType === 'MANUAL'
                    const isDraft = entry.status === 'DRAFT'
                    const isPosted = entry.status === 'POSTED'

                    return (
                      <div key={entry.id} className="p-5 hover:bg-slate-800/40 transition space-y-3">
                        <div className="flex flex-wrap justify-between items-center gap-2 border-b border-slate-800 pb-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-black text-sm text-amber-400 bg-amber-500/10 px-2.5 py-1 rounded-lg border border-amber-500/30">
                              قيد #{entry.entryNo}
                            </span>

                            <span
                              className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                                entry.status === 'POSTED'
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                  : entry.status === 'DRAFT'
                                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                  : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                              }`}
                            >
                              {entry.status === 'POSTED' ? 'مرحل' : entry.status === 'DRAFT' ? 'مسودة' : 'معكوس'}
                            </span>

                            <span className="text-[11px] bg-slate-900 text-slate-300 border border-slate-700 px-2 py-0.5 rounded-full font-bold">
                              {SOURCE_LABELS[entry.sourceType] || entry.sourceType}
                            </span>

                            {entry.reference && (
                              <span className="text-[11px] font-mono text-cyan-400">[{entry.reference}]</span>
                            )}

                            <span className="font-bold text-white text-base">{entry.description}</span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                            <span className="text-slate-400">{new Date(entry.date).toLocaleDateString('ar-EG')}</span>
                            <span className="text-emerald-400 font-black text-sm">
                              {Number(entry.totalAmount).toLocaleString()} ج.م
                            </span>

                            <button
                              type="button"
                              onClick={() => setSelectedEntryToPrint(entry)}
                              className="bg-slate-700 hover:bg-slate-600 text-white px-2.5 py-1.5 rounded-lg font-bold transition"
                            >
                              🖨️
                            </button>

                            {isDraft && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyId === entry.id}
                                  onClick={() => handlePostDraft(entry.id, entry.entryNo)}
                                  className="bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-1.5 rounded-lg font-bold transition"
                                >
                                  ترحيل ✅
                                </button>
                                <button
                                  type="button"
                                  disabled={busyId === entry.id}
                                  onClick={() => handleDeleteDraft(entry.id, entry.entryNo)}
                                  className="bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white border border-red-500/40 px-2.5 py-1.5 rounded-lg font-bold transition"
                                >
                                  حذف 🗑️
                                </button>
                              </>
                            )}

                            {isPosted && isManual && (
                              <button
                                type="button"
                                disabled={busyId === entry.id}
                                onClick={() => handleReverseEntry(entry.id, entry.entryNo)}
                                className="bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/40 px-2.5 py-1.5 rounded-lg font-bold transition"
                                title="إنشاء قيد عكسي لإلغاء هذا القيد"
                              >
                                🔄 عكس القيد
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full text-right text-xs">
                            <thead className="text-slate-400">
                              <tr>
                                <th className="p-1.5 w-24">الكود</th>
                                <th className="p-1.5">الحساب والطرف</th>
                                <th className="p-1.5 w-36">مركز التكلفة</th>
                                <th className="p-1.5 text-center w-28 text-emerald-400">مدين</th>
                                <th className="p-1.5 text-center w-28 text-rose-400">دائن</th>
                                <th className="p-1.5">البيان</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60 font-mono">
                              {entry.lines?.map((l: any, lIdx: number) => (
                                <tr key={lIdx}>
                                  <td className="p-1.5 text-amber-400 font-bold">{l.chartAccount?.code || '-'}</td>
                                  <td className="p-1.5 text-slate-200 font-sans font-bold">
                                    {l.debit > 0 ? 'من حـ/ ' : 'إلى حـ/ '} {l.accountName}
                                  </td>
                                  <td className="p-1.5 text-purple-300 font-sans text-[11px]">
                                    {l.costCenter?.name || '-'}
                                  </td>
                                  <td className="p-1.5 text-center font-bold text-emerald-400">
                                    {l.debit > 0 ? Number(l.debit).toLocaleString() : '-'}
                                  </td>
                                  <td className="p-1.5 text-center font-bold text-rose-400">
                                    {l.credit > 0 ? Number(l.credit).toLocaleString() : '-'}
                                  </td>
                                  <td className="p-1.5 text-slate-400 font-sans">{l.notes || '-'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {selectedEntryToPrint && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-2xl rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <h3 className="font-black text-lg text-white">سند قيد يومية رقم #{selectedEntryToPrint.entryNo}</h3>
              <button onClick={() => setSelectedEntryToPrint(null)} className="text-slate-400 hover:text-white text-xl">✕</button>
            </div>

            <div className="bg-slate-950 p-4 rounded-xl space-y-1 text-xs">
              <div>البيان: <b className="text-white">{selectedEntryToPrint.description}</b></div>
              <div>التاريخ: <b className="text-slate-300 font-mono">{new Date(selectedEntryToPrint.date).toLocaleDateString('ar-EG')}</b></div>
              <div>المصدر: <b className="text-amber-400">{SOURCE_LABELS[selectedEntryToPrint.sourceType] || selectedEntryToPrint.sourceType}</b></div>
              <div>المسؤول: <b className="text-slate-300">{selectedEntryToPrint.userName || 'المحاسب'}</b></div>
            </div>

            <table className="w-full text-right text-xs">
              <thead className="bg-slate-950 text-slate-300 border-b border-slate-800">
                <tr>
                  <th className="p-2">كود</th>
                  <th className="p-2">طرف الحساب</th>
                  <th className="p-2 text-center w-28">مدين</th>
                  <th className="p-2 text-center w-28">دائن</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 font-mono">
                {selectedEntryToPrint.lines?.map((l: any, i: number) => (
                  <tr key={i}>
                    <td className="p-2 text-amber-400">{l.chartAccount?.code || '-'}</td>
                    <td className="p-2 text-slate-200 font-sans">{l.debit > 0 ? 'من حـ/ ' : 'إلى حـ/ '} {l.accountName}</td>
                    <td className="p-2 text-center font-bold text-emerald-400">{l.debit > 0 ? Number(l.debit).toLocaleString() : '-'}</td>
                    <td className="p-2 text-center font-bold text-rose-400">{l.credit > 0 ? Number(l.credit).toLocaleString() : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex justify-between items-center pt-3 border-t border-slate-800 text-xs">
              <span className="font-black text-emerald-400 text-sm">الإجمالي: {Number(selectedEntryToPrint.totalAmount).toLocaleString()} ج.م</span>
              <button onClick={() => setSelectedEntryToPrint(null)} className="bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-bold">إغلاق</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}