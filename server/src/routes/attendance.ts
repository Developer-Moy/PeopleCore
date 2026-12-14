import { Router } from 'express';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import mongoose from 'mongoose';
import { AttendanceRecord, Shift } from '../models/Attendance.js';
import Employee from '../models/Employee.js';
import { ApprovalRequest } from '../models/Workflow.js';
import { authorize, employeeScope } from '../middleware/auth.js';
import { asyncHandler, validate, badRequest, notFound, paginate } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { companyDate, monthRange } from '../utils/dates.js';
import { recompute, getOrCreateRecord, type AttendanceDoc } from '../services/attendance.js';
import type { Types } from 'mongoose';
import { errorMessage } from '../utils/http.js';
import { fullName, type PersonRef } from '../types/refs.js';

interface ShiftRef {
  name: string;
  start: string;
  end: string;
  type?: string | null;
}

/** An attendance record with employee and shift optionally populated. */
interface RecordView {
  _id: unknown;
  date: string;
  employee?: PersonRef | Types.ObjectId | null;
  shift?: ShiftRef | Types.ObjectId | null;
  punches: Array<{ at: Date; direction: string; source: string }>;
  status?: string | null;
  lateMinutes?: number | null;
  workedMinutes?: number | null;
  overtimeHours?: number | null;
  overtimeStatus?: string | null;
  flags?: string[];
}

interface ImportRow {
  employeeId?: string;
  timestamp?: string;
  direction?: string;
  deviceId?: string;
  externalId?: string;
}
import { createApproval } from '../services/approvals.js';
import { notifyEmployees } from '../utils/notify.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const dateRx = /^\d{4}-\d{2}-\d{2}$/;

function approverSteps(emp: { manager?: Types.ObjectId | null }) {
  return emp.manager ? [{ label: 'Manager review', approver: emp.manager }] : [{ label: 'HR review', approverRole: 'HR_ADMIN' }];
}

/** Raise an overtime approval once per record when overtime is detected (FR-ATT-07). */
async function ensureOvertimeApproval(record: AttendanceDoc): Promise<void> {
  if (record.overtimeStatus !== 'pending' || record.overtimeHours <= 0) return;
  if (await ApprovalRequest.exists({ type: 'overtime', 'ref.id': record._id, status: 'pending' })) return;
  const emp = await Employee.findById(record.employee).lean();
  if (!emp) return;
  await createApproval({
    type: 'overtime',
    title: `${emp.firstName} ${emp.lastName} · Overtime ${record.overtimeHours} hrs`,
    summary: `${record.date} · approved hours transfer to payroll`,
    requester: emp._id,
    ref: { model: 'AttendanceRecord', id: record._id },
    payload: { date: record.date, hours: record.overtimeHours },
    steps: approverSteps(emp),
  });
  if (emp.manager) await notifyEmployees([emp.manager], { event: 'approval.submitted', title: 'Overtime awaiting approval', body: `${emp.firstName} ${emp.lastName} · ${record.overtimeHours} hrs`, link: '/approvals' });
}

function shapeRecord(r: RecordView) {
  return {
    id: r._id,
    date: r.date,
    employee: r.employee && 'firstName' in r.employee ? { id: r.employee._id, name: fullName(r.employee), employeeId: r.employee.employeeId } : null,
    shift: r.shift && 'start' in r.shift ? { name: r.shift.name, start: r.shift.start, end: r.shift.end, type: r.shift.type } : null,
    punches: r.punches.map((p) => ({ at: p.at, direction: p.direction, source: p.source })),
    status: r.status,
    lateMinutes: r.lateMinutes,
    workedMinutes: r.workedMinutes,
    overtimeHours: r.overtimeHours,
    overtimeStatus: r.overtimeStatus,
    flags: r.flags,
  };
}

// Own attendance (ESS).
router.get(
  '/me',
  asyncHandler(async (req, res) => {
    if (!req.user.employee) return res.json({ today: null, recent: [] });
    const today = companyDate();
    const emp = await Employee.findById(req.user.employee).populate<{ shift: ShiftRef | null }>('shift').lean();
    const recent = await AttendanceRecord.find({ employee: req.user.employee }).sort({ date: -1 }).limit(14).populate<{ shift: ShiftRef | null }>('shift').lean();
    const todayRec = recent.find((r) => r.date === today);
    const last = todayRec?.punches?.slice().sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    res.json({
      today: { date: today, checkedIn: last?.direction === 'in', lastPunch: last || null, status: todayRec?.status || 'absent', shift: emp?.shift ? { name: emp.shift.name, start: emp.shift.start, end: emp.shift.end } : null },
      serverTime: new Date(),
      recent: recent.map((r) => ({ ...shapeRecord({ ...r, employee: null }) })),
    });
  })
);

