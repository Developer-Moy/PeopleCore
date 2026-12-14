import type { Types } from 'mongoose';
import {
  ACTIVE_PAYROLL_RUN_STATUSES,
  Loan,
  PayrollLine,
  PayrollRun,
  Payslip,
  type PayrollLineCheck,
  type PayrollRunStatus,
} from '../models/Payroll.js';
import { ApprovalRequest } from '../models/Workflow.js';
import { getSetting } from '../models/Org.js';
import { audit } from '../utils/audit.js';
import { daysInMonth } from '../utils/dates.js';
import { decrypt } from '../utils/crypto.js';
import { notify } from '../utils/notify.js';

// Standard working hours per day used to derive a daily rate divisor from hourlyDivisor.
const STANDARD_WORK_HOURS_PER_DAY = 8;
// Default 24-hour SLA window for pending approvals (BR-09).
const DEFAULT_SLA_WINDOW_MS = 24 * 60 * 60 * 1000;

// Local error class so the service works before utils/http.ts lands on main.
// TODO: replace with HttpError / badRequest / notFound / conflict from ../utils/http.js
export class PayrollServiceError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'PayrollServiceError';
    this.status = status;
  }
}

// Allowed state transitions live in one table so every rule is easy to audit.
export const allowedMoves: Record<PayrollRunStatus, PayrollRunStatus[]> = {
  draft: ['calculated', 'cancelled'],
  calculated: ['calculated', 'review', 'cancelled'],
  review: ['calculated', 'pending_approval', 'cancelled'],
  pending_approval: ['approved', 'review', 'cancelled'],
  approved: ['locked', 'cancelled'],
  // Locked runs are legally final and can never be recalculated or cancelled (FR-PAY-15).
  locked: [],
  cancelled: [],
};

export function assertCanMove(from: PayrollRunStatus, to: PayrollRunStatus): void {
  const allowed = allowedMoves[from] ?? [];
  if (allowed.includes(to)) return;

  if (from === 'locked') {
    throw new PayrollServiceError(400, 'Locked payroll runs cannot be modified or recalculated');
  }
  throw new PayrollServiceError(400, `Cannot move payroll run from "${from}" to "${to}"`);
}

export interface TaxRuleConfig {
  code: string;
  name: string;
  ratePercent: number;
  fixedAmount?: number;
}

export interface JournalAccountsConfig {
  salaryExpenseAccount: string;
  deductionsPayableAccount: string;
  netPayableAccount: string;
}

export interface PayrollSettings {
  workingDaysDivisor: number;
  hourlyDivisor: number;
  overtimeMultiplier: number;
  policyVersion: string;
  taxRules: TaxRuleConfig[];
  journalAccounts: JournalAccountsConfig;
}

export interface EmployeeSalaryComponent {
  code?: string;
  name: string;
  kind: 'earning' | 'deduction';
  amount: number;
}

export interface ActiveLoanInput {
  loanId: string;
  kind: 'loan' | 'advance';
  monthlyInstallment: number;
  balance: number;
}

export interface PayrollEmployeeInput {
  id: string;
  employeeCode: string;
  name: string;
  userId?: string;
  joinDate?: Date | string | null;
  lastWorkingDay?: Date | string | null;
  bank?: {
    bankName?: string | null;
    accountNumber?: string | null;
  } | null;
  salaryComponents: EmployeeSalaryComponent[];
  approvedOvertimeHours?: number;
  unpaidLeaveDays?: number;
  loans?: ActiveLoanInput[];
  ytdNetBefore?: number;
}

export interface LineAmountItem {
  code?: string;
  name: string;
  amount: number;
}

export interface LoanDeductionItem {
  loanId: string;
  deducted: number;
}

export interface CalculatedLineResult {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  earnings: LineAmountItem[];
  deductions: LineAmountItem[];
  gross: number;
  totalDeductions: number;
  netPay: number;
  ytdNet: number;
  flags: string[];
  check: PayrollLineCheck;
  loanDeductions: LoanDeductionItem[];
}

export interface ActorInfo {
  userId?: string;
  email?: string;
}

// ---------------------------------------------------------------------------
// Settings & Placeholder External Data Loaders
// ---------------------------------------------------------------------------

/**
 * Load divisor, overtime multiplier, and tax/journal configuration from Org settings.
 * Legal tax rates are never hard-coded (BR-05, FR-PAY-07).
 */
