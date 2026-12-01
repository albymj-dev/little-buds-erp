import React, { useState, useMemo } from 'react';
import {
  ShoppingBag,
  Plus,
  Clock,
  CheckCircle2,
  Trash2,
  History,
  X,
  Search,
  CreditCard,
  AlertTriangle,
  ShieldCheck,
  Receipt,
  Landmark,
  Banknote,
  FileText
} from 'lucide-react';
import { AccruedExpense, AccrualSettlementRecord, ChartOfAccountItem, CustomCategory } from '../types';
import { addAccruedExpense, settleAccrual, deleteAccruedExpense } from '../services/accountingService';
import { EXPENSE_CATEGORY_TO_CODE, isRentCategoryOrLedger, resolveAccrualLiabilityCode } from '../services/ledgerService';
import { formatDate } from '../utils/dateUtils';
import { format } from 'date-fns';

interface PurchasePaymentManagerProps {
  accruals: AccruedExpense[];
  accounts: ChartOfAccountItem[];
  customCategories: CustomCategory[];
  onRefresh: () => void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
  onOpenNewCategoryModal?: () => void;
  onOpenNewLedgerModal?: () => void;
}

// Complete unified list of ALL expense categories including Salary & Bank Charges
export const ALL_PURCHASE_AND_ACCRUAL_CATEGORIES: { name: string; ledgerCode: string; liabilityCode: string }[] = [
  { name: 'Salaries', ledgerCode: '5010', liabilityCode: '2030' },
  { name: 'Rent & Premises', ledgerCode: '5020', liabilityCode: '2040' },
  { name: 'Utilities & Electricity', ledgerCode: '5030', liabilityCode: '2010' },
  { name: 'Learning Consumables, Toys & Craft Materials', ledgerCode: '5040', liabilityCode: '2010' },
  { name: 'Office & Printing Supplies', ledgerCode: '5040', liabilityCode: '2010' },
  { name: 'Food, Snacks & Child Nutrition', ledgerCode: '5050', liabilityCode: '2010' },
  { name: 'Repairs & Maintenance', ledgerCode: '5060', liabilityCode: '2010' },
  { name: 'Cleaning & Hygiene', ledgerCode: '5060', liabilityCode: '2010' },
  { name: 'Marketing & Outreach', ledgerCode: '5070', liabilityCode: '2010' },
  { name: 'Software & Subscriptions', ledgerCode: '5080', liabilityCode: '2010' },
  { name: 'Staff Welfare & Training', ledgerCode: '5090', liabilityCode: '2010' },
  { name: 'Bank Charges', ledgerCode: '5100', liabilityCode: '2010' },
  { name: 'Taxi & General Conveyance', ledgerCode: '5130', liabilityCode: '2010' },
  { name: 'Documentation & Registration', ledgerCode: '5140', liabilityCode: '2010' },
  { name: 'Stationary Expenses', ledgerCode: '5150', liabilityCode: '2010' },
  { name: 'Mobile & Internet Expenses', ledgerCode: '5160', liabilityCode: '2010' },
  { name: 'Canteen Expenses', ledgerCode: '5170', liabilityCode: '2010' },
  { name: 'Refreshment Expenses', ledgerCode: '5180', liabilityCode: '2010' },
  { name: 'Other Operational Expense', ledgerCode: '5040', liabilityCode: '2010' }
];

const PAYMENT_MODES = [
  'Bank Transfer / NEFT / IMPS',
  'UPI / Online Payment',
  'Cheque',
  'Cash',
  'Direct Bank Deposit',
  'Demand Draft'
];

