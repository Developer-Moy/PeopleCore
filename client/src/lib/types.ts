/** Shapes returned by the PeopleCore API. */

export type Id = string;

export interface SessionUser {
  id: Id;
  email: string;
  roles: string[];
  roleLabels: string[];
  permissions: string[];
  mfaEnabled?: boolean;
  employee: {
    id: Id;
    employeeId: string;
    name: string;
    initials: string;
    designation?: string;
    department?: string;
    branch?: string;
  } | null;
}

export interface Ref {
  id: Id;
  name?: string;
  code?: string;
}

export interface PersonRef {
  id: Id;
  name: string;
  employeeId?: string;
  designation?: string;
}

export interface SalaryComponent {
  code: string;
  name: string;
  kind: 'earning' | 'deduction';
  amount: number;
}

export interface EmployeeDocument {
  id: Id;
  name: string;
  category: string;
  verified: boolean;
  verifiedBy?: string;
  expiresOn?: string;
  size?: number;
  mimeType?: string;
  hasFile: boolean;
  uploadedAt?: string;
}

export interface ChecklistItem {
  _id: Id;
  task: string;
  owner?: string;
  dueDate?: string;
  status: 'pending' | 'done' | 'waived';
  evidence?: string;
  evidenceDocument: { id: Id; name?: string } | null;
  completedBy?: string;
  completedAt?: string;
}

export interface JobHistoryEntry {
  _id: Id;
  event: string;
  title?: string;
  designation?: string;
  grade?: string;
  department: Ref | null;
  branch: Ref | null;
  effectiveFrom: string;
  effectiveTo?: string;
  approvedBy?: string;
  note?: string;
}

export interface EmployeeSummary {
  id: Id;
  employeeId: string;
  firstName: string;
  lastName: string;
  name: string;
  initials: string;
  email: string;
  designation?: string;
  grade?: string;
  department: Ref | null;
  branch: Ref | null;
  manager: PersonRef | null;
  status: string;
  employmentType?: string;
  joinDate?: string;
}

export interface EmployeeDetail extends EmployeeSummary {
  phone?: string;
  emergencyContact?: { name?: string; phone?: string };
  probationEndDate?: string;
  contractEndDate?: string;
  shift: { id: Id; name: string; start: string; end: string } | null;
  bank: { bankName: string | null; accountMasked: string | null };
  taxIdMasked: string | null;
  jobHistory: JobHistoryEntry[];
  documents: EmployeeDocument[];
  onboarding: ChecklistItem[];
  separation: { type?: string; noticeDate?: string; lastWorkingDay?: string; reason?: string; finalSettlementStatus?: string; clearance: ChecklistItem[] } | null;
  salary?: { structure?: string; currency?: string; components: SalaryComponent[]; monthlyGross: number };
  leaveBalances: Array<{ type?: string; code?: string; available: number; used: number; pending: number }>;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pages: number;
}

export interface NotificationItem {
  _id: Id;
  title: string;
  body?: string;
  link?: string;
  read: boolean;
  createdAt: string;
}

export interface PreferenceRow {
  event: string;
  label: string;
  mandatory: boolean;
  inApp: boolean;
  email: boolean;
}

export interface ApprovalItem {
  id: Id;
  type: string;
  typeLabel: string;
  title: string;
  summary?: string;
  requester: { id: Id; name: string } | null;
  status: string;
  stepLabel: string | null;
  dueAt?: string;
  overdue: boolean;
  sensitive?: boolean;
  canAct: boolean;
  steps: Array<{ label?: string; status: string; decidedAt?: string; comment?: string }>;
  createdAt: string;
}

export interface Inbox {
  counts: { all: number; leave: number; attendance: number; profile: number; overdue: number };
  items: ApprovalItem[];
}

export type UnitType = 'branch' | 'department' | 'grade' | 'designation';

export interface OrgUnitRow {
  id: Id;
  type: UnitType;
  code: string;
  name: string;
  description?: string;
  timezone?: string;
  parent?: string;
  head: string | null;
  headcount: number;
}

export interface LetterTemplate {
  id: Id;
  code: string;
  name: string;
  version: number;
  subject: string;
  body: string;
  active: boolean;
  updatedBy?: string;
  updatedAt?: string;
  restricted: boolean;
}

export interface LetterTemplates {
  fields: Record<string, string>;
  templates: LetterTemplate[];
}

export interface Punch {
  at: string;
  direction: 'in' | 'out';
  source: string;
}

/** One day's attendance as the API returns it. */
export interface AttendanceRecordView {
  id: Id;
  date: string;
  employee: { id: Id; name: string; employeeId: string } | null;
  shift: { name: string; start: string; end: string; type?: string } | null;
  punches: Punch[];
  status: string;
  lateMinutes?: number;
  workedMinutes?: number;
  overtimeHours: number;
  overtimeStatus?: string;
  flags: string[];
}

/** Response of GET /attendance/me. */
export interface MyAttendanceData {
  today: {
    date: string;
    checkedIn: boolean;
    status: string;
    lastPunch: Punch | null;
    shift: { name: string; start: string; end: string } | null;
  } | null;
  recent: AttendanceRecordView[];
}

export interface LeaveTypeInfo {
  id: Id;
  code: string;
  name: string;
  paid?: boolean;
  allowHalfDay?: boolean;
  allowHourly?: boolean;
  docRequiredAfterDays?: number;
  carryForwardMax?: number;
}

export interface BalanceRow {
  leaveType: LeaveTypeInfo;
  entitled: number;
  used: number;
  pending: number;
  carriedForward: number;
  adjusted: number;
  available: number;
}