export async function loadPayrollSettings(): Promise<PayrollSettings> {
  const payrollCfg = await getSetting('payroll');
  const attendanceCfg = await getSetting('attendance');

  const pfRatePercent = Number(payrollCfg.pfRateOfBasic || 0);
  const taxRules: TaxRuleConfig[] = [];
  if (pfRatePercent > 0) {
    taxRules.push({
      code: 'PF',
      name: 'Provident Fund',
      ratePercent: pfRatePercent,
    });
  }

  return {
    workingDaysDivisor: payrollCfg.hourlyDivisor
      ? Math.round(payrollCfg.hourlyDivisor / STANDARD_WORK_HOURS_PER_DAY)
      : 30,
    hourlyDivisor: Number(payrollCfg.hourlyDivisor || 208),
    overtimeMultiplier: Number(attendanceCfg.overtimeMultiplier || 1.5),
    policyVersion: payrollCfg.version || 'v2026.2',
    taxRules,
    journalAccounts: {
      salaryExpenseAccount: '5100-SALARY-EXPENSE',
      deductionsPayableAccount: '2150-TAX-PF-LOAN-PAYABLE',
      netPayableAccount: '2100-SALARIES-PAYABLE',
    },
  };
}

/**
 * Placeholder until Employee model lands on main.
 */
export async function getPayrollEmployees(_period: string): Promise<PayrollEmployeeInput[]> {
  // TODO: connect to Employee model
  return [];
}

/**
 * Placeholder until Attendance model lands on main.
 * Must return ONLY manager-approved overtime hours (FR-ATT-07).
 */
export async function getApprovedOvertimeHours(
  _employeeId: string,
  _period: string
): Promise<number> {
  // TODO: connect to Attendance model
  return 0;
}

/**
 * Placeholder until Leave model lands on main.
 * Must return ONLY approved unpaid leave days in the period.
 */
export async function getApprovedUnpaidLeaveDays(
  _employeeId: string,
  _period: string
): Promise<number> {
  // TODO: connect to Leave model
  return 0;
}

/**
 * Load active loans that have already started on or before the payroll period.
 */
export async function getActiveLoansForEmployee(
  employeeId: string,
  period: string
): Promise<ActiveLoanInput[]> {
  const { year, month } = parsePeriod(period);
  const docs = await Loan.find({ employee: employeeId, status: 'active' }).lean();

  const eligible: ActiveLoanInput[] = [];
  for (const doc of docs) {
    if (doc.balance <= 0) continue;
    const startsLater =
      typeof doc.startYear === 'number' &&
      typeof doc.startMonth === 'number' &&
      (doc.startYear > year || (doc.startYear === year && doc.startMonth > month));
    if (startsLater) continue;

    eligible.push({
      loanId: String(doc._id),
      kind: doc.kind === 'advance' ? 'advance' : 'loan',
      monthlyInstallment: doc.monthlyInstallment,
      balance: doc.balance,
    });
  }
  return eligible;
}

// ---------------------------------------------------------------------------
// Pure Calculation Functions (One Job Each)
// ---------------------------------------------------------------------------

// Round to 2 decimal places so IEEE-754 float drift never breaks reconciliation totals.
export function roundMoney(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

// Daily rate uses the policy working-day divisor from settings, never a hard-coded number.
export function calculateDailyRate(monthlyGross: number, workingDaysDivisor: number): number {
  if (monthlyGross <= 0 || workingDaysDivisor <= 0) return 0;
  return roundMoney(monthlyGross / workingDaysDivisor);
}

// Joiners and leavers are paid strictly for the calendar days they worked in the period.
export function calculateProratedSalary(
  monthlyGross: number,
  daysWorked: number,
  daysInPeriod: number
): number {
  if (monthlyGross <= 0 || daysWorked <= 0 || daysInPeriod <= 0) return 0;
  const clampedDays = Math.min(daysWorked, daysInPeriod);
  return roundMoney((monthlyGross / daysInPeriod) * clampedDays);
}

export function calculateUnpaidLeaveDeduction(
  dailyRate: number,
  unpaidLeaveDays: number
): number {
  if (dailyRate <= 0 || unpaidLeaveDays <= 0) return 0;
  return roundMoney(dailyRate * unpaidLeaveDays);
}

// Only approved overtime hours are eligible for overtime pay (FR-ATT-07).
export function calculateOvertimePay(
  hourlyRate: number,
  approvedHours: number,
  multiplier: number
): number {
  if (hourlyRate <= 0 || approvedHours <= 0 || multiplier <= 0) return 0;
  return roundMoney(hourlyRate * approvedHours * multiplier);
}

// Never deduct more than the employee's remaining loan balance.
export function calculateLoanDeduction(
  monthlyInstallment: number,
  remainingBalance: number
): number {
  if (monthlyInstallment <= 0 || remainingBalance <= 0) return 0;
  return roundMoney(Math.min(monthlyInstallment, remainingBalance));
}

function parsePeriod(period: string): { year: number; month: number } {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period.trim());
  if (!match) {
    throw new PayrollServiceError(400, 'Period must be in YYYY-MM format (e.g. 2026-12)');
  }
  return { year: Number(match[1]), month: Number(match[2]) };
}

