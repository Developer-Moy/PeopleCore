'use client';

import { useState, type ReactNode } from 'react';
import {
  BellRing,
  CalendarClock,
  CircleCheck,
  LayoutGrid,
  List,
  SlidersHorizontal,
  Umbrella,
} from 'lucide-react';
import { api, useApi, type ApiState } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { fmtDate, fmtDateTime, label } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { useQuery } from '@/lib/useQuery';

type InboxFilterKey = 'all' | 'leave' | 'attendance' | 'payroll';
type ApprovalsTabKey = 'pending' | 'templates';
type CardTone = 'blue' | 'green' | 'amber' | 'red';

interface ApprovalSummary {
  pendingInbox: number;
  leave: number;
  timeCorrections: number;
  slaAlerts: number;
}

interface InboxItem {
  id: string;
  type: string;
  title: string;
  subtitle: string;
  step: number;
  totalSteps: number;
  status: string;
  requestedBy?: string | null;
  createdAt?: string;
  dueAt?: string;
  isOverdue: boolean;
}

interface InboxResponse {
  items: InboxItem[];
  counts: Record<InboxFilterKey, number>;
  total: number;
}

interface DelegationRow {
  _id: string;
  fromUserId: string;
  toUserId: string;
  startDate: string;
  endDate: string;
  types: string[];
  active: boolean;
}

interface TemplateRow {
  _id: string;
  event: string;
  version: number;
  channel: string;
  updatedAt?: string;
}

interface DeliveryRow {
  _id: string;
  event: string;
  email?: { status?: string; sentAt?: string };
  createdAt?: string;
}

const FILTER_ITEMS: Array<{ key: InboxFilterKey; label: string }> = [
  { key: 'all', label: 'All Inbox' },
  { key: 'leave', label: 'Leave' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'payroll', label: 'Payroll' },
];

function renderCardIcon(tone: CardTone) {
  if (tone === 'blue') return <CircleCheck size={20} strokeWidth={1.8} />;
  if (tone === 'green') return <Umbrella size={20} strokeWidth={1.8} />;
  if (tone === 'amber') return <CalendarClock size={20} strokeWidth={1.8} />;
  return <BellRing size={20} strokeWidth={1.8} />;
}

function badgeToneFor(type: string): 'amber' | 'blue' {
  return type === 'leave' ? 'amber' : 'blue';
}

function badgeLabelFor(type: string): string {
  const labels: Record<string, string> = {
    leave: 'Leave Request',
    profile_change: 'Profile Change',
    payroll: 'Payroll Run',
    attendance_correction: 'Time Correction',
    overtime: 'Overtime',
  };
  return labels[type] || label(type);
}

function isOwnRequest(item: InboxItem, user: unknown): boolean {
  if (!user || typeof user !== 'object' || !item.requestedBy) return false;
  const u = user as {
    id?: string;
    _id?: string;
    employee?: { id?: string; _id?: string } | string | null;
  };
  const userId = u.id || u._id;
  const empId =
    typeof u.employee === 'string'
      ? u.employee
      : u.employee?.id || u.employee?._id || null;
  const reqId = String(item.requestedBy);
  return reqId === String(userId) || (Boolean(empId) && reqId === String(empId));
}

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
    return <div className="pc-apr-state">Loading approvals...</div>;
  }
  if (state.error) {
    if (state.error.status === 403) {
      return (
        <div className="pc-apr-state pc-apr-state-err">
          You do not have permission to view this section.
        </div>
      );
    }
    return (
      <div className="pc-apr-state pc-apr-state-err">
        <span>{state.error.message}</span>
        <button type="button" className="pc-apr-retry-btn" onClick={() => void state.reload()}>
          Retry
        </button>
      </div>
    );
  }
  if (!state.data || (emptyCheck && emptyCheck(state.data))) {
    return <div className="pc-apr-state">{emptyText || 'No items found.'}</div>;
  }
  return <>{children(state.data)}</>;
}

