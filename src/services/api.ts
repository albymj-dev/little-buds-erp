import { collection, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, deleteDoc, query, where, orderBy, limit } from 'firebase/firestore';
import { db, auth } from '../firebase';
import { Student, Fee, Attendance, FinanceTransaction, ActivityLog, FeeReceipt, FeeReceiptHistoryEntry } from '../types';

/**
 * Recursively removes all keys with undefined values from an object or array.
 * Firebase Firestore throws an error ("Unsupported field value: undefined")
 * if any field in an object or nested map is undefined.
 */
export function removeUndefinedFields<T>(obj: T): T {
  if (obj === null || obj === undefined) {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(item => removeUndefinedFields(item)) as unknown as T;
  }
  if (typeof obj === 'object' && !(obj instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined) {
        if (typeof value === 'object' && value !== null && !(value instanceof Date)) {
          cleaned[key] = removeUndefinedFields(value);
        } else {
          cleaned[key] = value;
        }
      }
    }
    return cleaned as T;
  }
  return obj;
}

export const logActivity = async (action: string, description: string): Promise<void> => {
  try {
    let userEmail = 'admin@littlebuds.com';
    try {
      const stored = localStorage.getItem('localAuthUser');
      if (stored) {
        const u = JSON.parse(stored);
        if (u.email) userEmail = u.email;
      }
    } catch {
      // fallback
    }
    if (auth.currentUser?.email) {
      userEmail = auth.currentUser.email;
    }

    await addDoc(collection(db, 'activityLogs'), {
      action,
      description,
      userEmail,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Failed to log activity:', error);
  }
};

export const getActivityLogs = async (limitCount: number = 50): Promise<ActivityLog[]> => {
  const q = query(collection(db, 'activityLogs'), orderBy('timestamp', 'desc'), limit(limitCount));
  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ActivityLog));
};

// Students
export const getStudents = async (): Promise<Student[]> => {
  const q = query(collection(db, 'students'), orderBy('name'));
  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Student));
};

export const addStudent = async (student: Omit<Student, 'id'>): Promise<string> => {
  const docRef = await addDoc(collection(db, 'students'), removeUndefinedFields({
    ...student,
    createdAt: new Date().toISOString()
  }));
  await logActivity('Added Student', `Added new student: ${student.name}`);
  return docRef.id;
};

export const updateStudent = async (id: string, data: Partial<Student>): Promise<void> => {
  await updateDoc(doc(db, 'students', id), removeUndefinedFields(data));
  await logActivity('Updated Student', `Updated student details for ID: ${id}`);
};

export const deleteStudent = async (id: string): Promise<void> => {
  await deleteDoc(doc(db, 'students', id));
  await logActivity('Deleted Student', `Deleted student with ID: ${id}`);
};

export const deleteFee = async (id: string): Promise<void> => {
  await deleteDoc(doc(db, 'fees', id));
  await logActivity('Deleted Fee', `Deleted fee with ID: ${id}`);
};

// Fees
export const getFees = async (): Promise<Fee[]> => {
  const q = query(collection(db, 'fees'), orderBy('dueDate', 'desc'));
  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Fee));
};

export const addFee = async (fee: Omit<Fee, 'id'>): Promise<string> => {
  const docRef = await addDoc(collection(db, 'fees'), removeUndefinedFields({
    ...fee,
    createdAt: new Date().toISOString()
  }));
  await logActivity('Added Fee', `Added a fee of ₹${fee.amount} for student: ${fee.studentName}`);
  return docRef.id;
};

export const updateFeeStatus = async (id: string, status: Fee['status'], amountPaid: number, paymentMode?: string): Promise<void> => {
  const updatePayload: Record<string, any> = { status, amountPaid };
  if (paymentMode !== undefined && paymentMode !== '') {
    updatePayload.paymentMode = paymentMode;
  }
  await updateDoc(doc(db, 'fees', id), removeUndefinedFields(updatePayload));
  await logActivity('Updated Fee Status', `Updated fee ID ${id} to status: ${status}${paymentMode ? ` [Mode: ${paymentMode}]` : ''}`);
};

export const updateFee = async (id: string, data: Partial<Fee>): Promise<void> => {
  const rawData: any = {
    ...data,
    updatedAt: new Date().toISOString()
  };
  delete rawData.id;
  await updateDoc(doc(db, 'fees', id), removeUndefinedFields(rawData));
  await logActivity('Updated Invoice / Fee', `Edited invoice for ${data.studentName || id} (Amount: ₹${data.amount ?? 'N/A'})`);
};

