'use client';

import { useState, type ReactNode } from 'react';
import {
  ArrowRight,
  Banknote,
  CircleAlert,
  LayoutGrid,
  List,
  ReceiptText,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react';
import { api, download, useApi, type ApiState } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { fmtDate, label, money } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { useQuery } from '@/lib/useQuery';

type FilterChipKey = 'all' | 'review' | 'verified' | 'exceptions';
type RegisterTabKey = 'register' | 'components' | 'loans';
type StepState = 'done' | 'current' | 'upcoming';
type CardTone = 'blue' | 'amber' | 'green' | 'red';

interface PayrollRunSummary {
  id: string;
  code: string;
  period: string;
  status: string;
  employeeCount: number;
  grossTotal: number;
  netTotal: number;
}

interface PayrollRunDetail {
  id: string;
  code: string;
  period: string;
  status: string;
  preparedBy?: string | null;
  approvedBy?: string | null;
  lockedAt?: string | null;
  publishedAt?: string | null;
  summary: {
    gross: number;
    deductions: number;
    net: number;
    exceptions: number;
  };
}

interface PayrollLineItem {
  id: string;
  employeeId?: string;
  employeeCode?: string;
  employeeName: string;
  gross: number;
  deductions: number;
  netPay: number;
  check: 'verified' | 'missing_bank' | 'ot_included' | 'negative_net';
  flags: string[];
  earnings?: Array<{ name: string; amount: number }>;
  deductionItems?: Array<{ name: string; amount: number }>;
  ytdNet?: number;
}

interface SalaryComponentRow {
  _id: string;
  name: string;
  type: string;
  calculation: string;
  value: number;
  effectiveFrom: string;
  version: number;
}

interface LoanRow {
  _id: string;
  employee?: string;
  kind: string;
  principal: number;
  monthlyInstallment: number;
  balance: number;
  status: string;
}

interface MyPayslipRow {
  id: string;
  period: string;
  gross: number;
  netPay: number;
  publishedAt?: string;
}

const STEP_ORDER: Array<{ key: string; label: string }> = [
  { key: 'draft', label: '1. Draft' },
  { key: 'calculated', label: '2. Calculated' },
  { key: 'review', label: '3. Review' },
  { key: 'pending_approval', label: '4. Pending Approval' },
  { key: 'approved', label: '5. Approved' },
  { key: 'locked', label: '6. Locked' },
];

const CHECK_LABELS: Record<PayrollLineItem['check'], string> = {
  verified: 'Verified',
  missing_bank: 'Missing Bank',
  ot_included: 'OT Included',
  negative_net: 'Negative Net',
};

const FILTER_ITEMS: Array<{ key: FilterChipKey; label: string }> = [
  { key: 'all', label: 'All Runs' },
  { key: 'review', label: 'Review' },
  { key: 'verified', label: 'Verified' },
  { key: 'exceptions', label: 'Exceptions' },
];

const REGISTER_TABS: Array<{ key: RegisterTabKey; label: string }> = [
  { key: 'register', label: 'Payroll Register' },
  { key: 'components', label: 'Salary Components & Tax' },
  { key: 'loans', label: 'Loans & Advances' },
];

// YTD display in the payslip box omits decimals to match the Figma card layout.
function formatWholeDollars(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount);
}

function getCurrentUserId(user: unknown): string | null {
  if (!user || typeof user !== 'object') return null;
  const u = user as { id?: string; _id?: string };
  return u.id || u._id || null;
}

function renderCardIcon(tone: CardTone) {
  if (tone === 'blue') return <Wallet size={20} strokeWidth={1.8} />;
  if (tone === 'amber') return <ReceiptText size={20} strokeWidth={1.8} />;
  if (tone === 'green') return <Banknote size={20} strokeWidth={1.8} />;
  return <CircleAlert size={20} strokeWidth={1.8} />;
}

function stepStateOf(stepKey: string, runStatus: string): StepState {
  const currentIdx = STEP_ORDER.findIndex((s) => s.key === runStatus);
  const stepIdx = STEP_ORDER.findIndex((s) => s.key === stepKey);
  if (currentIdx === -1) return 'upcoming';
  if (stepIdx < currentIdx) return 'done';
  if (stepIdx === currentIdx) return 'current';
  return 'upcoming';
}

function filterLines(lines: PayrollLineItem[], filter: FilterChipKey): PayrollLineItem[] {
  if (filter === 'verified') {
    return lines.filter((line) => line.check === 'verified' || line.check === 'ot_included');
  }
  if (filter === 'exceptions') {
    return lines.filter(
      (line) => line.check === 'missing_bank' || line.check === 'negative_net'
    );
  }
  return lines;
}

