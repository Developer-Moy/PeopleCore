'use client';

import { errorMessage } from '@/lib/forms';
import { useState } from 'react';
import { FileBarChart, ShieldCheck, KeyRound, Download } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import type { EmployeeSummary, Paged } from '@/lib/types';
import { api, download, useApi } from '@/lib/api';
import { fmtDateTime, label } from '@/lib/format';
import { Async, Badge, CountBar, Field, Modal, ModuleCard, PageHeader, Pager, Tabs, useForm, useToast } from '@/components/ui';

interface Catalog {
  reports: Array<{ id: string; title: string; allowed: boolean }>;
  counts: { auditEvents?: number; payroll?: number; rbac?: number; exports?: number; roles?: number };
}
interface AuditEntry { _id: string; at: string; actorEmail?: string; action: string; entity?: string; note?: string; outcome?: 'success' | 'failure' | 'denied'; ip?: string }
interface Health {
  database: string;
  uptimeSeconds: number;
  memoryMb: number;
  jobs: {
    emailDelivery: Partial<Record<'sent' | 'failed' | 'queued', number>>;
    milestoneAlerts: { at: string; probation: number; contract: number; documents: number; approvals: number } | null;
  };
}
interface Rbac { roles: Array<{ role: string; label: string; users: number }>; permissions: Array<{ permission: string; roles: string[] }> }
interface AdminUser { id: string; email: string; roles: string[]; roleLabels: string[]; status: string; lastLoginAt?: string; employee: { name: string } | null }
type AuditCategory = 'all' | 'payroll' | 'rbac' | 'export';
type ReportsTab = 'reports' | 'audit' | 'rbac';

const ROLE_COLS = ['SYS_ADMIN', 'HR_ADMIN', 'PAYROLL_OFFICER', 'FINANCE_APPROVER', 'MANAGER', 'EMPLOYEE', 'AUDITOR'];

