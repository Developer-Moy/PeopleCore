import { Router, type Request } from 'express';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import mongoose, { type Types } from 'mongoose';
import Employee, { LIFECYCLE_TRANSITIONS, DOCUMENT_CATEGORIES, type LifecycleState } from '../models/Employee.js';
import { errorMessage } from '../utils/http.js';
import type { NamedRef } from '../types/refs.js';
import User from '../models/User.js';
import { OrgUnit } from '../models/Org.js';
import { LeaveBalance, availableOf } from '../models/Leave.js';
import { authorize, can, employeeScope, assertInScope } from '../middleware/auth.js';
import { asyncHandler, validate, notFound, badRequest, conflict, forbidden, paginate, escapeRegex, toCsv } from '../utils/http.js';
import { serializeEmployee } from '../utils/serialize.js';
import { audit } from '../utils/audit.js';
import { encrypt } from '../utils/crypto.js';
import { companyDate } from '../utils/dates.js';
import { createApproval } from '../services/approvals.js';
import { notifyRole } from '../utils/notify.js';
import { inspectFile, saveFile, openFile } from '../services/storage.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const isId = (v: unknown): boolean => mongoose.isValidObjectId(v);
type Id = Types.ObjectId | string;

/** Self, or within the employee.read scope. */
async function assertCanView(req: Request, id: Id): Promise<void> {
  if (req.user.employee && String(req.user.employee) === String(id)) return;
  if (!can(req.user, 'employee.read')) throw forbidden();
  await assertInScope(req.user, id);
}

async function wouldCreateCycle(employeeId: Id, managerId: Id | null | undefined): Promise<boolean> {
  if (!managerId) return false;
  if (String(employeeId) === String(managerId)) return true;
  let cursor: Id | null | undefined = managerId;
  const seen = new Set<string>();
  while (cursor && !seen.has(String(cursor))) {
    if (String(cursor) === String(employeeId)) return true;
    seen.add(String(cursor));
    cursor = (await Employee.findById(cursor, 'manager').lean())?.manager;
  }
  return false;
}

