import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { app, setupDb, teardownDb, login, employeeOf, EMAILS, must } from './helpers.js';
import { PayrollLine, PayrollRun, Payslip } from '../src/models/Payroll.js';
import { ApprovalRequest, Notification } from '../src/models/Workflow.js';
import {
  calculateDailyRate,
  calculateLine,
  calculateLoanDeduction,
  calculateOvertimePay,
  calculateProratedSalary,
  calculateUnpaidLeaveDeduction,
  roundMoney,
  type PayrollEmployeeInput,
  type PayrollSettings,
} from '../src/services/payroll.js';

const BASE_SETTINGS: PayrollSettings = {
  workingDaysDivisor: 30,
  hourlyDivisor: 200,
  overtimeMultiplier: 1.5,
  policyVersion: 'v2026.2',
  taxRules: [{ code: 'TAX', name: 'Income Tax', ratePercent: 10 }],
  journalAccounts: {
    salaryExpenseAccount: '5100-SALARY-EXPENSE',
    deductionsPayableAccount: '2150-TAX-PF-LOAN-PAYABLE',
    netPayableAccount: '2100-SALARIES-PAYABLE',
  },
};

function makeEmployee(overrides: Partial<PayrollEmployeeInput> = {}): PayrollEmployeeInput {
  return {
    id: 'emp-1',
    employeeCode: 'DP-EMP-0001',
    name: 'Test Employee',
    bank: { bankName: 'BRAC Bank', accountNumber: '1234567890' },
    salaryComponents: [
      { code: 'BASIC', name: 'Basic + Housing', kind: 'earning', amount: 3000 },
    ],
    approvedOvertimeHours: 0,
    unpaidLeaveDays: 0,
    loans: [],
    ytdNetBefore: 0,
    ...overrides,
  };
}

