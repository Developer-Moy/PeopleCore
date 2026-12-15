import { Router } from 'express';
import { z } from 'zod';
import mongoose, { type Types } from 'mongoose';
import { LeaveType, LeaveBalance, LeaveRequest, Holiday, availableOf } from '../models/Leave.js';
import { fullName, type NamedRef, type PersonRef } from '../types/refs.js';
import Employee from '../models/Employee.js';
import { ApprovalRequest } from '../models/Workflow.js';
import { authorize, can, employeeScope, assertInScope } from '../middleware/auth.js';
import { asyncHandler, validate, badRequest, notFound, forbidden } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { companyDate, dateRangeLabel } from '../utils/dates.js';
import { calculateLeaveDays, getBalance, ledger } from '../services/leave.js';
import { createApproval } from '../services/approvals.js';
import { notifyEmployees, notifyRole } from '../utils/notify.js';

const router = Router();
const dateRx = /^\d{4}-\d{2}-\d{2}$/;

router.get(
  '/types',
  asyncHandler(async (req, res) => {
    res.json(await LeaveType.find({ active: true }).sort({ name: 1 }).lean());
  })
);

async function balancesFor(employeeId: Types.ObjectId | string, year: number) {
  const types = await LeaveType.find({ active: true }).lean();
  const bals = await LeaveBalance.find({ employee: employeeId, year });
  return types.map((t) => {
    const b = bals.find((x) => String(x.leaveType) === String(t._id));
    return {
      leaveType: { id: t._id, code: t.code, name: t.name, carryForwardMax: t.carryForwardMax, docRequiredAfterDays: t.docRequiredAfterDays, allowHourly: t.allowHourly, allowHalfDay: t.allowHalfDay },
      entitled: b?.entitled ?? 0,
      carriedForward: b?.carriedForward ?? 0,
      used: b?.used ?? 0,
      pending: b?.pending ?? 0,
      available: b ? availableOf(b) : 0,
    };
  });
}

router.get(
  '/balances',
  asyncHandler(async (req, res) => {
    const year = parseInt(req.query.year ?? '', 10) || Number(companyDate().slice(0, 4));
    let employeeId: Types.ObjectId | string | null | undefined = req.user.employee;
    if (req.query.employee && req.query.employee !== String(req.user.employee)) {
      if (!can(req.user, 'leave.read')) throw forbidden();
      await assertInScope(req.user, req.query.employee);
      employeeId = req.query.employee;
    }
    if (!employeeId) return res.json([]);
    res.json(await balancesFor(employeeId, year));
  })
);

