// Role / permission matrix (FR-AUTH-04, FR-AUTH-10, SEC-03).
// Deny by default: a permission not listed here is granted to no one.

export const ROLES = {
  SYS_ADMIN: 'SYS_ADMIN',
  HR_ADMIN: 'HR_ADMIN',
  PAYROLL_OFFICER: 'PAYROLL_OFFICER',
  FINANCE_APPROVER: 'FINANCE_APPROVER',
  MANAGER: 'MANAGER',
  EMPLOYEE: 'EMPLOYEE',
  AUDITOR: 'AUDITOR',
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

export const ROLE_LABELS: Record<Role, string> = {
  SYS_ADMIN: 'System Administrator',
  HR_ADMIN: 'HR Administrator',
  PAYROLL_OFFICER: 'Payroll Officer',
  FINANCE_APPROVER: 'Finance Approver',
  MANAGER: 'Department Manager',
  EMPLOYEE: 'Employee',
  AUDITOR: 'Management / Auditor',
};

const { SYS_ADMIN, HR_ADMIN, PAYROLL_OFFICER, FINANCE_APPROVER, MANAGER, AUDITOR } = ROLES;
const ALL: Role[] = Object.values(ROLES);

const MATRIX = {
  'org.read': ALL,
  'org.write': [HR_ADMIN],

  'employee.read': [HR_ADMIN, SYS_ADMIN, PAYROLL_OFFICER, MANAGER, AUDITOR],
  'employee.write': [HR_ADMIN],
  'employee.import': [HR_ADMIN],
  // Bank, tax ID and salary fields (DATA-05). System admin has no salary access by default.
  'employee.sensitive': [HR_ADMIN, PAYROLL_OFFICER],

  'attendance.self': ALL,
  'attendance.read': [HR_ADMIN, MANAGER, AUDITOR, PAYROLL_OFFICER],
  'attendance.manage': [HR_ADMIN],

  'leave.self': ALL,
  'leave.read': [HR_ADMIN, MANAGER, AUDITOR],
  'leave.manage': [HR_ADMIN],

  'payroll.read': [PAYROLL_OFFICER, FINANCE_APPROVER],
  'payroll.prepare': [PAYROLL_OFFICER],
  'payroll.approve': [FINANCE_APPROVER],
  'payroll.export': [PAYROLL_OFFICER, FINANCE_APPROVER],

  'approval.act': [HR_ADMIN, MANAGER, FINANCE_APPROVER],

  'report.read': [HR_ADMIN, PAYROLL_OFFICER, FINANCE_APPROVER, AUDITOR, MANAGER],
  'report.payroll': [PAYROLL_OFFICER, FINANCE_APPROVER],

  'audit.read': [SYS_ADMIN, AUDITOR, HR_ADMIN],
  'admin.manage': [SYS_ADMIN],
  'admin.health': [SYS_ADMIN],

  'notification.template': [SYS_ADMIN, HR_ADMIN],

  // Release 2 modules
  'r2.read': [HR_ADMIN, MANAGER, SYS_ADMIN],
  'r2.manage': [HR_ADMIN],
} satisfies Record<string, Role[]>;

export type Permission = keyof typeof MATRIX;
export const PERMISSIONS: Record<Permission, Role[]> = MATRIX;

export const isRole = (r: string): r is Role => (ALL as string[]).includes(r);

export function hasPermission(roles: readonly string[] = [], permission: Permission): boolean {
  const allowed = PERMISSIONS[permission];
  if (!allowed) return false;
  return roles.some((r) => isRole(r) && allowed.includes(r));
}

export function permissionsFor(roles: readonly string[] = []): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => hasPermission(roles, p));
}

// Roles whose record scope covers the whole company.
export const COMPANY_SCOPE_ROLES: Role[] = [HR_ADMIN, SYS_ADMIN, AUDITOR, PAYROLL_OFFICER, FINANCE_APPROVER];
