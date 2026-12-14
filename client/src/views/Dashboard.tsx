'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { api, useApi } from '@/lib/api';
import { errorMessage } from '@/lib/forms';
import { COMPANY_TZ, fmtDate, fmtTime, label } from '@/lib/format';
import type { BalanceRow, Id, MyAttendanceData } from '@/lib/types';
import { Badge, CountBar, Empty, ErrorState, Icon, Loading, ModuleCard, Tabs, useToast, type BadgeColor } from '@/components/ui';

interface MyPayslip {
  runId: Id;
  code: string;
  period: string;
  net: number;
  gross: number;
  ytdNet?: number;
}

type AttentionGroup = 'leave_attendance' | 'onboarding' | 'payroll';

interface DashboardData {
  counts: { all: number; active: number; approvals: number; exceptions: number };
  modules: {
    approvals: number;
    openLeave: number;
    attendanceRate: number;
    payroll: { code: string; status: string; month: number; year: number } | null;
    onboardingProgress: number;
    probationDue: number;
    docExpiries: number;
    openRequisitions: number | null;
  };
  attention: Array<{
    id: Id;
    type: string;
    group: AttentionGroup;
    employee: string;
    title: string;
    summary?: string;
    details?: string;
    statusLabel: string;
    overdue?: boolean;
  }>;
  announcement: { id: Id; title: string; body: string; requiresAck: boolean; acknowledged: boolean } | null;
  upcoming: Array<{ date: string; title: string }>;
}

