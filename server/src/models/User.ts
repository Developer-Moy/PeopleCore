import mongoose, { type InferSchemaType, type Types } from 'mongoose';
import { ROLES } from '../config/permissions.js';

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, select: false },
    roles: { type: [String], enum: Object.values(ROLES), default: [ROLES.EMPLOYEE] },
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
    // pending = invited, awaiting activation (FR-AUTH-07)
    status: { type: String, enum: ['pending', 'active', 'suspended', 'deactivated'], default: 'pending' },
    failedLogins: { type: Number, default: 0 },
    lockUntil: Date,
    // Incremented to revoke every session of this user (FR-AUTH-06).
    tokenVersion: { type: Number, default: 0 },
    resetTokenHash: { type: String, select: false },
    resetTokenExpires: { type: Date, select: false },
    activationTokenHash: { type: String, select: false },
    // Per-event channel choices, e.g. { 'letter.issued': { email: false } } (FR-NOT-05).
    notificationPrefs: { type: mongoose.Schema.Types.Mixed, default: {} },
    mfaEnabled: { type: Boolean, default: false },
    lastLoginAt: Date,
  },
  { timestamps: true }
);


/** Per-event channel choices (FR-NOT-05). */
export type ChannelPrefs = Record<string, { inApp?: boolean; email?: boolean }>;

export type UserRecord = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };
/** The signed-in user attached to req.user (lean document, secrets not selected). */
export type SessionUser = UserRecord;

export const isLocked = (user: { lockUntil?: Date | null }) => !!user.lockUntil && user.lockUntil > new Date();

export default mongoose.model('User', userSchema);