router.get(
  '/',
  authorize('employee.read'),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = paginate(req.query);
    const scope = await employeeScope(req.user);
    const base: Record<string, unknown> = {};
    if (scope) base._id = { $in: scope };
    if (req.query.department && isId(req.query.department)) base.department = req.query.department;
    if (req.query.branch && isId(req.query.branch)) base.branch = req.query.branch;
    if (req.query.search) {
      const rx = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      const deptIds = (await OrgUnit.find({ type: 'department', name: rx }, '_id').lean()).map((d) => d._id);
      base.$or = [{ employeeId: rx }, { firstName: rx }, { lastName: rx }, { designation: rx }, { email: rx }, { department: { $in: deptIds } }];
    }
    const filter: Record<string, unknown> = { ...base };
    if (req.query.status && req.query.status !== 'all') filter.status = req.query.status;
    else filter.status = { $ne: 'archived' };

    const SORTS: Record<string, string> = { employeeId: 'employeeId', name: 'firstName', joinDate: 'joinDate' };
    const sortField = SORTS[req.query.sort ?? ''] || 'employeeId';
    const [items, total, counts] = await Promise.all([
      Employee.find(filter).populate('department branch', 'name code').populate('manager', 'firstName lastName employeeId').sort({ [sortField]: req.query.dir === 'desc' ? -1 : 1 }).skip(skip).limit(limit),
      Employee.countDocuments(filter),
      Employee.aggregate<{ _id: string; n: number }>([{ $match: { ...base, status: { $ne: 'archived' } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    const byStatus = Object.fromEntries(counts.map((c) => [c._id, c.n]));
    res.json({
      items: items.map((e) => serializeEmployee(e, req.user)),
      total,
      page,
      pages: Math.ceil(total / limit),
      counts: { all: counts.reduce((s, c) => s + c.n, 0), ...byStatus },
    });
  })
);

router.get(
  '/import/template',
  authorize('employee.import'),
  (req, res) => {
    res.type('text/csv').attachment('peoplecore-employee-import-template.csv');
    res.send('employeeId,firstName,lastName,email,phone,designation,grade,departmentCode,branchCode,managerEmployeeId,status,joinDate\nDP-EMP-0500,Jane,Doe,jane.doe@datapollex.com,+8801700000000,Analyst,G-04,DATA,DHK,DP-EMP-0108,preboarding,2027-01-01\n');
  }
);

const importRow = z.object({
  employeeId: z.string().regex(/^DP-EMP-\d{4}$/, 'Format DP-EMP-0000'),
  firstName: z.string().min(1, 'Required'),
  lastName: z.string().min(1, 'Required'),
  email: z.string().email('Invalid email'),
  phone: z.string().optional(),
  designation: z.string().min(1, 'Required'),
  grade: z.string().optional(),
  departmentCode: z.string().min(1, 'Required'),
  branchCode: z.string().min(1, 'Required'),
  managerEmployeeId: z.string().optional(),
  status: z.enum(['preboarding', 'probation', 'active']).default('preboarding'),
  joinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
});

type ImportRow = z.infer<typeof importRow>;

async function validateImportRows(rows: Array<Record<string, unknown>>) {
  const units = await OrgUnit.find({ type: { $in: ['department', 'branch'] } }, 'type code').lean();
  const unitBy = new Map(units.map((u) => [`${u.type}:${u.code}`, u._id]));
  const existing = await Employee.find({}, 'employeeId email').lean();
  const ids = new Set(existing.map((e) => e.employeeId));
  const emails = new Set(existing.map((e) => e.email));
  const seenIds = new Set<string | undefined>();
  const seenEmails = new Set<string>();
  return rows.map((raw, i) => {
    const clean = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.trim(), typeof v === 'string' ? v.trim() : v]).filter(([, v]) => v !== ''));
    const r = importRow.safeParse(clean);
    const errors = r.success ? [] : r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`);
    const d = (r.success ? r.data : clean) as Partial<ImportRow>;
    if (d.employeeId && (ids.has(d.employeeId) || seenIds.has(d.employeeId))) errors.push('employeeId: already exists');
    if (d.email && (emails.has(String(d.email).toLowerCase()) || seenEmails.has(String(d.email).toLowerCase()))) errors.push('email: already exists');
    if (d.departmentCode && !unitBy.has(`department:${d.departmentCode}`)) errors.push(`departmentCode: unknown "${d.departmentCode}"`);
    if (d.branchCode && !unitBy.has(`branch:${d.branchCode}`)) errors.push(`branchCode: unknown "${d.branchCode}"`);
    if (d.managerEmployeeId && !ids.has(d.managerEmployeeId) && !seenIds.has(d.managerEmployeeId)) errors.push('managerEmployeeId: not found');
    seenIds.add(d.employeeId);
    seenEmails.add(String(d.email || '').toLowerCase());
    return { row: i + 2, data: d, errors, department: unitBy.get(`department:${d.departmentCode}`), branch: unitBy.get(`branch:${d.branchCode}`) };
  });
}

// FR-EMP-06: preview with row-level validation before anything is written.
router.post(
  '/import/preview',
  authorize('employee.import'),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('Choose a CSV file to import');
    if (!/\.csv$/i.test(req.file.originalname)) throw badRequest('Only .csv files are supported. Save XLSX files as CSV first.');
    let rows: Array<Record<string, unknown>>;
    try {
      rows = parse(req.file.buffer.toString('utf8'), { columns: true, skip_empty_lines: true, bom: true });
    } catch (e) {
      throw badRequest(`Could not read the CSV: ${errorMessage(e)}`);
    }
    if (rows.length > 2000) throw badRequest('A single import is limited to 2,000 rows');
    const checked = await validateImportRows(rows);
    res.json({ total: checked.length, valid: checked.filter((r) => !r.errors.length).length, invalid: checked.filter((r) => r.errors.length).length, rows: checked.map(({ row, data, errors }) => ({ row, data, errors })) });
  })
);

router.post(
  '/import/commit',
  authorize('employee.import'),
  asyncHandler(async (req, res) => {
    const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
    if (!rows.length) throw badRequest('Nothing to import');
    const checked = await validateImportRows(rows);
    if (checked.some((r) => r.errors.length)) return res.status(400).json({ error: 'Some rows failed validation; nothing was imported', rows: checked.filter((r) => r.errors.length) });

    const session = await mongoose.startSession();
    const created: Array<{ employeeId: string }> = [];
    try {
      await session.withTransaction(async () => {
        created.length = 0;
        const idMap = new Map((await Employee.find({}, 'employeeId').lean()).map((e) => [e.employeeId, e._id]));
        for (const r of checked) {
          const d = r.data as ImportRow;
          const joinDate = new Date(`${d.joinDate}T00:00:00Z`);
          const [emp] = await Employee.create(
            [{
              employeeId: d.employeeId,
              firstName: d.firstName,
              lastName: d.lastName,
              email: d.email.toLowerCase(),
              phone: d.phone,
              designation: d.designation,
              grade: d.grade,
              department: r.department,
              branch: r.branch,
              status: d.status,
              joinDate,
              jobHistory: [{ event: 'hire', title: d.designation, designation: d.designation, grade: d.grade, department: r.department, branch: r.branch, effectiveFrom: joinDate, approvedBy: req.user.email, note: 'Bulk import' }],
            }],
            { session }
          );
          idMap.set(emp.employeeId, emp._id);
          created.push(emp);
        }
        for (const r of checked) {
          if (r.data.managerEmployeeId) await Employee.updateOne({ employeeId: r.data.employeeId }, { manager: idMap.get(r.data.managerEmployeeId) }, { session });
        }
      });
    } finally {
      await session.endSession();
    }
    await audit(req, { action: 'employee.bulk_import', category: 'employee', entity: 'Employee', after: { count: created.length, ids: created.map((e) => e.employeeId) } });
    res.json({ imported: created.length, reconciliation: { submitted: rows.length, imported: created.length, rejected: rows.length - created.length } });
  })
);

router.get(
  '/export/csv',
  authorize('employee.read'),
  asyncHandler(async (req, res) => {
    const scope = await employeeScope(req.user);
    const filter: Record<string, unknown> = scope ? { _id: { $in: scope } } : {};
    const emps = await Employee.find(filter).populate<{ department: NamedRef | null; branch: NamedRef | null }>('department branch', 'name').lean();
    await audit(req, { action: 'export.employees', category: 'export', note: `${emps.length} rows` });
    res.type('text/csv').attachment('employees.csv');
    res.send(
      toCsv(emps, [
        { label: 'Employee ID', value: 'employeeId' },
        { label: 'Name', value: (e) => `${e.firstName} ${e.lastName}` },
        { label: 'Designation', value: 'designation' },
        { label: 'Department', value: (e) => e.department?.name },
        { label: 'Location', value: (e) => e.branch?.name },
        { label: 'Lifecycle State', value: 'status' },
        { label: 'Joined', value: (e) => e.joinDate?.toISOString().slice(0, 10) },
      ])
    );
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw notFound();
    await assertCanView(req, req.params.id);
    const emp = await Employee.findById(req.params.id)
      .populate('department branch jobHistory.department jobHistory.branch', 'name code')
      .populate('manager', 'firstName lastName employeeId designation')
      .populate('shift', 'name start end');
    if (!emp) throw notFound('Employee not found');
    const year = Number(companyDate().slice(0, 4));
    const balances = await LeaveBalance.find({ employee: emp._id, year }).populate<{ leaveType: NamedRef | null }>('leaveType', 'name code');
    const out = serializeEmployee(emp, req.user, { detail: true });
    out.leaveBalances = balances.map((b) => ({ type: b.leaveType?.name, code: b.leaveType?.code, available: availableOf(b), used: b.used, pending: b.pending }));
    // Sensitive access logging (FR-AUD-01).
    if (out.salary && String(req.user.employee) !== String(emp._id)) await audit(req, { action: 'employee.sensitive_viewed', category: 'access', entity: 'Employee', entityId: emp._id });
    res.json(out);
  })
);

const createSchema = z.object({
  employeeId: z.string().regex(/^DP-EMP-\d{4}$/, 'Format DP-EMP-0000'),
  firstName: z.string().min(1, 'Required').max(60),
  lastName: z.string().min(1, 'Required').max(60),
  email: z.string().email('Enter a valid work email'),
  phone: z.string().max(30).optional(),
  emergencyContact: z.object({ name: z.string().optional(), phone: z.string().optional() }).optional(),
  designation: z.string().min(1, 'Required'),
  grade: z.string().optional(),
  department: z.string().refine(isId, 'Select a department'),
  branch: z.string().refine(isId, 'Select a branch'),
  manager: z.string().refine(isId).optional().nullable(),
  employmentType: z.enum(['permanent', 'contract', 'intern']).default('permanent'),
  status: z.enum(['preboarding', 'probation', 'active']).default('preboarding'),
  joinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Required'),
  bankName: z.string().optional(),
  accountNumber: z.string().optional(),
  taxId: z.string().optional(),
});

router.post(
  '/',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const b = validate(createSchema, req.body);
    if (await Employee.exists({ $or: [{ employeeId: b.employeeId }, { email: b.email.toLowerCase() }] })) throw conflict('Employee ID or email already exists');
    const joinDate = new Date(`${b.joinDate}T00:00:00Z`);
    const emp = await Employee.create({
      ...b,
      email: b.email.toLowerCase(),
      manager: b.manager || undefined,
      joinDate,
      probationEndDate: b.status === 'probation' ? new Date(joinDate.getTime() + 180 * 864e5) : undefined,
      bank: { bankName: b.bankName, accountNumber: encrypt(b.accountNumber) ?? undefined },
      taxId: encrypt(b.taxId) ?? undefined,
      jobHistory: [{ event: 'hire', title: b.designation, designation: b.designation, grade: b.grade, department: b.department, branch: b.branch, manager: b.manager || undefined, effectiveFrom: joinDate, approvedBy: req.user.email }],
      onboarding: [
        { task: 'Collect NID / passport and signed contract', owner: 'HR', dueDate: joinDate },
        { task: 'Provision laptop and access card', owner: 'IT', dueDate: joinDate },
        { task: 'Payroll and bank details verified', owner: 'Payroll', dueDate: joinDate },
        { task: 'Induction session completed', owner: 'Manager', dueDate: new Date(joinDate.getTime() + 7 * 864e5) },
      ],
    });
    await audit(req, { action: 'employee.created', category: 'employee', entity: 'Employee', entityId: emp._id, after: { employeeId: emp.employeeId, name: `${emp.firstName} ${emp.lastName}` } });
    res.status(201).json(serializeEmployee(emp, req.user, { detail: true }));
  })
);

// Non-sensitive master data edits by HR.
router.patch(
  '/:id',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const b = validate(createSchema.pick({ firstName: true, lastName: true, phone: true, emergencyContact: true, employmentType: true }).partial(), req.body);
    const emp = await Employee.findById(req.params.id);
    if (!emp) throw notFound();
    const before = Object.fromEntries(Object.keys(b).map((k) => [k, emp.get(k)]));
    emp.set(b);
    await emp.save();
    await audit(req, { action: 'employee.updated', category: 'employee', entity: 'Employee', entityId: emp._id, before, after: b });
    res.json(serializeEmployee(emp, req.user, { detail: true }));
  })
);

// Lifecycle state transitions (FR-EMP-09, FR-EMP-05, FR-EMP-11).
router.post(
  '/:id/transition',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({
        to: z.enum(['probation', 'active', 'notice', 'exited', 'archived', 'preboarding']),
        effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Required'),
        separationType: z.enum(['resignation', 'termination', 'end_of_contract', 'retirement']).optional(),
        lastWorkingDay: z.string().optional(),
        reason: z.string().max(500).optional(),
      }),
      req.body
    );
    const emp = await Employee.findById(req.params.id);
    if (!emp) throw notFound();
    if (!LIFECYCLE_TRANSITIONS[emp.status as LifecycleState].includes(b.to)) throw badRequest(`Cannot move from ${emp.status} to ${b.to}`);
    const from = emp.status;
    const effective = new Date(`${b.effectiveDate}T00:00:00Z`);
    if (b.to === 'notice') {
      if (!b.separationType || !b.lastWorkingDay) throw badRequest('Separation type and last working day are required', { separationType: 'Required', lastWorkingDay: 'Required' });
      emp.set('separation', {
        type: b.separationType,
        noticeDate: effective,
        lastWorkingDay: new Date(`${b.lastWorkingDay}T00:00:00Z`),
        reason: b.reason,
        finalSettlementStatus: 'not_started',
        clearance: [
          { task: 'Return laptop, access card and assets', owner: 'IT' },
          { task: 'Knowledge handover signed off', owner: 'Manager' },
          { task: 'Final settlement calculated', owner: 'Payroll' },
        ],
      });
    }
    if (b.to === 'exited') {
      if (emp.separation) emp.separation.finalSettlementStatus = 'initiated';
      // Revoke interactive access on separation (FR-AUTH-07).
      await User.updateOne({ employee: emp._id }, { status: 'deactivated', $inc: { tokenVersion: 1 } });
    }
    if (b.to === 'active' && from === 'probation') emp.jobHistory.push({ event: 'confirmation', title: emp.designation, designation: emp.designation, grade: emp.grade, department: emp.department, branch: emp.branch, manager: emp.manager, effectiveFrom: effective, approvedBy: req.user.email });
    emp.status = b.to;
    await emp.save();
    await audit(req, { action: 'employee.lifecycle', category: 'employee', entity: 'Employee', entityId: emp._id, before: { status: from }, after: { status: b.to, effectiveDate: b.effectiveDate } });
    res.json(serializeEmployee(emp, req.user, { detail: true }));
  })
);

// Transfer / promotion / revision with effective dating (FR-EMP-03, FR-EMP-10, FR-ORG-02).
router.post(
  '/:id/job-change',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({
        event: z.enum(['promotion', 'transfer', 'confirmation', 'renewal', 'revision']),
        designation: z.string().optional(),
        grade: z.string().optional(),
        department: z.string().refine(isId).optional(),
        branch: z.string().refine(isId).optional(),
        manager: z.string().refine(isId).optional().nullable(),
        effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Required'),
        note: z.string().max(500).optional(),
      }),
      req.body
    );
    const emp = await Employee.findById(req.params.id);
    if (!emp) throw notFound();
    if (b.manager !== undefined && (await wouldCreateCycle(emp._id, b.manager))) throw badRequest('This manager would create a reporting cycle', { manager: 'Creates a reporting cycle' });
    const effectiveFrom = new Date(`${b.effectiveFrom}T00:00:00Z`);
    const current = emp.jobHistory.find((h) => !h.effectiveTo);
    if (current) {
      if (effectiveFrom <= current.effectiveFrom) throw badRequest('Effective date must be after the current assignment started', { effectiveFrom: 'Too early' });
      current.effectiveTo = new Date(effectiveFrom.getTime() - 864e5);
    }
    const before = { designation: emp.designation, grade: emp.grade, department: emp.department, branch: emp.branch, manager: emp.manager };
    for (const k of ['designation', 'grade', 'department', 'branch', 'manager'] as const) if (b[k] !== undefined) emp.set(k, b[k] || undefined);
    emp.jobHistory.push({ event: b.event, title: emp.designation, designation: emp.designation, grade: emp.grade, department: emp.department, branch: emp.branch, manager: emp.manager, salaryStructure: emp.salary?.structure, effectiveFrom, approvedBy: req.user.email, note: b.note });
    await emp.save();
    await audit(req, { action: `employee.${b.event}`, category: 'employee', entity: 'Employee', entityId: emp._id, before, after: b });
    res.json(serializeEmployee(emp, req.user, { detail: true }));
  })
);

/**
 * Employee self-service profile update (FR-EMP-08): phone and emergency contact apply
 * directly; bank and tax changes go to HR approval.
 */
router.post(
  '/:id/profile-change',
  asyncHandler(async (req, res) => {
    const isSelf = req.user.employee && String(req.user.employee) === req.params.id;
    if (!isSelf) throw forbidden('You can only request changes to your own profile');
    const b = validate(
      z.object({
        phone: z.string().max(30).optional(),
        emergencyContact: z.object({ name: z.string().optional(), phone: z.string().optional() }).optional(),
        bankName: z.string().optional(),
        accountNumber: z.string().regex(/^\d{6,20}$/, '6–20 digits').optional(),
        taxId: z.string().max(30).optional(),
        reason: z.string().max(500).optional(),
      }),
      req.body
    );
    const emp = await Employee.findById(req.params.id);
    if (!emp) throw notFound();
    const direct: { phone?: string; emergencyContact?: { name?: string; phone?: string } } = {};
    if (b.phone) direct.phone = b.phone;
    if (b.emergencyContact) direct.emergencyContact = b.emergencyContact;
    if (Object.keys(direct).length) {
      emp.set(direct);
      await emp.save();
      await audit(req, { action: 'employee.self_update', category: 'employee', entity: 'Employee', entityId: emp._id, after: direct });
    }
    const changes: Record<string, string> = {};
    if (b.bankName) changes['bank.bankName'] = b.bankName;
    if (b.accountNumber) changes['bank.accountNumber'] = b.accountNumber;
    if (b.taxId) changes.taxId = b.taxId;
    let approval = null;
    if (Object.keys(changes).length) {
      approval = await createApproval({
        type: 'profile_change',
        title: `${emp.firstName} ${emp.lastName} · ${changes['bank.accountNumber'] ? 'Bank Account Update' : 'Statutory Info Update'}`,
        summary: `Sensitive field change requires HR verification${b.reason ? ` · ${b.reason}` : ''}`,
        requester: emp._id,
        requestedBy: req.user._id,
        payload: { changes },
        steps: [{ label: 'HR verification', approverRole: 'HR_ADMIN' }],
        sensitive: true,
      });
      await notifyRole('HR_ADMIN', { event: 'approval.submitted', title: 'Profile change awaiting verification', body: approval.title, link: '/approvals' });
    }
    res.json({ applied: Object.keys(direct), pendingApproval: approval ? approval._id : null });
  })
);

// --- Documents (FR-EMP-02, SEC-06) ------------------------------------------------

const SELF_UPLOAD_CATEGORIES: string[] = ['identity', 'tax', 'certificate', 'other'];

/** Files are more private than metadata: the employee, HR and sensitive-data roles only. */
async function assertCanAccessFiles(req: Request, id: Id): Promise<void> {
  if (req.user.employee && String(req.user.employee) === String(id)) return;
  if (!can(req.user, 'employee.write') && !can(req.user, 'employee.sensitive')) throw forbidden('Only HR and the employee can open employee documents');
  await assertInScope(req.user, id);
}

router.post(
  '/:id/documents',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw notFound();
    const isSelf = req.user.employee && String(req.user.employee) === String(req.params.id);
    if (!isSelf && !can(req.user, 'employee.write')) throw forbidden();
    if (!isSelf) await assertInScope(req.user, req.params.id);
    const b = validate(
      z.object({
        name: z.string().trim().min(2, 'Give the document a name').max(120),
        category: z.enum(DOCUMENT_CATEGORIES, { message: 'Choose a category' }),
        expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date').optional().or(z.literal('')),
        checklistItem: z.string().refine(isId).optional().or(z.literal('')),
      }),
      req.body
    );
    if (isSelf && !can(req.user, 'employee.write') && !SELF_UPLOAD_CATEGORIES.includes(b.category)) throw badRequest('Contracts and letters are uploaded by HR', { category: 'Not available for self-service' });
    if (b.checklistItem && !can(req.user, 'employee.write')) throw forbidden('Only HR can attach checklist evidence');
    const file = req.file;
    const { mimeType, ext } = await inspectFile(file);
    if (!file) throw badRequest('Choose a file to upload');
    const emp = await Employee.findById(req.params.id);
    if (!emp) throw notFound();
    const item = b.checklistItem ? emp.onboarding.id(b.checklistItem) || emp.separation?.clearance?.id(b.checklistItem) : null;
    if (b.checklistItem && !item) throw badRequest('Checklist item not found', { checklistItem: 'Not found' });

    const fileKey = await saveFile(file.buffer, ext);
    emp.documents.push({ name: b.name, category: b.category, fileKey, mimeType, size: file.size, expiresOn: b.expiresOn ? new Date(b.expiresOn) : undefined, verified: false, uploadedBy: req.user._id });
    const doc = emp.documents[emp.documents.length - 1]!;
    if (item) {
      item.evidenceDocument = doc._id;
      item.evidence = item.evidence || `Document: ${b.name}`;
    }
    await emp.save();
    await audit(req, { action: 'employee.document_uploaded', category: 'employee', entity: 'Employee', entityId: emp._id, after: { document: b.name, category: b.category, size: file.size, mimeType, checklistItem: item?.task ?? undefined } });
    res.status(201).json(serializeEmployee(emp, req.user, { detail: true }).documents?.find((d) => String(d.id) === String(doc._id)));
  })
);

router.get(
  '/:id/documents/:docId/file',
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id) || !isId(req.params.docId)) throw notFound();
    await assertCanAccessFiles(req, req.params.id);
    const emp = await Employee.findById(req.params.id, 'documents').lean();
    const doc = emp?.documents.find((d) => String(d._id) === req.params.docId);
    if (!emp || !doc) throw notFound('Document not found');
    const stream = await openFile(doc.fileKey);
    const fileKey = doc.fileKey ?? '';
    await audit(req, { action: 'employee.document_downloaded', category: 'employee', entity: 'Employee', entityId: emp._id, note: doc.name ?? undefined });
    const safeName = `${(doc.name ?? 'document').replace(/[^\w .-]+/g, '_')}${fileKey.slice(fileKey.lastIndexOf('.'))}`;
    res.setHeader('Content-Type', doc.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    stream.pipe(res);
  })
);

router.patch(
  '/:id/documents/:docId',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const b = validate(z.object({ verified: z.boolean().optional(), expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }), req.body);
    await assertInScope(req.user, req.params.id);
    const emp = await Employee.findById(req.params.id);
    const doc = emp?.documents.id(req.params.docId);
    if (!emp || !doc) throw notFound('Document not found');
    const before = { verified: doc.verified, expiresOn: doc.expiresOn };
    if (b.verified !== undefined) {
      doc.verified = b.verified;
      doc.verifiedBy = b.verified ? req.user.email : undefined;
    }
    if (b.expiresOn !== undefined) doc.expiresOn = b.expiresOn ? new Date(b.expiresOn) : undefined;
    await emp.save();
    await audit(req, { action: 'employee.document_updated', category: 'employee', entity: 'Employee', entityId: emp._id, before, after: b, note: doc.name ?? undefined });
    res.json(serializeEmployee(emp, req.user, { detail: true }).documents?.find((d) => String(d.id) === String(doc._id)));
  })
);

// --- Onboarding / clearance checklists with evidence (FR-EMP-04, FR-EMP-05) -------

router.patch(
  '/:id/onboarding/:itemId',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({
        status: z.enum(['pending', 'done', 'waived']),
        evidence: z.string().trim().max(500).optional(),
        evidenceDocument: z.string().refine(isId).nullable().optional(),
      }),
      req.body
    );
    await assertInScope(req.user, req.params.id);
    const emp = await Employee.findById(req.params.id);
    const item = emp?.onboarding.id(req.params.itemId) || emp?.separation?.clearance?.id(req.params.itemId);
    if (!emp || !item) throw notFound();
    if (b.evidenceDocument && !emp.documents.id(b.evidenceDocument)) throw badRequest('Attach a document from this employee record', { evidenceDocument: 'Not found' });
    if (b.evidence !== undefined) item.evidence = b.evidence || undefined;
    if (b.evidenceDocument !== undefined) item.set('evidenceDocument', b.evidenceDocument || undefined);
    if (b.status === 'waived' && !item.evidence) throw badRequest('Give a reason for waiving this task', { evidence: 'Reason required' });
    const before = { status: item.status };
    item.status = b.status;
    item.completedBy = b.status === 'pending' ? undefined : req.user.email;
    item.completedAt = b.status === 'pending' ? undefined : new Date();
    await emp.save();
    await audit(req, { action: 'employee.checklist_updated', category: 'employee', entity: 'Employee', entityId: emp._id, before, after: { task: item.task, status: b.status, evidence: item.evidence, evidenceDocument: item.evidenceDocument } });
    res.json(item);
  })
);

// Final settlement status tracking for separated employees (FR-EMP-05, BR-08).
router.patch(
  '/:id/separation',
  authorize('employee.write', 'payroll.prepare'),
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw notFound();
    const b = validate(z.object({ finalSettlementStatus: z.enum(['not_started', 'initiated', 'approved', 'paid']) }), req.body);
    await assertInScope(req.user, req.params.id);
    const emp = await Employee.findById(req.params.id);
    if (!emp || !emp.separation?.type) throw notFound('No separation record found');
    const before = emp.separation.finalSettlementStatus;
    emp.separation.finalSettlementStatus = b.finalSettlementStatus;
    await emp.save();
    await audit(req, { action: 'employee.separation_updated', category: 'employee', entity: 'Employee', entityId: emp._id, before: { finalSettlementStatus: before }, after: b });
    res.json({ finalSettlementStatus: emp.separation.finalSettlementStatus });
  })
);

export default router;
