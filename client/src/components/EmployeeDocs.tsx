'use client';

import { errorMessage } from '@/lib/forms';
import { useState } from 'react';
import { Upload, FileText, Printer, Download, Paperclip } from 'lucide-react';
import { useAuth, useUser } from '@/lib/auth';
import type { ChecklistItem, EmployeeDetail, EmployeeDocument, LetterTemplates, SessionUser } from '@/lib/types';

interface IssuedLetter { id: string; number: string; subject: string; purpose?: string; templateCode: string; templateVersion: number; issuedAt: string; issuedBy: string }
import { api, download, useApi } from '@/lib/api';
import { fmtDate, fmtDateTime, label, today } from '@/lib/format';
import { Async, Badge, Empty, Field, Modal, useForm, useToast } from '@/components/ui';

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.docx';
const CATEGORIES = ['identity', 'contract', 'tax', 'letter', 'certificate', 'other'];
const SELF_CATEGORIES = ['identity', 'tax', 'certificate', 'other'];

function expiryBadge(date: string | undefined) {
  if (!date) return null;
  const d = String(date).slice(0, 10);
  const soon = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  if (d < today()) return <Badge kind="danger">Expired</Badge>;
  if (d <= soon) return <Badge kind="warn">Expiring</Badge>;
  return null;
}

function canOpenFiles(user: SessionUser, can: (...p: string[]) => boolean, emp: EmployeeDetail) {
  return user.employee?.id === emp.id || can('employee.write', 'employee.sensitive');
}

function UploadDocumentModal({ emp, checklistItem, onClose, onSaved }: { emp: EmployeeDetail; checklistItem?: ChecklistItem; onClose: () => void; onSaved: () => void }) {
  const { can } = useAuth();
  const user = useUser();
  const toast = useToast();
  const isHr = can('employee.write');
  const cats = isHr ? CATEGORIES : SELF_CATEGORIES;
  const [file, setFile] = useState<File | null>(null);
  const f = useForm({ name: checklistItem ? checklistItem.task : '', category: checklistItem ? 'other' : cats[0], expiresOn: '' });
  const save = f.submit(async (v) => {
    if (!file) throw Object.assign(new Error('Choose a file to upload'), { fields: { file: 'Required' } });
    const form = new FormData();
    form.append('file', file);
    form.append('name', v.name);
    form.append('category', v.category);
    if (v.expiresOn) form.append('expiresOn', v.expiresOn);
    if (checklistItem) form.append('checklistItem', checklistItem._id);
    await api(`/employees/${emp.id}/documents`, { method: 'POST', form });
    toast(checklistItem ? 'Evidence attached' : 'Document uploaded for HR verification');
    onSaved();
    onClose();
  });
  const self = user.employee?.id === emp.id && !isHr;
  return (
    <Modal title={checklistItem ? `Attach evidence · ${checklistItem.task}` : 'Upload Document'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>{f.submitting ? 'Uploading…' : 'Upload'}</button></>}>
      {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
      <Field label="File" required error={f.errors.file} hint="PDF, PNG, JPG or DOCX, up to 10 MB. Files are checked and stored privately.">
        {(p) => <input {...p} type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] || null)} />}
      </Field>
      <Field label="Document name" required error={f.errors.name}>{(p) => <input {...p} className={`input ${f.errors.name ? 'invalid' : ''}`} value={f.values.name} onChange={f.set('name')} placeholder="e.g. Passport" />}</Field>
      <div className="form-row">
        <Field label="Category" required error={f.errors.category}>
          {(p) => <select {...p} className="select" value={f.values.category} onChange={f.set('category')}>{cats.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select>}
        </Field>
        <Field label="Expiry date" error={f.errors.expiresOn} hint="For passports, visas and permits">{(p) => <input {...p} type="date" className="input" value={f.values.expiresOn} onChange={f.set('expiresOn')} />}</Field>
      </div>
      {self && <p className="muted" style={{ fontSize: 12, margin: 0 }}>HR verifies documents you upload. Contracts and letters are added by HR.</p>}
    </Modal>
  );
}