const formatINR = (val: number) =>
  `₹${(Number(val) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

export const PurchasePaymentManager: React.FC<PurchasePaymentManagerProps> = ({
  accruals,
  accounts,
  customCategories,
  onRefresh,
  onToast,
  onOpenNewCategoryModal,
  onOpenNewLedgerModal
}) => {
  const [subTab, setSubTab] = useState<'purchases' | 'payments'>('purchases');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStatus, setSelectedStatus] = useState<'ALL' | 'Pending' | 'Partially Paid' | 'Settled'>('ALL');

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [showSettleModal, setShowSettleModal] = useState<AccruedExpense | null>(null);
  const [showPickAndPayModal, setShowPickAndPayModal] = useState(false);
  const [pickedBillId, setPickedBillId] = useState('');
  const [showHistoryModal, setShowHistoryModal] = useState<AccruedExpense | null>(null);
  const [accrualToDelete, setAccrualToDelete] = useState<AccruedExpense | null>(null);

  // New Purchase / Accrual Form
  const todayStr = format(new Date(), 'yyyy-MM-dd');
  const [newPurchase, setNewPurchase] = useState({
    purchaseMode: 'Credit' as 'Credit' | 'Immediate',
    category: 'Rent & Premises',
    amount: '',
    incurredDate: todayStr,
    dueDate: todayStr,
    vendorOrRecipient: '',
    description: '',
    expenseAccountCode: '5020',
    liabilityAccountCode: '2040',
    invoiceNumber: '',
    paymentMode: PAYMENT_MODES[0],
    referenceNumber: ''
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Payment / Settlement Form
  const [settleAmount, setSettleAmount] = useState('');
  const [settleDate, setSettleDate] = useState(todayStr);
  const [settlePaymentMode, setSettlePaymentMode] = useState(PAYMENT_MODES[0]);
  const [settleRef, setSettleRef] = useState('');
  const [settleRemarks, setSettleRemarks] = useState('');
  const [isSettling, setIsSettling] = useState(false);

  // Combined Category List (all standard expense categories incl. Salary & Bank Charges + custom)
  const allCategories = useMemo(() => {
    const names = new Set<string>(ALL_PURCHASE_AND_ACCRUAL_CATEGORIES.map(c => c.name));
    customCategories
      .filter(c => c.type === 'Expense')
      .forEach(c => names.add(c.name));
    return Array.from(names);
  }, [customCategories]);

  // Auto-map Expense GL code & Liability GL code whenever category changes
  const handleCategoryChange = (catName: string) => {
    const known = ALL_PURCHASE_AND_ACCRUAL_CATEGORIES.find(
      c => c.name.toLowerCase() === catName.toLowerCase()
    );
    const customMatch = customCategories.find(
      c => c.name.toLowerCase() === catName.toLowerCase()
    );
    const mappedExp =
      known?.ledgerCode ||
      customMatch?.defaultLedgerCode ||
      EXPENSE_CATEGORY_TO_CODE[catName] ||
      newPurchase.expenseAccountCode;
    const isSalaryCat =
      catName.toLowerCase().includes('salar') || mappedExp === '5010';
    const isRentCat = isRentCategoryOrLedger(catName, mappedExp);
    const mappedLiab = known?.liabilityCode || (isSalaryCat ? '2030' : (isRentCat ? '2040' : '2010'));

    setNewPurchase(prev => ({
      ...prev,
      category: catName,
      expenseAccountCode: mappedExp,
      liabilityAccountCode: mappedLiab
    }));
  };

  // Filtered Purchase Bills / Accruals
  const filteredPurchases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return accruals.filter(a => {
      const matchesStatus = selectedStatus === 'ALL' || a.status === selectedStatus;
      if (!matchesStatus) return false;
      if (!q) return true;
      return (
        a.vendorOrRecipient.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        (a.invoiceNumber && a.invoiceNumber.toLowerCase().includes(q)) ||
        (a.description && a.description.toLowerCase().includes(q))
      );
    });
  }, [accruals, searchQuery, selectedStatus]);

  // Open payable bills (for payment dropdown)
  const openPayableBills = useMemo(
    () => accruals.filter(a => a.status !== 'Settled' && (a.balanceDue || 0) > 0.01),
    [accruals]
  );

  // Flat Payments Register across all purchases & settlements
  const allPaymentsRegister = useMemo(() => {
    const rows: (AccrualSettlementRecord & { invoiceNumber?: string; purchaseMode?: string })[] = [];
    accruals.forEach(bill => {
      (bill.settlementHistory || []).forEach(s => {
        rows.push({
          ...s,
          invoiceNumber: bill.invoiceNumber,
          purchaseMode: bill.purchaseMode
        });
      });
    });
    const q = searchQuery.trim().toLowerCase();
    return rows
      .filter(r => {
        if (!q) return true;
        return (
          r.vendorOrRecipient.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q) ||
          (r.invoiceNumber && r.invoiceNumber.toLowerCase().includes(q)) ||
          (r.referenceNumber && r.referenceNumber.toLowerCase().includes(q)) ||
          (r.paymentMode && r.paymentMode.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => (b.paymentDate || '').localeCompare(a.paymentDate || ''));
  }, [accruals, searchQuery]);

  // KPI calculations
  const kpis = useMemo(() => {
    const totalPurchases = accruals.reduce((sum, a) => sum + Number(a.amount || 0), 0);
    const totalPaid = accruals.reduce((sum, a) => sum + Number(a.amountPaid || 0), 0);
    const outstandingPayables = accruals
      .filter(a => a.status !== 'Settled')
      .reduce((sum, a) => sum + Number(a.balanceDue || 0), 0);
    const openCount = openPayableBills.length;
    const overdueCount = openPayableBills.filter(a => a.dueDate && a.dueDate < todayStr).length;
    return { totalPurchases, totalPaid, outstandingPayables, openCount, overdueCount };
  }, [accruals, openPayableBills, todayStr]);

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(newPurchase.amount);
    if (!newPurchase.vendorOrRecipient.trim()) {
      onToast('error', 'Please enter vendor or payee name.');
      return;
    }
    if (isNaN(amt) || amt <= 0) {
      onToast('error', 'Please enter a valid purchase / bill amount.');
      return;
    }

    setIsSubmitting(true);
    try {
      await addAccruedExpense({
        purchaseMode: newPurchase.purchaseMode,
        category: newPurchase.category,
        amount: amt,
        incurredDate: newPurchase.incurredDate,
        dueDate: newPurchase.purchaseMode === 'Immediate' ? newPurchase.incurredDate : newPurchase.dueDate,
        vendorOrRecipient: newPurchase.vendorOrRecipient.trim(),
        description: newPurchase.description?.trim() || undefined,
        expenseAccountCode: newPurchase.expenseAccountCode || '5020',
        liabilityAccountCode: newPurchase.liabilityAccountCode || '2010',
        invoiceNumber: newPurchase.invoiceNumber?.trim() || undefined,
        paymentMode: newPurchase.purchaseMode === 'Immediate' ? newPurchase.paymentMode : undefined,
        referenceNumber: newPurchase.purchaseMode === 'Immediate' ? (newPurchase.referenceNumber.trim() || undefined) : undefined
      });

      onToast(
        'success',
        newPurchase.purchaseMode === 'Immediate'
          ? `Direct purchase of ${formatINR(amt)} (${newPurchase.category}) recorded and paid via ${newPurchase.paymentMode}.`
          : `Purchase bill / accrual of ${formatINR(amt)} (${newPurchase.category}) recorded under Liability #${newPurchase.liabilityAccountCode}.`
      );
      setShowAddModal(false);
      setNewPurchase({
        purchaseMode: 'Credit',
        category: 'Rent & Premises',
        amount: '',
        incurredDate: todayStr,
        dueDate: todayStr,
        vendorOrRecipient: '',
        description: '',
        expenseAccountCode: '5020',
        liabilityAccountCode: '2040',
        invoiceNumber: '',
        paymentMode: PAYMENT_MODES[0],
        referenceNumber: ''
      });
      onRefresh();
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to record purchase entry');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenSettleModal = (accrual: AccruedExpense) => {
    setShowSettleModal(accrual);
    setSettleAmount(accrual.balanceDue ? accrual.balanceDue.toString() : accrual.amount.toString());
    setSettleDate(todayStr);
    setSettlePaymentMode(PAYMENT_MODES[0]);
    setSettleRef('');
    setSettleRemarks('');
  };

  const handleOpenPickAndPay = () => {
    if (openPayableBills.length === 0) {
      onToast('info', 'No open unpaid purchase bills or accruals to pay.');
      return;
    }
    const first = openPayableBills[0];
    setPickedBillId(first.id || '');
    setSettleAmount(String(first.balanceDue || first.amount));
    setSettleDate(todayStr);
    setSettlePaymentMode(PAYMENT_MODES[0]);
    setSettleRef('');
    setSettleRemarks('');
    setShowPickAndPayModal(true);
  };

  const handleSettleSubmit = async (e: React.FormEvent, targetBill: AccruedExpense | null) => {
    e.preventDefault();
    if (!targetBill || !targetBill.id) return;

    const amt = parseFloat(settleAmount);
    if (isNaN(amt) || amt <= 0) {
      onToast('error', 'Please enter a valid payment amount.');
      return;
    }
    if (amt > targetBill.balanceDue + 0.01) {
      onToast('error', `Payment amount cannot exceed remaining balance (${formatINR(targetBill.balanceDue)}).`);
      return;
    }

    setIsSettling(true);
    try {
      await settleAccrual(targetBill.id, {
        amount: amt,
        paymentDate: settleDate,
        paymentMode: settlePaymentMode,
        referenceNumber: settleRef.trim() || undefined,
        description: settleRemarks.trim() || undefined
      });

      onToast(
        'success',
        `Paid ${formatINR(amt)} to ${targetBill.vendorOrRecipient} via ${settlePaymentMode}. (Liability #${targetBill.liabilityAccountCode || '2010'} reduced; zero P&L double-count)`
      );
      setShowSettleModal(null);
      setShowPickAndPayModal(false);
      onRefresh();
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to record vendor payment');
    } finally {
      setIsSettling(false);
    }
  };

  const handleDeleteAccrual = async () => {
    if (!accrualToDelete?.id) return;
    try {
      await deleteAccruedExpense(accrualToDelete.id);
      onToast('success', `Purchase / accrual entry for ${accrualToDelete.vendorOrRecipient} deleted.`);
      setAccrualToDelete(null);
      onRefresh();
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to delete purchase entry');
    }
  };

  const pickedBillObj = openPayableBills.find(b => b.id === pickedBillId) || null;

  return (
    <div className="space-y-6">
      {/* Top Header & Primary Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 bg-white p-5 rounded-xl border border-stone-200">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 bg-amber-50 text-amber-700 rounded-xl border border-amber-200/70">
            <ShoppingBag className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-extrabold text-stone-900">Purchase & Payment (Accruals & Vendor Payables)</h2>
            <p className="text-xs text-stone-500">
              Record vendor purchases, operational accruals (including Bank Charges #5100 & Salary accruals), and settle supplier payments cleanly.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleOpenPickAndPay}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold whitespace-nowrap transition-colors"
          >
            <CreditCard className="w-4 h-4" />
            <span>Record Vendor Payment</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold whitespace-nowrap transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Record Purchase / Accrual</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-stone-200 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Total Purchases & Accruals
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-stone-900 font-mono tabular-nums">
            {formatINR(kpis.totalPurchases)}
          </div>
          <p className="text-[11px] text-stone-500 mt-1">{accruals.length} purchase bills / accruals logged</p>
        </div>

        <div className="bg-white rounded-xl border border-emerald-200 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
            Total Vendor Payments
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-emerald-800 font-mono tabular-nums">
            {formatINR(kpis.totalPaid)}
          </div>
          <p className="text-[11px] text-emerald-700/80 mt-1">{allPaymentsRegister.length} payment disbursements</p>
        </div>

        <div className="bg-white rounded-xl border border-amber-200 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
            Outstanding Payables
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-amber-900 font-mono tabular-nums">
            {formatINR(kpis.outstandingPayables)}
          </div>
          <p className="text-[11px] text-amber-700 mt-1">Open balance in Current Liabilities (#2010 / #2030 / #2040)</p>
        </div>

        <div className="bg-white rounded-xl border border-rose-200 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
            Open / Overdue Bills
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-rose-700 font-mono tabular-nums">
            {kpis.openCount}{' '}
            <span className="text-xs font-semibold text-rose-600">({kpis.overdueCount} overdue)</span>
          </div>
          <p className="text-[11px] text-rose-600 mt-1">Bills awaiting partial or full payment</p>
        </div>
      </div>

      {/* Sub-Tabs & Search / Filter Bar */}
      <div className="bg-white p-3.5 rounded-xl border border-stone-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-0.5 self-start">
          <button
            type="button"
            onClick={() => setSubTab('purchases')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition-colors ${
              subTab === 'purchases'
                ? 'bg-white text-stone-900 border border-stone-200'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            Purchases & Accruals ({accruals.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('payments')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition-colors ${
              subTab === 'payments'
                ? 'bg-white text-stone-900 border border-stone-200'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            Payments Register ({allPaymentsRegister.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search vendor, category, bill #..."
              className="w-full pl-9 pr-3 py-1.5 border border-stone-300 rounded-lg text-xs focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
            />
          </div>

          {subTab === 'purchases' && (
            <select
              value={selectedStatus}
              onChange={e => setSelectedStatus(e.target.value as any)}
              className="px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs bg-white font-medium text-stone-700 focus:ring-2 focus:ring-amber-500"
            >
              <option value="ALL">All Statuses</option>
              <option value="Pending">Unpaid / Payable</option>
              <option value="Partially Paid">Partially Paid</option>
              <option value="Settled">Paid / Settled</option>
            </select>
          )}
        </div>
      </div>

      {/* SUB-TAB 1: PURCHASES & ACCRUALS TABLE */}
      {subTab === 'purchases' && (
        <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-stone-50 border-b border-stone-200 text-[11px] font-bold text-stone-600 uppercase tracking-wider">
                  <th className="py-3 px-4">Vendor / Payee & Bill #</th>
                  <th className="py-3 px-4">Expense Category & GL</th>
                  <th className="py-3 px-3">Purchase Date</th>
                  <th className="py-3 px-3">Due Date</th>
                  <th className="py-3 px-3 text-right">Bill Amount (₹)</th>
                  <th className="py-3 px-3 text-right">Paid (₹)</th>
                  <th className="py-3 px-3 text-right">Balance Due (₹)</th>
                  <th className="py-3 px-3 text-center">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 text-xs">
                {filteredPurchases.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-stone-500">
                      <div className="flex flex-col items-center gap-2">
                        <FileText className="w-7 h-7 text-stone-300" />
                        <p className="font-medium text-stone-600">No purchase bills or accrued expenses found.</p>
                        <button
                          type="button"
                          onClick={() => setShowAddModal(true)}
                          className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Record First Purchase / Accrual
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredPurchases.map(bill => {
                    const isSettled = bill.status === 'Settled';
                    const isPartial = bill.status === 'Partially Paid';
                    const isOverdue = !isSettled && bill.dueDate < todayStr;

                    return (
                      <tr key={bill.id} className="hover:bg-stone-50/70 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-bold text-stone-900">{bill.vendorOrRecipient}</div>
                          <div className="text-[11px] text-stone-500 flex items-center gap-2">
                            {bill.invoiceNumber && (
                              <span className="font-mono">Bill #{bill.invoiceNumber}</span>
                            )}
                            <span>
                              {bill.purchaseMode === 'Immediate' ? 'Direct Paid' : 'Credit / Payable'}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-stone-800">{bill.category}</div>
                          <div className="text-[11px] text-stone-400 font-mono">
                            Dr #{bill.expenseAccountCode || '5020'} / Cr #
                            {bill.purchaseMode === 'Immediate'
                              ? (bill.paymentMode?.toLowerCase().includes('cash') ? '1020' : '1010')
                              : resolveAccrualLiabilityCode({
                                  liabilityAccountCode: bill.liabilityAccountCode,
                                  category: bill.category,
                                  expenseAccountCode: bill.expenseAccountCode
                                })}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-stone-600 font-mono tabular-nums whitespace-nowrap">
                          {formatDate(bill.incurredDate)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`font-mono tabular-nums ${
                              isOverdue ? 'text-rose-600 font-bold' : 'text-stone-700'
                            }`}
                          >
                            {formatDate(bill.dueDate)}
                          </span>
                          {isOverdue && (
                            <span className="ml-1 text-[10px] text-rose-600 font-bold">Overdue</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-stone-900 whitespace-nowrap">
                          {formatINR(bill.amount)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold text-emerald-700 whitespace-nowrap">
                          {formatINR(bill.amountPaid || 0)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold whitespace-nowrap">
                          {bill.balanceDue > 0 ? (
                            <span className="text-rose-700">{formatINR(bill.balanceDue)}</span>
                          ) : (
                            <span className="text-stone-400">₹0.00</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold ${
                              isSettled
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : isPartial
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {isSettled ? 'Paid' : isPartial ? 'Partial' : 'Unpaid'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {bill.balanceDue > 0 && (
                              <button
                                type="button"
                                onClick={() => handleOpenSettleModal(bill)}
                                className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1"
                              >
                                <CreditCard className="w-3.5 h-3.5" />
                                <span>Pay</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setShowHistoryModal(bill)}
                              className="p-1.5 text-stone-500 hover:text-stone-900 hover:bg-stone-100 rounded-lg transition-colors"
                              title="Payment History"
                            >
                              <History className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setAccrualToDelete(bill)}
                              className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors"
                              title="Delete Purchase Record"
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
      )}

      {/* SUB-TAB 2: PAYMENTS REGISTER TABLE */}
      {subTab === 'payments' && (
        <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-stone-50 border-b border-stone-200 text-[11px] font-bold text-stone-600 uppercase tracking-wider">
                  <th className="py-3 px-4">Payment Date</th>
                  <th className="py-3 px-4">Vendor / Payee</th>
                  <th className="py-3 px-4">Expense Category & Bill #</th>
                  <th className="py-3 px-4">Payment Mode & Ref</th>
                  <th className="py-3 px-4">Remarks</th>
                  <th className="py-3 px-4 text-right">Amount Paid (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 text-xs">
                {allPaymentsRegister.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-stone-500">
                      No vendor payments recorded yet. Use &ldquo;Record Vendor Payment&rdquo; to pay an open bill.
                    </td>
                  </tr>
                ) : (
                  allPaymentsRegister.map((pay, idx) => {
                    const isCash = (pay.paymentMode || '').toLowerCase().includes('cash');
                    return (
                      <tr key={pay.id || idx} className="hover:bg-stone-50/70">
                        <td className="py-3 px-4 font-mono tabular-nums text-stone-700 whitespace-nowrap">
                          {formatDate(pay.paymentDate)}
                        </td>
                        <td className="py-3 px-4 font-bold text-stone-900">
                          {pay.vendorOrRecipient}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-stone-800">{pay.category}</div>
                          {pay.invoiceNumber && (
                            <div className="text-[11px] text-stone-400 font-mono">
                              Bill #{pay.invoiceNumber}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5 font-medium text-stone-800">
                            {isCash ? (
                              <Banknote className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Landmark className="w-3.5 h-3.5 text-blue-600" />
                            )}
                            <span>{pay.paymentMode}</span>
                          </div>
                          {pay.referenceNumber && (
                            <div className="text-[11px] text-stone-400 font-mono">
                              Ref: {pay.referenceNumber}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-stone-600 max-w-xs truncate">
                          {pay.description || '—'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-extrabold text-emerald-700 whitespace-nowrap">
                          {formatINR(pay.amount)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ---------------- MODAL 1: RECORD PURCHASE / ACCRUAL ---------------- */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-xl w-full border border-stone-200 overflow-hidden">
            <div className="bg-stone-900 px-5 py-4 flex items-center justify-between text-white">
              <div>
                <h3 className="font-bold text-base text-white">Record Purchase / Accrued Expense</h3>
                <p className="text-xs text-stone-300">
                  Log a credit purchase / accrual payable or a direct paid purchase across any expense category.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-lg text-stone-400 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="p-5 space-y-4">
              {/* Purchase Settlement Type */}
              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1.5">
                  Purchase Terms *
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setNewPurchase(prev => ({ ...prev, purchaseMode: 'Credit' }))}
                    className={`p-3 rounded-lg border text-left transition-colors ${
                      newPurchase.purchaseMode === 'Credit'
                        ? 'border-amber-600 bg-amber-50/70 text-amber-950'
                        : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                    }`}
                  >
                    <div className="text-xs font-bold">Credit Purchase / Accrual (Pay Later)</div>
                    <div className="text-[11px] text-stone-500 mt-0.5">
                      Hits Expense now &amp; creates Payable Liability (#{newPurchase.liabilityAccountCode})
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewPurchase(prev => ({ ...prev, purchaseMode: 'Immediate' }))}
                    className={`p-3 rounded-lg border text-left transition-colors ${
                      newPurchase.purchaseMode === 'Immediate'
                        ? 'border-emerald-600 bg-emerald-50/70 text-emerald-950'
                        : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                    }`}
                  >
                    <div className="text-xs font-bold">Direct Purchase (Paid Immediately)</div>
                    <div className="text-[11px] text-stone-500 mt-0.5">
                      Hits Expense &amp; deducts Bank/Cash immediately
                    </div>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Vendor / Payee / Staff Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newPurchase.vendorOrRecipient}
                    onChange={e => setNewPurchase({ ...newPurchase, vendorOrRecipient: e.target.value })}
                    placeholder="e.g. Landlord, KSEB, HDFC Bank, Staff..."
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Bill / Invoice Ref #
                  </label>
                  <input
                    type="text"
                    value={newPurchase.invoiceNumber}
                    onChange={e => setNewPurchase({ ...newPurchase, invoiceNumber: e.target.value })}
                    placeholder="e.g. INV-2026-088"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider">
                      Expense Category *
                    </label>
                    {onOpenNewCategoryModal && (
                      <button
                        type="button"
                        onClick={onOpenNewCategoryModal}
                        className="text-[11px] text-amber-700 font-bold hover:underline"
                      >
                        + New
                      </button>
                    )}
                  </div>
                  <select
                    required
                    value={newPurchase.category}
                    onChange={e => handleCategoryChange(e.target.value)}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-amber-500"
                  >
                    {allCategories.map(cat => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Amount (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    value={newPurchase.amount}
                    onChange={e => setNewPurchase({ ...newPurchase, amount: e.target.value })}
                    placeholder="0.00"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm font-mono tabular-nums font-bold focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Purchase / Bill Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={newPurchase.incurredDate}
                    onChange={e => setNewPurchase({ ...newPurchase, incurredDate: e.target.value })}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                {newPurchase.purchaseMode === 'Credit' ? (
                  <div>
                    <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                      Payment Due Date *
                    </label>
                    <input
                      type="date"
                      required
                      value={newPurchase.dueDate}
                      onChange={e => setNewPurchase({ ...newPurchase, dueDate: e.target.value })}
                      className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                      Payment Channel *
                    </label>
                    <select
                      value={newPurchase.paymentMode}
                      onChange={e => setNewPurchase({ ...newPurchase, paymentMode: e.target.value })}
                      className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-emerald-500"
                    >
                      {PAYMENT_MODES.map(m => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {newPurchase.purchaseMode === 'Immediate' && (
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    UTR / Cheque / Payment Reference (Optional)
                  </label>
                  <input
                    type="text"
                    value={newPurchase.referenceNumber}
                    onChange={e => setNewPurchase({ ...newPurchase, referenceNumber: e.target.value })}
                    placeholder="e.g. UTR / UPI Ref #"
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              )}

              {/* Double-Entry Ledger Mapping */}
              <div className="bg-stone-50 p-3.5 rounded-lg border border-stone-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-stone-700 uppercase tracking-wider">
                    General Ledger Posting
                  </span>
                  {onOpenNewLedgerModal && (
                    <button
                      type="button"
                      onClick={onOpenNewLedgerModal}
                      className="text-[11px] text-amber-700 font-bold hover:underline"
                    >
                      + New GL Account
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-stone-500 block mb-1 font-medium">Debit Expense Ledger:</span>
                    <select
                      value={newPurchase.expenseAccountCode}
                      onChange={e => setNewPurchase({ ...newPurchase, expenseAccountCode: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs bg-white font-medium"
                    >
                      {accounts
                        .filter(a => a.type === 'Expense' && a.code !== '5120')
                        .map(a => (
                          <option key={a.code} value={a.code}>
                            {a.code} - {a.name}
                          </option>
                        ))}
                    </select>
                  </div>

                  {newPurchase.purchaseMode === 'Credit' && (
                    <div>
                      <span className="text-stone-500 block mb-1 font-medium">Credit Liability Ledger:</span>
                      <select
                        value={newPurchase.liabilityAccountCode}
                        onChange={e => setNewPurchase({ ...newPurchase, liabilityAccountCode: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-stone-300 rounded-lg text-xs bg-white font-medium"
                      >
                        <option value="2010">2010 - Accounts Payable (Vendors &amp; Suppliers)</option>
                        <option value="2040">2040 - Accrued Rent &amp; Premises Payable</option>
                        <option value="2030">2030 - Accrued Staff Salaries &amp; Caregiver Fees</option>
                        {accounts
                          .filter(a => a.type === 'Liability' && !['2010', '2030', '2040'].includes(a.code))
                          .map(a => (
                            <option key={a.code} value={a.code}>
                              {a.code} - {a.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Narration / Description
                </label>
                <textarea
                  rows={2}
                  value={newPurchase.description}
                  onChange={e => setNewPurchase({ ...newPurchase, description: e.target.value })}
                  placeholder="Optional bill description or remarks..."
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-stone-200">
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
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold disabled:opacity-50"
                >
                  {isSubmitting
                    ? 'Saving...'
                    : newPurchase.purchaseMode === 'Immediate'
                    ? 'Save Paid Purchase'
                    : 'Save Purchase Bill / Accrual'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ---------------- MODAL 2: PAY SPECIFIC BILL OR PICK & PAY ---------------- */}
      {(showSettleModal || showPickAndPayModal) && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-md w-full border border-stone-200 overflow-hidden">
            <div className="bg-emerald-800 px-5 py-4 flex items-center justify-between text-white">
              <div>
                <h3 className="font-bold text-base text-white">Record Vendor Payment</h3>
                <p className="text-xs text-emerald-100">
                  {showSettleModal
                    ? `${showSettleModal.vendorOrRecipient} • ${showSettleModal.category}`
                    : 'Select an open purchase bill or accrued liability to pay'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowSettleModal(null);
                  setShowPickAndPayModal(false);
                }}
                className="p-1 rounded-lg text-emerald-100 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={e => handleSettleSubmit(e, showSettleModal || pickedBillObj)}
              className="p-5 space-y-4"
            >
              {showPickAndPayModal && !showSettleModal && (
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Select Open Bill / Accrual *
                  </label>
                  <select
                    required
                    value={pickedBillId}
                    onChange={e => {
                      setPickedBillId(e.target.value);
                      const found = openPayableBills.find(b => b.id === e.target.value);
                      if (found) setSettleAmount(String(found.balanceDue || found.amount));
                    }}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm bg-white"
                  >
                    {openPayableBills.map(b => (
                      <option key={b.id} value={b.id}>
                        {b.vendorOrRecipient} — {b.category} (Due: ₹{b.balanceDue.toLocaleString('en-IN')})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {(showSettleModal || pickedBillObj) && (
                <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-lg flex items-center justify-between">
                  <div>
                    <div className="text-[11px] font-bold text-emerald-800 uppercase">
                      Balance Payable
                    </div>
                    <div className="text-xl font-extrabold text-emerald-900 font-mono tabular-nums">
                      {formatINR((showSettleModal || pickedBillObj)!.balanceDue)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setSettleAmount(String((showSettleModal || pickedBillObj)!.balanceDue))
                    }
                    className="px-2.5 py-1 text-xs font-bold text-emerald-900 bg-emerald-200/70 hover:bg-emerald-200 rounded-lg"
                  >
                    Pay Full Balance
                  </button>
                </div>
              )}

              <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg text-[11px] text-blue-900 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                <span>
                  Debits Liability (#{(showSettleModal || pickedBillObj)?.liabilityAccountCode || '2010'}) and credits Bank/Cash. P&amp;L expense was already recognized on purchase date.
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Payment Amount (₹) *
                </label>
                <input
                  type="number"
                  required
                  min="0.01"
                  max={(showSettleModal || pickedBillObj)?.balanceDue || undefined}
                  step="0.01"
                  value={settleAmount}
                  onChange={e => setSettleAmount(e.target.value)}
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm font-mono tabular-nums font-bold focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Payment Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={settleDate}
                    onChange={e => setSettleDate(e.target.value)}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Payment Mode *
                  </label>
                  <select
                    value={settlePaymentMode}
                    onChange={e => setSettlePaymentMode(e.target.value)}
                    className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-emerald-500"
                  >
                    {PAYMENT_MODES.map(m => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  UTR / Cheque / Ref #
                </label>
                <input
                  type="text"
                  value={settleRef}
                  onChange={e => setSettleRef(e.target.value)}
                  placeholder="Optional payment reference"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Remarks
                </label>
                <input
                  type="text"
                  value={settleRemarks}
                  onChange={e => setSettleRemarks(e.target.value)}
                  placeholder="e.g. Partial settlement via NEFT"
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-stone-200">
                <button
                  type="button"
                  onClick={() => {
                    setShowSettleModal(null);
                    setShowPickAndPayModal(false);
                  }}
                  className="px-4 py-2 border border-stone-300 rounded-lg text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSettling}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold disabled:opacity-50"
                >
                  {isSettling ? 'Recording...' : 'Confirm Vendor Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ---------------- MODAL 3: PAYMENT HISTORY ---------------- */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-lg w-full border border-stone-200 overflow-hidden">
            <div className="bg-stone-900 px-5 py-4 flex items-center justify-between text-white">
              <div>
                <h3 className="font-bold text-base text-white">Bill Payment Timeline</h3>
                <p className="text-xs text-stone-300">
                  {showHistoryModal.vendorOrRecipient} • {showHistoryModal.category}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowHistoryModal(null)}
                className="p-1 rounded-lg text-stone-400 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="bg-stone-50 p-3.5 rounded-lg border border-stone-200 grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="text-[10px] font-bold text-stone-500 uppercase">Bill Total</div>
                  <div className="text-sm font-extrabold text-stone-900 font-mono tabular-nums">
                    {formatINR(showHistoryModal.amount)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold text-emerald-700 uppercase">Paid</div>
                  <div className="text-sm font-extrabold text-emerald-700 font-mono tabular-nums">
                    {formatINR(showHistoryModal.amountPaid || 0)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold text-rose-700 uppercase">Balance Due</div>
                  <div className="text-sm font-extrabold text-rose-700 font-mono tabular-nums">
                    {formatINR(showHistoryModal.balanceDue)}
                  </div>
                </div>
              </div>

              {!showHistoryModal.settlementHistory || showHistoryModal.settlementHistory.length === 0 ? (
                <div className="p-6 text-center text-stone-400 text-xs bg-stone-50 rounded-lg border border-dashed border-stone-200">
                  No payments recorded yet against this purchase bill.
                </div>
              ) : (
                <div className="space-y-2">
                  {showHistoryModal.settlementHistory.map((rec, i) => (
                    <div
                      key={rec.id || i}
                      className="p-3 bg-stone-50 rounded-lg border border-stone-200 flex items-center justify-between text-xs"
                    >
                      <div>
                        <div className="font-bold text-stone-900">
                          {formatDate(rec.paymentDate)} • {rec.paymentMode}
                        </div>
                        {rec.description && (
                          <div className="text-stone-500 text-[11px] mt-0.5">{rec.description}</div>
                        )}
                        {rec.referenceNumber && (
                          <div className="text-stone-400 text-[10px] font-mono">
                            Ref: {rec.referenceNumber}
                          </div>
                        )}
                      </div>
                      <div className="text-right font-mono tabular-nums font-bold text-emerald-700 text-sm">
                        {formatINR(rec.amount)}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowHistoryModal(null)}
                  className="px-4 py-2 bg-stone-100 hover:bg-stone-200 text-stone-800 rounded-lg text-xs font-bold"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- MODAL 4: DELETE CONFIRMATION ---------------- */}
      {accrualToDelete && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-sm w-full border border-stone-200 p-6 space-y-4">
            <div className="flex items-center gap-3 text-rose-700">
              <div className="p-2 bg-rose-50 rounded-lg">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-base text-stone-900">Delete Purchase Record?</h3>
            </div>
            <p className="text-xs text-stone-600 leading-relaxed">
              Delete purchase/accrual of <strong className="font-mono">{formatINR(accrualToDelete.amount)}</strong> for{' '}
              <strong>{accrualToDelete.vendorOrRecipient}</strong>? All linked expense, liability, and payment ledger entries will also be removed.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAccrualToDelete(null)}
                className="px-3.5 py-1.5 border border-stone-300 rounded-lg text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteAccrual}
                className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold"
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