function toUtcDateOnly(value: Date | string): Date {
  const iso = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  return new Date(`${iso}T00:00:00Z`);
}

function calculateWorkedDaysInPeriod(
  period: string,
  joinDate?: Date | string | null,
  lastWorkingDay?: Date | string | null
): { daysWorked: number; daysInPeriod: number } {
  const { year, month } = parsePeriod(period);
  const totalDays = daysInMonth(year, month);
  const periodStart = new Date(Date.UTC(year, month - 1, 1));
  const periodEnd = new Date(Date.UTC(year, month - 1, totalDays));

  const start = joinDate ? toUtcDateOnly(joinDate) : periodStart;
  const end = lastWorkingDay ? toUtcDateOnly(lastWorkingDay) : periodEnd;

  const effectiveStart = start > periodStart ? start : periodStart;
  const effectiveEnd = end < periodEnd ? end : periodEnd;

  if (effectiveEnd < effectiveStart) {
    return { daysWorked: 0, daysInPeriod: totalDays };
  }
  const msPerDay = 86_400_000;
  const daysWorked = Math.round((effectiveEnd.getTime() - effectiveStart.getTime()) / msPerDay) + 1;
  return { daysWorked, daysInPeriod: totalDays };
}

/**
 * Build one PayrollLine following the deterministic 9-step calculation order:
 * 1. Base earnings, 2. Proration, 3. Approved OT, 4. Unpaid leave, 5. Gross,
 * 6. Tax/PF from settings, 7. Loan installments, 8. Net pay, 9. Exception flags.
 */
export function calculateLine(
  employee: PayrollEmployeeInput,
  period: string,
  settings: PayrollSettings
): CalculatedLineResult {
  const flags: string[] = [];
  const earnings: LineAmountItem[] = [];
  const deductions: LineAmountItem[] = [];
  const loanDeductions: LoanDeductionItem[] = [];

  if (!employee.salaryComponents.length) {
    flags.push('no_salary_structure');
  }

  // 1. Base earnings from employee salary structure
  const baseEarnings = employee.salaryComponents.filter((c) => c.kind === 'earning');
  const fullMonthBaseGross = roundMoney(baseEarnings.reduce((sum, c) => sum + c.amount, 0));

  // 2. Apply proration for joiners / leavers
  const { daysWorked, daysInPeriod } = calculateWorkedDaysInPeriod(
    period,
    employee.joinDate,
    employee.lastWorkingDay
  );
  const prorationRatio = daysInPeriod > 0 ? Math.min(daysWorked, daysInPeriod) / daysInPeriod : 1;

  for (const comp of baseEarnings) {
    const amount =
      daysWorked < daysInPeriod
        ? calculateProratedSalary(comp.amount, daysWorked, daysInPeriod)
        : roundMoney(comp.amount);
    if (amount > 0) {
      earnings.push({ code: comp.code, name: comp.name, amount });
    }
  }

  // 3. Add approved overtime pay
  const approvedOtHours = employee.approvedOvertimeHours ?? 0;
  if (approvedOtHours > 0) {
    const hourlyRate =
      settings.hourlyDivisor > 0 ? fullMonthBaseGross / settings.hourlyDivisor : 0;
    const otPay = calculateOvertimePay(hourlyRate, approvedOtHours, settings.overtimeMultiplier);
    if (otPay > 0) {
      earnings.push({ code: 'OVERTIME', name: 'Approved Overtime', amount: otPay });
      flags.push('ot_included');
    }
  }

  // 4. Subtract unpaid leave from earnings or record as unpaid leave deduction
  const unpaidDays = employee.unpaidLeaveDays ?? 0;
  if (unpaidDays > 0) {
    const dailyRate = calculateDailyRate(fullMonthBaseGross, settings.workingDaysDivisor);
    const unpaidDeduction = calculateUnpaidLeaveDeduction(dailyRate, unpaidDays);
    if (unpaidDeduction > 0) {
      deductions.push({ code: 'UNPAID_LEAVE', name: 'Unpaid Leave', amount: unpaidDeduction });
    }
  }

  // 5. Gross = sum of steps 1–3 earnings
  const gross = roundMoney(earnings.reduce((sum, item) => sum + item.amount, 0));

  // 6. Configurable component deductions + settings-driven tax/PF rules (no hard-coded legal rates)
  for (const comp of employee.salaryComponents) {
    if (comp.kind !== 'deduction') continue;
    const amount =
      daysWorked < daysInPeriod
        ? roundMoney(comp.amount * prorationRatio)
        : roundMoney(comp.amount);
    if (amount > 0) {
      deductions.push({ code: comp.code, name: comp.name, amount });
    }
  }

  for (const rule of settings.taxRules) {
    const percentAmount = rule.ratePercent > 0 ? roundMoney((gross * rule.ratePercent) / 100) : 0;
    const fixedAmount = rule.fixedAmount ? roundMoney(rule.fixedAmount) : 0;
    const totalRuleAmount = roundMoney(percentAmount + fixedAmount);
    if (totalRuleAmount > 0) {
      deductions.push({ code: rule.code, name: rule.name, amount: totalRuleAmount });
    }
  }

  // 7. Subtract active loan installments (capped at remaining balance)
  for (const loan of employee.loans ?? []) {
    const installment = calculateLoanDeduction(loan.monthlyInstallment, loan.balance);
    if (installment <= 0) continue;
    deductions.push({
      code: loan.kind === 'advance' ? 'ADVANCE' : 'LOAN',
      name: loan.kind === 'advance' ? 'Salary Advance' : 'Loan Installment',
      amount: installment,
    });
    loanDeductions.push({ loanId: loan.loanId, deducted: installment });
  }

  // 8. Net = Gross - Total Deductions
  const totalDeductions = roundMoney(deductions.reduce((sum, item) => sum + item.amount, 0));
  const netPay = roundMoney(gross - totalDeductions);
  const ytdNet = roundMoney((employee.ytdNetBefore ?? 0) + netPay);

  // 9. Exception & verification flags
  const hasBank = Boolean(employee.bank?.bankName && employee.bank?.accountNumber);
  if (!hasBank) {
    flags.push('missing_bank');
  }
  if (netPay < 0) {
    flags.push('negative_net');
  }

  // Primary check status prioritizes blocking exceptions over informational flags.
  let check: PayrollLineCheck = 'verified';
  if (flags.includes('negative_net')) check = 'negative_net';
  else if (flags.includes('missing_bank')) check = 'missing_bank';
  else if (flags.includes('ot_included')) check = 'ot_included';

  return {
    employeeId: employee.id,
    employeeCode: employee.employeeCode,
    employeeName: employee.name,
    earnings,
    deductions,
    gross,
    totalDeductions,
    netPay,
    ytdNet,
    flags,
    check,
    loanDeductions,
  };
}