function GenerateLetterModal({ emp, onClose, onIssued }: { emp: EmployeeDetail; onClose: () => void; onIssued: () => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const templates = useApi<LetterTemplates>('/letters/templates');
  const f = useForm({ template: '', purpose: '' });
  const list = (templates.data?.templates || []).filter((t) => !t.restricted || can('employee.sensitive'));
  const chosen = list.find((t) => t.id === (f.values.template || list[0]?.id));
  const save = f.submit(async (v) => {
    // Open the print window during the click so popup blockers allow it.
    const win = window.open('about:blank', '_blank');
    if (win) win.opener = null;
    let letter: { id: string; number: string };
    try {
      letter = await api<{ id: string; number: string }>('/letters/issue', { method: 'POST', body: { employee: emp.id, template: v.template || list[0]?.id, purpose: v.purpose || undefined } });
    } catch (err) {
      win?.close();
      throw err;
    }
    toast(`Letter ${letter.number} issued`);
    onIssued();
    onClose();
    if (win) win.location.href = `/api/letters/${letter.id}/print`;
  });
  return (
    <Modal wide title={`Generate Letter · ${emp.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting || !list.length}>Issue &amp; Print</button></>}>
      {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
      <Async state={templates}>
        {() =>
          list.length ? (
            <>
              <Field label="Template" required error={f.errors.template}>
                {(p) => (
                  <select {...p} className="select" value={f.values.template || list[0].id} onChange={f.set('template')}>
                    {list.map((t) => <option key={t.id} value={t.id}>{t.name} (v{t.version})</option>)}
                  </select>
                )}
              </Field>
              <Field label="Purpose" error={f.errors.purpose} hint="Printed on the letter, e.g. visa application">{(p) => <input {...p} className="input" value={f.values.purpose} onChange={f.set('purpose')} />}</Field>
              {chosen && (
                <div className="masked" style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 220, overflow: 'auto' }}>
                  <b>{chosen.subject}</b>
                  {'\n\n'}
                  {chosen.body}
                </div>
              )}
            </>
          ) : (
            <Empty>No letter templates are available to your role.</Empty>
          )
        }
      </Async>
    </Modal>
  );
}

export function DocumentsPanel({ emp, onChanged }: { emp: EmployeeDetail; onChanged: () => void }) {
  const { can } = useAuth();
  const user = useUser();
  const toast = useToast();
  const letters = useApi<IssuedLetter[]>(`/letters?employee=${emp.id}`);
  const [modal, setModal] = useState<'upload' | 'letter' | null>(null);
  const isHr = can('employee.write');
  const isSelf = user.employee?.id === emp.id;
  const files = canOpenFiles(user, can, emp);

  const setVerified = async (d: EmployeeDocument, verified: boolean) => {
    try {
      await api(`/employees/${emp.id}/documents/${d.id}`, { method: 'PATCH', body: { verified } });
      toast(verified ? `${d.name} verified` : `${d.name} marked unverified`);
      onChanged();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  return (
    <>
      <div className="actions" style={{ justifyContent: 'flex-end', marginBottom: 12 }}>
        {(isHr || isSelf) && <button className="btn sm" onClick={() => setModal('upload')}><Upload size={14} /> Upload Document</button>}
        {isHr && <button className="btn sm primary" onClick={() => setModal('letter')}><FileText size={14} /> Generate Letter</button>}
      </div>
      {emp.documents.length ? (
        <table className="table dense">
          <thead><tr><th>Document</th><th>Category</th><th>Expiry</th><th>Status</th><th className="right">Actions</th></tr></thead>
          <tbody>
            {emp.documents.map((d) => (
              <tr key={d.id}>
                <td><div className="strong">{d.name}</div><div className="sub">{d.uploadedAt ? `Uploaded ${fmtDate(d.uploadedAt)}` : ''}{d.size ? ` · ${d.size < 1024 ? `${d.size} B` : d.size < 1048576 ? `${Math.round(d.size / 1024)} KB` : `${(d.size / 1048576).toFixed(1)} MB`}` : ''}</div></td>
                <td>{label(d.category)}</td>
                <td>{fmtDate(d.expiresOn)} {expiryBadge(d.expiresOn)}</td>
                <td><Badge kind={d.verified ? 'success' : 'warn'}>{d.verified ? 'Verified' : 'Pending'}</Badge>{d.verifiedBy && <div className="sub">{d.verifiedBy}</div>}</td>
                <td className="right">
                  <div className="actions" style={{ justifyContent: 'flex-end' }}>
                    {files && d.hasFile && (
                      <button className="link" onClick={() => download(`/employees/${emp.id}/documents/${d.id}/file`, d.name).catch((e) => toast(errorMessage(e), 'error'))}>
                        <Download size={13} /> Download
                      </button>
                    )}
                    {files && !d.hasFile && <span className="muted" style={{ fontSize: 12 }}>Paper record</span>}
                    {isHr && <button className="link" onClick={() => setVerified(d, !d.verified)}>{d.verified ? 'Unverify' : 'Verify'}</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty>No documents on file.</Empty>
      )}

      <h3 className="panel-subtitle" style={{ margin: '20px 0 8px' }}>Issued Letters</h3>
      <Async state={letters} empty={(d) => !d.length} rows={2}>
        {(d) => (
          <table className="table dense">
            <thead><tr><th>Reference</th><th>Letter</th><th>Template</th><th>Issued</th><th className="right">Open</th></tr></thead>
            <tbody>
              {d.map((l) => (
                <tr key={l.id}>
                  <td className="mono">{l.number}</td>
                  <td><div className="strong">{l.subject}</div>{l.purpose && <div className="sub">Purpose: {l.purpose}</div>}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{l.templateCode} v{l.templateVersion}</td>
                  <td>{fmtDateTime(l.issuedAt)}<div className="sub">{l.issuedBy}</div></td>
                  <td className="right"><button className="link" onClick={() => window.open(`/api/letters/${l.id}/print`, '_blank', 'noopener')}><Printer size={13} /> Print</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Async>

      {modal === 'upload' && <UploadDocumentModal emp={emp} onClose={() => setModal(null)} onSaved={onChanged} />}
      {modal === 'letter' && <GenerateLetterModal emp={emp} onClose={() => setModal(null)} onIssued={letters.reload} />}
    </>
  );
}

function EvidenceModal({ emp, item, onClose, onSaved }: { emp: EmployeeDetail; item: ChecklistItem; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const f = useForm({ status: item.status === 'pending' ? 'done' : item.status, evidence: item.evidence || '', evidenceDocument: item.evidenceDocument?.id || '' });
  const save = f.submit(async (v) => {
    await api(`/employees/${emp.id}/onboarding/${item._id}`, { method: 'PATCH', body: { status: v.status, evidence: v.evidence, evidenceDocument: v.evidenceDocument || null } });
    toast(`${item.task}: ${label(v.status)}`);
    onSaved();
    onClose();
  });
  return (
    <Modal title={`Update task · ${item.task}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Save</button></>}>
      {f.formError && !Object.keys(f.errors).length && <div className="alert error" role="alert">{f.formError}</div>}
      <Field label="Status" required>
        {(p) => (
          <select {...p} className="select" value={f.values.status} onChange={f.set('status')}>
            <option value="pending">Pending</option>
            <option value="done">Done</option>
            <option value="waived">Waived</option>
          </select>
        )}
      </Field>
      <Field label={f.values.status === 'waived' ? 'Reason for waiving' : 'Evidence note'} required={f.values.status === 'waived'} error={f.errors.evidence} hint="e.g. 'Laptop DP-AST-0112 handed over, signed receipt on file'">
        {(p) => <textarea {...p} className={`textarea ${f.errors.evidence ? 'invalid' : ''}`} value={f.values.evidence} onChange={f.set('evidence')} />}
      </Field>
      <Field label="Supporting document" error={f.errors.evidenceDocument} hint="Pick a document already on this record, or use Attach file in the checklist.">
        {(p) => (
          <select {...p} className="select" value={f.values.evidenceDocument} onChange={f.set('evidenceDocument')}>
            <option value="">None</option>
            {emp.documents.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
      </Field>
    </Modal>
  );
}

export function ChecklistPanel({ emp, items, onChanged }: { emp: EmployeeDetail; items: ChecklistItem[]; onChanged: () => void }) {
  const { can } = useAuth();
  const user = useUser();
  const toast = useToast();
  const [modal, setModal] = useState<{ kind: 'attach' | 'update'; item: ChecklistItem } | null>(null);
  const canEdit = can('employee.write');
  const files = canOpenFiles(user, can, emp);
  if (!items?.length) return <Empty>No checklist items.</Empty>;
  const done = items.filter((i) => i.status !== 'pending').length;
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, fontSize: 13 }}>
        <div className="progress" style={{ flex: 1, maxWidth: 280 }}><span style={{ width: `${Math.round((done / items.length) * 100)}%` }} /></div>
        <span className="muted">{done} of {items.length} complete</span>
      </div>
      <table className="table dense">
        <thead><tr><th>Task</th><th>Owner</th><th>Due</th><th>Status</th><th>Evidence</th>{canEdit && <th className="right">Action</th>}</tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i._id}>
              <td className="strong">{i.task}</td>
              <td>{i.owner}</td>
              <td>{fmtDate(i.dueDate)}</td>
              <td><Badge kind={i.status === 'done' ? 'success' : i.status === 'waived' ? 'info' : 'warn'}>{label(i.status)}</Badge>{i.completedBy && <div className="sub">{i.completedBy}</div>}</td>
              <td style={{ maxWidth: 260 }}>
                {i.evidence && <div style={{ fontSize: 12 }}>{i.evidence}</div>}
                {i.evidenceDocument && (
                  files ? (
                    <button className="link" style={{ fontSize: 12 }} onClick={() => download(`/employees/${emp.id}/documents/${i.evidenceDocument!.id}/file`, i.evidenceDocument!.name ?? "evidence").catch((e) => toast(errorMessage(e), 'error'))}>
                      <Paperclip size={12} /> {i.evidenceDocument.name}
                    </button>
                  ) : (
                    <span className="sub"><Paperclip size={12} /> {i.evidenceDocument.name}</span>
                  )
                )}
                {!i.evidence && !i.evidenceDocument && <span className="muted">—</span>}
              </td>
              {canEdit && (
                <td className="right">
                  <div className="actions" style={{ justifyContent: 'flex-end' }}>
                    <button className="link" onClick={() => setModal({ kind: 'attach', item: i })}>Attach file</button>
                    <button className="link" onClick={() => setModal({ kind: 'update', item: i })}>Update</button>
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {modal?.kind === 'attach' && <UploadDocumentModal emp={emp} checklistItem={modal.item} onClose={() => setModal(null)} onSaved={onChanged} />}
      {modal?.kind === 'update' && <EvidenceModal emp={emp} item={modal.item} onClose={() => setModal(null)} onSaved={onChanged} />}
    </>
  );
}
