'use client'

import { useState, useEffect, useMemo, useRef } from 'react';
import {
  getCustomers,
  getSafes,
  checkCustomerPhone,
  getEmployees,
} from '@/app/actions/index';
import { getVendors } from '@/app/vendor-actions';
import { addCustomer, recordUnifiedPayment, getPaymentErpOptions } from '@/app/admin-actions';
import { useSession } from 'next-auth/react';
import Link from 'next/link';

interface Safe { id: string; name: string; }
interface Customer { id: string; name: string; phone?: string | null; code?: string; }
interface Vendor { id: string; name: string; code: string; phone?: string | null; }
interface Employee { id: string; name: string; phone?: string | null; }
interface ExpenseAccOption { id: string; code: string; name: string; }
interface CostCenterOption { id: string; code: string; name: string; }

interface UnifiedParty {
  id: string;
  name: string;
  code?: string;
  phone?: string | null;
  partyType: 'CUSTOMER' | 'VENDOR' | 'EMPLOYEE';
  typeLabel: 'عميل' | 'مورد' | 'موظف';
  badgeClass: string;
}

export default function CashManagementPage() {
  const { data: session } = useSession();

  const [activeTab, setActiveTab] = useState<'IN' | 'OUT' | 'TRANSFER'>('IN');

  const [safes, setSafes] = useState<Safe[]>([]);
  const [selectedSafeId, setSelectedSafeId] = useState('');
  const [targetSafeId, setTargetSafeId] = useState('');

  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('EGP');
  const [exchangeRate, setExchangeRate] = useState('1');
  const [description, setDescription] = useState('');
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().split('T')[0]);
  const [isSaving, setIsSaving] = useState(false);

  // خيارات الـ ERP (بنود المصروفات + مراكز التكلفة)
  const [expenseAccounts, setExpenseAccounts] = useState<ExpenseAccOption[]>([]);
  const [selectedExpenseAccountId, setSelectedExpenseAccountId] = useState('');
  const [costCenters, setCostCenters] = useState<CostCenterOption[]>([]);
  const [selectedCostCenterId, setSelectedCostCenterId] = useState('');

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);

  const [selectedParty, setSelectedParty] = useState<UnifiedParty | null>(null);
  const [partySearchTerm, setPartySearchTerm] = useState('');
  const [showPartyDropdown, setShowPartyDropdown] = useState(false);
  const [partyFilterType, setPartyFilterType] = useState<'ALL' | 'CUSTOMER' | 'VENDOR' | 'EMPLOYEE'>('ALL');
  const partyDropdownRef = useRef<HTMLDivElement>(null);

  const [isGeneralExpense, setIsGeneralExpense] = useState(false);

  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [newCust, setNewCust] = useState({ name: '', phone: '', phone2: '', code: '', address: '' });
  const [isSavingCust, setIsSavingCust] = useState(false);

  useEffect(() => {
    Promise.all([
      getCustomers(),
      getVendors(),
      getEmployees(),
      getSafes(),
      getPaymentErpOptions(),
    ]).then(([custs, vends, emps, safesData, erpOpts]) => {
      setCustomers(custs || []);
      setVendors(vends || []);
      if (emps?.success && emps.data) setEmployees(emps.data);
      else if (Array.isArray(emps)) setEmployees(emps);

      if (safesData && safesData.length > 0) {
        setSafes(safesData);
        const mainSafe = safesData.find((s: Safe) => s.name === 'الخزنة الرئيسية');
        setSelectedSafeId(mainSafe?.id || safesData[0].id);
        if (safesData.length > 1) {
          const secondSafe = safesData.find((s: Safe) => s.id !== (mainSafe ? mainSafe.id : safesData[0].id));
          if (secondSafe) setTargetSafeId(secondSafe.id);
        }
      }

      if (erpOpts?.success) {
        const expList: ExpenseAccOption[] = erpOpts.expenseAccounts || [];
        setExpenseAccounts(expList);
        const defaultExp = expList.find(e => e.code === '520107') || expList[0];
        if (defaultExp) setSelectedExpenseAccountId(defaultExp.id);
        setCostCenters(erpOpts.costCenters || []);
      }
    });

    const handleClickOutside = (event: MouseEvent) => {
      if (partyDropdownRef.current && !partyDropdownRef.current.contains(event.target as Node)) {
        setShowPartyDropdown(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const allParties = useMemo<UnifiedParty[]>(() => {
    const list: UnifiedParty[] = [];

    customers.forEach(c => {
      list.push({
        id: c.id,
        name: c.name,
        code: c.code,
        phone: c.phone,
        partyType: 'CUSTOMER',
        typeLabel: 'عميل',
        badgeClass: 'bg-blue-100 text-blue-800 border-blue-300',
      });
    });

    vendors.forEach(v => {
      list.push({
        id: v.id,
        name: v.name,
        code: v.code,
        phone: v.phone,
        partyType: 'VENDOR',
        typeLabel: 'مورد',
        badgeClass: 'bg-purple-100 text-purple-800 border-purple-300',
      });
    });

    employees.forEach(e => {
      list.push({
        id: e.id,
        name: e.name,
        phone: e.phone,
        partyType: 'EMPLOYEE',
        typeLabel: 'موظف',
        badgeClass: 'bg-teal-100 text-teal-800 border-teal-300',
      });
    });

    return list;
  }, [customers, vendors, employees]);

  const filteredParties = useMemo(() => {
    const q = partySearchTerm.trim().toLowerCase();
    return allParties.filter(p => {
      if (partyFilterType !== 'ALL' && p.partyType !== partyFilterType) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.code && p.code.toLowerCase().includes(q)) ||
        (p.phone && p.phone.includes(q))
      );
    }).slice(0, 30);
  }, [allParties, partySearchTerm, partyFilterType]);

  const handleSelectParty = (party: UnifiedParty) => {
    setSelectedParty(party);
    setIsGeneralExpense(false);
    setShowPartyDropdown(false);
    setPartySearchTerm('');
  };

  const handleClearParty = () => {
    setSelectedParty(null);
    setPartySearchTerm('');
  };

  const handleTabSwitch = (tab: 'IN' | 'OUT' | 'TRANSFER') => {
    setActiveTab(tab);
    setIsGeneralExpense(false);
  };

  const handleSave = async () => {
    const numAmount = parseFloat(amount);
    if (!amount || isNaN(numAmount) || numAmount <= 0) {
      return alert('المبلغ يجب أن يكون أكبر من صفر');
    }
    if (!selectedSafeId) {
      return alert('يجب تحديد الخزنة');
    }

    if (activeTab === 'TRANSFER') {
      if (!targetSafeId || selectedSafeId === targetSafeId) {
        return alert('يرجى اختيار خزنة مستهدفة مختلفة للتحويل');
      }
    } else {
      if (!selectedParty && !isGeneralExpense) {
        return alert('يرجى تحديد الطرف (عميل، مورد، أو موظف) أو اختيار بند مصروفات');
      }
    }

    const chosenExpense = expenseAccounts.find(e => e.id === selectedExpenseAccountId);

    setIsSaving(true);

    const res = await recordUnifiedPayment({
      type: activeTab,
      partyType: isGeneralExpense ? 'EXPENSE' : (selectedParty ? selectedParty.partyType : 'EXPENSE'),
      partyId: selectedParty?.id,
      partyName: selectedParty?.name,
      amount: numAmount,
      currency,
      exchangeRate: currency === 'EGP' ? 1 : (parseFloat(exchangeRate) || 1),
      safeId: selectedSafeId,
      targetSafeId: activeTab === 'TRANSFER' ? targetSafeId : undefined,
      expenseChartAccountId: isGeneralExpense ? selectedExpenseAccountId : undefined,
      expenseAccountName: isGeneralExpense ? chosenExpense?.name : undefined,
      costCenterId: selectedCostCenterId || undefined,
      description: description.trim() || undefined,
      date: paymentDate,
    }, session?.user?.image as string);

    setIsSaving(false);

    if (res.success) {
      alert(res.message);
      setAmount('');
      setDescription('');
      setSelectedParty(null);
      setIsGeneralExpense(false);
    } else {
      alert('❌ خطأ: ' + res.error);
    }
  };

  const handleQuickAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCust.name) return alert('الاسم مطلوب');
    setIsSavingCust(true);
    if (newCust.phone || newCust.phone2) {
      const checkRes = await checkCustomerPhone(newCust.phone || newCust.phone2);
      if (checkRes.exists && !window.confirm(`⚠️ رقم الهاتف مسجل للعميل: ${checkRes.name}. هل تريد الاستمرار؟`)) {
        setIsSavingCust(false);
        return;
      }
    }
    const res = await addCustomer({ ...newCust, source: 'QUICK' });
    if (res.success && res.customer) {
      const addedParty: UnifiedParty = {
        id: res.customer.id,
        name: res.customer.name,
        code: res.customer.code,
        phone: res.customer.phone,
        partyType: 'CUSTOMER',
        typeLabel: 'عميل',
        badgeClass: 'bg-blue-100 text-blue-800 border-blue-300',
      };
      setCustomers(prev => [res.customer, ...prev]);
      setSelectedParty(addedParty);
      setIsQuickAddOpen(false);
      setNewCust({ name: '', phone: '', phone2: '', code: '', address: '' });
    } else {
      alert("خطأ: " + res.error);
    }
    setIsSavingCust(false);
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 font-sans pb-32" dir="rtl">
      <div className="max-w-2xl mx-auto space-y-6">

        <div className="flex justify-between items-center bg-white p-4 rounded-2xl shadow-sm border border-gray-100">
          <div>
            <h1 className="text-xl md:text-2xl font-black text-gray-800 flex items-center gap-2">
              <span>💰</span>
              <span>إدارة النقدية والخزينة</span>
            </h1>
            <p className="text-xs text-gray-500 mt-0.5">سندات القبض والدفع الموحدة المربوطة بشجرة الحسابات</p>
          </div>

          <Link href="/admin/cash-management" className="text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 px-3 py-2 rounded-xl border border-blue-200 transition">
            ← سجل الخزينة
          </Link>
        </div>

        <div className="flex gap-2 bg-white p-2 rounded-2xl shadow-sm border border-gray-100">
          <button
            onClick={() => handleTabSwitch('IN')}
            className={`flex-1 py-3.5 font-black text-base rounded-xl transition flex items-center justify-center gap-2 ${
              activeTab === 'IN'
                ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/30'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
            }`}
          >
            <span>📥</span>
            <span>قبض وارد</span>
          </button>

          <button
            onClick={() => handleTabSwitch('OUT')}
            className={`flex-1 py-3.5 font-black text-base rounded-xl transition flex items-center justify-center gap-2 ${
              activeTab === 'OUT'
                ? 'bg-rose-600 text-white shadow-lg shadow-rose-600/30'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
            }`}
          >
            <span>📤</span>
            <span>صرف صادر</span>
          </button>

          <button
            onClick={() => handleTabSwitch('TRANSFER')}
            className={`flex-1 py-3.5 font-black text-base rounded-xl transition flex items-center justify-center gap-2 ${
              activeTab === 'TRANSFER'
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/30'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
            }`}
          >
            <span>🔄</span>
            <span>تحويل بين الخزن</span>
          </button>
        </div>

        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 space-y-5">

          {activeTab !== 'TRANSFER' && (
            <div className={`p-4 rounded-2xl border-2 transition-all ${
              activeTab === 'IN' ? 'bg-emerald-50/60 border-emerald-200' : 'bg-rose-50/60 border-rose-200'
            }`}>

              <div className="flex justify-between items-center mb-2 flex-wrap gap-2">
                <h3 className={`font-black text-sm flex items-center gap-1.5 ${
                  activeTab === 'IN' ? 'text-emerald-900' : 'text-rose-900'
                }`}>
                  <span>{activeTab === 'IN' ? '📥' : '📤'}</span>
                  <span>
                    {activeTab === 'IN'
                      ? 'سند قبض من (عميل / مورد / موظف)'
                      : 'سند صرف إلى (مورد / عميل / موظف / مصروفات)'}
                  </span>
                </h3>

                <div className="flex gap-1.5 items-center">
                  {activeTab === 'OUT' && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsGeneralExpense(!isGeneralExpense);
                        setSelectedParty(null);
                      }}
                      className={`text-xs px-2.5 py-1 rounded-lg font-bold border transition ${
                        isGeneralExpense
                          ? 'bg-orange-600 text-white border-orange-500'
                          : 'bg-white text-orange-700 border-orange-300 hover:bg-orange-50'
                      }`}
                    >
                      {isGeneralExpense ? '✓ صرف على بند مصروف' : '💸 صرف مصروفات (من الشجرة)'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsQuickAddOpen(true)}
                    className="text-xs bg-white text-blue-700 border border-blue-300 px-2.5 py-1 rounded-lg font-bold hover:bg-blue-50 transition"
                  >
                    ➕ عميل جديد
                  </button>
                </div>
              </div>

              {isGeneralExpense ? (
                <div className="p-3.5 bg-orange-50 border border-orange-300 rounded-xl space-y-2.5">
                  <div className="flex justify-between items-center text-xs text-orange-950 font-bold">
                    <span>🌳 اختر حساب المصروف من شجرة الحسابات:</span>
                    <button
                      type="button"
                      onClick={() => setIsGeneralExpense(false)}
                      className="text-red-600 hover:underline font-bold"
                    >
                      إلغاء ✕
                    </button>
                  </div>

                  <select
                    value={selectedExpenseAccountId}
                    onChange={(e) => setSelectedExpenseAccountId(e.target.value)}
                    className="w-full p-3 border-2 border-orange-300 rounded-xl bg-white text-sm font-bold text-gray-800 outline-none focus:border-orange-500"
                  >
                    {expenseAccounts.map(exp => (
                      <option key={exp.id} value={exp.id}>
                        {exp.code} - {exp.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="relative" ref={partyDropdownRef}>
                  <div className="flex gap-1 mb-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setPartyFilterType('ALL')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                        partyFilterType === 'ALL' ? 'bg-gray-800 text-white' : 'bg-white text-gray-600 border'
                      }`}
                    >
                      الكل ({allParties.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPartyFilterType('CUSTOMER')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                        partyFilterType === 'CUSTOMER' ? 'bg-blue-600 text-white' : 'bg-white text-blue-700 border border-blue-200'
                      }`}
                    >
                      العملاء ({customers.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPartyFilterType('VENDOR')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                        partyFilterType === 'VENDOR' ? 'bg-purple-600 text-white' : 'bg-white text-purple-700 border border-purple-200'
                      }`}
                    >
                      الموردين ({vendors.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPartyFilterType('EMPLOYEE')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                        partyFilterType === 'EMPLOYEE' ? 'bg-teal-600 text-white' : 'bg-white text-teal-700 border border-teal-200'
                      }`}
                    >
                      الموظفين ({employees.length})
                    </button>
                  </div>

                  <input
                    type="text"
                    placeholder="🔍 ابحث بالاسم، الكود، أو رقم الهاتف (عميل، مورد، موظف)..."
                    value={partySearchTerm}
                    onChange={(e) => {
                      setPartySearchTerm(e.target.value);
                      setShowPartyDropdown(true);
                    }}
                    onFocus={() => setShowPartyDropdown(true)}
                    className="w-full p-3 border-2 border-gray-300 rounded-xl bg-white text-sm font-bold outline-none focus:border-blue-500 transition"
                  />

                  {showPartyDropdown && filteredParties.length > 0 && (
                    <div className="absolute top-full left-0 right-0 bg-white border-2 border-gray-200 z-50 max-h-64 overflow-y-auto shadow-2xl rounded-xl mt-1 divide-y divide-gray-100">
                      {filteredParties.map(party => (
                        <div
                          key={`${party.partyType}-${party.id}`}
                          onClick={() => handleSelectParty(party)}
                          className="p-3 hover:bg-blue-50 cursor-pointer flex justify-between items-center transition"
                        >
                          <div className="flex items-center gap-2">
                            <span className={`px-2 py-0.5 rounded text-[11px] font-black border ${party.badgeClass}`}>
                              {party.typeLabel}
                            </span>
                            <span className="font-bold text-gray-900 text-sm">{party.name}</span>
                          </div>

                          <div className="text-xs text-gray-500 font-mono">
                            {party.phone || party.code || '-'}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {selectedParty && (
                    <div className="mt-2.5 p-3 bg-white border-2 border-gray-300 rounded-xl shadow-sm flex justify-between items-center">
                      <div className="flex items-center gap-2">
                        <span className={`px-2.5 py-1 rounded-lg text-xs font-black border ${selectedParty.badgeClass}`}>
                          {selectedParty.typeLabel}
                        </span>
                        <div>
                          <span className="font-black text-gray-900 text-base">{selectedParty.name}</span>
                          {selectedParty.code && (
                            <span className="text-xs text-gray-500 font-mono mr-2">({selectedParty.code})</span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={handleClearParty}
                        className="text-red-600 hover:bg-red-50 p-1 rounded-lg text-xs font-bold transition"
                      >
                        ✕ تغيير الطرف
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'TRANSFER' && (
            <div className="bg-blue-50 border-2 border-blue-200 rounded-2xl p-4 space-y-3">
              <h3 className="text-blue-900 font-black text-sm flex items-center gap-2">
                <span>🔄</span>
                <span>تحويل رصيد بين الخزن</span>
              </h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-blue-900 text-xs mb-1 font-bold">من خزنة (المصدر)</label>
                  <select
                    value={selectedSafeId}
                    onChange={(e) => setSelectedSafeId(e.target.value)}
                    className="w-full p-2.5 border-2 border-blue-300 rounded-xl bg-white text-xs font-bold outline-none"
                  >
                    {safes.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-blue-900 text-xs mb-1 font-bold">إلى خزنة (المستهدفة)</label>
                  <select
                    value={targetSafeId}
                    onChange={(e) => setTargetSafeId(e.target.value)}
                    className="w-full p-2.5 border-2 border-blue-300 rounded-xl bg-white text-xs font-bold outline-none"
                  >
                    {safes.filter(s => s.id !== selectedSafeId).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-gray-600 text-xs mb-1 font-bold">📅 تاريخ العملية</label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full p-3 border-2 border-gray-200 rounded-xl bg-gray-50 text-sm font-bold outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-gray-600 text-xs mb-1 font-bold">🎯 مركز التكلفة (اختياري)</label>
              <select
                value={selectedCostCenterId}
                onChange={(e) => setSelectedCostCenterId(e.target.value)}
                className="w-full p-3 border-2 border-gray-200 rounded-xl bg-gray-50 text-sm font-bold outline-none focus:border-blue-500"
              >
                <option value="">بدون مركز تكلفة محدد</option>
                {costCenters.map(cc => (
                  <option key={cc.id} value={cc.id}>{cc.code} - {cc.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className={currency !== 'EGP' ? 'md:col-span-1' : 'md:col-span-2'}>
              <label className="block text-gray-600 text-xs mb-1 font-bold">💵 المبلغ</label>
              <input
                type="number"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full p-3 border-2 border-gray-200 rounded-xl text-2xl font-black font-mono outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-gray-600 text-xs mb-1 font-bold">💱 العملة</label>
              <select
                value={currency}
                onChange={(e) => {
                  const val = e.target.value;
                  setCurrency(val);
                  if (val === 'EGP') setExchangeRate('1');
                }}
                className="w-full p-3.5 border-2 border-gray-200 rounded-xl bg-gray-50 text-sm font-bold outline-none"
              >
                <option value="EGP">جنيه مصري (EGP)</option>
                <option value="USD">دولار أمريكي (USD)</option>
                <option value="SAR">ريال سعودي (SAR)</option>
                <option value="KWD">دينار كويتي (KWD)</option>
              </select>
            </div>

            {currency !== 'EGP' && (
              <div>
                <label className="block text-amber-700 text-xs mb-1 font-bold">سعر الصرف للجنيه</label>
                <input
                  type="number"
                  step="0.01"
                  value={exchangeRate}
                  onChange={(e) => setExchangeRate(e.target.value)}
                  className="w-full p-3 border-2 border-amber-300 bg-amber-50 rounded-xl text-lg font-black font-mono outline-none"
                />
              </div>
            )}
          </div>

          {activeTab !== 'TRANSFER' && (
            <div>
              <label className="block text-gray-600 text-xs mb-1 font-bold">🏦 الخزنة المعنية</label>
              <select
                value={selectedSafeId}
                onChange={(e) => setSelectedSafeId(e.target.value)}
                className="w-full p-3 border-2 border-gray-200 rounded-xl bg-gray-50 text-sm font-bold outline-none"
              >
                {safes.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}

          <div>
            <label className="block text-gray-600 text-xs mb-1 font-bold">
              📝 البيان / ملاحظات (اختياري)
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="اكتب تفاصيل أو سبب العملية..."
              className="w-full p-3 border-2 border-gray-200 rounded-xl outline-none text-xs focus:border-blue-500"
              rows={2}
            />
          </div>

          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className={`w-full py-4 rounded-xl font-black text-lg shadow-xl text-white transition disabled:bg-gray-400 disabled:cursor-not-allowed ${
              activeTab === 'IN'
                ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/30'
                : activeTab === 'OUT'
                ? 'bg-rose-600 hover:bg-rose-700 shadow-rose-600/30'
                : 'bg-blue-600 hover:bg-blue-700 shadow-blue-600/30'
            }`}
          >
            {isSaving ? 'جاري تسجيل وترحيل القيد...' : (
              activeTab === 'IN' ? '💾 حفظ وتأكيد سند قبض' :
              activeTab === 'OUT' ? '💾 حفظ وتأكيد سند صرف' :
              '💾 حفظ وتأكيد التحويل'
            )}
          </button>
        </div>
      </div>

      {isQuickAddOpen && (
        <div className="fixed inset-0 bg-black/60 z-[100] flex justify-center items-center p-4">
          <div className="bg-white w-full max-w-md rounded-2xl p-6 shadow-2xl animate-in fade-in duration-200">
            <h3 className="font-black text-base mb-4 border-b pb-2 text-center text-blue-900">
              ➕ إضافة عميل جديد
            </h3>
            <form onSubmit={handleQuickAddCustomer} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-gray-600 mb-1">الاسم (مطلوب) *</label>
                <input
                  type="text"
                  value={newCust.name}
                  onChange={e => setNewCust({...newCust, name: e.target.value})}
                  className="w-full border-2 p-2.5 rounded-xl text-xs font-bold outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-600 mb-1">الكود (تلقائي لو تركته فارغاً)</label>
                <input
                  type="text"
                  value={newCust.code}
                  onChange={e => setNewCust({...newCust, code: e.target.value})}
                  className="w-full border-2 p-2.5 rounded-xl bg-gray-50 text-xs font-mono"
                  placeholder="تلقائي..."
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-gray-600 mb-1">هاتف 1</label>
                  <input
                    type="text"
                    value={newCust.phone}
                    onChange={e => setNewCust({...newCust, phone: e.target.value})}
                    className="w-full border-2 p-2 rounded-xl text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-600 mb-1">هاتف 2</label>
                  <input
                    type="text"
                    value={newCust.phone2}
                    onChange={e => setNewCust({...newCust, phone2: e.target.value})}
                    className="w-full border-2 p-2 rounded-xl bg-yellow-50 text-xs font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-600 mb-1">العنوان</label>
                <input
                  type="text"
                  value={newCust.address}
                  onChange={e => setNewCust({...newCust, address: e.target.value})}
                  className="w-full border-2 p-2 rounded-xl text-xs"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsQuickAddOpen(false)}
                  className="flex-1 bg-gray-100 py-2.5 rounded-xl font-bold text-xs hover:bg-gray-200"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={isSavingCust}
                  className="flex-1 bg-blue-600 text-white py-2.5 rounded-xl font-bold text-xs shadow-lg hover:bg-blue-700"
                >
                  حفظ واختيار ✅
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}