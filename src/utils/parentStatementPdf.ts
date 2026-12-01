import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import { format, endOfMonth } from 'date-fns';
import { Fee, Student, FeeReceipt } from '../types';
import { formatDate } from './dateUtils';
import {
  InvoiceSettings,
  defaultInvoiceSettings,
  getStoredInvoiceSettings,
  numberToWords,
  normalizeWhatsAppNumber
} from './invoicePdf';
import { getBusinessSettings, hasConfiguredBankDetails } from '../services/financialSettingsService';
import {
  EXCEL_COLORS,
  NUMBER_FORMATS,
  addExecutiveReportHeader,
  styleHeaderRow,
  styleDataRow,
  styleSectionHeaderRow,
  styleTotalRow,
  autoFitWorksheetColumns,
  setupSheetViews
} from './excelFormatters';

export type StatementStatusFilter = 'ALL' | 'PAID' | 'PENDING';

export interface StatementFeeLine {
  id: string;
  dueDate: string;
  description: string;
  billingMeta: string;
  billedAmount: number;
  paidInMonth: number;
  paidTotalAsOfEnd: number;
  balanceDue: number;
  status: 'Paid' | 'Partially Paid' | 'Pending' | 'Overdue';
  isPriorPeriod: boolean;
  notes?: string;
  receiptRefs: string[];
}

export interface StatementReceiptLine {
  id: string;
  date: string;
  receiptNumber: string;
  paymentMode: string;
  referenceNumber?: string;
  allocatedSummary: string;
  amount: number;
}

export interface MonthlyParentStatementData {
  student: Student;
  monthKey: string; // YYYY-MM
  monthLabel: string; // e.g. November 2026
  periodStart: string; // YYYY-MM-DD
  periodEnd: string; // YYYY-MM-DD
  statementNumber: string;
  generatedDate: string; // YYYY-MM-DD

  // Accounting summary
  openingBalance: number;
  currentMonthBilled: number;
  currentMonthPaid: number;
  closingBalance: number;

  // All-time context up to periodEnd
  totalBilledUpToEnd: number;
  totalPaidUpToEnd: number;

  // Line items
  currentMonthFees: StatementFeeLine[];
  priorPendingFees: StatementFeeLine[];
  allFeesUpToEnd: StatementFeeLine[];
  monthReceipts: StatementReceiptLine[];

  // Status counts (based on currentMonthFees + priorPendingFees or full history)
  paidCount: number;
  pendingCount: number;
  partialCount: number;
  overdueCount: number;
  overallStatus: 'Settled' | 'Balance Due' | 'No Activity';
}

const safeNum = (val: unknown): number => {
  const n = Number(val);
  return Number.isNaN(n) ? 0 : n;
};

export function formatStatementMonthLabel(monthKey: string): string {
  try {
    const [yearStr, monthStr] = monthKey.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStr, 10);
    if (!year || !month) return monthKey;
    return format(new Date(year, month - 1, 1), 'MMMM yyyy');
  } catch {
    return monthKey;
  }
}

