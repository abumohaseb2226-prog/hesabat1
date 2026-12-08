'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import {
  getTrialBalance,
  getGeneralLedgerStatement,
  getIncomeStatement,
  getBalanceSheet,
  getCashFlowStatement,
  getFinancialReportFilterOptions,
  syncHistoricalLedgerFromOperations,
} from '@/app/financial-report-actions'

type TabKey = 'TRIAL_BALANCE' | 'GENERAL_LEDGER' | 'INCOME_STATEMENT' | 'BALANCE_SHEET' | 'CASH_FLOW'

interface ChartAccountOption {
  id: string
  code: string
  name: string
  category: string
}

interface CostCenterOption {
  id: string
  code: string
  name: string
}

export default function ErpFinancialReportsPage() {
  const now = new Date()
  const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0]
  const today = now.toISOString().split('T')[0]

  const [activeTab, setActiveTab] = useState<TabKey>('TRIAL_BALANCE')
  const [startDate, setStartDate] = useState(firstDay)
  const [endDate, setEndDate] = useState(today)
  const [asOfDate, setAsOfDate] = useState(today)
  const [costCenterId, setCostCenterId] = useState('ALL')

  const [chartAccounts, setChartAccounts] = useState<ChartAccountOption[]>([])
  const [costCenters, setCostCenters] = useState<CostCenterOption[]>([])
  const [selectedGlAccountId, setSelectedGlAccountId] = useState('')

  const [loading, setLoading] = useState(false)
  const [isBackfilling, setIsBackfilling] = useState(false)

  const [trialData, setTrialData] = useState<any>(null)
  const [glData, setGlData] = useState<any>(null)
  const [incomeData, setIncomeData] = useState<any>(null)
  const [balanceData, setBalanceData] = useState<any>(null)
  const [cashFlowData, setCashFlowData] = useState<any>(null)

  useEffect(() => {
    getFinancialReportFilterOptions().then((res) => {
      if (res.success) {
        const accs: ChartAccountOption[] = res.chartAccounts || []
        setChartAccounts(accs)
        if (accs.length > 0 && !selectedGlAccountId) {
          setSelectedGlAccountId(accs[0].id)
        }
        setCostCenters(res.costCenters || [])
      }
    })
  }, [])

  const loadActiveReport = useCallback(async () => {
    setLoading(true)
    if (activeTab === 'TRIAL_BALANCE') {
      const res = await getTrialBalance(startDate, endDate, costCenterId)
      if (res.success) setTrialData(res.data)
      else alert(res.error)
    } else if (activeTab === 'GENERAL_LEDGER') {
      if (selectedGlAccountId) {
        const res = await getGeneralLedgerStatement(selectedGlAccountId, startDate, endDate, costCenterId)
        if (res.success) setGlData(res.data)
        else alert(res.error)
      }
    } else if (activeTab === 'INCOME_STATEMENT') {
      const res = await getIncomeStatement(startDate, endDate, costCenterId)
      if (res.success) setIncomeData(res.data)
      else alert(res.error)
    } else if (activeTab === 'BALANCE_SHEET') {
      const res = await getBalanceSheet(asOfDate)
      if (res.success) setBalanceData(res.data)
      else alert(res.error)
    } else if (activeTab === 'CASH_FLOW') {
      const res = await getCashFlowStatement(startDate, endDate)
      if (res.success) setCashFlowData(res.data)
      else alert(res.error)
    }
    setLoading(false)
  }, [activeTab, startDate, endDate, asOfDate, costCenterId, selectedGlAccountId])

  useEffect(() => {
    loadActiveReport()
  }, [loadActiveReport])

  const handleBackfill = async () => {
    if (
      !confirm(
        'سيتم فحص وترحيل أي فواتير بيع/شراء أو مرتجعات أو سندات أو شيكات أو أصول سابقة لم تدخل دفتر الأستاذ العام بعد.\nهل تريد المتابعة؟'
      )
    )
      return

    setIsBackfilling(true)
    const res = await syncHistoricalLedgerFromOperations()
    setIsBackfilling(false)

    if (res.success) {
      alert(res.message)
      loadActiveReport()
    } else {
      alert('❌ خطأ: ' + res.error)
    }
  }

  const openAccountInLedger = (accountId: string) => {
    setSelectedGlAccountId(accountId)
    setActiveTab('GENERAL_LEDGER')
  }

  const fmt = (n: number) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 p-4 md:p-8 font-sans pb-24" dir="rtl">
      <style jsx global>{`
        @media print {
          nav, .no-print { display: none !important; }
          body, .bg-slate-900, .bg-slate-800, .bg-slate-950 {
            background: white !important;
            color: black !important;
            border-color: #ccc !important;
          }
          .text-white, .text-slate-100, .text-slate-200, .text-slate-300, .text-slate-400 {
            color: black !important;
          }
        }
      `}</style>

      {/* الهيدر */}
      <div className="max-w-7xl mx-auto flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-slate-800 border border-slate-700 p-6 rounded-2xl shadow-xl mb-6 no-print">
        <div>
          <div className="flex items-center gap-3">
            <span className="text-3xl">📊</span>
            <div>
              <h1 className="text-2xl md:text-3xl font-black text-white">القوائم والتقارير المحاسبية (ERP)</h1>
              <p className="text-slate-400 text-xs mt-1">
                تقارير مالية مستخرجة 100% من قيود دفتر الأستاذ العام وشجرة الحسابات
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          <button
            type="button"
            onClick={handleBackfill}
            disabled={isBackfilling}
            className="bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white px-4 py-2.5 rounded-xl font-bold text-xs shadow-lg transition flex items-center gap-1.5"
            title="ترحيل أي عمليات سابقة لدفتر الأستاذ"
          >
            <span>🔄</span>
            <span>{isBackfilling ? 'جاري الترحيل...' : 'ترحيل البيانات السابقة للأستاذ'}</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="bg-slate-700 hover:bg-slate-600 text-white px-4 py-2.5 rounded-xl font-bold text-xs transition"
          >
            🖨️ طباعة
          </button>

          <Link
            href="/admin/chart-of-accounts"
            className="bg-teal-600/20 hover:bg-teal-600 text-teal-300 hover:text-white border border-teal-500/40 px-4 py-2.5 rounded-xl font-bold text-xs transition"
          >
            🌳 الشجرة
          </Link>

          <Link href="/admin" className="bg-slate-700 hover:bg-slate-600 text-white px-4 py-2.5 rounded-xl font-bold text-xs transition">
            ← لوحة التحكم
          </Link>
        </div>
      </div>

      {/* التبويبات */}
      <div className="max-w-7xl mx-auto mb-6 flex gap-2 overflow-x-auto no-print">
        <button
          onClick={() => setActiveTab('TRIAL_BALANCE')}
          className={`px-5 py-3 rounded-xl font-bold text-xs sm:text-sm whitespace-nowrap transition ${
            activeTab === 'TRIAL_BALANCE' ? 'bg-blue-600 text-white shadow-lg' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
          }`}
        >
          ⚖️ ميزان المراجعة
        </button>

        <button
          onClick={() => setActiveTab('GENERAL_LEDGER')}
          className={`px-5 py-3 rounded-xl font-bold text-xs sm:text-sm whitespace-nowrap transition ${
            activeTab === 'GENERAL_LEDGER' ? 'bg-indigo-600 text-white shadow-lg' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
          }`}
        >
          📖 دفتر الأستاذ العام
        </button>

        <button
          onClick={() => setActiveTab('INCOME_STATEMENT')}
          className={`px-5 py-3 rounded-xl font-bold text-xs sm:text-sm whitespace-nowrap transition ${
            activeTab === 'INCOME_STATEMENT' ? 'bg-emerald-600 text-white shadow-lg' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
          }`}
        >
          📈 قائمة الدخل (الأرباح والخسائر)
        </button>

        <button
          onClick={() => setActiveTab('BALANCE_SHEET')}
          className={`px-5 py-3 rounded-xl font-bold text-xs sm:text-sm whitespace-nowrap transition ${
            activeTab === 'BALANCE_SHEET' ? 'bg-purple-600 text-white shadow-lg' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
          }`}
        >
          🏛️ قائمة المركز المالي (الميزانية)
        </button>

        <button
          onClick={() => setActiveTab('CASH_FLOW')}
          className={`px-5 py-3 rounded-xl font-bold text-xs sm:text-sm whitespace-nowrap transition ${
            activeTab === 'CASH_FLOW' ? 'bg-cyan-600 text-white shadow-lg' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
          }`}
        >
          💧 التدفقات النقدية
        </button>
      </div>

      {/* شريط الفلاتر */}
      <div className="max-w-7xl mx-auto bg-slate-800 border border-slate-700 p-4 rounded-2xl shadow-lg mb-6 flex flex-wrap items-end gap-3 no-print">
        {activeTab === 'GENERAL_LEDGER' && (
          <div className="flex-1 min-w-[240px]">
            <label className="block text-xs font-bold text-slate-400 mb-1">الحساب في شجرة الحسابات:</label>
            <select
              value={selectedGlAccountId}
              onChange={(e) => setSelectedGlAccountId(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none focus:border-indigo-500"
            >
              {chartAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.code} - {acc.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {activeTab === 'BALANCE_SHEET' ? (
          <div>
            <label className="block text-xs font-bold text-slate-400 mb-1">كما في تاريخ (As of Date):</label>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
            />
          </div>
        ) : (
          <>
            <div>
              <label className="block text-xs font-bold text-slate-400 mb-1">من تاريخ:</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-400 mb-1">إلى تاريخ:</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
              />
            </div>
          </>
        )}

        {(activeTab === 'TRIAL_BALANCE' || activeTab === 'GENERAL_LEDGER' || activeTab === 'INCOME_STATEMENT') && (
          <div>
            <label className="block text-xs font-bold text-slate-400 mb-1">مركز التكلفة:</label>
            <select
              value={costCenterId}
              onChange={(e) => setCostCenterId(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
            >
              <option value="ALL">جميع مراكز التكلفة</option>
              {costCenters.map((cc) => (
                <option key={cc.id} value={cc.id}>
                  {cc.code} - {cc.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <button
          type="button"
          onClick={loadActiveReport}
          className="bg-blue-600 hover:bg-blue-500 text-white px-5 py-2.5 rounded-xl text-xs font-bold shadow transition"
        >
          تحديث التقرير ⟳
        </button>
      </div>

      <div className="max-w-7xl mx-auto">
        {loading && (
          <div className="p-16 text-center text-slate-400 font-bold text-lg animate-pulse">
            جاري استخراج التقرير من دفتر الأستاذ العام...
          </div>
        )}

        {/* ============================================================ */}
        {/* 1. ميزان المراجعة */}
        {/* ============================================================ */}
        {!loading && activeTab === 'TRIAL_BALANCE' && trialData && (
          <div className="space-y-4">
            <div className="flex flex-wrap justify-between items-center bg-slate-800 border border-slate-700 p-4 rounded-2xl">
              <div className="text-sm font-bold text-white">
                ميزان المراجعة بالمجاميع والأرصدة من <span className="font-mono text-amber-400">{trialData.dateRange.start}</span> إلى{' '}
                <span className="font-mono text-amber-400">{trialData.dateRange.end}</span>
              </div>
              {trialData.totals.isBalanced ? (
                <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-4 py-1.5 rounded-full text-xs font-black">
                  ✓ الميزان متزن 100% (المدين = الدائن)
                </span>
              ) : (
                <span className="bg-rose-500/20 text-rose-300 border border-rose-500/40 px-4 py-1.5 rounded-full text-xs font-black">
                  ⚠️ تنبيه: يوجد فرق غير متزن بمقدار {fmt(trialData.totals.difference)} ج.م
                </span>
              )}
            </div>

            <div className="bg-slate-800 border border-slate-700 rounded-2xl shadow-xl overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-950 text-slate-300 font-bold border-b border-slate-700">
                  <tr>
                    <th className="p-3" rowSpan={2}>الكود</th>
                    <th className="p-3" rowSpan={2}>اسم الحساب (اضغط لعرض الأستاذ)</th>
                    <th className="p-2 text-center border-x border-slate-800" colSpan={2}>رصيد أول المدة</th>
                    <th className="p-2 text-center border-x border-slate-800" colSpan={2}>حركة الفترة</th>
                    <th className="p-2 text-center border-x border-slate-800" colSpan={2}>الرصيد الختامي</th>
                  </tr>
                  <tr className="bg-slate-900 text-[11px]">
                    <th className="p-2 text-center text-emerald-400 border-r border-slate-800">مدين</th>
                    <th className="p-2 text-center text-rose-400">دائن</th>
                    <th className="p-2 text-center text-emerald-400 border-r border-slate-800">مدين</th>
                    <th className="p-2 text-center text-rose-400">دائن</th>
                    <th className="p-2 text-center text-emerald-400 border-r border-slate-800">مدين</th>
                    <th className="p-2 text-center text-rose-400">دائن</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/60 font-mono">
                  {trialData.rows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-12 text-center font-sans text-slate-400 font-bold">
                        لا توجد قيود مرحلة بعد. اضغط على زر "ترحيل البيانات السابقة للأستاذ" بالأعلى لملء دفتر الأستاذ.
                      </td>
                    </tr>
                  ) : (
                    trialData.rows.map((r: any) => (
                      <tr
                        key={r.id}
                        onClick={() => openAccountInLedger(r.id)}
                        className="hover:bg-slate-700/30 cursor-pointer transition"
                      >
                        <td className="p-3 font-bold text-amber-400">{r.code}</td>
                        <td className="p-3 font-sans font-bold text-white hover:text-blue-400">{r.name}</td>
                        <td className="p-3 text-center text-emerald-300 border-r border-slate-800">{r.openingDebit > 0 ? fmt(r.openingDebit) : '-'}</td>
                        <td className="p-3 text-center text-rose-300">{r.openingCredit > 0 ? fmt(r.openingCredit) : '-'}</td>
                        <td className="p-3 text-center text-emerald-400 border-r border-slate-800">{r.periodDebit > 0 ? fmt(r.periodDebit) : '-'}</td>
                        <td className="p-3 text-center text-rose-400">{r.periodCredit > 0 ? fmt(r.periodCredit) : '-'}</td>
                        <td className="p-3 text-center font-black text-emerald-400 border-r border-slate-800">{r.closingDebit > 0 ? fmt(r.closingDebit) : '-'}</td>
                        <td className="p-3 text-center font-black text-rose-400">{r.closingCredit > 0 ? fmt(r.closingCredit) : '-'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
                {trialData.rows.length > 0 && (
                  <tfoot className="bg-slate-950 font-black font-mono text-xs border-t-2 border-slate-600">
                    <tr>
                      <td colSpan={2} className="p-3.5 font-sans text-white text-sm">الإجمالي الكلي</td>
                      <td className="p-3.5 text-center text-emerald-400 border-r border-slate-800">{fmt(trialData.totals.openingDebit)}</td>
                      <td className="p-3.5 text-center text-rose-400">{fmt(trialData.totals.openingCredit)}</td>
                      <td className="p-3.5 text-center text-emerald-400 border-r border-slate-800">{fmt(trialData.totals.periodDebit)}</td>
                      <td className="p-3.5 text-center text-rose-400">{fmt(trialData.totals.periodCredit)}</td>
                      <td className="p-3.5 text-center text-emerald-300 text-sm border-r border-slate-800">{fmt(trialData.totals.closingDebit)}</td>
                      <td className="p-3.5 text-center text-rose-300 text-sm">{fmt(trialData.totals.closingCredit)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* 2. دفتر الأستاذ العام */}
        {/* ============================================================ */}
        {!loading && activeTab === 'GENERAL_LEDGER' && glData && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-slate-800 border border-slate-700 p-4 rounded-2xl">
                <span className="text-xs text-slate-400 block">رصيد أول المدة</span>
                <span className="text-xl font-black font-mono text-slate-200">{fmt(glData.openingBalance)} ج.م</span>
              </div>
              <div className="bg-slate-800 border border-slate-700 p-4 rounded-2xl">
                <span className="text-xs text-slate-400 block">إجمالي المدين (خلال الفترة)</span>
                <span className="text-xl font-black font-mono text-emerald-400">{fmt(glData.totalDebit)} ج.م</span>
              </div>
              <div className="bg-slate-800 border border-slate-700 p-4 rounded-2xl">
                <span className="text-xs text-slate-400 block">إجمالي الدائن (خلال الفترة)</span>
                <span className="text-xl font-black font-mono text-rose-400">{fmt(glData.totalCredit)} ج.م</span>
              </div>
              <div className="bg-slate-800 border border-indigo-500/40 p-4 rounded-2xl">
                <span className="text-xs text-indigo-300 block">الرصيد الختامي ({glData.account.code})</span>
                <span className="text-xl font-black font-mono text-white">{fmt(glData.closingBalance)} ج.م</span>
              </div>
            </div>

            <div className="bg-slate-800 border border-slate-700 rounded-2xl shadow-xl overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-950 text-slate-300 font-bold border-b border-slate-700">
                  <tr>
                    <th className="p-3">رقم القيد</th>
                    <th className="p-3">التاريخ</th>
                    <th className="p-3">المرجع</th>
                    <th className="p-3">البيان والحساب المساعد</th>
                    <th className="p-3">مركز التكلفة</th>
                    <th className="p-3 text-center text-emerald-400">مدين</th>
                    <th className="p-3 text-center text-rose-400">دائن</th>
                    <th className="p-3 text-center">الرصيد التراكمي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/60 font-mono">
                  {glData.movements.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-10 text-center font-sans text-slate-400">
                        لا توجد حركات مسجلة على هذا الحساب في الفترة المحددة
                      </td>
                    </tr>
                  ) : (
                    glData.movements.map((m: any) => (
                      <tr key={m.id} className="hover:bg-slate-700/30">
                        <td className="p-3 text-amber-400 font-bold">#{m.entryNo}</td>
                        <td className="p-3 text-slate-400">{new Date(m.date).toLocaleDateString('ar-EG')}</td>
                        <td className="p-3 text-cyan-400">{m.reference}</td>
                        <td className="p-3 font-sans font-medium text-white">
                          {m.description}
                          <span className="block text-[10px] text-slate-400">{m.accountName}</span>
                        </td>
                        <td className="p-3 font-sans text-purple-300">{m.costCenterName}</td>
                        <td className="p-3 text-center font-bold text-emerald-400">{m.debit > 0 ? fmt(m.debit) : '-'}</td>
                        <td className="p-3 text-center font-bold text-rose-400">{m.credit > 0 ? fmt(m.credit) : '-'}</td>
                        <td className="p-3 text-center font-black text-white">{fmt(m.balance)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* 3. قائمة الدخل */}
        {/* ============================================================ */}
        {!loading && activeTab === 'INCOME_STATEMENT' && incomeData && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-slate-800 border border-slate-700 p-5 rounded-2xl">
                <span className="text-xs text-slate-400 block">صافي المبيعات</span>
                <span className="text-2xl font-black font-mono text-blue-400">{fmt(incomeData.sales.netSalesRevenue)} <small className="text-xs">ج.م</small></span>
              </div>
              <div className="bg-slate-800 border border-slate-700 p-5 rounded-2xl">
                <span className="text-xs text-slate-400 block">صافي تكلفة المبيعات</span>
                <span className="text-2xl font-black font-mono text-amber-400">{fmt(incomeData.cogs.netCOGS)} <small className="text-xs">ج.م</small></span>
              </div>
              <div className="bg-slate-800 border border-slate-700 p-5 rounded-2xl">
                <span className="text-xs text-slate-400 block">مجمل الربح ({incomeData.profitability.grossProfitMargin}%)</span>
                <span className="text-2xl font-black font-mono text-emerald-400">{fmt(incomeData.profitability.grossProfit)} <small className="text-xs">ج.م</small></span>
              </div>
              <div className="bg-slate-800 border border-emerald-500/40 p-5 rounded-2xl">
                <span className="text-xs text-emerald-300 block">صافي الربح ({incomeData.profitability.netProfitMargin}%)</span>
                <span className={`text-2xl font-black font-mono ${incomeData.profitability.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {fmt(incomeData.profitability.netProfit)} <small className="text-xs">ج.م</small>
                </span>
              </div>
            </div>

            <div className="bg-slate-800 border border-slate-700 rounded-2xl p-6 shadow-xl space-y-4">
              <h2 className="text-lg font-black text-white border-b border-slate-700 pb-3">
                تقرير قائمة الدخل التفصيلي ({incomeData.dateRange.start} إلى {incomeData.dateRange.end})
              </h2>

              <div className="space-y-2.5 text-sm">
                <div className="flex justify-between p-2.5 bg-slate-950/60 rounded-xl">
                  <span>مبيعات المعرض والجملة (410101)</span>
                  <span className="font-mono font-bold text-blue-300">{fmt(incomeData.sales.showroomSales)} ج.م</span>
                </div>
                <div className="flex justify-between p-2.5 bg-slate-950/60 rounded-xl">
                  <span>مبيعات البازار المباشرة (410102)</span>
                  <span className="font-mono font-bold text-blue-300">{fmt(incomeData.sales.bazaarSales)} ج.م</span>
                </div>
                <div className="flex justify-between p-2.5 bg-slate-950/60 rounded-xl text-rose-300">
                  <span>(-) مردودات ومسموحات المبيعات (420101)</span>
                  <span className="font-mono font-bold">-{fmt(incomeData.sales.totalReturnsRevenue)} ج.م</span>
                </div>
                <div className="flex justify-between p-2.5 bg-slate-950/60 rounded-xl text-rose-300">
                  <span>(-) خصم مسموح به للعملاء (420102)</span>
                  <span className="font-mono font-bold">-{fmt(incomeData.sales.totalDiscountsAllowed)} ج.م</span>
                </div>
                <div className="flex justify-between p-3 bg-blue-950/40 border border-blue-500/30 rounded-xl font-black text-white">
                  <span>= صافي المبيعات</span>
                  <span className="font-mono text-blue-400">{fmt(incomeData.sales.netSalesRevenue)} ج.م</span>
                </div>

                <div className="flex justify-between p-2.5 bg-slate-950/60 rounded-xl text-amber-300">
                  <span>(-) تكلفة البضاعة المباعة وصافي تسويات المخزون (51)</span>
                  <span className="font-mono font-bold">-{fmt(incomeData.cogs.netCOGS)} ج.م</span>
                </div>
                <div className="flex justify-between p-3 bg-emerald-950/30 border border-emerald-500/30 rounded-xl font-black text-white">
                  <span>= مجمل الربح التجاري (Gross Profit)</span>
                  <span className="font-mono text-emerald-400">{fmt(incomeData.profitability.grossProfit)} ج.م</span>
                </div>

                {incomeData.sales.otherRevenues > 0 && (
                  <div className="flex justify-between p-2.5 bg-slate-950/60 rounded-xl text-emerald-300">
                    <span>(+) إيرادات أخرى وزيادة جرد (43)</span>
                    <span className="font-mono font-bold">+{fmt(incomeData.sales.otherRevenues)} ج.م</span>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-700">
                  <div className="text-xs font-bold text-slate-400 mb-2">المصروفات التشغيلية والإدارية (حسب بنود الشجرة):</div>
                  {incomeData.expenseBreakdown.length === 0 ? (
                    <div className="text-xs text-slate-500 p-2">لا توجد مصروفات مسجلة في الفترة</div>
                  ) : (
                    incomeData.expenseBreakdown.map((exp: any) => (
                      <div key={exp.id} className="flex justify-between p-2 border-b border-slate-800 text-xs">
                        <span className="text-slate-300">
                          <span className="font-mono text-amber-400 ml-2">{exp.code}</span>
                          {exp.name}
                        </span>
                        <span className="font-mono font-bold text-rose-400">-{fmt(exp.amount)} ج.م</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="flex justify-between p-4 bg-slate-950 border-2 border-emerald-500/50 rounded-2xl font-black text-lg">
                  <span className="text-white">= صافي الربح / (الخسارة) النهائي</span>
                  <span className={`font-mono ${incomeData.profitability.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {fmt(incomeData.profitability.netProfit)} ج.م
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* 4. قائمة المركز المالي (بدون ترقيع!) */}
        {/* ============================================================ */}
        {!loading && activeTab === 'BALANCE_SHEET' && balanceData && (
          <div className="space-y-4">
            <div className="flex flex-wrap justify-between items-center bg-slate-800 border border-slate-700 p-4 rounded-2xl">
              <div className="text-sm font-bold text-white">
                قائمة المركز المالي كما في تاريخ: <span className="font-mono text-purple-400">{balanceData.date}</span>
              </div>
              {balanceData.auditCheck.isBalanced ? (
                <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-4 py-1.5 rounded-full text-xs font-black">
                  ✓ المعادلة المحاسبية متزنة تماماً (الأصول = الخصوم + حقوق الملكية)
                </span>
              ) : (
                <span className="bg-rose-500/20 text-rose-300 border border-rose-500/40 px-4 py-1.5 rounded-full text-xs font-black">
                  ⚠️ تنبيه: فرق عدم اتزان = {fmt(balanceData.auditCheck.imbalanceDiff)} ج.م
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* جانب الأصول */}
              <div className="bg-slate-800 border border-slate-700 rounded-2xl p-5 shadow-xl space-y-4">
                <h3 className="text-lg font-black text-emerald-400 border-b border-slate-700 pb-2">🏛️ جانب الأصول (Assets)</h3>

                <div className="space-y-2">
                  <div className="text-xs font-bold text-slate-400">الأصول المتداولة (11)</div>
                  {balanceData.assets.currentAssetsList.map((a: any) => (
                    <div key={a.id} className="flex justify-between p-2 bg-slate-950/60 rounded-lg text-xs">
                      <span><b className="font-mono text-amber-400 ml-1.5">{a.code}</b> {a.name}</span>
                      <span className="font-mono font-bold text-white">{fmt(a.balance)} ج.م</span>
                    </div>
                  ))}
                  <div className="flex justify-between p-2.5 bg-slate-900 rounded-xl text-xs font-black text-emerald-300">
                    <span>مجموع الأصول المتداولة</span>
                    <span className="font-mono">{fmt(balanceData.assets.totalCurrentAssets)} ج.م</span>
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-700">
                  <div className="text-xs font-bold text-slate-400">الأصول الثابتة وصافي الإهلاك (12)</div>
                  {balanceData.assets.fixedAssetsList.map((a: any) => (
                    <div key={a.id} className="flex justify-between p-2 bg-slate-950/60 rounded-lg text-xs">
                      <span><b className="font-mono text-amber-400 ml-1.5">{a.code}</b> {a.name}</span>
                      <span className="font-mono font-bold text-white">{fmt(a.balance)} ج.م</span>
                    </div>
                  ))}
                  <div className="flex justify-between p-2.5 bg-slate-900 rounded-xl text-xs font-black text-emerald-300">
                    <span>صافي الأصول الثابتة</span>
                    <span className="font-mono">{fmt(balanceData.assets.totalFixedAssets)} ج.م</span>
                  </div>
                </div>

                <div className="flex justify-between p-4 bg-emerald-950/40 border border-emerald-500/40 rounded-2xl font-black text-base">
                  <span>إجمالي الأصول</span>
                  <span className="font-mono text-emerald-400">{fmt(balanceData.assets.totalAssets)} ج.م</span>
                </div>
              </div>

              {/* جانب الخصوم وحقوق الملكية */}
              <div className="bg-slate-800 border border-slate-700 rounded-2xl p-5 shadow-xl space-y-4">
                <h3 className="text-lg font-black text-rose-400 border-b border-slate-700 pb-2">⚖️ الخصوم وحقوق الملكية</h3>

                <div className="space-y-2">
                  <div className="text-xs font-bold text-slate-400">الخصوم والالتزامات (2)</div>
                  {balanceData.liabilities.liabilitiesList.map((l: any) => (
                    <div key={l.id} className="flex justify-between p-2 bg-slate-950/60 rounded-lg text-xs">
                      <span><b className="font-mono text-amber-400 ml-1.5">{l.code}</b> {l.name}</span>
                      <span className="font-mono font-bold text-white">{fmt(l.balance)} ج.م</span>
                    </div>
                  ))}
                  <div className="flex justify-between p-2.5 bg-slate-900 rounded-xl text-xs font-black text-rose-300">
                    <span>إجمالي الالتزامات</span>
                    <span className="font-mono">{fmt(balanceData.liabilities.totalLiabilities)} ج.م</span>
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-700">
                  <div className="text-xs font-bold text-slate-400">حقوق الملكية (3)</div>
                  {balanceData.equity.equityList.map((e: any) => (
                    <div key={e.id} className="flex justify-between p-2 bg-slate-950/60 rounded-lg text-xs">
                      <span><b className="font-mono text-amber-400 ml-1.5">{e.code}</b> {e.name}</span>
                      <span className="font-mono font-bold text-white">{fmt(e.balance)} ج.م</span>
                    </div>
                  ))}
                  <div className="flex justify-between p-2 bg-purple-950/30 border border-purple-500/30 rounded-lg text-xs font-bold">
                    <span className="text-purple-200">صافي ربح / (خسارة) الفترة غير المرحّل</span>
                    <span className="font-mono text-purple-300">{fmt(balanceData.equity.currentPeriodNetProfit)} ج.م</span>
                  </div>
                  <div className="flex justify-between p-2.5 bg-slate-900 rounded-xl text-xs font-black text-purple-300">
                    <span>إجمالي حقوق الملكية</span>
                    <span className="font-mono">{fmt(balanceData.equity.totalEquity)} ج.م</span>
                  </div>
                </div>

                <div className="flex justify-between p-4 bg-purple-950/40 border border-purple-500/40 rounded-2xl font-black text-base">
                  <span>إجمالي الخصوم وحقوق الملكية</span>
                  <span className="font-mono text-purple-300">{fmt(balanceData.equity.totalLiabilitiesAndEquity)} ج.م</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* 5. التدفقات النقدية */}
        {/* ============================================================ */}
        {!loading && activeTab === 'CASH_FLOW' && cashFlowData && (
          <div className="bg-slate-800 border border-slate-700 rounded-2xl p-6 shadow-xl space-y-5">
            <h2 className="text-lg font-black text-white border-b border-slate-700 pb-3">
              💧 قائمة التدفقات النقدية ({cashFlowData.dateRange.start} إلى {cashFlowData.dateRange.end})
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
              <div className="bg-slate-950 border border-slate-800 p-4 rounded-2xl space-y-2">
                <div className="font-bold text-emerald-400">1. الأنشطة التشغيلية</div>
                <div className="flex justify-between text-xs"><span>تدفقات داخلة:</span><span className="font-mono text-emerald-300">+{fmt(cashFlowData.operating.inflows)}</span></div>
                <div className="flex justify-between text-xs"><span>تدفقات خارجة:</span><span className="font-mono text-rose-300">-{fmt(cashFlowData.operating.outflows)}</span></div>
                <div className="flex justify-between font-black pt-2 border-t border-slate-800">
                  <span>الصافي التشغيلي:</span>
                  <span className="font-mono text-white">{fmt(cashFlowData.operating.netOperatingCashFlow)} ج.م</span>
                </div>
              </div>

              <div className="bg-slate-950 border border-slate-800 p-4 rounded-2xl space-y-2">
                <div className="font-bold text-amber-400">2. الأنشطة الاستثمارية (الأصول)</div>
                <div className="flex justify-between text-xs"><span>تدفقات داخلة:</span><span className="font-mono text-emerald-300">+{fmt(cashFlowData.investing.inflows)}</span></div>
                <div className="flex justify-between text-xs"><span>تدفقات خارجة:</span><span className="font-mono text-rose-300">-{fmt(cashFlowData.investing.outflows)}</span></div>
                <div className="flex justify-between font-black pt-2 border-t border-slate-800">
                  <span>الصافي الاستثماري:</span>
                  <span className="font-mono text-white">{fmt(cashFlowData.investing.netInvestingCashFlow)} ج.م</span>
                </div>
              </div>

              <div className="bg-slate-950 border border-slate-800 p-4 rounded-2xl space-y-2">
                <div className="font-bold text-blue-400">3. الأنشطة التمويلية (القروض والشركاء)</div>
                <div className="flex justify-between text-xs"><span>تدفقات داخلة:</span><span className="font-mono text-emerald-300">+{fmt(cashFlowData.financing.inflows)}</span></div>
                <div className="flex justify-between text-xs"><span>تدفقات خارجة:</span><span className="font-mono text-rose-300">-{fmt(cashFlowData.financing.outflows)}</span></div>
                <div className="flex justify-between font-black pt-2 border-t border-slate-800">
                  <span>الصافي التمويلي:</span>
                  <span className="font-mono text-white">{fmt(cashFlowData.financing.netFinancingCashFlow)} ج.م</span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-slate-700">
              <div className="bg-slate-900 p-4 rounded-xl">
                <span className="text-xs text-slate-400 block">رصيد النقدية أول الفترة (خزن وبنوك)</span>
                <span className="text-xl font-black font-mono text-slate-200">{fmt(cashFlowData.summary.openingLiquidity)} ج.م</span>
              </div>
              <div className="bg-slate-900 p-4 rounded-xl">
                <span className="text-xs text-slate-400 block">صافي التغير في النقدية</span>
                <span className={`text-xl font-black font-mono ${cashFlowData.summary.netCashChange >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {fmt(cashFlowData.summary.netCashChange)} ج.م
                </span>
              </div>
              <div className="bg-cyan-950/40 border border-cyan-500/40 p-4 rounded-xl">
                <span className="text-xs text-cyan-300 block">رصيد النقدية آخر الفترة</span>
                <span className="text-2xl font-black font-mono text-cyan-300">{fmt(cashFlowData.summary.totalClosingLiquidity)} ج.م</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}