// ---------------------------------------------------------------------------
// Non-Throwing Notification & Audit Helpers
// ---------------------------------------------------------------------------

async function safeNotify(payload: {
  userId?: string | Types.ObjectId | null;
  event: string;
  title: string;
  body: string;
}): Promise<void> {
  // Notification failure must never abort or fail a business action (FR-NOT-02).
  await notify(payload.event, payload.userId, {
    title: payload.title,
    body: payload.body,
    link: '/payroll',
  });
}

async function safeAudit(
  action: string,
  runId: unknown,
  actor?: ActorInfo,
  extra?: {
    category?: 'payroll' | 'export';
    before?: unknown;
    after?: unknown;
    note?: string;
  }
): Promise<void> {
  await audit(null, {
    action,
    category: extra?.category ?? 'payroll',
    entity: 'PayrollRun',
    entityId: runId,
    actor: (actor?.userId as Types.ObjectId | undefined) ?? null,
    actorEmail: actor?.email,
    before: extra?.before,
    after: extra?.after,
    note: extra?.note,
  });
}

function appendHistory(
  run: InstanceType<typeof PayrollRun>,
  from: PayrollRunStatus | null,
  to: PayrollRunStatus,
  actor?: ActorInfo,
  note?: string
): void {
  run.history.push({
    from,
    to,
    by: actor?.userId,
    byEmail: actor?.email,
    at: new Date(),
    note,
  });
}

async function loadRunOrThrow(runId: string) {
  const run = await PayrollRun.findById(runId);
  if (!run) throw new PayrollServiceError(404, 'Payroll run not found');
  return run;
}

// ---------------------------------------------------------------------------
// Payroll Run Lifecycle
// ---------------------------------------------------------------------------