router.get(
  '/summary',
  asyncHandler(async (req, res) => {
    const today = companyDate();
    const year = Number(today.slice(0, 4));
    const filter: Record<string, unknown> = {};
    if (can(req.user, 'leave.read')) {
      const scope = await employeeScope(req.user);
      if (scope) filter.employee = { $in: scope };
    } else filter.employee = req.user.employee;
    const counts = await LeaveRequest.aggregate<{ _id: string; n: number }>([{ $match: { ...filter, startDate: { $gte: `${year}-01-01` } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
    const by = Object.fromEntries(counts.map((c) => [c._id, c.n]));
    const holidays = await Holiday.find({ date: { $gte: `${year}-01-01`, $lte: `${year + 1}-12-31` } }).sort({ date: 1 }).lean();
    const next = holidays.find((h) => h.date >= today);
    res.json({
      all: counts.reduce((s, c) => s + c.n, 0),
      pending: by.pending || 0,
      approved: by.approved || 0,
      holidays: holidays.length,
      nextHoliday: next ? { name: next.name, date: next.date, scope: next.scopeLabel } : null,
      myBalances: req.user.employee ? await balancesFor(req.user.employee, year) : [],
    });
  })
);

router.get(
  '/requests',
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (req.query.mine === 'true' || !can(req.user, 'leave.read')) filter.employee = req.user.employee;
    else {
      const scope = await employeeScope(req.user);
      if (scope) filter.employee = { $in: scope };
    }
    if (req.query.status && req.query.status !== 'all') filter.status = req.query.status;
    const items = await LeaveRequest.find(filter).populate<{ employee: PersonRef }>('employee', 'firstName lastName employeeId').populate<{ leaveType: NamedRef | null }>('leaveType', 'name code').sort({ startDate: -1 }).limit(100).lean();
    res.json(
      items.map((l) => ({
        id: l._id,
        employee: { id: l.employee._id, name: fullName(l.employee), employeeId: l.employee.employeeId },
        leaveType: l.leaveType?.name,
        startDate: l.startDate,
        endDate: l.endDate,
        mode: l.mode,
        days: l.days,
        reason: l.reason,
        status: l.status,
        createdAt: l.createdAt,
      }))
    );
  })
);

// Preview the day count before submitting (FR-LEV-05).
router.post(
  '/calculate',
  asyncHandler(async (req, res) => {
    const b = validate(z.object({ startDate: z.string().regex(dateRx), endDate: z.string().regex(dateRx), mode: z.enum(['full', 'half', 'hourly']).default('full'), hours: z.number().optional() }), req.body);
    if (b.endDate < b.startDate) throw badRequest('End date must be on or after start date', { endDate: 'Before start date' });
    if (!req.user.employee) throw badRequest('Your account is not linked to an employee record');
    res.json(await calculateLeaveDays({ employeeId: req.user.employee, ...b }));
  })
);

router.post(
  '/requests',
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({
        leaveType: z.string().refine(mongoose.isValidObjectId, 'Select a leave type'),
        startDate: z.string().regex(dateRx, 'Select a start date'),
        endDate: z.string().regex(dateRx, 'Select an end date'),
        mode: z.enum(['full', 'half', 'hourly']).default('full'),
        hours: z.number().min(1).max(8).optional(),
        reason: z.string().max(1000).optional(),
        handoverTo: z.string().refine(mongoose.isValidObjectId).optional(),
      }),
      req.body
    );
    if (!req.user.employee) throw badRequest('Your account is not linked to an employee record');
    if (b.endDate < b.startDate) throw badRequest('End date must be on or after start date', { endDate: 'Before start date' });
    const type = await LeaveType.findById(b.leaveType);
    if (!type?.active) throw badRequest('Unknown leave type', { leaveType: 'Unknown' });
    if (b.mode === 'hourly' && !type.allowHourly) throw badRequest(`${type.name} cannot be taken hourly`, { mode: 'Hourly not permitted' });
    if (b.mode === 'half' && !type.allowHalfDay) throw badRequest(`${type.name} cannot be taken as half day`, { mode: 'Half day not permitted' });
    if (b.mode === 'hourly' && !b.hours) throw badRequest('Enter the number of hours', { hours: 'Required' });
    if (b.mode !== 'full' && b.startDate !== b.endDate) throw badRequest('Half-day and hourly leave must be a single date', { endDate: 'Must equal start date' });

    const emp = await Employee.findById(req.user.employee);
    if (!emp) throw badRequest('Your account is not linked to an employee record');
    if (emp.status === 'probation' && !type.availableInProbation) throw badRequest(`${type.name} is not available during probation`);

    const overlap = await LeaveRequest.exists({ employee: emp._id, status: { $in: ['pending', 'approved'] }, startDate: { $lte: b.endDate }, endDate: { $gte: b.startDate } });
    if (overlap) throw badRequest('You already have leave in these dates', { startDate: 'Overlaps existing leave' });

    const calc = await calculateLeaveDays({ employeeId: emp._id, ...b });
    if (calc.days <= 0) throw badRequest('The selected dates are all weekends or holidays', { startDate: 'No working days' });

    const year = Number(b.startDate.slice(0, 4));
    const bal = await getBalance(emp._id, type._id, year);
    // Balance overrun policy (FR-LEV-06).
    const available = availableOf(bal);
    if (type.paid && !type.allowNegative && calc.days > available) {
      throw badRequest(`Not enough ${type.name} balance: ${available} day(s) available, ${calc.days} requested`, { leaveType: 'Insufficient balance' });
    }

    const leave = await LeaveRequest.create({ ...b, employee: emp._id, days: calc.days, policyVersion: type.policyVersion, calculation: { excludedWeekends: calc.excludedWeekends, excludedHolidays: calc.excludedHolidays } });

    // Routing by hierarchy, duration and type (FR-LEV-03, BR-04).
    const steps = [];
    if (emp.manager) steps.push({ label: 'Manager approval', approver: emp.manager });
    if (!emp.manager || calc.days > (type.hrApprovalAfterDays ?? 3)) steps.push({ label: 'HR escalation', approverRole: 'HR_ADMIN' });
    const docNote = type.docRequiredAfterDays && calc.days > type.docRequiredAfterDays ? ' · Supporting document required' : '';
    const approval = await createApproval({
      type: 'leave',
      title: `${emp.firstName} ${emp.lastName} · ${type.name} (${dateRangeLabel(b.startDate, b.endDate)})`,
      summary: `${calc.days} day(s) · Balance after approval: ${available - calc.days} days${docNote}`,
      requester: emp._id,
      requestedBy: req.user._id,
      ref: { model: 'LeaveRequest', id: leave._id },
      payload: { days: calc.days, leaveType: type.name },
      steps,
    });
    leave.approval = approval._id;
    await leave.save();
    bal.pending += calc.days;
    ledger(bal, 0, `Request ${b.startDate}–${b.endDate} pending (${calc.days} d)`, req.user.email);
    await bal.save();

    if (emp.manager) await notifyEmployees([emp.manager], { event: 'approval.submitted', title: 'Leave request awaiting approval', body: approval.title, link: '/approvals' });
    else await notifyRole('HR_ADMIN', { event: 'approval.submitted', title: 'Leave request awaiting approval', body: approval.title, link: '/approvals' });
    await audit(req, { action: 'leave.requested', category: 'leave', entity: 'LeaveRequest', entityId: leave._id, after: { ...b, days: calc.days } });
    res.status(201).json({ id: leave._id, days: calc.days, status: leave.status });
  })
);