export function formatINRPlain(amount: number): string {
  const formatted = (Number(amount) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return `Rs. ${formatted}`;
}

export function formatINRSymbol(amount: number): string {
  return `₹${(Number(amount) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function getFeeDate(fee: Fee): string {
  if (fee.issueDate && fee.issueDate.trim()) return fee.issueDate.trim().split('T')[0];
  if (fee.dueDate && fee.dueDate.trim()) return fee.dueDate.trim().split('T')[0];
  return fee.createdAt ? fee.createdAt.split('T')[0] : '';
}

function buildBillingMeta(fee: Fee): string {
  if (fee.billingBasis === 'hourly') {
    return `${fee.units || 1} hrs × ₹${safeNum(fee.rate || fee.amount)}/hr`;
  }
  if (fee.billingBasis === 'per_session') {
    return `${fee.units || 1} sessions × ₹${safeNum(fee.rate || fee.amount)}/session`;
  }
  if (fee.billingBasis === 'custom') {
    return 'Custom Item';
  }
  return 'Fixed / Monthly';
}

function matchFeeToStudent(fee: Fee, student: Student): boolean {
  if (student.id && fee.studentId && fee.studentId === student.id) return true;
  if (
    fee.studentName &&
    student.name &&
    fee.studentName.trim().toLowerCase() === student.name.trim().toLowerCase()
  ) {
    return true;
  }
  return false;
}

function matchReceiptToStudent(receipt: FeeReceipt, student: Student): boolean {
  if (student.id && receipt.studentId && receipt.studentId === student.id) return true;
  if (
    receipt.studentName &&
    student.name &&
    receipt.studentName.trim().toLowerCase() === student.name.trim().toLowerCase()
  ) {
    return true;
  }
  return false;
}

/**
 * Single source of truth for building a child's monthly parent statement
 * including opening balance brought forward, current month billed fees,
 * payment receipts received, pending/paid statuses, and closing balance.
 */
export function buildMonthlyParentStatement(
  student: Student,
  allFees: Fee[],
  allReceipts: FeeReceipt[],
  monthKey: string
): MonthlyParentStatementData {
  const [yearStr, monthStr] = monthKey.split('-');
  const year = parseInt(yearStr, 10) || new Date().getFullYear();
  const month = parseInt(monthStr, 10) || new Date().getMonth() + 1;
  const periodStartDate = new Date(year, month - 1, 1);
  const periodEndDate = endOfMonth(periodStartDate);
  const periodStart = format(periodStartDate, 'yyyy-MM-dd');
  const periodEnd = format(periodEndDate, 'yyyy-MM-dd');
  const todayStr = format(new Date(), 'yyyy-MM-dd');

  const studentFees = allFees
    .filter(f => matchFeeToStudent(f, student))
    .sort((a, b) => getFeeDate(a).localeCompare(getFeeDate(b)));

  const studentReceipts = allReceipts
    .filter(r => matchReceiptToStudent(r, student))
    .sort((a, b) => (a.receiptDate || '').localeCompare(b.receiptDate || ''));

  const buildFeeLine = (fee: Fee, isPriorPeriod: boolean): StatementFeeLine => {
    const billedAmount = safeNum(fee.amount);
    const feeDate = getFeeDate(fee);
    const hasReceiptHistory = Array.isArray(fee.receiptHistory) && fee.receiptHistory.length > 0;

    let paidInMonth = 0;
    let paidTotalAsOfEnd = 0;
    const receiptRefs: string[] = [];

    if (hasReceiptHistory) {
      fee.receiptHistory!.forEach(rec => {
        const amt = safeNum(rec.amount);
        const rDate = rec.date || feeDate;
        if (rDate <= periodEnd) {
          paidTotalAsOfEnd += amt;
          if (rec.receiptNumber) receiptRefs.push(rec.receiptNumber);
        }
        if (rDate >= periodStart && rDate <= periodEnd) {
          paidInMonth += amt;
        }
      });
    } else {
      const legacyPaid = safeNum(fee.amountPaid);
      if (feeDate <= periodEnd) {
        paidTotalAsOfEnd = legacyPaid;
      }
      if (feeDate >= periodStart && feeDate <= periodEnd) {
        paidInMonth = legacyPaid;
      }
      if (legacyPaid > 0 && fee.paymentMode) {
        receiptRefs.push(fee.paymentMode);
      }
    }

    const balanceDue = Math.max(0, billedAmount - paidTotalAsOfEnd);

    let status: StatementFeeLine['status'] = 'Pending';
    if (balanceDue <= 0.01 && billedAmount > 0) {
      status = 'Paid';
    } else if (paidTotalAsOfEnd > 0) {
      status = 'Partially Paid';
    } else if (feeDate && feeDate < todayStr && balanceDue > 0) {
      status = 'Overdue';
    } else {
      status = 'Pending';
    }

    return {
      id: fee.id || `${feeDate}-${fee.type}`,
      dueDate: feeDate,
      description: fee.customTypeName || fee.type || 'Tuition Fee',
      billingMeta: buildBillingMeta(fee),
      billedAmount,
      paidInMonth,
      paidTotalAsOfEnd,
      balanceDue,
      status,
      isPriorPeriod,
      notes: fee.notes,
      receiptRefs: Array.from(new Set(receiptRefs))
    };
  };

  let openingBilled = 0;
  let openingPaid = 0;
  const currentMonthFees: StatementFeeLine[] = [];
  const priorPendingFees: StatementFeeLine[] = [];
  const allFeesUpToEnd: StatementFeeLine[] = [];

  studentFees.forEach(fee => {
    const feeDate = getFeeDate(fee);
    if (feeDate > periodEnd) return;

    const isPrior = feeDate < periodStart;
    const line = buildFeeLine(fee, isPrior);
    allFeesUpToEnd.push(line);

    if (isPrior) {
      openingBilled += safeNum(fee.amount);
      if (fee.receiptHistory && fee.receiptHistory.length > 0) {
        fee.receiptHistory.forEach(rec => {
          if ((rec.date || feeDate) < periodStart) {
            openingPaid += safeNum(rec.amount);
          }
        });
      } else {
        openingPaid += safeNum(fee.amountPaid);
      }
      if (line.balanceDue > 0.01 || line.paidInMonth > 0) {
        priorPendingFees.push(line);
      }
    } else {
      currentMonthFees.push(line);
    }
  });

  // Receipts collected during the selected month
  const monthReceipts: StatementReceiptLine[] = [];
  const recordedFeeIdsFromReceipts = new Set<string>();

  studentReceipts
    .filter(r => r.receiptDate >= periodStart && r.receiptDate <= periodEnd)
    .forEach(r => {
      const allocNames = (r.allocations || [])
        .map(a => {
          if (a.feeId) recordedFeeIdsFromReceipts.add(a.feeId);
          return `${a.feeType} (₹${safeNum(a.allocatedAmount).toLocaleString('en-IN')})`;
        })
        .join(', ');

      monthReceipts.push({
        id: r.id || r.receiptNumber,
        date: r.receiptDate,
        receiptNumber: r.receiptNumber || 'REC',
        paymentMode: r.paymentMode || 'Bank Transfer',
        referenceNumber: r.referenceNumber,
        allocatedSummary: allocNames || 'Fee Allocation',
        amount: safeNum(r.totalAmount)
      });
    });

  // Fallback for legacy fees paid in this month without a formal FeeReceipt record
  studentFees.forEach(fee => {
    const feeDate = getFeeDate(fee);
    const hasReceiptHistory = Array.isArray(fee.receiptHistory) && fee.receiptHistory.length > 0;
    if (
      !hasReceiptHistory &&
      safeNum(fee.amountPaid) > 0 &&
      feeDate >= periodStart &&
      feeDate <= periodEnd &&
      (!fee.id || !recordedFeeIdsFromReceipts.has(fee.id))
    ) {
      monthReceipts.push({
        id: `legacy-${fee.id || feeDate}`,
        date: feeDate,
        receiptNumber: fee.invoiceNumber || 'DIRECT',
        paymentMode: fee.paymentMode || 'Bank Transfer',
        allocatedSummary: `${fee.customTypeName || fee.type} (Direct Payment)`,
        amount: safeNum(fee.amountPaid)
      });
    }
  });

  monthReceipts.sort((a, b) => a.date.localeCompare(b.date));

  const openingBalance = Math.max(0, openingBilled - openingPaid);
  const currentMonthBilled = currentMonthFees.reduce((s, f) => s + f.billedAmount, 0);
  const currentMonthPaid = monthReceipts.reduce((s, r) => s + r.amount, 0);
  const totalBilledUpToEnd = allFeesUpToEnd.reduce((s, f) => s + f.billedAmount, 0);
  const totalPaidUpToEnd = allFeesUpToEnd.reduce((s, f) => s + f.paidTotalAsOfEnd, 0);
  const closingBalance = allFeesUpToEnd.reduce((s, f) => s + f.balanceDue, 0);

  const relevantLines = [...priorPendingFees, ...currentMonthFees];
  const paidCount = relevantLines.filter(f => f.status === 'Paid').length;
  const partialCount = relevantLines.filter(f => f.status === 'Partially Paid').length;
  const overdueCount = relevantLines.filter(f => f.status === 'Overdue').length;
  const pendingCount = relevantLines.filter(f => f.status === 'Pending').length;

  const hasAnyActivity =
    relevantLines.length > 0 || monthReceipts.length > 0 || openingBalance > 0 || closingBalance > 0;

  const overallStatus: MonthlyParentStatementData['overallStatus'] = !hasAnyActivity
    ? 'No Activity'
    : closingBalance > 0.01
    ? 'Balance Due'
    : 'Settled';

  const shortId = (student.id || student.name.replace(/\s+/g, '')).slice(0, 6).toUpperCase();
  const statementNumber = `STMT-${monthKey.replace('-', '')}-${shortId}`;

  return {
    student,
    monthKey,
    monthLabel: formatStatementMonthLabel(monthKey),
    periodStart,
    periodEnd,
    statementNumber,
    generatedDate: todayStr,
    openingBalance,
    currentMonthBilled,
    currentMonthPaid,
    closingBalance,
    totalBilledUpToEnd,
    totalPaidUpToEnd,
    currentMonthFees,
    priorPendingFees,
    allFeesUpToEnd,
    monthReceipts,
    paidCount,
    pendingCount,
    partialCount,
    overdueCount,
    overallStatus
  };
}

/**
 * Filters statement fee lines according to the selected status filter.
 */
export function filterStatementFeeLines(
  lines: StatementFeeLine[],
  statusFilter: StatementStatusFilter
): StatementFeeLine[] {
  if (statusFilter === 'PAID') {
    return lines.filter(l => l.status === 'Paid');
  }
  if (statusFilter === 'PENDING') {
    return lines.filter(l => l.status !== 'Paid');
  }
  return lines;
}

/**
 * Draws a single parent statement onto the given jsPDF instance.
 */
function renderStatementPageOnPdf(
  doc: jsPDF,
  statement: MonthlyParentStatementData,
  settings: InvoiceSettings,
  bizSettings: Awaited<ReturnType<typeof getBusinessSettings>>,
  options: { includeFullHistory?: boolean; statusFilter?: StatementStatusFilter } = {}
) {
  const { includeFullHistory = false, statusFilter = 'ALL' } = options;
  const pageWidth = 210;
  const margin = 14;
  const contentWidth = pageWidth - margin * 2; // 182mm

  const centreName = settings.centreName || bizSettings.centreName || 'Little Buds Child Care Centre';
  const subName = settings.subName || bizSettings.subName || 'Child Care & Early Development Centre';
  const address = settings.address || bizSettings.address || '';
  const contactLine =
    settings.contactInfo || [bizSettings.phone, bizSettings.email].filter(Boolean).join(' | ');

  // Top subtle accent line
  doc.setFillColor(85, 139, 47); // Little Buds deep sage green
  doc.rect(0, 0, pageWidth, 3.5, 'F');

  // Mini brand emblem (clean vector mark)
  const logoX = margin + 8;
  const logoY = 17;
  doc.setDrawColor(245, 166, 35);
  doc.setLineWidth(0.9);
  doc.circle(logoX, logoY, 6.5, 'S');
  doc.setFillColor(116, 183, 46);
  doc.circle(logoX - 1.5, logoY + 1, 2, 'F');
  doc.setFillColor(229, 57, 53);
  doc.circle(logoX + 2.2, logoY - 2, 1.5, 'F');

  // Centre Heading (Left)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(28, 25, 23);
  doc.text(centreName, margin + 18, 14.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(subName, margin + 18, 19.2);
  let headerMetaY = 23.5;
  if (address) {
    doc.text(address.slice(0, 75), margin + 18, headerMetaY);
    headerMetaY += 3.8;
  }
  if (contactLine) {
    doc.text(contactLine.slice(0, 75), margin + 18, headerMetaY);
  }

  // Document Title Block (Right)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(85, 139, 47);
  doc.text('PARENT FEE STATEMENT', pageWidth - margin, 14.5, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Period: ${statement.monthLabel}`, pageWidth - margin, 19.5, { align: 'right' });
  doc.text(`Statement #: ${statement.statementNumber}`, pageWidth - margin, 23.5, { align: 'right' });
  doc.text(`Generated: ${formatDate(statement.generatedDate)}`, pageWidth - margin, 27.5, {
    align: 'right'
  });

  // Divider
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.4);
  doc.line(margin, 31.5, pageWidth - margin, 31.5);

  // Two-column Info Box: Parent/Child Details (Left) & Summary Totals (Right)
  const infoTopY = 36;
  const leftBoxW = 94;
  const rightBoxX = margin + leftBoxW + 6;
  const rightBoxW = contentWidth - leftBoxW - 6;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, infoTopY, leftBoxW, 33, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('STATEMENT FOR', margin + 4, infoTopY + 5.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text(statement.student.name, margin + 4, infoTopY + 11.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  const parentLine = `Parent / Guardian: ${statement.student.guardianName || '—'}`;
  doc.text(parentLine, margin + 4, infoTopY + 16.5);
  const phoneLine = `Contact: ${statement.student.guardianContact || statement.student.emergencyContact || '—'}`;
  doc.text(phoneLine, margin + 4, infoTopY + 21.2);
  const programLine = [
    statement.student.age ? `Age: ${statement.student.age} yrs` : '',
    statement.student.developmentalFocus || ''
  ]
    .filter(Boolean)
    .join('  |  ');
  if (programLine) {
    doc.text(programLine.slice(0, 52), margin + 4, infoTopY + 25.8);
  }
  if (statement.student.address) {
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text(`Address: ${statement.student.address.slice(0, 55)}`, margin + 4, infoTopY + 30.2);
  }

  // Right Box: Account Summary
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(rightBoxX, infoTopY, rightBoxW, 33, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('ACCOUNT SUMMARY', rightBoxX + 4, infoTopY + 5.5);

  // Account Status Tag (text)
  const isDue = statement.closingBalance > 0.01;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  if (isDue) {
    doc.setTextColor(185, 28, 28);
    doc.text('BALANCE DUE', rightBoxX + rightBoxW - 4, infoTopY + 5.5, { align: 'right' });
  } else {
    doc.setTextColor(21, 128, 61);
    doc.text('SETTLED', rightBoxX + rightBoxW - 4, infoTopY + 5.5, { align: 'right' });
  }

  const drawSummaryRow = (label: string, val: string, y: number, bold = false, color?: [number, number, number]) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 9.5 : 8.5);
    doc.setTextColor(color ? color[0] : 51, color ? color[1] : 65, color ? color[2] : 85);
    doc.text(label, rightBoxX + 4, y);
    doc.text(val, rightBoxX + rightBoxW - 4, y, { align: 'right' });
  };

  drawSummaryRow('Opening Balance (B/F)', formatINRPlain(statement.openingBalance), infoTopY + 11.5);
  drawSummaryRow(`${statement.monthLabel} Charges`, formatINRPlain(statement.currentMonthBilled), infoTopY + 16.5);
  drawSummaryRow(
    'Less: Payments Received',
    `- ${formatINRPlain(statement.currentMonthPaid)}`,
    infoTopY + 21.5,
    false,
    [21, 128, 61]
  );

  doc.setDrawColor(226, 232, 240);
  doc.line(rightBoxX + 3, infoTopY + 24.5, rightBoxX + rightBoxW - 3, infoTopY + 24.5);

  drawSummaryRow(
    'Closing Balance Due',
    formatINRPlain(statement.closingBalance),
    infoTopY + 30,
    true,
    isDue ? [185, 28, 28] : [21, 128, 61]
  );

  // Section 1: Fee Charges & Status History
  let cursorY = infoTopY + 41;
  const sourceFeeLines = includeFullHistory
    ? statement.allFeesUpToEnd
    : [...statement.priorPendingFees, ...statement.currentMonthFees];
  const filteredLines = filterStatementFeeLines(sourceFeeLines, statusFilter);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  const feeHeading = includeFullHistory
    ? `1. Complete Fee History (Up to ${formatDate(statement.periodEnd)})`
    : `1. Fee Charges & Status — ${statement.monthLabel}${
        statement.priorPendingFees.length > 0 ? ' (Includes Prior Pending Dues)' : ''
      }`;
  doc.text(feeHeading, margin, cursorY);

  if (statusFilter !== 'ALL') {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(`Filter: ${statusFilter === 'PAID' ? 'Paid Only' : 'Pending / Unpaid Only'}`, pageWidth - margin, cursorY, {
      align: 'right'
    });
  }

  const feeRows =
    filteredLines.length > 0
      ? filteredLines.map(line => [
          formatDate(line.dueDate),
          `${line.description}${line.isPriorPeriod ? ' (Prior Month)' : ''}${
            line.notes ? `\nNote: ${line.notes}` : ''
          }`,
          line.billingMeta,
          formatINRPlain(line.billedAmount),
          formatINRPlain(line.paidTotalAsOfEnd),
          formatINRPlain(line.balanceDue),
          line.status.toUpperCase()
        ])
      : [
          [
            '—',
            'No fee entries matching the selected period and status filter.',
            '—',
            'Rs. 0.00',
            'Rs. 0.00',
            'Rs. 0.00',
            '—'
          ]
        ];

  const sumBilled = filteredLines.reduce((s, l) => s + l.billedAmount, 0);
  const sumPaid = filteredLines.reduce((s, l) => s + l.paidTotalAsOfEnd, 0);
  const sumBalance = filteredLines.reduce((s, l) => s + l.balanceDue, 0);

  autoTable(doc, {
    startY: cursorY + 2.5,
    margin: { left: margin, right: margin },
    head: [['Due Date', 'Fee Item & Description', 'Basis', 'Billed', 'Paid', 'Balance', 'Status']],
    body: feeRows,
    foot:
      filteredLines.length > 0
        ? [
            [
              '',
              'Total',
              `${filteredLines.length} item${filteredLines.length === 1 ? '' : 's'}`,
              formatINRPlain(sumBilled),
              formatINRPlain(sumPaid),
              formatINRPlain(sumBalance),
              ''
            ]
          ]
        : undefined,
    theme: 'grid',
    headStyles: {
      fillColor: [85, 139, 47],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8,
      halign: 'left'
    },
    footStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: 8
    },
    styles: {
      fontSize: 8,
      cellPadding: 2.5,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.25
    },
    columnStyles: {
      0: { cellWidth: 21 },
      1: { cellWidth: 53 },
      2: { cellWidth: 27 },
      3: { cellWidth: 21, halign: 'right' },
      4: { cellWidth: 21, halign: 'right' },
      5: { cellWidth: 21, halign: 'right', fontStyle: 'bold' },
      6: { cellWidth: 18, halign: 'center', fontStyle: 'bold' }
    },
    didParseCell: data => {
      if (data.section === 'body' && data.column.index === 6) {
        const val = String(data.cell.raw || '').toUpperCase();
        if (val === 'PAID') {
          data.cell.styles.textColor = [21, 128, 61];
        } else if (val === 'PARTIALLY PAID') {
          data.cell.styles.textColor = [180, 83, 9];
        } else if (val === 'OVERDUE' || val === 'PENDING') {
          data.cell.styles.textColor = [185, 28, 28];
        }
      }
      if (data.section === 'foot' && [3, 4, 5].includes(data.column.index)) {
        data.cell.styles.halign = 'right';
      }
    }
  });

  cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 30) + 9;

  // Section 2: Payment Receipts Recorded in Period
  if (cursorY > 240) {
    doc.addPage();
    cursorY = 18;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`2. Payment Receipts Received in ${statement.monthLabel}`, margin, cursorY);

  const receiptRows =
    statement.monthReceipts.length > 0
      ? statement.monthReceipts.map(r => [
          formatDate(r.date),
          r.receiptNumber,
          r.referenceNumber ? `${r.paymentMode} (Ref: ${r.referenceNumber})` : r.paymentMode,
          r.allocatedSummary,
          formatINRPlain(r.amount)
        ])
      : [['—', '—', '—', `No payments received during ${statement.monthLabel}.`, 'Rs. 0.00']];

  autoTable(doc, {
    startY: cursorY + 2.5,
    margin: { left: margin, right: margin },
    head: [['Receipt Date', 'Receipt #', 'Payment Mode', 'Allocated Towards', 'Amount Received']],
    body: receiptRows,
    foot:
      statement.monthReceipts.length > 0
        ? [
            [
              '',
              '',
              '',
              `Total Payments Received (${statement.monthReceipts.length})`,
              formatINRPlain(statement.currentMonthPaid)
            ]
          ]
        : undefined,
    theme: 'grid',
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8
    },
    footStyles: {
      fillColor: [236, 253, 245],
      textColor: [6, 95, 70],
      fontStyle: 'bold',
      fontSize: 8
    },
    styles: {
      fontSize: 8,
      cellPadding: 2.5,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.25
    },
    columnStyles: {
      0: { cellWidth: 23 },
      1: { cellWidth: 28 },
      2: { cellWidth: 38 },
      3: { cellWidth: 65 },
      4: { cellWidth: 28, halign: 'right', fontStyle: 'bold' }
    },
    didParseCell: data => {
      if (data.section === 'foot' && data.column.index === 4) {
        data.cell.styles.halign = 'right';
      }
    }
  });

  cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 25) + 8;

  // Balance Due Words & Payment Details Box (if balance > 0)
  if (cursorY > 250) {
    doc.addPage();
    cursorY = 18;
  }

  if (statement.closingBalance > 0.01) {
    doc.setFillColor(254, 242, 242);
    doc.setDrawColor(252, 165, 165);
    doc.roundedRect(margin, cursorY, contentWidth, 14, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(153, 27, 27);
    doc.text(
      `Closing Balance Payable: ${formatINRPlain(statement.closingBalance)}`,
      margin + 4,
      cursorY + 5.5
    );
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(127, 29, 29);
    doc.text(`In Words: ${numberToWords(statement.closingBalance)}`, margin + 4, cursorY + 10.5);
    cursorY += 18;

    // Bank / UPI details if configured
    const hasBizBank = hasConfiguredBankDetails(bizSettings.financial);
    const upi = bizSettings.financial?.upiId || settings.upiId;
    const bankLines: string[] = [];
    if (hasBizBank) {
      if (bizSettings.financial.accountHolderName) {
        bankLines.push(`Account Name: ${bizSettings.financial.accountHolderName}`);
      }
      if (bizSettings.financial.bankName) {
        bankLines.push(
          `Bank: ${bizSettings.financial.bankName}${
            bizSettings.financial.branchName ? ` (${bizSettings.financial.branchName})` : ''
          }`
        );
      }
      if (bizSettings.financial.accountNumber || bizSettings.financial.ifscCode) {
        bankLines.push(
          [
            bizSettings.financial.accountNumber ? `A/C No: ${bizSettings.financial.accountNumber}` : '',
            bizSettings.financial.ifscCode ? `IFSC: ${bizSettings.financial.ifscCode}` : ''
          ]
            .filter(Boolean)
            .join('   |   ')
        );
      }
    } else if (settings.bankDetails) {
      bankLines.push(`Bank Details: ${settings.bankDetails}`);
    }
    if (upi) {
      bankLines.push(`UPI ID: ${upi}`);
    }

    if (bankLines.length > 0 && cursorY < 268) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(51, 65, 85);
      doc.text('Payment Remittance Details:', margin, cursorY);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(71, 85, 105);
      bankLines.forEach((line, idx) => {
        doc.text(line, margin, cursorY + 4.5 + idx * 4);
      });
    }
  } else {
    doc.setFillColor(236, 253, 245);
    doc.setDrawColor(167, 243, 208);
    doc.roundedRect(margin, cursorY, contentWidth, 12, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(6, 95, 70);
    doc.text(
      `Account Settled — Thank you! All fees up to ${formatDate(statement.periodEnd)} have been received in full.`,
      margin + 4,
      cursorY + 7.2
    );
  }
}

