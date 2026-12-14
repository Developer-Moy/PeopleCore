'use client';

import { errorMessage } from '@/lib/forms';
import { useState } from 'react';
import { Building2, Network, IdCard, CalendarDays } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import type { OrgUnitRow, UnitType } from '@/lib/types';
import { api, useApi } from '@/lib/api';
import { Async, Badge, CountBar, Field, ModuleCard, Modal, PageHeader, Tabs, useForm, useToast } from '@/components/ui';

interface CompanySettings { name: string; timezone: string; utcOffset: string; currency: string; fiscalYear: string; dateFormat: string }
interface OrgSettings {
  company: CompanySettings;
  workweek: { weekendDays: number[] };
  attendance: { graceMinutes: number; halfDayAfterMinutes: number; overtimeMultiplier: number };
  payroll: { version: string; hourlyDivisor: number; pfRateOfBasic: number; cutoffDay: number };
}
interface OrgSummary { branches: number; departments: number; grades: number; designations: number; total: number; company: CompanySettings; policyVersion: string }
interface ChartNode { id: string; name: string; employeeId: string; designation?: string; department?: string; departmentCode?: string; branch?: string; directReports: number; totalReports: number; children: ChartNode[] }
interface OrgChartData { roots: ChartNode[]; validation: { selfReports: number; cycles: number; passed: boolean }; scope: 'team' | 'company' }

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function AddUnitModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const f = useForm({ type: 'department', code: '', name: '', description: '' });
  const save = f.submit(async (v) => {
    await api('/org/units', { method: 'POST', body: v });
    toast(`${v.name} added`);
    onSaved();
    onClose();
  });
  return (
    <Modal title="Add Org Unit" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Save</button></>}>
      <form onSubmit={save} noValidate>
        {f.formError && <div className="alert error">{f.formError}</div>}
        <Field label="Type" required error={f.errors.type}>
          {(p) => (
            <select {...p} className="select" value={f.values.type} onChange={f.set('type')}>
              <option value="branch">Branch / Location</option>
              <option value="department">Department</option>
              <option value="grade">Grade</option>
              <option value="designation">Designation</option>
            </select>
          )}
        </Field>
        <div className="form-row">
          <Field label="Code" required error={f.errors.code}>{(p) => <input {...p} className={`input ${f.errors.code ? 'invalid' : ''}`} value={f.values.code} onChange={f.set('code')} />}</Field>
          <Field label="Name" required error={f.errors.name}>{(p) => <input {...p} className={`input ${f.errors.name ? 'invalid' : ''}`} value={f.values.name} onChange={f.set('name')} />}</Field>
        </div>
        <Field label="Description" error={f.errors.description}>{(p) => <textarea {...p} className="textarea" value={f.values.description} onChange={f.set('description')} />}</Field>
      </form>
    </Modal>
  );
}

