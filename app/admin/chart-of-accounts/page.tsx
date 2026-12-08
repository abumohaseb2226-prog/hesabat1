'use client'

import { useState, useEffect, useMemo, type ReactNode } from 'react'
import Link from 'next/link'
import {
  initializeErpChartOfAccounts,
  getErpChartTree,
  createErpAccount,
  updateErpAccount,
  deleteErpAccount,
  getCostCenters,
  createCostCenter,
  toggleCostCenterStatus,
  getFiscalYears,
  createFiscalYear,
  toggleFiscalPeriodLock,
  ChartAccountNode,
} from '@/app/coa-actions'

const CATEGORY_LABELS: Record<string, string> = {
  ALL: '📋 الكل',
  ASSET: '🏛️ الأصول (1)',
  LIABILITY: '⚖️ الخصوم (2)',
  EQUITY: '💼 حقوق الملكية (3)',
  REVENUE: '📈 الإيرادات (4)',
  EXPENSE: '💸 التكاليف والمصروفات (5)',
}

export default function ErpChartOfAccountsPage() {
  const [activeTab, setActiveTab] = useState<'TREE' | 'COST_CENTERS' | 'FISCAL'>('TREE')
  const [loading, setLoading] = useState(true)
  const [isInitializing, setIsInitializing] = useState(false)

  const [tree, setTree] = useState<ChartAccountNode[]>([])
  const [flatCount, setFlatCount] = useState(0)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [searchTerm, setSearchTerm] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL')

  const [addParentNode, setAddParentNode] = useState<ChartAccountNode | null>(null)
  const [addForm, setAddForm] = useState({
    name: '',
    code: '',
    isGroup: false,
    type: 'DEBIT' as 'DEBIT' | 'CREDIT',
    cashFlowType: '',
    description: '',
  })
  const [isSavingAccount, setIsSavingAccount] = useState(false)

  const [editNode, setEditNode] = useState<ChartAccountNode | null>(null)
  const [editForm, setEditForm] = useState({
    name: '',
    isActive: true,
    cashFlowType: '',
    description: '',
  })

  const [costCenters, setCostCenters] = useState<any[]>([])
  const [ccForm, setCcForm] = useState({ code: '', name: '', description: '' })
  const [isSavingCc, setIsSavingCc] = useState(false)

  const [fiscalYears, setFiscalYears] = useState<any[]>([])
  const [newYearNum, setNewYearNum] = useState(String(new Date().getFullYear() + 1))

  const loadAllData = async () => {
    setLoading(true)
    const [resTree, resCc, resFy] = await Promise.all([
      getErpChartTree(),
      getCostCenters(),
      getFiscalYears(),
    ])

    if (resTree.success) {
      setTree(resTree.tree || [])
      setFlatCount(resTree.flatCount || 0)
      const defaultExpanded = new Set<string>()
      const collectTopLevels = (nodes: ChartAccountNode[]) => {
        nodes.forEach((n) => {
          if (n.level <= 2) defaultExpanded.add(n.id)
          if (n.children.length > 0) collectTopLevels(n.children)
        })
      }
      collectTopLevels(resTree.tree || [])
      setExpandedIds(defaultExpanded)
    }

    if (resCc.success) setCostCenters(resCc.centers || [])
    if (resFy.success) setFiscalYears(resFy.years || [])
    setLoading(false)
  }

  useEffect(() => {
    loadAllData()
  }, [])

  const handleInitStandardCoa = async () => {
    if (
      !confirm(
        'سيتم إنشاء/تحديث حسابات شجرة الـ ERP القياسية ومراكز التكلفة والسنة المالية الحالية دون المساس بأي أرصدة أو بيانات سابقة. هل تريد المتابعة؟'
      )
    )
      return

    setIsInitializing(true)
    const res = await initializeErpChartOfAccounts()
    setIsInitializing(false)

    if (res.success) {
      alert(res.message)
      loadAllData()
    } else {
      alert('❌ خطأ: ' + res.error)
    }
  }

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const expandAll = () => {
    const all = new Set<string>()
    const walk = (nodes: ChartAccountNode[]) => {
      nodes.forEach((n) => {
        if (n.children.length > 0) all.add(n.id)
        walk(n.children)
      })
    }
    walk(tree)
    setExpandedIds(all)
  }

  const collapseAll = () => {
    setExpandedIds(new Set())
  }

  const filteredTree = useMemo(() => {
    const q = searchTerm.trim().toLowerCase()

    const filterNodes = (nodes: ChartAccountNode[]): ChartAccountNode[] => {
      const result: ChartAccountNode[] = []
      for (const node of nodes) {
        if (categoryFilter !== 'ALL' && node.category !== categoryFilter) continue

        const filteredChildren = filterNodes(node.children)
        const selfMatch =
          !q ||
          node.name.toLowerCase().includes(q) ||
          node.code.toLowerCase().includes(q)

        if (selfMatch || filteredChildren.length > 0) {
          result.push({
            ...node,
            children: q
              ? filteredChildren
              : node.children.filter((c) => categoryFilter === 'ALL' || c.category === categoryFilter),
          })
        }
      }
      return result
    }

    return filterNodes(tree)
  }, [tree, searchTerm, categoryFilter])

  const openAddModal = (parent: ChartAccountNode) => {
    setAddParentNode(parent)
    setAddForm({
      name: '',
      code: '',
      isGroup: false,
      type: (parent.type as 'DEBIT' | 'CREDIT') || 'DEBIT',
      cashFlowType: parent.cashFlowType || '',
      description: '',
    })
  }

  const handleSaveNewAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!addParentNode) return

    setIsSavingAccount(true)
    const res = await createErpAccount({
      parentId: addParentNode.id,
      name: addForm.name,
      code: addForm.code,
      isGroup: addForm.isGroup,
      type: addForm.type,
      cashFlowType: addForm.cashFlowType || null,
      description: addForm.description,
    })
    setIsSavingAccount(false)

    if (res.success) {
      alert(res.message)
      setExpandedIds((prev) => new Set(prev).add(addParentNode.id))
      setAddParentNode(null)
      loadAllData()
    } else {
      alert('❌ خطأ: ' + res.error)
    }
  }

  const openEditModal = (node: ChartAccountNode) => {
    setEditNode(node)
    setEditForm({
      name: node.name,
      isActive: node.isActive,
      cashFlowType: node.cashFlowType || '',
      description: node.description || '',
    })
  }

  const handleSaveEditAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editNode) return

    setIsSavingAccount(true)
    const res = await updateErpAccount({
      id: editNode.id,
      name: editForm.name,
      isActive: editForm.isActive,
      cashFlowType: editForm.cashFlowType || null,
      description: editForm.description,
    })
    setIsSavingAccount(false)

    if (res.success) {
      alert(res.message)
      setEditNode(null)
      loadAllData()
    } else {
      alert('❌ خطأ: ' + res.error)
    }
  }

  const handleDeleteAccount = async (node: ChartAccountNode) => {
    if (!confirm(`هل أنت متأكد من حذف الحساب (${node.code} - ${node.name})؟`)) return
    const res = await deleteErpAccount(node.id)
    if (res.success) {
      alert(res.message)
      loadAllData()
    } else {
      alert('❌ ' + res.error)
    }
  }

  const handleCreateCostCenter = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsSavingCc(true)
    const res = await createCostCenter(ccForm)
    setIsSavingCc(false)
    if (res.success) {
      alert(res.message)
      setCcForm({ code: '', name: '', description: '' })
      loadAllData()
    } else {
      alert('❌ ' + res.error)
    }
  }

  const handleCreateFiscalYear = async (e: React.FormEvent) => {
    e.preventDefault()
    const num = parseInt(newYearNum, 10)
    if (isNaN(num) || num < 2020 || num > 2050) return alert('أدخل سنة صحيحة')
    const res = await createFiscalYear(num)
    if (res.success) {
      alert(res.message)
      loadAllData()
    } else {
      alert('❌ ' + res.error)
    }
  }

  const renderRows = (nodes: ChartAccountNode[]): ReactNode[] => {
    const rows: ReactNode[] = []
    const isSearching = searchTerm.trim().length > 0

    nodes.forEach((node) => {
      const hasChildren = node.children.length > 0
      const isExpanded = isSearching || expandedIds.has(node.id)
      const indentPx = (node.level - 1) * 24

      rows.push(
        <tr
          key={node.id}
          className={`border-b border-slate-800/80 transition ${
            node.level === 1
              ? 'bg-slate-900/90 font-black'
              : node.isGroup
              ? 'bg-slate-800/40 font-bold'
              : 'hover:bg-slate-800/30'
          } ${!node.isActive ? 'opacity-50' : ''}`}
        >
          <td className="p-3 font-mono text-xs font-bold text-amber-400 whitespace-nowrap w-32">
            {node.code}
          </td>

          <td className="p-3">
            <div className="flex items-center gap-2" style={{ paddingRight: `${indentPx}px` }}>
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() => toggleExpand(node.id)}
                  className="w-6 h-6 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center text-xs font-bold border border-slate-700"
                >
                  {isExpanded ? '▾' : '◂'}
                </button>
              ) : (
                <span className="w-6 text-center text-slate-600 text-xs">
                  {node.isGroup ? '📁' : '•'}
                </span>
              )}

              <span className="text-sm">{node.isGroup ? '📁' : '📄'}</span>

              <span className={`${node.level === 1 ? 'text-white text-base' : 'text-slate-100 text-sm'}`}>
                {node.name}
              </span>

              {node.subLedgerType && (
                <span className="text-[10px] bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 px-2 py-0.5 rounded-full font-bold">
                  أستاذ مساعد: {node.subLedgerType}
                </span>
              )}

              {node.isSystem && (
                <span className="text-[10px] bg-slate-700/60 text-slate-400 px-1.5 py-0.5 rounded font-bold">
                  قياسي
                </span>
              )}
            </div>
          </td>

          <td className="p-3 text-center w-24">
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                node.type === 'DEBIT'
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
              }`}
            >
              {node.type === 'DEBIT' ? 'مدين' : 'دائن'}
            </span>
          </td>

          <td className="p-3 text-center w-28 text-xs text-slate-400">
            {node.reportType === 'BALANCE_SHEET' ? 'المركز المالي' : 'قائمة الدخل'}
          </td>

          <td className="p-3 text-center font-mono font-black text-sm w-36">
            <span className={node.totalBalance < 0 ? 'text-rose-400' : 'text-emerald-400'}>
              {node.totalBalance.toLocaleString()} <small className="text-[10px] text-slate-400 font-normal">ج.م</small>
            </span>
          </td>

          <td className="p-3 text-center w-44">
            <div className="flex justify-center items-center gap-1.5">
              {node.isGroup && (
                <button
                  type="button"
                  onClick={() => openAddModal(node)}
                  className="bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 px-2 py-1 rounded-lg text-xs font-bold transition"
                  title="إضافة حساب فرعي تحت هذا الحساب"
                >
                  + فرعي
                </button>
              )}

              <button
                type="button"
                onClick={() => openEditModal(node)}
                className="bg-slate-700 hover:bg-slate-600 text-slate-200 px-2 py-1 rounded-lg text-xs font-bold transition"
                title="تعديل"
              >
                ✏️
              </button>

              {!node.isSystem && !hasChildren && node.linesCount === 0 && (
                <button
                  type="button"
                  onClick={() => handleDeleteAccount(node)}
                  className="bg-red-600/20 hover:bg-red-600 text-red-300 hover:text-white border border-red-500/30 px-2 py-1 rounded-lg text-xs font-bold transition"
                  title="حذف"
                >
                  🗑️
                </button>
              )}
            </div>
          </td>
        </tr>
      )

      if (hasChildren && isExpanded) {
        rows.push(...renderRows(node.children))
      }
    })

    return rows
  }

  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 p-4 md:p-8 font-sans pb-24" dir="rtl">
      <div className="max-w-7xl mx-auto flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-slate-800 border border-slate-700 p-6 rounded-2xl shadow-xl mb-6">
        <div>
          <div className="flex items-center gap-3">
            <span className="text-3xl">🌳</span>
            <div>
              <h1 className="text-2xl md:text-3xl font-black text-white">شجرة الحسابات المحاسبية (ERP)</h1>
              <p className="text-slate-400 text-xs mt-1">
                دليل الحسابات الهرمي، مراكز التكلفة، وإدارة الفترات المالية ({flatCount} حساب مسجل)
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          <button
            type="button"
            onClick={handleInitStandardCoa}
            disabled={isInitializing}
            className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2.5 rounded-xl font-bold text-xs shadow-lg transition flex items-center gap-1.5"
          >
            <span>⚡</span>
            <span>{isInitializing ? 'جاري التهيئة...' : 'تهيئة الشجرة القياسية (ERP)'}</span>
          </button>

          <Link
            href="/admin/journal-entries"
            className="bg-amber-600/20 hover:bg-amber-600 text-amber-300 hover:text-white border border-amber-500/40 px-4 py-2.5 rounded-xl font-bold text-xs transition"
          >
            ⚖️ قيود اليومية
          </Link>

          <Link
            href="/admin"
            className="bg-slate-700 hover:bg-slate-600 text-white px-4 py-2.5 rounded-xl font-bold text-xs transition"
          >
            ← لوحة التحكم
          </Link>
        </div>
      </div>

      <div className="max-w-7xl mx-auto mb-6 flex gap-2 overflow-x-auto">
        <button
          onClick={() => setActiveTab('TREE')}
          className={`px-5 py-2.5 rounded-xl text-xs font-bold transition ${
            activeTab === 'TREE' ? 'bg-blue-600 text-white shadow-lg' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
          }`}
        >
          🌳 دليل الحسابات الهرمي ({flatCount})
        </button>

        <button
          onClick={() => setActiveTab('COST_CENTERS')}
          className={`px-5 py-2.5 rounded-xl text-xs font-bold transition ${
            activeTab === 'COST_CENTERS' ? 'bg-purple-600 text-white shadow-lg' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
          }`}
        >
          🎯 مراكز التكلفة ({costCenters.length})
        </button>

        <button
          onClick={() => setActiveTab('FISCAL')}
          className={`px-5 py-2.5 rounded-xl text-xs font-bold transition ${
            activeTab === 'FISCAL' ? 'bg-amber-600 text-white shadow-lg' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
          }`}
        >
          📅 السنوات والفترات المالية ({fiscalYears.length})
        </button>
      </div>

      <div className="max-w-7xl mx-auto space-y-6">
        {activeTab === 'TREE' && (
          <>
            <div className="bg-slate-800 border border-slate-700 p-4 rounded-2xl shadow-lg flex flex-col md:flex-row justify-between items-center gap-3">
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setCategoryFilter(key)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                      categoryFilter === key
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-slate-900 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 w-full md:w-auto">
                <input
                  type="text"
                  placeholder="🔍 بحث بالكود أو اسم الحساب..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="flex-1 md:w-64 bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={expandAll}
                  className="bg-slate-900 hover:bg-slate-700 text-slate-300 px-3 py-2.5 rounded-xl text-xs font-bold border border-slate-700"
                >
                  توسيع الكل
                </button>
                <button
                  type="button"
                  onClick={collapseAll}
                  className="bg-slate-900 hover:bg-slate-700 text-slate-300 px-3 py-2.5 rounded-xl text-xs font-bold border border-slate-700"
                >
                  طي الكل
                </button>
              </div>
            </div>

            <div className="bg-slate-800 border border-slate-700 rounded-2xl shadow-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-right text-sm">
                  <thead className="bg-slate-950 text-slate-300 text-xs font-bold border-b border-slate-700">
                    <tr>
                      <th className="p-3.5">الكود</th>
                      <th className="p-3.5">اسم الحساب (شجرة هرمية)</th>
                      <th className="p-3.5 text-center">الطبيعة</th>
                      <th className="p-3.5 text-center">القائمة</th>
                      <th className="p-3.5 text-center">الرصيد التجميعي</th>
                      <th className="p-3.5 text-center">تحكم</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr>
                        <td colSpan={6} className="p-12 text-center text-slate-400 font-bold">
                          جاري تحميل شجرة الحسابات...
                        </td>
                      </tr>
                    ) : filteredTree.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="p-12 text-center text-slate-400 space-y-3">
                          <div className="font-bold text-base">الشجرة فارغة أو لا توجد نتائج مطابقة</div>
                          <button
                            type="button"
                            onClick={handleInitStandardCoa}
                            className="bg-emerald-600 hover:bg-emerald-500 text-white px-5 py-2.5 rounded-xl text-xs font-bold shadow"
                          >
                            ⚡ اضغط هنا لتهيئة شجرة الحسابات القياسية (ERP) الآن
                          </button>
                        </td>
                      </tr>
                    ) : (
                      renderRows(filteredTree)
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {activeTab === 'COST_CENTERS' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <form onSubmit={handleCreateCostCenter} className="bg-slate-800 border border-slate-700 p-5 rounded-2xl shadow-xl space-y-4 h-fit">
              <h3 className="font-black text-white text-base border-b border-slate-700 pb-2">➕ إضافة مركز تكلفة جديد</h3>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">كود المركز (تلقائي لو فارغ)</label>
                <input
                  type="text"
                  placeholder="CC-05"
                  value={ccForm.code}
                  onChange={(e) => setCcForm({ ...ccForm, code: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-mono text-white outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">اسم مركز التكلفة *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: فرع وسط البلد، قسم الأونلاين..."
                  value={ccForm.name}
                  onChange={(e) => setCcForm({ ...ccForm, name: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">الوصف</label>
                <input
                  type="text"
                  value={ccForm.description}
                  onChange={(e) => setCcForm({ ...ccForm, description: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs text-white outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={isSavingCc}
                className="w-full bg-purple-600 hover:bg-purple-500 text-white py-2.5 rounded-xl font-bold text-xs shadow-lg transition"
              >
                {isSavingCc ? 'جاري الحفظ...' : 'حفظ مركز التكلفة ✅'}
              </button>
            </form>

            <div className="md:col-span-2 bg-slate-800 border border-slate-700 rounded-2xl shadow-xl overflow-hidden">
              <table className="w-full text-right text-sm">
                <thead className="bg-slate-950 text-slate-300 text-xs font-bold border-b border-slate-700">
                  <tr>
                    <th className="p-3.5">الكود</th>
                    <th className="p-3.5">اسم مركز التكلفة</th>
                    <th className="p-3.5 text-center">القيود المرتبطة</th>
                    <th className="p-3.5 text-center">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/60">
                  {costCenters.map((cc) => (
                    <tr key={cc.id} className="hover:bg-slate-700/30">
                      <td className="p-3.5 font-mono text-xs font-bold text-purple-400">{cc.code}</td>
                      <td className="p-3.5 font-bold text-white">{cc.name}</td>
                      <td className="p-3.5 text-center font-mono text-xs text-slate-300">{cc._count?.journalLines || 0}</td>
                      <td className="p-3.5 text-center">
                        <button
                          type="button"
                          onClick={async () => {
                            await toggleCostCenterStatus(cc.id, !cc.isActive)
                            loadAllData()
                          }}
                          className={`px-3 py-1 rounded-full text-xs font-bold ${
                            cc.isActive
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-slate-700 text-slate-400'
                          }`}
                        >
                          {cc.isActive ? 'نشط' : 'معطل'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'FISCAL' && (
          <div className="space-y-4">
            <form onSubmit={handleCreateFiscalYear} className="bg-slate-800 border border-slate-700 p-4 rounded-2xl flex flex-wrap items-center gap-3">
              <span className="text-xs font-bold text-slate-300">إضافة سنة مالية جديدة (تنشئ 12 شهراً تلقائياً):</span>
              <input
                type="number"
                value={newYearNum}
                onChange={(e) => setNewYearNum(e.target.value)}
                className="w-28 bg-slate-950 border border-slate-700 rounded-xl p-2 text-center font-mono font-bold text-white text-sm outline-none"
              />
              <button
                type="submit"
                className="bg-amber-600 hover:bg-amber-500 text-white px-4 py-2 rounded-xl text-xs font-bold shadow"
              >
                + فتح سنة مالية
              </button>
            </form>

            {fiscalYears.map((fy) => (
              <div key={fy.id} className="bg-slate-800 border border-slate-700 rounded-2xl p-5 shadow-xl space-y-4">
                <div className="flex justify-between items-center border-b border-slate-700 pb-3">
                  <h3 className="text-lg font-black text-white">📅 السنة المالية {fy.name}</h3>
                  <span className="text-xs text-slate-400 font-mono">
                    {new Date(fy.startDate).toLocaleDateString('ar-EG')} ➔ {new Date(fy.endDate).toLocaleDateString('ar-EG')}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
                  {fy.periods?.map((p: any) => (
                    <div
                      key={p.id}
                      className={`p-3 rounded-xl border text-center space-y-2 ${
                        p.isClosed
                          ? 'bg-rose-950/20 border-rose-500/40'
                          : 'bg-slate-950 border-slate-800'
                      }`}
                    >
                      <div className="font-bold text-xs text-white">{p.name}</div>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await toggleFiscalPeriodLock(p.id, !p.isClosed)
                          if (res.success) loadAllData()
                        }}
                        className={`w-full py-1.5 rounded-lg text-[11px] font-bold transition ${
                          p.isClosed
                            ? 'bg-rose-600/30 text-rose-300 hover:bg-rose-600 hover:text-white'
                            : 'bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600 hover:text-white'
                        }`}
                      >
                        {p.isClosed ? '🔒 مقفلة (اضغط للفتح)' : '🔓 مفتوحة (اضغط للقفل)'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {addParentNode && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-3xl p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-black text-white border-b border-slate-800 pb-2">
              ➕ إضافة حساب تحت: <span className="text-amber-400">{addParentNode.code} - {addParentNode.name}</span>
            </h3>

            <form onSubmit={handleSaveNewAccount} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">اسم الحساب الجديد *</label>
                <input
                  type="text"
                  required
                  value={addForm.name}
                  onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                  placeholder="مثال: مصروفات تغليف وشنط..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-sm text-white font-bold outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">الكود (تلقائي لو فارغ)</label>
                  <input
                    type="text"
                    value={addForm.code}
                    onChange={(e) => setAddForm({ ...addForm, code: e.target.value })}
                    placeholder="يُولد تلقائياً..."
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-mono text-amber-300 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">طبيعة الحساب</label>
                  <select
                    value={addForm.type}
                    onChange={(e) => setAddForm({ ...addForm, type: e.target.value as 'DEBIT' | 'CREDIT' })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
                  >
                    <option value="DEBIT">مدين (DEBIT)</option>
                    <option value="CREDIT">دائن (CREDIT)</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 bg-slate-950 p-3 rounded-xl border border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={addForm.isGroup}
                  onChange={(e) => setAddForm({ ...addForm, isGroup: e.target.checked })}
                  className="w-4 h-4 accent-blue-500"
                />
                <span className="text-xs font-bold text-slate-300">حساب أب تجميعي (يحتوي على حسابات فرعية ولا يرحل إليه مباشرة)</span>
              </label>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">الوصف</label>
                <input
                  type="text"
                  value={addForm.description}
                  onChange={(e) => setAddForm({ ...addForm, description: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2 text-xs text-white outline-none"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setAddParentNode(null)} className="flex-1 bg-slate-800 text-white py-2.5 rounded-xl font-bold text-xs">
                  إلغاء
                </button>
                <button type="submit" disabled={isSavingAccount} className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white py-2.5 rounded-xl font-bold text-xs shadow-lg">
                  {isSavingAccount ? 'جاري الحفظ...' : 'حفظ الحساب ✅'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editNode && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-3xl p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-black text-white border-b border-slate-800 pb-2">
              ✏️ تعديل الحساب: <span className="text-amber-400 font-mono">{editNode.code}</span>
            </h3>

            <form onSubmit={handleSaveEditAccount} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">اسم الحساب *</label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-sm text-white font-bold outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">تصنيف التدفق النقدي</label>
                <select
                  value={editForm.cashFlowType}
                  onChange={(e) => setEditForm({ ...editForm, cashFlowType: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs font-bold text-white outline-none"
                >
                  <option value="">غير مصنف</option>
                  <option value="CASH_EQUIVALENT">نقدية وما في حكمها</option>
                  <option value="OPERATING">أنشطة تشغيلية</option>
                  <option value="INVESTING">أنشطة استثمارية</option>
                  <option value="FINANCING">أنشطة تمويلية</option>
                </select>
              </div>

              <label className="flex items-center gap-2 bg-slate-950 p-3 rounded-xl border border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editForm.isActive}
                  onChange={(e) => setEditForm({ ...editForm, isActive: e.target.checked })}
                  className="w-4 h-4 accent-emerald-500"
                />
                <span className="text-xs font-bold text-slate-300">الحساب نشط ويسمح بالاستخدام</span>
              </label>

              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setEditNode(null)} className="flex-1 bg-slate-800 text-white py-2.5 rounded-xl font-bold text-xs">
                  إلغاء
                </button>
                <button type="submit" disabled={isSavingAccount} className="flex-1 bg-blue-600 hover:bg-blue-500 text-white py-2.5 rounded-xl font-bold text-xs shadow-lg">
                  حفظ التعديل ✅
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}