/**
 * Generates and downloads a single child's Monthly Parent Statement PDF.
 */
export async function generateParentStatementPdf(
  statement: MonthlyParentStatementData,
  settings?: InvoiceSettings,
  options: { includeFullHistory?: boolean; statusFilter?: StatementStatusFilter } = {}
): Promise<jsPDF> {
  const resolvedSettings = settings || getStoredInvoiceSettings() || defaultInvoiceSettings;
  const bizSettings = await getBusinessSettings();

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  renderStatementPageOnPdf(doc, statement, resolvedSettings, bizSettings, options);

  // Page footer on all pages
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(14, 283, 196, 283);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `${resolvedSettings.centreName || 'Little Buds Child Care Centre'} • Computer-Generated Monthly Parent Statement`,
      14,
      288
    );
    doc.text(`Page ${i} of ${totalPages}`, 196, 288, { align: 'right' });
  }

  return doc;
}

/**
 * Generates a single combined PDF packet containing monthly statements
 * for multiple children (one child starting cleanly on each new page).
 */
export async function generateBatchParentStatementsPdf(
  statements: MonthlyParentStatementData[],
  settings?: InvoiceSettings,
  options: { includeFullHistory?: boolean; statusFilter?: StatementStatusFilter } = {}
): Promise<jsPDF> {
  const resolvedSettings = settings || getStoredInvoiceSettings() || defaultInvoiceSettings;
  const bizSettings = await getBusinessSettings();

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  statements.forEach((stmt, index) => {
    if (index > 0) doc.addPage();
    renderStatementPageOnPdf(doc, stmt, resolvedSettings, bizSettings, options);
  });

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(14, 283, 196, 283);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `${resolvedSettings.centreName || 'Little Buds Child Care Centre'} • Monthly Parent Statements Packet`,
      14,
      288
    );
    doc.text(`Page ${i} of ${totalPages}`, 196, 288, { align: 'right' });
  }

  return doc;
}