// Fee Receipts & Allocation
const STORAGE_FEE_RECEIPTS_KEY = 'little_buds_fee_receipts_v1';

export const getFeeReceipts = async (): Promise<FeeReceipt[]> => {
  try {
    const q = query(collection(db, 'feeReceipts'), orderBy('receiptDate', 'desc'));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as FeeReceipt));
      try {
        localStorage.setItem(STORAGE_FEE_RECEIPTS_KEY, JSON.stringify(items));
      } catch {
        // ignore storage quota errors
      }
      return items;
    }
  } catch (error) {
    console.warn('Firestore feeReceipts fetch fallback:', error);
  }

  try {
    const cached = localStorage.getItem(STORAGE_FEE_RECEIPTS_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // fallback
  }

  return [];
};

export const addFeeReceipt = async (
  receiptData: Omit<FeeReceipt, 'id' | 'createdAt' | 'updatedAt'>
): Promise<FeeReceipt> => {
  const totalAmount = Number(receiptData.totalAmount) || 0;
  if (totalAmount <= 0) {
    throw new Error('Receipt amount must be greater than ₹0.');
  }

  const validAllocations = (receiptData.allocations || []).filter(a => Number(a.allocatedAmount) > 0);
  if (validAllocations.length === 0) {
    throw new Error('Please allocate the receipt amount to at least one assigned fee.');
  }

  const allocatedTotal = validAllocations.reduce((sum, a) => sum + Number(a.allocatedAmount), 0);
  if (allocatedTotal > totalAmount + 0.01) {
    throw new Error('Total allocated amount cannot exceed the total receipt amount.');
  }

  const nowIso = new Date().toISOString();
  const receiptPayload: Omit<FeeReceipt, 'id'> = removeUndefinedFields({
    ...receiptData,
    totalAmount,
    allocatedTotal,
    unallocatedAmount: Math.max(0, Number((totalAmount - allocatedTotal).toFixed(2))),
    allocations: validAllocations.map(a => ({
      ...a,
      allocatedAmount: Number(a.allocatedAmount)
    })),
    createdAt: nowIso,
    updatedAt: nowIso
  });

  let receiptId = `rcp-${Date.now()}`;
  try {
    const docRef = await addDoc(collection(db, 'feeReceipts'), receiptPayload);
    receiptId = docRef.id;
  } catch (error) {
    console.warn('Firestore addFeeReceipt fallback to local:', error);
  }

  // Update each allocated Fee record with new amountPaid, status, paymentMode, and receiptHistory
  for (const alloc of validAllocations) {
    try {
      const feeRef = doc(db, 'fees', alloc.feeId);
      const feeSnap = await getDoc(feeRef);
      if (feeSnap.exists()) {
        const feeData = feeSnap.data() as Fee;
        const currentPaid = Number(feeData.amountPaid) || 0;
        const feeTotal = Number(feeData.amount) || 0;
        const newAmountPaid = Math.min(feeTotal, Number((currentPaid + alloc.allocatedAmount).toFixed(2)));
        const newStatus: Fee['status'] = newAmountPaid >= feeTotal - 0.01 ? 'Paid' : 'Partially Paid';

        const existingHistory: FeeReceiptHistoryEntry[] = Array.isArray(feeData.receiptHistory)
          ? [...feeData.receiptHistory]
          : [];

        // If this fee previously had legacy direct payments before receipts existed, preserve that historical payment
        // so receiptHistory sum always equals fee.amountPaid for accurate accounting!
        if (existingHistory.length === 0 && currentPaid > 0) {
          existingHistory.push({
            receiptId: `legacy-${alloc.feeId}`,
            receiptNumber: `LEGACY-${alloc.feeId.slice(-6).toUpperCase()}`,
            date: feeData.dueDate || (feeData.createdAt ? feeData.createdAt.split('T')[0] : receiptData.receiptDate),
            amount: currentPaid,
            paymentMode: feeData.paymentMode || 'Bank Transfer'
          });
        }

        existingHistory.push(removeUndefinedFields({
          receiptId,
          receiptNumber: receiptData.receiptNumber,
          date: receiptData.receiptDate,
          amount: Number(alloc.allocatedAmount),
          paymentMode: receiptData.paymentMode,
          referenceNumber: receiptData.referenceNumber
        }));

        await updateDoc(feeRef, removeUndefinedFields({
          amountPaid: newAmountPaid,
          status: newStatus,
          paymentMode: receiptData.paymentMode,
          receiptHistory: existingHistory,
          updatedAt: nowIso
        }));
      }
    } catch (feeErr) {
      console.error(`Failed to update fee ${alloc.feeId} during receipt allocation:`, feeErr);
      throw feeErr;
    }
  }

  const savedReceipt: FeeReceipt = { id: receiptId, ...receiptPayload };
  try {
    const existing = await getFeeReceipts();
    const updated = [savedReceipt, ...existing.filter(r => r.id !== receiptId)];
    localStorage.setItem(STORAGE_FEE_RECEIPTS_KEY, JSON.stringify(updated));
  } catch {
    // ignore storage errors
  }

  await logActivity(
    'Recorded Fee Receipt',
    `Receipt ${receiptData.receiptNumber} of ₹${totalAmount} from ${receiptData.studentName} (${receiptData.paymentMode}) allocated across ${validAllocations.length} fee(s)`
  );

  return savedReceipt;
};

