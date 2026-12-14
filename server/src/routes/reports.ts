import { Router } from 'express';
import mongoose from 'mongoose';
import Employee from '../models/Employee.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { AttendanceRecord } from '../models/Attendance.js';
import { LeaveBalance, availableOf } from '../models/Leave.js';
import { PayrollRun } from '../models/Payroll.js';
import { ApprovalRequest, Notification } from '../models/Workflow.js';
import { authorize, can, employeeScope } from '../middleware/auth.js';
import { alertStatus } from '../services/alerts.js';
import { asyncHandler, forbidden, notFound, paginate, toCsv, escapeRegex, sendPrintable } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { PERMISSIONS, ROLES, ROLE_LABELS, isRole, type Permission } from '../config/permissions.js';
import type { SessionUser } from '../models/User.js';
import type { CsvColumn } from '../utils/http.js';
import { fullName, type NamedRef, type PersonRef } from '../types/refs.js';

/** A report's output as a plain table of display values. */
interface ReportTable {
  headers: string[];
  rows: unknown[][];
}
interface ReportDef {
  title: string;
  permission: Permission;
  build(user: SessionUser): Promise<ReportTable>;
}

/** Build a report table; the row type is inferred from `rows` and checked against the columns. */
function table<T>(rows: T[], columns: CsvColumn<T>[]): ReportTable {
  return {
    headers: columns.map((c) => c.label),
    rows: rows.map((r) => columns.map((c) => (typeof c.value === 'function' ? c.value(r) : r[c.value]))),
  };
}
import { companyDate, companyTime } from '../utils/dates.js';

const router = Router();

// Report definitions (FR-REP-01). Each returns { columns, rows } within the viewer's scope (FR-REP-04).
const REPORTS: Record<string, ReportDef> = {
  headcount: {
    title: 'Headcount, Joiners & Attrition',
    permission: 'report.read',
    async build(user) {
      const scope = await employeeScope(user);
      const emps = await Employee.find(scope ? { _id: { $in: scope } } : {}).populate<{ department: NamedRef | null; branch: NamedRef | null }>('department branch', 'name').lean();
      return table(emps, [
          { label: 'Employee ID', value: 'employeeId' },
          { label: 'Name', value: (e) => fullName(e) },
          { label: 'Department', value: (e) => e.department?.name },
          { label: 'Location', value: (e) => e.branch?.name },
          { label: 'Lifecycle State', value: 'status' },
          { label: 'Joined', value: (e) => e.joinDate?.toISOString().slice(0, 10) },
          { label: 'Last Working Day', value: (e) => e.separation?.lastWorkingDay?.toISOString().slice(0, 10) },
        ]);
    },
  },
  payroll_register: {
    title: 'Payroll Register & Salary Cost',
    permission: 'report.payroll',
    async build() {
      const run = await PayrollRun.findOne({ status: { $ne: 'cancelled' } }).sort({ year: -1, month: -1 }).lean();
      return table(run?.lines || [], [
          { label: 'Run', value: () => run?.code },
          { label: 'Employee ID', value: 'employeeId' },
          { label: 'Name', value: 'name' },
          { label: 'Gross', value: (l) => (l.gross ?? 0).toFixed(2) },
          { label: 'Deductions', value: (l) => (l.totalDeductions ?? 0).toFixed(2) },
          { label: 'Net', value: (l) => (l.net ?? 0).toFixed(2) },
          { label: 'Flags', value: (l) => l.flags.join(' ') },
        ]);
    },
  },
  attendance_leave: {
    title: 'Attendance, Overtime & Leave Balances',
    permission: 'report.read',
    async build(user) {
      const scope = await employeeScope(user);
      const empFilter: Record<string, unknown> = scope ? { _id: { $in: scope } } : { status: { $in: ['probation', 'active', 'notice'] } };
      const emps = await Employee.find(empFilter, 'employeeId firstName lastName').lean();
      const ids = emps.map((e) => e._id);
      const month = companyDate().slice(0, 7);
      const att = await AttendanceRecord.aggregate<{ _id: unknown; present: number; late: number; ot: number }>([
        { $match: { employee: { $in: ids }, date: { $regex: `^${month}` } } },
        { $group: { _id: '$employee', present: { $sum: { $cond: [{ $in: ['$status', ['present', 'late', 'half_day']] }, 1, 0] } }, late: { $sum: { $cond: [{ $eq: ['$status', 'late'] }, 1, 0] } }, ot: { $sum: { $cond: [{ $eq: ['$overtimeStatus', 'approved'] }, '$overtimeHours', 0] } } } },
      ]);
      const bals = await LeaveBalance.find({ employee: { $in: ids }, year: Number(month.slice(0, 4)) }).populate<{ leaveType: { code: string } | null }>('leaveType', 'code');
      const a = new Map(att.map((x) => [String(x._id), x]));
      return table(emps, [
          { label: 'Employee ID', value: 'employeeId' },
          { label: 'Name', value: (e) => fullName(e) },
          { label: 'Days Present (month)', value: (e) => a.get(String(e._id))?.present || 0 },
          { label: 'Late Days', value: (e) => a.get(String(e._id))?.late || 0 },
          { label: 'Approved OT hrs', value: (e) => a.get(String(e._id))?.ot || 0 },
          ...['ANNUAL', 'SICK', 'CASUAL'].map((code) => ({
            label: `${code} balance`,
            value: (e: (typeof emps)[number]) => {
              const b = bals.find((x) => String(x.employee) === String(e._id) && x.leaveType?.code === code);
              return b ? availableOf(b) : '';
            },
          })),
        ]);
    },
  },
  approval_status: {
    title: 'Approval Status & SLA',
    permission: 'report.read',
    async build(user) {
      const scope = await employeeScope(user);
      const filter: Record<string, unknown> = scope ? { requester: { $in: scope } } : {};
      const items = await ApprovalRequest.find(filter).populate<{ requester: PersonRef | null }>('requester', 'firstName lastName employeeId').sort({ createdAt: -1 }).limit(500).lean();
      return table(items, [
        { label: 'Type', value: 'type' },
        { label: 'Title', value: 'title' },
        { label: 'Requester', value: (a) => (a.requester && 'firstName' in a.requester ? fullName(a.requester) : '') },
        { label: 'Step', value: (a) => a.steps[a.currentStep]?.label || '' },
        { label: 'Status', value: 'status' },
        { label: 'Submitted', value: (a) => (a.createdAt ? companyDate(a.createdAt) : '') },
      ]);
    },
  },
};

