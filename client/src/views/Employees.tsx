'use client';

import { useEffect, useState, type ChangeEvent, type InputHTMLAttributes } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Users, ShieldCheck, Hourglass, FileUp, UserPlus, FileText } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import { useQuery } from '@/lib/useQuery';
import type { EmployeeSummary, LetterTemplate, LetterTemplates, OrgUnitRow, Paged, UnitType } from '@/lib/types';
import type { FieldControlProps } from '@/components/ui';

interface EmployeeList extends Paged<EmployeeSummary> {
  counts: Partial<Record<'all' | 'preboarding' | 'probation' | 'active' | 'notice' | 'exited' | 'archived', number>>;
}
interface ImportRow { row: number; data: Record<string, string>; errors: string[] }
interface ImportPreview { total: number; valid: number; invalid: number; rows: ImportRow[] }

const unitsOf = (units: OrgUnitRow[] | null, type: UnitType) => (units || []).filter((u) => u.type === type);
import { api, download, useApi } from '@/lib/api';
import { Async, Badge, CountBar, Field, ModuleCard, Modal, PageHeader, Pager, useForm, useToast } from '@/components/ui';

function CreateEmployeeModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const units = useApi<OrgUnitRow[]>('/org/units');
  const f = useForm({ employeeId: '', firstName: '', lastName: '', email: '', phone: '', designation: '', grade: '', department: '', branch: '', status: 'preboarding', joinDate: '', bankName: '', accountNumber: '' });
  const of = (t: UnitType) => unitsOf(units.data, t);
  const save = f.submit(async (v) => {
    const body = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== ''));
    const emp = await api<EmployeeSummary>('/employees', { method: 'POST', body });
    toast(`${emp.name} created`);
    onSaved();
    router.push(`/employees/${emp.id}`);
  });
  type Key = keyof typeof f.values;
  const input = (k: Key, props: InputHTMLAttributes<HTMLInputElement> = {}) => (p: FieldControlProps) => <input {...p} {...props} className={`input ${f.errors[k] ? 'invalid' : ''}`} value={f.values[k]} onChange={f.set(k)} />;
  return (
    <Modal wide title="Create Employee" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>{f.submitting ? 'Saving…' : 'Create Employee'}</button></>}>
      <form onSubmit={save} noValidate>
        {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
        <div className="form-row">
          <Field label="Employee ID" required error={f.errors.employeeId} hint="Format DP-EMP-0000">{input('employeeId', { placeholder: 'DP-EMP-0500' })}</Field>
          <Field label="Work email" required error={f.errors.email}>{input('email', { type: 'email' })}</Field>
          <Field label="First name" required error={f.errors.firstName}>{input('firstName')}</Field>
          <Field label="Last name" required error={f.errors.lastName}>{input('lastName')}</Field>
          <Field label="Designation" required error={f.errors.designation}>{input('designation')}</Field>
          <Field label="Grade" error={f.errors.grade}>
            {(p) => (
              <select {...p} className="select" value={f.values.grade} onChange={f.set('grade')}>
                <option value="">Select…</option>
                {of('grade').map((g) => <option key={g.id} value={g.code}>{g.code}</option>)}
              </select>
            )}
          </Field>
          <Field label="Department" required error={f.errors.department}>
            {(p) => (
              <select {...p} className={`select ${f.errors.department ? 'invalid' : ''}`} value={f.values.department} onChange={f.set('department')}>
                <option value="">Select…</option>
                {of('department').map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            )}
          </Field>
          <Field label="Branch / Location" required error={f.errors.branch}>
            {(p) => (
              <select {...p} className={`select ${f.errors.branch ? 'invalid' : ''}`} value={f.values.branch} onChange={f.set('branch')}>
                <option value="">Select…</option>
                {of('branch').map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            )}
          </Field>
          <Field label="Lifecycle state" required error={f.errors.status}>
            {(p) => (
              <select {...p} className="select" value={f.values.status} onChange={f.set('status')}>
                <option value="preboarding">Preboarding</option>
                <option value="probation">Probation</option>
                <option value="active">Active</option>
              </select>
            )}
          </Field>
          <Field label="Join date" required error={f.errors.joinDate}>{input('joinDate', { type: 'date' })}</Field>
          <Field label="Phone" error={f.errors.phone}>{input('phone')}</Field>
          <Field label="Bank name" error={f.errors.bankName}>{input('bankName')}</Field>
          <Field label="Bank account number" error={f.errors.accountNumber} hint="Stored encrypted; shown masked">{input('accountNumber', { autoComplete: 'off' })}</Field>
        </div>
      </form>
    </Modal>
  );
}

function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    setBusy(true);
    setError('');
    try {
      setPreview(await api<ImportPreview>('/employees/import/preview', { method: 'POST', form }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const r = await api<{ imported: number; reconciliation: { rejected: number } }>('/employees/import/commit', { method: 'POST', body: { rows: preview.rows.map((row) => row.data) } });
      toast(`Imported ${r.imported} employees · ${r.reconciliation.rejected} rejected`);
      onDone();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      title="Bulk CSV Import"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={() => download('/employees/import/template', 'template.csv')}>Download template</button>
          <button className="btn primary" disabled={!preview || preview.invalid > 0 || busy} onClick={commit}>Import {preview?.valid ?? ''} rows</button>
        </>
      }
    >
      {error && <div className="alert error" role="alert">{error}</div>}
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>Upload a CSV using the template. Every row is validated before anything is written; nothing is imported if any row has errors. XLSX files: save as CSV first.</p>
      <input type="file" accept=".csv,text/csv" onChange={onFile} aria-label="CSV file" disabled={busy} />
      {preview && (
        <>
          <p style={{ fontSize: 13 }}>
            <b>{preview.total}</b> rows · <span className="c-green">{preview.valid} valid</span> · <span className="c-red">{preview.invalid} with errors</span>
          </p>
          <div className="table-wrap" style={{ maxHeight: 320 }}>
            <table className="table dense">
              <thead><tr><th>Row</th><th>Employee ID</th><th>Name</th><th>Result</th></tr></thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.row}>
                    <td className="mono">{r.row}</td>
                    <td className="mono">{r.data.employeeId}</td>
                    <td>{r.data.firstName} {r.data.lastName}</td>
                    <td>{r.errors.length ? <span className="c-red" style={{ fontSize: 12 }}>{r.errors.join('; ')}</span> : <Badge kind="success">Ready</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}

type Editing = { new: true } | (LetterTemplate & { new?: false });

function LetterTemplatesModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const tpl = useApi<LetterTemplates>('/letters/templates?all=true');
  const [editing, setEditing] = useState<Editing | null>(null);
  const f = useForm({ code: '', name: '', subject: '', body: '' });
  const startEdit = (t: LetterTemplate | null) => {
    setEditing(t || { new: true });
    f.setValues(t ? { code: t.code, name: t.name, subject: t.subject, body: t.body } : { code: '', name: '', subject: '', body: '' });
  };
  const save = f.submit(async (v) => {
    const t = await api<LetterTemplate>('/letters/templates', { method: 'POST', body: v });
    toast(`${t.name} v${t.version} published`);
    setEditing(null);
    tpl.reload();
  });
  if (editing)
    return (
      <Modal wide title={editing.new ? 'New Letter Template' : `New version of ${editing.name}`} onClose={() => setEditing(null)} footer={<><button className="btn" onClick={() => setEditing(null)}>Back</button><button className="btn primary" onClick={save} disabled={f.submitting}>Publish{editing.new ? '' : ` v${editing.version + 1}`}</button></>}>
        {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
        <div className="form-row">
          <Field label="Code" required error={f.errors.code}>{(p) => <input {...p} className="input mono" value={f.values.code} onChange={f.set('code')} disabled={!editing.new} />}</Field>
          <Field label="Name" required error={f.errors.name}>{(p) => <input {...p} className="input" value={f.values.name} onChange={f.set('name')} />}</Field>
        </div>
        <Field label="Subject" required error={f.errors.subject}>{(p) => <input {...p} className="input" value={f.values.subject} onChange={f.set('subject')} />}</Field>
        <Field label="Body" required error={f.errors.body} hint="Separate paragraphs with a blank line.">{(p) => <textarea {...p} className="textarea" rows={10} value={f.values.body} onChange={f.set('body')} />}</Field>
        <div className="sub" style={{ lineHeight: 1.8 }}>
          Placeholders: {Object.entries(tpl.data?.fields || {}).map(([k, v]) => <code key={k} title={v} style={{ marginRight: 8 }}>{`{{${k}}}`}</code>)}
        </div>
      </Modal>
    );
  return (
    <Modal wide title="Letter Templates" onClose={onClose} footer={<button className="btn primary" onClick={() => startEdit(null)}>New Template</button>}>
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>Editing publishes a new version. Letters already issued keep the version they were produced from.</p>
      <Async state={tpl} empty={(d) => !d.templates.length}>
        {(d) => (
          <table className="table dense">
            <thead><tr><th>Template</th><th>Version</th><th>Status</th><th>Updated</th><th className="right">Action</th></tr></thead>
            <tbody>
              {d.templates.map((t) => (
                <tr key={t.id}>
                  <td><div className="strong">{t.name}</div><div className="sub mono">{t.code}</div></td>
                  <td>v{t.version}{t.restricted && <> <Badge kind="danger">Salary</Badge></>}</td>
                  <td><Badge kind={t.active ? 'success' : ''}>{t.active ? 'Active' : 'Superseded'}</Badge></td>
                  <td className="sub">{t.updatedBy}</td>
                  <td className="right">{t.active && <button className="link" onClick={() => startEdit(t)}>Edit</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Async>
    </Modal>
  );
}

export default function Employees() {
  const { can } = useAuth();
  const [params, setParams] = useQuery();
  const [status, setStatus] = useState(params.get('status') || 'all');
  const [page, setPage] = useState(1);
  const [department, setDepartment] = useState('');
  const [branch, setBranch] = useState('');
  const [modal, setModal] = useState<'create' | 'import' | 'letters' | null>(params.get('create') ? 'create' : null);
  const search = params.get('search') || '';
  const qs = new URLSearchParams({ status, page: String(page), limit: '10', ...(search && { search }), ...(department && { department }), ...(branch && { branch }) });
  const list = useApi<EmployeeList>(`/employees?${qs}`);
  const units = useApi<OrgUnitRow[]>('/org/units');
  const c: EmployeeList['counts'] = list.data?.counts || {};
  useEffect(() => setPage(1), [status, department, branch, search]);
  const of = (t: UnitType) => unitsOf(units.data, t);
  const closeModal = () => {
    setModal(null);
    if (params.get('create')) setParams((p) => p.delete('create'));
  };

  return (
    <>
      <PageHeader title="Employee Directory & Import" subtitle="Master employee records, lifecycle states, and bulk CSV/XLSX import validation (FR-EMP-01, FR-EMP-06, FR-EMP-07, FR-EMP-09)" />
      <div className="actions" style={{ marginTop: 16 }}>
        {can('employee.import') && <button className="btn" onClick={() => setModal('import')}><FileUp size={18} /> Bulk CSV Import</button>}
        {can('employee.write') && <button className="btn" onClick={() => setModal('letters')}><FileText size={18} /> Letter Templates</button>}
        {can('employee.write') && <button className="btn primary" onClick={() => setModal('create')}><UserPlus size={18} /> Create Employee</button>}
      </div>
      <CountBar
        items={[
          { key: 'all', label: 'All', count: c.all },
          { key: 'active', label: 'Active', count: c.active || 0 },
          { key: 'probation', label: 'Probation', count: c.probation || 0 },
          { key: 'notice', label: 'Notice', count: c.notice || 0 },
        ]}
        value={status}
        onChange={setStatus}
        onMore={() => download('/employees/export/csv', 'employees.csv')}
      />
      <div className="cards">
        <ModuleCard iconNode={<Users size={20} />} color="blue" title="Total Workforce" subtitle="All Employment Types" footLabel="Headcount" value={c.all} onClick={() => setStatus('all')} />
        <ModuleCard iconNode={<ShieldCheck size={20} />} color="green" title="Active Staff" subtitle="Confirmed & On-Roll" footLabel="Active" value={c.active || 0} onClick={() => setStatus('active')} />
        <ModuleCard iconNode={<Hourglass size={20} />} color="amber" title="Probation" subtitle="Confirmation Due" footLabel="Reviews" value={c.probation || 0} onClick={() => setStatus('probation')} />
        <ModuleCard iconNode={<FileUp size={20} />} color="red" title="Bulk Import" subtitle="CSV / XLSX Batch" footLabel="Preboarding" value={c.preboarding || 0} valueClass="c-blue" onClick={() => (can('employee.import') ? setModal('import') : setStatus('preboarding'))} />
      </div>
      <div className="filters" role="group" aria-label="Filters">
        <select className="select" value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Department">
          <option value="">All Departments</option>
          {of('department').map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Lifecycle state">
          <option value="all">All Lifecycle States</option>
          {['preboarding', 'probation', 'active', 'notice', 'exited', 'archived'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
        </select>
        <select className="select" value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch">
          <option value="">All Branches ({of('branch').length})</option>
          {of('branch').map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        {search && (
          <button className="chip-btn" onClick={() => setParams((p) => p.delete('search'))}>
            Search: “{search}” ✕
          </button>
        )}
      </div>
      <div className="table-card">
        <Async state={list} empty={(d) => !d.items.length} rows={6}>
          {(d) => (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>Employee ID</th><th>Name &amp; Designation</th><th>Department</th><th>Location</th><th>Lifecycle State</th><th className="right">Profile</th></tr>
                  </thead>
                  <tbody>
                    {d.items.map((e) => (
                      <tr key={e.id}>
                        <td className="mono" style={{ fontSize: 13 }}>{e.employeeId}</td>
                        <td><div className="strong">{e.name}</div><div className="sub">{e.designation}</div></td>
                        <td>{e.department?.name}</td>
                        <td>{e.branch?.name}</td>
                        <td><Badge status={e.status} /></td>
                        <td className="right"><Link className="link" href={`/employees/${e.id}`}>View Record</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="table-foot">
                <span>Showing {(d.page - 1) * 10 + 1}–{(d.page - 1) * 10 + d.items.length} of {d.total} employees</span>
                <Pager page={d.page} pages={d.pages} onChange={setPage} />
              </div>
            </>
          )}
        </Async>
      </div>
      {modal === 'create' && <CreateEmployeeModal onClose={closeModal} onSaved={list.reload} />}
      {modal === 'import' && <ImportModal onClose={closeModal} onDone={list.reload} />}
      {modal === 'letters' && <LetterTemplatesModal onClose={closeModal} />}
    </>
  );
}
