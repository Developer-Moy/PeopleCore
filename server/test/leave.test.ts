import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Types } from 'mongoose';
import { setupDb, teardownDb, login, employeeOf, must, EMAILS, nextWeekday, addDays } from './helpers.js';
import { LeaveType, LeaveBalance, LeaveRequest } from '../src/models/Leave.js';
import { ApprovalRequest } from '../src/models/Workflow.js';
import { calculateLeaveDays } from '../src/services/leave.js';
import { companyDate, weekday } from '../src/utils/dates.js';

let annual: { _id: Types.ObjectId };
before(async () => {
  await setupDb();
  annual = must(await LeaveType.findOne({ code: 'ANNUAL' }).lean(), 'ANNUAL leave type');
});
after(teardownDb);

/** A fresh balance for the request's year so tests do not depend on today's date. */
async function giveBalance(email: string, year: number, entitled = 20) {
  const emp = await employeeOf(email);
  await LeaveBalance.updateOne({ employee: emp._id, leaveType: annual._id, year }, { $set: { entitled, used: 0, pending: 0, adjusted: 0, carriedForward: 0 } }, { upsert: true });
  return emp;
}

const balanceOf = async (emp: { _id: Types.ObjectId }, year: number) => must(await LeaveBalance.findOne({ employee: emp._id, leaveType: annual._id, year }), 'leave balance');
const leaveById = async (id: unknown) => must(await LeaveRequest.findById(id).lean(), 'leave request');

// A week well in the future, Sunday to Thursday (the Fri/Sat weekend sits after it).
const sunday = nextWeekday(addDays(companyDate(), 45), 0);
const thursday = addDays(sunday, 4);
const year = Number(sunday.slice(0, 4));

describe('leave day calculation (FR-LEV-05)', () => {
  test('a full calendar week excludes the Friday/Saturday weekend', async () => {
    const emp = await employeeOf(EMAILS.imran);
    const calc = await calculateLeaveDays({ employeeId: emp._id, startDate: sunday, endDate: addDays(sunday, 6) });
    assert.equal(calc.excludedWeekends.length, 2);
    assert.ok(calc.excludedWeekends.every((d) => [5, 6].includes(weekday(d))));
    assert.equal(calc.days + calc.excludedWeekends.length + calc.excludedHolidays.length, 7);
  });

  test('public holidays are excluded', async () => {
    const emp = await employeeOf(EMAILS.imran);
    const calc = await calculateLeaveDays({ employeeId: emp._id, startDate: '2026-12-16', endDate: '2026-12-16' });
    assert.equal(calc.days, 0);
    assert.deepEqual(calc.excludedHolidays, ['2026-12-16']);
  });

  test('half day on a single date counts 0.5', async () => {
    const emp = await employeeOf(EMAILS.imran);
    assert.equal((await calculateLeaveDays({ employeeId: emp._id, startDate: sunday, endDate: sunday, mode: 'half' })).days, 0.5);
  });
});

describe('leave requests, routing and approval (FR-LEV-03, FR-LEV-06, FR-APR)', () => {
  test('requests beyond the available balance are refused', async () => {
    await giveBalance(EMAILS.imran, year, 2);
    const imran = await login(EMAILS.imran);
    const res = await imran.post('/api/leave/requests').send({ leaveType: String(annual._id), startDate: sunday, endDate: thursday });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Not enough/);
  });

  test('longer leave routes manager → HR; balance moves pending → used on final approval', async () => {
    const empImran = await giveBalance(EMAILS.imran, year, 20);
    const imran = await login(EMAILS.imran);
    const res = await imran.post('/api/leave/requests').send({ leaveType: String(annual._id), startDate: sunday, endDate: thursday, reason: 'Family event' });
    assert.equal(res.status, 201);
    const days = res.body.days;
    assert.ok(days > 3, 'test week should exceed the HR escalation threshold');
    assert.equal((await balanceOf(empImran, year)).pending, days);

    const leave = await leaveById(res.body.id);
    const approval = must(await ApprovalRequest.findById(leave.approval).lean(), 'approval');
    assert.deepEqual(approval.steps.map((s) => s.label), ['Manager approval', 'HR escalation']);

    // Overlapping request is refused.
    const dup = await imran.post('/api/leave/requests').send({ leaveType: String(annual._id), startDate: thursday, endDate: thursday });
    assert.equal(dup.status, 400);

    // HR cannot jump the manager step.
    const hr = await login(EMAILS.hr);
    assert.equal((await hr.post(`/api/approvals/${approval._id}/decision`).send({ decision: 'approve' })).status, 403);

    const tariq = await login(EMAILS.manager);
    assert.equal((await tariq.post(`/api/approvals/${approval._id}/decision`).send({ decision: 'approve' })).status, 200);
    assert.equal((await leaveById(leave._id)).status, 'pending', 'still waiting for HR');

    assert.equal((await hr.post(`/api/approvals/${approval._id}/decision`).send({ decision: 'approve' })).status, 200);
    assert.equal((await leaveById(leave._id)).status, 'approved');
    const bal = await balanceOf(empImran, year);
    assert.equal(bal.pending, 0);
    assert.equal(bal.used, days);
  });

  test('rejecting requires a comment and restores the pending balance', async () => {
    const emp = await giveBalance(EMAILS.imran, year + 1, 20);
    const imran = await login(EMAILS.imran);
    const start = nextWeekday(`${year + 1}-03-01`, 0);
    const res = await imran.post('/api/leave/requests').send({ leaveType: String(annual._id), startDate: start, endDate: addDays(start, 1) });
    assert.equal(res.status, 201);
    const leave = await leaveById(res.body.id);
    const tariq = await login(EMAILS.manager);
    assert.equal((await tariq.post(`/api/approvals/${leave.approval}/decision`).send({ decision: 'reject' })).status, 400);
    assert.equal((await tariq.post(`/api/approvals/${leave.approval}/decision`).send({ decision: 'reject', comment: 'Release week' })).status, 200);
    assert.equal((await leaveById(leave._id)).status, 'rejected');
    assert.equal((await balanceOf(emp, year + 1)).pending, 0);
  });

  test('nobody can approve their own request, even holding the approver role (FR-AUTH-09)', async () => {
    await giveBalance(EMAILS.hr, year, 20);
    const nadia = await login(EMAILS.hr);
    const res = await nadia.post('/api/leave/requests').send({ leaveType: String(annual._id), startDate: sunday, endDate: thursday });
    assert.equal(res.status, 201);
    const leave = await leaveById(res.body.id);

    const zayed = await login(EMAILS.ceo); // Nadia's manager
    assert.equal((await zayed.post(`/api/approvals/${leave.approval}/decision`).send({ decision: 'approve' })).status, 200);

    // Now at the HR step: Nadia is HR, but it is her own request.
    assert.equal((await nadia.post(`/api/approvals/${leave.approval}/decision`).send({ decision: 'approve' })).status, 403);
    const inbox = await nadia.get('/api/approvals/inbox');
    assert.ok(!inbox.body.items.some((a: { id: string }) => String(a.id) === String(leave.approval)), 'own request is not in her inbox');
  });

  test('an employee in probation cannot take annual leave', async () => {
    await giveBalance(EMAILS.employee, year, 20);
    const farah = await login(EMAILS.employee);
    const res = await farah.post('/api/leave/requests').send({ leaveType: String(annual._id), startDate: sunday, endDate: sunday });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /probation/);
  });
});
