'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, UserRound, FileText, Banknote, Plane } from 'lucide-react';
import { useAuth, useUser } from '@/lib/auth';
import type { EmployeeDetail, EmployeeSummary, OrgUnitRow, Paged, UnitType } from '@/lib/types';
import { api, useApi } from '@/lib/api';
import { errorMessage } from '@/lib/forms';
import { fmtDate, label, money } from '@/lib/format';
import { Badge, CountBar, Empty, ErrorState, Field, Loading, ModuleCard, Modal, Tabs, useConfirm, useForm, useToast } from '@/components/ui';
import { DocumentsPanel, ChecklistPanel } from '@/components/EmployeeDocs';

type Lifecycle = 'preboarding' | 'probation' | 'active' | 'notice' | 'exited' | 'archived';
const NEXT_STATES: Record<Lifecycle, Lifecycle[]> = { preboarding: ['probation', 'active'], probation: ['active', 'notice', 'exited'], active: ['notice', 'exited'], notice: ['active', 'exited'], exited: ['archived'], archived: [] };

interface ModalProps {
  emp: EmployeeDetail;
  onClose: () => void;
  onSaved: () => void;
}

function JobChangeModal({ emp, onClose, onSaved }: ModalProps) {
  const toast = useToast();
  const units = useApi<OrgUnitRow[]>('/org/units');
  const people = useApi<Paged<EmployeeSummary>>('/employees?limit=100&status=active');
  const f = useForm({ event: 'promotion', designation: emp.designation || '', grade: emp.grade || '', department: emp.department?.id || '', branch: emp.branch?.id || '', manager: emp.manager?.id || '', effectiveFrom: '', note: '' });
  const of = (t: UnitType) => (units.data || []).filter((u) => u.type === t);
  const save = f.submit(async (v) => {
    await api(`/employees/${emp.id}/job-change`, { method: 'POST', body: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '')) });
    toast('Assignment updated with effective-dated history');
    onSaved();
    onClose();
  });
  return (
    <Modal title="Transfer / Promote" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Save change</button></>}>
      {f.formError && <div className="alert error">{f.formError}</div>}
      <div className="form-row">
        <Field label="Change type" required>{(p) => <select {...p} className="select" value={f.values.event} onChange={f.set('event')}>{['promotion', 'transfer', 'confirmation', 'renewal', 'revision'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select>}</Field>
        <Field label="Effective from" required error={f.errors.effectiveFrom}>{(p) => <input {...p} type="date" className="input" value={f.values.effectiveFrom} onChange={f.set('effectiveFrom')} />}</Field>
        <Field label="Designation">{(p) => <input {...p} className="input" value={f.values.designation} onChange={f.set('designation')} />}</Field>
        <Field label="Grade">{(p) => <select {...p} className="select" value={f.values.grade} onChange={f.set('grade')}>{of('grade').map((g) => <option key={g.id} value={g.code}>{g.code}</option>)}</select>}</Field>
        <Field label="Department">{(p) => <select {...p} className="select" value={f.values.department} onChange={f.set('department')}>{of('department').map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>}</Field>
        <Field label="Branch">{(p) => <select {...p} className="select" value={f.values.branch} onChange={f.set('branch')}>{of('branch').map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>}</Field>
      </div>
      <Field label="Reports to" error={f.errors.manager}>
        {(p) => (
          <select {...p} className={`select ${f.errors.manager ? 'invalid' : ''}`} value={f.values.manager} onChange={f.set('manager')}>
            <option value="">No manager</option>
            {(people.data?.items || []).filter((x) => x.id !== emp.id).map((x) => <option key={x.id} value={x.id}>{x.name} · {x.designation}</option>)}
          </select>
        )}
      </Field>
      <Field label="Note">{(p) => <input {...p} className="input" value={f.values.note} onChange={f.set('note')} />}</Field>
    </Modal>
  );
}

function ProfileUpdateModal({ emp, onClose, onSaved }: ModalProps) {
  const toast = useToast();
  const f = useForm({ phone: emp.phone || '', emergencyName: emp.emergencyContact?.name || '', emergencyPhone: emp.emergencyContact?.phone || '', bankName: '', accountNumber: '', taxId: '', reason: '' });
  const save = f.submit(async (v) => {
    const body: Record<string, unknown> = {};
    if (v.phone) body.phone = v.phone;
    if (v.emergencyName || v.emergencyPhone) body.emergencyContact = { name: v.emergencyName || undefined, phone: v.emergencyPhone || undefined };
    if (v.bankName) body.bankName = v.bankName;
    if (v.accountNumber) body.accountNumber = v.accountNumber;
    if (v.taxId) body.taxId = v.taxId;
    if (v.reason) body.reason = v.reason;
    const r = await api<{ pendingApproval?: boolean }>(`/employees/${emp.id}/profile-change`, { method: 'POST', body });
    toast(r.pendingApproval ? 'Sensitive change sent to HR for verification' : 'Profile updated');
    onSaved();
    onClose();
  });
  return (
    <Modal title="Request Profile Update" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Submit</button></>}>
      {f.formError && <div className="alert error">{f.formError}</div>}
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>Phone &amp; emergency contact apply immediately. Bank and tax ID changes require HR verification (FR-EMP-08).</p>
      <Field label="Phone" error={f.errors.phone}>{(p) => <input {...p} className="input" value={f.values.phone} onChange={f.set('phone')} />}</Field>
      <div className="form-row">
        <Field label="Emergency contact name">{(p) => <input {...p} className="input" value={f.values.emergencyName} onChange={f.set('emergencyName')} />}</Field>
        <Field label="Emergency contact phone">{(p) => <input {...p} className="input" value={f.values.emergencyPhone} onChange={f.set('emergencyPhone')} />}</Field>
      </div>
      <div className="form-row">
        <Field label="New bank name" error={f.errors.bankName}>{(p) => <input {...p} className="input" value={f.values.bankName} onChange={f.set('bankName')} />}</Field>
        <Field label="New account number" error={f.errors.accountNumber}>{(p) => <input {...p} className="input" autoComplete="off" value={f.values.accountNumber} onChange={f.set('accountNumber')} />}</Field>
      </div>
      <Field label="New TIN / Tax ID" error={f.errors.taxId}>{(p) => <input {...p} className="input" autoComplete="off" value={f.values.taxId} onChange={f.set('taxId')} />}</Field>
      <Field label="Reason / supporting note" error={f.errors.reason}>{(p) => <input {...p} className="input" value={f.values.reason} onChange={f.set('reason')} />}</Field>
    </Modal>
  );
}

function TransitionModal({ emp, to, onClose, onSaved }: ModalProps & { to: Lifecycle }) {
  const toast = useToast();
  const f = useForm({ effectiveDate: new Date().toISOString().slice(0, 10), separationType: 'resignation', lastWorkingDay: '', reason: '' });
  const save = f.submit(async (v) => {
    await api(`/employees/${emp.id}/transition`, { method: 'POST', body: { to, ...v, ...(to !== 'notice' && { separationType: undefined, lastWorkingDay: undefined }) } });
    toast(`Moved to ${label(to)}`);
    onSaved();
    onClose();
  });
  return (
    <Modal title={`Move to ${label(to)}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${to === 'exited' ? 'danger' : 'primary'}`} onClick={save} disabled={f.submitting}>Confirm</button></>}>
      {f.formError && <div className="alert error">{f.formError}</div>}
      {to === 'exited' && <div className="alert info">Exiting revokes this person’s PeopleCore access and starts final settlement.</div>}
      <Field label="Effective date" required error={f.errors.effectiveDate}>{(p) => <input {...p} type="date" className="input" value={f.values.effectiveDate} onChange={f.set('effectiveDate')} />}</Field>
      {to === 'notice' && (
        <div className="form-row">
          <Field label="Separation type" required error={f.errors.separationType}>{(p) => <select {...p} className="select" value={f.values.separationType} onChange={f.set('separationType')}>{['resignation', 'termination', 'end_of_contract', 'retirement'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select>}</Field>
          <Field label="Last working day" required error={f.errors.lastWorkingDay}>{(p) => <input {...p} type="date" className="input" value={f.values.lastWorkingDay} onChange={f.set('lastWorkingDay')} />}</Field>
        </div>
      )}
      <Field label="Reason">{(p) => <input {...p} className="input" value={f.values.reason} onChange={f.set('reason')} />}</Field>
    </Modal>
  );
}

type ProfileTab = 'history' | 'documents' | 'onboarding' | 'separation';
type ProfileModal = { kind: 'job' } | { kind: 'profile' } | { kind: 'transition'; to: Lifecycle };

export default function EmployeeProfile() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useAuth();
  const user = useUser();
  const toast = useToast();
  const { data: e, error, loading, reload } = useApi<EmployeeDetail>(`/employees/${id}`);
  const [tab, setTab] = useState<ProfileTab>('history');
  const [modal, setModal] = useState<ProfileModal | null>(null);
  const [confirm, confirmDialog] = useConfirm();

  if (loading && !e) return <Loading rows={8} />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!e) return <Loading rows={8} />;
  const isSelf = user.employee?.id === e.id;
  const canEdit = can('employee.write');
  const verified = e.documents.filter((d) => d.verified).length;
  const leaveRemaining = e.leaveBalances.filter((b) => ['ANNUAL', 'SICK'].includes(b.code ?? '')).reduce((s, b) => s + b.available, 0);
  const current = e.jobHistory.find((h) => !h.effectiveTo);

  const startTransition = async (to: Lifecycle) => {
    if (to === 'exited' && !(await confirm({ title: 'Exit employee?', message: `This will revoke ${e.name}'s access to PeopleCore.`, confirmLabel: 'Continue', danger: true }))) return;
    setModal({ kind: 'transition', to });
  };

  return (
    <>
      <div className="crumbs">
        <span><Link href="/employees">Employees</Link> &gt; <b>{e.name} ({e.employeeId})</b></span>
        <button className="link" style={{ color: 'var(--ink)', display: 'inline-flex', gap: 6, alignItems: 'center' }} onClick={() => router.back()}><ArrowLeft size={16} /> Go Back</button>
      </div>

      <section className="panel" style={{ marginTop: 8, display: 'flex', gap: 24, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="avatar lg">{e.initials}</span>
        <div style={{ flex: 1, minWidth: 280 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <h1 style={{ fontSize: 22 }}>{e.name}</h1>
            <Badge status={e.status} />
            <span className="mono muted" style={{ fontSize: 13 }}>{e.employeeId}</span>
          </div>
          <p style={{ fontSize: 14, margin: '6px 0', color: 'var(--muted)' }}>
            {e.email}{e.phone && ` · ${e.phone}`}{e.emergencyContact?.phone && ` · Emergency: ${e.emergencyContact.phone}`}
          </p>
          <div className="actions" style={{ gap: 16 }}>
            {isSelf && <button className="link" onClick={() => setModal({ kind: 'profile' })}>Request Profile Update (HR Approval)</button>}
            {canEdit && <button className="link" onClick={() => setModal({ kind: 'job' })}>Transfer / Promote</button>}
            {canEdit && (NEXT_STATES[e.status as Lifecycle] ?? []).map((s) => <button key={s} className="link" onClick={() => startTransition(s)}>Move to {label(s)}</button>)}
          </div>
        </div>
        <div style={{ borderLeft: '1px solid var(--border)', paddingLeft: 20, minWidth: 260 }}>
          <div className="panel-subtitle" style={{ marginBottom: 8 }}>Current Assignment</div>
          <dl className="kv">
            <dt>Designation</dt><dd><Badge kind="info">{e.designation}{e.grade ? ` (${e.grade})` : ''}</Badge></dd>
            <dt>Reports To</dt><dd>{e.manager ? `${e.manager.name}${e.manager.designation ? ` (${e.manager.designation.split(' ').map((w) => w[0]).join('')})` : ''}` : '—'}</dd>
            <dt>Branch / Joined</dt><dd>{e.branch?.name} · {fmtDate(e.joinDate)}</dd>
            {e.contractEndDate && <><dt>Contract Ends</dt><dd>{fmtDate(e.contractEndDate)}</dd></>}
          </dl>
        </div>
      </section>

      <CountBar<ProfileTab | 'lifecycle'>
        items={[
          { key: 'history', label: 'All Records', count: e.jobHistory.length + e.documents.length + e.onboarding.length },
          { key: 'documents', label: 'Documents', count: e.documents.length },
          { key: 'lifecycle', label: 'Lifecycle', count: e.jobHistory.length },
          { key: 'onboarding', label: 'Onboarding', count: e.onboarding.length },
        ]}
        value={tab}
        onChange={(k) => setTab(k === 'lifecycle' ? 'history' : k)}
      />
      <div className="cards">
        <ModuleCard iconNode={<UserRound size={20} />} color="blue" title="Profile Status" subtitle={`${e.employeeId} · ${label(e.status)}`} footLabel="Grade" value={e.grade || '—'} />
        <ModuleCard iconNode={<FileText size={20} />} color="green" title="Documents" subtitle="NID, Passport & Contract" footLabel="Verified" value={`${verified} / ${e.documents.length}`} onClick={() => setTab('documents')} />
        <ModuleCard iconNode={<Banknote size={20} />} color="amber" title="Compensation" subtitle="Monthly Gross Package" footLabel="Salary" value={e.salary ? money(e.salary.monthlyGross).replace('.00', '') : 'Restricted'} valueClass="c-blue" />
        <ModuleCard iconNode={<Plane size={20} />} color="navy" title="Leave Balance" subtitle="Annual + Sick Entitlement" footLabel="Remaining" value={`${leaveRemaining.toFixed(1)} d`} />
      </div>

      <section className="panel">
        <Tabs<ProfileTab> tabs={[{ key: 'history', label: 'Effective-Dated History' }, { key: 'documents', label: 'Documents & Letters' }, { key: 'onboarding', label: 'Onboarding Checklist' }, { key: 'separation', label: 'Separation & Exit' }]} value={tab} onChange={setTab} />
        {tab === 'history' && (
          <div className="grid-2" style={{ gridTemplateColumns: '3fr 2fr', alignItems: 'start' }}>
            <div>
              <div className="panel-subtitle">Job, Department &amp; Salary Assignment History</div>
              <div className="timeline">
                {e.jobHistory.map((h) => (
                  <div key={h._id}>
                    <div className="t-title">
                      {h.title}{h.grade ? ` (Grade ${h.grade})` : ''} {h === current && <Badge kind="success">Current</Badge>}
                    </div>
                    <div className="t-sub">
                      Effective: {fmtDate(h.effectiveFrom)} – {h.effectiveTo ? fmtDate(h.effectiveTo) : 'Present'}
                      {h.branch?.name && ` · ${h.branch.name}`}{h.approvedBy && ` · Approved by ${h.approvedBy}`}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="masked">
              <div className="panel-subtitle" style={{ marginBottom: 6 }}>Masked Bank &amp; Statutory Info</div>
              <div>Bank: {e.bank.bankName || 'Not provided'}{e.bank.accountMasked && ` · ${e.bank.accountMasked}`}</div>
              <div>TIN: {e.taxIdMasked || '—'}{e.salary?.structure && ` · Salary Structure: ${e.salary.structure}`}</div>
              <div className="c-blue" style={{ marginTop: 8, fontWeight: 500 }}>Access logged under FR-AUD-01</div>
            </div>
          </div>
        )}
        {tab === 'documents' && <DocumentsPanel emp={e} onChanged={reload} />}
        {tab === 'onboarding' && <ChecklistPanel emp={e} items={e.onboarding} onChanged={reload} />}
        {tab === 'separation' &&
          (e.separation?.type ? (
            <>
              <dl className="kv" style={{ maxWidth: 420, marginBottom: 16 }}>
                <dt>Type</dt><dd>{label(e.separation.type)}</dd>
                <dt>Notice date</dt><dd>{fmtDate(e.separation.noticeDate)}</dd>
                <dt>Last working day</dt><dd>{fmtDate(e.separation.lastWorkingDay)}</dd>
                <dt>Final settlement</dt>
                <dd>
                  {can('employee.write', 'payroll.prepare') ? (
                    <select
                      className="select"
                      style={{ width: 'auto', height: 28, fontSize: 12 }}
                      aria-label="Final settlement status"
                      value={e.separation.finalSettlementStatus || 'not_started'}
                      onChange={async (ev) => {
                        try {
                          await api(`/employees/${e.id}/separation`, { method: 'PATCH', body: { finalSettlementStatus: ev.target.value } });
                          toast(`Final settlement: ${label(ev.target.value)}`);
                          reload();
                        } catch (err) {
                          toast(errorMessage(err), 'error');
                        }
                      }}
                    >
                      {['not_started', 'initiated', 'approved', 'paid'].map((st) => <option key={st} value={st}>{label(st)}</option>)}
                    </select>
                  ) : (
                    label(e.separation.finalSettlementStatus)
                  )}
                </dd>
              </dl>
              <div className="panel-subtitle">Clearance</div>
              <ChecklistPanel emp={e} items={e.separation.clearance} onChanged={reload} />
            </>
          ) : (
            <Empty>No separation recorded.</Empty>
          ))}
      </section>

      {modal?.kind === 'job' && <JobChangeModal emp={e} onClose={() => setModal(null)} onSaved={reload} />}
      {modal?.kind === 'profile' && <ProfileUpdateModal emp={e} onClose={() => setModal(null)} onSaved={reload} />}
      {modal?.kind === 'transition' && <TransitionModal emp={e} to={modal.to} onClose={() => setModal(null)} onSaved={reload} />}
      {confirmDialog}
    </>
  );
}
