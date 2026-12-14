import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setupDb, teardownDb, employeeOf, EMAILS, nextWeekday, addDays } from './helpers.js';
import { calculateLeaveDays } from '../src/services/leave.js';
import { companyDate, weekday } from '../src/utils/dates.js';

before(setupDb);
after(teardownDb);

// A week well in the future, Sunday to Thursday (the Fri/Sat weekend sits after it).
const sunday = nextWeekday(addDays(companyDate(), 45), 0);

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