export async function createRun(period: string, userId: string, actorEmail?: string) {
  const { year, month } = parsePeriod(period);

  const existing = await PayrollRun.findOne({
    year,
    month,
    status: { $in: [...ACTIVE_PAYROLL_RUN_STATUSES] },
  }).lean();
  if (existing) {
    throw new PayrollServiceError(409, `An active payroll run already exists for ${period}`);
  }

  const run = new PayrollRun({
    code: `PR-${period}`,
    period,
    year,
    month,
    status: 'draft',
    preparedBy: userId,
  });
  appendHistory(run, null, 'draft', { userId, email: actorEmail });
  await run.save();

  await safeAudit('payroll.create', run._id, { userId, email: actorEmail }, {
    after: { code: run.code, period, status: run.status },
  });
  return run;
}

/**
 * Calculate all employee payroll lines for a run.
 * Accepts either a run ID or a PayrollRun document (used by seed.ts).
 */
export async function calculateRun(
  runOrId: string | InstanceType<typeof PayrollRun>,
  actor?: ActorInfo,
  options?: {
    employees?: PayrollEmployeeInput[];
    settings?: PayrollSettings;
  }
) {
  const isDocInput = typeof runOrId !== 'string';
  const run = isDocInput ? runOrId : await loadRunOrThrow(runOrId);

  if (run.status === 'locked') {
    throw new PayrollServiceError(400, 'Locked payroll runs can never be recalculated');
  }
  const previousStatus = run.status as PayrollRunStatus;
  assertCanMove(previousStatus, 'calculated');

  const period = run.period || `${run.year}-${String(run.month).padStart(2, '0')}`;
  run.period = period;

  const settings = options?.settings ?? (await loadPayrollSettings());
  const rawEmployees = options?.employees ?? (await getPayrollEmployees(period));

  const calculatedLines: CalculatedLineResult[] = [];
  for (const emp of rawEmployees) {
    const approvedOt =
      emp.approvedOvertimeHours ?? (await getApprovedOvertimeHours(emp.id, period));
    const unpaidDays =
      emp.unpaidLeaveDays ?? (await getApprovedUnpaidLeaveDays(emp.id, period));
    const activeLoans = emp.loans ?? (await getActiveLoansForEmployee(emp.id, period));

    const line = calculateLine(
      {
        ...emp,
        approvedOvertimeHours: approvedOt,
        unpaidLeaveDays: unpaidDays,
        loans: activeLoans,
      },
      period,
      settings
    );
    calculatedLines.push(line);
  }

  const grossTotal = roundMoney(calculatedLines.reduce((sum, l) => sum + l.gross, 0));
  const deductionsTotal = roundMoney(
    calculatedLines.reduce((sum, l) => sum + l.totalDeductions, 0)
  );
  const netTotal = roundMoney(calculatedLines.reduce((sum, l) => sum + l.netPay, 0));
  const exceptionCount = calculatedLines.filter(
    (l) => l.flags.includes('missing_bank') || l.flags.includes('negative_net') || l.flags.includes('no_salary_structure')
  ).length;

  run.policyVersion = settings.policyVersion;
  run.exceptionCount = exceptionCount;
  run.totals = {
    gross: grossTotal,
    deductions: deductionsTotal,
    net: netTotal,
    employees: calculatedLines.length,
  };
  run.set(
    'lines',
    calculatedLines.map((l) => ({
      employee: l.employeeId,
      employeeId: l.employeeCode,
      name: l.employeeName,
      earnings: l.earnings,
      deductions: l.deductions,
      gross: l.gross,
      totalDeductions: l.totalDeductions,
      net: l.netPay,
      ytdNet: l.ytdNet,
      flags: l.flags,
      check: l.check,
    }))
  );
  run.status = 'calculated';
  appendHistory(run, previousStatus, 'calculated', actor);

  // If called with an unsaved doc from seed.ts, update in place so the caller finishes saving.
  if (isDocInput && run.isNew) {
    return run;
  }

  await run.save();

  // Replace standalone PayrollLine records for this run (unique index protects against duplicates).
  await PayrollLine.deleteMany({ runId: run._id });
  if (calculatedLines.length > 0) {
    await PayrollLine.insertMany(
      calculatedLines.map((l) => ({
        runId: run._id,
        employeeId: l.employeeId,
        employeeCode: l.employeeCode,
        employeeName: l.employeeName,
        earnings: l.earnings,
        deductions: l.deductions,
        gross: l.gross,
        totalDeductions: l.totalDeductions,
        netPay: l.netPay,
        flags: l.flags,
        check: l.check,
      }))
    );
  }

  await safeAudit('payroll.calculate', run._id, actor, {
    before: { status: previousStatus },
    after: { status: run.status, totals: run.totals, exceptionCount },
  });
  return run;
}