export const deleteFeeReceipt = async (receipt: FeeReceipt): Promise<void> => {
  if (!receipt.id) return;
  const nowIso = new Date().toISOString();

  // Reverse allocation on each linked fee record
  for (const alloc of receipt.allocations || []) {
    try {
      const feeRef = doc(db, 'fees', alloc.feeId);
      const feeSnap = await getDoc(feeRef);
      if (feeSnap.exists()) {
        const feeData = feeSnap.data() as Fee;
        const currentPaid = Number(feeData.amountPaid) || 0;
        const newAmountPaid = Math.max(0, Number((currentPaid - Number(alloc.allocatedAmount)).toFixed(2)));
        const feeTotal = Number(feeData.amount) || 0;
        const newStatus: Fee['status'] =
          newAmountPaid >= feeTotal - 0.01
            ? 'Paid'
            : newAmountPaid > 0
            ? 'Partially Paid'
            : 'Pending';

        const updatedHistory = (feeData.receiptHistory || []).filter(h => h.receiptId !== receipt.id);

        await updateDoc(feeRef, removeUndefinedFields({
          amountPaid: newAmountPaid,
          status: newStatus,
          receiptHistory: updatedHistory,
          updatedAt: nowIso
        }));
      }
    } catch (err) {
      console.warn(`Failed to reverse allocation on fee ${alloc.feeId}:`, err);
    }
  }

  try {
    if (!receipt.id.startsWith('rcp-')) {
      await deleteDoc(doc(db, 'feeReceipts', receipt.id));
    }
  } catch (err) {
    console.warn('Firestore deleteFeeReceipt error:', err);
  }

  try {
    const existing = await getFeeReceipts();
    const updated = existing.filter(r => r.id !== receipt.id);
    localStorage.setItem(STORAGE_FEE_RECEIPTS_KEY, JSON.stringify(updated));
  } catch {
    // ignore
  }

  await logActivity(
    'Reversed Fee Receipt',
    `Deleted & reversed receipt ${receipt.receiptNumber} (₹${receipt.totalAmount}) for ${receipt.studentName}`
  );
};

// Attendance
export const getAttendanceByMonth = async (monthStart: string, monthEnd: string): Promise<Attendance[]> => {
  const q = query(
    collection(db, 'attendance'),
    where('date', '>=', monthStart),
    where('date', '<=', monthEnd)
  );
  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Attendance));
};

export const getAttendanceByDate = async (date: string): Promise<Attendance[]> => {
  const q = query(collection(db, 'attendance'), where('date', '==', date));
  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Attendance));
};

export const getAttendanceByStudent = async (studentId: string): Promise<Attendance[]> => {
  const q = query(collection(db, 'attendance'), where('studentId', '==', studentId), orderBy('date', 'desc'));
  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Attendance));
};