router.get(
  '/catalog',
  authorize('report.read', 'report.payroll'),
  asyncHandler(async (req, res) => {
    const auditCounts = can(req.user, 'audit.read') ? await AuditLog.aggregate<{ _id: string; n: number }>([{ $group: { _id: '$category', n: { $sum: 1 } } }]) : [];
    const by = Object.fromEntries(auditCounts.map((c) => [c._id, c.n]));
    res.json({
      reports: Object.entries(REPORTS).map(([id, r]) => ({ id, title: r.title, allowed: can(req.user, r.permission) })),
      counts: { auditEvents: auditCounts.reduce((s, c) => s + c.n, 0), payroll: by.payroll || 0, rbac: by.rbac || 0, exports: by.export || 0, roles: Object.keys(ROLES).length },
    });
  })
);

// Export as CSV (opens in Excel) or printable HTML for PDF (FR-REP-02, SEC-09).
router.get(
  '/:id/export',
  asyncHandler(async (req, res) => {
    const report = Object.hasOwn(REPORTS, req.params.id) ? REPORTS[req.params.id] : undefined;
    if (!report) throw notFound('Unknown report');
    if (!can(req.user, report.permission)) throw forbidden();
    const { headers, rows } = await report.build(req.user);
    await audit(req, { action: `export.report_${req.params.id}`, category: 'export', note: `${rows.length} rows · ${req.query.format || 'csv'}` });
    if (req.query.format === 'html') {
      const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
      const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ENTITIES[c] ?? c);
      const head = headers.map((h) => `<th>${esc(h)}</th>`).join('');
      const body = rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('');
      return sendPrintable(res, `<!doctype html><html><head><meta charset="utf-8"><title>${esc(report.title)}</title><style>body{font:12px system-ui;margin:24px;color:#0b1c30}table{border-collapse:collapse;width:100%}th,td{border:1px solid #c5c6d2;padding:6px 8px;text-align:left}th{background:#eff4ff}</style></head><body><h2>${esc(report.title)}</h2><p>DataPollex PeopleCore · generated ${esc(companyDate())} ${esc(companyTime())} (UTC+6) by ${esc(req.user.email)} · Confidential</p><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table><script>window.onload=()=>window.print()</script></body></html>`);
    }
    res.type('text/csv').attachment(`${req.params.id}-${companyDate()}.csv`).send(toCsv(rows, headers.map((label, i) => ({ label, value: (r: unknown[]) => r[i] }))));
  })
);

// Immutable audit trail viewer (FR-AUD-03).
router.get(
  '/audit',
  authorize('audit.read'),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = paginate(req.query);
    const filter: Record<string, unknown> = {};
    if (req.query.category && req.query.category !== 'all') filter.category = req.query.category;
    if (req.query.search) {
      const rx = new RegExp(escapeRegex(req.query.search), 'i');
      filter.$or = [{ action: rx }, { actorEmail: rx }, { entity: rx }];
    }
    const [items, total] = await Promise.all([AuditLog.find(filter).sort({ at: -1 }).skip(skip).limit(limit).lean(), AuditLog.countDocuments(filter)]);
    res.json({ items, total, page, pages: Math.ceil(total / limit) });
  })
);

// RBAC matrix and system/job health without employee content (FR-AUTH-10, FR-ADM-03).
router.get(
  '/rbac',
  authorize('audit.read', 'admin.manage'),
  asyncHandler(async (req, res) => {
    const userCounts = await User.aggregate<{ _id: string; n: number }>([{ $unwind: '$roles' }, { $group: { _id: '$roles', n: { $sum: 1 } } }]);
    const by = Object.fromEntries(userCounts.map((u) => [u._id, u.n]));
    res.json({
      roles: Object.keys(ROLES).map((r) => ({ role: r, label: isRole(r) ? ROLE_LABELS[r] : r, users: by[r] || 0 })),
      permissions: Object.entries(PERMISSIONS).map(([p, roles]) => ({ permission: p, roles })),
    });
  })
);

router.get(
  '/health',
  authorize('admin.health', 'audit.read'),
  asyncHandler(async (req, res) => {
    const email = await Notification.aggregate([{ $group: { _id: '$email.status', n: { $sum: 1 } } }]);
    res.json({
      database: mongoose.connection.readyState === 1 ? 'up' : 'down',
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      jobs: { emailDelivery: Object.fromEntries(email.map((e) => [e._id, e.n])), milestoneAlerts: alertStatus() },
      time: new Date(),
    });
  })
);

export default router;