export async function moveRunToReview(runId: string, actor?: ActorInfo) {
  const run = await loadRunOrThrow(runId);
  const previousStatus = run.status as PayrollRunStatus;
  assertCanMove(previousStatus, 'review');

  run.status = 'review';
  appendHistory(run, previousStatus, 'review', actor);
  await run.save();

  await safeAudit('payroll.review', run._id, actor, {
    before: { status: previousStatus },
    after: { status: run.status },
  });
  return run;
}

export async function submitRunForApproval(runId: string, userId: string, actorEmail?: string) {
  const run = await loadRunOrThrow(runId);
  const previousStatus = run.status as PayrollRunStatus;
  assertCanMove(previousStatus, 'pending_approval');

  // Exceptions (e.g. missing bank, negative net) must be resolved before approval submission.
  if (run.exceptionCount > 0) {
    throw new PayrollServiceError(400, 'Resolve all payroll exceptions before submitting for approval');
  }

  run.status = 'pending_approval';
  // Remember the preparer so Segregation of Duties blocks self-approval later (FR-PAY-14, BR-06).
  run.preparedBy = userId as unknown as Types.ObjectId;
  appendHistory(run, previousStatus, 'pending_approval', { userId, email: actorEmail });
  await run.save();

  // TODO: delegate to services/approvals.ts createApprovalRequest once created.
  const approval = await ApprovalRequest.create({
    type: 'payroll',
    title: `Payroll Run ${run.code}`,
    summary: `${run.totals?.employees ?? 0} employees · Net $${(run.totals?.net ?? 0).toFixed(2)}`,
    requestedBy: userId,
    ref: { model: 'PayrollRun', id: run._id },
    payload: { code: run.code, period: run.period },
    status: 'pending',
    currentStep: 0,
    steps: [
      {
        label: 'Finance Approval',
        approverRole: 'FINANCE_APPROVER',
        status: 'pending',
        dueAt: new Date(Date.now() + DEFAULT_SLA_WINDOW_MS),
      },
    ],
  });

  await safeAudit('payroll.submit', run._id, { userId, email: actorEmail }, {
    before: { status: previousStatus },
    after: { status: run.status, approvalRequestId: approval._id },
  });

  await safeNotify({
    userId,
    event: 'payroll.submitted',
    title: `Payroll ${run.code} submitted for approval`,
    body: `Payroll run ${run.code} is awaiting Finance Approver sign-off.`,
  });

  return { run, approvalRequestId: String(approval._id) };
}

/**
 * Called by the approvals service once the Finance Approver approves the request.
 */
export async function markRunApproved(
  runId: string,
  approverUserId?: string,
  actorEmail?: string
) {
  const run = await loadRunOrThrow(runId);
  const previousStatus = run.status as PayrollRunStatus;
  assertCanMove(previousStatus, 'approved');

  // Segregation of Duties (FR-PAY-14, BR-06): the preparer can never approve their own run.
  if (approverUserId && run.preparedBy && String(run.preparedBy) === String(approverUserId)) {
    throw new PayrollServiceError(
      403,
      'Segregation of Duties: preparer cannot approve their own payroll run'
    );
  }

  run.status = 'approved';
  if (approverUserId) {
    run.approvedBy = approverUserId as unknown as Types.ObjectId;
  }
  appendHistory(run, previousStatus, 'approved', { userId: approverUserId, email: actorEmail });
  await run.save();

  await safeAudit('payroll.approve', run._id, { userId: approverUserId, email: actorEmail }, {
    before: { status: previousStatus },
    after: { status: run.status, approvedBy: run.approvedBy },
  });

  await safeNotify({
    userId: run.preparedBy,
    event: 'payroll.approved',
    title: `Payroll ${run.code} approved`,
    body: `Payroll run ${run.code} was approved and is ready to lock.`,
  });

  return run;
}

/**
 * Called by the approvals service when a payroll approval is rejected or returned.
 */
export async function markRunReturned(
  runId: string,
  actorUserId?: string,
  actorEmail?: string,
  reason?: string
) {
  const run = await loadRunOrThrow(runId);
  const previousStatus = run.status as PayrollRunStatus;
  assertCanMove(previousStatus, 'review');

  run.status = 'review';
  appendHistory(run, previousStatus, 'review', { userId: actorUserId, email: actorEmail }, reason);
  await run.save();

  await safeAudit('payroll.return', run._id, { userId: actorUserId, email: actorEmail }, {
    before: { status: previousStatus },
    after: { status: run.status },
    note: reason,
  });

  await safeNotify({
    userId: run.preparedBy,
    event: 'payroll.returned',
    title: `Payroll ${run.code} returned to review`,
    body: reason || `Payroll run ${run.code} was returned to review.`,
  });

  return run;
}

