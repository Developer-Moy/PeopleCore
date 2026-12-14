import mongoose from 'mongoose';

// Append-only audit trail (FR-AUD-01..03, NFR-AUD-01).
// Credentials and secrets must never be passed in before/after.
export const AUDIT_CATEGORIES = ['auth', 'org', 'employee', 'attendance', 'leave', 'payroll', 'approval', 'export', 'rbac', 'admin', 'access', 'r2'] as const;

const auditSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now, index: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    actorEmail: String,
    action: { type: String, required: true }, // e.g. employee.update, auth.login_failed
    category: { type: String, enum: AUDIT_CATEGORIES, required: true },
    entity: String,
    entityId: String,
    outcome: { type: String, enum: ['success', 'failure', 'denied'], default: 'success' },
    before: mongoose.Schema.Types.Mixed,
    after: mongoose.Schema.Types.Mixed,
    ip: String,
    note: String,
  },
  { versionKey: false }
);

const immutable = function immutable() {
  throw new Error('Audit records are immutable');
};
auditSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete'], immutable);

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export default mongoose.model('AuditLog', auditSchema);
