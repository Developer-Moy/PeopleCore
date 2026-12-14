import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// Leave policy per type (FR-LEV-01, BR-03). Policy version is kept on each request (FR-LEV-12).
const leaveTypeSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    annualQuota: { type: Number, default: 0 },
    carryForwardMax: { type: Number, default: 0 },
    docRequiredAfterDays: Number,
    allowHalfDay: { type: Boolean, default: true },
    allowHourly: { type: Boolean, default: false },
    allowNegative: { type: Boolean, default: false },
    availableInProbation: { type: Boolean, default: true },
    paid: { type: Boolean, default: true },
    hrApprovalAfterDays: { type: Number, default: 3 },
    policyVersion: { type: String, default: 'v1' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
export const LeaveType = mongoose.model('LeaveType', leaveTypeSchema);

const leaveBalanceSchema = new mongoose.Schema(
  {
    employee: { type: ObjectId, ref: 'Employee', required: true },
    leaveType: { type: ObjectId, ref: 'LeaveType', required: true },
    year: { type: Number, required: true },
    entitled: { type: Number, default: 0 },
    carriedForward: { type: Number, default: 0 },
    adjusted: { type: Number, default: 0 },
    used: { type: Number, default: 0 },
    pending: { type: Number, default: 0 },
    ledger: [{ at: Date, change: Number, reason: String, by: String, _id: false }],
  },
  { timestamps: true, toJSON: { virtuals: true } }
);
interface BalanceFigures {
  entitled?: number | null;
  carriedForward?: number | null;
  adjusted?: number | null;
  used?: number | null;
  pending?: number | null;
}
/** Days available: entitlement plus carry-forward and adjustments, less used and pending (FR-LEV-03). */
export const availableOf = (b: BalanceFigures): number => (b.entitled ?? 0) + (b.carriedForward ?? 0) + (b.adjusted ?? 0) - (b.used ?? 0) - (b.pending ?? 0);

leaveBalanceSchema.virtual('available').get(function available(this: BalanceFigures) {
  return availableOf(this);
});
leaveBalanceSchema.index({ employee: 1, leaveType: 1, year: 1 }, { unique: true });
export const LeaveBalance = mongoose.model('LeaveBalance', leaveBalanceSchema);

const leaveRequestSchema = new mongoose.Schema(
  {
    employee: { type: ObjectId, ref: 'Employee', required: true },
    leaveType: { type: ObjectId, ref: 'LeaveType', required: true },
    startDate: { type: String, required: true }, // YYYY-MM-DD
    endDate: { type: String, required: true },
    mode: { type: String, enum: ['full', 'half', 'hourly'], default: 'full' },
    hours: Number,
    days: { type: Number, required: true },
    reason: String,
    handoverTo: { type: ObjectId, ref: 'Employee' },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'returned', 'cancelled'], default: 'pending' },
    approval: { type: ObjectId, ref: 'ApprovalRequest' },
    policyVersion: String,
    calculation: { excludedWeekends: [String], excludedHolidays: [String] },
  },
  { timestamps: true }
);
leaveRequestSchema.index({ employee: 1, startDate: 1 });
export const LeaveRequest = mongoose.model('LeaveRequest', leaveRequestSchema);

// Holiday calendar by scope (FR-LEV-07). Empty branches = all branches.
const holidaySchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    date: { type: String, required: true },
    branches: [{ type: ObjectId, ref: 'OrgUnit' }],
    scopeLabel: String,
    type: { type: String, enum: ['public', 'company', 'optional'], default: 'public' },
  },
  { timestamps: true }
);
export const Holiday = mongoose.model('Holiday', holidaySchema);