async function generatePayslipsForRun(
  run: InstanceType<typeof PayrollRun>,
  period: string
): Promise<void> {
  for (const line of run.lines) {
    if (!line.employee) continue;
    await Payslip.updateOne(
      { runId: run._id, employeeId: line.employee },
      {
        $setOnInsert: {
          runId: run._id,
          employeeId: line.employee,
          period,
          snapshot: {
            code: run.code,
            period,
            employeeCode: line.employeeId,
            employeeName: line.name,
            earnings: line.earnings,
            deductions: line.deductions,
            gross: line.gross,
            totalDeductions: line.totalDeductions,
            netPay: line.net,
            ytdNet: line.ytdNet,
          },
        },
      },
      { upsert: true }
    );
  }
}

async function deductLoansForRun(
  run: InstanceType<typeof PayrollRun>,
  period: string
): Promise<void> {
  // Loan balances are ONLY reduced when locking so cancelled runs never alter balances.
  for (const line of run.lines) {
    if (!line.employee) continue;
    const activeLoans = await getActiveLoansForEmployee(String(line.employee), period);
    for (const loanInfo of activeLoans) {
      const deducted = calculateLoanDeduction(loanInfo.monthlyInstallment, loanInfo.balance);
      if (deducted <= 0) continue;
      const nextBalance = roundMoney(Math.max(0, loanInfo.balance - deducted));
      await Loan.updateOne(
        { _id: loanInfo.loanId },
        {
          $set: {
            balance: nextBalance,
            status: nextBalance <= 0 ? 'closed' : 'active',
          },
        }
      );
    }
  }
}

/**
 * Lock an approved payroll run: makes it immutable, creates payslips, and reduces loan balances.
 */
export async function lockRun(runId: string, actorUserId?: string, actorEmail?: string) {
  const run = await loadRunOrThrow(runId);
  const previousStatus = run.status as PayrollRunStatus;
  assertCanMove(previousStatus, 'locked');

  // Segregation of Duties: preparer cannot lock their own payroll run.
  if (actorUserId && run.preparedBy && String(run.preparedBy) === String(actorUserId)) {
    throw new PayrollServiceError(
      403,
      'Segregation of Duties: preparer cannot lock their own payroll run'
    );
  }

  const period = run.period || `${run.year}-${String(run.month).padStart(2, '0')}`;

  run.status = 'locked';
  run.lockedAt = new Date();
  appendHistory(run, previousStatus, 'locked', { userId: actorUserId, email: actorEmail });
  await run.save();

  await generatePayslipsForRun(run, period);
  await deductLoansForRun(run, period);

  await safeAudit('payroll.lock', run._id, { userId: actorUserId, email: actorEmail }, {
    before: { status: previousStatus },
    after: { status: run.status, lockedAt: run.lockedAt },
  });

  await safeNotify({
    userId: run.preparedBy,
    event: 'payroll.locked',
    title: `Payroll ${run.code} locked`,
    body: `Payroll run ${run.code} is locked and payslips are generated.`,
  });

  return run;
}

export async function cancelRun(
  runId: string,
  reason: string,
  actorUserId?: string,
  actorEmail?: string
) {
  if (!reason || !reason.trim()) {
    throw new PayrollServiceError(400, 'A cancellation reason is required');
  }
  const run = await loadRunOrThrow(runId);
  const previousStatus = run.status as PayrollRunStatus;
  assertCanMove(previousStatus, 'cancelled');

  run.status = 'cancelled';
  run.cancelReason = reason.trim();
  appendHistory(
    run,
    previousStatus,
    'cancelled',
    { userId: actorUserId, email: actorEmail },
    reason.trim()
  );
  await run.save();

  await safeAudit('payroll.cancel', run._id, { userId: actorUserId, email: actorEmail }, {
    before: { status: previousStatus },
    after: { status: run.status, cancelReason: run.cancelReason },
  });

  return run;
}

// ---------------------------------------------------------------------------
// Reconciliation, Exports & Payslip Publishing
// ---------------------------------------------------------------------------