// Local async state helper until client/src/components/ui.tsx lands on main.
function QueryBoundary<T>({
  state,
  emptyCheck,
  emptyText,
  children,
}: {
  state: ApiState<T>;
  emptyCheck?: (data: T) => boolean;
  emptyText?: string;
  children: (data: T) => ReactNode;
}) {
  if (state.loading && !state.data) {
    return <div className="pc-pay-state">Loading payroll data...</div>;
  }
  if (state.error) {
    if (state.error.status === 403) {
      return (
        <div className="pc-pay-state pc-pay-state-err">
          You do not have permission to view this payroll resource.
        </div>
      );
    }
    return (
      <div className="pc-pay-state pc-pay-state-err">
        <span>{state.error.message}</span>
        <button type="button" className="pc-pay-retry-btn" onClick={() => void state.reload()}>
          Retry
        </button>
      </div>
    );
  }
  if (!state.data || (emptyCheck && emptyCheck(state.data))) {
    return <div className="pc-pay-state">{emptyText || 'No records found.'}</div>;
  }
  return <>{children(state.data)}</>;
}

function ConfirmModal({
  title,
  message,
  confirmLabel,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="pc-pay-modal-backdrop" role="dialog" aria-modal="true" aria-label={title}>
      <div className="pc-pay-modal">
        <h3>{title}</h3>
        <p>{message}</p>
        <div className="pc-pay-modal-actions">
          <button type="button" className="pc-pay-btn-outline" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="pc-pay-btn-primary" onClick={onConfirm} disabled={busy}>
            {busy ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function SummaryCards({
  run,
  employeeCount,
}: {
  run: PayrollRunDetail | null;
  employeeCount: number;
}) {
  const cards = [
    {
      key: 'gross',
      tone: 'blue' as CardTone,
      title: 'Gross Earnings',
      subtitle: run ? `${run.period} Run` : 'Current Run',
      footerLabel: 'Total',
      valueText: run ? money(run.summary.gross, { compact: true }) : '—',
      valueColor: '#0b1c30',
    },
    {
      key: 'deductions',
      tone: 'amber' as CardTone,
      title: 'Deductions',
      subtitle: 'Tax, PF & Loans',
      footerLabel: 'Total',
      valueText: run ? money(run.summary.deductions, { compact: true }) : '—',
      valueColor: '#0b1c30',
    },
    {
      key: 'net',
      tone: 'green' as CardTone,
      title: 'Net Payable',
      subtitle: `${employeeCount} Employees`,
      footerLabel: 'Net',
      valueText: run ? money(run.summary.net, { compact: true }) : '—',
      valueColor: '#0051d5',
    },
    {
      key: 'exceptions',
      tone: 'red' as CardTone,
      title: 'Exceptions',
      subtitle: 'Missing Bank Details',
      footerLabel: 'Flagged',
      valueText: run ? String(run.summary.exceptions) : '0',
      valueColor: '#ba1a1a',
    },
  ];

  return (
    <section className="pc-pay-cards" aria-label="Payroll run summary">
      {cards.map((card) => (
        <article key={card.key} className="pc-pay-card">
          <div className={`pc-pay-card-icon ${card.tone}`} aria-hidden="true">
            {renderCardIcon(card.tone)}
          </div>
          <div className="pc-pay-card-title">{card.title}</div>
          <div className="pc-pay-card-sub">{card.subtitle}</div>
          <div className="pc-pay-card-foot">
            <span className="pc-pay-card-foot-label">{card.footerLabel}</span>
            <span className="pc-pay-card-foot-value" style={{ color: card.valueColor }}>
              {card.valueText}
            </span>
          </div>
        </article>
      ))}
    </section>
  );
}

function RunStatusStepper({ status, isOwnRun }: { status: string; isOwnRun: boolean }) {
  return (
    <section
      className="pc-pay-stepper-card"
      aria-label="Controlled payroll state stepper"
    >
      <div className="pc-pay-steps-row">
        {STEP_ORDER.map((step, index) => {
          const state = stepStateOf(step.key, status);
          const text = state === 'current' ? `${step.label} (Current)` : step.label;
          return (
            <div key={step.key} className="pc-pay-step-wrap">
              {index > 0 && (
                <ArrowRight
                  size={13}
                  strokeWidth={1.75}
                  className="pc-pay-step-arrow"
                  aria-hidden="true"
                />
              )}
              <span className={`pc-pay-step-pill ${state}`}>{text}</span>
            </div>
          );
        })}
      </div>
      <p className="pc-pay-sod-note">
        {isOwnRun
          ? 'Segregation of Duties: Preparer cannot self-approve (this run was prepared by you)'
          : 'Segregation of Duties: Preparer cannot self-approve'}
      </p>
    </section>
  );
}

function EmployeeSelfServicePayslips() {
  const mine = useApi<{ items: MyPayslipRow[] }>('/payroll/payslips/mine');
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleDownload = async (slip: MyPayslipRow) => {
    try {
      await download(`/payroll/payslips/${slip.id}/download`, `payslip-${slip.period}.html`);
      setFeedback(`Downloaded payslip for ${slip.period}.`);
    } catch (err) {
      setFeedback(errorMessage(err));
    }
  };

  return (
    <div className="pc-pay-page">
      <header className="pc-pay-head">
        <div>
          <h1 className="pc-pay-title">My Payslips</h1>
          <p className="pc-pay-subtitle">
            View and download your published payslips (FR-PAY-08, FR-PAY-09). Full payroll runs require Payroll Officer or Finance Approver access.
          </p>
        </div>
      </header>
      {feedback && (
        <div className="pc-pay-notice" role="status">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)}>Dismiss</button>
        </div>
      )}
      <section className="pc-pay-register-card" style={{ gridColumn: 'span 12' }}>
        <h2 className="pc-pay-card-heading">Published Payslips</h2>
        <QueryBoundary
          state={mine}
          emptyCheck={(d) => d.items.length === 0}
          emptyText="No published payslips are available yet."
        >
          {(data) => (
            <div className="pc-pay-table-wrap">
              <table className="pc-pay-table">
                <thead>
                  <tr>
                    <th>Period</th>
                    <th className="num">Gross</th>
                    <th className="num">Net Pay</th>
                    <th>Published</th>
                    <th className="num">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((slip) => (
                    <tr key={slip.id}>
                      <td className="pc-pay-cell-emp">{slip.period}</td>
                      <td className="pc-pay-cell-num">{money(slip.gross)}</td>
                      <td className="pc-pay-cell-net">{money(slip.netPay)}</td>
                      <td>{fmtDate(slip.publishedAt)}</td>
                      <td className="pc-pay-cell-num">
                        <button
                          type="button"
                          className="pc-pay-btn-outline"
                          onClick={() => void handleDownload(slip)}
                        >
                          Download
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </QueryBoundary>
      </section>
    </div>
  );
}

export default function Payroll() {
  const { user, can } = useAuth();
  const [query, setQuery] = useQuery();
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [selectedLineId, setSelectedLineId] = useState<string>('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [confirmAction, setConfirmAction] = useState<'submit' | 'lock' | null>(null);
  const [busy, setBusy] = useState(false);

  const canRead = can('payroll.read');
  const canPrepare = can('payroll.prepare');
  const canApprove = can('payroll.approve');
  const canExport = can('payroll.export');

  const activeFilter = (query.get('filter') as FilterChipKey) || 'all';
  const activeTab = (query.get('tab') as RegisterTabKey) || 'register';
  const requestedRunId = query.get('run');

  const runsApi = useApi<{ items: PayrollRunSummary[] }>(
    canRead ? '/payroll/runs?limit=50' : null
  );
  const activeRunId = requestedRunId || runsApi.data?.items[0]?.id || null;

  const runApi = useApi<PayrollRunDetail>(
    canRead && activeRunId ? `/payroll/runs/${activeRunId}` : null,
    [activeRunId]
  );
  const linesApi = useApi<{ items: PayrollLineItem[] }>(
    canRead && activeRunId ? `/payroll/runs/${activeRunId}/lines?limit=100` : null,
    [activeRunId]
  );
  const componentsApi = useApi<{ items: SalaryComponentRow[] }>(
    canRead && activeTab === 'components' ? '/payroll/components' : null,
    [activeTab]
  );
  const loansApi = useApi<{ items: LoanRow[] }>(
    canRead && activeTab === 'loans' ? '/payroll/loans' : null,
    [activeTab]
  );

  // Unauthorized for full payroll run -> fall back to Employee Self-Service payslips (UI-04).
  if (!canRead) {
    return <EmployeeSelfServicePayslips />;
  }

  const run = runApi.data ?? null;
  const allRuns = runsApi.data?.items ?? [];
  const allLines = linesApi.data?.items ?? [];
  const visibleLines = filterLines(allLines, activeFilter);
  const selectedLine =
    allLines.find((line) => line.id === selectedLineId) ?? visibleLines[0] ?? allLines[0] ?? null;

  const currentUserId = getCurrentUserId(user);
  const isOwnRun = Boolean(
    currentUserId && run?.preparedBy && String(run.preparedBy) === String(currentUserId)
  );

  // Submit is only allowed when run is in Review with zero exceptions and preparer permission.
  const canSubmitRun = Boolean(
    canPrepare && run && run.status === 'review' && run.summary.exceptions === 0
  );
  const canExportBank = Boolean(
    canExport && run && (run.status === 'approved' || run.status === 'locked')
  );
  const canExportJournal = Boolean(
    canExport && run && run.status !== 'draft' && run.status !== 'cancelled'
  );
  // SoD: preparer must never see lock/approve actions on their own payroll run.
  const canLockRun = Boolean(canApprove && run && run.status === 'approved' && !isOwnRun);

  const filterCounts: Record<FilterChipKey, number> = {
    all: allRuns.length,
    review: allRuns.filter((r) => r.status === 'review').length,
    verified: allLines.filter(
      (l) => l.check === 'verified' || l.check === 'ot_included'
    ).length,
    exceptions: run?.summary.exceptions ?? 0,
  };

  const setFilter = (next: FilterChipKey) => {
    setQuery((p) => p.set('filter', next));
  };

  const setTab = (next: RegisterTabKey) => {
    setQuery((p) => p.set('tab', next));
  };

  const handleExportBank = async () => {
    if (!run) return;
    try {
      await download(`/payroll/runs/${run.id}/export/bank`, `payroll-bank-${run.code}.csv`);
      setNotice({ text: `Exported bank file for ${run.code}.` });
    } catch (err) {
      setNotice({ text: errorMessage(err), error: true });
    }
  };

  const handleExportJournal = async () => {
    if (!run) return;
    try {
      await download(`/payroll/runs/${run.id}/export/journal`, `payroll-journal-${run.code}.csv`);
      setNotice({ text: `Exported accounting journal CSV for ${run.code}.` });
    } catch (err) {
      setNotice({ text: errorMessage(err), error: true });
    }
  };

  const executeConfirmedAction = async () => {
    if (!run || !confirmAction) return;
    setBusy(true);
    try {
      if (confirmAction === 'submit') {
        await api(`/payroll/runs/${run.id}/submit`, { method: 'POST', body: {} });
        setNotice({ text: `Submitted ${run.code} to Finance Approver.` });
      } else if (confirmAction === 'lock') {
        await api(`/payroll/runs/${run.id}/lock`, { method: 'POST', body: {} });
        setNotice({ text: `Locked ${run.code}, generated payslips, and updated loan balances.` });
      }
      setConfirmAction(null);
      await Promise.all([runsApi.reload(), runApi.reload(), linesApi.reload()]);
    } catch (err) {
      setNotice({ text: errorMessage(err), error: true });
      setConfirmAction(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pc-pay-page">
      <style>{`
        .pc-pay-page {
          background: #eff4ff;
          border-top-left-radius: 24px;
          color: #0b1c30;
          display: flex;
          flex-direction: column;
          font-family: var(--nf-body), 'Instrument Sans', sans-serif;
          gap: 24px;
          padding: 24px;
        }
        .pc-pay-head {
          align-items: flex-start;
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        .pc-pay-title {
          color: #0b1c30;
          font-family: var(--nf-head), 'Red Hat Text', sans-serif;
          font-size: 24px;
          font-weight: 700;
          letter-spacing: -0.25px;
          line-height: 32px;
          margin: 0;
        }
        .pc-pay-subtitle {
          color: #444650;
          font-size: 12px;
          font-weight: 400;
          letter-spacing: 0.1px;
          line-height: 16px;
          margin: 0;
        }
        .pc-pay-head-actions {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
        }
        .pc-pay-btn-outline {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          color: #0b1c30;
          cursor: pointer;
          font-size: 14px;
          font-weight: 500;
          letter-spacing: 0.1px;
          line-height: 20px;
          min-height: 38px;
          padding: 8px 16px;
        }
        .pc-pay-btn-outline:disabled {
          cursor: not-allowed;
          opacity: 0.5;
        }
        .pc-pay-btn-primary {
          background: #0051d5;
          border: 1px solid #0051d5;
          border-radius: 8px;
          color: #ffffff;
          cursor: pointer;
          font-size: 14px;
          font-weight: 500;
          letter-spacing: 0.1px;
          line-height: 20px;
          min-height: 36px;
          padding: 7px 16px;
        }
        .pc-pay-btn-primary:disabled {
          cursor: not-allowed;
          opacity: 0.55;
        }
        .pc-pay-notice {
          align-items: center;
          background: #ffffff;
          border: 1px solid #bfdbfe;
          border-radius: 10px;
          color: #1e40af;
          display: flex;
          font-size: 12px;
          font-weight: 500;
          justify-content: space-between;
          padding: 10px 14px;
        }
        .pc-pay-notice.err {
          background: #fef2f2;
          border-color: #fecaca;
          color: #991b1b;
        }
        .pc-pay-notice button {
          background: transparent;
          border: 0;
          color: inherit;
          cursor: pointer;
          font-size: 12px;
          font-weight: 600;
        }
        .pc-pay-filter-bar {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          justify-content: space-between;
          row-gap: 16px;
        }
        .pc-pay-chips {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          gap: 24px;
        }
        .pc-pay-chip {
          align-items: center;
          background: transparent;
          border: 0;
          color: #444650;
          cursor: pointer;
          display: inline-flex;
          font-size: 14px;
          font-weight: 500;
          gap: 8px;
          letter-spacing: 0.1px;
          line-height: 20px;
          padding: 0;
        }
        .pc-pay-chip.active {
          color: #0b1c30;
        }
        .pc-pay-chip-count {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          color: #444650;
          font-family: var(--nf-mono), 'Spline Sans Mono', monospace;
          font-size: 12px;
          font-weight: 400;
          line-height: 16px;
          padding: 4px 8px;
        }
        .pc-pay-chip.active .pc-pay-chip-count {
          border-color: #0051d5;
          color: #0051d5;
        }
        .pc-pay-view-controls {
          align-items: center;
          display: flex;
          gap: 4px;
        }
        .pc-pay-more-btn {
          align-items: center;
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          color: #444650;
          cursor: pointer;
          display: inline-flex;
          font-size: 12px;
          font-weight: 500;
          gap: 4px;
          height: 26px;
          letter-spacing: 0.2px;
          line-height: 16px;
          padding: 4px 8px;
        }
        .pc-pay-icon-toggle {
          align-items: center;
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 16px;
          color: #444650;
          cursor: pointer;
          display: inline-flex;
          height: 36px;
          justify-content: center;
          width: 36px;
        }
        .pc-pay-icon-toggle.active {
          border-color: #0051d5;
          color: #0051d5;
        }
        .pc-pay-cards {
          display: grid;
          gap: 24px;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          padding-top: 16px;
        }
        .pc-pay-card {
          background: #ffffff;
          border: 1px solid rgba(197, 198, 210, 0.25);
          border-radius: 16px;
          box-shadow: 0px 12px 32px -8px rgba(11, 28, 48, 0.07);
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 36px 16px 16px;
          position: relative;
        }
        .pc-pay-card-icon {
          align-items: center;
          border-radius: 9999px;
          box-shadow: 0px 6px 16px -2px rgba(11, 28, 48, 0.2);
          display: inline-flex;
          height: 44px;
          justify-content: center;
          left: 16px;
          position: absolute;
          top: -16px;
          width: 44px;
        }
        .pc-pay-card-icon.blue { background: #0051d5; color: #ffffff; }
        .pc-pay-card-icon.amber { background: #d97707; color: #0b1c30; }
        .pc-pay-card-icon.green { background: #15803d; color: #ffffff; }
        .pc-pay-card-icon.red { background: #ba1a1a; color: #ffffff; }
        .pc-pay-card-title {
          color: #0b1c30;
          font-family: var(--nf-head), 'Red Hat Text', sans-serif;
          font-size: 14px;
          font-weight: 600;
          line-height: 20px;
        }
        .pc-pay-card-sub {
          color: #444650;
          font-size: 12px;
          font-weight: 400;
          letter-spacing: 0.1px;
          line-height: 16px;
        }
        .pc-pay-card-foot {
          align-items: center;
          border-top: 1px solid #c5c6d2;
          display: flex;
          justify-content: space-between;
          padding-top: 8px;
        }
        .pc-pay-card-foot-label {
          color: #444650;
          font-size: 12px;
          line-height: 16px;
        }
        .pc-pay-card-foot-value {
          font-family: var(--nf-head), 'Red Hat Text', sans-serif;
          font-size: 14px;
          font-weight: 600;
          line-height: 20px;
        }
        .pc-pay-stepper-card {
          background: #ffffff;
          border: 1px solid rgba(197, 198, 210, 0.4);
          border-radius: 16px;
          box-shadow: 0px 8px 24px -6px rgba(11, 28, 48, 0.05);
          display: flex;
          flex-direction: column;
          gap: 16px;
          padding: 16px;
        }
        .pc-pay-steps-row {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
        }
        .pc-pay-step-wrap {
          align-items: center;
          display: inline-flex;
          gap: 8px;
        }
        .pc-pay-step-arrow { color: #444650; flex-shrink: 0; }
        .pc-pay-step-pill {
          border-radius: 9999px;
          font-size: 12px;
          font-weight: 500;
          letter-spacing: 0.2px;
          line-height: 16px;
          padding: 4px 8px;
          white-space: nowrap;
        }
        .pc-pay-step-pill.done { background: #dcfce7; color: #14532d; }
        .pc-pay-step-pill.current { background: #0051d5; color: #ffffff; }
        .pc-pay-step-pill.upcoming { background: #eff4ff; color: #444650; }
        .pc-pay-sod-note {
          color: #b45309;
          font-size: 11px;
          font-weight: 500;
          letter-spacing: 0.3px;
          line-height: 14px;
          margin: 0;
        }
        .pc-pay-bottom-grid {
          align-items: stretch;
          display: grid;
          gap: 24px;
          grid-template-columns: repeat(12, minmax(0, 1fr));
        }
        .pc-pay-register-card {
          background: #ffffff;
          border: 1px solid rgba(197, 198, 210, 0.4);
          border-radius: 16px;
          box-shadow: 0px 8px 24px -6px rgba(11, 28, 48, 0.05);
          display: flex;
          flex-direction: column;
          gap: 16px;
          grid-column: span 8;
          padding: 24px;
        }
        .pc-pay-payslip-card {
          background: #ffffff;
          border: 1px solid rgba(197, 198, 210, 0.4);
          border-radius: 16px;
          box-shadow: 0px 8px 24px -6px rgba(11, 28, 48, 0.05);
          display: flex;
          flex-direction: column;
          gap: 16px;
          grid-column: span 4;
          padding: 24px;
        }
        .pc-pay-card-heading {
          color: #0b1c30;
          font-family: var(--nf-head), 'Red Hat Text', sans-serif;
          font-size: 18px;
          font-weight: 600;
          line-height: 24px;
          margin: 0;
        }
        .pc-pay-tabs {
          border-bottom: 1px solid #c5c6d2;
          display: flex;
          flex-wrap: wrap;
          gap: 24px;
        }
        .pc-pay-tab {
          background: transparent;
          border: 0;
          border-bottom: 2px solid transparent;
          color: #444650;
          cursor: pointer;
          font-size: 14px;
          font-weight: 500;
          letter-spacing: 0.1px;
          line-height: 20px;
          margin-bottom: -1px;
          padding: 3px 0 11px;
        }
        .pc-pay-tab.active {
          border-bottom-color: #0051d5;
          color: #0b1c30;
        }
        .pc-pay-table-wrap { overflow-x: auto; width: 100%; }
        .pc-pay-table { border-collapse: collapse; width: 100%; }
        .pc-pay-table thead tr {
          background: #eff4ff;
          border-bottom: 1px solid #c5c6d2;
        }
        .pc-pay-table th {
          color: #444650;
          font-size: 12px;
          font-weight: 500;
          letter-spacing: 0.2px;
          line-height: 16px;
          padding: 13px 16px 11px;
          text-align: left;
          white-space: nowrap;
        }
        .pc-pay-table th.num { text-align: right; }
        .pc-pay-table tbody tr { cursor: pointer; }
        .pc-pay-table tbody tr + tr { border-top: 1px solid #c5c6d2; }
        .pc-pay-table tbody tr:hover { background: #f8faff; }
        .pc-pay-table tbody tr.selected { background: #f5f8ff; }
        .pc-pay-table td { padding: 16px; vertical-align: middle; white-space: nowrap; }
        .pc-pay-cell-emp {
          color: #0b1c30;
          font-size: 13px;
          font-weight: 600;
          line-height: 18px;
          padding-bottom: 19px;
          padding-top: 19px;
        }
        .pc-pay-cell-num {
          color: #0b1c30;
          font-size: 16px;
          font-weight: 400;
          line-height: 24px;
          text-align: right;
        }
        .pc-pay-cell-net {
          color: #0b1c30;
          font-size: 16px;
          font-weight: 600;
          line-height: 24px;
          text-align: right;
        }
        .pc-pay-badge-ok {
          background: #dcfce7;
          border-radius: 9999px;
          color: #14532d;
          display: inline-flex;
          font-size: 11px;
          font-weight: 500;
          line-height: 14px;
          padding: 2px 8px;
        }
        .pc-pay-badge-err {
          background: #ffdad6;
          border-radius: 9999px;
          color: #93000a;
          display: inline-flex;
          font-size: 11px;
          font-weight: 500;
          line-height: 14px;
          padding: 2px 8px;
        }
        .pc-pay-state {
          align-items: center;
          color: #444650;
          display: flex;
          font-size: 13px;
          gap: 12px;
          justify-content: center;
          padding: 24px 16px;
          text-align: center;
        }
        .pc-pay-state-err { color: #ba1a1a; }
        .pc-pay-retry-btn {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 6px;
          color: #0b1c30;
          cursor: pointer;
          font-size: 12px;
          padding: 4px 10px;
        }
        .pc-pay-payslip-box {
          background: #ffffff;
          border: 1px solid rgba(197, 198, 210, 0.7);
          border-radius: 16px;
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding: 16px;
        }
        .pc-pay-payslip-emp {
          color: #0b1c30;
          font-size: 13px;
          font-weight: 600;
          line-height: 18px;
        }
        .pc-pay-payslip-row {
          align-items: center;
          color: #0b1c30;
          display: flex;
          font-size: 12px;
          justify-content: space-between;
          line-height: 16px;
        }
        .pc-pay-payslip-row.deduction { color: #ba1a1a; }
        .pc-pay-payslip-total {
          align-items: center;
          border-top: 1px solid #c5c6d2;
          color: #0b1c30;
          display: flex;
          font-size: 13px;
          font-weight: 600;
          justify-content: space-between;
          line-height: 18px;
          padding-top: 5px;
        }
        .pc-pay-journal-btn {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          color: #0b1c30;
          cursor: pointer;
          font-size: 12px;
          font-weight: 500;
          line-height: 16px;
          padding: 5px 12px;
          text-align: center;
          width: 100%;
        }
        .pc-pay-journal-btn:disabled {
          cursor: not-allowed;
          opacity: 0.5;
        }
        .pc-pay-modal-backdrop {
          align-items: center;
          background: rgba(11, 28, 48, 0.45);
          display: flex;
          inset: 0;
          justify-content: center;
          padding: 16px;
          position: fixed;
          z-index: 40;
        }
        .pc-pay-modal {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 16px;
          box-shadow: 0 20px 45px rgba(11, 28, 48, 0.18);
          max-width: 440px;
          padding: 20px;
          width: 100%;
        }
        .pc-pay-modal h3 { margin: 0 0 8px; font-size: 16px; color: #0b1c30; }
        .pc-pay-modal p { margin: 0 0 16px; font-size: 13px; color: #444650; }
        .pc-pay-modal-actions { display: flex; gap: 8px; justify-content: flex-end; }
        @media (max-width: 1000px) {
          .pc-pay-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .pc-pay-register-card, .pc-pay-payslip-card { grid-column: span 12; }
        }
        @media (max-width: 600px) {
          .pc-pay-cards { grid-template-columns: 1fr; }
        }
      `}</style>

      <header className="pc-pay-head">
        <div>
          <h1 className="pc-pay-title">
            Payroll Run &amp; Payslips ({run?.code || 'No Active Run'})
          </h1>
          <p className="pc-pay-subtitle">
            Controlled payroll states, segregation-of-duties approval, bank/accounting export &amp; payslips (FR-PAY-01 – FR-PAY-18)
          </p>
        </div>

        <div className="pc-pay-head-actions">
          <button
            type="button"
            className="pc-pay-btn-outline"
            disabled={!canExportBank}
            title={!canExportBank ? 'Available when run is Approved or Locked' : undefined}
            onClick={() => void handleExportBank()}
          >
            Export Bank File
          </button>
          <button
            type="button"
            className="pc-pay-btn-primary"
            disabled={!canSubmitRun}
            title={
              !canSubmitRun
                ? 'Requires Payroll Officer role, Review status, and zero exceptions'
                : undefined
            }
            onClick={() => setConfirmAction('submit')}
          >
            Submit to Finance Approver
          </button>
          {canLockRun && (
            <button
              type="button"
              className="pc-pay-btn-outline"
              onClick={() => setConfirmAction('lock')}
            >
              Lock Payroll Run
            </button>
          )}
        </div>
      </header>

      {notice && (
        <div className={`pc-pay-notice ${notice.error ? 'err' : ''}`} role="status">
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      )}

      <div className="pc-pay-filter-bar">
        <div className="pc-pay-chips" role="group" aria-label="Payroll filters">
          {FILTER_ITEMS.map((item) => {
            const isActive = activeFilter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={`pc-pay-chip ${isActive ? 'active' : ''}`}
                onClick={() => setFilter(item.key)}
              >
                <span>{item.label}</span>
                <span className="pc-pay-chip-count">{filterCounts[item.key]}</span>
              </button>
            );
          })}
        </div>

        <div className="pc-pay-view-controls">
          <button
            type="button"
            className="pc-pay-more-btn"
            onClick={() => void runsApi.reload()}
          >
            <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>More</span>
          </button>
          <button
            type="button"
            className={`pc-pay-icon-toggle ${viewMode === 'grid' ? 'active' : ''}`}
            aria-label="Grid view"
            aria-pressed={viewMode === 'grid'}
            onClick={() => setViewMode('grid')}
          >
            <LayoutGrid size={17} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className={`pc-pay-icon-toggle ${viewMode === 'list' ? 'active' : ''}`}
            aria-label="List view"
            aria-pressed={viewMode === 'list'}
            onClick={() => setViewMode('list')}
          >
            <List size={17} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <SummaryCards run={run} employeeCount={allLines.length} />

      <RunStatusStepper status={run?.status || 'draft'} isOwnRun={isOwnRun} />

      <div className="pc-pay-bottom-grid">
        <section className="pc-pay-register-card" aria-label="Payroll register and components">
          <h2 className="pc-pay-card-heading">Payroll Register &amp; Components</h2>

          <div className="pc-pay-tabs" role="tablist" aria-label="Payroll views">
            {REGISTER_TABS.map((tab) => {
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`pc-pay-tab ${isActive ? 'active' : ''}`}
                  onClick={() => setTab(tab.key)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {activeTab === 'register' && (
            <QueryBoundary
              state={linesApi}
              emptyCheck={() => visibleLines.length === 0}
              emptyText="No payroll lines match this filter."
            >
              {() => (
                <div className="pc-pay-table-wrap">
                  <table className="pc-pay-table">
                    <thead>
                      <tr>
                        <th>Employee</th>
                        <th className="num">Gross</th>
                        <th className="num">Deductions</th>
                        <th className="num">Net Pay</th>
                        <th>Check</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleLines.map((line) => {
                        const isError =
                          line.check === 'missing_bank' || line.check === 'negative_net';
                        const isSelected = selectedLine?.id === line.id;
                        return (
                          <tr
                            key={line.id}
                            className={isSelected ? 'selected' : ''}
                            onClick={() => setSelectedLineId(line.id)}
                          >
                            <td className="pc-pay-cell-emp">{line.employeeName}</td>
                            <td className="pc-pay-cell-num">{money(line.gross)}</td>
                            <td className="pc-pay-cell-num">{money(line.deductions)}</td>
                            <td className="pc-pay-cell-net">{money(line.netPay)}</td>
                            <td>
                              <span className={isError ? 'pc-pay-badge-err' : 'pc-pay-badge-ok'}>
                                {CHECK_LABELS[line.check] || label(line.check)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </QueryBoundary>
          )}

          {activeTab === 'components' && (
            <QueryBoundary
              state={componentsApi}
              emptyCheck={(d) => d.items.length === 0}
              emptyText="No salary components configured yet."
            >
              {(d) => (
                <div className="pc-pay-table-wrap">
                  <table className="pc-pay-table">
                    <thead>
                      <tr>
                        <th>Component</th>
                        <th>Type</th>
                        <th>Calculation</th>
                        <th>Effective</th>
                        <th>Version</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.items.map((comp) => (
                        <tr key={comp._id}>
                          <td className="pc-pay-cell-emp">{comp.name}</td>
                          <td>{label(comp.type)}</td>
                          <td>{label(comp.calculation)}</td>
                          <td>{fmtDate(comp.effectiveFrom)}</td>
                          <td>
                            <span className="pc-pay-badge-ok">v{comp.version}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </QueryBoundary>
          )}

          {activeTab === 'loans' && (
            <QueryBoundary
              state={loansApi}
              emptyCheck={(d) => d.items.length === 0}
              emptyText="No active loans or salary advances."
            >
              {(d) => (
                <div className="pc-pay-table-wrap">
                  <table className="pc-pay-table">
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th className="num">Principal</th>
                        <th className="num">Installment</th>
                        <th className="num">Balance</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.items.map((loan) => (
                        <tr key={loan._id}>
                          <td className="pc-pay-cell-emp">{label(loan.kind)}</td>
                          <td className="pc-pay-cell-num">{money(loan.principal)}</td>
                          <td className="pc-pay-cell-num">{money(loan.monthlyInstallment)}</td>
                          <td className="pc-pay-cell-net">{money(loan.balance)}</td>
                          <td>
                            <span className="pc-pay-badge-ok">{label(loan.status)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </QueryBoundary>
          )}
        </section>

        <section className="pc-pay-payslip-card" aria-label="Payslip and reconciliation">
          <h2 className="pc-pay-card-heading">Payslip &amp; Reconciliation</h2>

          {selectedLine ? (
            <div className="pc-pay-payslip-box">
              <div className="pc-pay-payslip-emp">
                {selectedLine.employeeName} · {run?.period || '—'}
              </div>
              {selectedLine.earnings?.length ? (
                selectedLine.earnings.map((item) => (
                  <div key={item.name} className="pc-pay-payslip-row">
                    <span>{item.name}</span>
                    <span>{money(item.amount)}</span>
                  </div>
                ))
              ) : (
                <div className="pc-pay-payslip-row">
                  <span>Gross Earnings</span>
                  <span>{money(selectedLine.gross)}</span>
                </div>
              )}
              {selectedLine.deductionItems?.length ? (
                selectedLine.deductionItems.map((item) => (
                  <div key={item.name} className="pc-pay-payslip-row deduction">
                    <span>{item.name}</span>
                    <span>{money(-item.amount)}</span>
                  </div>
                ))
              ) : (
                <div className="pc-pay-payslip-row deduction">
                  <span>Total Deductions</span>
                  <span>{money(-selectedLine.deductions)}</span>
                </div>
              )}
              <div className="pc-pay-payslip-total">
                <span>
                  Net Pay (YTD {formatWholeDollars(selectedLine.ytdNet ?? selectedLine.netPay)})
                </span>
                <span>{money(selectedLine.netPay)}</span>
              </div>
            </div>
          ) : (
            <div className="pc-pay-state">Select an employee to preview payslip.</div>
          )}

          <button
            type="button"
            className="pc-pay-journal-btn"
            disabled={!canExportJournal}
            onClick={() => void handleExportJournal()}
          >
            Export Accounting Journal (CSV)
          </button>
        </section>
      </div>

      {confirmAction === 'submit' && run && (
        <ConfirmModal
          title="Submit Payroll for Approval"
          message={`Submit ${run.code} (${money(run.summary.net)} net) to Finance Approver? You will not be able to approve your own submission.`}
          confirmLabel="Submit Run"
          busy={busy}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => void executeConfirmedAction()}
        />
      )}

      {confirmAction === 'lock' && run && (
        <ConfirmModal
          title="Lock Payroll Run"
          message={`Locking ${run.code} is permanent: payslips will be generated, loan balances reduced, and no further recalculation will be permitted.`}
          confirmLabel="Lock Run"
          busy={busy}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => void executeConfirmedAction()}
        />
      )}
    </div>
  );
}