// Web check-in/out with trusted server timestamp (FR-ATT-01).
router.post(
  '/punch',
  asyncHandler(async (req, res) => {
    const { direction } = validate(z.object({ direction: z.enum(['in', 'out']) }), req.body);
    if (!req.user.employee) throw badRequest('Your account is not linked to an employee record');
    const now = new Date();
    const record = await getOrCreateRecord(req.user.employee, companyDate(now));
    const last = record.punches.slice().sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    if (last && last.direction === direction && now.getTime() - last.at.getTime() < 60 * 1000) throw badRequest(`You already checked ${direction} a moment ago`);
    record.punches.push({ at: now, direction, source: 'web', ip: req.ip });
    await recompute(record);
    await record.save();
    await ensureOvertimeApproval(record);
    await audit(req, { action: `attendance.check_${direction}`, category: 'attendance', entity: 'AttendanceRecord', entityId: record._id });
    res.json({ at: now, direction, status: record.status });
  })
);

router.get(
  '/summary',
  authorize('attendance.read'),
  asyncHandler(async (req, res) => {
    const date = req.query.date && dateRx.test(req.query.date) ? req.query.date : companyDate();
    const scope = await employeeScope(req.user);
    const empFilter: Record<string, unknown> = { status: { $in: ['probation', 'active', 'notice'] } };
    if (scope) empFilter._id = { $in: scope };
    const empIds = (await Employee.find(empFilter, '_id').lean()).map((e) => e._id);
    const counts = await AttendanceRecord.aggregate<{ _id: string; n: number }>([{ $match: { date, employee: { $in: empIds } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
    const by = Object.fromEntries(counts.map((c) => [c._id, c.n]));
    const [y = 0, m = 1] = date.split('-').map(Number);
    const { start, end } = monthRange(y, m);
    const ot = await AttendanceRecord.aggregate([
      { $match: { employee: { $in: empIds }, date: { $gte: start, $lte: end }, overtimeStatus: { $in: ['pending', 'approved'] } } },
      { $group: { _id: '$overtimeStatus', hours: { $sum: '$overtimeHours' } } },
    ]);
    const otBy = Object.fromEntries(ot.map((o) => [o._id, o.hours]));
    const present = (by.present || 0) + (by.late || 0) + (by.half_day || 0);
    res.json({
      date,
      headcount: empIds.length,
      present,
      late: (by.late || 0) + (by.half_day || 0),
      exceptions: by.exception || 0,
      onLeave: by.on_leave || 0,
      totalPunched: counts.reduce((s, c) => s + c.n, 0),
      rate: empIds.length ? Math.round((present / empIds.length) * 100) : 0,
      overtimePendingHours: otBy.pending || 0,
      overtimeApprovedHours: otBy.approved || 0,
    });
  })
);

router.get(
  '/daily',
  authorize('attendance.read'),
  asyncHandler(async (req, res) => {
    const date = req.query.date && dateRx.test(req.query.date) ? req.query.date : companyDate();
    const { page, limit, skip } = paginate(req.query);
    const scope = await employeeScope(req.user);
    const filter: Record<string, unknown> = { date };
    if (scope) filter.employee = { $in: scope };
    if (req.query.status && req.query.status !== 'all') filter.status = req.query.status === 'late' ? { $in: ['late', 'half_day'] } : req.query.status;
    const [items, total] = await Promise.all([
      AttendanceRecord.find(filter).populate<{ employee: PersonRef | null }>('employee', 'firstName lastName employeeId').populate<{ shift: ShiftRef | null }>('shift').sort({ status: 1 }).skip(skip).limit(limit).lean(),
      AttendanceRecord.countDocuments(filter),
    ]);
    res.json({ date, items: items.map(shapeRecord), total, page, pages: Math.ceil(total / limit) });
  })
);

// Missed-punch correction with reason (FR-ATT-06).
router.post(
  '/corrections',
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({ date: z.string().regex(dateRx, 'Required'), time: z.string().regex(/^\d{2}:\d{2}$/, 'HH:mm'), direction: z.enum(['in', 'out']), reason: z.string().min(5, 'Explain the correction').max(500) }),
      req.body
    );
    if (!req.user.employee) throw badRequest('Your account is not linked to an employee record');
    if (b.date > companyDate()) throw badRequest('Corrections cannot be in the future', { date: 'Future date' });
    const emp = await Employee.findById(req.user.employee).lean();
    if (!emp) throw badRequest('Your account is not linked to an employee record');
    const approval = await createApproval({
      type: 'attendance_correction',
      title: `${emp.firstName} ${emp.lastName} · Missed Punch Correction`,
      summary: `${b.date} · ${b.time} ${b.direction === 'in' ? 'In' : 'Out'} · ${b.reason}`,
      requester: emp._id,
      requestedBy: req.user._id,
      payload: b,
      steps: approverSteps(emp),
    });
    if (emp.manager) await notifyEmployees([emp.manager], { event: 'approval.submitted', title: 'Punch correction awaiting review', body: approval.title, link: '/approvals' });
    await audit(req, { action: 'attendance.correction_requested', category: 'attendance', entity: 'ApprovalRequest', entityId: approval._id, after: b });
    res.status(201).json({ id: approval._id });
  })
);

router.get(
  '/corrections',
  authorize('attendance.read'),
  asyncHandler(async (req, res) => {
    const scope = await employeeScope(req.user);
    const filter: Record<string, unknown> = { type: 'attendance_correction' };
    if (scope) filter.requester = { $in: scope };
    const items = await ApprovalRequest.find(filter).populate<{ requester: PersonRef | null }>('requester', 'firstName lastName employeeId').sort({ createdAt: -1 }).limit(50).lean();
    res.json(items.map((a) => ({ id: a._id, employee: a.requester && fullName(a.requester), ...(a.payload as object), status: a.status, createdAt: a.createdAt })));
  })
);

// Biometric / device import with validation and deduplication (FR-ATT-05).
router.post(
  '/import',
  authorize('attendance.manage'),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('Choose a CSV file (employeeId,timestamp,direction,deviceId,externalId)');
    let rows: ImportRow[];
    try {
      rows = parse(req.file.buffer.toString('utf8'), { columns: true, skip_empty_lines: true, bom: true, trim: true });
    } catch (e) {
      throw badRequest(`Could not read the CSV: ${errorMessage(e)}`);
    }
    const emps = new Map((await Employee.find({}, 'employeeId').lean()).map((e) => [e.employeeId, e._id]));
    const result = { total: rows.length, imported: 0, duplicates: 0, errors: [] as Array<{ row: number; error: string }> };
    const touched = new Map<string, AttendanceDoc>();
    for (const [i, r] of rows.entries()) {
      const empId = emps.get(r.employeeId ?? '');
      const at = new Date(r.timestamp ?? '');
      if (!empId) { result.errors.push({ row: i + 2, error: `Unknown employee ${r.employeeId}` }); continue; }
      if (Number.isNaN(at.getTime())) { result.errors.push({ row: i + 2, error: 'Invalid timestamp (use ISO 8601 with offset)' }); continue; }
      const direction = r.direction;
      if (direction !== 'in' && direction !== 'out') { result.errors.push({ row: i + 2, error: 'direction must be in or out' }); continue; }
      if (at > new Date()) { result.errors.push({ row: i + 2, error: 'Timestamp is in the future' }); continue; }
      const date = companyDate(at);
      const key = `${empId}:${date}`;
      const record = touched.get(key) || (await getOrCreateRecord(empId, date));
      const dup = record.punches.some((p) => (r.externalId && p.externalId === r.externalId) || (p.at.getTime() === at.getTime() && p.direction === direction));
      if (dup) { result.duplicates += 1; continue; }
      record.punches.push({ at, direction, source: 'biometric', deviceId: r.deviceId, externalId: r.externalId });
      touched.set(key, record);
      result.imported += 1;
    }
    for (const record of touched.values()) {
      await recompute(record);
      await record.save();
      await ensureOvertimeApproval(record);
    }
    await audit(req, { action: 'attendance.biometric_import', category: 'attendance', after: { ...result, errors: result.errors.length } });
    res.json(result);
  })
);