function SummaryCards({ summary }: { summary: ApprovalSummary | null }) {
  const cards = [
    {
      key: 'pending-inbox',
      tone: 'blue' as CardTone,
      title: 'Pending Inbox',
      subtitle: 'SLA Target < 24h',
      footerLabel: 'Queue',
      valueText: summary ? String(summary.pendingInbox) : '0',
      valueColor: '#0b1c30',
    },
    {
      key: 'leave-approvals',
      tone: 'green' as CardTone,
      title: 'Leave Approvals',
      subtitle: 'Manager & HR Sign-Off',
      footerLabel: 'Open',
      valueText: summary ? String(summary.leave) : '0',
      valueColor: '#0b1c30',
    },
    {
      key: 'time-corrections',
      tone: 'amber' as CardTone,
      title: 'Time Corrections',
      subtitle: 'Missed Punches & OT',
      footerLabel: 'Open',
      valueText: summary ? String(summary.timeCorrections) : '0',
      valueColor: '#0b1c30',
    },
    {
      key: 'sla-alerts',
      tone: 'red' as CardTone,
      title: 'SLA Alerts',
      subtitle: 'Escalated > 24h',
      footerLabel: 'Urgent',
      valueText: summary ? String(summary.slaAlerts) : '0',
      valueColor: '#ba1a1a',
    },
  ];

  return (
    <section className="pc-apr-cards" aria-label="Approvals summary">
      {cards.map((card) => (
        <article key={card.key} className="pc-apr-card">
          <div className={`pc-apr-card-icon ${card.tone}`} aria-hidden="true">
            {renderCardIcon(card.tone)}
          </div>
          <div className="pc-apr-card-title">{card.title}</div>
          <div className="pc-apr-card-sub">{card.subtitle}</div>
          <div className="pc-apr-card-foot">
            <span className="pc-apr-card-foot-label">{card.footerLabel}</span>
            <span className="pc-apr-card-foot-value" style={{ color: card.valueColor }}>
              {card.valueText}
            </span>
          </div>
        </article>
      ))}
    </section>
  );
}

function DecisionModal({
  item,
  action,
  busy,
  onCancel,
  onConfirm,
}: {
  item: InboxItem;
  action: 'approve' | 'return' | 'reject';
  busy: boolean;
  onCancel: () => void;
  onConfirm: (comment: string) => void;
}) {
  const [comment, setComment] = useState('');
  const commentRequired = action === 'return' || action === 'reject';

  const title =
    action === 'approve'
      ? 'Confirm Approval'
      : action === 'return'
        ? 'Return with Comment'
        : 'Confirm Rejection';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (commentRequired && !comment.trim()) return;
    onConfirm(comment.trim());
  };

  return (
    <div className="pc-apr-modal-backdrop" role="dialog" aria-modal="true" aria-label={title}>
      <form className="pc-apr-modal" onSubmit={handleSubmit}>
        <h3>{title}</h3>
        <p className="pc-apr-modal-sub">{item.title}</p>
        {action === 'reject' && (
          <p className="pc-apr-modal-warn">
            Rejecting stops this approval step and sends payroll/leave items back for correction.
          </p>
        )}
        <label className="pc-apr-field">
          <span>{commentRequired ? 'Comment (required)' : 'Comment (optional)'}</span>
          <textarea
            rows={3}
            value={comment}
            required={commentRequired}
            onChange={(e) => setComment(e.target.value)}
            placeholder={
              commentRequired ? 'Explain the reason for returning or rejecting...' : 'Optional note...'
            }
          />
        </label>
        <div className="pc-apr-modal-actions">
          <button type="button" className="pc-apr-btn-return" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || (commentRequired && !comment.trim())}
            className={action === 'reject' ? 'pc-apr-btn-reject' : 'pc-apr-btn-approve'}
          >
            {busy
              ? 'Saving...'
              : action === 'approve'
                ? 'Approve'
                : action === 'return'
                  ? 'Return'
                  : 'Reject'}
          </button>
        </div>
      </form>
    </div>
  );
}

