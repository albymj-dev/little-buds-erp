import React, { useState, useMemo, useEffect } from 'react';
import {
  FileText,
  Download,
  Printer,
  Search,
  MessageSquare,
  FileSpreadsheet,
  Calendar,
  CheckCircle2,
  Clock,
  AlertCircle,
  Users,
  FolderDown
} from 'lucide-react';
import { format } from 'date-fns';
import { Fee, Student, FeeReceipt } from '../types';
import { InvoiceSettings } from '../utils/invoicePdf';
import { formatDate } from '../utils/dateUtils';
import {
  StatementStatusFilter,
  MonthlyParentStatementData,
  buildMonthlyParentStatement,
  filterStatementFeeLines,
  formatStatementMonthLabel,
  formatINRSymbol,
  generateParentStatementPdf,
  generateBatchParentStatementsPdf,
  exportParentStatementExcel,
  getWhatsAppStatementUrl
} from '../utils/parentStatementPdf';

interface ParentStatementsManagerProps {
  fees: Fee[];
  students: Student[];
  receipts: FeeReceipt[];
  invoiceSettings: InvoiceSettings;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
}

export const ParentStatementsManager: React.FC<ParentStatementsManagerProps> = ({
  fees,
  students,
  receipts,
  invoiceSettings,
  onToast
}) => {
  const currentMonthKey = format(new Date(), 'yyyy-MM');
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonthKey);
  const [statusFilter, setStatusFilter] = useState<StatementStatusFilter>('ALL');
  const [includeFullHistory, setIncludeFullHistory] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);
  const [isExportingBatch, setIsExportingBatch] = useState<boolean>(false);
  const [isExportingExcel, setIsExportingExcel] = useState<boolean>(false);

  // Build available quick-select months from fees + receipts + current month
  const availableMonths = useMemo(() => {
    const set = new Set<string>([currentMonthKey]);
    fees.forEach(f => {
      const d = f.dueDate || f.issueDate || (f.createdAt ? f.createdAt.split('T')[0] : '');
      if (d && d.length >= 7) set.add(d.slice(0, 7));
    });
    receipts.forEach(r => {
      if (r.receiptDate && r.receiptDate.length >= 7) set.add(r.receiptDate.slice(0, 7));
    });
    return Array.from(set).sort().reverse();
  }, [fees, receipts, currentMonthKey]);

  // Ensure every student from students list (plus any student only present in fees) is represented
  const allRosterStudents = useMemo<Student[]>(() => {
    const byId = new Map<string, Student>();
    const byName = new Map<string, Student>();

    students.forEach(s => {
      if (s.id) byId.set(s.id, s);
      byName.set(s.name.trim().toLowerCase(), s);
    });

    fees.forEach(f => {
      const idMatch = f.studentId && byId.has(f.studentId);
      const nameMatch = byName.has(f.studentName.trim().toLowerCase());
      if (!idMatch && !nameMatch) {
        const synthetic: Student = {
          id: f.studentId || `fee-student-${f.studentName.trim().toLowerCase().replace(/\s+/g, '-')}`,
          name: f.studentName,
          dob: '',
          age: 0,
          guardianName: f.guardianName || f.parentName || 'Parent / Guardian',
          guardianContact: f.guardianContact || '',
          admissionDate: '',
          allergies: 'None',
          address: f.address
        };
        byId.set(synthetic.id!, synthetic);
        byName.set(synthetic.name.trim().toLowerCase(), synthetic);
      }
    });

    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [students, fees]);

  // Build statements for all students for the selected month
  const allStatements = useMemo<MonthlyParentStatementData[]>(() => {
    return allRosterStudents.map(student =>
      buildMonthlyParentStatement(student, fees, receipts, selectedMonth)
    );
  }, [allRosterStudents, fees, receipts, selectedMonth]);

  // Filtered roster list
  const filteredStatements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allStatements.filter(st => {
      const matchesSearch =
        !q ||
        st.student.name.toLowerCase().includes(q) ||
        (st.student.guardianName && st.student.guardianName.toLowerCase().includes(q)) ||
        (st.student.guardianContact && st.student.guardianContact.toLowerCase().includes(q));

      const matchesStatus =
        statusFilter === 'ALL'
          ? true
          : statusFilter === 'PENDING'
          ? st.closingBalance > 0.01
          : st.closingBalance <= 0.01 && (st.currentMonthPaid > 0 || st.totalPaidUpToEnd > 0);

      return matchesSearch && matchesStatus;
    });
  }, [allStatements, searchQuery, statusFilter]);

  // Keep a valid selected student
  useEffect(() => {
    if (filteredStatements.length === 0) return;
    const stillVisible = filteredStatements.some(s => s.student.id === selectedStudentId);
    if (!stillVisible) {
      // Prefer first student with activity or dues
      const withActivity = filteredStatements.find(s => s.overallStatus !== 'No Activity');
      setSelectedStudentId((withActivity || filteredStatements[0]).student.id || '');
    }
  }, [filteredStatements, selectedStudentId]);

  const activeStatement = useMemo(
    () =>
      allStatements.find(s => s.student.id === selectedStudentId) ||
      filteredStatements[0] ||
      null,
    [allStatements, filteredStatements, selectedStudentId]
  );

  // Portfolio KPIs across all parents for the selected month
  const kpis = useMemo(() => {
    const activeCount = allStatements.filter(s => s.overallStatus !== 'No Activity').length;
    const totalBilled = allStatements.reduce((s, st) => s + st.currentMonthBilled, 0);
    const totalPaid = allStatements.reduce((s, st) => s + st.currentMonthPaid, 0);
    const totalClosingDue = allStatements.reduce((s, st) => s + st.closingBalance, 0);
    const pendingParents = allStatements.filter(s => s.closingBalance > 0.01).length;
    const settledParents = allStatements.filter(s => s.overallStatus === 'Settled').length;
    return { activeCount, totalBilled, totalPaid, totalClosingDue, pendingParents, settledParents };
  }, [allStatements]);

  // Download Individual PDF
  const handleDownloadPdf = async (stmt: MonthlyParentStatementData) => {
    setIsExportingPdf(true);
    try {
      const doc = await generateParentStatementPdf(stmt, invoiceSettings, {
        includeFullHistory,
        statusFilter
      });
      const safeName = stmt.student.name.replace(/[^a-zA-Z0-9]+/g, '_');
      doc.save(`Parent_Statement_${safeName}_${stmt.monthKey}.pdf`);
      onToast('success', `Downloaded ${stmt.monthLabel} statement PDF for ${stmt.student.name}.`);
    } catch (err) {
      console.error('Failed to generate parent statement PDF', err);
      onToast('error', 'Could not generate statement PDF. Please try again.');
    } finally {
      setIsExportingPdf(false);
    }
  };

  // Download Combined Batch PDF for all active statements in month
  const handleDownloadBatchPdf = async () => {
    const targets = filteredStatements.filter(s => s.overallStatus !== 'No Activity');
    if (targets.length === 0) {
      onToast('info', `No statements with fee activity or dues found for ${formatStatementMonthLabel(selectedMonth)}.`);
      return;
    }
    setIsExportingBatch(true);
    try {
      const doc = await generateBatchParentStatementsPdf(targets, invoiceSettings, {
        includeFullHistory,
        statusFilter
      });
      doc.save(`All_Parent_Statements_${selectedMonth}.pdf`);
      onToast(
        'success',
        `Downloaded combined PDF packet with ${targets.length} parent statement${targets.length === 1 ? '' : 's'}.`
      );
    } catch (err) {
      console.error('Batch parent statement PDF error', err);
      onToast('error', 'Failed to generate batch statements PDF.');
    } finally {
      setIsExportingBatch(false);
    }
  };

  // Download Excel
  const handleDownloadExcel = async (stmt: MonthlyParentStatementData) => {
    setIsExportingExcel(true);
    try {
      await exportParentStatementExcel(stmt, { includeFullHistory, statusFilter });
      onToast('success', `Downloaded Excel statement for ${stmt.student.name}.`);
    } catch (err) {
      console.error('Excel statement export error', err);
      onToast('error', 'Failed to export Excel statement.');
    } finally {
      setIsExportingExcel(false);
    }
  };

  // Print Statement (opens PDF blob in print view or triggers print)
  const handlePrintStatement = async (stmt: MonthlyParentStatementData) => {
    try {
      const doc = await generateParentStatementPdf(stmt, invoiceSettings, {
        includeFullHistory,
        statusFilter
      });
      doc.autoPrint();
      const blobUrl = doc.output('bloburl');
      const link = document.createElement('a');
      link.href = String(blobUrl);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      onToast('info', `Opened print-ready statement for ${stmt.student.name}.`);
    } catch (err) {
      console.error('Failed to print statement', err);
      onToast('error', 'Could not open print preview.');
    }
  };

  // Share via WhatsApp (triggers PDF download + WhatsApp link)
  const handleShareWhatsApp = async (stmt: MonthlyParentStatementData) => {
    const waUrl = getWhatsAppStatementUrl(stmt);
    if (!waUrl) {
      onToast('error', `No parent WhatsApp/phone number saved for ${stmt.student.name}.`);
      return;
    }
    const link = document.createElement('a');
    link.href = waUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    await handleDownloadPdf(stmt);
  };

  // Compute displayed lines for the active preview
  const displayedFeeLines = useMemo(() => {
    if (!activeStatement) return [];
    const base = includeFullHistory
      ? activeStatement.allFeesUpToEnd
      : [...activeStatement.priorPendingFees, ...activeStatement.currentMonthFees];
    return filterStatementFeeLines(base, statusFilter);
  }, [activeStatement, includeFullHistory, statusFilter]);

  const renderStatusText = (status: string) => {
    if (status === 'Paid') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Paid
        </span>
      );
    }
    if (status === 'Partially Paid') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Partial
        </span>
      );
    }
    if (status === 'Overdue') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Overdue
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700">
        <Clock className="w-3.5 h-3.5 shrink-0" />
        Pending
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Top Toolbar: Period, Status Filter, History Toggle & Batch Download */}
      <div className="bg-white border border-stone-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-stone-500 shrink-0" />
            <label htmlFor="statement-month-input" className="text-xs font-semibold text-stone-700 whitespace-nowrap">
              Statement Month
            </label>
            <input
              id="statement-month-input"
              type="month"
              value={selectedMonth}
              onChange={e => e.target.value && setSelectedMonth(e.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-900 focus:border-[#558B2F] focus:outline-none focus:ring-2 focus:ring-[#558B2F]/20"
            />
            {availableMonths.length > 1 && (
              <select
                aria-label="Quick select month"
                value={availableMonths.includes(selectedMonth) ? selectedMonth : ''}
                onChange={e => e.target.value && setSelectedMonth(e.target.value)}
                className="rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs text-stone-700 focus:border-[#558B2F] focus:outline-none"
              >
                <option value="" disabled>
                  Quick Jump
                </option>
                {availableMonths.map(m => (
                  <option key={m} value={m}>
                    {formatStatementMonthLabel(m)}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="h-5 w-px bg-stone-200 hidden sm:block" />

          {/* Interactive Segmented Status Filter */}
          <div className="flex items-center p-0.5 bg-stone-100 rounded-lg border border-stone-200/80">
            {(
              [
                { key: 'ALL', label: 'All Statuses' },
                { key: 'PENDING', label: 'Pending Due' },
                { key: 'PAID', label: 'Paid Only' }
              ] as const
            ).map(opt => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setStatusFilter(opt.key)}
                className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === opt.key
                    ? 'bg-white text-stone-900 shadow-2xs'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-stone-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeFullHistory}
              onChange={e => setIncludeFullHistory(e.target.checked)}
              className="rounded border-stone-300 text-[#558B2F] focus:ring-[#558B2F]"
            />
            <span>Include full fee history</span>
          </label>
        </div>

        <button
          type="button"
          onClick={handleDownloadBatchPdf}
          disabled={isExportingBatch || kpis.activeCount === 0}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-stone-800 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <FolderDown className="w-4 h-4 text-[#558B2F]" />
          <span>{isExportingBatch ? 'Building Packet...' : 'Download All Statements (PDF)'}</span>
        </button>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <div className="text-xs font-medium text-stone-500">Statements in {formatStatementMonthLabel(selectedMonth)}</div>
          <div className="mt-1.5 text-2xl font-bold text-stone-900 tabular-nums">{kpis.activeCount}</div>
          <div className="mt-1 text-xs text-stone-500">
            {kpis.settledParents} settled · {kpis.pendingParents} with balance due
          </div>
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <div className="text-xs font-medium text-stone-500">Billed in {formatStatementMonthLabel(selectedMonth)}</div>
          <div className="mt-1.5 text-2xl font-bold text-stone-900 tabular-nums">{formatINRSymbol(kpis.totalBilled)}</div>
          <div className="mt-1 text-xs text-stone-500">New fee assignments this month</div>
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <div className="text-xs font-medium text-stone-500">Received in {formatStatementMonthLabel(selectedMonth)}</div>
          <div className="mt-1.5 text-2xl font-bold text-emerald-700 tabular-nums">{formatINRSymbol(kpis.totalPaid)}</div>
          <div className="mt-1 text-xs text-stone-500">Parent receipts collected</div>
        </div>

        <div className="bg-white border border-stone-200 rounded-xl p-4">
          <div className="text-xs font-medium text-stone-500">Closing Balance Payable</div>
          <div
            className={`mt-1.5 text-2xl font-bold tabular-nums ${
              kpis.totalClosingDue > 0.01 ? 'text-rose-700' : 'text-emerald-700'
            }`}
          >
            {formatINRSymbol(kpis.totalClosingDue)}
          </div>
          <div className="mt-1 text-xs text-stone-500">Pending dues as of month end</div>
        </div>
      </div>

      {/* Master-Detail Statement Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Roster: Parents & Children */}
        <div className="lg:col-span-4 bg-white border border-stone-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-stone-200 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-stone-500" />
                <span>Children & Parents</span>
              </h2>
              <span className="text-xs text-stone-500 tabular-nums">
                {filteredStatements.length} of {allStatements.length}
              </span>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search child, parent, or phone..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-stone-300 bg-stone-50/60 text-xs text-stone-900 focus:bg-white focus:border-[#558B2F] focus:outline-none focus:ring-2 focus:ring-[#558B2F]/20"
              />
            </div>
          </div>

          <div className="divide-y divide-stone-100 max-h-[680px] overflow-y-auto">
            {filteredStatements.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-sm font-medium text-stone-700">No matching parent statements</p>
                <p className="text-xs text-stone-500 mt-1">
                  Try switching the status filter to &ldquo;All Statuses&rdquo; or clearing your search.
                </p>
              </div>
            ) : (
              filteredStatements.map(stmt => {
                const isSelected = activeStatement?.student.id === stmt.student.id;
                const hasDue = stmt.closingBalance > 0.01;
                return (
                  <div
                    key={stmt.student.id || stmt.student.name}
                    onClick={() => setSelectedStudentId(stmt.student.id || '')}
                    role="button"
                    tabIndex={0}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedStudentId(stmt.student.id || '');
                      }
                    }}
                    className={`w-full text-left px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                      isSelected ? 'bg-emerald-50/70' : 'hover:bg-stone-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-sm font-semibold truncate ${
                            isSelected ? 'text-[#3F6A22]' : 'text-stone-900'
                          }`}
                        >
                          {stmt.student.name}
                        </span>
                      </div>
                      <div className="text-xs text-stone-500 truncate mt-0.5">
                        {stmt.student.guardianName || 'Parent / Guardian'}
                        {stmt.overallStatus !== 'No Activity' && (
                          <>
                            {' · '}
                            <span className={hasDue ? 'text-rose-700 font-medium' : 'text-emerald-700 font-medium'}>
                              {hasDue ? 'Balance Due' : 'Settled'}
                            </span>
                          </>
                        )}
                        {stmt.overallStatus === 'No Activity' && ' · No Activity'}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right">
                        <div
                          className={`text-xs font-bold tabular-nums ${
                            hasDue ? 'text-rose-700' : 'text-stone-700'
                          }`}
                        >
                          {formatINRSymbol(stmt.closingBalance)}
                        </div>
                        <div className="text-[11px] text-stone-400 tabular-nums">
                          Paid {formatINRSymbol(stmt.currentMonthPaid)}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          handleDownloadPdf(stmt);
                        }}
                        className="p-1.5 text-stone-400 hover:text-[#558B2F] hover:bg-white rounded-lg transition-colors"
                        title={`Download ${stmt.monthLabel} PDF for ${stmt.student.name}`}
                      >
                        <Download className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Detail Pane: Live Parent Statement Preview & Actions */}
        <div className="lg:col-span-8 space-y-4">
          {!activeStatement ? (
            <div className="bg-white border border-stone-200 rounded-xl p-12 text-center">
              <FileText className="w-8 h-8 text-stone-300 mx-auto mb-3" />
              <h3 className="text-sm font-bold text-stone-800">Select a child to preview their monthly statement</h3>
              <p className="text-xs text-stone-500 mt-1">
                Monthly statements summarize carried-forward dues, current month fee charges, receipts collected, and paid/pending statuses.
              </p>
            </div>
          ) : (
            <div className="bg-white border border-stone-200 rounded-xl overflow-hidden">
              {/* Action Bar */}
              <div className="px-6 py-4 bg-stone-50/70 border-b border-stone-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs text-stone-500">
                    {activeStatement.statementNumber} · {activeStatement.monthLabel}
                  </div>
                  <h3 className="text-base font-bold text-stone-900">
                    {activeStatement.student.name}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadPdf(activeStatement)}
                    disabled={isExportingPdf}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#558B2F] hover:bg-[#436D25] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Download className="w-4 h-4" />
                    <span>{isExportingPdf ? 'Generating...' : 'Download PDF'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDownloadExcel(activeStatement)}
                    disabled={isExportingExcel}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-stone-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                    <span>Excel</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handlePrintStatement(activeStatement)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-stone-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                  >
                    <Printer className="w-4 h-4 text-stone-600" />
                    <span>Print</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleShareWhatsApp(activeStatement)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                  >
                    <MessageSquare className="w-4 h-4 text-emerald-700" />
                    <span>WhatsApp</span>
                  </button>
                </div>
              </div>

              {/* Statement Body */}
              <div className="p-6 space-y-6">
                {/* Centre + Parent Identity Split */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pb-5 border-b border-stone-200">
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-[#558B2F]">
                      {invoiceSettings.centreName || 'Little Buds Child Care Centre'}
                    </div>
                    <div className="text-lg font-bold text-stone-900">
                      Monthly Fee Statement
                    </div>
                    <div className="text-xs text-stone-500">
                      Period: {formatDate(activeStatement.periodStart)} to {formatDate(activeStatement.periodEnd)}
                      {' · '}
                      Generated {formatDate(activeStatement.generatedDate)}
                    </div>
                  </div>

                  <div className="md:text-right space-y-1">
                    <div className="text-xs text-stone-500">Parent / Guardian</div>
                    <div className="text-sm font-bold text-stone-900">
                      {activeStatement.student.guardianName || 'Parent / Guardian'}
                    </div>
                    <div className="text-xs text-stone-600">
                      {activeStatement.student.guardianContact || activeStatement.student.emergencyContact || 'No contact on file'}
                      {activeStatement.student.age ? ` · Age ${activeStatement.student.age} yrs` : ''}
                    </div>
                    {activeStatement.student.address && (
                      <div className="text-xs text-stone-500">{activeStatement.student.address}</div>
                    )}
                  </div>
                </div>

                {/* 4-Column Statement Balance Reconciliation */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-5 border-b border-stone-200">
                  <div>
                    <div className="text-xs text-stone-500">Opening Balance (B/F)</div>
                    <div className="mt-1 text-base font-bold text-stone-900 tabular-nums">
                      {formatINRSymbol(activeStatement.openingBalance)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-stone-500">{activeStatement.monthLabel} Charges</div>
                    <div className="mt-1 text-base font-bold text-stone-900 tabular-nums">
                      {formatINRSymbol(activeStatement.currentMonthBilled)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-stone-500">Payments Received</div>
                    <div className="mt-1 text-base font-bold text-emerald-700 tabular-nums">
                      − {formatINRSymbol(activeStatement.currentMonthPaid)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-stone-500">Closing Balance Due</div>
                    <div
                      className={`mt-1 text-base font-bold tabular-nums ${
                        activeStatement.closingBalance > 0.01 ? 'text-rose-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatINRSymbol(activeStatement.closingBalance)}
                    </div>
                  </div>
                </div>

                {/* Section 1: Fee History & Status Table */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-bold text-stone-900">
                      {includeFullHistory
                        ? `Complete Fee History (Up to ${formatDate(activeStatement.periodEnd)})`
                        : `Fee Charges & Status — ${activeStatement.monthLabel}`}
                    </h4>
                    <div className="text-xs text-stone-500 tabular-nums">
                      {activeStatement.paidCount} paid · {activeStatement.partialCount} partial ·{' '}
                      {activeStatement.pendingCount + activeStatement.overdueCount} pending
                    </div>
                  </div>

                  <div className="overflow-x-auto border border-stone-200 rounded-lg">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-stone-50 border-b border-stone-200 text-xs font-semibold text-stone-600">
                          <th className="py-2.5 px-3 whitespace-nowrap">Due Date</th>
                          <th className="py-2.5 px-3">Fee Description</th>
                          <th className="py-2.5 px-3 text-right whitespace-nowrap">Billed</th>
                          <th className="py-2.5 px-3 text-right whitespace-nowrap">Paid</th>
                          <th className="py-2.5 px-3 text-right whitespace-nowrap">Balance</th>
                          <th className="py-2.5 px-3 text-right whitespace-nowrap">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 text-xs">
                        {displayedFeeLines.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-8 px-4 text-center text-stone-500">
                              <div>No fee items recorded for {activeStatement.monthLabel} under this filter.</div>
                              {!includeFullHistory && activeStatement.allFeesUpToEnd.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setIncludeFullHistory(true)}
                                  className="mt-2 text-xs font-semibold text-[#558B2F] hover:underline"
                                >
                                  Show full fee history ({activeStatement.allFeesUpToEnd.length} prior entries)
                                </button>
                              )}
                            </td>
                          </tr>
                        ) : (
                          displayedFeeLines.map(line => (
                            <tr key={line.id} className="hover:bg-stone-50/70 transition-colors">
                              <td className="py-2.5 px-3 text-stone-700 whitespace-nowrap tabular-nums">
                                {formatDate(line.dueDate)}
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="font-semibold text-stone-900">
                                  {line.description}
                                  {line.isPriorPeriod && (
                                    <span className="ml-1.5 text-[11px] font-normal text-stone-500">
                                      (Prior Month)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-stone-500">
                                  {line.billingMeta}
                                  {line.receiptRefs.length > 0 && ` · Ref: ${line.receiptRefs.join(', ')}`}
                                </div>
                                {line.notes && (
                                  <div className="text-[11px] text-stone-500 italic mt-0.5">{line.notes}</div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right font-medium text-stone-900 tabular-nums whitespace-nowrap">
                                {formatINRSymbol(line.billedAmount)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-medium text-emerald-700 tabular-nums whitespace-nowrap">
                                {formatINRSymbol(line.paidTotalAsOfEnd)}
                              </td>
                              <td
                                className={`py-2.5 px-3 text-right font-semibold tabular-nums whitespace-nowrap ${
                                  line.balanceDue > 0.01 ? 'text-rose-700' : 'text-stone-400'
                                }`}
                              >
                                {formatINRSymbol(line.balanceDue)}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                {renderStatusText(line.status)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                      {displayedFeeLines.length > 0 && (
                        <tfoot>
                          <tr className="bg-stone-50 border-t border-stone-200 text-xs font-bold text-stone-900">
                            <td colSpan={2} className="py-2.5 px-3">
                              Total ({displayedFeeLines.length} item{displayedFeeLines.length === 1 ? '' : 's'})
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                              {formatINRSymbol(displayedFeeLines.reduce((s, l) => s + l.billedAmount, 0))}
                            </td>
                            <td className="py-2.5 px-3 text-right text-emerald-700 tabular-nums whitespace-nowrap">
                              {formatINRSymbol(displayedFeeLines.reduce((s, l) => s + l.paidTotalAsOfEnd, 0))}
                            </td>
                            <td className="py-2.5 px-3 text-right text-rose-700 tabular-nums whitespace-nowrap">
                              {formatINRSymbol(displayedFeeLines.reduce((s, l) => s + l.balanceDue, 0))}
                            </td>
                            <td className="py-2.5 px-3" />
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                </div>

                {/* Section 2: Payment Receipts Recorded in Period */}
                <div className="space-y-2.5">
                  <h4 className="text-sm font-bold text-stone-900">
                    Payment Receipts Received in {activeStatement.monthLabel}
                  </h4>

                  <div className="overflow-x-auto border border-stone-200 rounded-lg">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-stone-50 border-b border-stone-200 text-xs font-semibold text-stone-600">
                          <th className="py-2.5 px-3 whitespace-nowrap">Receipt Date</th>
                          <th className="py-2.5 px-3 whitespace-nowrap">Receipt #</th>
                          <th className="py-2.5 px-3">Payment Mode</th>
                          <th className="py-2.5 px-3">Allocated Towards</th>
                          <th className="py-2.5 px-3 text-right whitespace-nowrap">Amount Paid</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 text-xs">
                        {activeStatement.monthReceipts.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-6 px-4 text-center text-stone-500">
                              No payments received during {activeStatement.monthLabel}.
                            </td>
                          </tr>
                        ) : (
                          activeStatement.monthReceipts.map(rec => (
                            <tr key={rec.id} className="hover:bg-stone-50/70 transition-colors">
                              <td className="py-2.5 px-3 text-stone-700 whitespace-nowrap tabular-nums">
                                {formatDate(rec.date)}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-semibold text-stone-800 whitespace-nowrap">
                                {rec.receiptNumber}
                              </td>
                              <td className="py-2.5 px-3 text-stone-700">
                                {rec.paymentMode}
                                {rec.referenceNumber && (
                                  <span className="text-stone-400"> · {rec.referenceNumber}</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-stone-600">{rec.allocatedSummary}</td>
                              <td className="py-2.5 px-3 text-right font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                                {formatINRSymbol(rec.amount)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
