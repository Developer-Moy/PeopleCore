import mongoose, { type InferSchemaType, type Types } from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const LIFECYCLE_STATES = ['preboarding', 'probation', 'active', 'notice', 'exited', 'archived'] as const;
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

// Controlled lifecycle transitions (FR-EMP-09).
export const LIFECYCLE_TRANSITIONS: Record<LifecycleState, LifecycleState[]> = {
  preboarding: ['probation', 'active', 'archived'],
  probation: ['active', 'notice', 'exited'],
  active: ['notice', 'exited'],
  notice: ['active', 'exited'],
  exited: ['archived', 'preboarding'], // rehire starts a new preboarding
  archived: [],
};

// Effective-dated job / department / manager / salary history (FR-EMP-03, FR-EMP-10).
const jobHistorySchema = new mongoose.Schema(
  {
    event: { type: String, enum: ['hire', 'confirmation', 'promotion', 'transfer', 'renewal', 'rehire', 'separation', 'revision'] },
    title: String,
    designation: String,
    grade: String,
    department: { type: ObjectId, ref: 'OrgUnit' },
    branch: { type: ObjectId, ref: 'OrgUnit' },
    manager: { type: ObjectId, ref: 'Employee' },
    salaryStructure: String,
    effectiveFrom: { type: Date, required: true },
    effectiveTo: Date,
    approvedBy: String,
    note: String,
  },
  { _id: true, timestamps: true }
);

export const DOCUMENT_CATEGORIES = ['identity', 'contract', 'tax', 'letter', 'certificate', 'other'] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

const documentSchema = new mongoose.Schema(
  {
    name: String,
    category: { type: String, enum: DOCUMENT_CATEGORIES, default: 'other' },
    fileKey: String, // private storage key; never a public URL (DATA-06)
    mimeType: String,
    size: Number,
    verified: { type: Boolean, default: false },
    expiresOn: Date,
    verifiedBy: String,
    uploadedBy: { type: ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

const checklistSchema = new mongoose.Schema({
  task: String,
  owner: String,
  dueDate: Date,
  status: { type: String, enum: ['pending', 'done', 'waived'], default: 'pending' },
  evidence: String, // note describing the evidence (FR-EMP-04)
  evidenceDocument: { type: ObjectId }, // id of an entry in this employee's documents
  completedBy: String,
  completedAt: Date,
});

const salaryComponentSchema = new mongoose.Schema(
  { code: String, name: String, kind: { type: String, enum: ['earning', 'deduction'] }, amount: Number },
  { _id: false }
);

const employeeSchema = new mongoose.Schema(
  {
    employeeId: { type: String, required: true, unique: true, trim: true },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: String,
    emergencyContact: { name: String, phone: String },
    designation: String,
    grade: String,
    department: { type: ObjectId, ref: 'OrgUnit' },
    branch: { type: ObjectId, ref: 'OrgUnit' },
    manager: { type: ObjectId, ref: 'Employee' },
    shift: { type: ObjectId, ref: 'Shift' },
    employmentType: { type: String, enum: ['permanent', 'contract', 'intern'], default: 'permanent' },
    status: { type: String, enum: LIFECYCLE_STATES, default: 'preboarding' },
    joinDate: Date,
    probationEndDate: Date,
    contractEndDate: Date, // contract / fixed-term milestone (FR-NOT-04)
    // Sensitive: encrypted at rest (SEC-04), masked in responses (DATA-05).
    bank: { bankName: String, accountNumber: String },
    taxId: String,
    salary: {
      structure: String,
      currency: { type: String, default: 'USD' },
      components: [salaryComponentSchema],
      effectiveFrom: Date,
    },
    jobHistory: [jobHistorySchema],
    documents: [documentSchema],
    onboarding: [checklistSchema],
    separation: {
      type: { type: String, enum: ['resignation', 'termination', 'end_of_contract', 'retirement'] },
      noticeDate: Date,
      lastWorkingDay: Date,
      reason: String,
      clearance: [checklistSchema],
      finalSettlementStatus: { type: String, enum: ['not_started', 'initiated', 'approved', 'paid'] },
    },
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

employeeSchema.virtual('fullName').get(function fullName(this: { firstName: string; lastName: string }) {
  return `${this.firstName} ${this.lastName}`;
});
employeeSchema.index({ firstName: 'text', lastName: 'text', employeeId: 'text', designation: 'text' });
employeeSchema.index({ status: 1, department: 1, branch: 1 });

export type EmployeeRecord = InferSchemaType<typeof employeeSchema> & { _id: Types.ObjectId };
export type SalaryComponent = InferSchemaType<typeof salaryComponentSchema>;
export type ChecklistItem = InferSchemaType<typeof checklistSchema> & { _id: Types.ObjectId };
export type EmployeeDocument = InferSchemaType<typeof documentSchema> & { _id: Types.ObjectId };

export default mongoose.model('Employee', employeeSchema);