describe('payroll calculations (unit)', () => {
  test('full month salary with no changes', () => {
    // 3000 basic + 300 transport = 3300 gross; 10% tax = 330; net = 2970
    const line = calculateLine(
      makeEmployee({
        salaryComponents: [
          { code: 'BASIC', name: 'Basic + Housing', kind: 'earning', amount: 3000 },
          { code: 'TRANSPORT', name: 'Transport Allowance', kind: 'earning', amount: 300 },
        ],
      }),
      '2026-06',
      BASE_SETTINGS
    );

    assert.equal(line.gross, 3300);
    assert.equal(line.totalDeductions, 330);
    assert.equal(line.netPay, 2970);
    assert.equal(line.check, 'verified');
    assert.deepEqual(line.flags, []);
  });

  test('joiner is prorated for days worked', () => {
    // June has 30 days. Joining on June 16 means 15 worked days (16..30):
    // 3000 / 30 * 15 = 1500
    assert.equal(calculateProratedSalary(3000, 15, 30), 1500);

    const noTaxSettings: PayrollSettings = { ...BASE_SETTINGS, taxRules: [] };
    const line = calculateLine(
      makeEmployee({ joinDate: '2026-06-16' }),
      '2026-06',
      noTaxSettings
    );
    assert.equal(line.gross, 1500);
    assert.equal(line.netPay, 1500);
  });

  test('leaver is prorated for days worked', () => {
    // June has 30 days. Last working day June 10 means 10 worked days (1..10):
    // 3000 / 30 * 10 = 1000
    assert.equal(calculateProratedSalary(3000, 10, 30), 1000);

    const noTaxSettings: PayrollSettings = { ...BASE_SETTINGS, taxRules: [] };
    const line = calculateLine(
      makeEmployee({ lastWorkingDay: '2026-06-10' }),
      '2026-06',
      noTaxSettings
    );
    assert.equal(line.gross, 1000);
    assert.equal(line.netPay, 1000);
  });

  test('unpaid leave reduces pay', () => {
    // Salary 3000, divisor 30 -> daily rate 100; 2 unpaid days -> 200 deduction -> net 2800
    const dailyRate = calculateDailyRate(3000, 30);
    assert.equal(dailyRate, 100);
    assert.equal(calculateUnpaidLeaveDeduction(dailyRate, 2), 200);

    const noTaxSettings: PayrollSettings = { ...BASE_SETTINGS, taxRules: [] };
    const line = calculateLine(
      makeEmployee({ unpaidLeaveDays: 2 }),
      '2026-06',
      noTaxSettings
    );
    assert.equal(line.gross, 3000);
    assert.equal(line.totalDeductions, 200);
    assert.equal(line.netPay, 2800);
  });

  test('only approved overtime is paid', () => {
    // Base 4000 / 200 hourlyDivisor = 20/hr; 4 approved OT hrs * 1.5 multiplier = 120 OT pay
    assert.equal(calculateOvertimePay(20, 4, 1.5), 120);
    assert.equal(calculateOvertimePay(20, 0, 1.5), 0);

    const noTaxSettings: PayrollSettings = { ...BASE_SETTINGS, taxRules: [] };
    const line = calculateLine(
      makeEmployee({
        salaryComponents: [{ code: 'BASIC', name: 'Basic', kind: 'earning', amount: 4000 }],
        approvedOvertimeHours: 4,
      }),
      '2026-06',
      noTaxSettings
    );

    assert.equal(line.gross, 4120);
    assert.equal(line.check, 'ot_included');
    assert.ok(line.flags.includes('ot_included'));
  });

  test('loan installment is deducted', () => {
    // Monthly installment 200 with remaining balance 800 -> deduct 200
    assert.equal(calculateLoanDeduction(200, 800), 200);

    const noTaxSettings: PayrollSettings = { ...BASE_SETTINGS, taxRules: [] };
    const line = calculateLine(
      makeEmployee({
        loans: [{ loanId: 'loan-1', kind: 'loan', monthlyInstallment: 200, balance: 800 }],
      }),
      '2026-06',
      noTaxSettings
    );

    assert.equal(line.totalDeductions, 200);
    assert.equal(line.netPay, 2800);
    assert.deepEqual(line.loanDeductions, [{ loanId: 'loan-1', deducted: 200 }]);
  });

  test('loan deduction never exceeds remaining balance', () => {
    // Monthly installment 200 but remaining balance is only 75 -> deduct 75
    assert.equal(calculateLoanDeduction(200, 75), 75);

    const noTaxSettings: PayrollSettings = { ...BASE_SETTINGS, taxRules: [] };
    const line = calculateLine(
      makeEmployee({
        loans: [{ loanId: 'loan-2', kind: 'loan', monthlyInstallment: 200, balance: 75 }],
      }),
      '2026-06',
      noTaxSettings
    );

    assert.equal(line.totalDeductions, 75);
    assert.equal(line.netPay, 2925);
    assert.deepEqual(line.loanDeductions, [{ loanId: 'loan-2', deducted: 75 }]);
  });

  test('negative net pay is flagged', () => {
    // Gross 500 - Loan deduction 650 = -150 net -> flagged as negative_net
    const noTaxSettings: PayrollSettings = { ...BASE_SETTINGS, taxRules: [] };
    const line = calculateLine(
      makeEmployee({
        salaryComponents: [{ code: 'BASIC', name: 'Basic', kind: 'earning', amount: 500 }],
        loans: [{ loanId: 'loan-3', kind: 'loan', monthlyInstallment: 650, balance: 1000 }],
      }),
      '2026-06',
      noTaxSettings
    );

    assert.equal(line.netPay, -150);
    assert.equal(line.check, 'negative_net');
    assert.ok(line.flags.includes('negative_net'));
  });

  test('missing bank details flag the line', () => {
    const line = calculateLine(
      makeEmployee({ bank: null }),
      '2026-06',
      BASE_SETTINGS
    );

    assert.equal(line.check, 'missing_bank');
    assert.ok(line.flags.includes('missing_bank'));
  });

  test('rounding gives exact 2-decimal totals', () => {
    // 1000 / 30 = 33.3333... -> 33.33; 0.1 + 0.2 = 0.30000000000000004 -> 0.3
    assert.equal(roundMoney(100 / 3), 33.33);
    assert.equal(roundMoney(0.1 + 0.2), 0.3);
    assert.equal(calculateDailyRate(1000, 30), 33.33);

    // 1000.33 gross, 10% tax = 100.03 -> net = 900.30 exactly
    const line = calculateLine(
      makeEmployee({
        salaryComponents: [{ code: 'BASIC', name: 'Basic', kind: 'earning', amount: 1000.33 }],
      }),
      '2026-06',
      BASE_SETTINGS
    );
    assert.equal(line.gross, 1000.33);
    assert.equal(line.totalDeductions, 100.03);
    assert.equal(line.netPay, 900.3);
  });
});

