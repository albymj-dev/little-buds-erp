import React, { useState, useMemo } from 'react';
import {
  Users,
  Plus,
  Clock,
  Trash2,
  History,
  X,
  Search,
  Filter,
  CreditCard,
  Banknote,
  Landmark,
  AlertTriangle,
  ShieldCheck,
  CheckCircle2,
  Receipt
} from 'lucide-react';
import { StaffSalary, SalaryPaymentRecord, ChartOfAccountItem } from '../types';
import { addStaffSalary, recordSalaryPayment, deleteStaffSalary } from '../services/accountingService';
import { formatDate } from '../utils/dateUtils';
import { format } from 'date-fns';

interface StaffSalaryManagerProps {
  salaries: StaffSalary[];
  accounts: ChartOfAccountItem[];
  onRefresh: () => void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onOpenNewLedgerModal?: () => void;
}

const PAYMENT_MODES = [
  'Bank Transfer / NEFT / IMPS',
  'UPI / Online Payment',
  'Cash',
  'Cheque',
  'Direct Bank Deposit'
];

const formatINR = (val: number) =>
  `₹${(Number(val) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

export const StaffSalaryManager: React.FC<StaffSalaryManagerProps> = ({
  salaries,
  accounts,
  onRefresh,
  onToast,
  onOpenNewLedgerModal
}) => {
  const [subTab, setSubTab] = useState<'accruals' | 'payments'>('accruals');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMonth, setSelectedMonth] = useState('ALL');
  const [selectedStatus, setSelectedStatus] = useState<'ALL' | 'Pending' | 'Partially Paid' | 'Paid' | 'Advance'>('ALL');
  const [paymentSearch, setPaymentSearch] = useState('');

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [showPayModal, setShowPayModal] = useState(false);
  const [selectedSalaryForPay, setSelectedSalaryForPay] = useState<StaffSalary | null>(null);
  const [showHistoryModal, setShowHistoryModal] = useState<StaffSalary | null>(null);
  const [salaryToDelete, setSalaryToDelete] = useState<StaffSalary | null>(null);

  // Add / Accrue Salary Form
  const currentMonthStr = format(new Date(), 'yyyy-MM');
  const todayStr = format(new Date(), 'yyyy-MM-dd');
  const [payImmediately, setPayImmediately] = useState(false);
  const [newSalary, setNewSalary] = useState({
    staffName: '',
    designation: 'Child Care Educator',
    salaryMonth: currentMonthStr,
    accrualDate: todayStr,
    totalSalary: '',
    amountPaid: '',
    paymentDate: todayStr,
    paymentMode: PAYMENT_MODES[0],
    ledgerAccountCode: '5010',
    description: ''
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Payment Settlement Form
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayStr);
  const [paymentMode, setPaymentMode] = useState(PAYMENT_MODES[0]);
  const [paymentRef, setPaymentRef] = useState('');
  const [paymentRemarks, setPaymentRemarks] = useState('');
  const [isPaying, setIsPaying] = useState(false);

  // Available unique months
  const availableMonths = useMemo(
    () => (Array.from(new Set(salaries.map(s => s.salaryMonth).filter(Boolean))) as string[]).sort().reverse(),
    [salaries]
  );

  // Open salary accruals with balance payable > 0
  const openSalaries = useMemo(
    () => salaries.filter(s => (s.balanceDue || 0) > 0),
    [salaries]
  );

  // Filtered Salaries
  const filteredSalaries = useMemo(() => {
    return salaries.filter(s => {
      const q = searchQuery.toLowerCase();
      const matchesSearch =
        !q ||
        s.staffName.toLowerCase().includes(q) ||
        (s.designation && s.designation.toLowerCase().includes(q)) ||
        (s.description && s.description.toLowerCase().includes(q));
      const matchesMonth = selectedMonth === 'ALL' || s.salaryMonth === selectedMonth;
      const matchesStatus = selectedStatus === 'ALL' || s.status === selectedStatus;
      return matchesSearch && matchesMonth && matchesStatus;
    });
  }, [salaries, searchQuery, selectedMonth, selectedStatus]);

  // Flattened Salary Payments Register
  const allPayments = useMemo(() => {
    const rows: {
      id: string;
      salaryId: string;
      staffName: string;
      designation?: string;
      salaryMonth: string;
      paymentDate: string;
      paymentMode: string;
      referenceNumber?: string;
      description?: string;
      amount: number;
    }[] = [];

    salaries.forEach(s => {
      if (s.paymentHistory && s.paymentHistory.length > 0) {
        s.paymentHistory.forEach((p: SalaryPaymentRecord, idx: number) => {
          rows.push({
            id: p.id || `${s.id}-pay-${idx}`,
            salaryId: s.id,
            staffName: s.staffName,
            designation: s.designation,
            salaryMonth: s.salaryMonth,
            paymentDate: p.paymentDate || s.paymentDate || s.accrualDate || '',
            paymentMode: p.paymentMode || s.paymentMode || 'Bank Transfer',
            referenceNumber: p.referenceNumber,
            description: p.description,
            amount: Number(p.amount) || 0
          });
        });
      } else if ((s.amountPaid || 0) > 0) {
        rows.push({
          id: `${s.id}-legacy-pay`,
          salaryId: s.id,
          staffName: s.staffName,
          designation: s.designation,
          salaryMonth: s.salaryMonth,
          paymentDate: s.paymentDate || s.accrualDate || '',
          paymentMode: s.paymentMode || 'Bank Transfer',
          description: s.description,
          amount: Number(s.amountPaid) || 0
        });
      }
    });

    const q = paymentSearch.trim().toLowerCase();
    return rows
      .filter(r => {
        if (!q) return true;
        return (
          r.staffName.toLowerCase().includes(q) ||
          (r.designation && r.designation.toLowerCase().includes(q)) ||
          r.paymentMode.toLowerCase().includes(q) ||
          (r.referenceNumber && r.referenceNumber.toLowerCase().includes(q)) ||
          (r.description && r.description.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => (b.paymentDate || '').localeCompare(a.paymentDate || ''));
  }, [salaries, paymentSearch]);

  // KPI calculations
  const totalAccruedSalaries = salaries.reduce((sum, s) => sum + (Number(s.totalSalary) || 0), 0);
  const totalSalariesPaid = salaries.reduce((sum, s) => sum + (Number(s.amountPaid) || 0), 0);
  const totalPayableBalance = salaries.reduce((sum, s) => sum + (Number(s.balanceDue) || 0), 0);
  const totalAdvances = salaries.reduce((sum, s) => sum + (Number(s.advanceAmount) || 0), 0);
  const uniqueStaffCount = new Set(salaries.map(s => s.staffName.trim().toLowerCase())).size;

  const formatMonthLabel = (m: string) => {
    try {
      const [year, month] = m.split('-');
      const date = new Date(parseInt(year), parseInt(month) - 1, 1);
      return format(date, 'MMMM yyyy');
    } catch {
      return m;
    }
  };

  // Handlers
  const handleOpenAddModal = () => {
    setPayImmediately(false);
    setNewSalary({
      staffName: '',
      designation: 'Child Care Educator',
      salaryMonth: currentMonthStr,
      accrualDate: format(new Date(), 'yyyy-MM-dd'),
      totalSalary: '',
      amountPaid: '',
      paymentDate: format(new Date(), 'yyyy-MM-dd'),
      paymentMode: PAYMENT_MODES[0],
      ledgerAccountCode: '5010',
      description: ''
    });
    setShowAddModal(true);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const total = parseFloat(newSalary.totalSalary);
    const paid = payImmediately && newSalary.amountPaid ? parseFloat(newSalary.amountPaid) : 0;

    if (!newSalary.staffName.trim()) {
      onToast('error', 'Please enter the staff member name.');
      return;
    }
    if (isNaN(total) || total <= 0) {
      onToast('error', 'Please enter a valid scheduled salary amount.');
      return;
    }
    if (payImmediately && (isNaN(paid) || paid < 0)) {
      onToast('error', 'Please enter a valid immediate payment amount.');
      return;
    }

    setIsSubmitting(true);
    try {
      await addStaffSalary({
        staffName: newSalary.staffName.trim(),
        designation: newSalary.designation?.trim() || undefined,
        salaryMonth: newSalary.salaryMonth,
        accrualDate: newSalary.accrualDate || format(new Date(), 'yyyy-MM-dd'),
        entryMode: paid === 0 ? 'Accrual' : 'Immediate',
        totalSalary: total,
        amountPaid: paid,
        paymentDate: paid > 0 ? newSalary.paymentDate : undefined,
        paymentMode: paid > 0 ? newSalary.paymentMode : undefined,
        ledgerAccountCode: newSalary.ledgerAccountCode || '5010',
        liabilityAccountCode: '2030',
        description: newSalary.description?.trim() || undefined
      });

      onToast(
        'success',
        paid > 0
          ? `Accrued ₹${total.toLocaleString('en-IN')} salary for ${newSalary.staffName} and recorded payment of ₹${paid.toLocaleString('en-IN')}.`
          : `Accrued ₹${total.toLocaleString('en-IN')} salary for ${newSalary.staffName} to Ledger #5010 & Payable #2030.`
      );
      setShowAddModal(false);
      onRefresh();
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to record staff salary accrual');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenPayModal = (salary?: StaffSalary) => {
    const target = salary || openSalaries[0] || null;
    if (!target) {
      onToast('info', 'No pending accrued salaries with balance payable.');
      return;
    }
    setSelectedSalaryForPay(target);
    setPaymentAmount(target.balanceDue ? target.balanceDue.toString() : '');
    setPaymentDate(format(new Date(), 'yyyy-MM-dd'));
    setPaymentMode(PAYMENT_MODES[0]);
    setPaymentRef('');
    setPaymentRemarks('');
    setShowPayModal(true);
  };

  const handleSelectSalaryInPayModal = (salaryId: string) => {
    const found = openSalaries.find(s => s.id === salaryId) || null;
    setSelectedSalaryForPay(found);
    setPaymentAmount(found?.balanceDue ? found.balanceDue.toString() : '');
  };

  const handlePaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSalaryForPay) {
      onToast('error', 'Please select a staff salary accrual to pay.');
      return;
    }

    const amt = parseFloat(paymentAmount);
    if (isNaN(amt) || amt <= 0) {
      onToast('error', 'Please enter a valid payment amount.');
      return;
    }

    setIsPaying(true);
    try {
      await recordSalaryPayment(selectedSalaryForPay.id, {
        amount: amt,
        paymentDate,
        paymentMode,
        referenceNumber: paymentRef.trim() || undefined,
        description: paymentRemarks.trim() || undefined
      });

      onToast(
        'success',
        `Paid ₹${amt.toLocaleString('en-IN')} to ${selectedSalaryForPay.staffName} (Debited Accrued Salaries #2030).`
      );
      setShowPayModal(false);
      setSelectedSalaryForPay(null);
      onRefresh();
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to record salary payment');
    } finally {
      setIsPaying(false);
    }
  };

  const handleDeleteSalary = async () => {
    if (!salaryToDelete) return;
    try {
      await deleteStaffSalary(salaryToDelete.id);
      onToast('success', `Salary accrual & linked entries for ${salaryToDelete.staffName} deleted.`);
      setSalaryToDelete(null);
      onRefresh();
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to delete salary record');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white rounded-xl border border-stone-200 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 bg-indigo-50 text-indigo-700 rounded-lg border border-indigo-100 shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-stone-900">Salary Accrual & Payment</h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Accrue monthly staff payroll to Expense <span className="font-mono font-semibold text-stone-700">#5010</span> &amp; Liability <span className="font-mono font-semibold text-stone-700">#2030</span>, then disburse payments via Bank or Cash without double-counting P&amp;L.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleOpenPayModal()}
            disabled={openSalaries.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <CreditCard className="w-4 h-4" />
            <span>Record Salary Payment</span>
          </button>
          <button
            type="button"
            onClick={handleOpenAddModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Accrue Monthly Salary</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-xl border border-stone-200 p-4">
          <div className="flex items-center justify-between text-stone-500 mb-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider">Total Accrued Salaries</span>
            <span className="text-[10px] font-mono font-semibold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">#5010</span>
          </div>
          <div className="text-xl font-bold text-stone-900 tabular-nums">{formatINR(totalAccruedSalaries)}</div>
          <p className="text-[11px] text-stone-500 mt-1">{salaries.length} payroll accrual {salaries.length === 1 ? 'entry' : 'entries'}</p>
        </div>

        <div className="bg-white rounded-xl border border-stone-200 p-4">
          <div className="flex items-center justify-between text-stone-500 mb-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider">Total Salaries Paid</span>
            <Banknote className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-xl font-bold text-emerald-700 tabular-nums">{formatINR(totalSalariesPaid)}</div>
          <p className="text-[11px] text-stone-500 mt-1">{allPayments.length} payout {allPayments.length === 1 ? 'voucher' : 'vouchers'} disbursed</p>
        </div>

        <div className="bg-white rounded-xl border border-rose-200 p-4">
          <div className="flex items-center justify-between text-rose-700 mb-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider">Accrued Salary Payable</span>
            <span className="text-[10px] font-mono font-semibold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded">#2030</span>
          </div>
          <div className="text-xl font-bold text-rose-700 tabular-nums">{formatINR(totalPayableBalance)}</div>
          <p className="text-[11px] text-rose-600 mt-1">{openSalaries.length} unpaid / partial {openSalaries.length === 1 ? 'accrual' : 'accruals'}</p>
        </div>

        <div className="bg-white rounded-xl border border-stone-200 p-4">
          <div className="flex items-center justify-between text-stone-500 mb-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider">Active Staff & Advances</span>
            <Users className="w-4 h-4 text-stone-500" />
          </div>
          <div className="text-xl font-bold text-stone-900 tabular-nums">{uniqueStaffCount} Staff</div>
          <p className="text-[11px] text-stone-500 mt-1">
            {totalAdvances > 0 ? `Advances paid: ${formatINR(totalAdvances)}` : 'No pending salary advances'}
          </p>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="border-b border-stone-200 flex items-center gap-6">
        <button
          type="button"
          onClick={() => setSubTab('accruals')}
          className={`pb-3 text-xs font-bold border-b-2 transition-colors flex items-center gap-2 ${
            subTab === 'accruals'
              ? 'border-indigo-600 text-indigo-700'
              : 'border-transparent text-stone-500 hover:text-stone-800'
          }`}
        >
          <Clock className="w-4 h-4" />
          <span>Salary Accruals & Payables</span>
          <span className="text-[11px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 tabular-nums">
            {salaries.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('payments')}
          className={`pb-3 text-xs font-bold border-b-2 transition-colors flex items-center gap-2 ${
            subTab === 'payments'
              ? 'border-emerald-600 text-emerald-700'
              : 'border-transparent text-stone-500 hover:text-stone-800'
          }`}
        >
          <Receipt className="w-4 h-4" />
          <span>Salary Payments Register</span>
          <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 tabular-nums">
            {allPayments.length}
          </span>
        </button>
      </div>

      {/* SUB-TAB 1: SALARY ACCRUALS & PAYABLES */}
      {subTab === 'accruals' && (
        <div className="space-y-3.5">
          {/* Filter Bar */}
          <div className="bg-white p-3.5 rounded-xl border border-stone-200 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="relative w-full md:w-80">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search staff name, role, or notes..."
                className="w-full pl-9 pr-3 py-1.5 border border-stone-300 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs text-stone-600">
                <Filter className="w-3.5 h-3.5 text-stone-400" />
                <span>Month:</span>
              </div>
              <select
                value={selectedMonth}
                onChange={e => setSelectedMonth(e.target.value)}
                className="px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-indigo-500 font-medium"
              >
                <option value="ALL">All Months</option>
                {availableMonths.map(m => (
                  <option key={m} value={m}>
                    {formatMonthLabel(m)}
                  </option>
                ))}
              </select>

              <span className="text-xs text-stone-600 ml-1">Status:</span>
              <select
                value={selectedStatus}
                onChange={e => setSelectedStatus(e.target.value as any)}
                className="px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-indigo-500 font-medium"
              >
                <option value="ALL">All Statuses</option>
                <option value="Pending">Accrued / Unpaid</option>
                <option value="Partially Paid">Partially Paid</option>
                <option value="Paid">Fully Paid</option>
                <option value="Advance">Advance</option>
              </select>
            </div>
          </div>

          {/* Accruals Table */}
          <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-stone-50 border-b border-stone-200 text-[11px] font-bold text-stone-600 uppercase tracking-wider">
                    <th className="py-3 px-4">Staff Member & Role</th>
                    <th className="py-3 px-3">Salary Month</th>
                    <th className="py-3 px-3">Accrual Date</th>
                    <th className="py-3 px-3 text-right">Accrued Salary</th>
                    <th className="py-3 px-3 text-right">Paid</th>
                    <th className="py-3 px-3 text-right">Balance Payable</th>
                    <th className="py-3 px-3 text-center">Status</th>
                    <th className="py-3 px-3">Latest Payment</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-xs">
                  {filteredSalaries.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-stone-500">
                        <div className="font-medium text-stone-700">No salary accrual records found</div>
                        <p className="text-[11px] text-stone-400 mt-1">
                          Click &ldquo;Accrue Monthly Salary&rdquo; to post staff payroll to Expense #5010 &amp; Payable #2030.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    filteredSalaries.map(salary => {
                      const isPaid = salary.status === 'Paid';
                      const isPartial = salary.status === 'Partially Paid';
                      const isAdvance = salary.status === 'Advance';
                      const statusLabel = salary.status === 'Pending' ? 'Accrued / Unpaid' : salary.status;

                      return (
                        <tr key={salary.id} className="hover:bg-stone-50/80 transition-colors">
                          <td className="py-2.5 px-4">
                            <div className="font-semibold text-stone-900">{salary.staffName}</div>
                            <div className="text-[11px] text-stone-500">{salary.designation || 'Staff Member'}</div>
                          </td>
                          <td className="py-2.5 px-3 font-medium text-stone-700 whitespace-nowrap">
                            {formatMonthLabel(salary.salaryMonth)}
                          </td>
                          <td className="py-2.5 px-3 text-stone-600 whitespace-nowrap tabular-nums">
                            {salary.accrualDate ? formatDate(salary.accrualDate) : salary.paymentDate ? formatDate(salary.paymentDate) : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-semibold text-stone-900 tabular-nums whitespace-nowrap">
                            {formatINR(salary.totalSalary)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                            {formatINR(salary.amountPaid || 0)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap">
                            {salary.balanceDue > 0 ? (
                              <span className="text-rose-700 font-bold">{formatINR(salary.balanceDue)}</span>
                            ) : isAdvance ? (
                              <span className="text-purple-700">+{formatINR(salary.advanceAmount || 0)} Adv</span>
                            ) : (
                              <span className="text-stone-400">₹0.00</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${
                                isPaid
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : isPartial
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : isAdvance
                                  ? 'bg-purple-50 text-purple-700 border-purple-200'
                                  : 'bg-rose-50 text-rose-700 border-rose-200'
                              }`}
                            >
                              {statusLabel}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {salary.paymentDate ? (
                              <div>
                                <div className="font-medium text-stone-700 tabular-nums">{formatDate(salary.paymentDate)}</div>
                                {salary.paymentMode && (
                                  <div className="text-[10px] text-stone-400 truncate max-w-[130px]">{salary.paymentMode}</div>
                                )}
                              </div>
                            ) : (
                              <span className="text-stone-400">Not paid yet</span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {salary.balanceDue > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenPayModal(salary)}
                                  className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg text-[11px] font-bold transition-colors inline-flex items-center gap-1"
                                  title="Record salary payout against Accrued Salaries #2030"
                                >
                                  <CreditCard className="w-3.5 h-3.5" />
                                  <span>Pay Salary</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setShowHistoryModal(salary)}
                                className="p-1.5 text-stone-500 hover:text-stone-800 hover:bg-stone-100 rounded-lg transition-colors"
                                title="View Payment Timeline"
                              >
                                <History className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setSalaryToDelete(salary)}
                                className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors"
                                title="Delete salary accrual & linked entries"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: SALARY PAYMENTS REGISTER */}
      {subTab === 'payments' && (
        <div className="space-y-3.5">
          <div className="bg-white p-3.5 rounded-xl border border-stone-200 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={paymentSearch}
                onChange={e => setPaymentSearch(e.target.value)}
                placeholder="Search by staff, payment mode, or UTR ref..."
                className="w-full pl-9 pr-3 py-1.5 border border-stone-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
              />
            </div>
            <div className="text-xs text-stone-600 font-medium tabular-nums">
              Showing <strong className="text-stone-900">{allPayments.length}</strong> payouts • Total:{' '}
              <strong className="text-emerald-700">
                {formatINR(allPayments.reduce((s, r) => s + r.amount, 0))}
              </strong>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-stone-50 border-b border-stone-200 text-[11px] font-bold text-stone-600 uppercase tracking-wider">
                    <th className="py-3 px-4">Payment Date</th>
                    <th className="py-3 px-3">Staff Member</th>
                    <th className="py-3 px-3">Salary Month</th>
                    <th className="py-3 px-3">Payment Channel & Ref #</th>
                    <th className="py-3 px-3">Remarks</th>
                    <th className="py-3 px-4 text-right">Amount Paid</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 text-xs">
                  {allPayments.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-stone-500">
                        No salary disbursements recorded yet.
                      </td>
                    </tr>
                  ) : (
                    allPayments.map(row => {
                      const isCash = row.paymentMode.toLowerCase().includes('cash');
                      return (
                        <tr key={row.id} className="hover:bg-stone-50/80 transition-colors">
                          <td className="py-2.5 px-4 font-medium text-stone-800 whitespace-nowrap tabular-nums">
                            {row.paymentDate ? formatDate(row.paymentDate) : '—'}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-stone-900">{row.staffName}</div>
                            {row.designation && <div className="text-[11px] text-stone-500">{row.designation}</div>}
                          </td>
                          <td className="py-2.5 px-3 text-stone-700 whitespace-nowrap">
                            {formatMonthLabel(row.salaryMonth)}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="inline-flex items-center gap-1.5 font-medium text-stone-800">
                              {isCash ? (
                                <Banknote className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Landmark className="w-3.5 h-3.5 text-blue-600" />
                              )}
                              <span>{row.paymentMode}</span>
                            </div>
                            {row.referenceNumber && (
                              <div className="text-[10px] text-stone-500 font-mono">Ref: {row.referenceNumber}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-stone-600 max-w-xs truncate">
                            {row.description || 'Salary settlement against #2030'}
                          </td>
                          <td className="py-2.5 px-4 text-right font-bold text-emerald-700 tabular-nums whitespace-nowrap">
                            {formatINR(row.amount)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- MODAL 1: ACCRUE MONTHLY SALARY ---------------- */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-stone-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-lg w-full shadow-2xl border border-stone-200 overflow-hidden">
            <div className="bg-stone-900 px-5 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-500/20 rounded-lg">
                  <Users className="w-5 h-5 text-indigo-300" />
                </div>
                <div>
                  <h3 className="font-bold text-base">Accrue Monthly Staff Salary</h3>
                  <p className="text-[11px] text-stone-300">Dr Expense #5010 • Cr Accrued Staff Salaries #2030</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-lg text-stone-300 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Staff Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newSalary.staffName}
                    onChange={e => setNewSalary({ ...newSalary, staffName: e.target.value })}
                    placeholder="e.g. Anjali Nair"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Role / Designation
                  </label>
                  <input
                    type="text"
                    value={newSalary.designation}
                    onChange={e => setNewSalary({ ...newSalary, designation: e.target.value })}
                    placeholder="e.g. Special Educator"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Salary Month *
                  </label>
                  <input
                    type="month"
                    required
                    value={newSalary.salaryMonth}
                    onChange={e => setNewSalary({ ...newSalary, salaryMonth: e.target.value })}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Accrual Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={newSalary.accrualDate}
                    onChange={e => setNewSalary({ ...newSalary, accrualDate: e.target.value })}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Gross Salary (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="0.01"
                    value={newSalary.totalSalary}
                    onChange={e => setNewSalary({ ...newSalary, totalSalary: e.target.value })}
                    placeholder="25000"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider">
                      Expense Ledger
                    </label>
                    {onOpenNewLedgerModal && (
                      <button
                        type="button"
                        onClick={onOpenNewLedgerModal}
                        className="text-[10px] text-indigo-600 font-bold hover:underline"
                      >
                        + New Ledger
                      </button>
                    )}
                  </div>
                  <select
                    value={newSalary.ledgerAccountCode}
                    onChange={e => setNewSalary({ ...newSalary, ledgerAccountCode: e.target.value })}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="5010">5010 - Teacher, Caregiver & Staff Salaries</option>
                    {accounts
                      .filter(a => a.type === 'Expense' && a.code !== '5010')
                      .map(a => (
                        <option key={a.code} value={a.code}>
                          {a.code} - {a.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Liability Payable Account
                  </label>
                  <input
                    type="text"
                    readOnly
                    value="2030 - Accrued Staff Salaries"
                    className="w-full px-3 py-2 border border-stone-200 rounded-lg text-xs bg-stone-50 text-stone-700 font-mono"
                  />
                </div>
              </div>

              {/* Optional Immediate Payout Toggle */}
              <div className="rounded-lg border border-stone-200 bg-stone-50 p-3.5 space-y-3">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="flex items-center gap-2 text-xs font-bold text-stone-800">
                    <input
                      type="checkbox"
                      checked={payImmediately}
                      onChange={e => {
                        const checked = e.target.checked;
                        setPayImmediately(checked);
                        if (checked && !newSalary.amountPaid && newSalary.totalSalary) {
                          setNewSalary(prev => ({ ...prev, amountPaid: prev.totalSalary }));
                        }
                      }}
                      className="rounded border-stone-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Also record an immediate payment now
                  </span>
                  <span className="text-[10px] font-semibold text-stone-500">
                    {payImmediately ? 'Accrue + Pay' : 'Pure Accrual (Pay Later)'}
                  </span>
                </label>

                {payImmediately && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-stone-200">
                    <div>
                      <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                        Paid Now (₹)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={newSalary.amountPaid}
                        onChange={e => setNewSalary({ ...newSalary, amountPaid: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs font-mono bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                        Payment Date
                      </label>
                      <input
                        type="date"
                        value={newSalary.paymentDate}
                        onChange={e => setNewSalary({ ...newSalary, paymentDate: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                        Payment Mode
                      </label>
                      <select
                        value={newSalary.paymentMode}
                        onChange={e => setNewSalary({ ...newSalary, paymentMode: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs bg-white"
                      >
                        {PAYMENT_MODES.map(m => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-3 flex items-start gap-2 text-[11px] text-indigo-900">
                <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Double-Entry Posting:</strong> Debits Expense #{newSalary.ledgerAccountCode || '5010'} (hits P&amp;L) and credits Accrued Staff Salaries #2030.
                  {payImmediately && parseFloat(newSalary.amountPaid || '0') > 0
                    ? ` Immediate payout also debits #2030 and credits ${newSalary.paymentMode.toLowerCase().includes('cash') ? 'Petty Cash #1020' : 'Bank #1010'}.`
                    : ' Zero Bank/Cash outflow until payment is recorded.'}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Remarks (Optional)
                </label>
                <input
                  type="text"
                  value={newSalary.description}
                  onChange={e => setNewSalary({ ...newSalary, description: e.target.value })}
                  placeholder="e.g. Monthly payroll for full working days"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 border border-stone-300 rounded-lg text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold disabled:opacity-50"
                >
                  {isSubmitting ? 'Posting...' : payImmediately ? 'Post Accrual & Payment' : 'Post Salary Accrual'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ---------------- MODAL 2: RECORD SALARY PAYMENT ---------------- */}
      {showPayModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-stone-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-md w-full shadow-2xl border border-stone-200 overflow-hidden">
            <div className="bg-emerald-700 px-5 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-white/15 rounded-lg">
                  <CreditCard className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="font-bold text-base">Record Salary Payment</h3>
                  <p className="text-[11px] text-emerald-100">Settle Accrued Staff Salaries (#2030)</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowPayModal(false);
                  setSelectedSalaryForPay(null);
                }}
                className="p-1 rounded-lg text-white/80 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handlePaymentSubmit} className="p-5 space-y-4">
              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Select Accrued Salary *
                </label>
                <select
                  required
                  value={selectedSalaryForPay?.id || ''}
                  onChange={e => handleSelectSalaryInPayModal(e.target.value)}
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs font-medium bg-white focus:ring-2 focus:ring-emerald-500"
                >
                  {openSalaries.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.staffName} — {formatMonthLabel(s.salaryMonth)} (Due: {formatINR(s.balanceDue)})
                    </option>
                  ))}
                </select>
              </div>

              {selectedSalaryForPay && (
                <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-lg flex items-center justify-between">
                  <div>
                    <div className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider">Balance Payable</div>
                    <div className="text-lg font-bold text-emerald-950 tabular-nums">
                      {formatINR(selectedSalaryForPay.balanceDue)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPaymentAmount(selectedSalaryForPay.balanceDue.toString())}
                    className="px-2.5 py-1 text-xs font-bold text-emerald-800 bg-emerald-200/80 hover:bg-emerald-200 rounded-lg"
                  >
                    Pay Full Balance
                  </button>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Payment Amount (₹) *
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  step="0.01"
                  value={paymentAmount}
                  onChange={e => setPaymentAmount(e.target.value)}
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Payment Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={paymentDate}
                    onChange={e => setPaymentDate(e.target.value)}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Payment Channel *
                  </label>
                  <select
                    value={paymentMode}
                    onChange={e => setPaymentMode(e.target.value)}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-emerald-500"
                  >
                    {PAYMENT_MODES.map(m => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    UTR / Cheque Ref #
                  </label>
                  <input
                    type="text"
                    value={paymentRef}
                    onChange={e => setPaymentRef(e.target.value)}
                    placeholder="Optional ref..."
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Remarks
                  </label>
                  <input
                    type="text"
                    value={paymentRemarks}
                    onChange={e => setPaymentRemarks(e.target.value)}
                    placeholder="e.g. Final settlement"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="bg-stone-50 border border-stone-200 rounded-lg p-2.5 text-[11px] text-stone-600 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>
                  Debits <strong>Accrued Staff Salaries (#2030)</strong> and credits{' '}
                  <strong>{paymentMode.toLowerCase().includes('cash') ? 'Petty Cash (#1020)' : 'Bank (#1010)'}</strong> — zero duplicate P&amp;L expense.
                </span>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => {
                    setShowPayModal(false);
                    setSelectedSalaryForPay(null);
                  }}
                  className="px-4 py-2 border border-stone-300 rounded-lg text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isPaying}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold disabled:opacity-50"
                >
                  {isPaying ? 'Recording...' : 'Confirm Salary Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ---------------- MODAL 3: PAYMENT HISTORY ---------------- */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-stone-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-lg w-full shadow-2xl border border-stone-200 overflow-hidden">
            <div className="bg-stone-900 px-5 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2.5">
                <History className="w-5 h-5 text-indigo-300" />
                <div>
                  <h3 className="font-bold text-base">Salary Accrual & Payment Timeline</h3>
                  <p className="text-[11px] text-stone-300">
                    {showHistoryModal.staffName} • {formatMonthLabel(showHistoryModal.salaryMonth)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowHistoryModal(null)}
                className="p-1 rounded-lg text-stone-300 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="bg-stone-50 p-3.5 rounded-lg border border-stone-200 grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="text-[10px] font-bold text-stone-500 uppercase">Accrued</div>
                  <div className="text-sm font-bold text-stone-900 tabular-nums">{formatINR(showHistoryModal.totalSalary)}</div>
                </div>
                <div>
                  <div className="text-[10px] font-bold text-emerald-600 uppercase">Paid</div>
                  <div className="text-sm font-bold text-emerald-700 tabular-nums">{formatINR(showHistoryModal.amountPaid || 0)}</div>
                </div>
                <div>
                  <div className="text-[10px] font-bold text-rose-600 uppercase">Payable</div>
                  <div className="text-sm font-bold text-rose-700 tabular-nums">{formatINR(showHistoryModal.balanceDue)}</div>
                </div>
              </div>

              <div>
                <h4 className="text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-2">
                  Disbursement Installments
                </h4>
                {!showHistoryModal.paymentHistory || showHistoryModal.paymentHistory.length === 0 ? (
                  <div className="p-5 text-center text-stone-400 text-xs bg-stone-50 rounded-lg border border-dashed border-stone-200">
                    No payments disbursed yet against this salary accrual.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {showHistoryModal.paymentHistory.map((rec, i) => (
                      <div
                        key={rec.id || i}
                        className="p-3 bg-stone-50 rounded-lg border border-stone-200 flex items-center justify-between text-xs"
                      >
                        <div>
                          <div className="font-semibold text-stone-900">
                            {formatDate(rec.paymentDate)} • {rec.paymentMode || 'Payment'}
                          </div>
                          {rec.description && <div className="text-stone-500 text-[11px] mt-0.5">{rec.description}</div>}
                          {rec.referenceNumber && (
                            <div className="text-stone-400 text-[10px] font-mono">Ref: {rec.referenceNumber}</div>
                          )}
                        </div>
                        <div className="text-right">
                          <div className="font-bold text-emerald-700 tabular-nums">{formatINR(rec.amount)}</div>
                          <span className="text-[10px] text-stone-400">Payout #{i + 1}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-2 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => setShowHistoryModal(null)}
                  className="px-4 py-1.5 bg-stone-100 hover:bg-stone-200 text-stone-800 rounded-lg text-xs font-bold"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- MODAL 4: DELETE CONFIRMATION ---------------- */}
      {salaryToDelete && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-stone-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-sm w-full shadow-2xl border border-stone-200 p-5 space-y-4">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="p-2 bg-rose-50 rounded-lg">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-sm text-stone-900">Delete Salary Accrual?</h3>
            </div>
            <p className="text-xs text-stone-600 leading-relaxed">
              Delete salary accrual for <strong>{salaryToDelete.staffName}</strong> ({formatMonthLabel(salaryToDelete.salaryMonth)})? All linked accrual (#5010/#2030) and payment ledger entries will also be removed.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-stone-100">
              <button
                type="button"
                onClick={() => setSalaryToDelete(null)}
                className="px-3.5 py-1.5 border border-stone-300 rounded-lg text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteSalary}
                className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold"
              >
                Delete Record
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
