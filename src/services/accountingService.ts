import { collection, doc, getDocs, setDoc, updateDoc, addDoc, deleteDoc, query, orderBy, where } from 'firebase/firestore';
import { db } from '../firebase';
import { StaffSalary, SalaryPaymentRecord, AccruedExpense, AccrualSettlementRecord, CustomCategory, FinanceTransaction } from '../types';
import { logActivity, removeUndefinedFields, addTransaction, deleteTransaction, updateTransaction } from './api';
import { resolveAccrualLiabilityCode } from './ledgerService';

const STORAGE_SALARIES_KEY = 'little_buds_staff_salaries_v1';
const STORAGE_ACCRUALS_KEY = 'little_buds_accruals_v1';
const STORAGE_CATEGORIES_KEY = 'little_buds_custom_categories_v1';

// -------------------------------------------------------------
// 1. STAFF SALARY MANAGEMENT
// -------------------------------------------------------------

export const getStaffSalaries = async (): Promise<StaffSalary[]> => {
  try {
    const q = query(collection(db, 'staffSalaries'), orderBy('salaryMonth', 'desc'));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as StaffSalary));
      localStorage.setItem(STORAGE_SALARIES_KEY, JSON.stringify(items));
      return items;
    }
  } catch (error) {
    console.warn('Firestore staffSalaries fetch fallback:', error);
  }

  try {
    const cached = localStorage.getItem(STORAGE_SALARIES_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // fallback
  }

  return [];
};

