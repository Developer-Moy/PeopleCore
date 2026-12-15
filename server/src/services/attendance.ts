import type { Types } from 'mongoose';
import { AttendanceRecord, Shift } from '../models/Attendance.js';
import Employee from '../models/Employee.js';
import { getSetting } from '../models/Org.js';
import { Holiday } from '../models/Leave.js';
import { hhmmToMinutes, minutesOfDay, weekday } from '../utils/dates.js';

/**
 * Derive status, lateness, worked time and overtime from punches and the
 * assigned shift (FR-ATT-02, FR-ATT-04, FR-ATT-07, FR-ATT-09).
 * Thresholds come from policy settings; they are draft values (BR-01).
 */
export type AttendanceDoc = InstanceType<typeof AttendanceRecord>;
type Punch = AttendanceDoc['punches'][number];

export async function recompute(record: AttendanceDoc): Promise<AttendanceDoc> {
  const policy = await getSetting('attendance');
  const workweek = await getSetting('workweek');
  const shift = record.shift ? await Shift.findById(record.shift).lean() : null;
  const flags = new Set<string>();

  const punches = [...record.punches].sort((a, b) => a.at.getTime() - b.at.getTime());
  const ins = punches.filter((p) => p.direction === 'in');
  const outs = punches.filter((p) => p.direction === 'out');

  if (record.status === 'on_leave' && !punches.length) return record;

  const holiday = await Holiday.exists({ date: record.date });
  if (!punches.length) {
    record.status = holiday ? 'holiday' : workweek.weekendDays.includes(weekday(record.date)) ? 'weekend' : 'absent';
    record.flags = [];
    return record;
  }

  // Pair in/out punches to get worked minutes (supports multiple punches a day).
  let worked = 0;
  let open: Punch | null = null;
  for (const p of punches) {
    if (p.direction === 'in') open = open ?? p;
    else if (open) {
      worked += (p.at.getTime() - open.at.getTime()) / 60000;
      open = null;
    }
  }
  if (open) flags.add('missing_out');
  if (!ins.length && outs.length) flags.add('missing_in');
  record.workedMinutes = Math.round(worked);

  let late = 0;
  let shiftMinutes = 8 * 60;
  if (shift && ins.length) {
    const start = hhmmToMinutes(shift.start);
    let end = hhmmToMinutes(shift.end);
    if (end <= start) end += 24 * 60; // overnight shift
    shiftMinutes = end - start;
    const firstIn = minutesOfDay(ins[0]!.at);
    if (shift.type !== 'flexible') late = Math.max(0, firstIn - start - (shift.graceMinutes ?? policy.graceMinutes));
  }
  record.lateMinutes = late;

  if (flags.size) record.status = 'exception';
  else if (record.workedMinutes < policy.halfDayAfterMinutes) record.status = 'half_day';
  else if (late > 0) record.status = 'late';
  else record.status = 'present';

  const extraHours = Math.max(0, (record.workedMinutes - shiftMinutes) / 60);
  const ot = Math.floor(extraHours * 2) / 2; // half-hour blocks
  if (ot !== record.overtimeHours) {
    record.overtimeHours = ot;
    if (record.overtimeStatus !== 'approved') record.overtimeStatus = ot > 0 ? 'pending' : 'none';
  }
  record.flags = [...flags];
  return record;
}

export async function getOrCreateRecord(employeeId: Types.ObjectId | string, date: string): Promise<AttendanceDoc> {
  let record = await AttendanceRecord.findOne({ employee: employeeId, date });
  if (!record) {
    const emp = await Employee.findById(employeeId, 'shift').lean();
    record = new AttendanceRecord({ employee: employeeId, date, shift: emp?.shift, punches: [] });
  }
  return record;
}