function DelegationModal({
  delegations,
  onClose,
  onCreated,
  onRemoved,
  onError,
}: {
  delegations: ApiState<{ items: DelegationRow[] }>;
  onClose: () => void;
  onCreated: (message: string) => void;
  onRemoved: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [toUserId, setToUserId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [types, setTypes] = useState<string[]>(['leave', 'attendance']);
  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggleType = (t: string) => {
    setTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toUserId.trim() || !startDate || !endDate || endDate < startDate) return;
    setBusy(true);
    try {
      await api('/approvals/delegations', {
        method: 'POST',
        body: { toUserId: toUserId.trim(), startDate, endDate, types },
      });
      await delegations.reload();
      onCreated('Approval delegation configured.');
      setToUserId('');
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (id: string) => {
    setBusy(true);
    try {
      await api(`/approvals/delegations/${id}`, { method: 'DELETE' });
      setPendingRemoveId(null);
      await delegations.reload();
      onRemoved('Approval delegation removed.');
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="pc-apr-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Configure Delegation"
    >
      <div className="pc-apr-modal wide">
        <h3>Configure Delegation</h3>
        <p className="pc-apr-modal-sub">
          Assign a stand-in approver for selected queues within a date range (FR-APR-02).
        </p>

        <form className="pc-apr-delegation-form" onSubmit={(e) => void handleCreate(e)}>
          <label className="pc-apr-field">
            <span>Delegate User ID</span>
            <input
              type="text"
              value={toUserId}
              required
              onChange={(e) => setToUserId(e.target.value)}
              placeholder="Target User ObjectId"
            />
          </label>
          <div className="pc-apr-delegation-dates">
            <label className="pc-apr-field">
              <span>Start Date</span>
              <input
                type="date"
                value={startDate}
                required
                onChange={(e) => setStartDate(e.target.value)}
              />
            </label>
            <label className="pc-apr-field">
              <span>End Date</span>
              <input
                type="date"
                value={endDate}
                min={startDate}
                required
                onChange={(e) => setEndDate(e.target.value)}
              />
            </label>
          </div>
          <div className="pc-apr-type-checks">
            {['leave', 'attendance', 'payroll'].map((t) => (
              <label key={t} className="pc-apr-check-label">
                <input
                  type="checkbox"
                  checked={types.includes(t)}
                  onChange={() => toggleType(t)}
                />
                <span>{label(t)}</span>
              </label>
            ))}
          </div>
          <div className="pc-apr-modal-actions">
            <button type="button" className="pc-apr-btn-return" onClick={onClose}>
              Close
            </button>
            <button type="submit" className="pc-apr-btn-primary" disabled={busy}>
              {busy ? 'Saving...' : 'Save Delegation'}
            </button>
          </div>
        </form>

        <div className="pc-apr-delegation-list">
          <strong>Existing Delegations</strong>
          <QueryBoundary
            state={delegations}
            emptyCheck={(d) => d.items.length === 0}
            emptyText="No active delegations."
          >
            {(d) => (
              <div className="pc-apr-del-rows">
                {d.items.map((row) => (
                  <div key={row._id} className="pc-apr-del-item">
                    <span>
                      To <code className="mono">{row.toUserId}</code> · {fmtDate(row.startDate)} –{' '}
                      {fmtDate(row.endDate)} ({row.active ? 'Active' : 'Inactive'})
                    </span>
                    {row.active && (
                      pendingRemoveId === row._id ? (
                        <span className="pc-apr-row-actions">
                          <button
                            type="button"
                            className="pc-apr-btn-return"
                            disabled={busy}
                            onClick={() => setPendingRemoveId(null)}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="pc-apr-btn-reject"
                            disabled={busy}
                            onClick={() => void handleRemove(row._id)}
                          >
                            Confirm Remove
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="pc-apr-btn-reject"
                          disabled={busy}
                          onClick={() => setPendingRemoveId(row._id)}
                        >
                          Remove
                        </button>
                      )
                    )}
                  </div>
                ))}
              </div>
            )}
          </QueryBoundary>
        </div>
      </div>
    </div>
  );
}

function TemplatesTab({
  canManage,
  templatesApi,
  deliveriesApi,
}: {
  canManage: boolean;
  templatesApi: ApiState<{ items: TemplateRow[] }>;
  deliveriesApi: ApiState<{ items: DeliveryRow[] }>;
}) {
  const [preview, setPreview] = useState<{ event: string; subject: string; body: string } | null>(
    null
  );
  const [previewError, setPreviewError] = useState<string | null>(null);

  if (!canManage) {
    return (
      <div className="pc-apr-state pc-apr-state-err">
        Managing notification templates and delivery logs requires HR Admin or System Admin access.
      </div>
    );
  }

  const deliveries = deliveriesApi.data?.items ?? [];

  const handlePreview = async (eventKey: string) => {
    setPreviewError(null);
    try {
      const res = await api<{ subject: string; body: string }>(
        `/approvals/templates/${encodeURIComponent(eventKey)}/preview`,
        {
          method: 'POST',
          body: {
            sampleData: {
              employeeName: 'Tariq Hassan',
              title: 'Annual Leave (21–24 Dec 2026)',
              requester: 'Tariq Hassan',
              status: 'Approved',
              approver: 'Nadia Rahman',
              period: 'Dec 2026',
              code: 'PR-2026-12',
            },
          },
        }
      );
      setPreview({ event: eventKey, subject: res.subject, body: res.body });
    } catch (err) {
      setPreviewError(errorMessage(err));
    }
  };

  return (
    <div className="pc-apr-templates-wrap">
      {previewError && <div className="pc-apr-state pc-apr-state-err">{previewError}</div>}
      <QueryBoundary
        state={templatesApi}
        emptyCheck={(d) => d.items.length === 0}
        emptyText="No notification templates found."
      >
        {(d) => (
          <div className="pc-apr-table-wrap">
            <table className="pc-apr-table">
              <thead>
                <tr>
                  <th>Template Name</th>
                  <th>Version</th>
                  <th>Channel</th>
                  <th>Status</th>
                  <th>Last Sent</th>
                  <th className="right">Action</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((row) => {
                  const latestDelivery = deliveries.find((dl) => dl.event === row.event);
                  const statusText = latestDelivery?.email?.status || 'active';
                  const badgeClass =
                    statusText === 'queued' || statusText === 'failed'
                      ? 'pc-apr-status-warn'
                      : 'pc-apr-status-ok';
                  return (
                    <tr key={row._id}>
                      <td className="pc-apr-cell-strong">{row.event}</td>
                      <td>v{row.version}</td>
                      <td>{label(row.channel)}</td>
                      <td>
                        <span className={badgeClass}>{label(statusText)}</span>
                      </td>
                      <td>{fmtDateTime(latestDelivery?.email?.sentAt || latestDelivery?.createdAt || row.updatedAt)}</td>
                      <td className="right">
                        <button
                          type="button"
                          className="pc-apr-btn-return"
                          onClick={() => void handlePreview(row.event)}
                        >
                          Preview
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </QueryBoundary>

      {preview && (
        <div className="pc-apr-preview-box" aria-label="Template preview">
          <div className="pc-apr-preview-head">
            <span>
              Preview · <strong>{preview.event}</strong>
            </span>
          </div>
          <div className="pc-apr-preview-subject">Subject: {preview.subject}</div>
          <div className="pc-apr-preview-body">{preview.body}</div>
        </div>
      )}
    </div>
  );
}

export default function Approvals() {
  const { user, can } = useAuth();
  const [query, setQuery] = useQuery();
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [delegationOpen, setDelegationOpen] = useState(false);
  const [decisionTarget, setDecisionTarget] = useState<{
    item: InboxItem;
    action: 'approve' | 'return' | 'reject';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const canAct = can('approval.act');
  const canManageTemplates = can('notification.template');

  const activeFilter = (query.get('filter') as InboxFilterKey) || 'all';
  const activeTab = (query.get('tab') as ApprovalsTabKey) || 'pending';

  const summaryApi = useApi<ApprovalSummary>(canAct ? '/approvals/summary' : null);
  const inboxApi = useApi<InboxResponse>(
    canAct
      ? `/approvals/inbox?limit=50${activeFilter !== 'all' ? `&type=${encodeURIComponent(activeFilter)}` : ''}`
      : null,
    [activeFilter]
  );
  const delegationsApi = useApi<{ items: DelegationRow[] }>(
    canAct && delegationOpen ? '/approvals/delegations' : null,
    [delegationOpen]
  );
  const templatesApi = useApi<{ items: TemplateRow[] }>(
    canAct && activeTab === 'templates' && canManageTemplates ? '/approvals/templates' : null,
    [activeTab, canManageTemplates]
  );
  const deliveriesApi = useApi<{ items: DeliveryRow[] }>(
    canAct && activeTab === 'templates' && canManageTemplates
      ? '/approvals/deliveries?limit=50'
      : null,
    [activeTab, canManageTemplates]
  );

  // Explicit unauthorized state (UI-04) for employees without approval authority.
  if (!canAct) {
    return (
      <div className="pc-apr-page">
        <header className="pc-apr-head">
          <div>
            <h1 className="pc-apr-title">Approvals Inbox &amp; Notifications</h1>
            <p className="pc-apr-subtitle">
              You do not have permission to act on approval queues (requires Manager, HR Admin, or Finance Approver role).
            </p>
          </div>
        </header>
      </div>
    );
  }

  const counts = inboxApi.data?.counts ?? { all: 0, leave: 0, attendance: 0, payroll: 0 };

  const submitDecision = async (comment: string) => {
    if (!decisionTarget) return;
    setBusy(true);
    try {
      const { item, action } = decisionTarget;
      await api(`/approvals/${item.id}/${action}`, {
        method: 'POST',
        body: comment ? { comment } : {},
      });
      setDecisionTarget(null);
      setNotice({ text: `${label(action)} recorded for "${item.title}".` });
      await Promise.all([summaryApi.reload(), inboxApi.reload()]);
    } catch (err) {
      setNotice({ text: errorMessage(err), error: true });
      setDecisionTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pc-apr-page">
      <style>{`
        .pc-apr-page {
          background: #eff4ff;
          border-top-left-radius: 24px;
          color: #0b1c30;
          display: flex;
          flex-direction: column;
          font-family: var(--nf-body), 'Instrument Sans', sans-serif;
          gap: 24px;
          padding: 24px;
        }
        .pc-apr-head {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          gap: 16px;
          justify-content: space-between;
        }
        .pc-apr-title {
          color: #0b1c30;
          font-family: var(--nf-head), 'Red Hat Text', sans-serif;
          font-size: 24px;
          font-weight: 700;
          letter-spacing: -0.25px;
          line-height: 32px;
          margin: 0;
        }
        .pc-apr-subtitle {
          color: #444650;
          font-size: 12px;
          font-weight: 400;
          letter-spacing: 0.1px;
          line-height: 16px;
          margin: 0;
        }
        .pc-apr-btn-primary {
          background: #0051d5;
          border: 1px solid #0051d5;
          border-radius: 8px;
          color: #ffffff;
          cursor: pointer;
          font-size: 14px;
          font-weight: 500;
          letter-spacing: 0.1px;
          line-height: 20px;
          padding: 7px 16px;
          white-space: nowrap;
        }
        .pc-apr-notice {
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
        .pc-apr-notice.err {
          background: #fef2f2;
          border-color: #fecaca;
          color: #991b1b;
        }
        .pc-apr-notice button {
          background: transparent;
          border: 0;
          color: inherit;
          cursor: pointer;
          font-size: 12px;
          font-weight: 600;
        }
        .pc-apr-filter-bar {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          justify-content: space-between;
          row-gap: 16px;
        }
        .pc-apr-chips {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          gap: 24px;
        }
        .pc-apr-chip {
          align-items: center;
          background: transparent;
          border: 0;
          color: #444650;
          cursor: pointer;
          display: inline-flex;
          font-size: 14px;
          font-weight: 500;
          gap: 8px;
          line-height: 20px;
          padding: 0;
        }
        .pc-apr-chip.active { color: #0b1c30; }
        .pc-apr-chip-count {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          color: #444650;
          font-family: var(--nf-mono), 'Spline Sans Mono', monospace;
          font-size: 12px;
          line-height: 16px;
          padding: 4px 8px;
        }
        .pc-apr-chip.active .pc-apr-chip-count {
          border-color: #0051d5;
          color: #0051d5;
        }
        .pc-apr-view-controls { align-items: center; display: flex; gap: 4px; }
        .pc-apr-more-btn {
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
          padding: 4px 8px;
        }
        .pc-apr-icon-toggle {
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
        .pc-apr-icon-toggle.active { border-color: #0051d5; color: #0051d5; }
        .pc-apr-cards {
          display: grid;
          gap: 24px;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          padding-top: 16px;
        }
        .pc-apr-card {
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
        .pc-apr-card-icon {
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
        .pc-apr-card-icon.blue { background: #0051d5; color: #ffffff; }
        .pc-apr-card-icon.green { background: #15803d; color: #ffffff; }
        .pc-apr-card-icon.amber { background: #d97707; color: #0b1c30; }
        .pc-apr-card-icon.red { background: #ba1a1a; color: #ffffff; }
        .pc-apr-card-title {
          color: #0b1c30;
          font-family: var(--nf-head), 'Red Hat Text', sans-serif;
          font-size: 14px;
          font-weight: 600;
          line-height: 20px;
        }
        .pc-apr-card-sub { color: #444650; font-size: 12px; line-height: 16px; }
        .pc-apr-card-foot {
          align-items: center;
          border-top: 1px solid #c5c6d2;
          display: flex;
          justify-content: space-between;
          padding-top: 8px;
        }
        .pc-apr-card-foot-label { color: #444650; font-size: 12px; line-height: 16px; }
        .pc-apr-card-foot-value {
          font-family: var(--nf-head), 'Red Hat Text', sans-serif;
          font-size: 14px;
          font-weight: 600;
          line-height: 20px;
        }
        .pc-apr-panel {
          background: #ffffff;
          border: 1px solid rgba(197, 198, 210, 0.4);
          border-radius: 16px;
          box-shadow: 0px 8px 24px -6px rgba(11, 28, 48, 0.05);
          display: flex;
          flex-direction: column;
          gap: 24px;
          padding: 24px;
        }
        .pc-apr-tabs { border-bottom: 1px solid #c5c6d2; display: flex; flex-wrap: wrap; gap: 24px; }
        .pc-apr-tab {
          background: transparent;
          border: 0;
          border-bottom: 2px solid transparent;
          color: #444650;
          cursor: pointer;
          font-size: 14px;
          font-weight: 500;
          line-height: 20px;
          margin-bottom: -1px;
          padding: 3px 0 11px;
        }
        .pc-apr-tab.active { border-bottom-color: #0051d5; color: #0b1c30; }
        .pc-apr-list { display: flex; flex-direction: column; gap: 16px; }
        .pc-apr-row {
          align-items: center;
          background: #eff4ff;
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          display: flex;
          flex-wrap: wrap;
          gap: 16px;
          justify-content: space-between;
          padding: 16px;
        }
        .pc-apr-row-main { display: flex; flex-direction: column; gap: 4px; }
        .pc-apr-row-top { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; }
        .pc-apr-tag {
          border-radius: 9999px;
          font-size: 11px;
          font-weight: 500;
          line-height: 14px;
          padding: 2px 8px;
          white-space: nowrap;
        }
        .pc-apr-tag.amber { background: #fef3c7; color: #78350f; }
        .pc-apr-tag.blue { background: #dbe1ff; color: #00174b; }
        .pc-apr-row-title { color: #0b1c30; font-size: 13px; font-weight: 600; line-height: 18px; }
        .pc-apr-row-sub { color: #444650; font-size: 12px; line-height: 16px; }
        .pc-apr-sod-inline { color: #b45309; font-size: 12px; font-weight: 500; }
        .pc-apr-row-actions { align-items: center; display: flex; gap: 8px; }
        .pc-apr-btn-approve {
          background: #15803d;
          border: 1px solid #15803d;
          border-radius: 8px;
          color: #ffffff;
          cursor: pointer;
          font-size: 12px;
          font-weight: 500;
          line-height: 16px;
          padding: 4px 16px;
        }
        .pc-apr-btn-return {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          color: #0b1c30;
          cursor: pointer;
          font-size: 12px;
          font-weight: 500;
          line-height: 16px;
          padding: 4px 16px;
        }
        .pc-apr-btn-reject {
          background: #ba1a1a;
          border: 1px solid #ba1a1a;
          border-radius: 8px;
          color: #ffffff;
          cursor: pointer;
          font-size: 12px;
          font-weight: 500;
          line-height: 16px;
          padding: 4px 16px;
        }
        .pc-apr-state {
          align-items: center;
          color: #444650;
          display: flex;
          font-size: 13px;
          gap: 12px;
          justify-content: center;
          padding: 24px 16px;
          text-align: center;
        }
        .pc-apr-state-err { color: #ba1a1a; }
        .pc-apr-retry-btn {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 6px;
          color: #0b1c30;
          cursor: pointer;
          font-size: 12px;
          padding: 4px 10px;
        }
        .pc-apr-templates-wrap { display: flex; flex-direction: column; gap: 16px; }
        .pc-apr-table-wrap { overflow-x: auto; width: 100%; }
        .pc-apr-table { border-collapse: collapse; width: 100%; }
        .pc-apr-table thead tr { background: #eff4ff; border-bottom: 1px solid #c5c6d2; }
        .pc-apr-table th {
          color: #444650;
          font-size: 12px;
          font-weight: 500;
          padding: 13px 16px 11px;
          text-align: left;
          white-space: nowrap;
        }
        .pc-apr-table th.right, .pc-apr-table td.right { text-align: right; }
        .pc-apr-table tbody tr + tr { border-top: 1px solid #c5c6d2; }
        .pc-apr-table td { color: #0b1c30; font-size: 13px; padding: 14px 16px; white-space: nowrap; }
        .pc-apr-cell-strong { font-weight: 600; }
        .pc-apr-status-ok {
          background: #dcfce7;
          border-radius: 9999px;
          color: #14532d;
          display: inline-flex;
          font-size: 11px;
          font-weight: 500;
          padding: 2px 8px;
        }
        .pc-apr-status-warn {
          background: #fef3c7;
          border-radius: 9999px;
          color: #78350f;
          display: inline-flex;
          font-size: 11px;
          font-weight: 500;
          padding: 2px 8px;
        }
        .pc-apr-preview-box {
          background: #eff4ff;
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          padding: 14px 16px;
        }
        .pc-apr-preview-head { font-size: 12px; }
        .pc-apr-preview-subject { font-size: 13px; font-weight: 600; }
        .pc-apr-preview-body { color: #444650; font-size: 12px; }
        .pc-apr-modal-backdrop {
          align-items: center;
          background: rgba(11, 28, 48, 0.45);
          display: flex;
          inset: 0;
          justify-content: center;
          padding: 16px;
          position: fixed;
          z-index: 40;
        }
        .pc-apr-modal {
          background: #ffffff;
          border: 1px solid #c5c6d2;
          border-radius: 16px;
          box-shadow: 0 20px 45px rgba(11, 28, 48, 0.18);
          display: flex;
          flex-direction: column;
          gap: 12px;
          max-width: 440px;
          padding: 20px;
          width: 100%;
        }
        .pc-apr-modal.wide { max-width: 560px; }
        .pc-apr-modal h3 { margin: 0; font-size: 16px; color: #0b1c30; }
        .pc-apr-modal-sub { margin: 0; font-size: 12px; color: #444650; }
        .pc-apr-modal-warn { margin: 0; font-size: 12px; color: #ba1a1a; }
        .pc-apr-field { display: flex; flex-direction: column; gap: 4px; }
        .pc-apr-field span { font-size: 12px; font-weight: 500; color: #444650; }
        .pc-apr-field input, .pc-apr-field textarea {
          border: 1px solid #c5c6d2;
          border-radius: 8px;
          color: #0b1c30;
          font-size: 13px;
          padding: 8px 10px;
          width: 100%;
        }
        .pc-apr-delegation-form { display: flex; flex-direction: column; gap: 12px; }
        .pc-apr-delegation-dates { display: grid; gap: 12px; grid-template-columns: 1fr 1fr; }
        .pc-apr-type-checks { display: flex; flex-wrap: wrap; gap: 16px; }
        .pc-apr-check-label { align-items: center; display: inline-flex; font-size: 12px; gap: 6px; }
        .pc-apr-modal-actions { display: flex; gap: 8px; justify-content: flex-end; }
        .pc-apr-delegation-list { border-top: 1px solid #c5c6d2; padding-top: 12px; font-size: 12px; }
        .pc-apr-del-rows { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
        .pc-apr-del-item {
          align-items: center;
          background: #eff4ff;
          border-radius: 8px;
          display: flex;
          justify-content: space-between;
          padding: 8px 10px;
        }
        @media (max-width: 1000px) {
          .pc-apr-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 600px) {
          .pc-apr-cards { grid-template-columns: 1fr; }
          .pc-apr-delegation-dates { grid-template-columns: 1fr; }
        }
      `}</style>

      <header className="pc-apr-head">
        <div>
          <h1 className="pc-apr-title">Approvals Inbox &amp; Notifications</h1>
          <p className="pc-apr-subtitle">
            Consolidated approver queue, delegation/escalation timers, and versioned notification templates (FR-APR-01 – FR-NOT-05)
          </p>
        </div>
        <button
          type="button"
          className="pc-apr-btn-primary"
          onClick={() => setDelegationOpen(true)}
        >
          Configure Delegation
        </button>
      </header>

      {notice && (
        <div className={`pc-apr-notice ${notice.error ? 'err' : ''}`} role="status">
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      )}

      <div className="pc-apr-filter-bar">
        <div className="pc-apr-chips" role="group" aria-label="Approval queue filters">
          {FILTER_ITEMS.map((item) => {
            const isActive = activeFilter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={`pc-apr-chip ${isActive ? 'active' : ''}`}
                onClick={() => setQuery((p) => p.set('filter', item.key))}
              >
                <span>{item.label}</span>
                <span className="pc-apr-chip-count">{counts[item.key]}</span>
              </button>
            );
          })}
        </div>

        <div className="pc-apr-view-controls">
          <button
            type="button"
            className="pc-apr-more-btn"
            onClick={() => void inboxApi.reload()}
          >
            <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>More</span>
          </button>
          <button
            type="button"
            className={`pc-apr-icon-toggle ${viewMode === 'grid' ? 'active' : ''}`}
            aria-label="Grid view"
            aria-pressed={viewMode === 'grid'}
            onClick={() => setViewMode('grid')}
          >
            <LayoutGrid size={17} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className={`pc-apr-icon-toggle ${viewMode === 'list' ? 'active' : ''}`}
            aria-label="List view"
            aria-pressed={viewMode === 'list'}
            onClick={() => setViewMode('list')}
          >
            <List size={17} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <SummaryCards summary={summaryApi.data} />

      <section className="pc-apr-panel" aria-label="Approvals and notification templates">
        <div className="pc-apr-tabs" role="tablist" aria-label="Approvals and Notifications">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pending'}
            className={`pc-apr-tab ${activeTab === 'pending' ? 'active' : ''}`}
            onClick={() => setQuery((p) => p.set('tab', 'pending'))}
          >
            Pending Approvals ({counts.all})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'templates'}
            className={`pc-apr-tab ${activeTab === 'templates' ? 'active' : ''}`}
            onClick={() => setQuery((p) => p.set('tab', 'templates'))}
          >
            Notification Delivery &amp; Templates
          </button>
        </div>

        {activeTab === 'pending' ? (
          <QueryBoundary
            state={inboxApi}
            emptyCheck={(d) => d.items.length === 0}
            emptyText="No pending approvals in this queue."
          >
            {(d) => (
              <div className="pc-apr-list">
                {d.items.map((item) => {
                  const ownRequest = isOwnRequest(item, user);
                  const stepLabel =
                    item.totalSteps > 1
                      ? `Step ${item.step} of ${item.totalSteps}`
                      : `Step ${item.step}`;
                  return (
                    <article key={item.id} className="pc-apr-row">
                      <div className="pc-apr-row-main">
                        <div className="pc-apr-row-top">
                          <span className={`pc-apr-tag ${badgeToneFor(item.type)}`}>
                            {badgeLabelFor(item.type)}
                          </span>
                          <span className="pc-apr-row-title">{item.title}</span>
                        </div>
                        <div className="pc-apr-row-sub">
                          {stepLabel}
                          {item.subtitle ? ` · ${item.subtitle}` : ''}
                          {item.dueAt ? ` · Due ${fmtDateTime(item.dueAt)}` : ''}
                        </div>
                      </div>

                      {ownRequest ? (
                        <span className="pc-apr-sod-inline">
                          Segregation of Duties: You cannot approve your own request
                        </span>
                      ) : (
                        <div className="pc-apr-row-actions">
                          <button
                            type="button"
                            className="pc-apr-btn-approve"
                            onClick={() => setDecisionTarget({ item, action: 'approve' })}
                          >
                            Approve
                          </button>
                          {item.type === 'leave' ? (
                            <button
                              type="button"
                              className="pc-apr-btn-return"
                              onClick={() => setDecisionTarget({ item, action: 'return' })}
                            >
                              Return with Comment
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="pc-apr-btn-reject"
                              onClick={() => setDecisionTarget({ item, action: 'reject' })}
                            >
                              Reject
                            </button>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </QueryBoundary>
        ) : (
          <TemplatesTab
            canManage={canManageTemplates}
            templatesApi={templatesApi}
            deliveriesApi={deliveriesApi}
          />
        )}
      </section>

      {decisionTarget && (
        <DecisionModal
          item={decisionTarget.item}
          action={decisionTarget.action}
          busy={busy}
          onCancel={() => setDecisionTarget(null)}
          onConfirm={(comment) => void submitDecision(comment)}
        />
      )}

      {delegationOpen && (
        <DelegationModal
          delegations={delegationsApi}
          onClose={() => setDelegationOpen(false)}
          onCreated={(msg) => setNotice({ text: msg })}
          onRemoved={(msg) => setNotice({ text: msg })}
          onError={(msg) => setNotice({ text: msg, error: true })}
        />
      )}
    </div>
  );
}
