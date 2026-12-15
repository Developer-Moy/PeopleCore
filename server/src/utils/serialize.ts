import type { Types } from 'mongoose';
import { decrypt, mask } from './crypto.js';
import { hasPermission } from '../config/permissions.js';
import type { ChecklistItem, EmployeeDocument, EmployeeRecord, SalaryComponent } from '../models/Employee.js';

/** A reference field that may or may not have been populated. */
type MaybePopulated = Types.ObjectId | { _id: Types.ObjectId; [k: string]: unknown } | null | undefined;

interface NamedRef {
  _id: Types.ObjectId;
  name: string;
  code?: string;
}
interface PersonRef {
  _id: Types.ObjectId;
  firstName: string;
  lastName: string;
  employeeId?: string;
  designation?: string;
}
interface ShiftRef {
  _id: Types.ObjectId;
  name: string;
  start: string;
  end: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !('_bsontype' in v);

/** Employee as loaded from the database, with any references populated or not. */
export type EmployeeInput = Omit<EmployeeRecord, 'department' | 'branch' | 'manager' | 'shift' | 'jobHistory'> & {
  department?: MaybePopulated;
  branch?: MaybePopulated;
  manager?: MaybePopulated;
  shift?: MaybePopulated;
  jobHistory?: Array<Record<string, unknown> & { department?: MaybePopulated; branch?: MaybePopulated; effectiveFrom: Date }>;
};

export interface SerializedDocument {
  id: Types.ObjectId;
  name?: string | null;
  category?: string | null;
  verified?: boolean | null;
  verifiedBy?: string | null;
  expiresOn?: Date | null;
  size?: number | null;
  mimeType?: string | null;
  hasFile: boolean;
  uploadedAt?: Date;
}

/** API shape of an employee; detail fields are present only with `detail: true`. */
export interface SerializedEmployee {
  id: Types.ObjectId;
  employeeId: string;
  firstName: string;
  lastName: string;
  name: string;
  initials: string;
  email: string;
  designation?: string | null;
  grade?: string | null;
  department: unknown;
  branch: unknown;
  manager: unknown;
  status?: string | null;
  employmentType?: string | null;
  joinDate?: Date | null;
  documents?: SerializedDocument[];
  salary?: { structure?: string | null; currency?: string | null; components: SalaryComponent[]; monthlyGross: number };
  leaveBalances?: unknown[];
  [detail: string]: unknown;
}

/** Anything serializeEmployee accepts: a lean object or a hydrated document. */
export type SerializableEmployee = EmployeeInput | { toObject(options?: object): unknown };

export interface SerializeUser {
  roles: readonly string[];
  employee?: Types.ObjectId | null;
}

function ref(v: MaybePopulated) {
  if (isObj(v) && typeof v.name === 'string') {
    const n = v as unknown as NamedRef;
    return { id: n._id, name: n.name, code: n.code };
  }
  return v ? { id: v } : null;
}

function person(v: MaybePopulated) {
  if (!isObj(v) || typeof v.firstName !== 'string') return null;
  const p = v as unknown as PersonRef;
  return { id: p._id, name: `${p.firstName} ${p.lastName}`, employeeId: p.employeeId, designation: p.designation };
}

/**
 * Shape an employee for API output. Sensitive fields are masked for everyone and
 * salary is only included for permitted roles or the employee themself (DATA-05).
 */
export function serializeEmployee(emp: SerializableEmployee, user: SerializeUser, options?: { detail?: boolean }): SerializedEmployee;
export function serializeEmployee(emp: SerializableEmployee | null | undefined, user: SerializeUser, options?: { detail?: boolean }): SerializedEmployee | null;
export function serializeEmployee(emp: SerializableEmployee | null | undefined, user: SerializeUser, { detail = false } = {}): SerializedEmployee | null {
  if (!emp) return null;
  const e = ('toObject' in emp && typeof emp.toObject === 'function' ? emp.toObject({ virtuals: true }) : emp) as EmployeeInput;
  const isSelf = !!user.employee && String(user.employee) === String(e._id);
  const sensitive = hasPermission(user.roles, 'employee.sensitive');
  const documents: EmployeeDocument[] = e.documents || [];
  const docName = new Map(documents.map((d) => [String(d._id), d.name]));
  const checklistItem = (i: ChecklistItem) => ({
    _id: i._id,
    task: i.task,
    owner: i.owner,
    dueDate: i.dueDate,
    status: i.status,
    evidence: i.evidence,
    evidenceDocument: i.evidenceDocument ? { id: i.evidenceDocument, name: docName.get(String(i.evidenceDocument)) } : null,
    completedBy: i.completedBy,
    completedAt: i.completedAt,
  });

  const out: SerializedEmployee = {
    id: e._id,
    employeeId: e.employeeId,
    firstName: e.firstName,
    lastName: e.lastName,
    name: `${e.firstName} ${e.lastName}`,
    initials: `${e.firstName?.[0] ?? ''}${e.lastName?.[0] ?? ''}`,
    email: e.email,
    designation: e.designation,
    grade: e.grade,
    department: ref(e.department),
    branch: ref(e.branch),
    manager: person(e.manager),
    status: e.status,
    employmentType: e.employmentType,
    joinDate: e.joinDate,
  };
  if (!detail) return out;

  let account: string | null | undefined = null;
  let taxId: string | null | undefined = null;
  try {
    account = decrypt(e.bank?.accountNumber);
    taxId = decrypt(e.taxId);
  } catch {
    account = null;
  }
  const shift = isObj(e.shift) && typeof e.shift.name === 'string' ? (e.shift as unknown as ShiftRef) : null;
  Object.assign(out, {
    phone: e.phone,
    emergencyContact: e.emergencyContact,
    probationEndDate: e.probationEndDate,
    shift: shift ? { id: shift._id, name: shift.name, start: shift.start, end: shift.end } : null,
    bank: { bankName: e.bank?.bankName || null, accountMasked: mask(account) },
    taxIdMasked: mask(taxId),
    jobHistory: (e.jobHistory || [])
      .map((h) => ({ ...h, department: ref(h.department), branch: ref(h.branch) }))
      .sort((a, b) => new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime()),
    documents: documents.map((d) => ({
      id: d._id,
      name: d.name,
      category: d.category,
      verified: d.verified,
      verifiedBy: d.verifiedBy,
      expiresOn: d.expiresOn,
      size: d.size,
      mimeType: d.mimeType,
      hasFile: !!d.fileKey,
      uploadedAt: d.createdAt,
    })),
    onboarding: (e.onboarding || []).map((i) => checklistItem(i as ChecklistItem)),
    separation: e.separation ? { ...e.separation, clearance: (e.separation.clearance || []).map((i) => checklistItem(i as ChecklistItem)) } : null,
    contractEndDate: e.contractEndDate,
  });
  if (sensitive || isSelf) {
    const comps: SalaryComponent[] = e.salary?.components || [];
    out.salary = {
      structure: e.salary?.structure,
      currency: e.salary?.currency,
      components: comps,
      monthlyGross: comps.filter((c) => c.kind === 'earning').reduce((s, c) => s + (c.amount ?? 0), 0),
    };
  }
  return out;
}