export const addStaffSalary = async (
  salaryData: Omit<StaffSalary, 'id' | 'createdAt' | 'updatedAt' | 'balanceDue' | 'status'>
): Promise<{ salaryId: string; accrualTransactionId?: string; transactionId?: string }> => {
  const total = Number(salaryData.totalSalary) || 0;
  const paid = Number(salaryData.amountPaid) || 0;
  if (total <= 0) throw new Error('Scheduled salary amount must be greater than zero');

  let balanceDue = 0;
  let advanceAmount = Number(salaryData.advanceAmount) || 0;

  let status: StaffSalary['status'] = 'Pending';
  if (paid === 0) {
    status = 'Pending';
    balanceDue = total;
  } else if (paid < total) {
    status = 'Partially Paid';
    balanceDue = total - paid;
  } else if (paid > total) {
    status = 'Advance';
    advanceAmount = paid - total;
    balanceDue = 0;
  } else {
    status = 'Paid';
    balanceDue = 0;
  }

  const todayStr = new Date().toISOString().split('T')[0];
  const accrualDate = salaryData.accrualDate || salaryData.paymentDate || todayStr;
  const expenseAccountCode = salaryData.ledgerAccountCode || '5010';
  const liabilityAccountCode = salaryData.liabilityAccountCode || '2030';

  let accrualTransactionId: string | undefined;
  let transactionId: string | undefined;

  // STEP 1: ACCRUAL ENTRY — Debit 5010 (Staff Salaries Expense - hits P&L), Credit 2030 (Accrued Staff Salaries Liability)
  // ZERO cash/bank outflow on accrual!
  try {
    const accrualTxPayload: Omit<FinanceTransaction, 'id'> = {
      date: accrualDate,
      type: 'Expense',
      purchaseType: 'SalaryAccrual',
      category: 'Salaries',
      amount: total,
      paymentMode: 'Salary Accrual (Unpaid)',
      description:
        salaryData.description?.trim() ||
        `Salary Accrued: ${salaryData.staffName}${salaryData.designation ? ` (${salaryData.designation})` : ''} for ${salaryData.salaryMonth}`,
      ledgerAccountCode: expenseAccountCode,
      contraAccountCode: liabilityAccountCode,
      salaryDetails: {
        staffName: salaryData.staffName,
        designation: salaryData.designation,
        salaryMonth: salaryData.salaryMonth,
        totalSalary: total,
        amountPaid: paid,
        balanceDue,
        advanceAmount,
        isPartial: balanceDue > 0
      }
    };
    accrualTransactionId = await addTransaction(accrualTxPayload);
  } catch (txErr) {
    console.warn('Failed to auto-add salary accrual transaction:', txErr);
  }

  // STEP 2: OPTIONAL IMMEDIATE PAYMENT — Debit 2030 (Accrued Staff Salaries), Credit Bank 1010 / Cash 1020
  // Marked as purchaseType: 'SalarySettlement' so P&L is NOT double-counted!
  if (paid > 0) {
    try {
      const payMode = salaryData.paymentMode || 'Bank Transfer / NEFT / IMPS';
      const settleTxPayload: Omit<FinanceTransaction, 'id'> = {
        date: salaryData.paymentDate || accrualDate,
        type: 'Expense',
        purchaseType: 'SalarySettlement',
        category: 'Salary Payment Settlement',
        amount: paid,
        paymentMode: payMode,
        description:
          `Salary Payment: ${salaryData.staffName} (${salaryData.salaryMonth}) - ${
            status === 'Partially Paid'
              ? `Partial Payout (₹${paid.toLocaleString('en-IN')}) of ₹${total.toLocaleString('en-IN')}`
              : status === 'Advance'
              ? `Advance Payout of ₹${paid.toLocaleString('en-IN')}`
              : 'Full Settlement'
          }`,
        ledgerAccountCode: liabilityAccountCode,
        contraAccountCode: payMode.toLowerCase().includes('cash') ? '1020' : '1010',
        salaryDetails: {
          staffName: salaryData.staffName,
          designation: salaryData.designation,
          salaryMonth: salaryData.salaryMonth,
          totalSalary: total,
          amountPaid: paid,
          balanceDue,
          advanceAmount,
          isPartial: balanceDue > 0
        }
      };
      transactionId = await addTransaction(settleTxPayload);
    } catch (txErr) {
      console.warn('Failed to auto-add initial salary settlement transaction:', txErr);
    }
  }

  const initialPaymentHistory: SalaryPaymentRecord[] = paid > 0 ? [{
    id: `pay-${Date.now()}`,
    staffName: salaryData.staffName,
    salaryMonth: salaryData.salaryMonth,
    amount: paid,
    paymentDate: salaryData.paymentDate || accrualDate,
    paymentMode: salaryData.paymentMode || 'Bank Transfer / NEFT / IMPS',
    description: `Initial ${status === 'Partially Paid' ? 'partial' : status === 'Advance' ? 'advance' : 'full'} salary payment`,
    transactionId,
    createdAt: new Date().toISOString()
  }] : [];

  const payload: Omit<StaffSalary, 'id'> = removeUndefinedFields({
    ...salaryData,
    accrualDate,
    entryMode: 'Accrual',
    totalSalary: total,
    amountPaid: paid,
    balanceDue,
    advanceAmount,
    status,
    ledgerAccountCode: expenseAccountCode,
    liabilityAccountCode,
    accrualTransactionId,
    transactionId,
    paymentDate: paid > 0 ? (salaryData.paymentDate || accrualDate) : undefined,
    paymentMode: paid > 0 ? (salaryData.paymentMode || 'Bank Transfer / NEFT / IMPS') : undefined,
    paymentHistory: initialPaymentHistory,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  let salaryId = `sal-${Date.now()}`;
  try {
    const docRef = await addDoc(collection(db, 'staffSalaries'), payload);
    salaryId = docRef.id;
  } catch (error) {
    console.warn('Firestore addStaffSalary fallback to local:', error);
  }

  const existing = await getStaffSalaries();
  const updated = [{ id: salaryId, ...payload }, ...existing.filter(s => s.id !== salaryId)];
  localStorage.setItem(STORAGE_SALARIES_KEY, JSON.stringify(updated));

  await logActivity(
    'Accrued Staff Salary',
    `Accrued salary of ₹${total} for ${salaryData.staffName} (${salaryData.salaryMonth}) [Paid: ₹${paid}, Liability Due: ₹${balanceDue}]`
  );
  return { salaryId, accrualTransactionId, transactionId };
};

export const recordSalaryPayment = async (
  salaryId: string,
  payment: {
    amount: number;
    paymentDate: string;
    paymentMode: string;
    referenceNumber?: string;
    description?: string;
  }
): Promise<{ paymentId: string; transactionId?: string }> => {
  const existing = await getStaffSalaries();
  const target = existing.find(s => s.id === salaryId);
  if (!target) throw new Error('Staff salary record not found');

  const paymentAmount = Number(payment.amount);
  if (paymentAmount <= 0) throw new Error('Payment amount must be greater than zero');

  const newAmountPaid = (target.amountPaid || 0) + paymentAmount;
  let newBalanceDue = 0;
  let newAdvance = target.advanceAmount || 0;

  let newStatus: StaffSalary['status'] = 'Paid';
  if (newAmountPaid >= target.totalSalary) {
    newBalanceDue = 0;
    if (newAmountPaid > target.totalSalary) {
      newAdvance = newAmountPaid - target.totalSalary;
      newStatus = 'Advance';
    } else {
      newStatus = 'Paid';
    }
  } else {
    newBalanceDue = target.totalSalary - newAmountPaid;
    newStatus = 'Partially Paid';
  }

  // Use SalarySettlement for accrual-mode salary records so P&L is NOT double-counted!
  // Fallback to legacy 'Salary' only for older records created prior to SalaryAccrual support.
  const isAccrualTracked = Boolean(target.accrualTransactionId || target.entryMode === 'Accrual');
  const liabilityCode = target.liabilityAccountCode || '2030';

  let transactionId: string | undefined;
  try {
    const txPayload: Omit<FinanceTransaction, 'id'> = {
      date: payment.paymentDate,
      type: 'Expense',
      purchaseType: isAccrualTracked ? 'SalarySettlement' : 'Salary',
      category: isAccrualTracked ? 'Salary Payment Settlement' : 'Salaries',
      amount: paymentAmount,
      paymentMode: payment.paymentMode,
      description:
        payment.description?.trim() ||
        `Salary Payment for ${target.staffName} (${target.salaryMonth}) [Paid: ₹${paymentAmount.toLocaleString('en-IN')}, Remaining: ₹${newBalanceDue.toLocaleString('en-IN')}]${
          payment.referenceNumber ? ` [Ref: ${payment.referenceNumber}]` : ''
        }`,
      ledgerAccountCode: isAccrualTracked ? liabilityCode : (target.ledgerAccountCode || '5010'),
      contraAccountCode: payment.paymentMode?.toLowerCase().includes('cash') ? '1020' : '1010',
      salaryDetails: {
        staffName: target.staffName,
        designation: target.designation,
        salaryMonth: target.salaryMonth,
        totalSalary: target.totalSalary,
        amountPaid: newAmountPaid,
        balanceDue: newBalanceDue,
        advanceAmount: newAdvance,
        isPartial: newBalanceDue > 0
      }
    };
    transactionId = await addTransaction(txPayload);
  } catch (err) {
    console.warn('Failed to record salary payment transaction:', err);
  }

  const paymentRecord: SalaryPaymentRecord = {
    id: `pay-${Date.now()}`,
    salaryId,
    staffName: target.staffName,
    salaryMonth: target.salaryMonth,
    amount: paymentAmount,
    paymentDate: payment.paymentDate,
    paymentMode: payment.paymentMode,
    referenceNumber: payment.referenceNumber,
    description: payment.description,
    transactionId,
    createdAt: new Date().toISOString()
  };

  const updatedHistory = [...(target.paymentHistory || []), paymentRecord];

  const updateData: Partial<StaffSalary> = removeUndefinedFields({
    amountPaid: newAmountPaid,
    balanceDue: newBalanceDue,
    advanceAmount: newAdvance,
    status: newStatus,
    paymentDate: payment.paymentDate,
    paymentMode: payment.paymentMode,
    paymentHistory: updatedHistory,
    updatedAt: new Date().toISOString()
  });

  try {
    if (!salaryId.startsWith('sal-')) {
      await updateDoc(doc(db, 'staffSalaries', salaryId), updateData);
    }
  } catch (error) {
    console.warn('Firestore recordSalaryPayment fallback:', error);
  }

  const updatedList = existing.map(s => s.id === salaryId ? { ...s, ...updateData } : s);
  localStorage.setItem(STORAGE_SALARIES_KEY, JSON.stringify(updatedList));

  await logActivity('Staff Salary Payment', `Recorded salary payment of ₹${paymentAmount} for ${target.staffName} (${target.salaryMonth}) via ${payment.paymentMode}`);
  return { paymentId: paymentRecord.id!, transactionId };
};

export const deleteStaffSalary = async (salaryId: string): Promise<void> => {
  const existing = await getStaffSalaries();
  const target = existing.find(s => s.id === salaryId);

  try {
    if (!salaryId.startsWith('sal-')) {
      await deleteDoc(doc(db, 'staffSalaries', salaryId));
    }
  } catch (err) {
    console.warn('Firestore deleteStaffSalary error:', err);
  }

  // Delete all linked accounting transactions (accrual + initial + installment settlements)
  const linkedTxIds = new Set<string>();
  if (target?.accrualTransactionId) linkedTxIds.add(target.accrualTransactionId);
  if (target?.transactionId) linkedTxIds.add(target.transactionId);
  (target?.paymentHistory || []).forEach(p => {
    if (p.transactionId) linkedTxIds.add(p.transactionId);
  });

  for (const txId of linkedTxIds) {
    try {
      await deleteTransaction(txId);
    } catch (e) {
      console.warn(`Failed to delete linked salary transaction ${txId}:`, e);
    }
  }

  const updated = existing.filter(s => s.id !== salaryId);
  localStorage.setItem(STORAGE_SALARIES_KEY, JSON.stringify(updated));
  await logActivity('Deleted Staff Salary', `Deleted salary accrual & payment record for ${target?.staffName || salaryId}`);
};

// -------------------------------------------------------------
// 2. PURCHASE & PAYMENT / ACCRUED PAYABLE MANAGEMENT
// -------------------------------------------------------------

export const getAccruedExpenses = async (): Promise<AccruedExpense[]> => {
  try {
    const q = query(collection(db, 'accruals'), orderBy('incurredDate', 'desc'));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as AccruedExpense));
      localStorage.setItem(STORAGE_ACCRUALS_KEY, JSON.stringify(items));
      return items;
    }
  } catch (error) {
    console.warn('Firestore accruals fetch fallback:', error);
  }

  try {
    const cached = localStorage.getItem(STORAGE_ACCRUALS_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // fallback
  }

  return [];
};

