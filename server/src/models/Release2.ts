import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// Release 2 modules (FR-REC-01, FR-PER-01, FR-TRN-01, FR-AST-01).
// Not part of Release 1 acceptance.

const requisitionSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    department: { type: ObjectId, ref: 'OrgUnit' },
    headcount: { type: Number, default: 1 },
    status: { type: String, enum: ['draft', 'pending_approval', 'approved', 'closed'], default: 'pending_approval' },
    requestedBy: String,
  },
  { timestamps: true }
);
export const Requisition = mongoose.model('Requisition', requisitionSchema);

const candidateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    email: String,
    requisition: { type: ObjectId, ref: 'Requisition' },
    stage: { type: String, enum: ['screening', 'interview', 'offer', 'ready_to_convert', 'hired', 'rejected'], default: 'screening' },
    fitScore: Number,
    interviewAt: String,
    offerVersion: String,
    offerAcceptedOn: Date,
    feedback: [{ by: String, rating: Number, note: String, _id: false }],
    convertedEmployee: { type: ObjectId, ref: 'Employee' },
  },
  { timestamps: true }
);
export const Candidate = mongoose.model('Candidate', candidateSchema);

const appraisalCycleSchema = new mongoose.Schema(
  {
    name: String,
    year: Number,
    status: { type: String, enum: ['planning', 'self_assessment', 'manager_review', 'calibration', 'locked'], default: 'planning' },
    selfAssessmentPct: Number,
    managerReviewPct: Number,
    ratingScale: { type: String, default: '1–5' },
    completedReviews: Number,
  },
  { timestamps: true }
);
export const AppraisalCycle = mongoose.model('AppraisalCycle', appraisalCycleSchema);

const courseSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    mandatory: { type: Boolean, default: false },
    scheduledAt: Date,
    status: { type: String, enum: ['scheduled', 'in_progress', 'completed', 'cancelled'], default: 'scheduled' },
    enrollments: [{ employee: { type: ObjectId, ref: 'Employee' }, attended: Boolean, completed: Boolean, _id: false }],
    targetCount: Number,
  },
  { timestamps: true }
);
export const Course = mongoose.model('Course', courseSchema);

const assetSchema = new mongoose.Schema(
  {
    tag: { type: String, required: true, unique: true },
    item: { type: String, required: true },
    category: { type: String, enum: ['laptop', 'monitor', 'access_card', 'phone', 'other'], default: 'other' },
    serial: String,
    assignedTo: { type: ObjectId, ref: 'Employee' },
    location: String,
    status: { type: String, enum: ['in_stock', 'assigned', 'return_pending', 'maintenance', 'retired'], default: 'in_stock' },
    history: [{ at: Date, action: String, employee: { type: ObjectId, ref: 'Employee' }, note: String, _id: false }],
  },
  { timestamps: true }
);
export const Asset = mongoose.model('Asset', assetSchema);