// Cancellation (FR-LEV-09): pending → cancelled immediately; approved future leave → approval.
router.post(
  '/requests/:id/cancel',
  asyncHandler(async (req, res) => {
    const leave = await LeaveRequest.findById(req.params.id);
    if (!leave) throw notFound();
    if (String(leave.employee) !== String(req.user.employee)) throw forbidden('You can only cancel your own leave');
    const bal = await getBalance(leave.employee, leave.leaveType, Number(leave.startDate.slice(0, 4)));
    if (leave.status === 'pending') {
      leave.status = 'cancelled';
      bal.pending = Math.max(0, bal.pending - leave.days);
      ledger(bal, 0, `Pending request ${leave.startDate} cancelled`, req.user.email);
      await ApprovalRequest.updateOne({ _id: leave.approval }, { status: 'cancelled' });
      await Promise.all([leave.save(), bal.save()]);
      await audit(req, { action: 'leave.cancelled', category: 'leave', entity: 'LeaveRequest', entityId: leave._id });
      return res.json({ status: 'cancelled' });
    }
    if (leave.status === 'approved') {
      if (leave.startDate <= companyDate()) throw badRequest('Leave that has started cannot be cancelled here; contact HR');
      const emp = await Employee.findById(leave.employee).lean();
      if (!emp) throw notFound('Employee not found');
      await createApproval({
        type: 'leave_cancellation',
        title: `${emp.firstName} ${emp.lastName} · Cancel leave ${leave.startDate}`,
        summary: `${leave.days} day(s) will be restored`,
        requester: emp._id,
        requestedBy: req.user._id,
        ref: { model: 'LeaveRequest', id: leave._id },
        steps: emp.manager ? [{ label: 'Manager approval', approver: emp.manager }] : [{ label: 'HR approval', approverRole: 'HR_ADMIN' }],
      });
      return res.json({ status: 'cancellation_requested' });
    }
    throw badRequest(`A ${leave.status} request cannot be cancelled`);
  })
);

// Team leave calendar + holidays (FR-LEV-10).
router.get(
  '/calendar',
  asyncHandler(async (req, res) => {
    const from = req.query.from && dateRx.test(req.query.from) ? req.query.from : companyDate();
    const to = req.query.to && dateRx.test(req.query.to) ? req.query.to : `${Number(from.slice(0, 4)) + 1}${from.slice(4)}`;
    const filter: Record<string, unknown> = { status: { $in: ['pending', 'approved'] }, startDate: { $lte: to }, endDate: { $gte: from } };
    if (can(req.user, 'leave.read')) {
      const scope = await employeeScope(req.user);
      if (scope) filter.employee = { $in: scope };
    } else if (req.user.employee) {
      const me = await Employee.findById(req.user.employee, 'manager').lean();
      const team = await Employee.find({ manager: me?.manager ?? req.user.employee }, '_id').lean();
      filter.employee = { $in: [req.user.employee, ...team.map((t) => t._id)] };
    }
    const leaves = await LeaveRequest.find(filter).populate<{ employee: PersonRef }>('employee', 'firstName lastName').populate<{ leaveType: NamedRef | null }>('leaveType', 'name').sort({ startDate: 1 }).limit(100).lean();
    const holidays = await Holiday.find({ date: { $gte: from, $lte: to } }).sort({ date: 1 }).lean();
    const items = [
      ...holidays.map((h) => ({ kind: 'holiday', id: h._id, title: `${h.name}${h.scopeLabel ? ` (${h.scopeLabel})` : ''}`, startDate: h.date, endDate: h.date, status: 'Public Holiday' })),
      ...leaves.map((l) => ({ kind: 'leave', id: l._id, title: `${fullName(l.employee)} (${l.leaveType?.name})`, startDate: l.startDate, endDate: l.endDate, status: l.status })),
    ].sort((a, b) => a.startDate.localeCompare(b.startDate));
    res.json(items);
  })
);

