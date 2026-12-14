import mongoose from 'mongoose';

// Branches/locations, departments, grades and designations (FR-ORG-01).
const orgUnitSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['branch', 'department', 'grade', 'designation'], required: true },
    code: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: String,
    parent: { type: mongoose.Schema.Types.ObjectId, ref: 'OrgUnit' },
    head: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee' },
    timezone: String,
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
orgUnitSchema.index({ type: 1, code: 1 }, { unique: true });

export const OrgUnit = mongoose.model('OrgUnit', orgUnitSchema);

// Company-wide policy values (FR-ORG-04, FR-ADM-01). Versioned when they affect calculations.
const settingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    value: mongoose.Schema.Types.Mixed,
    version: { type: String, default: 'v1' },
    effectiveFrom: Date,
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);
export const Setting = mongoose.model('Setting', settingSchema);

export const DEFAULT_SETTINGS: {
  company: { name: string; timezone: string; utcOffset: string; currency: string; fiscalYear: string; dateFormat: string };
  workweek: { weekendDays: number[] };
  attendance: { graceMinutes: number; halfDayAfterMinutes: number; overtimeMultiplier: number };
  payroll: { version: string; hourlyDivisor: number; pfRateOfBasic: number; cutoffDay: number };
  security: { maxFailedLogins: number; lockMinutes: number; sessionIdleMinutes: number; resetTokenMinutes: number };
} = {
  company: { name: 'DataPollex', timezone: 'Asia/Dhaka', utcOffset: '+06:00', currency: 'USD', fiscalYear: 'Jan–Dec', dateFormat: 'DD MMM YYYY' },
  // 0 = Sunday ... 6 = Saturday. Draft values pending DataPollex approval (OD-05).
  workweek: { weekendDays: [5, 6] },
  attendance: { graceMinutes: 15, halfDayAfterMinutes: 240, overtimeMultiplier: 1.5 },
  // Placeholder payroll rules; jurisdiction-confirmed rules required (FR-PAY-07, OD-01).
  payroll: { version: 'v2026.2', hourlyDivisor: 208, pfRateOfBasic: 0, cutoffDay: 25 },
  security: { maxFailedLogins: 5, lockMinutes: 15, sessionIdleMinutes: 30, resetTokenMinutes: 30 },
};

export type Settings = typeof DEFAULT_SETTINGS;
export type SettingKey = keyof Settings;

export async function getSetting<K extends SettingKey>(key: K): Promise<Settings[K]> {
  const doc = await Setting.findOne({ key }).lean();
  return { ...DEFAULT_SETTINGS[key], ...((doc?.value as Partial<Settings[K]>) || {}) };
}