function OrgChart() {
  const chart = useApi<OrgChartData>('/org/chart');
  return (
    <Async state={chart}>
      {(d) => (
        <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 12, marginBottom: 24 }}>
            <Badge kind={d.validation.passed ? 'success' : 'danger'}>
              Cycle Validation: {d.validation.passed ? 'Passed' : 'Failed'} ({d.validation.selfReports} self-reports{d.validation.cycles ? `, ${d.validation.cycles} in cycles` : ''})
            </Badge>
            <span className="muted">Scoped to: {d.scope === 'company' ? 'All DataPollex Branches' : 'Your team'}</span>
          </div>
          {d.roots.map((root) => (
            <div key={root.id}>
              <div className="org-root">
                <div className="org-node">
                  <div style={{ fontWeight: 600 }}>{root.name}</div>
                  <div className="muted" style={{ fontSize: 12 }}>{root.designation} · {root.branch}</div>
                </div>
              </div>
              <div className="org-children">
                {root.children.map((c) => (
                  <div key={c.id} className="org-child">
                    <div className="head">
                      {c.name} <Badge kind={c.departmentCode === 'FIN' ? 'warn' : 'info'}>{c.departmentCode}</Badge>
                    </div>
                    <div className="meta">{c.designation} · {c.totalReports} {c.totalReports === c.directReports ? 'Reports' : 'Direct/Indirect'}</div>
                    <div className="foot">{c.children.map((g) => g.name).slice(0, 3).join(', ') || c.department}</div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
    </Async>
  );
}

function Units({ type }: { type?: UnitType }) {
  const units = useApi<OrgUnitRow[]>(`/org/units${type ? `?type=${type}` : ''}`);
  return (
    <Async state={units} empty={(d) => !d.length}>
      {(d) => (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Head</th><th className="right">Headcount</th></tr></thead>
            <tbody>
              {d.map((u) => (
                <tr key={u.id}>
                  <td className="mono">{u.code}</td>
                  <td className="strong">{u.name}<div className="sub">{u.description}</div></td>
                  <td><Badge kind="info">{u.type}</Badge></td>
                  <td>{u.head || '—'}</td>
                  <td className="right">{u.type === 'grade' || u.type === 'designation' ? '—' : u.headcount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Async>
  );
}

function Policy() {
  const { can } = useAuth();
  const toast = useToast();
  const settings = useApi<OrgSettings>('/org/settings');
  const [saving, setSaving] = useState(false);
  return (
    <Async state={settings}>
      {(s) => (
        <div className="tile-grid">
          <div className="tile">
            <div className="tile-title">Workweek</div>
            <div className="tile-sub">Weekend days (company timezone {s.company.timezone})</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
              {DAYS.map((d, i) => {
                const on = s.workweek.weekendDays.includes(i);
                return (
                  <button
                    key={d}
                    className={`btn sm ${on ? 'primary' : ''}`}
                    disabled={!can('org.write') || saving}
                    aria-pressed={on}
                    onClick={async () => {
                      setSaving(true);
                      const weekendDays = on ? s.workweek.weekendDays.filter((x) => x !== i) : [...s.workweek.weekendDays, i];
                      try {
                        await api('/org/settings/workweek', { method: 'PUT', body: { weekendDays } });
                        toast('Workweek policy updated (versioned & audited)');
                        settings.reload();
                      } catch (e) {
                        toast(errorMessage(e), 'error');
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    {d.slice(0, 3)}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="tile">
            <div className="tile-title">Attendance Policy</div>
            <div className="tile-sub">Draft values pending DataPollex approval (BR-01)</div>
            <dl className="kv" style={{ marginTop: 10 }}>
              <dt>Grace window</dt><dd>{s.attendance.graceMinutes} min</dd>
              <dt>Half-day below</dt><dd>{s.attendance.halfDayAfterMinutes / 60} hrs</dd>
              <dt>OT multiplier</dt><dd>{s.attendance.overtimeMultiplier}×</dd>
            </dl>
          </div>
          <div className="tile">
            <div className="tile-title">Company Calendar</div>
            <div className="tile-sub">Fiscal year and locale (OD-05)</div>
            <dl className="kv" style={{ marginTop: 10 }}>
              <dt>Fiscal year</dt><dd>{s.company.fiscalYear}</dd>
              <dt>Timezone</dt><dd>UTC{s.company.utcOffset}</dd>
              <dt>Currency</dt><dd>{s.company.currency}</dd>
              <dt>Payroll rules</dt><dd>{s.payroll.version}</dd>
            </dl>
          </div>
        </div>
      )}
    </Async>
  );
}

type UnitFilter = 'all' | 'branches' | 'departments' | 'grades';
type OrgTab = 'chart' | 'units' | 'policy';
const UNIT_TYPES: Record<Exclude<UnitFilter, 'all'>, UnitType> = { branches: 'branch', departments: 'department', grades: 'grade' };

export default function Organization() {
  const { can } = useAuth();
  const summary = useApi<OrgSummary>('/org/summary');
  const [filter, setFilter] = useState<UnitFilter>('all');
  const [tab, setTab] = useState<OrgTab>('chart');
  const [adding, setAdding] = useState(false);
  const s = summary.data;
  const unitType = filter === 'all' ? undefined : UNIT_TYPES[filter];

  return (
    <>
      <PageHeader title="Organization & Policies" subtitle="Branches, departments, grades, reporting hierarchy, and company calendar policies (FR-ORG-01 – FR-ORG-04)">
        {can('org.write') && (
          <button className="btn primary" onClick={() => setAdding(true)}>
            <Network size={18} /> Add Org Unit
          </button>
        )}
      </PageHeader>
      <CountBar<UnitFilter>
        items={[
          { key: 'all', label: 'All Units', count: s?.total },
          { key: 'branches', label: 'Branches', count: s?.branches },
          { key: 'departments', label: 'Departments', count: s?.departments },
          { key: 'grades', label: 'Grades', count: s?.grades },
        ]}
        value={filter}
        onChange={(k) => { setFilter(k); setTab(k === 'all' ? 'chart' : 'units'); }}
      />
      <div className="cards">
        <ModuleCard iconNode={<Building2 size={20} />} color="blue" title="Branches" subtitle="Corporate & Hubs" footLabel="Active" value={s?.branches} onClick={() => { setFilter('branches'); setTab('units'); }} />
        <ModuleCard iconNode={<Network size={20} />} color="green" title="Departments" subtitle="Reporting Units" footLabel="Active" value={s?.departments} onClick={() => { setFilter('departments'); setTab('units'); }} />
        <ModuleCard iconNode={<IdCard size={20} />} color="amber" title="Grades" subtitle="Designations & Bands" footLabel="Total" value={s?.grades} onClick={() => { setFilter('grades'); setTab('units'); }} />
        <ModuleCard iconNode={<CalendarDays size={20} />} color="navy" title="Fiscal Year" subtitle={s ? `${s.company.fiscalYear} · UTC${s.company.utcOffset}` : '…'} footLabel="Policy" value={s?.policyVersion} valueClass="c-blue" onClick={() => setTab('policy')} />
      </div>
      <section className="panel">
        <Tabs<OrgTab> tabs={[{ key: 'chart', label: 'Reporting Org Chart' }, { key: 'units', label: 'Branches & Departments' }, { key: 'policy', label: 'Workweek & Scope Policy' }]} value={tab} onChange={setTab} />
        {tab === 'chart' && <OrgChart />}
        {tab === 'units' && <Units type={unitType} />}
        {tab === 'policy' && <Policy />}
      </section>
      {adding && <AddUnitModal onClose={() => setAdding(false)} onSaved={summary.reload} />}
    </>
  );
}