function StandardReports({ catalog }: { catalog: Catalog }) {
  const toast = useToast();
  return (
    <table className="table">
      <thead><tr><th>Report</th><th>Access</th><th className="right">Export</th></tr></thead>
      <tbody>
        {catalog.reports.map((r) => (
          <tr key={r.id}>
            <td className="strong">{r.title}</td>
            <td>{r.allowed ? <Badge kind="success">Allowed</Badge> : <Badge>Restricted</Badge>}</td>
            <td className="right">
              {r.allowed && (
                <div className="actions" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn sm" onClick={() => download(`/reports/${r.id}/export?format=csv`, `${r.id}.csv`).then(() => toast('Export recorded in the audit log')).catch((e) => toast(errorMessage(e), 'error'))}>
                    <Download size={14} /> Excel (CSV)
                  </button>
                  <button className="btn sm" onClick={() => window.open(`/api/reports/${r.id}/export?format=html`, '_blank', 'noopener')}>
                    PDF
                  </button>
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AuditLog({ category }: { category: AuditCategory }) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const log = useApi<Paged<AuditEntry>>(`/reports/audit?category=${category}&page=${page}&limit=20${q ? `&search=${encodeURIComponent(q)}` : ''}`);
  return (
    <>
      <form className="filters" style={{ marginTop: 0 }} onSubmit={(e) => { e.preventDefault(); setQ(search); setPage(1); }}>
        <input className="input" style={{ maxWidth: 320 }} placeholder="Search action, actor or entity…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search audit log" />
        <button className="btn sm">Search</button>
      </form>
      <Async state={log} empty={(d) => !d.items.length}>
        {(d) => (
          <>
            <div className="table-wrap">
              <table className="table dense">
                <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Result</th><th>Source</th></tr></thead>
                <tbody>
                  {d.items.map((a) => (
                    <tr key={a._id}>
                      <td className="mono" style={{ fontSize: 12 }}>{fmtDateTime(a.at)}</td>
                      <td>{a.actorEmail || 'system'}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{a.action}</td>
                      <td className="muted">{a.entity}{a.note ? ` · ${a.note}` : ''}</td>
                      <td><Badge kind={(a.outcome ?? 'success') === 'success' ? 'success' : 'danger'}>{label(a.outcome || 'success')}</Badge></td>
                      <td className="mono muted" style={{ fontSize: 11 }}>{a.ip || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="table-foot" style={{ borderTop: 0 }}>
              <span>{d.total} events · append-only</span>
              <Pager page={d.page} pages={d.pages} onChange={setPage} />
            </div>
          </>
        )}
      </Async>
    </>
  );
}

function ProvisionUserModal({ roles, onClose, onSaved }: { roles: Rbac['roles']; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const emps = useApi<Paged<EmployeeSummary>>('/employees?limit=100');
  const f = useForm<{ employeeId: string; email: string; roles: string[] }>({ employeeId: '', email: '', roles: ['EMPLOYEE'] });
  const [activationLink, setActivationLink] = useState('');
  const toggleRole = (role: string) =>
    f.setValues((v) => ({ ...v, roles: v.roles.includes(role) ? v.roles.filter((r) => r !== role) : [...v.roles, role] }));
  const save = f.submit(async (v) => {
    const r = await api<{ email: string; activationPath?: string }>('/admin/users', {
      method: 'POST',
      body: { email: v.email, roles: v.roles, ...(v.employeeId && { employeeId: v.employeeId }) },
    });
    toast(`Provisioned account for ${r.email}`);
    onSaved();
    if (r.activationPath) setActivationLink(`${window.location.origin}${r.activationPath}`);
    else onClose();
  });
  return (
    <Modal
      title="Provision User Account"
      onClose={onClose}
      footer={
        activationLink ? (
          <button className="btn primary" onClick={onClose}>Done</button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" onClick={save} disabled={f.submitting}>{f.submitting ? 'Provisioning…' : 'Create & Generate Link'}</button>
          </>
        )
      }
    >
      {activationLink ? (
        <div className="alert success" role="status">
          Account provisioned. Share this single-use activation link with the employee:
          <div className="mono" style={{ marginTop: 8, wordBreak: 'break-all', fontSize: 12 }}>{activationLink}</div>
        </div>
      ) : (
        <form onSubmit={save} noValidate>
          {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
          <Field label="Link to Employee (optional)" error={f.errors.employeeId}>
            {(p) => (
              <select
                {...p}
                className="select"
                value={f.values.employeeId}
                onChange={(e) => {
                  const emp = emps.data?.items.find((x) => x.id === e.target.value);
                  f.setValues((v) => ({ ...v, employeeId: e.target.value, email: emp?.email || v.email }));
                }}
              >
                <option value="">System / unlinked account</option>
                {(emps.data?.items || []).map((e) => <option key={e.id} value={e.id}>{e.employeeId} · {e.name}</option>)}
              </select>
            )}
          </Field>
          <Field label="Work Email" required error={f.errors.email}>
            {(p) => <input {...p} type="email" className={`input ${f.errors.email ? 'invalid' : ''}`} value={f.values.email} onChange={f.set('email')} />}
          </Field>
          <Field label="Assigned Roles" required error={f.errors.roles}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {roles.map((r) => (
                <label key={r.role} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                  <input type="checkbox" checked={f.values.roles.includes(r.role)} onChange={() => toggleRole(r.role)} />
                  {r.label}
                </label>
              ))}
            </div>
          </Field>
        </form>
      )}
    </Modal>
  );
}

function EditRolesModal({ user, roles, onClose, onSaved }: { user: AdminUser; roles: Rbac['roles']; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const f = useForm<{ roles: string[] }>({ roles: user.roles || [] });
  const toggleRole = (role: string) =>
    f.setValues((v) => ({ ...v, roles: v.roles.includes(role) ? v.roles.filter((r) => r !== role) : [...v.roles, role] }));
  const save = f.submit(async (v) => {
    await api(`/admin/users/${user.id}`, { method: 'PATCH', body: { roles: v.roles } });
    toast(`Roles updated for ${user.email}`);
    onSaved();
    onClose();
  });
  return (
    <Modal title={`Assign Roles · ${user.email}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Save Roles</button></>}>
      {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
      <div style={{ display: 'grid', gap: 8 }}>
        {roles.map((r) => (
          <label key={r.role} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={f.values.roles.includes(r.role)} onChange={() => toggleRole(r.role)} />
            {r.label}
          </label>
        ))}
      </div>
    </Modal>
  );
}

function RbacHealth() {
  const { can } = useAuth();
  const toast = useToast();
  const rbac = useApi<Rbac>('/reports/rbac');
  const health = useApi<Health>('/reports/health');
  const users = useApi<AdminUser[]>(can('admin.manage') ? '/admin/users' : null);
  const [provisioning, setProvisioning] = useState(false);
  const [editingRoles, setEditingRoles] = useState<AdminUser | null>(null);
  const runAlerts = async () => {
    try {
      const r = await api<{ probation: number; contract: number; documents: number; approvals: number }>('/admin/jobs/milestone-alerts', { method: 'POST' });
      toast(`Alerts sent: ${r.probation + r.contract + r.documents + r.approvals} (already-notified milestones are skipped)`);
      health.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const setStatus = async (u: AdminUser, status: 'active' | 'suspended' | 'deactivated') => {
    try {
      await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { status } });
      toast(`${u.email} is now ${status}`);
      users.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <>
      <Async state={health}>
        {(h) => (
          <div className="stats" style={{ marginTop: 0 }}>
            <div className="stat"><div className="stat-label">Database</div><div className={`stat-value ${h.database === 'up' ? 'c-green' : 'c-red'}`}>{label(h.database)}</div></div>
            <div className="stat"><div className="stat-label">Uptime</div><div className="stat-value">{Math.floor(h.uptimeSeconds / 3600)}h {Math.floor((h.uptimeSeconds % 3600) / 60)}m</div></div>
            <div className="stat"><div className="stat-label">Memory</div><div className="stat-value">{h.memoryMb} MB</div></div>
            <div className="stat"><div className="stat-label">Email Jobs (sent / failed)</div><div className="stat-value">{h.jobs.emailDelivery.sent || 0} / <span className="c-red">{h.jobs.emailDelivery.failed || 0}</span></div></div>
            <div className="stat">
              <div className="stat-label">Milestone Alerts</div>
              <div className="stat-value" style={{ fontSize: 15 }}>{h.jobs.milestoneAlerts ? fmtDateTime(h.jobs.milestoneAlerts.at) : 'Not run yet'}</div>
              {h.jobs.milestoneAlerts && <div className="stat-note">{h.jobs.milestoneAlerts.probation} probation · {h.jobs.milestoneAlerts.contract} contract · {h.jobs.milestoneAlerts.documents} document · {h.jobs.milestoneAlerts.approvals} overdue</div>}
              {can('admin.manage', 'employee.write') && <button className="link" style={{ marginTop: 6 }} onClick={runAlerts}>Run now</button>}
            </div>
          </div>
        )}
      </Async>
      <h3 className="panel-subtitle" style={{ margin: '16px 0 8px' }}>Role-Based Access Matrix (deny by default)</h3>
      <Async state={rbac}>
        {(r) => (
          <div className="table-wrap">
            <table className="table dense">
              <thead>
                <tr>
                  <th>Permission</th>
                  {ROLE_COLS.map((role) => <th key={role} style={{ textAlign: 'center' }}>{r.roles.find((x) => x.role === role)?.label}<div className="sub">{r.roles.find((x) => x.role === role)?.users} users</div></th>)}
                </tr>
              </thead>
              <tbody>
                {r.permissions.map((p) => (
                  <tr key={p.permission}>
                    <td className="mono" style={{ fontSize: 12 }}>{p.permission}</td>
                    {ROLE_COLS.map((role) => <td key={role} style={{ textAlign: 'center' }} className={p.roles.includes(role) ? 'c-green' : 'muted'}>{p.roles.includes(role) ? '✓' : '·'}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Async>
      {can('admin.manage') && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '20px 0 8px' }}>
            <h3 className="panel-subtitle" style={{ margin: 0 }}>User Accounts</h3>
            <button className="btn sm primary" onClick={() => setProvisioning(true)}>Provision User</button>
          </div>
          <Async state={users}>
            {(list) => (
              <table className="table dense">
                <thead><tr><th>User</th><th>Roles</th><th>Last login</th><th>Status</th><th className="right">Action</th></tr></thead>
                <tbody>
                  {list.map((u) => (
                    <tr key={u.id}>
                      <td><div className="strong">{u.employee?.name || u.email}</div><div className="sub">{u.email}</div></td>
                      <td>{u.roleLabels.join(', ')}</td>
                      <td>{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : '—'}</td>
                      <td><Badge kind={u.status === 'active' ? 'success' : u.status === 'deactivated' ? 'danger' : 'warn'}>{label(u.status)}</Badge></td>
                      <td className="right">
                        <div className="actions" style={{ justifyContent: 'flex-end' }}>
                          <button className="link" onClick={() => setEditingRoles(u)}>Roles</button>
                          {u.status === 'active' ? (
                            <>
                              <button className="link" onClick={() => setStatus(u, 'suspended')}>Suspend</button>
                              <button className="link c-red" onClick={() => setStatus(u, 'deactivated')}>Deactivate</button>
                            </>
                          ) : (
                            <button className="link" onClick={() => setStatus(u, 'active')}>Activate</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Async>
          {provisioning && rbac.data && <ProvisionUserModal roles={rbac.data.roles} onClose={() => setProvisioning(false)} onSaved={() => { users.reload(); rbac.reload(); }} />}
          {editingRoles && rbac.data && <EditRolesModal user={editingRoles} roles={rbac.data.roles} onClose={() => setEditingRoles(null)} onSaved={() => { users.reload(); rbac.reload(); }} />}
        </>
      )}
    </>
  );
}

export default function Reports() {
  const { can } = useAuth();
  const catalog = useApi<Catalog>(can('report.read', 'report.payroll') ? '/reports/catalog' : null);
  const [category, setCategory] = useState<AuditCategory>('all');
  const [tab, setTab] = useState<ReportsTab>(can('report.read', 'report.payroll') ? 'reports' : 'audit');
  const c = catalog.data?.counts;
  const tabs: Array<{ key: ReportsTab; label: string }> = [
    ...(can('report.read', 'report.payroll') ? [{ key: 'reports' as const, label: 'Standard Reports' }] : []),
    ...(can('audit.read') ? [{ key: 'audit' as const, label: 'Audit Log' }] : []),
    ...(can('audit.read', 'admin.manage') ? [{ key: 'rbac' as const, label: 'RBAC & System Health' }] : []),
  ];
  return (
    <>
      <PageHeader title="Reports, Audit & Administration" subtitle="Standard HR/payroll reports, immutable audit trail, role-based access and system health (FR-REP, FR-AUD, FR-ADM)" />
      {can('audit.read') && (
        <CountBar<AuditCategory>
          items={[
            { key: 'all', label: 'All Events', count: c?.auditEvents },
            { key: 'payroll', label: 'Payroll', count: c?.payroll },
            { key: 'rbac', label: 'RBAC', count: c?.rbac },
            { key: 'export', label: 'Exports', count: c?.exports },
          ]}
          value={category}
          onChange={(k) => { setCategory(k); setTab('audit'); }}
        />
      )}
      <div className="cards">
        <ModuleCard iconNode={<FileBarChart size={20} />} color="blue" title="Standard Reports" subtitle="Headcount, Payroll, Leave" footLabel="Available" value={catalog.data?.reports.filter((r) => r.allowed).length} onClick={() => setTab('reports')} />
        <ModuleCard iconNode={<ShieldCheck size={20} />} color="green" title="Audit Trail" subtitle="Append-only Events" footLabel="Events" value={c?.auditEvents} onClick={() => can('audit.read') && setTab('audit')} />
        <ModuleCard iconNode={<KeyRound size={20} />} color="amber" title="Access Control" subtitle="RBAC Matrix" footLabel="Roles" value={c?.roles} onClick={() => can('audit.read', 'admin.manage') && setTab('rbac')} />
        <ModuleCard iconNode={<Download size={20} />} color="navy" title="Data Exports" subtitle="Logged & Restricted" footLabel="Exports" value={c?.exports} valueClass="c-blue" onClick={() => { setCategory('export'); can('audit.read') && setTab('audit'); }} />
      </div>
      <section className="panel">
        <Tabs tabs={tabs} value={tab} onChange={setTab} />
        {tab === 'reports' && <Async state={catalog}>{(d) => <StandardReports catalog={d} />}</Async>}
        {tab === 'audit' && <AuditLog category={category} />}
        {tab === 'rbac' && <RbacHealth />}
      </section>
    </>
  );
}
