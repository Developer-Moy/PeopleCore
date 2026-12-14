import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Types } from 'mongoose';
import { setupDb, teardownDb, login, must, EMAILS } from './helpers.js';
import { AttendanceRecord, Shift } from '../src/models/Attendance.js';
import { recompute } from '../src/services/attendance.js';

type ShiftRef = { _id: Types.ObjectId };
let gen: ShiftRef;
let night: ShiftRef;
let flex: ShiftRef;
before(async () => {
  await setupDb();
  [gen, night, flex] = await Promise.all(['GEN', 'NIGHT', 'FLEX'].map(async (code) => must(await Shift.findOne({ code }).lean(), `shift ${code}`)));
});
after(teardownDb);

const DAY = '2027-02-01'; // a Monday
const at = (date: string, hhmm: string): Date => new Date(`${date}T${hhmm}:00+06:00`); // company time, Asia/Dhaka
type PunchSpec = [date: string, time: string, direction: 'in' | 'out'];
const record = (shift: ShiftRef, punches: PunchSpec[], date = DAY) => new AttendanceRecord({ date, shift: shift._id, punches: punches.map(([d, t, direction]) => ({ at: at(d, t), direction, source: 'web' })) });

describe('attendance rules (FR-ATT-02, FR-ATT-04, FR-ATT-07)', () => {
  test('arrival inside the grace window is present', async () => {
    const r = await recompute(record(gen, [[DAY, '09:14', 'in'], [DAY, '18:00', 'out']]));
    assert.equal(r.status, 'present');
    assert.equal(r.lateMinutes, 0);
  });

  test('arrival after the grace window is late by the minutes beyond grace', async () => {
    const r = await recompute(record(gen, [[DAY, '09:25', 'in'], [DAY, '18:05', 'out']]));
    assert.equal(r.status, 'late');
    assert.equal(r.lateMinutes, 10);
  });

  test('flexible shifts are never late', async () => {
    const r = await recompute(record(flex, [[DAY, '11:30', 'in'], [DAY, '18:00', 'out']]));
    assert.equal(r.lateMinutes, 0);
  });

  test('under four hours worked is a half day', async () => {
    const r = await recompute(record(gen, [[DAY, '09:00', 'in'], [DAY, '12:30', 'out']]));
    assert.equal(r.status, 'half_day');
  });

  test('a missing check-out is an exception', async () => {
    const r = await recompute(record(gen, [[DAY, '09:00', 'in']]));
    assert.equal(r.status, 'exception');
    assert.deepEqual(r.flags, ['missing_out']);
  });

  test('overtime is counted in half-hour blocks and starts as pending', async () => {
    const r = await recompute(record(gen, [[DAY, '09:00', 'in'], [DAY, '20:20', 'out']])); // 2h20m beyond a 9h shift
    assert.equal(r.overtimeHours, 2);
    assert.equal(r.overtimeStatus, 'pending');
  });

  test('overnight shifts are measured across midnight', async () => {
    const r = await recompute(record(night, [['2027-01-31', '22:05', 'in'], [DAY, '07:00', 'out']], '2027-01-31'));
    assert.equal(r.workedMinutes, 535);
    assert.equal(r.status, 'present');
    assert.equal(r.overtimeHours, 0);
  });

  test('multiple in/out pairs are summed', async () => {
    const r = await recompute(record(gen, [[DAY, '09:00', 'in'], [DAY, '13:00', 'out'], [DAY, '14:00', 'in'], [DAY, '18:00', 'out']]));
    assert.equal(r.workedMinutes, 480);
  });
});

describe('web punches (FR-ATT-01)', () => {
  test('a web punch is stamped with server time, not a client-supplied time', async () => {
    const imran = await login(EMAILS.imran);
    const before = Date.now();
    const res = await imran.post('/api/attendance/punch').send({ direction: 'in', at: '2020-01-01T00:00:00Z' });
    assert.equal(res.status, 200);
    const stamped = new Date(res.body.at).getTime();
    assert.ok(stamped >= before - 1000 && stamped <= Date.now() + 1000);
  });

  test('a correction request cannot be dated in the future', async () => {
    const imran = await login(EMAILS.imran);
    const res = await imran.post('/api/attendance/corrections').send({ date: '2099-01-01', time: '18:00', direction: 'out', reason: 'Forgot' });
    assert.equal(res.status, 400);
  });
});
