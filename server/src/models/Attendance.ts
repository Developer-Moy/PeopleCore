import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// Shift definitions (FR-ATT-03). Times are HH:mm in company timezone.
const shiftSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    type: { type: String, enum: ['fixed', 'flexible', 'rotating', 'split', 'overnight'], default: 'fixed' },
    start: { type: String, required: true },
    end: { type: String, required: true },
    graceMinutes: { type: Number, default: 15 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
export const Shift = mongoose.model('Shift', shiftSchema);

const punchSchema = new mongoose.Schema(
  {
    at: { type: Date, required: true }, // trusted server timestamp (FR-ATT-01)
    direction: { type: String, enum: ['in', 'out'], required: true },
    source: { type: String, enum: ['web', 'biometric', 'correction', 'import'], required: true },
    deviceId: String,
    ip: String,
    externalId: String, // used to deduplicate biometric imports (FR-ATT-05)
  },
  { _id: false }
);

export const ATTENDANCE_STATUSES = ['present', 'absent', 'late', 'half_day', 'on_leave', 'holiday', 'weekend', 'exception'];

const attendanceSchema = new mongoose.Schema(
  {
    employee: { type: ObjectId, ref: 'Employee', required: true },
    date: { type: String, required: true }, // YYYY-MM-DD in company timezone
    shift: { type: ObjectId, ref: 'Shift' },
    punches: [punchSchema],
    status: { type: String, enum: ATTENDANCE_STATUSES, default: 'absent' },
    lateMinutes: { type: Number, default: 0 },
    workedMinutes: { type: Number, default: 0 },
    overtimeHours: { type: Number, default: 0 },
    // Only approved overtime transfers to payroll (FR-ATT-07).
    overtimeStatus: { type: String, enum: ['none', 'pending', 'approved', 'rejected'], default: 'none' },
    flags: [String],
  },
  { timestamps: true }
);
attendanceSchema.index({ employee: 1, date: 1 }, { unique: true });
attendanceSchema.index({ date: 1, status: 1 });

export const AttendanceRecord = mongoose.model('AttendanceRecord', attendanceSchema);
