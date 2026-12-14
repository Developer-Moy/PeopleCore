'use client';

import { errorMessage } from '@/lib/forms';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Briefcase, Users, CalendarClock, BadgeCheck, Target, GraduationCap, Laptop, PackageCheck, Wrench, Archive } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { api, ApiError, useApi } from '@/lib/api';
import type { EmployeeSummary, OrgUnitRow, Paged } from '@/lib/types';

type Stage = 'screening' | 'interview' | 'offer' | 'ready_to_convert';
interface Candidate { id: string; name: string; role?: string; fitScore?: number; interviewAt?: string; offerVersion?: string; offerAcceptedOn?: string }
interface RecruitmentData {
  counts: { all: number; screening: number; interviews: number; offers: number; ready: number; openRoles: number };
  requisitions: Array<{ _id: string; title: string; headcount: number; requestedBy?: string; status: string }>;
  pipeline: Array<{ stage: Stage; candidates: Candidate[] }>;
}
interface Course { id: string; title: string; mandatory: boolean; scheduledAt?: string; status: string; enrolled: number; completed: number; attended: number }
interface TrainingData {
  counts: { all: number; mandatory: number; upcoming: number; completed: number };
  seats: number;
  completionRate: number;
  overdue: number;
  courses: Course[];
}
interface AppraisalCycle { _id: string; name: string; status: string; ratingScale?: string; selfAssessmentPct?: number; managerReviewPct?: number; completedReviews?: number }
interface PerformanceData {
  counts: { appraisals: number; training: number; assets: number };
  completion: number;
  activeCourses: number;
  assignedAssets: number;
  pendingClearances: number;
  cycles: AppraisalCycle[];
}
type AssetStatus = 'assigned' | 'in_stock' | 'return_pending' | 'maintenance';
interface Asset { id: string; tag: string; item: string; status: AssetStatus; location?: string; assignedTo: { id: string; name: string; status: string } | null }
interface AssetsData { counts: { all: number; assigned: number; inStock: number; maintenance: number; clearance: number }; assets: Asset[] }
type CandidateFilter = 'all' | Stage;
type CourseFilter = 'all' | 'mandatory' | 'upcoming' | 'completed';
type AssetFilter = 'all' | AssetStatus;
import { fmtDate, label } from '@/lib/format';
import { Async, Badge, CountBar, ErrorState, Field, Loading, ModuleCard, Modal, PageHeader, Tabs, useConfirm, useForm, useToast } from '@/components/ui';

const R2_NOTE = 'Release 2 module · outside Release 1 acceptance';

function Restricted() {
  return <ErrorState error={new ApiError('Forbidden', 403)} />;
}

/* ---------------- Recruitment ---------------- */

function RequisitionModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const units = useApi<OrgUnitRow[]>('/org/units?type=department');
  const f = useForm<{ title: string; headcount: number | string; department: string }>({ title: '', headcount: 1, department: '' });
  const save = f.submit(async (v) => {
    await api('/r2/recruitment/requisitions', { method: 'POST', body: { title: v.title, headcount: Number(v.headcount), department: v.department || undefined } });
    toast('Requisition submitted for approval');
    onSaved();
    onClose();
  });
  return (
    <Modal title="New Job Requisition" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Submit</button></>}>
      {f.formError && <div className="alert error">{f.formError}</div>}
      <Field label="Position title" required error={f.errors.title}>{(p) => <input {...p} className="input" value={f.values.title} onChange={f.set('title')} />}</Field>
      <div className="form-row">
        <Field label="Headcount" required error={f.errors.headcount}>{(p) => <input {...p} type="number" min="1" className="input" value={f.values.headcount} onChange={f.set('headcount')} />}</Field>
        <Field label="Department">{(p) => <select {...p} className="select" value={f.values.department} onChange={f.set('department')}><option value="">Select…</option>{(units.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}</Field>
      </div>
    </Modal>
  );
}

