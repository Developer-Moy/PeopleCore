import { Router } from 'express';
import { type Types } from 'mongoose';
import { LeaveType, LeaveBalance, LeaveRequest, Holiday, availableOf } from '../models/Leave.js';
import { fullName, type NamedRef, type PersonRef } from '../types/refs.js';
import Employee from '../models/Employee.js';
import { can, employeeScope, assertInScope } from '../middleware/auth.js';
import { asyncHandler, forbidden } from '../utils/http.js';
import { companyDate } from '../utils/dates.js';

const router = Router();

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

export default router;
