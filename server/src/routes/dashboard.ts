import { Router } from 'express';
import Employee from '../models/Employee.js';
import { AttendanceRecord } from '../models/Attendance.js';
import { LeaveRequest, Holiday } from '../models/Leave.js';
import { PayrollRun } from '../models/Payroll.js';
import { ApprovalRequest, Announcement } from '../models/Workflow.js';
import { Requisition } from '../models/Release2.js';
import { can, employeeScope } from '../middleware/auth.js';
import { asyncHandler } from '../utils/http.js';
import { companyDate, dateRangeLabel } from '../utils/dates.js';
import { inboxFilter } from '../services/approvals.js';
import { fullName, type PersonRef } from '../types/refs.js';

const router = Router();

/**
 * Dashboard metrics (FR-REP-03). Every figure is computed from the same source
 * collections as the reports, and respects the viewer's record scope.
 */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const today = companyDate();
    const scope = await employeeScope(req.user);
    const scoped = scope ? { _id: { $in: scope } } : {};
    const inScope = scope ? { $in: scope } : { $exists: true };

    const statusCounts = await Employee.aggregate([{ $match: { ...scoped, status: { $ne: 'archived' } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
    const status = Object.fromEntries(statusCounts.map((s) => [s._id, s.n]));
    const headcount = (status.active || 0) + (status.probation || 0) + (status.notice || 0);

    const inbox = await ApprovalRequest.find(inboxFilter(req.user)).populate<{ requester: PersonRef | null }>('requester', 'firstName lastName').sort({ createdAt: 1 }).lean();
    const presentToday = await AttendanceRecord.countDocuments({ date: today, employee: inScope, status: { $in: ['present', 'late', 'half_day'] } });
    const exceptions = await AttendanceRecord.countDocuments({ date: today, employee: inScope, status: 'exception' });
    const openLeave = await LeaveRequest.countDocuments({ employee: inScope, status: 'pending' });

    const in60 = new Date(Date.now() + 60 * 864e5);
    const probationDue = await Employee.countDocuments({ ...scoped, status: 'probation', probationEndDate: { $lte: in60 } });
    const docExpiries = await Employee.aggregate([{ $match: scoped }, { $unwind: '$documents' }, { $match: { 'documents.expiresOn': { $lte: in60 } } }, { $count: 'n' }]);
    const onboarding = await Employee.aggregate([
      { $match: { ...scoped, status: { $in: ['preboarding', 'probation'] } } },
      { $unwind: '$onboarding' },
      { $group: { _id: null, total: { $sum: 1 }, done: { $sum: { $cond: [{ $eq: ['$onboarding.status', 'done'] }, 1, 0] } } } },
    ]);

    const payroll = can(req.user, 'payroll.read') ? await PayrollRun.findOne({ status: { $ne: 'cancelled' } }).sort({ year: -1, month: -1 }).lean() : null;
    const announcement = await Announcement.findOne().sort({ createdAt: -1 }).lean();
    const nextHolidays = await Holiday.find({ date: { $gte: today } }).sort({ date: 1 }).limit(2).lean();

    // HR sees every pending item in scope; others see their own inbox.
    const source = can(req.user, 'leave.manage')
      ? await ApprovalRequest.find({ status: 'pending', ...(scope ? { requester: { $in: scope } } : {}) }).populate<{ requester: PersonRef | null }>('requester', 'firstName lastName').sort({ createdAt: 1 }).lean()
      : inbox;
    const top = source.slice(0, 8);
    const leaveIds = top.filter((a) => a.ref?.model === 'LeaveRequest').map((a) => a.ref?.id);
    const leaves = new Map((await LeaveRequest.find({ _id: { $in: leaveIds } }, 'startDate endDate days').lean()).map((l) => [String(l._id), l]));
    const attention = top.map((a) => {
      const lv = a.ref?.model === 'LeaveRequest' ? leaves.get(String(a.ref.id)) : undefined;
      const step = a.steps[a.currentStep];
      const group = a.type === 'profile_change' ? 'onboarding' : 'leave_attendance';
      return {
        id: a._id,
        type: a.type,
        group,
        employee: a.requester && 'firstName' in a.requester ? fullName(a.requester) : '',
        title: a.title,
        summary: a.summary,
        details: lv ? `${dateRangeLabel(lv.startDate, lv.endDate)} (${lv.days}d)` : a.summary?.split(' · ').slice(0, 2).join(' · '),
        statusLabel: a.type === 'attendance_correction' ? 'Exception' : step?.approverRole === 'HR_ADMIN' ? 'Pending HR' : 'Manager Review',
        overdue: step?.dueAt ? new Date(step.dueAt) < new Date() : false,
      };
    });
    const payrollExceptions = payroll ? ((await PayrollRun.findById(payroll._id, 'lines').lean())?.lines ?? []).filter((l) => l.flags.some((f) => ['missing_bank', 'negative_net', 'no_salary_structure'].includes(f))).map((l) => ({ id: l._id, type: 'payroll', group: 'payroll', employee: l.name, title: 'Payroll Exception', summary: l.flags.join(', ').replace(/_/g, ' '), statusLabel: 'Exception' })) : [];

    res.json({
      counts: { all: headcount + (status.preboarding || 0), active: status.active || 0, approvals: inbox.length, exceptions },
      modules: {
        approvals: inbox.length,
        openLeave,
        attendanceRate: headcount ? Math.round((presentToday / headcount) * 100) : 0,
        payroll: payroll ? { code: payroll.code, status: payroll.status, month: payroll.month, year: payroll.year } : null,
        onboardingProgress: onboarding[0]?.total ? Math.round((onboarding[0].done / onboarding[0].total) * 100) : 0,
        probationDue,
        docExpiries: docExpiries[0]?.n || 0,
        openRequisitions: can(req.user, 'r2.read') ? await Requisition.countDocuments({ status: { $in: ['pending_approval', 'approved'] } }) : null,
      },
      attention: [...attention, ...payrollExceptions],
      announcement: announcement && { title: announcement.title, body: announcement.body, requiresAck: announcement.requiresAck, acknowledged: announcement.acknowledgedBy?.some((u) => String(u) === String(req.user._id)), id: announcement._id },
      upcoming: nextHolidays.map((h) => ({ date: h.date, title: h.name })),
    });
  })
);

router.post(
  '/announcements/:id/ack',
  asyncHandler(async (req, res) => {
    await Announcement.updateOne({ _id: req.params.id }, { $addToSet: { acknowledgedBy: req.user._id } });
    res.json({ ok: true });
  })
);

export default router;