export function Recruitment() {
  const { can } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const [confirm, dialog] = useConfirm();
  const rec = useApi<RecruitmentData>(can('r2.read') ? '/r2/recruitment' : null);
  const [filter, setFilter] = useState<CandidateFilter>('all');
  const [adding, setAdding] = useState(false);
  if (!can('r2.read')) return <Restricted />;
  if (rec.loading && !rec.data) return <Loading rows={6} />;
  if (rec.error) return <ErrorState error={rec.error} onRetry={rec.reload} />;
  const d = rec.data;
  if (!d) return <Loading rows={6} />;
  const stages = filter === 'all' ? d.pipeline : d.pipeline.filter((p) => p.stage === filter);

  const convert = async (c: Candidate) => {
    if (!(await confirm({ title: `Convert ${c.name} to employee?`, message: 'Creates a preboarding employee record from the accepted offer.', confirmLabel: 'Convert' }))) return;
    try {
      const r = await api<{ employeeId: string; code: string }>(`/r2/recruitment/candidates/${c.id}/convert`, { method: 'POST' });
      toast(`${c.name} converted to ${r.code}`);
      router.push(`/employees/${r.employeeId}`);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  return (
    <>
      <PageHeader title="Recruitment & Applicant Tracking" subtitle={`Requisitions, candidate pipeline, interviews and offer-to-employee conversion (FR-REC-01) · ${R2_NOTE}`}>
        {can('r2.manage') && <button className="btn primary" onClick={() => setAdding(true)}>New Requisition</button>}
      </PageHeader>
      <CountBar<CandidateFilter>
        items={[
          { key: 'all', label: 'All Candidates', count: d.counts.all },
          { key: 'screening', label: 'Screening', count: d.counts.screening },
          { key: 'interview', label: 'Interviews', count: d.counts.interviews },
          { key: 'offer', label: 'Offers', count: d.counts.offers },
        ]}
        value={filter}
        onChange={setFilter}
      />
      <div className="cards">
        <ModuleCard iconNode={<Briefcase size={20} />} color="blue" title="Open Requisitions" subtitle="Approved Headcount" footLabel="Roles" value={d.counts.openRoles} />
        <ModuleCard iconNode={<Users size={20} />} color="green" title="Candidates" subtitle="Active Pipeline" footLabel="Total" value={d.counts.all} onClick={() => setFilter('all')} />
        <ModuleCard iconNode={<CalendarClock size={20} />} color="amber" title="Interviews" subtitle="Scheduled Panels" footLabel="Pending" value={d.counts.interviews} onClick={() => setFilter('interview')} />
        <ModuleCard iconNode={<BadgeCheck size={20} />} color="navy" title="Ready to Hire" subtitle="Offer Accepted" footLabel="Convert" value={d.counts.ready} valueClass="c-blue" onClick={() => setFilter('ready_to_convert')} />
      </div>
      <section className="panel">
        <h2 className="panel-title" style={{ marginBottom: 16 }}>Candidate Pipeline</h2>
        <div className="kanban">
          {stages.map((col) => (
            <div className="kanban-col" key={col.stage}>
              <div className="kanban-head">{label(col.stage)} <span className="muted">({col.candidates.length})</span></div>
              {col.candidates.map((c) => (
                <div className="kanban-card" key={c.id}>
                  <div className="strong">{c.name}</div>
                  <div className="sub">{c.role}</div>
                  <div className="sub">
                    {col.stage === 'screening' && c.fitScore != null && `Fit score ${c.fitScore}%`}
                    {col.stage === 'interview' && c.interviewAt}
                    {col.stage === 'offer' && c.offerVersion && `Offer ${c.offerVersion}`}
                    {col.stage === 'ready_to_convert' && c.offerAcceptedOn && `Accepted ${fmtDate(c.offerAcceptedOn)}`}
                  </div>
                  {col.stage === 'ready_to_convert' && can('employee.write') && (
                    <button className="btn sm primary" style={{ marginTop: 8 }} onClick={() => convert(c)}>Convert to Employee</button>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
        <h3 className="panel-subtitle" style={{ margin: '20px 0 8px' }}>Requisitions</h3>
        <table className="table dense">
          <thead><tr><th>Position</th><th>Headcount</th><th>Requested by</th><th>Status</th></tr></thead>
          <tbody>
            {d.requisitions.map((r) => (
              <tr key={r._id}><td className="strong">{r.title}</td><td>{r.headcount}</td><td>{r.requestedBy || '—'}</td><td><Badge status={r.status} /></td></tr>
            ))}
          </tbody>
        </table>
      </section>
      {adding && <RequisitionModal onClose={() => setAdding(false)} onSaved={rec.reload} />}
      {dialog}
    </>
  );
}

/* ---------------- Training ---------------- */

function CourseModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const f = useForm<{ title: string; scheduledAt: string; mandatory: boolean; targetCount: string }>({ title: '', scheduledAt: '', mandatory: false, targetCount: '' });
  const save = f.submit(async (v) => {
    await api('/r2/training/courses', { method: 'POST', body: { title: v.title, scheduledAt: v.scheduledAt, mandatory: v.mandatory, ...(v.targetCount && { targetCount: Number(v.targetCount) }) } });
    toast('Course scheduled');
    onSaved();
    onClose();
  });
  return (
    <Modal title="Schedule Course" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Schedule</button></>}>
      {f.formError && <div className="alert error">{f.formError}</div>}
      <Field label="Course title" required error={f.errors.title}>{(p) => <input {...p} className="input" value={f.values.title} onChange={f.set('title')} />}</Field>
      <div className="form-row">
        <Field label="Date" required error={f.errors.scheduledAt}>{(p) => <input {...p} type="date" className="input" value={f.values.scheduledAt} onChange={f.set('scheduledAt')} />}</Field>
        <Field label="Target seats">{(p) => <input {...p} type="number" min="0" className="input" value={f.values.targetCount} onChange={f.set('targetCount')} />}</Field>
      </div>
      <label style={{ display: 'flex', gap: 8, fontSize: 13 }}><input type="checkbox" checked={f.values.mandatory} onChange={f.set('mandatory')} /> Mandatory for all employees</label>
    </Modal>
  );
}

function CourseTable({ courses }: { courses: Course[] }) {
  return (
    <table className="table">
      <thead><tr><th>Course</th><th>Scheduled</th><th>Type</th><th className="right">Enrolled</th><th className="right">Attended</th><th className="right">Completed</th><th>Status</th></tr></thead>
      <tbody>
        {courses.map((c) => (
          <tr key={c.id}>
            <td className="strong">{c.title}</td>
            <td>{fmtDate(c.scheduledAt)}</td>
            <td>{c.mandatory ? <Badge kind="danger">Mandatory</Badge> : <Badge kind="info">Optional</Badge>}</td>
            <td className="right">{c.enrolled}</td>
            <td className="right">{c.attended}</td>
            <td className="right">{c.completed}</td>
            <td><Badge status={c.status} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Training() {
  const { can } = useAuth();
  const t = useApi<TrainingData>(can('r2.read') ? '/r2/training' : null);
  const [filter, setFilter] = useState<CourseFilter>('all');
  const [adding, setAdding] = useState(false);
  if (!can('r2.read')) return <Restricted />;
  if (t.loading && !t.data) return <Loading rows={6} />;
  if (t.error) return <ErrorState error={t.error} onRetry={t.reload} />;
  const d = t.data;
  if (!d) return <Loading rows={6} />;
  const now = new Date().toISOString();
  const courses = d.courses.filter((c) => filter === 'all' || (filter === 'mandatory' ? c.mandatory : filter === 'upcoming' ? (c.scheduledAt ?? '') > now : c.status === 'completed'));
  return (
    <>
      <PageHeader title="Training & Development" subtitle={`Course scheduling, enrolment, attendance and completion tracking (FR-TRN-01) · ${R2_NOTE}`}>
        {can('r2.manage') && <button className="btn primary" onClick={() => setAdding(true)}>Schedule Course</button>}
      </PageHeader>
      <CountBar<CourseFilter>
        items={[
          { key: 'all', label: 'All Courses', count: d.counts.all },
          { key: 'mandatory', label: 'Mandatory', count: d.counts.mandatory },
          { key: 'upcoming', label: 'Upcoming', count: d.counts.upcoming },
          { key: 'completed', label: 'Completed', count: d.counts.completed },
        ]}
        value={filter}
        onChange={setFilter}
      />
      <div className="cards">
        <ModuleCard iconNode={<GraduationCap size={20} />} color="blue" title="Courses" subtitle="Catalogue & Sessions" footLabel="Total" value={d.counts.all} onClick={() => setFilter('all')} />
        <ModuleCard iconNode={<Users size={20} />} color="green" title="Enrolments" subtitle="Seats Allocated" footLabel="Seats" value={d.seats} />
        <ModuleCard iconNode={<BadgeCheck size={20} />} color="amber" title="Completion" subtitle="Certified Learners" footLabel="Rate" value={`${d.completionRate}%`} valueClass="c-blue" />
        <ModuleCard iconNode={<CalendarClock size={20} />} color="red" title="Overdue" subtitle="Mandatory Not Done" footLabel="Learners" value={d.overdue} valueClass="c-red" onClick={() => setFilter('mandatory')} />
      </div>
      <section className="panel">
        <h2 className="panel-title" style={{ marginBottom: 16 }}>Course Schedule</h2>
        <CourseTable courses={courses} />
      </section>
      {adding && <CourseModal onClose={() => setAdding(false)} onSaved={t.reload} />}
    </>
  );
}

/* ---------------- Performance ---------------- */

export function Performance() {
  const { can } = useAuth();
  const router = useRouter();
  const perf = useApi<PerformanceData>(can('r2.read') ? '/r2/performance' : null);
  const [tab, setTab] = useState<'cycles'>('cycles');
  if (!can('r2.read')) return <Restricted />;
  if (perf.loading && !perf.data) return <Loading rows={6} />;
  if (perf.error) return <ErrorState error={perf.error} onRetry={perf.reload} />;
  const d = perf.data;
  if (!d) return <Loading rows={6} />;
  return (
    <>
      <PageHeader title="Performance, Training & Assets" subtitle={`Appraisal cycles, learning programs and company asset custody (FR-PER-01, FR-TRN-01, FR-AST-01) · ${R2_NOTE}`} />
      <CountBar<'cycles' | 'training' | 'assets'>
        items={[
          { key: 'cycles', label: 'Appraisals', count: d.counts.appraisals },
          { key: 'training', label: 'Training', count: d.counts.training },
          { key: 'assets', label: 'Assets', count: d.counts.assets },
        ]}
        value={tab}
        onChange={(k) => (k === 'cycles' ? setTab(k) : router.push(`/${k}`))}
      />
      <div className="cards">
        <ModuleCard iconNode={<Target size={20} />} color="blue" title="Appraisal Cycle" subtitle="Manager Reviews" footLabel="Complete" value={`${d.completion}%`} />
        <ModuleCard iconNode={<GraduationCap size={20} />} color="green" title="Training" subtitle="Active Courses" footLabel="Running" value={d.activeCourses} to="/training" />
        <ModuleCard iconNode={<Laptop size={20} />} color="amber" title="Assets Issued" subtitle="Laptops & Devices" footLabel="Assigned" value={d.assignedAssets} to="/assets" />
        <ModuleCard iconNode={<PackageCheck size={20} />} color="red" title="Exit Clearance" subtitle="Returns Pending" footLabel="Open" value={d.pendingClearances} valueClass="c-red" to="/assets" />
      </div>
      <section className="panel">
        <Tabs<'cycles'> tabs={[{ key: 'cycles', label: 'Appraisal Cycles' }]} value={tab} onChange={setTab} />
        <div className="tile-grid">
          {d.cycles.map((c) => (
            <div className="tile" key={c._id}>
              <div className="tile-title" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>{c.name} <Badge status={c.status === 'locked' ? 'completed' : 'pending'}>{label(c.status)}</Badge></div>
              <div className="tile-sub">Rating scale {c.ratingScale}</div>
              <dl className="kv" style={{ marginTop: 10 }}>
                <dt>Self assessment</dt><dd>{c.selfAssessmentPct ?? 0}%</dd>
                <dt>Manager review</dt><dd>{c.managerReviewPct ?? 0}%</dd>
                <dt>Completed reviews</dt><dd>{c.completedReviews ?? 0}</dd>
              </dl>
              <div className="progress" style={{ marginTop: 10 }}><span style={{ width: `${c.managerReviewPct ?? 0}%` }} /></div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

/* ---------------- Assets ---------------- */

function AssignModal({ asset, onClose, onSaved }: { asset: Asset; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const people = useApi<Paged<EmployeeSummary>>('/employees?limit=100&status=active');
  const f = useForm({ employee: '' });
  const save = f.submit(async (v) => {
    await api(`/r2/assets/${asset.id}/assign`, { method: 'POST', body: v });
    toast(`${asset.tag} assigned`);
    onSaved();
    onClose();
  });
  return (
    <Modal title={`Assign ${asset.tag} · ${asset.item}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={f.submitting}>Assign</button></>}>
      {f.formError && <div className="alert error">{f.formError}</div>}
      <Field label="Employee" required error={f.errors.employee}>
        {(p) => (
          <select {...p} className="select" value={f.values.employee} onChange={f.set('employee')}>
            <option value="">Select…</option>
            {(people.data?.items || []).map((e) => <option key={e.id} value={e.id}>{e.name} · {e.employeeId}</option>)}
          </select>
        )}
      </Field>
    </Modal>
  );
}

export function Assets() {
  const { can } = useAuth();
  const toast = useToast();
  const a = useApi<AssetsData>(can('r2.read') ? '/r2/assets' : null);
  const [filter, setFilter] = useState<AssetFilter>('all');
  const [assigning, setAssigning] = useState<Asset | null>(null);
  if (!can('r2.read')) return <Restricted />;
  if (a.loading && !a.data) return <Loading rows={6} />;
  if (a.error) return <ErrorState error={a.error} onRetry={a.reload} />;
  const d = a.data;
  if (!d) return <Loading rows={6} />;
  const list = d.assets.filter((x) => filter === 'all' || x.status === filter);
  const act = async (asset: Asset, action: 'return' | 'maintenance') => {
    try {
      await api(`/r2/assets/${asset.id}/${action}`, { method: 'POST' });
      toast(`${asset.tag} ${action === 'return' ? 'returned to stock' : 'sent to maintenance'}`);
      a.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <>
      <PageHeader title="Asset Management" subtitle={`Company asset register, custody assignment and exit clearance (FR-AST-01) · ${R2_NOTE}`} />
      <CountBar<AssetFilter>
        items={[
          { key: 'all', label: 'All Assets', count: d.counts.all },
          { key: 'assigned', label: 'Assigned', count: d.counts.assigned },
          { key: 'in_stock', label: 'In Stock', count: d.counts.inStock },
          { key: 'return_pending', label: 'Clearance', count: d.counts.clearance },
        ]}
        value={filter}
        onChange={setFilter}
      />
      <div className="cards">
        <ModuleCard iconNode={<Laptop size={20} />} color="blue" title="Assigned" subtitle="With Employees" footLabel="Units" value={d.counts.assigned} onClick={() => setFilter('assigned')} />
        <ModuleCard iconNode={<Archive size={20} />} color="green" title="In Stock" subtitle="Available to Issue" footLabel="Units" value={d.counts.inStock} onClick={() => setFilter('in_stock')} />
        <ModuleCard iconNode={<Wrench size={20} />} color="amber" title="Maintenance" subtitle="Under Repair" footLabel="Units" value={d.counts.maintenance} onClick={() => setFilter('maintenance')} />
        <ModuleCard iconNode={<PackageCheck size={20} />} color="red" title="Exit Clearance" subtitle="Return Pending" footLabel="Open" value={d.counts.clearance} valueClass="c-red" onClick={() => setFilter('return_pending')} />
      </div>
      <section className="panel">
        <h2 className="panel-title" style={{ marginBottom: 16 }}>Asset Register</h2>
        <table className="table">
          <thead><tr><th>Asset Tag</th><th>Item</th><th>Custodian</th><th>Location</th><th>Status</th><th className="right">Action</th></tr></thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.id}>
                <td className="mono">{x.tag}</td>
                <td className="strong">{x.item}</td>
                <td>{x.assignedTo ? <>{x.assignedTo.name}{x.assignedTo.status === 'notice' && <Badge kind="warn">Notice</Badge>}</> : '—'}</td>
                <td>{x.location || '—'}</td>
                <td><Badge status={x.status === 'return_pending' ? 'pending' : x.status === 'maintenance' ? 'exception' : x.status === 'assigned' ? 'approved' : 'draft'}>{label(x.status)}</Badge></td>
                <td className="right">
                  {can('r2.manage') && (
                    <div className="actions" style={{ justifyContent: 'flex-end' }}>
                      {x.status === 'in_stock' && <button className="link" onClick={() => setAssigning(x)}>Assign</button>}
                      {['assigned', 'return_pending'].includes(x.status) && <button className="link" onClick={() => act(x, 'return')}>Mark Returned</button>}
                      {x.status !== 'maintenance' && x.status !== 'assigned' && <button className="link" onClick={() => act(x, 'maintenance')}>Maintenance</button>}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {assigning && <AssignModal asset={assigning} onClose={() => setAssigning(null)} onSaved={a.reload} />}
    </>
  );
}