export async function getReconciliation(runId: string) {
  const run = await loadRunOrThrow(runId);
  const lines = run.lines ?? [];

  const employeeTotal = roundMoney(lines.reduce((sum, l) => sum + (l.net ?? 0), 0));
  const grossTotal = roundMoney(lines.reduce((sum, l) => sum + (l.gross ?? 0), 0));
  const deductionsTotal = roundMoney(lines.reduce((sum, l) => sum + (l.totalDeductions ?? 0), 0));
  const runTotal = roundMoney(run.totals?.net ?? employeeTotal);

  const bankFileTotal = roundMoney(
    lines
      .filter((l) => !l.flags.includes('missing_bank') && (l.net ?? 0) > 0)
      .reduce((sum, l) => sum + (l.net ?? 0), 0)
  );
  const journalTotal = roundMoney(grossTotal - deductionsTotal);

  return {
    employeeTotal,
    runTotal,
    bankFileTotal,
    journalTotal,
    matches:
      employeeTotal === runTotal &&
      runTotal === bankFileTotal &&
      runTotal === journalTotal,
  };
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  // Prefix leading formula characters so spreadsheet tools cannot execute formulas.
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export async function buildBankFileCsv(
  runId: string,
  actor?: ActorInfo,
  bankDetailsByEmployee?: Record<string, { bankName?: string; accountNumber?: string }>
): Promise<string> {
  const run = await loadRunOrThrow(runId);
  if (run.status !== 'approved' && run.status !== 'locked') {
    throw new PayrollServiceError(400, 'Bank file can only be exported when run is approved or locked');
  }

  const lines = run.lines ?? [];
  const hasMissingBank = lines.some((l) => l.flags.includes('missing_bank'));
  if (hasMissingBank) {
    throw new PayrollServiceError(409, 'Cannot export bank file while employees have Missing Bank');
  }

  // TODO: fetch bankName and encrypted accountNumber from Employee model when available on main.
  const rows = lines.map((l) => {
    const bank = bankDetailsByEmployee?.[String(l.employee)] ?? {};
    const account = bank.accountNumber ? decrypt(bank.accountNumber) : '';
    return [l.employeeId || '', l.name || '', bank.bankName || '', account || '', (l.net ?? 0).toFixed(2)];
  });

  const csv = formatCsv(['employeeId', 'name', 'bankName', 'accountNumber', 'amount'], rows);

  await safeAudit('export.payroll_bank', run._id, actor, {
    category: 'export',
    note: `${rows.length} rows`,
  });
  return csv;
}

export async function buildJournalCsv(runId: string, actor?: ActorInfo): Promise<string> {
  const run = await loadRunOrThrow(runId);
  if (run.status === 'draft' || run.status === 'cancelled') {
    throw new PayrollServiceError(400, 'Calculate payroll before exporting the accounting journal');
  }

  const settings = await loadPayrollSettings();
  const lines = run.lines ?? [];
  const grossTotal = roundMoney(lines.reduce((sum, l) => sum + (l.gross ?? 0), 0));
  const deductionsTotal = roundMoney(lines.reduce((sum, l) => sum + (l.totalDeductions ?? 0), 0));
  const netTotal = roundMoney(lines.reduce((sum, l) => sum + (l.net ?? 0), 0));

  const rows: unknown[][] = [
    [
      settings.journalAccounts.salaryExpenseAccount,
      `Gross Payroll Expense (${run.code})`,
      grossTotal.toFixed(2),
      '0.00',
    ],
    [
      settings.journalAccounts.deductionsPayableAccount,
      `Tax, PF & Loan Deductions (${run.code})`,
      '0.00',
      deductionsTotal.toFixed(2),
    ],
    [
      settings.journalAccounts.netPayableAccount,
      `Net Salaries Payable (${run.code})`,
      '0.00',
      netTotal.toFixed(2),
    ],
  ];

  const csv = formatCsv(['account', 'description', 'debit', 'credit'], rows);

  await safeAudit('export.payroll_journal', run._id, actor, {
    category: 'export',
    note: `${run.code} balanced journal`,
  });
  return csv;
}

export async function publishPayslips(
  runId: string,
  actor?: ActorInfo,
  userIdsByEmployee?: Record<string, string>
): Promise<{ published: number }> {
  const run = await loadRunOrThrow(runId);
  if (run.status !== 'locked') {
    throw new PayrollServiceError(400, 'Payroll run must be locked before publishing payslips');
  }

  const now = new Date();
  const result = await Payslip.updateMany(
    { runId: run._id, publishedAt: { $exists: false } },
    { $set: { publishedAt: now } }
  );
  run.publishedAt = now;
  await run.save();

  await safeAudit('payroll.publish_payslips', run._id, actor, {
    after: { published: result.modifiedCount, publishedAt: now },
  });

  // Queue non-blocking notifications for each employee with a linked user account.
  const period = run.period || `${run.year}-${String(run.month).padStart(2, '0')}`;
  for (const line of run.lines ?? []) {
    const userId = line.employee ? userIdsByEmployee?.[String(line.employee)] : undefined;
    if (!userId) continue;
    await safeNotify({
      userId,
      event: 'payslip.published',
      title: `Your ${period} payslip is ready`,
      body: `Your payslip for ${period} (${run.code}) has been published.`,
    });
  }

  return { published: result.modifiedCount };
}
