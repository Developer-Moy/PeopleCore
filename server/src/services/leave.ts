import type { Types } from 'mongoose';
import Employee from '../models/Employee.js';
import { getSetting } from '../models/Org.js';
import { Holiday, LeaveBalance } from '../models/Leave.js';
import { eachDate, weekday } from '../utils/dates.js';

/**
 * Leave day calculation (FR-LEV-05): excludes weekends and holidays that apply to
 * the employee's branch. Half day = 0.5; hourly = hours / 8.
 */
export type LeaveMode = 'full' | 'half' | 'hourly';
type Id = Types.ObjectId | string;

export async function calculateLeaveDays({ employeeId, startDate, endDate, mode = 'full', hours }: { employeeId: Id; startDate: string; endDate: string; mode?: LeaveMode; hours?: number }) {
  if (endDate < startDate) throw new Error('End date must be on or after start date');
  const workweek = await getSetting('workweek');
  const emp = await Employee.findById(employeeId, 'branch').lean();
  const holidays = await Holiday.find({
    date: { $gte: startDate, $lte: endDate },
    $or: [{ branches: { $size: 0 } }, { branches: emp?.branch }],
  }).lean();
  const holidayDates = new Set(holidays.map((h) => h.date));

  const excludedWeekends: string[] = [];
  const excludedHolidays: string[] = [];
  let working = 0;
  for (const d of eachDate(startDate, endDate)) {
    if (workweek.weekendDays.includes(weekday(d))) excludedWeekends.push(d);
    else if (holidayDates.has(d)) excludedHolidays.push(d);
    else working += 1;
  }
  let days = working;
  if (mode === 'half') days = startDate === endDate ? 0.5 : working - 0.5;
  if (mode === 'hourly') days = Math.round(((hours || 0) / 8) * 100) / 100;
  return { days, excludedWeekends, excludedHolidays };
}

export type LeaveBalanceDoc = InstanceType<typeof LeaveBalance>;

export async function getBalance(employeeId: Id, leaveTypeId: Id, year: number): Promise<LeaveBalanceDoc> {
  let bal = await LeaveBalance.findOne({ employee: employeeId, leaveType: leaveTypeId, year });
  if (!bal) bal = await LeaveBalance.create({ employee: employeeId, leaveType: leaveTypeId, year, entitled: 0 });
  return bal;
}

export function ledger(bal: LeaveBalanceDoc, change: number, reason: string, by?: string): void {
  bal.ledger.push({ at: new Date(), change, reason, by });
}