router.get(
  '/shifts',
  authorize('attendance.read', 'attendance.manage'),
  asyncHandler(async (req, res) => {
    const shifts = await Shift.find({ active: true }).lean();
    const counts = await Employee.aggregate([{ $match: { status: { $in: ['probation', 'active', 'notice'] } } }, { $group: { _id: '$shift', n: { $sum: 1 } } }]);
    const by = new Map(counts.map((c) => [String(c._id), c.n]));
    res.json(shifts.map((s) => ({ ...s, id: s._id, assigned: by.get(String(s._id)) || 0 })));
  })
);

router.post(
  '/shifts',
  authorize('attendance.manage'),
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({ code: z.string().min(1), name: z.string().min(1), type: z.enum(['fixed', 'flexible', 'rotating', 'split', 'overnight']), start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/), graceMinutes: z.number().int().min(0).max(120).default(15) }),
      req.body
    );
    const shift = await Shift.create(b);
    await audit(req, { action: 'attendance.shift_created', category: 'attendance', entity: 'Shift', entityId: shift._id, after: b });
    res.status(201).json(shift);
  })
);

router.post(
  '/shifts/:id/assign',
  authorize('attendance.manage'),
  asyncHandler(async (req, res) => {
    const { employeeIds } = validate(z.object({ employeeIds: z.array(z.string().refine(mongoose.isValidObjectId)).min(1) }), req.body);
    const shift = await Shift.findById(req.params.id);
    if (!shift) throw notFound('Shift not found');
    const r = await Employee.updateMany({ _id: { $in: employeeIds } }, { shift: shift._id });
    await audit(req, { action: 'attendance.shift_assigned', category: 'attendance', entity: 'Shift', entityId: shift._id, after: { employees: employeeIds.length } });
    res.json({ assigned: r.modifiedCount });
  })
);

export default router;