export const markAttendance = async (attendance: Omit<Attendance, 'id'>): Promise<void> => {
  // Check if exists for this date and student
  const q = query(collection(db, 'attendance'), where('studentId', '==', attendance.studentId), where('date', '==', attendance.date));
  const snapshot = await getDocs(q);
  
  const cleanedData = removeUndefinedFields({ ...attendance }) as any;
  if (cleanedData.therapyType === '') delete cleanedData.therapyType;
  if (cleanedData.notes === '') delete cleanedData.notes;

  if (snapshot.empty) {
    await addDoc(collection(db, 'attendance'), {
      ...cleanedData,
      createdAt: new Date().toISOString()
    });
    await logActivity('Marked Attendance', `Marked ${attendance.studentName} as ${attendance.status} for ${attendance.date}`);
  } else {
    await updateDoc(doc(db, 'attendance', snapshot.docs[0].id), cleanedData);
    await logActivity('Updated Attendance', `Updated attendance for ${attendance.studentName} as ${attendance.status} for ${attendance.date}`);
  }
};

export const getTransactions = async (): Promise<FinanceTransaction[]> => {
  const q = query(collection(db, 'finances'), orderBy('date', 'desc'));
  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as FinanceTransaction));
};

export const addTransaction = async (transaction: Omit<FinanceTransaction, 'id'>): Promise<string> => {
  const rawData: any = {
    ...transaction,
    createdAt: new Date().toISOString()
  };

  if (rawData.partnerName === '') delete rawData.partnerName;
  if (rawData.paymentMode === '') delete rawData.paymentMode;

  // Fully remove any undefined values anywhere in transaction (e.g. depositDetails, assetDetails)
  const dataToSave: any = removeUndefinedFields(rawData);

  const docRef = await addDoc(collection(db, 'finances'), dataToSave);
  let logCategory = `${transaction.type} (${transaction.category})`;
  if (transaction.type === 'Asset' || transaction.purchaseType === 'Asset') {
    logCategory = `Asset Purchase: ${transaction.assetDetails?.assetName || transaction.category}`;
  } else if (transaction.type === 'Investment' || transaction.purchaseType === 'Investment') {
    logCategory = `Partner Capital: ${transaction.partnerName || 'Partner'} (₹${transaction.amount})`;
  } else if (transaction.type === 'Deposit' || transaction.purchaseType === 'Deposit') {
    logCategory = `Security Deposit: ${transaction.depositDetails?.payeeName || transaction.category}`;
  }
  await logActivity('Added Transaction', `Added transaction of ₹${transaction.amount} for ${logCategory}`);
  return docRef.id;
};

export const updateTransaction = async (id: string, data: Partial<FinanceTransaction>): Promise<void> => {
  const rawData: any = { ...data };
  delete rawData.id;
  if (rawData.partnerName === '') delete rawData.partnerName;
  if (rawData.paymentMode === '') delete rawData.paymentMode;

  const dataToUpdate = removeUndefinedFields(rawData);
  await updateDoc(doc(db, 'finances', id), dataToUpdate);
  await logActivity('Updated Transaction', `Updated transaction ID: ${id}`);
};

export const deleteTransaction = async (id: string): Promise<void> => {
  await deleteDoc(doc(db, 'finances', id));
  await logActivity('Deleted Transaction', `Deleted transaction with ID: ${id}`);
};

export const deleteAttendance = async (studentId: string, date: string): Promise<void> => {
  const q = query(collection(db, 'attendance'), where('studentId', '==', studentId), where('date', '==', date));
  const snapshot = await getDocs(q);
  const deletes = snapshot.docs.map(d => deleteDoc(d.ref));
  await Promise.all(deletes);
  await logActivity('Cleared Attendance', `Cleared attendance for student ID: ${studentId} on ${date}`);
};

export const deleteActivityLog = async (id: string): Promise<void> => {
  await deleteDoc(doc(db, 'activityLogs', id));
};

export const clearActivityLogs = async (): Promise<void> => {
  const q = query(collection(db, 'activityLogs'), limit(150));
  const snapshot = await getDocs(q);
  const deletes = snapshot.docs.map(d => deleteDoc(d.ref));
  await Promise.all(deletes);
};

export const resetAllSoftwareData = async (): Promise<void> => {
  const collections = ['students', 'fees', 'feeReceipts', 'attendance', 'finances', 'staffSalaries', 'accruals', 'activityLogs'];
  for (const col of collections) {
    const snap = await getDocs(collection(db, col));
    const deletes = snap.docs.map(d => deleteDoc(d.ref));
    await Promise.all(deletes);
  }
};

