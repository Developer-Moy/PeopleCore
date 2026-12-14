export type Id = string;

export type UnitType = 'branch' | 'department' | 'grade' | 'designation';

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pages: number;
}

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
    designation?: string | null;
    department?: string;
    branch?: string;
  } | null;
}

export interface EmployeeSummary {
  id: Id;
  employeeId: string;
  name: string;
  email?: string;
  designation?: string;
  department?: string;
  branch?: string;
  status?: string;
}

export interface EmployeeDocument {
  id: Id;
  name: string;
  category: string;
  expiresOn?: string;
  verified: boolean;
  verifiedBy?: string;
  uploadedAt?: string;
  size?: number;
  hasFile: boolean;
}

export interface ChecklistItem {
  _id: Id;
  task: string;
  owner: string;
  dueDate?: string;
  status: 'pending' | 'done' | 'waived';
  completedBy?: string;
  evidence?: string;
  evidenceDocument?: Pick<EmployeeDocument, 'id' | 'name'> | null;
}

export interface EmployeeDetail extends EmployeeSummary {
  name: string;
  documents: EmployeeDocument[];
}

export interface LetterTemplate {
  id: string;
  name: string;
  version: number;
  restricted?: boolean;
  subject: string;
  body: string;
}

export interface LetterTemplates {
  fields: string[];
  templates: LetterTemplate[];
}

export interface BalanceRow {
  leaveType: {
    id: Id;
    code: string;
    name: string;
    carryForwardMax?: number;
    docRequiredAfterDays?: number;
    allowHalfDay?: boolean;
    allowHourly?: boolean;
  };
  entitled: number;
  used: number;
  pending: number;
  carried?: number;
  available: number;
}

export interface AttendanceRecordView {
  id: Id;
  date: string;
  employee?: { id: Id; name: string };
  shift?: { name: string; start: string; end: string } | null;
  punches: Array<{ at: string; direction: 'in' | 'out'; source: string }>;
  flags: string[];
  status: string;
  overtimeHours: number;
  overtimeStatus: string;
}

export interface MyAttendanceData {
  today?: {
    checkedIn: boolean;
    shift?: { name: string } | null;
  };
  recent: AttendanceRecordView[];
}

export interface OrgUnitRow {
  id: Id;
  type: UnitType;
  code: string;
  name: string;
  description?: string;
  timezone?: string;
  parent?: string;
  head?: string | null;
  headcount: number;
}

export interface Inbox {
  counts?: { all: number; [key: string]: number };
}

export interface NotificationItem {
  _id: Id;
  title: string;
  body?: string;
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