export const addAccruedExpense = async (
  accrualData: Omit<AccruedExpense, 'id' | 'createdAt' | 'updatedAt' | 'amountPaid' | 'balanceDue' | 'status'>
): Promise<{ accrualId: string; transactionId?: string }> => {
  const amount = Number(accrualData.amount) || 0;
  if (amount <= 0) throw new Error('Purchase / bill amount must be greater than zero');

  const isImmediatePaid = accrualData.purchaseMode === 'Immediate';
  const purchaseDate = accrualData.incurredDate || new Date().toISOString().split('T')[0];
  const immediatePayMode = accrualData.paymentMode || 'Bank Transfer / NEFT / IMPS';

  let transactionId: string | undefined;

  if (isImmediatePaid) {
    // Immediate Paid Purchase: Debit Expense (5xxx), Credit Bank (1010) / Cash (1020)
    try {
      const txPayload: Omit<FinanceTransaction, 'id'> = {
        date: purchaseDate,
        type: 'Expense',
        purchaseType: 'Expense',
        category: accrualData.category || 'Other Operational Expense',
        amount,
        paymentMode: immediatePayMode,
        description:
          accrualData.description?.trim() ||
          `Purchase Paid: ${accrualData.category} from ${accrualData.vendorOrRecipient}${accrualData.invoiceNumber ? ` (Bill #${accrualData.invoiceNumber})` : ''}`,
        ledgerAccountCode: accrualData.expenseAccountCode || '5040',
        contraAccountCode: immediatePayMode.toLowerCase().includes('cash') ? '1020' : '1010',
        accrualDetails: {
          vendorOrRecipient: accrualData.vendorOrRecipient,
          incurredDate: purchaseDate,
          dueDate: accrualData.dueDate || purchaseDate,
          isSettlement: false,
          originalAccrualAmount: amount,
          remainingBalance: 0,
          invoiceNumber: accrualData.invoiceNumber
        }
      };
      transactionId = await addTransaction(txPayload);
    } catch (err) {
      console.warn('Failed to add immediate purchase transaction:', err);
    }
  } else {
    // Credit Purchase / Accrual Entry: Debit Expense (5xxx), Credit Current Liability (2010/2030/2040) — ZERO immediate cash outflow
    const resolvedLiabilityCode = resolveAccrualLiabilityCode({
      liabilityAccountCode: accrualData.liabilityAccountCode,
      category: accrualData.category,
      expenseAccountCode: accrualData.expenseAccountCode
    });
    try {
      const txPayload: Omit<FinanceTransaction, 'id'> = {
        date: purchaseDate,
        type: 'Expense',
        purchaseType: 'Accrual',
        category: accrualData.category || 'Accrued Expenses',
        amount,
        paymentMode: 'Accrual / Accounts Payable (Unpaid)',
        description:
          accrualData.description?.trim() ||
          `Purchase Bill (Payable): ${accrualData.category} from ${accrualData.vendorOrRecipient}${accrualData.invoiceNumber ? ` (Bill #${accrualData.invoiceNumber})` : ''} (Due: ${accrualData.dueDate})`,
        ledgerAccountCode: accrualData.expenseAccountCode || '5020',
        contraAccountCode: resolvedLiabilityCode,
        accrualDetails: {
          vendorOrRecipient: accrualData.vendorOrRecipient,
          incurredDate: purchaseDate,
          dueDate: accrualData.dueDate,
          isSettlement: false,
          originalAccrualAmount: amount,
          remainingBalance: amount,
          invoiceNumber: accrualData.invoiceNumber
        }
      };
      transactionId = await addTransaction(txPayload);
    } catch (err) {
      console.warn('Failed to add accrual accounting transaction:', err);
    }
  }

  const initialSettlements: AccrualSettlementRecord[] = isImmediatePaid
    ? [{
        id: `set-${Date.now()}`,
        accrualId: 'immediate',
        vendorOrRecipient: accrualData.vendorOrRecipient,
        category: accrualData.category,
        amount,
        paymentDate: purchaseDate,
        paymentMode: immediatePayMode,
        referenceNumber: accrualData.referenceNumber,
        description: accrualData.description?.trim() || 'Paid at time of purchase',
        transactionId,
        createdAt: new Date().toISOString()
      }]
    : [];

  const finalLiabilityCode = resolveAccrualLiabilityCode({
    liabilityAccountCode: accrualData.liabilityAccountCode,
    category: accrualData.category,
    expenseAccountCode: accrualData.expenseAccountCode
  });

  const payload: Omit<AccruedExpense, 'id'> = removeUndefinedFields({
    ...accrualData,
    liabilityAccountCode: finalLiabilityCode,
    purchaseMode: isImmediatePaid ? 'Immediate' : 'Credit',
    amount,
    amountPaid: isImmediatePaid ? amount : 0,
    balanceDue: isImmediatePaid ? 0 : amount,
    status: isImmediatePaid ? 'Settled' : 'Pending',
    transactionId,
    settlementHistory: initialSettlements,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  let accrualId = `acc-${Date.now()}`;
  try {
    const docRef = await addDoc(collection(db, 'accruals'), payload);
    accrualId = docRef.id;
  } catch (error) {
    console.warn('Firestore addAccruedExpense fallback to local:', error);
  }

  const existing = await getAccruedExpenses();
  const updated = [{ id: accrualId, ...payload }, ...existing.filter(a => a.id !== accrualId)];
  localStorage.setItem(STORAGE_ACCRUALS_KEY, JSON.stringify(updated));

  await logActivity(
    isImmediatePaid ? 'Recorded Direct Purchase' : 'Recorded Credit Purchase / Bill',
    `Recorded ${isImmediatePaid ? 'paid purchase' : 'payable purchase bill'} of ₹${amount} for ${accrualData.category} from ${accrualData.vendorOrRecipient}`
  );
  return { accrualId, transactionId };
};

export const settleAccrual = async (
  accrualId: string,
  settlement: {
    amount: number;
    paymentDate: string;
    paymentMode: string;
    referenceNumber?: string;
    description?: string;
  }
): Promise<{ settlementId: string; transactionId?: string }> => {
  const existing = await getAccruedExpenses();
  const target = existing.find(a => a.id === accrualId);
  if (!target) throw new Error('Purchase / Payable record not found');

  const paymentAmount = Number(settlement.amount);
  if (paymentAmount <= 0) throw new Error('Payment amount must be greater than zero');

  const newAmountPaid = (target.amountPaid || 0) + paymentAmount;
  const newBalanceDue = Math.max(0, Number((target.amount - newAmountPaid).toFixed(2)));
  const newStatus: AccruedExpense['status'] = newBalanceDue <= 0.01 ? 'Settled' : 'Partially Paid';

  let transactionId: string | undefined;

  // Purchase Payment / Accrual Settlement:
  // Debit Current Liability (2010/2030/2040) to reduce liability
  // Credit Bank/Cash (1010/1020) for actual cash outflow
  // CRITICAL: Marked as purchaseType: 'AccrualSettlement' so P&L is NOT hit twice!
  const resolvedSettlementLiabilityCode = resolveAccrualLiabilityCode({
    liabilityAccountCode: target.liabilityAccountCode,
    category: target.category,
    expenseAccountCode: target.expenseAccountCode
  });
  try {
    const txPayload: Omit<FinanceTransaction, 'id'> = {
      date: settlement.paymentDate || new Date().toISOString().split('T')[0],
      type: 'Expense',
      purchaseType: 'AccrualSettlement',
      category: 'Purchase Payment Settlement',
      amount: paymentAmount,
      paymentMode: settlement.paymentMode || 'Bank Transfer',
      description:
        settlement.description?.trim() ||
        `Vendor Payment: ${target.vendorOrRecipient} - ${target.category} (Bill #${target.invoiceNumber || accrualId.slice(-6).toUpperCase()})${
          settlement.referenceNumber ? ` [Ref: ${settlement.referenceNumber}]` : ''
        }`,
      ledgerAccountCode: resolvedSettlementLiabilityCode,
      contraAccountCode: settlement.paymentMode?.toLowerCase().includes('cash') ? '1020' : '1010',
      accrualDetails: {
        accrualId,
        vendorOrRecipient: target.vendorOrRecipient,
        isSettlement: true,
        remainingBalance: newBalanceDue,
        invoiceNumber: target.invoiceNumber
      }
    };
    transactionId = await addTransaction(txPayload);
  } catch (err) {
    console.warn('Failed to record vendor payment settlement transaction:', err);
  }

  const settlementRecord: AccrualSettlementRecord = {
    id: `set-${Date.now()}`,
    accrualId,
    vendorOrRecipient: target.vendorOrRecipient,
    category: target.category,
    amount: paymentAmount,
    paymentDate: settlement.paymentDate,
    paymentMode: settlement.paymentMode,
    referenceNumber: settlement.referenceNumber,
    description: settlement.description,
    transactionId,
    createdAt: new Date().toISOString()
  };

  const updatedHistory = [...(target.settlementHistory || []), settlementRecord];

  const updateData: Partial<AccruedExpense> = removeUndefinedFields({
    amountPaid: newAmountPaid,
    balanceDue: newBalanceDue,
    status: newStatus,
    settlementHistory: updatedHistory,
    updatedAt: new Date().toISOString()
  });

  try {
    if (!accrualId.startsWith('acc-')) {
      await updateDoc(doc(db, 'accruals', accrualId), updateData);
    }
  } catch (error) {
    console.warn('Firestore settleAccrual fallback:', error);
  }

  const updatedList = existing.map(a => a.id === accrualId ? { ...a, ...updateData } : a);
  localStorage.setItem(STORAGE_ACCRUALS_KEY, JSON.stringify(updatedList));

  await logActivity('Recorded Vendor Payment', `Paid ₹${paymentAmount} towards ${target.category} bill from ${target.vendorOrRecipient} (Balance Remaining: ₹${newBalanceDue})`);
  return { settlementId: settlementRecord.id!, transactionId };
};

export const deleteAccruedExpense = async (accrualId: string): Promise<void> => {
  const existing = await getAccruedExpenses();
  const target = existing.find(a => a.id === accrualId);

  try {
    if (!accrualId.startsWith('acc-')) {
      await deleteDoc(doc(db, 'accruals', accrualId));
    }
  } catch (err) {
    console.warn('Firestore deleteAccruedExpense error:', err);
  }

  // Delete linked purchase transaction AND all settlement payment transactions
  const linkedTxIds = new Set<string>();
  if (target?.transactionId) linkedTxIds.add(target.transactionId);
  (target?.settlementHistory || []).forEach(s => {
    if (s.transactionId) linkedTxIds.add(s.transactionId);
  });

  for (const txId of linkedTxIds) {
    try {
      await deleteTransaction(txId);
    } catch (e) {
      console.warn(`Failed to delete linked purchase transaction ${txId}:`, e);
    }
  }

  const updated = existing.filter(a => a.id !== accrualId);
  localStorage.setItem(STORAGE_ACCRUALS_KEY, JSON.stringify(updated));
  await logActivity('Deleted Purchase Bill', `Deleted purchase/payable record for ${target?.category || accrualId} (${target?.vendorOrRecipient})`);
};

// -------------------------------------------------------------
// 3. CUSTOM CATEGORIES MANAGEMENT
// -------------------------------------------------------------

export const getCustomCategories = async (): Promise<CustomCategory[]> => {
  try {
    const q = query(collection(db, 'accountingCategories'), orderBy('name', 'asc'));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as CustomCategory));
      localStorage.setItem(STORAGE_CATEGORIES_KEY, JSON.stringify(items));
      return items;
    }
  } catch (error) {
    console.warn('Firestore custom categories fetch fallback:', error);
  }

  try {
    const cached = localStorage.getItem(STORAGE_CATEGORIES_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // fallback
  }

  return [];
};

export const addCustomCategory = async (
  category: Omit<CustomCategory, 'id' | 'createdAt'>
): Promise<CustomCategory> => {
  const name = category.name.trim();
  if (!name) throw new Error('Category name cannot be empty');

  const payload: Omit<CustomCategory, 'id'> = removeUndefinedFields({
    name,
    type: category.type,
    defaultLedgerCode: category.defaultLedgerCode,
    description: category.description?.trim(),
    createdAt: new Date().toISOString()
  });

  let id = `cat-${Date.now()}`;
  try {
    const docRef = await addDoc(collection(db, 'accountingCategories'), payload);
    id = docRef.id;
  } catch (err) {
    console.warn('Firestore addCustomCategory fallback to local:', err);
  }

  const newItem: CustomCategory = { id, ...payload };
  const existing = await getCustomCategories();
  const updated = [...existing.filter(c => c.name.toLowerCase() !== name.toLowerCase()), newItem].sort((a, b) => a.name.localeCompare(b.name));
  localStorage.setItem(STORAGE_CATEGORIES_KEY, JSON.stringify(updated));

  await logActivity('Added Custom Category', `Added new ${category.type} category: ${name}`);
  return newItem;
};
