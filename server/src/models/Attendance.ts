import mongoose from 'mongoose';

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