describe('payroll workflow, security & notifications (integration)', () => {
  before(setupDb);
  after(teardownDb);

  test('cannot submit when exceptions exist', async () => {
    const hr = await login(EMAILS.hr);
    const run = must(await PayrollRun.findOne({ code: 'PR-2026-12' }).lean(), 'PR-2026-12');
    // Ensure exceptionCount > 0 to test the pre-submission gate
    await PayrollRun.updateOne({ _id: run._id }, { $set: { status: 'review', exceptionCount: 1 } });

    const res = await hr.post(`/api/payroll/runs/${run._id}/submit`).send({});
    assert.equal(res.status, 400);
  });

  test('preparer cannot approve own run (403)', async () => {
    const hr = await login(EMAILS.hr);
    const created = await hr.post('/api/payroll/runs').send({ period: '2027-01' });
    assert.equal(created.status, 201);
    const runId = created.body._id;

    // Move run to review with zero exceptions so Nadia can submit it
    await PayrollRun.updateOne(
      { _id: runId },
      { $set: { status: 'review', exceptionCount: 0, totals: { gross: 5000, deductions: 500, net: 4500, employees: 1 } } }
    );

    const submitted = await hr.post(`/api/payroll/runs/${runId}/submit`).send({});
    assert.equal(submitted.status, 200);
    const approvalId = must(submitted.body.approvalRequestId, 'approvalRequestId');

    // Same user (Nadia) tries to approve her own submitted run -> 403 (FR-PAY-14, BR-06)
    const selfApprove = await hr.post(`/api/approvals/${approvalId}/approve`).send({ comment: 'Self check' });
    assert.equal(selfApprove.status, 403);
  });

  test('locked run cannot be recalculated', async () => {
    const hr = await login(EMAILS.hr);
    const locked = must(await PayrollRun.findOne({ code: 'PR-2026-11' }).lean(), 'PR-2026-11');

    const res = await hr.post(`/api/payroll/runs/${locked._id}/calculate`).send({});
    assert.equal(res.status, 400);
  });

  test('duplicate employee-period line is rejected', async () => {
    const run = must(await PayrollRun.findOne({ code: 'PR-2026-12' }).lean(), 'PR-2026-12');
    const empId = new mongoose.Types.ObjectId();

    await PayrollLine.create({
      runId: run._id,
      employeeId: empId,
      employeeName: 'Duplicate Check',
      gross: 1000,
      totalDeductions: 100,
      netPay: 900,
    });

    await assert.rejects(
      () =>
        PayrollLine.create({
          runId: run._id,
          employeeId: empId,
          employeeName: 'Duplicate Check',
          gross: 1000,
          totalDeductions: 100,
          netPay: 900,
        }),
      (err: { code?: number }) => err?.code === 11000
    );
  });

  test("employee cannot read another employee's payslip", async () => {
    const farahEmp = await employeeOf(EMAILS.employee);
    const imranEmp = await employeeOf(EMAILS.imran);
    const locked = must(await PayrollRun.findOne({ code: 'PR-2026-11' }).lean(), 'PR-2026-11');

    const farahSlip = await Payslip.create({
      runId: locked._id,
      employeeId: farahEmp._id,
      period: '2026-11',
      snapshot: { netPay: 2880, gross: 3200 },
      publishedAt: new Date(),
    });
    const imranSlip = await Payslip.create({
      runId: locked._id,
      employeeId: imranEmp._id,
      period: '2026-11',
      snapshot: { netPay: 2240, gross: 2450 },
      publishedAt: new Date(),
    });

    const farah = await login(EMAILS.employee);
    const ownRes = await farah.get(`/api/payroll/payslips/${farahSlip._id}`);
    assert.equal(ownRes.status, 200);

    const otherRes = await farah.get(`/api/payroll/payslips/${imranSlip._id}`);
    assert.equal(otherRes.status, 403);
  });

  test('notification failure does not fail the approval', async () => {
    const finance = await login(EMAILS.finance);
    const run = await PayrollRun.create({
      code: 'PR-2027-02',
      period: '2027-02',
      year: 2027,
      month: 2,
      status: 'pending_approval',
    });
    const reqDoc = await ApprovalRequest.create({
      type: 'payroll',
      title: 'Payroll Run PR-2027-02',
      ref: { model: 'PayrollRun', id: run._id },
      status: 'pending',
      currentStep: 0,
      steps: [{ label: 'Finance Approval', approverRole: 'FINANCE_APPROVER', status: 'pending' }],
    });

    const originalCreate = Notification.create.bind(Notification);
    Notification.create = (() => Promise.reject(new Error('notification store down'))) as typeof Notification.create;

    try {
      const res = await finance.post(`/api/approvals/${reqDoc._id}/approve`).send({ comment: 'Approved' });
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'approved');
    } finally {
      Notification.create = originalCreate;
    }
  });
});
