'use client';

import { useEffect, useState } from 'react';
import { Plane, BriefcaseMedical, ClipboardClock, CalendarCheck } from 'lucide-react';
import type { BalanceRow } from '@/lib/types';

type LeaveMode = 'full' | 'half' | 'hourly';
interface DayCalc { days: number; excludedWeekends: string[]; excludedHolidays: string[] }
interface LeaveSummary {
  all: number;
  pending: number;
  approved: number;
  holidays: number;
  nextHoliday: { name: string; date: string; scope?: string } | null;
  myBalances: BalanceRow[];
}
interface CalendarItem { kind: 'holiday' | 'leave'; id: string; title: string; startDate: string; endDate: string; status: string }
type LeaveFilter = 'all' | 'pending' | 'approved' | 'holidays';
import { api, useApi } from '@/lib/api';
import { fmtDate, fmtRange, today } from '@/lib/format';
import { Async, Badge, CountBar, Field, ModuleCard, PageHeader, useForm, useToast } from '@/components/ui';

function ApplyLeave({ balances, onSubmitted }: { balances: BalanceRow[]; onSubmitted: () => void }) {
  const toast = useToast();
  const f = useForm<{ leaveType: string; startDate: string; endDate: string; mode: LeaveMode; hours: number | string; reason: string }>({ leaveType: '', startDate: today(), endDate: today(), mode: 'full', hours: 2, reason: '' });
  const [calc, setCalc] = useState<DayCalc | null>(null);
  const type = balances.find((b) => b.leaveType.id === f.values.leaveType)?.leaveType;

  useEffect(() => {
    if (!f.values.leaveType && balances[0]) f.setValues((v) => ({ ...v, leaveType: balances[0].leaveType.id }));
  }, [balances]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const { startDate, endDate, mode, hours } = f.values;
    if (!startDate || !endDate || endDate < startDate) {
      setCalc(null);
      return;
    }
    const t = setTimeout(() => {
      api<DayCalc>('/leave/calculate', { method: 'POST', body: { startDate, endDate: mode === 'full' ? endDate : startDate, mode, hours: Number(hours) } })
        .then(setCalc)
        .catch(() => setCalc(null));
    }, 250);
    return () => clearTimeout(t);
  }, [f.values.startDate, f.values.endDate, f.values.mode, f.values.hours]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = f.submit(async (v) => {
    const body = { leaveType: v.leaveType, startDate: v.startDate, endDate: v.mode === 'full' ? v.endDate : v.startDate, mode: v.mode, reason: v.reason || undefined, ...(v.mode === 'hourly' && { hours: Number(v.hours) }) };
    const r = await api<{ days: number }>('/leave/requests', { method: 'POST', body });
    toast(`Leave request submitted (${r.days} day${r.days === 1 ? '' : 's'})`);
    f.setValues((x) => ({ ...x, reason: '' }));
    onSubmitted();
  });

  return (
    <section className="panel" aria-labelledby="apply-h">
      <h2 className="panel-title" id="apply-h" style={{ marginBottom: 16 }}>Apply for Leave</h2>
      <form onSubmit={submit} noValidate>
        {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
        <Field label="Leave Type" required error={f.errors.leaveType}>
          {(p) => (
            <select {...p} className={`select ${f.errors.leaveType ? 'invalid' : ''}`} value={f.values.leaveType} onChange={f.set('leaveType')}>
              {balances.map((b) => (
                <option key={b.leaveType.id} value={b.leaveType.id}>{b.leaveType.name} ({b.available.toFixed(1)} days available)</option>
              ))}
            </select>
          )}
        </Field>
        <div className="form-row">
          <Field label="Start Date" required error={f.errors.startDate}>{(p) => <input {...p} type="date" className="input" value={f.values.startDate} onChange={f.set('startDate')} />}</Field>
          <Field label="Duration Mode" required error={f.errors.mode}>
            {(p) => (
              <select {...p} className="select" value={f.values.mode} onChange={f.set('mode')}>
                <option value="full">Full Day{calc && f.values.mode === 'full' ? ` (${calc.days} days)` : ''}</option>
                {type?.allowHalfDay !== false && <option value="half">Half Day</option>}
                {type?.allowHourly && <option value="hourly">Hourly</option>}
              </select>
            )}
          </Field>
        </div>
        {f.values.mode === 'full' && <Field label="End Date" required error={f.errors.endDate}>{(p) => <input {...p} type="date" min={f.values.startDate} className="input" value={f.values.endDate} onChange={f.set('endDate')} />}</Field>}
        {f.values.mode === 'hourly' && <Field label="Hours" required error={f.errors.hours}>{(p) => <input {...p} type="number" min="1" max="8" className="input" value={f.values.hours} onChange={f.set('hours')} />}</Field>}
        {calc && (
          <p className="muted" style={{ fontSize: 12, marginTop: -6 }}>
            {calc.days} working day(s){calc.excludedWeekends.length ? ` · ${calc.excludedWeekends.length} weekend day(s) excluded` : ''}{calc.excludedHolidays.length ? ` · ${calc.excludedHolidays.length} holiday(s) excluded` : ''}
            {type?.docRequiredAfterDays && calc.days > type.docRequiredAfterDays ? ' · supporting document required' : ''}
          </p>
        )}
        <Field label="Reason & Handover" error={f.errors.reason}>{(p) => <textarea {...p} className="textarea" placeholder="Handover assigned to..." value={f.values.reason} onChange={f.set('reason')} />}</Field>
        <button className="btn primary block" disabled={f.submitting || !balances.length}>{f.submitting ? 'Submitting…' : 'Submit Leave Request'}</button>
      </form>
    </section>
  );
}

export default function Leave() {
  const [version, setVersion] = useState(0);
  const summary = useApi<LeaveSummary>(`/leave/summary?v=${version}`);
  const calendar = useApi<CalendarItem[]>(`/leave/calendar?v=${version}`);
  const [filter, setFilter] = useState<LeaveFilter>('all');
  const s = summary.data;
  const bal = (code: string) => s?.myBalances?.find((b) => b.leaveType.code === code);
  const refresh = () => setVersion((v) => v + 1);
  const calItems = (calendar.data || []).filter((c) => filter === 'all' || (filter === 'holidays' ? c.kind === 'holiday' : c.kind === 'leave' && c.status === filter));

  return (
    <>
      <PageHeader title="Leave & Holiday Management" subtitle="Accrual balances, full/half-day/hourly leave applications, team calendar & holiday policies (FR-LEV-01 – FR-LEV-12)" />
      <CountBar<LeaveFilter>
        items={[
          { key: 'all', label: 'All Requests', count: s?.all },
          { key: 'pending', label: 'Pending', count: s?.pending },
          { key: 'approved', label: 'Approved', count: s?.approved },
          { key: 'holidays', label: 'Holidays', count: s?.holidays },
        ]}
        value={filter}
        onChange={setFilter}
      />
      <div className="cards">
        <ModuleCard iconNode={<Plane size={20} />} color="blue" title="Annual Leave" subtitle="Accrual Balance" footLabel="Available" value={bal('ANNUAL') ? `${bal('ANNUAL')!.available.toFixed(1)} d` : '–'} />
        <ModuleCard iconNode={<BriefcaseMedical size={20} />} color="green" title="Sick Leave" subtitle="Medical & Wellness" footLabel="Available" value={bal('SICK') ? `${bal('SICK')!.available.toFixed(1)} d` : '–'} />
        <ModuleCard iconNode={<ClipboardClock size={20} />} color="amber" title="Open Requests" subtitle="Awaiting Sign-Off" footLabel="Pending" value={s?.pending} valueClass="c-blue" onClick={() => setFilter('pending')} />
        <ModuleCard iconNode={<CalendarCheck size={20} />} color="navy" title="Public Holidays" subtitle="2026–2027 Calendar" footLabel="Listed" value={s?.holidays} onClick={() => setFilter('holidays')} />
      </div>
      <div className="stats">
        {['ANNUAL', 'SICK', 'CASUAL'].map((code) => {
          const b = bal(code);
          const note = code === 'ANNUAL' ? `Carry-forward max: ${b?.leaveType.carryForwardMax ?? 0}d` : code === 'SICK' ? `Doc required > ${b?.leaveType.docRequiredAfterDays ?? '–'} days` : b?.leaveType.allowHourly ? 'Hourly permitted' : '';
          return (
            <div className="stat" key={code}>
              <div className="stat-label">{b?.leaveType.name || code}</div>
              <div className="stat-value">{b ? `${b.available.toFixed(1)} days` : '–'}</div>
              <div className="stat-note">{note}</div>
            </div>
          );
        })}
        <div className="stat">
          <div className="stat-label">Next Holiday</div>
          <div className="stat-value c-blue" style={{ fontSize: 18 }}>{s?.nextHoliday ? fmtDate(s.nextHoliday.date) : '–'}</div>
          <div className="stat-note">{s?.nextHoliday ? `${s.nextHoliday.name}${s.nextHoliday.scope ? ` (${s.nextHoliday.scope})` : ''}` : ''}</div>
        </div>
      </div>
      <div className="grid-2">
        {s?.myBalances?.length ? <ApplyLeave balances={s.myBalances} onSubmitted={refresh} /> : <section className="panel"><p className="muted">Leave applications are available to employees with a leave balance.</p></section>}
        <section className="panel">
          <h2 className="panel-title" style={{ marginBottom: 16 }}>Team Leave Calendar &amp; Location Holidays</h2>
          <Async state={calendar} rows={4}>
            {() =>
              calItems.length ? (
                <table className="table">
                  <thead><tr><th>Employee / Holiday</th><th>Dates</th><th>Status</th></tr></thead>
                  <tbody>
                    {calItems.slice(0, 12).map((c) => (
                      <tr key={c.kind + c.id}>
                        <td className="strong">{c.title}</td>
                        <td>{fmtRange(c.startDate, c.endDate)}</td>
                        <td>{c.kind === 'holiday' ? <Badge kind="info">Public Holiday</Badge> : <Badge status={c.status} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="state">No entries for this filter.</p>
              )
            }
          </Async>
        </section>
      </div>
    </>
  );
}
