import React, { useState, useMemo, useEffect } from 'react';
import {
  Receipt,
  Plus,
  Search,
  Trash2,
  CheckCircle2,
  Clock,
  Landmark,
  Banknote,
  X,
  Zap,
  Printer,
  AlertTriangle,
  ArrowRight,
  RotateCcw,
  FileCheck2
} from 'lucide-react';
import { Fee, Student, FeeReceipt, FeeReceiptAllocation } from '../types';
import { addFeeReceipt, deleteFeeReceipt } from '../services/api';
import { formatDate } from '../utils/dateUtils';
import { format } from 'date-fns';

interface FeeReceiptsManagerProps {
  fees: Fee[];
  students: Student[];
  receipts: FeeReceipt[];
  preselectedStudentId?: string;
  preselectedFeeId?: string;
  onClearPreselection?: () => void;
  onRefresh: () => void;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
}

const PAYMENT_MODES = [
  'Bank Transfer',
  'UPI',
  'Cash',
  'Cheque',
  'Direct Bank Deposit',
  'Demand Draft'
];

const formatINR = (val: number) =>
  `₹${(Number(val) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

export const FeeReceiptsManager: React.FC<FeeReceiptsManagerProps> = ({
  fees,
  students,
  receipts,
  preselectedStudentId,
  preselectedFeeId,
  onClearPreselection,
  onRefresh,
  onToast
}) => {
  const [showRecordPanel, setShowRecordPanel] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<'ALL' | 'BANK' | 'CASH'>('ALL');
  const [selectedReceiptToView, setSelectedReceiptToView] = useState<FeeReceipt | null>(null);
  const [receiptToDelete, setReceiptToDelete] = useState<FeeReceipt | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Receipt Form State
  const generateNextReceiptNumber = () => {
    const datePart = format(new Date(), 'yyyyMMdd');
    const seq = String(receipts.length + 1).padStart(3, '0');
    return `RCP-${datePart}-${seq}`;
  };

  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [receiptNumber, setReceiptNumber] = useState<string>(generateNextReceiptNumber);
  const [receiptDate, setReceiptDate] = useState<string>(format(new Date(), 'yyyy-MM-dd'));
  const [receiptAmount, setReceiptAmount] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<string>('Bank Transfer');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [allocationsMap, setAllocationsMap] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Map of studentId -> pending fees
  const pendingFeesByStudent = useMemo(() => {
    const map: Record<string, Fee[]> = {};
    fees.forEach(f => {
      const bal = Math.max(0, Number(f.amount || 0) - Number(f.amountPaid || 0));
      if (bal > 0.01 && f.status !== 'Paid') {
        const key = f.studentId || f.studentName;
        if (!map[key]) map[key] = [];
        map[key].push(f);
      }
    });
    Object.values(map).forEach(list => {
      list.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
    });
    return map;
  }, [fees]);

  // Handle preselection from "Allocate Receipt" button on Assigned Fees table
  useEffect(() => {
    if (preselectedStudentId || preselectedFeeId) {
      const targetFee = preselectedFeeId ? fees.find(f => f.id === preselectedFeeId) : undefined;
      const studentIdToUse = targetFee?.studentId || preselectedStudentId || '';
      if (studentIdToUse) {
        setShowRecordPanel(true);
        setSelectedStudentId(studentIdToUse);
        setReceiptNumber(generateNextReceiptNumber());
        setReceiptDate(format(new Date(), 'yyyy-MM-dd'));
        setReferenceNumber('');
        setNotes('');
        if (targetFee && targetFee.id) {
          const bal = Math.max(0, Number(targetFee.amount || 0) - Number(targetFee.amountPaid || 0));
          setReceiptAmount(bal > 0 ? String(bal) : '');
          setPaymentMode(targetFee.paymentMode || 'Bank Transfer');
          setAllocationsMap({ [targetFee.id]: bal > 0 ? String(bal) : '' });
        } else {
          setReceiptAmount('');
          setAllocationsMap({});
        }
      }
      if (onClearPreselection) onClearPreselection();
    }
  }, [preselectedStudentId, preselectedFeeId]);

  const studentOpenFees = useMemo(() => {
    if (!selectedStudentId) return [];
    const student = students.find(s => s.id === selectedStudentId);
    return fees
      .filter(f => {
        const matchesStudent =
          f.studentId === selectedStudentId ||
          (student && f.studentName.toLowerCase() === student.name.toLowerCase());
        const bal = Math.max(0, Number(f.amount || 0) - Number(f.amountPaid || 0));
        return matchesStudent && bal > 0.01 && f.status !== 'Paid';
      })
      .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
  }, [selectedStudentId, fees, students]);

  const totalStudentPending = useMemo(
    () =>
      studentOpenFees.reduce(
        (sum, f) => sum + Math.max(0, Number(f.amount || 0) - Number(f.amountPaid || 0)),
        0
      ),
    [studentOpenFees]
  );

  const numericReceiptAmount = parseFloat(receiptAmount) || 0;

  const totalAllocated = useMemo(() => {
    return studentOpenFees.reduce((sum, f) => {
      if (!f.id) return sum;
      const v = parseFloat(allocationsMap[f.id] || '0');
      return sum + (isNaN(v) || v < 0 ? 0 : v);
    }, 0);
  }, [studentOpenFees, allocationsMap]);

  const remainingToAllocate = Number((numericReceiptAmount - totalAllocated).toFixed(2));

  // KPI metrics
  const kpis = useMemo(() => {
    const totalBilled = fees.reduce((s, f) => s + Number(f.amount || 0), 0);
    const totalCollected = fees.reduce((s, f) => s + Number(f.amountPaid || 0), 0);
    const pendingReceivables = Math.max(0, totalBilled - totalCollected);
    const receiptsTotal = receipts.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
    return {
      totalBilled,
      totalCollected,
      pendingReceivables,
      receiptsCount: receipts.length,
      receiptsTotal
    };
  }, [fees, receipts]);

  // Filtered Receipts Register
  const filteredReceipts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return receipts.filter(r => {
      const isCash = (r.paymentMode || '').toLowerCase().includes('cash');
      if (modeFilter === 'CASH' && !isCash) return false;
      if (modeFilter === 'BANK' && isCash) return false;
      if (!q) return true;
      const inAlloc = (r.allocations || []).some(a =>
        a.feeType.toLowerCase().includes(q)
      );
      return (
        r.receiptNumber.toLowerCase().includes(q) ||
        r.studentName.toLowerCase().includes(q) ||
        (r.referenceNumber && r.referenceNumber.toLowerCase().includes(q)) ||
        (r.notes && r.notes.toLowerCase().includes(q)) ||
        inAlloc
      );
    });
  }, [receipts, searchQuery, modeFilter]);

  const handleStudentChange = (studentId: string) => {
    setSelectedStudentId(studentId);
    setAllocationsMap({});
    const open = fees
      .filter(f => f.studentId === studentId && Number(f.amount || 0) - Number(f.amountPaid || 0) > 0.01)
      .reduce((sum, f) => sum + (Number(f.amount || 0) - Number(f.amountPaid || 0)), 0);
    if (open > 0) {
      setReceiptAmount(String(open));
    } else {
      setReceiptAmount('');
    }
  };

  const handleAutoAllocateFIFO = () => {
    let available = parseFloat(receiptAmount) || 0;
    if (available <= 0) {
      // If user hasn't typed amount yet, fill total pending
      available = totalStudentPending;
      setReceiptAmount(String(totalStudentPending));
    }
    const nextMap: Record<string, string> = {};
    for (const f of studentOpenFees) {
      if (!f.id) continue;
      const due = Math.max(0, Number(f.amount || 0) - Number(f.amountPaid || 0));
      if (available <= 0) {
        nextMap[f.id] = '';
      } else {
        const alloc = Math.min(due, available);
        nextMap[f.id] = String(Number(alloc.toFixed(2)));
        available = Number((available - alloc).toFixed(2));
      }
    }
    setAllocationsMap(nextMap);
  };

  const handleFillSingleFee = (fee: Fee) => {
    if (!fee.id) return;
    const due = Math.max(0, Number(fee.amount || 0) - Number(fee.amountPaid || 0));
    const currentThis = parseFloat(allocationsMap[fee.id] || '0') || 0;
    const otherAllocated = totalAllocated - currentThis;
    const nextMap = { ...allocationsMap, [fee.id]: String(due) };
    setAllocationsMap(nextMap);
    const newTotal = Number((otherAllocated + due).toFixed(2));
    if (numericReceiptAmount < newTotal) {
      setReceiptAmount(String(newTotal));
    }
  };

  const handleAllocationInputChange = (fee: Fee, val: string) => {
    if (!fee.id) return;
    if (val === '') {
      setAllocationsMap(prev => ({ ...prev, [fee.id!]: '' }));
      return;
    }
    const num = parseFloat(val);
    const due = Math.max(0, Number(fee.amount || 0) - Number(fee.amountPaid || 0));
    if (!isNaN(num) && num > due) {
      setAllocationsMap(prev => ({ ...prev, [fee.id!]: String(due) }));
      return;
    }
    setAllocationsMap(prev => ({ ...prev, [fee.id!]: val }));
  };

  const resetForm = () => {
    setSelectedStudentId('');
    setReceiptNumber(generateNextReceiptNumber());
    setReceiptDate(format(new Date(), 'yyyy-MM-dd'));
    setReceiptAmount('');
    setPaymentMode('Bank Transfer');
    setReferenceNumber('');
    setNotes('');
    setAllocationsMap({});
  };

  const handleSaveReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudentId) {
      onToast('error', 'Please select a student.');
      return;
    }
    if (numericReceiptAmount <= 0) {
      onToast('error', 'Please enter a valid receipt amount greater than ₹0.');
      return;
    }

    const allocations: FeeReceiptAllocation[] = [];
    for (const f of studentOpenFees) {
      if (!f.id) continue;
      const allocAmt = parseFloat(allocationsMap[f.id] || '0');
      if (allocAmt > 0) {
        const due = Math.max(0, Number(f.amount || 0) - Number(f.amountPaid || 0));
        if (allocAmt > due + 0.01) {
          onToast('error', `Allocated amount for "${f.customTypeName || f.type}" exceeds balance due (${formatINR(due)}).`);
          return;
        }
        allocations.push({
          feeId: f.id,
          feeType: f.customTypeName || f.type || 'Fee',
          feeDueDate: f.dueDate,
          feeTotalAmount: Number(f.amount || 0),
          allocatedAmount: Number(allocAmt.toFixed(2))
        });
      }
    }

    if (allocations.length === 0) {
      onToast('error', 'Allocate the receipt to at least one assigned fee before saving.');
      return;
    }

    const allocSum = allocations.reduce((s, a) => s + a.allocatedAmount, 0);
    if (allocSum > numericReceiptAmount + 0.01) {
      onToast('error', `Total allocated (${formatINR(allocSum)}) cannot exceed receipt amount (${formatINR(numericReceiptAmount)}).`);
      return;
    }

    const student = students.find(s => s.id === selectedStudentId);
    const studentName = student?.name || studentOpenFees[0]?.studentName || 'Student';

    setIsSubmitting(true);
    try {
      await addFeeReceipt({
        receiptNumber: receiptNumber.trim() || generateNextReceiptNumber(),
        receiptDate,
        studentId: selectedStudentId,
        studentName,
        totalAmount: numericReceiptAmount,
        allocatedTotal: allocSum,
        paymentMode,
        referenceNumber: referenceNumber.trim() || undefined,
        notes: notes.trim() || undefined,
        allocations
      });

      onToast(
        'success',
        `Receipt ${receiptNumber} (${formatINR(allocSum)}) recorded and allocated to ${allocations.length} assigned fee(s) for ${studentName}.`
      );
      resetForm();
      setShowRecordPanel(false);
      onRefresh();
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to record fee receipt.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDeleteReceipt = async () => {
    if (!receiptToDelete) return;
    setIsDeleting(true);
    try {
      await deleteFeeReceipt(receiptToDelete);
      onToast(
        'success',
        `Receipt ${receiptToDelete.receiptNumber} reversed and linked assigned fees updated.`
      );
      setReceiptToDelete(null);
      onRefresh();
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to reverse receipt.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handlePrintReceipt = (rcp: FeeReceipt) => {
    const win = window.open('', '_blank', 'width=800,height=700');
    if (!win) {
      onToast('info', 'Please allow pop-ups to print the receipt voucher.');
      return;
    }
    const allocRows = (rcp.allocations || [])
      .map(
        (a, i) => `
        <tr>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:center;">${i + 1}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;font-weight:600;">${a.feeType}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;">${formatDate(a.feeDueDate)}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;font-family:monospace;">${formatINR(a.feeTotalAmount)}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;font-family:monospace;font-weight:700;color:#15803d;">${formatINR(a.allocatedAmount)}</td>
        </tr>`
      )
      .join('');

    win.document.write(`<!DOCTYPE html>
      <html>
      <head>
        <title>Fee Receipt - ${rcp.receiptNumber}</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1f2937; padding: 32px; max-width: 760px; margin: 0 auto; }
          .header { border-bottom: 2px solid #558B2F; padding-bottom: 14px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-end; }
          .org { font-size: 20px; font-weight: 800; color: #14532d; margin: 0; }
          .sub { font-size: 12px; color: #6b7280; margin-top: 2px; }
          .title { font-size: 18px; font-weight: 800; color: #111827; text-transform: uppercase; letter-spacing: 0.06em; }
          .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 14px; margin-bottom: 20px; font-size: 13px; }
          table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 20px; }
          th { background: #f3f4f6; text-align: left; padding: 9px 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #4b5563; border-bottom: 1px solid #d1d5db; }
          .total-box { display: flex; justify-content: flex-end; }
          .total-inner { width: 280px; border: 1px solid #d1d5db; border-radius: 8px; padding: 12px 14px; background: #f0fdf4; }
          .row { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; }
          .grand { font-size: 15px; font-weight: 800; color: #14532d; border-top: 1px solid #bbf7d0; padding-top: 6px; margin-bottom: 0; }
          @media print { body { padding: 12px; } }
        </style>
      </head>
      <body>
        <div class="header">
          <div>
            <h1 class="org">Little Buds Child Care Centre</h1>
            <div class="sub">Official Fee Receipt & Allocation Voucher</div>
          </div>
          <div style="text-align:right;">
            <div class="title">Receipt</div>
            <div style="font-family:monospace;font-size:13px;font-weight:700;color:#558B2F;">${rcp.receiptNumber}</div>
          </div>
        </div>
        <div class="meta">
          <div><strong>Received From:</strong> ${rcp.studentName}</div>
          <div><strong>Receipt Date:</strong> ${formatDate(rcp.receiptDate)}</div>
          <div><strong>Payment Mode:</strong> ${rcp.paymentMode}</div>
          <div><strong>Reference #:</strong> ${rcp.referenceNumber || '—'}</div>
        </div>
        <table>
          <thead>
            <tr>
              <th style="text-align:center;width:44px;">#</th>
              <th>Allocated Fee / Session</th>
              <th>Due Date</th>
              <th style="text-align:right;">Fee Amount</th>
              <th style="text-align:right;">Allocated Paid</th>
            </tr>
          </thead>
          <tbody>${allocRows}</tbody>
        </table>
        <div class="total-box">
          <div class="total-inner">
            <div class="row"><span>Total Allocated:</span><strong style="font-family:monospace;">${formatINR(rcp.allocatedTotal)}</strong></div>
            <div class="row grand"><span>Receipt Total:</span><span style="font-family:monospace;">${formatINR(rcp.totalAmount)}</span></div>
          </div>
        </div>
        ${rcp.notes ? `<p style="margin-top:18px;font-size:12px;color:#4b5563;"><strong>Remarks:</strong> ${rcp.notes}</p>` : ''}
        <div style="margin-top:42px;display:flex;justify-content:space-between;font-size:12px;color:#6b7280;">
          <div>Generated on ${formatDate(new Date())}</div>
          <div style="border-top:1px solid #9ca3af;padding-top:4px;width:180px;text-align:center;">Authorized Signatory</div>
        </div>
        <script>window.onload = function() { window.print(); };</script>
      </body>
      </html>`);
    win.document.close();
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-stone-200 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Total Assigned Fees
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-stone-900 font-mono tabular-nums">
            {formatINR(kpis.totalBilled)}
          </div>
          <p className="text-[11px] text-stone-500 mt-1">Across {fees.length} assigned fee records</p>
        </div>

        <div className="bg-white rounded-xl border border-emerald-200 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
            Total Receipts Collected
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-emerald-800 font-mono tabular-nums">
            {formatINR(kpis.totalCollected)}
          </div>
          <p className="text-[11px] text-emerald-700/80 mt-1">Allocated to student fee invoices</p>
        </div>

        <div className="bg-white rounded-xl border border-rose-200 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
            Pending Receivables
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-rose-700 font-mono tabular-nums">
            {formatINR(kpis.pendingReceivables)}
          </div>
          <p className="text-[11px] text-rose-600/90 mt-1">Unallocated assigned fee dues</p>
        </div>

        <div className="bg-white rounded-xl border border-stone-200 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Receipts Issued
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-stone-900 font-mono tabular-nums">
            {kpis.receiptsCount}
          </div>
          <p className="text-[11px] text-stone-500 mt-1">
            Receipted value: <span className="font-mono tabular-nums font-semibold">{formatINR(kpis.receiptsTotal)}</span>
          </p>
        </div>
      </div>

      {/* Action Header Bar */}
      <div className="bg-white rounded-xl border border-stone-200 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-stone-900 flex items-center gap-2">
            <FileCheck2 className="w-5 h-5 text-[#558B2F]" />
            Fee Receipts & Invoice Allocation
          </h2>
          <p className="text-xs text-stone-500 mt-0.5">
            Record incoming student payments as official receipts and allocate them across one or more assigned fees.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (!showRecordPanel) {
              setReceiptNumber(generateNextReceiptNumber());
            }
            setShowRecordPanel(!showRecordPanel);
          }}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#558B2F] hover:bg-[#436D25] text-white text-xs font-bold whitespace-nowrap shrink-0 transition-colors"
        >
          {showRecordPanel ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
          <span>{showRecordPanel ? 'Close Receipt Form' : 'Record & Allocate Receipt'}</span>
        </button>
      </div>

      {/* Record & Allocate Receipt Workspace */}
      {showRecordPanel && (
        <form
          onSubmit={handleSaveReceipt}
          className="bg-white rounded-xl border border-[#558B2F]/40 overflow-hidden"
        >
          <div className="px-5 py-3.5 bg-stone-50 border-b border-stone-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-stone-900">New Fee Receipt & Fee Allocation</h3>
              <p className="text-xs text-stone-500">
                Select a student to view all unpaid or partially paid assigned fees and allocate the receipt amount.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                resetForm();
                setShowRecordPanel(false);
              }}
              className="p-1.5 text-stone-400 hover:text-stone-700 hover:bg-stone-200/70 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 space-y-5">
            {/* Row 1: Student, Receipt #, Receipt Date */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Student *
                </label>
                <select
                  required
                  value={selectedStudentId}
                  onChange={e => handleStudentChange(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white py-2 px-3 text-sm font-medium text-stone-900 focus:border-[#558B2F] focus:ring-[#558B2F]"
                >
                  <option value="">-- Select Student --</option>
                  {students.map(s => {
                    const pending = (pendingFeesByStudent[s.id || ''] || []).reduce(
                      (sum, f) => sum + Math.max(0, Number(f.amount || 0) - Number(f.amountPaid || 0)),
                      0
                    );
                    return (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {pending > 0 ? ` — Due: ₹${pending.toLocaleString('en-IN')}` : ' (No dues)'}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Receipt Number *
                </label>
                <input
                  type="text"
                  required
                  value={receiptNumber}
                  onChange={e => setReceiptNumber(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 py-2 px-3 text-sm font-mono font-semibold text-stone-900 focus:border-[#558B2F] focus:ring-[#558B2F]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Receipt Date (DD/MM/YYYY) *
                </label>
                <input
                  type="date"
                  required
                  value={receiptDate}
                  onChange={e => setReceiptDate(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 py-2 px-3 text-sm text-stone-900 focus:border-[#558B2F] focus:ring-[#558B2F]"
                />
              </div>
            </div>

            {/* Row 2: Amount, Payment Channel, Ref #, Notes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Amount Received (₹) *
                </label>
                <input
                  type="number"
                  required
                  min="0.01"
                  step="0.01"
                  value={receiptAmount}
                  onChange={e => setReceiptAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-stone-300 py-2 px-3 text-sm font-mono tabular-nums font-bold text-stone-900 focus:border-[#558B2F] focus:ring-[#558B2F]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Payment Mode *
                </label>
                <select
                  value={paymentMode}
                  onChange={e => setPaymentMode(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white py-2 px-3 text-sm text-stone-900 focus:border-[#558B2F] focus:ring-[#558B2F]"
                >
                  {PAYMENT_MODES.map(mode => (
                    <option key={mode} value={mode}>
                      {mode}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  UTR / Cheque / Ref #
                </label>
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={e => setReferenceNumber(e.target.value)}
                  placeholder="Optional reference"
                  className="w-full rounded-lg border border-stone-300 py-2 px-3 text-sm font-mono text-stone-900 focus:border-[#558B2F] focus:ring-[#558B2F]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Remarks / Notes
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="e.g. Received from parent via GPay"
                  className="w-full rounded-lg border border-stone-300 py-2 px-3 text-sm text-stone-900 focus:border-[#558B2F] focus:ring-[#558B2F]"
                />
              </div>
            </div>

            {/* Step 3: Fee Allocation Grid */}
            <div className="border border-stone-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-stone-50 border-b border-stone-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-stone-800">
                    Allocate Receipt Against Assigned Fees
                  </span>
                  {selectedStudentId && (
                    <span className="ml-2 text-xs text-stone-500">
                      ({studentOpenFees.length} open fee{studentOpenFees.length === 1 ? '' : 's'} • Total Pending:{' '}
                      <strong className="font-mono tabular-nums text-rose-700">
                        {formatINR(totalStudentPending)}
                      </strong>
                      )
                    </span>
                  )}
                </div>

                {selectedStudentId && studentOpenFees.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAutoAllocateFIFO}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold text-[#365314] bg-lime-100 hover:bg-lime-200 border border-lime-300 transition-colors"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      Auto-Allocate (Oldest First)
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllocationsMap({})}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-stone-600 bg-white hover:bg-stone-100 border border-stone-300 transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Clear
                    </button>
                  </div>
                )}
              </div>

              {!selectedStudentId ? (
                <div className="p-8 text-center text-xs text-stone-500">
                  Select a student above to view and allocate against their assigned fees.
                </div>
              ) : studentOpenFees.length === 0 ? (
                <div className="p-8 text-center text-xs text-emerald-700 font-medium">
                  All assigned fees for this student are fully paid. No pending balances to allocate.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-stone-50/70 border-b border-stone-200 text-[11px] font-bold uppercase tracking-wider text-stone-600">
                        <th className="py-2.5 px-4">Assigned Fee / Session</th>
                        <th className="py-2.5 px-3">Due Date</th>
                        <th className="py-2.5 px-3 text-right">Billed (₹)</th>
                        <th className="py-2.5 px-3 text-right">Already Paid (₹)</th>
                        <th className="py-2.5 px-3 text-right">Balance Due (₹)</th>
                        <th className="py-2.5 px-4 text-right w-48">Allocate Now (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 text-xs">
                      {studentOpenFees.map(fee => {
                        const due = Math.max(0, Number(fee.amount || 0) - Number(fee.amountPaid || 0));
                        const allocVal = fee.id ? allocationsMap[fee.id] || '' : '';
                        const allocNum = parseFloat(allocVal) || 0;
                        return (
                          <tr
                            key={fee.id}
                            className={allocNum > 0 ? 'bg-emerald-50/40' : 'hover:bg-stone-50/70'}
                          >
                            <td className="py-2.5 px-4">
                              <div className="font-semibold text-stone-900">
                                {fee.customTypeName || fee.type}
                              </div>
                              {fee.notes && (
                                <div className="text-[11px] text-stone-500 truncate max-w-[260px]">
                                  {fee.notes}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-stone-600 font-mono tabular-nums">
                              {formatDate(fee.dueDate)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800">
                              {formatINR(fee.amount)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                              {formatINR(fee.amountPaid || 0)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-rose-700">
                              {formatINR(due)}
                            </td>
                            <td className="py-2.5 px-4 text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <input
                                  type="number"
                                  min="0"
                                  max={due}
                                  step="0.01"
                                  value={allocVal}
                                  onChange={e => handleAllocationInputChange(fee, e.target.value)}
                                  placeholder="0.00"
                                  className="w-28 text-right rounded-lg border border-stone-300 py-1.5 px-2.5 text-xs font-mono tabular-nums font-bold text-stone-900 bg-white focus:border-[#558B2F] focus:ring-[#558B2F]"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleFillSingleFee(fee)}
                                  className="px-2 py-1.5 text-[11px] font-bold text-[#365314] bg-stone-100 hover:bg-lime-100 border border-stone-200 rounded-lg whitespace-nowrap"
                                  title="Allocate full balance due"
                                >
                                  Full
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Live Allocation Reconciliation Footer */}
              {selectedStudentId && studentOpenFees.length > 0 && (
                <div className="px-4 py-3 bg-stone-50 border-t border-stone-200 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div className="flex flex-wrap items-center gap-5">
                    <div>
                      <span className="text-stone-500">Receipt Amount: </span>
                      <span className="font-mono tabular-nums font-bold text-stone-900">
                        {formatINR(numericReceiptAmount)}
                      </span>
                    </div>
                    <div>
                      <span className="text-stone-500">Allocated to Fees: </span>
                      <span className="font-mono tabular-nums font-bold text-emerald-700">
                        {formatINR(totalAllocated)}
                      </span>
                    </div>
                    <div>
                      <span className="text-stone-500">Unallocated Balance: </span>
                      <span
                        className={`font-mono tabular-nums font-bold ${
                          remainingToAllocate < -0.01
                            ? 'text-rose-700'
                            : remainingToAllocate > 0.01
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        {formatINR(remainingToAllocate)}
                      </span>
                    </div>
                  </div>

                  {remainingToAllocate < -0.01 && (
                    <span className="text-rose-700 font-semibold">
                      Allocated sum exceeds Receipt Amount.
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Submit Actions */}
            <div className="flex items-center justify-end gap-3 pt-2 border-t border-stone-200">
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setShowRecordPanel(false);
                }}
                className="px-4 py-2 rounded-lg border border-stone-300 bg-white text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  isSubmitting ||
                  !selectedStudentId ||
                  totalAllocated <= 0 ||
                  remainingToAllocate < -0.01
                }
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-[#558B2F] hover:bg-[#436D25] text-white text-xs font-bold disabled:opacity-50 transition-colors"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {isSubmitting
                    ? 'Saving Receipt...'
                    : `Save Receipt & Allocate ${formatINR(totalAllocated)}`}
                </span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search & Filter Bar for Receipts Register */}
      <div className="bg-white p-3.5 rounded-xl border border-stone-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search receipt #, student, fee name, ref #..."
            className="w-full pl-9 pr-3 py-2 border border-stone-300 rounded-lg text-xs text-stone-900 focus:border-[#558B2F] focus:ring-[#558B2F]"
          />
        </div>

        <div className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-0.5 self-start sm:self-auto">
          {(['ALL', 'BANK', 'CASH'] as const).map(mode => (
            <button
              key={mode}
              type="button"
              onClick={() => setModeFilter(mode)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                modeFilter === mode
                  ? 'bg-white text-stone-900 border border-stone-200'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {mode === 'ALL' ? 'All Modes' : mode === 'BANK' ? 'Bank / UPI' : 'Cash'}
            </button>
          ))}
        </div>
      </div>

      {/* Receipts Register Table */}
      <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-stone-50 border-b border-stone-200 text-[11px] font-bold uppercase tracking-wider text-stone-600">
                <th className="py-3 px-4">Receipt # & Date</th>
                <th className="py-3 px-4">Student</th>
                <th className="py-3 px-4">Allocated Assigned Fees</th>
                <th className="py-3 px-4">Payment Channel</th>
                <th className="py-3 px-4 text-right">Amount (₹)</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-xs">
              {filteredReceipts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-stone-500">
                    <div className="flex flex-col items-center gap-2">
                      <Receipt className="w-7 h-7 text-stone-300" />
                      <p className="font-medium text-stone-600">No fee receipts recorded yet.</p>
                      <p className="text-[11px] text-stone-400">
                        Record incoming student payments and allocate them against assigned fees instead of marking paid directly.
                      </p>
                      <button
                        type="button"
                        onClick={() => setShowRecordPanel(true)}
                        className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#558B2F] text-white text-xs font-bold hover:bg-[#436D25]"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Record First Receipt
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredReceipts.map(rcp => {
                  const isCash = (rcp.paymentMode || '').toLowerCase().includes('cash');
                  return (
                    <tr key={rcp.id} className="hover:bg-stone-50/70 transition-colors">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono font-bold text-stone-900">{rcp.receiptNumber}</div>
                        <div className="text-[11px] text-stone-500 font-mono tabular-nums">
                          {formatDate(rcp.receiptDate)}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-semibold text-stone-900 whitespace-nowrap">
                        {rcp.studentName}
                      </td>
                      <td className="py-3 px-4">
                        <div className="space-y-1">
                          {(rcp.allocations || []).map((alloc, idx) => (
                            <div
                              key={`${rcp.id}-${alloc.feeId}-${idx}`}
                              className="flex items-center justify-between gap-3 text-[11px] text-stone-700 max-w-sm"
                            >
                              <span className="truncate font-medium">
                                {alloc.feeType}{' '}
                                <span className="text-stone-400">({formatDate(alloc.feeDueDate)})</span>
                              </span>
                              <span className="font-mono tabular-nums font-bold text-emerald-700 shrink-0">
                                {formatINR(alloc.allocatedAmount)}
                              </span>
                            </div>
                          ))}
                        </div>
                        {rcp.notes && (
                          <div className="text-[11px] text-stone-400 mt-1 truncate max-w-sm">
                            Note: {rcp.notes}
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
                          <span>{rcp.paymentMode}</span>
                        </div>
                        {rcp.referenceNumber && (
                          <div className="text-[11px] text-stone-400 font-mono mt-0.5">
                            Ref: {rcp.referenceNumber}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap font-mono tabular-nums font-extrabold text-emerald-700">
                        {formatINR(rcp.totalAmount)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handlePrintReceipt(rcp)}
                            className="p-1.5 text-stone-500 hover:text-stone-900 hover:bg-stone-100 rounded-lg transition-colors"
                            title="Print Receipt Voucher"
                          >
                            <Printer className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setReceiptToDelete(rcp)}
                            className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors"
                            title="Reverse & Delete Receipt"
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

      {/* Reverse & Delete Receipt Confirmation Modal */}
      {receiptToDelete && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-md w-full border border-stone-200 p-6 space-y-4">
            <div className="flex items-center gap-3 text-rose-700">
              <div className="p-2 bg-rose-50 rounded-lg">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-base text-stone-900">Reverse & Delete Receipt?</h3>
            </div>
            <p className="text-xs text-stone-600 leading-relaxed">
              Deleting receipt <strong className="font-mono">{receiptToDelete.receiptNumber}</strong> (
              <strong className="font-mono">{formatINR(receiptToDelete.totalAmount)}</strong> for{' '}
              <strong>{receiptToDelete.studentName}</strong>) will automatically deduct the allocated
              amounts from its linked assigned fees and revert their status to Pending / Partially Paid.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-stone-100">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setReceiptToDelete(null)}
                className="px-3.5 py-2 rounded-lg border border-stone-300 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDeleteReceipt}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {isDeleting ? 'Reversing...' : 'Reverse & Delete Receipt'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