router.get(
  '/holidays',
  asyncHandler(async (req, res) => {
    res.json(await Holiday.find().sort({ date: 1 }).lean());
  })
);

router.post(
  '/holidays',
  authorize('leave.manage'),
  asyncHandler(async (req, res) => {
    const b = validate(z.object({ name: z.string().min(1, 'Required'), date: z.string().regex(dateRx, 'Required'), scopeLabel: z.string().optional(), branches: z.array(z.string()).default([]), type: z.enum(['public', 'company', 'optional']).default('public') }), req.body);
    const h = await Holiday.create(b);
    await audit(req, { action: 'leave.holiday_created', category: 'leave', entity: 'Holiday', entityId: h._id, after: b });
    res.status(201).json(h);
  })
);

router.delete(
  '/holidays/:id',
  authorize('leave.manage'),
  asyncHandler(async (req, res) => {
    const h = await Holiday.findByIdAndDelete(req.params.id);
    if (!h) throw notFound();
    await audit(req, { action: 'leave.holiday_deleted', category: 'leave', entity: 'Holiday', entityId: h._id, before: { name: h.name, date: h.date } });
    res.json({ ok: true });
  })
);

// Accrual posting for a year (FR-LEV-08). Idempotent: existing balances are not re-credited.
router.post(
  '/accrual',
  authorize('leave.manage'),
  asyncHandler(async (req, res) => {
    const { year } = validate(z.object({ year: z.number().int().min(2000).max(2100) }), req.body);
    const types = await LeaveType.find({ active: true, annualQuota: { $gt: 0 } }).lean();
    const emps = await Employee.find({ status: { $in: ['probation', 'active', 'notice'] } }, '_id').lean();
    let created = 0;
    for (const e of emps) {
      for (const t of types) {
        const r = await LeaveBalance.updateOne(
          { employee: e._id, leaveType: t._id, year },
          { $setOnInsert: { entitled: t.annualQuota, ledger: [{ at: new Date(), change: t.annualQuota, reason: `Annual accrual ${year}`, by: req.user.email }] } },
          { upsert: true }
        );
        created += r.upsertedCount;
      }
    }
    await audit(req, { action: 'leave.accrual_posted', category: 'leave', after: { year, balancesCreated: created } });
    res.json({ year, balancesCreated: created });
  })
);

// Year-end carry-forward and lapse (FR-LEV-08). Re-running is safe.
router.post(
  '/year-end',
  authorize('leave.manage'),
  asyncHandler(async (req, res) => {
    const { year } = validate(z.object({ year: z.number().int().min(2000).max(2100) }), req.body);
    const types = new Map((await LeaveType.find().lean()).map((t) => [String(t._id), t]));
    const bals = await LeaveBalance.find({ year });
    const summary = { processed: 0, carried: 0, lapsed: 0, skipped: 0 };
    for (const bal of bals) {
      const t = types.get(String(bal.leaveType));
      const next = await getBalance(bal.employee, bal.leaveType, year + 1);
      if (next.ledger.some((l) => l.reason === `Carry-forward from ${year}`)) {
        summary.skipped += 1;
        continue;
      }
      const available = Math.max(0, availableOf(bal));
      const carry = Math.min(available, t?.carryForwardMax ?? 0);
      next.carriedForward = carry;
      ledger(next, carry, `Carry-forward from ${year}`, req.user.email);
      if (available - carry > 0) {
        bal.adjusted -= available - carry;
        ledger(bal, -(available - carry), `Lapsed at year-end ${year}`, req.user.email);
      }
      await Promise.all([next.save(), bal.save()]);
      summary.processed += 1;
      summary.carried += carry;
      summary.lapsed += available - carry;
    }
    await audit(req, { action: 'leave.year_end', category: 'leave', after: { year, ...summary } });
    res.json({ year, ...summary });
  })
);

export default router;
