'use client';

import { errorMessage } from '@/lib/forms';
import { useRef, useState, type ChangeEvent } from 'react';
import { Fingerprint, Clock, TriangleAlert, Timer } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import type { AttendanceRecordView, MyAttendanceData, Paged } from '@/lib/types';

interface AttendanceSummary {
  date: string;
  headcount: number;
  present: number;
  late: number;
  exceptions: number;
  onLeave: number;
  totalPunched: number;
  rate: number;
  overtimePendingHours: number;
  overtimeApprovedHours: number;
}
interface Correction { id: string; employee: string; date: string; time: string; direction: 'in' | 'out'; reason: string; status: string; createdAt: string }
interface ShiftRow { id: string; code: string; name: string; type: string; start: string; end: string; graceMinutes: number; assigned: number }
interface ImportResult { imported: number; duplicates: number; errors: Array<{ row: number; error: string }> }
type DayFilter = 'all' | 'present' | 'late' | 'exception';
type AttendanceTab = 'log' | 'corrections' | 'shifts';
import { api, useApi } from '@/lib/api';
import { fmtDate, fmtTime, label, today } from '@/lib/format';
import { Async, Badge, CountBar, Field, ModuleCard, Modal, PageHeader, Pager, Tabs, useForm, useToast } from '@/components/ui';

function punchesText(r: AttendanceRecordView): string {
  if (!r.punches.length) return '—';
  const parts = r.punches.map((p, i) => `${fmtTime(p.at)} ${p.direction === 'in' ? 'In' : 'Out'}${i === 0 || p.source !== r.punches[0].source ? ` (${label(p.source)})` : ''}`);
  if (r.flags.includes('missing_out')) parts.push('Missing Out');
  return parts.join(' · ');
}

function CorrectionModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const f = useForm({ date: today(), time: '', direction: 'out', reason: '' });
  const save = f.submit(async (v) => {
    await api('/attendance/corrections', { method: 'POST', body: v });
    toast('Correction submitted for manager review');
    onClose();
  });
  return (
    <Modal title="Missed-Punch Correction" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Submit</button></>}>
      {f.formError && <div className="alert error">{f.formError}</div>}
      <div className="form-row">
        <Field label="Date" required error={f.errors.date}>{(p) => <input {...p} type="date" className="input" max={today()} value={f.values.date} onChange={f.set('date')} />}</Field>
        <Field label="Time" required error={f.errors.time}>{(p) => <input {...p} type="time" className="input" value={f.values.time} onChange={f.set('time')} />}</Field>
      </div>
      <Field label="Punch" required>{(p) => <select {...p} className="select" value={f.values.direction} onChange={f.set('direction')}><option value="in">Check in</option><option value="out">Check out</option></select>}</Field>
      <Field label="Reason & evidence" required error={f.errors.reason}>{(p) => <textarea {...p} className="textarea" value={f.values.reason} onChange={f.set('reason')} />}</Field>
    </Modal>
  );
}

