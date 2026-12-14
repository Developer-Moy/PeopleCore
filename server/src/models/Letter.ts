import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Versioned employee letter templates (FR-EMP-12). Editing creates a new version;
 * issued letters keep the exact version and rendered text they were produced from.
 * Placeholders use {{name}} syntax; see LETTER_FIELDS in services/letters.js.
 */
const letterTemplateSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, uppercase: true, trim: true },
    name: { type: String, required: true },
    version: { type: Number, default: 1 },
    subject: { type: String, required: true },
    body: { type: String, required: true },
    active: { type: Boolean, default: true },
    updatedBy: String,
  },
  { timestamps: true }
);
letterTemplateSchema.index({ code: 1, version: 1 }, { unique: true });
export const LetterTemplate = mongoose.model('LetterTemplate', letterTemplateSchema);

/** Issuance log: who issued which letter, from which template version, for whom. */
const letterSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    employee: { type: ObjectId, ref: 'Employee', required: true },
    template: { type: ObjectId, ref: 'LetterTemplate', required: true },
    templateCode: String,
    templateVersion: Number,
    subject: String,
    body: String, // rendered text snapshot
    purpose: String,
    issuedBy: { type: ObjectId, ref: 'User' },
    issuedByEmail: String,
  },
  { timestamps: true }
);
letterSchema.index({ employee: 1, createdAt: -1 });
export const Letter = mongoose.model('Letter', letterSchema);
