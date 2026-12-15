import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// Status values from 02-CODE-STRUCTURE-AND-API.md (Section 3).
export const APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'returned',
  'escalated',
] as const;

export const NOTIFICATION_EMAIL_STATUSES = [
  'queued',
  'sent',
  'failed',
  'skipped',
] as const;

export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
export type NotificationEmailStatus = (typeof NOTIFICATION_EMAIL_STATUSES)[number];

const approvalStepSchema = new mongoose.Schema(
  {
    label: String,
    approver: { type: ObjectId, ref: 'Employee' },
    approverRole: String,
    status: {
      type: String,
      enum: APPROVAL_STATUSES,
      default: 'pending',
    },
    decidedBy: { type: ObjectId, ref: 'User' },
    decidedAt: Date,
    comment: String,
    dueAt: Date,
  },
  { _id: false }
);

const approvalHistorySchema = new mongoose.Schema(
  {
    actor: { type: ObjectId, ref: 'User' },
    actorEmail: String,
    action: { type: String, required: true },
    comment: String,
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const approvalRequestSchema = new mongoose.Schema(
  {
    type: { type: String, required: true },
    title: { type: String, required: true },
    summary: String,
    requester: { type: ObjectId, ref: 'Employee' },
    requestedBy: { type: ObjectId, ref: 'User' },
    ref: {
      model: String,
      id: ObjectId,
    },
    payload: mongoose.Schema.Types.Mixed,
    sensitive: { type: Boolean, default: false },
    status: {
      type: String,
      enum: APPROVAL_STATUSES,
      default: 'pending',
    },
    currentStep: { type: Number, default: 0 },
    steps: { type: [approvalStepSchema], default: [] },
    history: { type: [approvalHistorySchema], default: [] },
    dueAt: Date,
  },
  { timestamps: true }
);

// Speeds up pending approval inbox queries ordered oldest-first.
approvalRequestSchema.index({ status: 1, createdAt: 1 });

// Supports scoped approval reports and requester status lookups.
approvalRequestSchema.index({ requester: 1, status: 1 });

// Lets modules look up the approval linked to a leave, attendance, or payroll record.
approvalRequestSchema.index({ 'ref.model': 1, 'ref.id': 1 });

export const ApprovalRequest = mongoose.model('ApprovalRequest', approvalRequestSchema);

const delegationSchema = new mongoose.Schema(
  {
    fromUserId: { type: ObjectId, ref: 'User', required: true },
    toUserId: { type: ObjectId, ref: 'User', required: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    types: { type: [String], default: [] },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

// Quickly finds active delegations when loading a stand-in approver's inbox.
delegationSchema.index({ toUserId: 1, active: 1, startDate: 1, endDate: 1 });

export const Delegation = mongoose.model('Delegation', delegationSchema);

const notificationSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    event: { type: String, required: true },
    title: { type: String, required: true },
    body: String,
    link: String,
    key: String,
    read: { type: Boolean, default: false },
    readAt: Date,
    channel: {
      type: String,
      enum: ['in_app', 'email', 'both'],
      default: 'both',
    },
    email: {
      status: {
        type: String,
        enum: NOTIFICATION_EMAIL_STATUSES,
        default: 'queued',
      },
      attempts: { type: Number, default: 0 },
      lastError: String,
      sentAt: Date,
    },
  },
  { timestamps: true }
);

// Powers the top-bar notification bell list and unread counter per user.
notificationSchema.index({ user: 1, read: 1, createdAt: -1 });

// Lets the background email worker fetch queued rows in FIFO order.
notificationSchema.index({ 'email.status': 1, createdAt: 1 });

export const Notification = mongoose.model('Notification', notificationSchema);

const notificationTemplateSchema = new mongoose.Schema(
  {
    event: { type: String, required: true, trim: true },
    version: { type: Number, default: 1 },
    subject: { type: String, required: true },
    body: { type: String, required: true },
    channel: {
      type: String,
      enum: ['in_app', 'email', 'both'],
      default: 'both',
    },
    mandatory: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
    updatedBy: String,
  },
  { timestamps: true }
);

// Prevents duplicate version numbers for the same notification template (FR-NOT-03).
notificationTemplateSchema.index({ event: 1, version: 1 }, { unique: true });

export const NotificationTemplate = mongoose.model(
  'NotificationTemplate',
  notificationTemplateSchema
);

const announcementSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    body: { type: String, required: true },
    requiresAck: { type: Boolean, default: false },
    ackDeadline: Date,
    publishedBy: String,
    acknowledgedBy: [{ type: ObjectId, ref: 'User' }],
  },
  { timestamps: true }
);

// Fetches the latest company announcement for the dashboard.
announcementSchema.index({ createdAt: -1 });

export const Announcement = mongoose.model('Announcement', announcementSchema);
