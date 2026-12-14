import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// Status values from 02-CODE-STRUCTURE-AND-API.md (Section 3).
export const PAYROLL_RUN_STATUSES = [
  'draft',
  'calculated',
  'review',
  'pending_approval',
  'approved',
  'locked',
  'cancelled',
] as const;

// MongoDB partial indexes do not support $ne, so active runs are listed explicitly.
export const ACTIVE_PAYROLL_RUN_STATUSES = [
  'draft',
  'calculated',
  'review',
  'pending_approval',
  'approved',
  'locked',
] as const;

export const PAYROLL_LINE_CHECKS = [
  'verified',
  'missing_bank',
  'ot_included',
  'negative_net',
] as const;

export const LOAN_STATUSES = ['active', 'closed', 'cancelled'] as const;

export type PayrollRunStatus = (typeof PAYROLL_RUN_STATUSES)[number];
export type PayrollLineCheck = (typeof PAYROLL_LINE_CHECKS)[number];
export type LoanStatus = (typeof LOAN_STATUSES)[number];

const salaryComponentSchema = new mongoose.Schema(
  {
    code: { type: String, trim: true },
    name: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ['earning', 'deduction', 'employer', 'info'],
      required: true,
    },
    calculation: {
      type: String,
      enum: ['fixed', 'percent'],
      default: 'fixed',
    },
    value: { type: Number, required: true, default: 0 },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: Date,
    version: { type: Number, default: 1 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

// Prevents duplicate version numbers for the same salary component.
salaryComponentSchema.index({ name: 1, version: 1 }, { unique: true });

export const SalaryComponent = mongoose.model('SalaryComponent', salaryComponentSchema);

const salaryStructureSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    componentIds: [{ type: ObjectId, ref: 'SalaryComponent' }],
    version: { type: Number, default: 1 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

// Keeps each versioned salary structure distinct by name and version.
salaryStructureSchema.index({ name: 1, version: 1 }, { unique: true });

export const SalaryStructure = mongoose.model('SalaryStructure', salaryStructureSchema);

const salaryAssignmentSchema = new mongoose.Schema(
  {
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    structureId: { type: ObjectId, ref: 'SalaryStructure', required: true },
    basicSalary: { type: Number, required: true },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: Date,
  },
  { timestamps: true }
);

// Speeds up finding an employee's active salary assignment for a payroll period.
salaryAssignmentSchema.index({ employeeId: 1, effectiveFrom: -1 });

export const SalaryAssignment = mongoose.model('SalaryAssignment', salaryAssignmentSchema);

const lineAmountSchema = new mongoose.Schema(
  {
    code: String,
    name: { type: String, required: true },
    amount: { type: Number, required: true, default: 0 },
  },
  { _id: false }
);

// Embedded run line keeps _id because dashboard exception items reference l._id.
const runLineSchema = new mongoose.Schema({
  employee: { type: ObjectId, ref: 'Employee' },
  employeeId: String,
  name: String,
  earnings: { type: [lineAmountSchema], default: [] },
  deductions: { type: [lineAmountSchema], default: [] },
  gross: { type: Number, default: 0 },
  totalDeductions: { type: Number, default: 0 },
  net: { type: Number, default: 0 },
  ytdNet: { type: Number, default: 0 },
  flags: { type: [String], default: [] },
  check: {
    type: String,
    enum: PAYROLL_LINE_CHECKS,
    default: 'verified',
  },
});

const runHistorySchema = new mongoose.Schema(
  {
    from: { type: String, default: null },
    to: { type: String, required: true },
    by: { type: ObjectId, ref: 'User' },
    byEmail: String,
    at: { type: Date, default: Date.now },
    note: String,
  },
  { _id: false }
);

const payrollRunSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, trim: true },
    period: { type: String, trim: true },
    year: { type: Number, required: true },
    month: { type: Number, required: true },
    status: {
      type: String,
      enum: PAYROLL_RUN_STATUSES,
      default: 'draft',
    },
    preparedBy: { type: ObjectId, ref: 'User' },
    approvedBy: { type: ObjectId, ref: 'User' },
    lockedAt: Date,
    publishedAt: Date,
    cancelReason: String,
    policyVersion: { type: String, default: 'v2026.2' },
    exceptionCount: { type: Number, default: 0 },
    totals: {
      gross: { type: Number, default: 0 },
      deductions: { type: Number, default: 0 },
      net: { type: Number, default: 0 },
      employees: { type: Number, default: 0 },
    },
    lines: { type: [runLineSchema], default: [] },
    history: { type: [runHistorySchema], default: [] },
  },
  { timestamps: true }
);

// Blocks duplicate active runs for the same period while ignoring cancelled runs.
payrollRunSchema.index(
  { period: 1 },
  {
    unique: true,
    partialFilterExpression: {
      period: { $type: 'string' },
      status: { $in: [...ACTIVE_PAYROLL_RUN_STATUSES] },
    },
  }
);

// Blocks duplicate active runs for the same year and month even if period is omitted (FR-PAY-16).
payrollRunSchema.index(
  { year: 1, month: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: [...ACTIVE_PAYROLL_RUN_STATUSES] },
    },
  }
);

export const PayrollRun = mongoose.model('PayrollRun', payrollRunSchema);

const payrollLineSchema = new mongoose.Schema(
  {
    runId: { type: ObjectId, ref: 'PayrollRun', required: true },
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    employeeCode: String,
    employeeName: String,
    earnings: { type: [lineAmountSchema], default: [] },
    deductions: { type: [lineAmountSchema], default: [] },
    gross: { type: Number, required: true, default: 0 },
    totalDeductions: { type: Number, required: true, default: 0 },
    netPay: { type: Number, required: true, default: 0 },
    flags: { type: [String], default: [] },
    check: {
      type: String,
      enum: PAYROLL_LINE_CHECKS,
      default: 'verified',
    },
  },
  { timestamps: true }
);

// Blocks duplicate employee lines inside the same payroll run (FR-PAY-16).
payrollLineSchema.index({ runId: 1, employeeId: 1 }, { unique: true });

export const PayrollLine = mongoose.model('PayrollLine', payrollLineSchema);

const loanSchema = new mongoose.Schema(
  {
    employee: { type: ObjectId, ref: 'Employee', required: true },
    kind: {
      type: String,
      enum: ['loan', 'advance'],
      default: 'loan',
    },
    principal: { type: Number, required: true },
    monthlyInstallment: { type: Number, required: true },
    balance: { type: Number, required: true },
    startYear: Number,
    startMonth: Number,
    startPeriod: String,
    status: {
      type: String,
      enum: LOAN_STATUSES,
      default: 'active',
    },
    approvedBy: String,
  },
  { timestamps: true }
);

// Speeds up loading an employee's active loans during payroll calculation.
loanSchema.index({ employee: 1, status: 1 });

export const Loan = mongoose.model('Loan', loanSchema);

const payslipSchema = new mongoose.Schema(
  {
    runId: { type: ObjectId, ref: 'PayrollRun', required: true },
    employeeId: { type: ObjectId, ref: 'Employee', required: true },
    period: { type: String, required: true },
    snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
    publishedAt: Date,
  },
  { timestamps: true }
);

// Ensures each employee receives at most one immutable payslip per payroll run.
payslipSchema.index({ runId: 1, employeeId: 1 }, { unique: true });

export const Payslip = mongoose.model('Payslip', payslipSchema);