/**
 * Exports a single child's Monthly Parent Statement to a professionally formatted Excel (.xlsx) workbook.
 */
export async function exportParentStatementExcel(
  statement: MonthlyParentStatementData,
  options: { includeFullHistory?: boolean; statusFilter?: StatementStatusFilter } = {}
): Promise<void> {
  const { includeFullHistory = false, statusFilter = 'ALL' } = options;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Little Buds Child Care Centre';
  workbook.created = new Date();

  const ws = workbook.addWorksheet('Parent Statement');
  let rowIdx = addExecutiveReportHeader(ws, {
    title: `Monthly Parent Fee Statement — ${statement.student.name}`,
    subtitle: `Parent / Guardian: ${statement.student.guardianName || '—'}`,
    colSpan: 7,
    periodLabel: `${statement.monthLabel} (${formatDate(statement.periodStart)} to ${formatDate(statement.periodEnd)})`,
    tagline: `Statement #: ${statement.statementNumber}  |  Status: ${statement.overallStatus}`
  });

  // Summary section
  styleSectionHeaderRow(ws.getRow(rowIdx), 7, 'Account Summary');
  rowIdx++;

  const summaryPairs: [string, number][] = [
    ['Opening Balance (Brought Forward)', statement.openingBalance],
    [`${statement.monthLabel} Fee Charges`, statement.currentMonthBilled],
    [`Payments Received in ${statement.monthLabel}`, statement.currentMonthPaid],
    ['Closing Balance Payable', statement.closingBalance]
  ];

  summaryPairs.forEach(([label, val], idx) => {
    const r = ws.getRow(rowIdx);
    r.getCell(1).value = label;
    r.getCell(2).value = val;
    r.getCell(2).numFmt = NUMBER_FORMATS.currency;
    if (idx === summaryPairs.length - 1) {
      styleTotalRow(r, 7, { fillColor: EXCEL_COLORS.indigoSubtle });
    } else {
      styleDataRow(r, 7, idx % 2 === 1);
    }
    rowIdx++;
  });

  rowIdx++;

  // Fee Charges & Status Table
  const feeSource = includeFullHistory
    ? statement.allFeesUpToEnd
    : [...statement.priorPendingFees, ...statement.currentMonthFees];
  const lines = filterStatementFeeLines(feeSource, statusFilter);

  styleSectionHeaderRow(
    ws.getRow(rowIdx),
    7,
    includeFullHistory ? 'Complete Fee History' : `Fee Charges & Status — ${statement.monthLabel}`
  );
  rowIdx++;

  const feeHeader = ws.getRow(rowIdx);
  ['Due Date', 'Fee Item', 'Billing Basis', 'Billed (₹)', 'Paid (₹)', 'Balance Due (₹)', 'Status'].forEach(
    (h, idx) => {
      feeHeader.getCell(idx + 1).value = h;
    }
  );
  styleHeaderRow(feeHeader, 7);
  rowIdx++;

  lines.forEach((line, idx) => {
    const r = ws.getRow(rowIdx);
    r.getCell(1).value = formatDate(line.dueDate);
    r.getCell(2).value = `${line.description}${line.isPriorPeriod ? ' (Prior Month)' : ''}`;
    r.getCell(3).value = line.billingMeta;
    r.getCell(4).value = line.billedAmount;
    r.getCell(5).value = line.paidTotalAsOfEnd;
    r.getCell(6).value = line.balanceDue;
    r.getCell(7).value = line.status;
    [4, 5, 6].forEach(c => {
      r.getCell(c).numFmt = NUMBER_FORMATS.currency;
    });
    styleDataRow(r, 7, idx % 2 === 1);
    rowIdx++;
  });

  const feeTotalRow = ws.getRow(rowIdx);
  feeTotalRow.getCell(2).value = 'Total';
  feeTotalRow.getCell(4).value = lines.reduce((s, l) => s + l.billedAmount, 0);
  feeTotalRow.getCell(5).value = lines.reduce((s, l) => s + l.paidTotalAsOfEnd, 0);
  feeTotalRow.getCell(6).value = lines.reduce((s, l) => s + l.balanceDue, 0);
  [4, 5, 6].forEach(c => {
    feeTotalRow.getCell(c).numFmt = NUMBER_FORMATS.currency;
  });
  styleTotalRow(feeTotalRow, 7);
  rowIdx += 2;

  // Payment Receipts Table
  styleSectionHeaderRow(ws.getRow(rowIdx), 7, `Payment Receipts — ${statement.monthLabel}`);
  rowIdx++;

  const recHeader = ws.getRow(rowIdx);
  ['Receipt Date', 'Receipt #', 'Payment Mode', 'Allocated Against', 'Amount Received (₹)', '', ''].forEach(
    (h, idx) => {
      recHeader.getCell(idx + 1).value = h;
    }
  );
  styleHeaderRow(recHeader, 7);
  rowIdx++;

  statement.monthReceipts.forEach((rec, idx) => {
    const r = ws.getRow(rowIdx);
    r.getCell(1).value = formatDate(rec.date);
    r.getCell(2).value = rec.receiptNumber;
    r.getCell(3).value = rec.referenceNumber ? `${rec.paymentMode} (${rec.referenceNumber})` : rec.paymentMode;
    r.getCell(4).value = rec.allocatedSummary;
    r.getCell(5).value = rec.amount;
    r.getCell(5).numFmt = NUMBER_FORMATS.currency;
    styleDataRow(r, 7, idx % 2 === 1);
    rowIdx++;
  });

  if (statement.monthReceipts.length > 0) {
    const recTotal = ws.getRow(rowIdx);
    recTotal.getCell(4).value = 'Total Payments Received';
    recTotal.getCell(5).value = statement.currentMonthPaid;
    recTotal.getCell(5).numFmt = NUMBER_FORMATS.currency;
    styleTotalRow(recTotal, 7);
  }

  autoFitWorksheetColumns(ws);
  setupSheetViews(ws, 6);

  const buffer = await workbook.xlsx.writeBuffer();
  const safeName = statement.student.name.replace(/[^a-zA-Z0-9]+/g, '_');
  saveAs(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    }),
    `Parent_Statement_${safeName}_${statement.monthKey}.xlsx`
  );
}