function MyAttendance() {
  const toast = useToast();
  const me = useApi<MyAttendanceData>('/attendance/me');
  const [correcting, setCorrecting] = useState(false);
  const punch = async (direction: 'in' | 'out') => {
    try {
      const r = await api<{ at: string }>('/attendance/punch', { method: 'POST', body: { direction } });
      toast(`Checked ${direction} at ${fmtTime(r.at)}`);
      me.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <>
      <PageHeader title="My Attendance" subtitle="Web check-in/out uses trusted server time. Request a correction for any missed punch (FR-ATT-01, FR-ATT-06)" />
      <div className="actions" style={{ marginTop: 16 }}>
        <button className="btn" onClick={() => setCorrecting(true)}>Request Correction</button>
        <button className="btn primary" onClick={() => punch(me.data?.today?.checkedIn ? 'out' : 'in')} disabled={!me.data}>
          {me.data?.today?.checkedIn ? 'Record Web Check-Out' : 'Record Web Check-In'}
        </button>
      </div>
      <section className="panel">
        <h2 className="panel-title" style={{ marginBottom: 16 }}>Recent Attendance</h2>
        <Async state={me} empty={(d) => !d.recent.length}>
          {(d) => (
            <table className="table">
              <thead><tr><th>Date</th><th>Shift</th><th>Punches</th><th>Status</th><th className="right">Overtime</th></tr></thead>
              <tbody>
                {d.recent.map((r) => (
                  <tr key={r.id}><td className="strong">{fmtDate(r.date)}</td><td>{r.shift ? `${r.shift.name} (${r.shift.start}–${r.shift.end})` : '—'}</td><td className="mono" style={{ fontSize: 12 }}>{punchesText(r)}</td><td><Badge status={r.status} /></td><td className="right">{r.overtimeHours.toFixed(1)} hrs</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Async>
      </section>
      {correcting && <CorrectionModal onClose={() => setCorrecting(false)} />}
    </>
  );
}

export default function Attendance() {
  const { can } = useAuth();
  if (!can('attendance.read')) return <MyAttendance />;
  return <TeamAttendance />;
}

function TeamAttendance() {
  const { can } = useAuth();
  const toast = useToast();
  const [date, setDate] = useState(today());
  const [status, setStatus] = useState<DayFilter>('all');
  const [tab, setTab] = useState<AttendanceTab>('log');
  const [page, setPage] = useState(1);
  const [correcting, setCorrecting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const summary = useApi<AttendanceSummary>(`/attendance/summary?date=${date}`);
  const daily = useApi<Paged<AttendanceRecordView> & { date: string }>(`/attendance/daily?date=${date}&status=${status}&page=${page}&limit=15`);
  const corrections = useApi<Correction[]>(tab === 'corrections' ? '/attendance/corrections' : null);
  const shifts = useApi<ShiftRow[]>(tab === 'shifts' ? '/attendance/shifts' : null);
  const me = useApi<MyAttendanceData>('/attendance/me');
  const s = summary.data;

  const importFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    try {
      const r = await api<ImportResult>('/attendance/import', { method: 'POST', form });
      toast(`Imported ${r.imported} punches · ${r.duplicates} duplicates skipped · ${r.errors.length} errors`, r.errors.length ? 'error' : 'success');
      summary.reload();
      daily.reload();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };
  const punch = async () => {
    const direction = me.data?.today?.checkedIn ? 'out' : 'in';
    try {
      const r = await api<{ at: string }>('/attendance/punch', { method: 'POST', body: { direction } });
      toast(`Checked ${direction} at ${fmtTime(r.at)} (server time)`);
      me.reload();
      daily.reload();
      summary.reload();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <>
      <PageHeader title="Attendance, Shifts & Overtime" subtitle="Trusted web check-in, biometric deduplication, shift rosters, punch corrections & overtime (FR-ATT-01 – FR-ATT-10)" />
      <div className="actions" style={{ marginTop: 16, alignItems: 'center' }}>
        {can('attendance.manage') && (
          <>
            <button className="btn" onClick={() => fileRef.current?.click()}>Import Biometric Logs</button>
            <input ref={fileRef} type="file" accept=".csv" hidden onChange={importFile} />
          </>
        )}
        <button className="btn primary" onClick={punch} disabled={!me.data}>{me.data?.today?.checkedIn ? 'Record Web Check-Out' : 'Record Web Check-In'}</button>
        <button className="btn" onClick={() => setCorrecting(true)}>Request Correction</button>
        <input type="date" className="input" style={{ width: 160, height: 36, background: '#fff' }} value={date} max={today()} onChange={(e) => { setDate(e.target.value); setPage(1); }} aria-label="Attendance date" />
      </div>
      <CountBar<DayFilter>
        items={[
          { key: 'all', label: 'All Punches', count: s?.totalPunched },
          { key: 'present', label: 'Present', count: s?.present },
          { key: 'late', label: 'Late / Grace', count: s?.late },
          { key: 'exception', label: 'Exceptions', count: s?.exceptions },
        ]}
        value={status}
        onChange={(k) => { setStatus(k); setTab('log'); setPage(1); }}
      />
      <div className="cards">
        <ModuleCard iconNode={<Fingerprint size={20} />} color="green" title="Present Today" subtitle="Biometric & Web" footLabel="Rate" value={s ? `${s.rate}%` : null} onClick={() => setStatus('present')} />
        <ModuleCard iconNode={<Clock size={20} />} color="amber" title="Late / Grace" subtitle="15-Min Grace Window" footLabel="Count" value={s?.late} onClick={() => setStatus('late')} />
        <ModuleCard iconNode={<TriangleAlert size={20} />} color="red" title="Missed Punches" subtitle="Needs Verification" footLabel="Open" value={s?.exceptions} valueClass="c-red" onClick={() => setStatus('exception')} />
        <ModuleCard iconNode={<Timer size={20} />} color="blue" title="Overtime Queue" subtitle="Weekend & Extra Hrs" footLabel="Pending" value={s ? `${s.overtimePendingHours} hrs` : null} valueClass="c-blue" />
      </div>
      <div className="stats">
        <div className="stat"><div className="stat-label">Present Today</div><div className="stat-value c-green">{s ? `${s.present} / ${s.headcount}` : '–'}</div></div>
        <div className="stat"><div className="stat-label">Late / Half-Day</div><div className="stat-value c-amber">{s?.late ?? '–'}</div></div>
        <div className="stat"><div className="stat-label">Missing Punch Exceptions</div><div className="stat-value c-red">{s?.exceptions ?? '–'}</div></div>
        <div className="stat"><div className="stat-label">Approved Overtime ({fmtDate(date).split(' ')[1]})</div><div className="stat-value c-blue">{s ? `${s.overtimeApprovedHours} hrs` : '–'}</div></div>
      </div>

      <section className="panel">
        <Tabs<AttendanceTab> tabs={[{ key: 'log', label: 'Daily Attendance Log' }, { key: 'corrections', label: 'Missed-Punch Corrections' }, { key: 'shifts', label: 'Shifts & Rosters' }]} value={tab} onChange={setTab} />
        {tab === 'log' && (
          <Async state={daily} empty={(d) => !d.items.length}>
            {(d) => (
              <>
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>Employee</th><th>Assigned Shift</th><th>Punches (Source)</th><th>Status</th><th className="right">Overtime</th></tr></thead>
                    <tbody>
                      {d.items.map((r) => (
                        <tr key={r.id}>
                          <td className="strong">{r.employee?.name}</td>
                          <td>{r.shift ? `${r.shift.name} (${r.shift.start}–${r.shift.end})` : '—'}</td>
                          <td className="mono" style={{ fontSize: 12 }}>{punchesText(r)}</td>
                          <td><Badge status={r.status} /></td>
                          <td className={`right ${r.overtimeStatus === 'approved' ? 'c-blue' : ''}`}>{r.overtimeHours.toFixed(1)} hrs{r.overtimeHours > 0 && ` (${label(r.overtimeStatus)})`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="table-foot" style={{ borderTop: 0 }}>
                  <span>{d.total} records for {fmtDate(d.date)}</span>
                  <Pager page={d.page} pages={d.pages} onChange={setPage} />
                </div>
              </>
            )}
          </Async>
        )}
        {tab === 'corrections' && (
          <Async state={corrections} empty={(d) => !d.length}>
            {(d) => (
              <table className="table">
                <thead><tr><th>Employee</th><th>Date</th><th>Punch</th><th>Reason</th><th>Status</th></tr></thead>
                <tbody>
                  {d.map((c) => (
                    <tr key={c.id}><td className="strong">{c.employee}</td><td>{fmtDate(c.date)}</td><td className="mono">{c.time} {c.direction === 'in' ? 'In' : 'Out'}</td><td className="muted">{c.reason}</td><td><Badge status={c.status} /></td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </Async>
        )}
        {tab === 'shifts' && (
          <Async state={shifts} empty={(d) => !d.length}>
            {(d) => (
              <table className="table">
                <thead><tr><th>Code</th><th>Shift</th><th>Type</th><th>Hours</th><th>Grace</th><th className="right">Assigned</th></tr></thead>
                <tbody>
                  {d.map((sh) => (
                    <tr key={sh.id}><td className="mono">{sh.code}</td><td className="strong">{sh.name}</td><td><Badge kind="info">{label(sh.type)}</Badge></td><td className="mono">{sh.start}–{sh.end}</td><td>{sh.graceMinutes} min</td><td className="right">{sh.assigned}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </Async>
        )}
      </section>
      {correcting && <CorrectionModal onClose={() => setCorrecting(false)} />}
    </>
  );
}
