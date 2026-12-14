'use client';

import { errorMessage } from '@/lib/forms';
import { useState } from 'react';
import type { AttendanceRecordView, MyAttendanceData } from '@/lib/types';
import { api, useApi } from '@/lib/api';
import { fmtDate, fmtTime, label, today } from '@/lib/format';
import { Async, Badge, Field, Modal, PageHeader, useForm, useToast } from '@/components/ui';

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
  return <MyAttendance />;
}
