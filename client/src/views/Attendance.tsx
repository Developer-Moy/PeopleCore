'use client';

import { errorMessage } from '@/lib/forms';
import type { AttendanceRecordView, MyAttendanceData } from '@/lib/types';
import { api, useApi } from '@/lib/api';
import { fmtDate, fmtTime, label } from '@/lib/format';
import { Async, Badge, PageHeader, useToast } from '@/components/ui';

function punchesText(r: AttendanceRecordView): string {
  if (!r.punches.length) return '—';
  const parts = r.punches.map((p, i) => `${fmtTime(p.at)} ${p.direction === 'in' ? 'In' : 'Out'}${i === 0 || p.source !== r.punches[0].source ? ` (${label(p.source)})` : ''}`);
  if (r.flags.includes('missing_out')) parts.push('Missing Out');
  return parts.join(' · ');
}

function MyAttendance() {
  const toast = useToast();
  const me = useApi<MyAttendanceData>('/attendance/me');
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
    </>
  );
}

export default function Attendance() {
  return <MyAttendance />;
}