/**
 * Formats a clean WhatsApp message summary for sending the statement to a parent.
 */
export function formatWhatsAppStatementMessage(statement: MonthlyParentStatementData): string {
  const parentName = statement.student.guardianName || 'Parent';
  const lines = [
    `Dear ${parentName},`,
    ``,
    `Here is the *Monthly Fee Statement* for *${statement.student.name}* for *${statement.monthLabel}* from *Little Buds Child Care Centre*:`,
    ``,
    `• Opening Balance (B/F): ${formatINRSymbol(statement.openingBalance)}`,
    `• ${statement.monthLabel} Fee Charges: ${formatINRSymbol(statement.currentMonthBilled)}`,
    `• Payments Received: ${formatINRSymbol(statement.currentMonthPaid)}`,
    `• *Closing Balance Payable: ${formatINRSymbol(statement.closingBalance)}*`,
    `• Account Status: *${statement.overallStatus}*`,
    ``,
    statement.closingBalance > 0.01
      ? `Please find the detailed PDF statement attached. Kindly clear the pending balance at your convenience.`
      : `Thank you for your timely payment! Please find the detailed PDF statement attached for your records.`,
    ``,
    `Warm regards,`,
    `Little Buds Child Care Centre`
  ];
  return lines.join('\n');
}

export function getWhatsAppStatementUrl(statement: MonthlyParentStatementData): string | null {
  const rawPhone = statement.student.guardianContact || statement.student.emergencyContact || '';
  const cleanPhone = normalizeWhatsAppNumber(rawPhone);
  if (!cleanPhone) return null;
  const msg = encodeURIComponent(formatWhatsAppStatementMessage(statement));
  return `https://wa.me/${cleanPhone}?text=${msg}`;
}