function MyAttendance() {
  const toast = useToast();
  const { data, reload, error } = useApi<MyAttendanceData>('/attendance/me');
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (error) return null;
  const checkedIn = data?.today?.checkedIn;
  const punch = async () => {
    setBusy(true);
    try {
      const r = await api<{ direction: string; at: string }>('/attendance/punch', { method: 'POST', body: { direction: checkedIn ? 'out' : 'in' } });
      toast(`Checked ${r.direction} at ${fmtTime(r.at)} (server time)`);
      reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: COMPANY_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(now);
  return (
    <section className="side-card" aria-label="My attendance">
      <div className="side-title">
        <span>My Attendance (ESS)</span>
        <Badge kind={checkedIn ? 'success' : ''}>{checkedIn ? 'Checked In' : 'Not Checked In'}</Badge>
      </div>
      <p className="mono muted" style={{ fontSize: 11, margin: '8px 0 12px' }} suppressHydrationWarning>
        {time} UTC+6 · {data?.today?.shift?.name || 'General'} Shift
      </p>
      <button className="btn primary block" disabled={busy || !data} onClick={punch}>
        {checkedIn ? 'Check Out (Server Time)' : 'Check In (Server Time)'}
      </button>
    </section>
  );
}

function MyLeaveAndPayslips() {
  const router = useRouter();
  const leave = useApi<{ myBalances: BalanceRow[] }>('/leave/summary');
  const slips = useApi<MyPayslip[]>('/payroll/payslips/me');
  const bal = (code: string) => leave.data?.myBalances?.find((b) => b.leaveType.code === code)?.available;
  const shown = (code: string) => {
    const v = bal(code);
    return v != null ? `${v.toFixed(1)} d` : '–';
  };
  const latest = slips.data?.[0];
  return (
    <section className="side-card" aria-label="My leave and payslips">
      <div className="side-title">My Leave &amp; Payslips</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, margin: '12px 0' }}>
        <div className="mini-tile"><div className="l">Annual</div><div className="v">{shown('ANNUAL')}</div></div>
        <div className="mini-tile"><div className="l">Sick</div><div className="v">{shown('SICK')}</div></div>
      </div>
      {latest ? (
        <button className="btn block" style={{ justifyContent: 'space-between', fontSize: 12 }} onClick={() => router.push('/payroll?tab=mine')}>
          {latest.period} Payslip <Icon name="download" size={16} />
        </button>
      ) : (
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>No payslips published yet.</p>
      )}
    </section>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
type CardFilter = 'all' | 'active' | 'approval' | 'exceptions';

interface Card {
  icon: string;
  color: BadgeColor;
  title: string;
  subtitle: string;
  footLabel: string;
  value: string | number | null;
  valueClass?: string;
  to: string;
  show?: boolean;
}

export default function Dashboard() {
  const { can } = useAuth();
  const router = useRouter();
  const { data, error, loading, reload } = useApi<DashboardData>('/dashboard');
  const [filter, setFilter] = useState<CardFilter>('all');
  const [tab, setTab] = useState<AttentionGroup>('leave_attendance');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const toast = useToast();

  if (loading && !data) return <Loading rows={8} />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Loading rows={8} />;
  const m = data.modules;
  const payrollLabel = m.payroll ? label(m.payroll.status) : '—';
  const rows = data.attention.filter((a) => a.group === tab);
  const announcement = data.announcement;

  const cards = ([
    { icon: 'card-approvals', color: 'blue', title: 'Approvals Queue', subtitle: 'HR & Manager Inbox', footLabel: 'Pending', value: m.approvals, to: '/approvals', show: can('approval.act') },
    { icon: 'card-leave', color: 'green', title: 'Leave Requests', subtitle: 'Accrual & Holidays', footLabel: 'Open', value: m.openLeave, to: '/leave' },
    { icon: 'card-attendance', color: 'red', title: 'Attendance', subtitle: 'Shifts & Biometrics', footLabel: 'Present', value: `${m.attendanceRate}%`, to: '/attendance' },
    { icon: 'card-payroll', color: 'amber', title: m.payroll ? `${MONTHS[m.payroll.month - 1]} Payroll Run` : 'Payroll Run', subtitle: 'Finance Sign-Off', footLabel: 'Status', value: payrollLabel, valueClass: 'c-blue', to: '/payroll', show: can('payroll.read') },
    { icon: 'card-onboarding', color: 'navy', title: 'Onboarding', subtitle: 'Checklists & Docs', footLabel: 'Progress', value: `${m.onboardingProgress}%`, to: '/employees?status=preboarding', show: can('employee.read') },
    { icon: 'card-probation', color: 'brown', title: 'Probations', subtitle: 'Confirmation Due', footLabel: 'Reviews', value: m.probationDue, to: '/employees?status=probation', show: can('employee.read') },
    { icon: 'card-docs', color: 'blue', title: 'Doc Expiries', subtitle: 'Passport & Tax IDs', footLabel: 'Alerts', value: m.docExpiries, to: '/employees', show: can('employee.read') },
    { icon: 'card-requisitions', color: 'green', title: 'Requisitions', subtitle: 'Release 2 · ATS', footLabel: 'Open Roles', value: m.openRequisitions, to: '/recruitment', show: can('r2.read') },
  ] satisfies Card[]).filter((c) => c.show !== false);

  const filtered: Card[] = filter === 'approval' ? cards.filter((c) => ['Approvals Queue', 'Leave Requests'].includes(c.title)) : filter === 'exceptions' ? cards.filter((c) => ['Attendance', 'Doc Expiries', 'Probations'].includes(c.title)) : cards;

  return (
    <div className="split">
      <div>
        <div className="page-head">
          <div>
            <h1 className="page-title">Overview</h1>
            <p className="page-sub" style={{ margin: 0 }}>All active DataPollex HR operations in current month</p>
          </div>
          {can('employee.write') && (
            <button className="btn primary square" aria-label="Add employee" onClick={() => router.push('/employees?create=1')}>
              <Icon name="plus" size={22} />
            </button>
          )}
        </div>
        <CountBar<CardFilter>
          items={[
            { key: 'all', label: 'All', count: data.counts.all },
            { key: 'active', label: 'Active', count: data.counts.active },
            { key: 'approval', label: 'Approval', count: data.counts.approvals },
            { key: 'exceptions', label: 'Exceptions', count: data.counts.exceptions },
          ]}
          value={filter}
          onChange={(k) => (k === 'active' ? router.push('/employees?status=active') : setFilter(k))}
          view={view}
          onView={setView}
          onMore={() => toast('Additional filters: use the module pages for detailed filtering.', 'info')}
        />
        {view === 'grid' ? (
          <div className="cards">{filtered.map(({ show: _show, ...c }) => <ModuleCard key={c.title} {...c} />)}</div>
        ) : (
          <div className="table-card">
            <table className="table">
              <thead><tr><th>Module</th><th>Scope</th><th>Metric</th><th className="right">Value</th></tr></thead>
              <tbody>
                {filtered.map((c) => (
                  <tr key={c.title} onClick={() => router.push(c.to)} style={{ cursor: 'pointer' }}>
                    <td className="strong">{c.title}</td><td className="muted">{c.subtitle}</td><td className="muted">{c.footLabel}</td><td className="right strong">{c.value ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <section className="panel" aria-labelledby="attention-h">
          <div className="panel-head">
            <h2 className="panel-title" id="attention-h">Requires Attention</h2>
            {can('approval.act') && <button className="link" onClick={() => router.push('/approvals')}>Open Approvals Inbox</button>}
          </div>
          <Tabs<AttentionGroup>
            tabs={[
              { key: 'leave_attendance', label: 'Leave & Attendance' },
              { key: 'onboarding', label: 'Onboarding & Exits' },
              { key: 'payroll', label: 'Payroll Exceptions' },
            ]}
            value={tab}
            onChange={setTab}
          />
          {rows.length === 0 ? (
            <Empty>Nothing needs attention here.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>Employee</th><th>Request Type</th><th>Period / Details</th><th>Status</th><th className="right">Action</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td className="strong">{r.employee}</td>
                      <td className="muted">{r.title.split(' · ')[1]?.replace(/\s*\(.*\)$/, '') || r.title}</td>
                      <td>{r.details}</td>
                      <td><Badge kind={r.statusLabel === 'Exception' ? 'danger' : 'warn'}>{r.statusLabel}{r.overdue ? ' · Overdue' : ''}</Badge></td>
                      <td className="right">
                        <button className="link" onClick={() => router.push(r.type === 'payroll' ? '/payroll' : '/approvals')}>{r.type === 'attendance_correction' ? 'Verify' : 'Review'}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <aside>
        <MyAttendance />
        <MyLeaveAndPayslips />
        <section className="side-card" aria-label="Upcoming schedule">
          <div className="side-title">
            Upcoming Schedule <Icon name="calendar" size={18} className="c-blue" />
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '10px 0 8px' }} suppressHydrationWarning>Today · {fmtDate(new Date())}</p>
          <div style={{ display: 'grid', gap: 8 }}>
            {data.upcoming.map((u, i) => (
              <div key={u.date + u.title} className={`schedule-item ${i % 2 ? 'green' : ''}`}>
                <span className="time">{fmtDate(u.date).split(' ').slice(0, 2).join(' ')}</span>
                <span>{u.title}</span>
              </div>
            ))}
            {!data.upcoming.length && <span className="muted" style={{ fontSize: 12 }}>No upcoming holidays.</span>}
          </div>
          {announcement && (
            <div style={{ borderTop: '1px solid var(--border)', marginTop: 14, paddingTop: 12, fontSize: 12 }}>
              <div className="muted" style={{ marginBottom: 4 }}>{announcement.title}</div>
              <div>{announcement.body}</div>
              {announcement.requiresAck && !announcement.acknowledged && (
                <button
                  className="link"
                  style={{ marginTop: 8 }}
                  onClick={async () => {
                    await api(`/dashboard/announcements/${announcement.id}/ack`, { method: 'POST' });
                    toast('Acknowledged');
                    reload();
                  }}
                >
                  Acknowledge
                </button>
              )}
              {announcement.acknowledged && <div className="c-green" style={{ marginTop: 6 }}>✓ Acknowledged</div>}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
