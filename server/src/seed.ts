/**
 * Development seed data based on the PeopleCore Figma screens.
 * Run directly with `npm run seed` (requires MONGO_URI), or on server start with SEED_ON_START=true.
 *
 * All seeded accounts share the password in SEED_PASSWORD (see .env.example).
 */
import 'dotenv/config';
import argon2 from 'argon2';
import type { Types } from 'mongoose';
import type { Role } from './config/permissions.js';
import { fileURLToPath } from 'node:url';
import User from './models/User.js';
import Employee from './models/Employee.js';
import { OrgUnit, Setting, DEFAULT_SETTINGS } from './models/Org.js';
import { Shift, AttendanceRecord } from './models/Attendance.js';
import { LeaveType, LeaveBalance, LeaveRequest, Holiday } from './models/Leave.js';
import { PayrollRun, Loan } from './models/Payroll.js';
import { ApprovalRequest, Announcement, NotificationTemplate, Notification } from './models/Workflow.js';
import { Requisition, Candidate, AppraisalCycle, Course, Asset } from './models/Release2.js';
import AuditLog from './models/AuditLog.js';
import { encrypt } from './utils/crypto.js';
import { companyDate } from './utils/dates.js';
import { LetterTemplate } from './models/Letter.js';
import { calculateRun } from './services/payroll.js';
import { recompute } from './services/attendance.js';

const OFFSET = '+06:00';
type OrgUnitDoc = InstanceType<typeof OrgUnit>;
type EmployeeDoc = InstanceType<typeof Employee>;

const at = (date: string, time: string): Date => new Date(`${date}T${time}:00${OFFSET}`);
const d = (s: string): Date => new Date(`${s}T00:00:00Z`);
const addDays = (date: string, n: number): string => {
  const x = new Date(`${date}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

/** Starting letter templates (FR-EMP-12); wording is a draft for HR/legal review. */
export async function seedLetterTemplates() {
  const templates = [
    {
      code: 'EMPLOYMENT_VERIFICATION',
      name: 'Employment Verification Letter',
      subject: 'Employment Verification: {{name}}',
      body: 'To whom it may concern,\n\nThis is to certify that {{name}} (Employee ID {{employeeId}}) has been employed with {{company}} since {{joinDate}} and currently holds the position of {{designation}} in the {{department}} department, based at {{branch}}. Employment type: {{employmentType}}.\n\nThis letter is issued on request for the purpose of: {{purpose}}.\n\nSincerely,\n{{issuerName}}\nHuman Resources, {{company}}\n{{today}}',
    },
    {
      code: 'SALARY_CERTIFICATE',
      name: 'Salary Certificate',
      subject: 'Salary Certificate: {{name}}',
      body: 'To whom it may concern,\n\nThis is to certify that {{name}} (Employee ID {{employeeId}}), {{designation}}, is employed with {{company}} and receives a monthly gross salary of {{currency}} {{monthlyGross}}.\n\nThis certificate is issued on request for the purpose of: {{purpose}}. It does not constitute a guarantee of continued employment.\n\nSincerely,\n{{issuerName}}\nHuman Resources, {{company}}\n{{today}}',
    },
    {
      code: 'EXPERIENCE_LETTER',
      name: 'Experience Letter',
      subject: 'Experience Letter: {{name}}',
      body: 'To whom it may concern,\n\nThis is to confirm that {{name}} (Employee ID {{employeeId}}) worked with {{company}} from {{joinDate}} to {{lastWorkingDay}}, most recently as {{designation}} in the {{department}} department.\n\nWe wish them every success in the future.\n\nSincerely,\n{{issuerName}}\nHuman Resources, {{company}}\n{{today}}',
    },
  ];
  for (const t of templates) if (!(await LetterTemplate.exists({ code: t.code }))) await LetterTemplate.create({ ...t, version: 1, updatedBy: 'seed' });
}

export async function seed() {
  const password = process.env.SEED_PASSWORD || 'PeopleCore#2026';
  console.log('[seed] seeding development data...');

  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) await Setting.create({ key, value, version: key === 'payroll' ? DEFAULT_SETTINGS.payroll.version : 'v1' });

  // --- Organization ---------------------------------------------------------
  const branchDefs = [
    ['DHK', 'Dhaka HQ', 'Corporate headquarters'],
    ['CTG', 'Chattogram', 'Regional office'],
    ['SGP', 'Singapore Hub', 'APAC delivery hub'],
    ['SYL', 'Sylhet', 'Support centre'],
    ['KHL', 'Khulna', 'Operations site'],
  ];
  const branches: Record<string, OrgUnitDoc> = {};
  for (const [code, name, description] of branchDefs) branches[code] = await OrgUnit.create({ type: 'branch', code, name, description, timezone: code === 'SGP' ? 'Asia/Singapore' : 'Asia/Dhaka' });

  const deptDefs = [
    ['EXE', 'Executive Office'], ['HR', 'People Operations'], ['ENG', 'Engineering'], ['FIN', 'Finance'], ['DATA', 'Data & Analytics'], ['PRD', 'Product Design'],
    ['PLT', 'Platform'], ['QA', 'Quality Assurance'], ['OPS', 'DevOps'], ['PAY', 'Payroll'], ['TRS', 'Treasury'], ['AUD', 'Internal Audit'],
  ];
  const depts: Record<string, OrgUnitDoc> = {};
  for (const [code, name] of deptDefs) depts[code] = await OrgUnit.create({ type: 'department', code, name });

  const gradeCodes = [...Array.from({ length: 10 }, (_, i) => `G-${String(i + 1).padStart(2, '0')}`), ...Array.from({ length: 8 }, (_, i) => `L${i + 1}`), ...Array.from({ length: 5 }, (_, i) => `M${i + 1}`), ...Array.from({ length: 5 }, (_, i) => `E${i + 1}`)];
  for (const code of gradeCodes) await OrgUnit.create({ type: 'grade', code, name: `Grade ${code}` });

  // --- Shifts ---------------------------------------------------------------
  const general = await Shift.create({ code: 'GEN', name: 'Fixed General', type: 'fixed', start: '09:00', end: '18:00', graceMinutes: 15 });
  const flexible = await Shift.create({ code: 'FLEX', name: 'Flexible Core', type: 'flexible', start: '10:00', end: '16:00', graceMinutes: 0 });
  const night = await Shift.create({ code: 'NIGHT', name: 'Overnight Ops', type: 'overnight', start: '22:00', end: '07:00', graceMinutes: 15 });

  // --- Employees ------------------------------------------------------------
  const sal = (structure: string, basicHousing: number, transport: number, taxPf: number) => ({
    structure,
    currency: 'USD',
    effectiveFrom: d('2026-01-01'),
    components: [
      { code: 'BASIC', name: 'Basic + Housing', kind: 'earning', amount: basicHousing },
      { code: 'TRANSPORT', name: 'Transport Allowance', kind: 'earning', amount: transport },
      { code: 'TAXPF', name: 'Income Tax + PF', kind: 'deduction', amount: taxPf },
    ],
  });
  const bank = (name: string, acct: string) => ({ bankName: name, accountNumber: encrypt(acct) });

  const mk = (data: Record<string, unknown>): Promise<EmployeeDoc> => Employee.create({ employmentType: 'permanent', shift: general._id, ...data });

  const zayed = await mk({
    employeeId: 'DP-EMP-0001', firstName: 'Zayed', lastName: 'Chowdhury', email: 'zayed.chowdhury@datapollex.com', phone: '+880 1711-000001',
    designation: 'Chief Executive Officer', grade: 'E5', department: depts.EXE._id, branch: branches.DHK._id, status: 'active', joinDate: d('2018-01-01'),
    bank: bank('BRAC Bank', '1501200000001'), taxId: encrypt('100000000001'), salary: sal('Exec-E5-v2', 9000, 600, 1500),
    jobHistory: [{ event: 'hire', title: 'Chief Executive Officer', designation: 'Chief Executive Officer', grade: 'E5', department: depts.EXE._id, branch: branches.DHK._id, effectiveFrom: d('2018-01-01'), approvedBy: 'Board' }],
  });
  const nadia = await mk({
    employeeId: 'DP-EMP-0002', firstName: 'Nadia', lastName: 'Rahman', email: 'nadia.rahman@datapollex.com', phone: '+880 1711-002233',
    designation: 'Head of HR', grade: 'M4', department: depts.HR._id, branch: branches.DHK._id, manager: zayed._id, status: 'active', joinDate: d('2019-03-01'),
    bank: bank('City Bank', '2201300000042'), taxId: encrypt('100000000042'), salary: sal('Mgmt-M4-v2', 4800, 400, 650),
    jobHistory: [{ event: 'hire', title: 'Head of HR', designation: 'Head of HR', grade: 'M4', department: depts.HR._id, branch: branches.DHK._id, manager: zayed._id, effectiveFrom: d('2019-03-01'), approvedBy: 'CEO' }],
  });
  const meera = await mk({
    employeeId: 'DP-EMP-0003', firstName: 'Meera', lastName: 'Sen', email: 'meera.sen@datapollex.com', phone: '+880 1711-003344',
    designation: 'Finance Controller', grade: 'M4', department: depts.FIN._id, branch: branches.DHK._id, manager: zayed._id, status: 'active', joinDate: d('2019-06-15'),
    bank: bank('Standard Chartered', '3301400000077'), taxId: encrypt('100000000077'), salary: sal('Mgmt-M4-v2', 4800, 400, 650),
    jobHistory: [{ event: 'hire', title: 'Finance Controller', designation: 'Finance Controller', grade: 'M4', department: depts.FIN._id, branch: branches.DHK._id, manager: zayed._id, effectiveFrom: d('2019-06-15'), approvedBy: 'CEO' }],
  });
  const tariq = await mk({
    employeeId: 'DP-EMP-0108', firstName: 'Tariq', lastName: 'Hassan', email: 'tariq.hassan@datapollex.com', phone: '+880 1711-004821',
    emergencyContact: { name: 'Sabrina Hassan', phone: '+880 1711-009210' },
    designation: 'VP Engineering', grade: 'G-08', department: depts.ENG._id, branch: branches.DHK._id, manager: zayed._id, status: 'active', joinDate: d('2022-03-14'),
    bank: bank('BRAC Bank', '1501200004829'), taxId: encrypt('100000009912'), salary: sal('Exec-G08-v3', 5200, 400, 750),
    jobHistory: [
      { event: 'hire', title: 'Senior Lead Engineer (Probation)', designation: 'Senior Lead Engineer', grade: 'G-06', department: depts.ENG._id, branch: branches.DHK._id, manager: zayed._id, effectiveFrom: d('2022-03-14'), effectiveTo: d('2022-09-13'), approvedBy: 'HR Admin' },
      { event: 'confirmation', title: 'Confirmation & Engineering Manager', designation: 'Engineering Manager', grade: 'G-07', department: depts.ENG._id, branch: branches.DHK._id, manager: zayed._id, effectiveFrom: d('2022-09-14'), effectiveTo: d('2025-06-30'), approvedBy: 'HR Admin' },
      { event: 'promotion', title: 'Promotion — VP Engineering', designation: 'VP Engineering', grade: 'G-08', department: depts.ENG._id, branch: branches.DHK._id, manager: zayed._id, salaryStructure: 'Exec-G08-v3', effectiveFrom: d('2025-07-01'), approvedBy: 'CEO & HR Admin' },
    ],
    documents: [
      { name: 'National ID', category: 'identity', verified: true },
      { name: 'Passport', category: 'identity', verified: true, expiresOn: d('2027-01-20') },
      { name: 'Employment Contract', category: 'contract', verified: true },
      { name: 'TIN Certificate', category: 'tax', verified: true },
      { name: 'Promotion Letter 2025', category: 'letter', verified: true },
      { name: 'Degree Certificate', category: 'certificate', verified: true },
    ],
  });
  const farah = await mk({
    employeeId: 'DP-EMP-0419', firstName: 'Farah', lastName: 'Chowdhury', email: 'farah.chowdhury@datapollex.com', phone: '+65 8123 4567',
    designation: 'Senior Data Analyst', grade: 'L5', department: depts.DATA._id, branch: branches.SGP._id, manager: tariq._id, status: 'probation',
    joinDate: d('2026-09-01'), probationEndDate: d('2027-02-28'), shift: flexible._id, taxId: encrypt('200000000419'), salary: sal('Prof-L5-v1', 2900, 300, 320),
    jobHistory: [{ event: 'hire', title: 'Senior Data Analyst', designation: 'Senior Data Analyst', grade: 'L5', department: depts.DATA._id, branch: branches.SGP._id, manager: tariq._id, effectiveFrom: d('2026-09-01'), approvedBy: 'HR Admin' }],
    onboarding: [
      { task: 'Collect NID / passport and signed contract', owner: 'HR', status: 'done' },
      { task: 'Provision laptop and access card', owner: 'IT', status: 'done' },
      { task: 'Payroll and bank details verified', owner: 'Payroll', status: 'pending' },
      { task: 'Induction session completed', owner: 'Manager', status: 'done' },
    ],
  });
  const samira = await mk({
    employeeId: 'DP-EMP-0483', firstName: 'Samira', lastName: 'Malik', email: 'samira.malik@datapollex.com', designation: 'Product Designer', grade: 'L4',
    department: depts.PRD._id, branch: branches.DHK._id, manager: tariq._id, status: 'preboarding', joinDate: d('2027-01-01'), salary: sal('Prof-L4-v1', 2400, 250, 260),
    jobHistory: [{ event: 'hire', title: 'Product Designer', designation: 'Product Designer', grade: 'L4', department: depts.PRD._id, branch: branches.DHK._id, manager: tariq._id, effectiveFrom: d('2027-01-01'), approvedBy: 'HR Admin' }],
    onboarding: [
      { task: 'Collect NID / passport and signed contract', owner: 'HR', status: 'done' },
      { task: 'Provision laptop and access card', owner: 'IT', status: 'pending' },
      { task: 'Payroll and bank details verified', owner: 'Payroll', status: 'pending' },
      { task: 'Induction session completed', owner: 'Manager', status: 'pending' },
    ],
  });
  const rafiul = await mk({
    employeeId: 'DP-EMP-0291', firstName: 'Rafiul', lastName: 'Islam', email: 'rafiul.islam@datapollex.com', designation: 'Payroll Specialist', grade: 'L3',
    department: depts.FIN._id, branch: branches.CTG._id, manager: meera._id, status: 'notice', joinDate: d('2023-04-02'),
    bank: bank('Dutch-Bangla Bank', '4401500000291'), taxId: encrypt('300000000291'), salary: sal('Prof-L3-v1', 1800, 200, 180),
    separation: { type: 'resignation', noticeDate: d('2026-12-01'), lastWorkingDay: d('2026-12-31'), reason: 'Relocation', finalSettlementStatus: 'not_started', clearance: [{ task: 'Return laptop, access card and assets', owner: 'IT' }, { task: 'Knowledge handover signed off', owner: 'Manager' }, { task: 'Final settlement calculated', owner: 'Payroll' }] },
    jobHistory: [{ event: 'hire', title: 'Payroll Specialist', designation: 'Payroll Specialist', grade: 'L3', department: depts.FIN._id, branch: branches.CTG._id, manager: meera._id, effectiveFrom: d('2023-04-02'), approvedBy: 'HR Admin' }],
  });
  const imran = await mk({
    employeeId: 'DP-EMP-0350', firstName: 'Imran', lastName: 'Kabir', email: 'imran.kabir@datapollex.com', designation: 'Site Reliability Engineer', grade: 'L4',
    department: depts.OPS._id, branch: branches.DHK._id, manager: tariq._id, status: 'active', joinDate: d('2024-02-11'), shift: night._id,
    bank: bank('Eastern Bank', '5501600000350'), taxId: encrypt('400000000350'), salary: sal('Prof-L4-v1', 2000, 200, 210),
    jobHistory: [{ event: 'hire', title: 'Site Reliability Engineer', designation: 'Site Reliability Engineer', grade: 'L4', department: depts.OPS._id, branch: branches.DHK._id, manager: tariq._id, effectiveFrom: d('2024-02-11'), approvedBy: 'HR Admin' }],
  });

  // Generated workforce so lists, counts and payroll have realistic volume.
  const first = ['Arif', 'Sadia', 'Rakib', 'Tanvir', 'Nabila', 'Fahim', 'Lamia', 'Sabbir', 'Mitu', 'Omar', 'Priya', 'Kamal', 'Ritu', 'Hasan', 'Shirin', 'Jamil', 'Anika', 'Rezaul', 'Tania', 'Mahin'];
  const last = ['Ahmed', 'Karim', 'Hossain', 'Sultana', 'Das', 'Uddin', 'Begum', 'Roy', 'Akter', 'Siddique'];
  const pools: Array<[string, string, string, EmployeeDoc]> = [
    ['ENG', 'Software Engineer', 'L3', tariq], ['PLT', 'Platform Engineer', 'L4', tariq], ['QA', 'QA Engineer', 'L2', tariq], ['DATA', 'Data Analyst', 'L3', tariq],
    ['HR', 'HR Executive', 'L2', nadia], ['PAY', 'Payroll Associate', 'L2', meera], ['FIN', 'Accountant', 'L3', meera], ['AUD', 'Internal Auditor', 'L3', meera], ['TRS', 'Treasury Analyst', 'L3', meera],
  ];
  const branchCycle = ['DHK', 'DHK', 'DHK', 'CTG', 'SGP', 'SYL', 'KHL'];
  const generated: EmployeeDoc[] = [];
  for (let i = 0; i < 40; i += 1) {
    const [dept, title, grade, mgr] = pools[i % pools.length];
    const fn = first[i % first.length];
    const ln = last[(i * 3) % last.length];
    const id = 500 + i;
    const status = i % 13 === 0 ? 'probation' : 'active';
    const basic = 1400 + (i % 7) * 150;
    generated.push(
      await mk({
        employeeId: `DP-EMP-0${id}`, firstName: fn, lastName: ln, email: `${fn}.${ln}.${id}@datapollex.com`.toLowerCase(), designation: title, grade,
        department: depts[dept]._id, branch: branches[branchCycle[i % branchCycle.length]]._id, manager: mgr._id, status,
        joinDate: d(`202${3 + (i % 4)}-${String((i % 12) + 1).padStart(2, '0')}-0${(i % 9) + 1}`), probationEndDate: status === 'probation' ? d('2027-01-15') : undefined,
        ...(i % 10 === 4 && { employmentType: 'contract', contractEndDate: d(i < 20 ? '2027-01-05' : '2027-06-30') }),
        bank: bank('BRAC Bank', `15012000${String(id).padStart(5, '0')}`), salary: sal(`Prof-${grade}-v1`, basic, 150, Math.round(basic * 0.09)),
        jobHistory: [{ event: 'hire', title, designation: title, grade, department: depts[dept]._id, branch: branches[branchCycle[i % branchCycle.length]]._id, manager: mgr._id, effectiveFrom: d('2023-01-01'), approvedBy: 'HR Admin' }],
      })
    );
  }

  // Department heads for the org chart.
  await OrgUnit.updateOne({ _id: depts.HR._id }, { head: nadia._id });
  await OrgUnit.updateOne({ _id: depts.ENG._id }, { head: tariq._id });
  await OrgUnit.updateOne({ _id: depts.FIN._id }, { head: meera._id });
  await OrgUnit.updateOne({ _id: depts.EXE._id }, { head: zayed._id });

  // --- Users ----------------------------------------------------------------
  const hash = await argon2.hash(password, { type: argon2.argon2id });
  const user = (email: string, roles: Role[], employee?: Types.ObjectId) => User.create({ email, roles, employee, status: 'active', passwordHash: hash });
  const nadiaUser = await user('nadia.rahman@datapollex.com', ['HR_ADMIN', 'PAYROLL_OFFICER', 'MANAGER', 'EMPLOYEE'], nadia._id);
  const meeraUser = await user('meera.sen@datapollex.com', ['FINANCE_APPROVER', 'MANAGER', 'EMPLOYEE'], meera._id);
  await user('zayed.chowdhury@datapollex.com', ['MANAGER', 'EMPLOYEE'], zayed._id);
  await user('tariq.hassan@datapollex.com', ['MANAGER', 'EMPLOYEE'], tariq._id);
  await user('farah.chowdhury@datapollex.com', ['EMPLOYEE'], farah._id);
  await user('imran.kabir@datapollex.com', ['EMPLOYEE'], imran._id);
  await user('admin@datapollex.com', ['SYS_ADMIN'], undefined);
  await user('auditor@datapollex.com', ['AUDITOR'], undefined);
  await user('masteradmin@datapollex.com', ['SYS_ADMIN', 'HR_ADMIN', 'PAYROLL_OFFICER', 'FINANCE_APPROVER', 'MANAGER', 'EMPLOYEE', 'AUDITOR'], undefined);
  await user('hr@datapollex.com', ['HR_ADMIN', 'MANAGER', 'EMPLOYEE'], undefined);

  // --- Leave ----------------------------------------------------------------
  const annual = await LeaveType.create({ code: 'ANNUAL', name: 'Annual Leave', annualQuota: 20, carryForwardMax: 10, allowHalfDay: true, hrApprovalAfterDays: 3, availableInProbation: false, policyVersion: 'v2026.2' });
  const sick = await LeaveType.create({ code: 'SICK', name: 'Sick Leave', annualQuota: 10, carryForwardMax: 0, docRequiredAfterDays: 2, allowHalfDay: true, hrApprovalAfterDays: 3, policyVersion: 'v2026.2' });
  const casual = await LeaveType.create({ code: 'CASUAL', name: 'Casual Leave', annualQuota: 5, carryForwardMax: 0, allowHalfDay: true, allowHourly: true, hrApprovalAfterDays: 2, policyVersion: 'v2026.2' });
  await LeaveType.create({ code: 'UNPAID', name: 'Unpaid Leave', annualQuota: 0, paid: false, allowNegative: true, hrApprovalAfterDays: 0, policyVersion: 'v2026.2' });

  const today = companyDate();
  const year = Number(today.slice(0, 4));
  const allEmps = [zayed, nadia, meera, tariq, farah, samira, rafiul, imran, ...generated];
  for (const e of allEmps) {
    if (e.status === 'preboarding') continue;
    await LeaveBalance.create({ employee: e._id, leaveType: annual._id, year, entitled: 20, used: 7.5, ledger: [{ at: new Date(), change: 20, reason: `Annual accrual ${year}`, by: 'seed' }] });
    await LeaveBalance.create({ employee: e._id, leaveType: sick._id, year, entitled: 10, used: 4 });
    await LeaveBalance.create({ employee: e._id, leaveType: casual._id, year, entitled: 5, used: 1.5 });
  }

  const holidays: Array<[string, string, string, Types.ObjectId[]]> = [
    ['Victory Day', '2026-12-16', 'Dhaka HQ & CTG', [branches.DHK._id, branches.CTG._id]],
    ['Christmas Day', '2026-12-25', 'All Branches', []],
    ['New Year Holiday', '2027-01-01', 'All Branches', []],
    ['International Mother Language Day', '2027-02-21', 'Dhaka HQ & CTG', [branches.DHK._id, branches.CTG._id]],
    ['Independence Day', '2027-03-26', 'Bangladesh Branches', [branches.DHK._id, branches.CTG._id, branches.SYL._id, branches.KHL._id]],
    ['Bengali New Year', '2027-04-14', 'Bangladesh Branches', [branches.DHK._id, branches.CTG._id, branches.SYL._id, branches.KHL._id]],
    ['May Day', '2027-05-01', 'All Branches', []],
    ['Singapore National Day', '2027-08-09', 'Singapore Hub', [branches.SGP._id]],
    ['National Mourning Day', '2027-08-15', 'Bangladesh Branches', [branches.DHK._id, branches.CTG._id]],
    ['Durga Puja', '2027-10-15', 'Bangladesh Branches', [branches.DHK._id, branches.CTG._id, branches.SYL._id, branches.KHL._id]],
    ['Deepavali', '2027-10-29', 'Singapore Hub', [branches.SGP._id]],
    ['Victory Day', '2027-12-16', 'Dhaka HQ & CTG', [branches.DHK._id, branches.CTG._id]],
  ];
  for (const [name, date, scopeLabel, b] of holidays) await Holiday.create({ name, date, scopeLabel, branches: b });

  // Tariq: 21–24 Dec annual leave, manager approved, waiting on HR escalation.
  const tariqLeave = await LeaveRequest.create({ employee: tariq._id, leaveType: annual._id, startDate: '2026-12-21', endDate: '2026-12-24', mode: 'full', days: 4, reason: 'Family travel. Handover to Imran Kabir.', handoverTo: imran._id, status: 'pending', policyVersion: 'v2026.2' });
  await LeaveBalance.updateOne({ employee: tariq._id, leaveType: annual._id, year }, { pending: 4 });
  const leaveApproval = await ApprovalRequest.create({
    type: 'leave', title: 'Tariq Hassan · Annual Leave (21–24 Dec 2026)', summary: '4 day(s) · Balance after approval: 8.5 days',
    requester: tariq._id, ref: { model: 'LeaveRequest', id: tariqLeave._id }, payload: { days: 4, leaveType: 'Annual Leave' }, currentStep: 1,
    steps: [
      { label: 'Manager approval', approver: zayed._id, status: 'approved', decidedAt: new Date(Date.now() - 864e5), comment: 'Approved' },
      { label: 'HR escalation', approverRole: 'HR_ADMIN', status: 'pending', dueAt: new Date(Date.now() + 18 * 3600e3) },
    ],
  });
  tariqLeave.approval = leaveApproval._id;
  await tariqLeave.save();

  // Farah: bank account change awaiting HR verification.
  await ApprovalRequest.create({
    type: 'profile_change', title: 'Farah Chowdhury · Bank Account Update', summary: 'Sensitive field change requires HR verification · Supporting bank letter attached',
    requester: farah._id, payload: { changes: { 'bank.bankName': 'DBS Bank', 'bank.accountNumber': '0721234567' } }, sensitive: true,
    steps: [{ label: 'HR verification', approverRole: 'HR_ADMIN', status: 'pending', dueAt: new Date(Date.now() + 6 * 3600e3) }],
  });

  // --- Attendance -----------------------------------------------------------
  const yesterday = addDays(today, -1);
  type SeedPunch = { at: Date; direction: 'in' | 'out'; source: string; deviceId?: string };
  const mkRec = async (emp: { _id: Types.ObjectId }, date: string, shift: { _id: Types.ObjectId }, punches: SeedPunch[]) => {
    const rec = new AttendanceRecord({ employee: emp._id, date, shift: shift._id, punches: punches.filter((p) => p.at <= new Date()) }); // never seed punches in the future
    await recompute(rec);
    return rec;
  };
  const tRec = await mkRec(tariq, today, general, [{ at: at(today, '08:56'), direction: 'in', source: 'biometric', deviceId: 'DHK-GATE-1' }, { at: at(today, '18:12'), direction: 'out', source: 'biometric', deviceId: 'DHK-GATE-1' }]);
  tRec.overtimeHours = 0;
  tRec.overtimeStatus = 'none';
  await tRec.save();
  await (await mkRec(farah, today, flexible, [{ at: at(today, '09:05'), direction: 'in', source: 'web' }])).save();
  const iRec = await mkRec(imran, today, night, [{ at: at(yesterday, '21:54'), direction: 'in', source: 'biometric' }, { at: at(today, '08:30'), direction: 'out', source: 'biometric' }]);
  iRec.overtimeStatus = 'approved';
  await iRec.save();
  for (const [i, e] of [zayed, nadia, meera, rafiul, ...generated].entries()) {
    if (i % 11 === 5) continue; // absent
    const inTime = i % 6 === 0 ? '09:22' : `08:${String(40 + (i % 18)).padStart(2, '0')}`;
    await (await mkRec(e, today, general, [{ at: at(today, inTime), direction: 'in', source: i % 2 ? 'web' : 'biometric' }, { at: at(today, '18:05'), direction: 'out', source: 'biometric' }])).save();
  }

  // Imran: weekend overtime awaiting manager review.
  const weekendDate = '2026-12-12';
  const wRec = await mkRec(imran, weekendDate, night, [{ at: at(weekendDate, '09:00'), direction: 'in', source: 'biometric' }, { at: at(weekendDate, '15:30'), direction: 'out', source: 'biometric' }]);
  wRec.overtimeHours = 6.5;
  wRec.overtimeStatus = 'pending';
  await wRec.save();
  await ApprovalRequest.create({
    type: 'overtime', title: 'Imran Kabir · Overtime 6.5 hrs', summary: '6.5 hrs · Weekend Shift', requester: imran._id, ref: { model: 'AttendanceRecord', id: wRec._id },
    payload: { date: weekendDate, hours: 6.5 }, steps: [{ label: 'Manager review', approver: tariq._id, status: 'pending', dueAt: new Date(Date.now() + 20 * 3600e3) }],
  });
  // Farah: missed punch correction awaiting manager review.
  await ApprovalRequest.create({
    type: 'attendance_correction', title: 'Farah Chowdhury · Missed Punch Correction', summary: '12 Dec 2026 · 18:05 Out · Forgot to check out after client call',
    requester: farah._id, payload: { date: '2026-12-12', time: '18:05', direction: 'out', reason: 'Forgot to check out after client call' },
    steps: [{ label: 'Manager review', approver: tariq._id, status: 'pending', dueAt: new Date(Date.now() - 2 * 3600e3) }],
  });

  // --- Payroll --------------------------------------------------------------
  await Loan.create({ employee: rafiul._id, kind: 'loan', principal: 1200, monthlyInstallment: 200, balance: 800, startYear: 2026, startMonth: 9, approvedBy: 'Meera Sen' });
  await Loan.create({ employee: generated[2]._id, kind: 'advance', principal: 300, monthlyInstallment: 100, balance: 300, startYear: 2026, startMonth: 12, approvedBy: 'Meera Sen' });

  const nov = new PayrollRun({ code: 'PR-2026-11', year: 2026, month: 11, preparedBy: nadiaUser._id });
  await calculateRun(nov);
  nov.status = 'locked';
  nov.approvedBy = meeraUser._id;
  nov.lockedAt = d('2026-11-28');
  nov.set('history', [
    { from: null, to: 'draft', by: nadiaUser._id, byEmail: nadiaUser.email, at: d('2026-11-20') },
    { from: 'draft', to: 'calculated', by: nadiaUser._id, byEmail: nadiaUser.email, at: d('2026-11-24') },
    { from: 'calculated', to: 'review', by: nadiaUser._id, byEmail: nadiaUser.email, at: d('2026-11-24') },
    { from: 'review', to: 'pending_approval', by: nadiaUser._id, byEmail: nadiaUser.email, at: d('2026-11-25') },
    { from: 'pending_approval', to: 'approved', by: meeraUser._id, byEmail: meeraUser.email, at: d('2026-11-27') },
    { from: 'approved', to: 'locked', by: meeraUser._id, byEmail: meeraUser.email, at: d('2026-11-28') },
  ]);
  await nov.save();

  const dec = new PayrollRun({ code: 'PR-2026-12', year: 2026, month: 12, preparedBy: nadiaUser._id });
  await calculateRun(dec);
  dec.status = 'review';
  dec.set('history', [
    { from: null, to: 'draft', by: nadiaUser._id, byEmail: nadiaUser.email, at: d('2026-12-10') },
    { from: 'draft', to: 'calculated', by: nadiaUser._id, byEmail: nadiaUser.email, at: d('2026-12-12') },
    { from: 'calculated', to: 'review', by: nadiaUser._id, byEmail: nadiaUser.email, at: d('2026-12-13') },
  ]);
  await dec.save();

  // --- Communication --------------------------------------------------------
  await Announcement.create({ title: 'Policy Announcement', body: '2027 Holiday Calendar & Carry-Forward Policy published. Acknowledgment required by 24 Dec.', requiresAck: true, ackDeadline: d('2026-12-24'), publishedBy: 'nadia.rahman@datapollex.com' });
  for (const [event, subject, body] of [
    ['approval.submitted', 'Action needed: {{title}}', '{{requester}} submitted {{title}}. Review it in PeopleCore.'],
    ['approval.decision', '{{title}} was {{status}}', 'Your request {{title}} was {{status}} by {{approver}}.'],
    ['payslip.published', 'Your {{period}} payslip is ready', 'Your payslip for {{period}} is available in PeopleCore.'],
    ['payroll.submitted', 'Payroll {{code}} awaiting approval', 'Payroll {{code}} is ready for finance approval.'],
  ]) await NotificationTemplate.create({ event, subject, body, version: 1, mandatory: event === 'payslip.published', updatedBy: 'seed' });
  await seedLetterTemplates();
  await Notification.create({ user: nadiaUser._id, event: 'approval.submitted', title: 'Leave request awaiting HR escalation', body: 'Tariq Hassan · Annual Leave (21–24 Dec 2026)', link: '/approvals', email: { status: 'sent' } });

  // --- Release 2 ------------------------------------------------------------
  const rSda = await Requisition.create({ title: 'Senior Data Analyst', department: depts.DATA._id, headcount: 2, status: 'approved', requestedBy: 'tariq.hassan@datapollex.com' });
  const rJava = await Requisition.create({ title: 'Java Developer', department: depts.ENG._id, headcount: 2, status: 'approved', requestedBy: 'tariq.hassan@datapollex.com' });
  const rUx = await Requisition.create({ title: 'UX Researcher', department: depts.PRD._id, headcount: 1, status: 'approved', requestedBy: 'tariq.hassan@datapollex.com' });
  await Requisition.create({ title: 'DevOps Engineer', department: depts.OPS._id, headcount: 1, status: 'pending_approval', requestedBy: 'tariq.hassan@datapollex.com' });
  await Candidate.create({ name: 'Amina Sultana', email: 'amina.sultana@example.com', requisition: rSda._id, stage: 'screening', fitScore: 82 });
  await Candidate.create({ name: 'Vishnu Divakaran', email: 'vishnu.d@example.com', requisition: rSda._id, stage: 'interview', interviewAt: '15:30' });
  await Candidate.create({ name: 'Rehan Ahmed', email: 'rehan.ahmed@example.com', requisition: rJava._id, stage: 'offer', offerVersion: 'v2.1' });
  await Candidate.create({ name: 'Nusrat Jahan', email: 'nusrat.jahan@example.com', requisition: rUx._id, stage: 'ready_to_convert', offerAcceptedOn: d('2027-01-01') });

  await AppraisalCycle.create({ name: '2026 Annual Appraisal Cycle', year: 2026, status: 'calibration', selfAssessmentPct: 94, managerReviewPct: 78, completedReviews: 142 });
  await AppraisalCycle.create({ name: '2025 Annual Appraisal Cycle', year: 2025, status: 'locked', selfAssessmentPct: 100, managerReviewPct: 100, completedReviews: 440 });

  const enroll = (emps: Array<{ _id: Types.ObjectId }>, completed: boolean) => emps.map((e, i) => ({ employee: e._id, attended: completed || i % 3 !== 0, completed: completed || i % 4 !== 0 }));
  await Course.create({ title: 'OWASP Security & Data Privacy', mandatory: true, scheduledAt: at('2026-12-18', '10:00'), status: 'in_progress', enrollments: enroll(allEmps, false) });
  await Course.create({ title: 'PeopleCore Manager Approval Workshop', scheduledAt: at('2026-12-10', '10:00'), status: 'completed', enrollments: enroll([zayed, nadia, meera, tariq], true) });
  await Course.create({ title: 'Payroll Compliance & Tax Reconciliation', scheduledAt: at('2026-12-22', '14:00'), status: 'scheduled', enrollments: enroll(generated.slice(0, 18), false).map((x) => ({ ...x, attended: false, completed: false })) });

  await Asset.create({ tag: 'DP-AST-1042', item: 'MacBook Pro 14" M3', category: 'laptop', assignedTo: tariq._id, status: 'assigned', location: 'Dhaka HQ' });
  await Asset.create({ tag: 'DP-AST-0881', item: 'ThinkPad X1 Carbon', category: 'laptop', assignedTo: rafiul._id, status: 'return_pending', location: 'Chattogram' });
  await Asset.create({ tag: 'DP-AST-1109', item: 'Dell UltraSharp 27" Monitor', category: 'monitor', status: 'in_stock', location: 'Dhaka HQ IT Store' });
  await Asset.create({ tag: 'DP-AST-1110', item: 'ThinkPad T14', category: 'laptop', status: 'in_stock', location: 'Dhaka HQ IT Store' });
  await Asset.create({ tag: 'DP-AST-0950', item: 'HP EliteBook 840', category: 'laptop', status: 'maintenance', location: 'Dhaka HQ IT Store' });
  await Asset.create({ tag: 'DP-AST-1201', item: 'Access Card', category: 'access_card', assignedTo: farah._id, status: 'assigned', location: 'Singapore Hub' });

  await AuditLog.create({ action: 'payroll.lock', category: 'payroll', actor: meeraUser._id, actorEmail: meeraUser.email, entity: 'PayrollRun', entityId: String(nov._id), after: { status: 'locked' } });
  await AuditLog.create({ action: 'payroll.review', category: 'payroll', actor: nadiaUser._id, actorEmail: nadiaUser.email, entity: 'PayrollRun', entityId: String(dec._id), after: { status: 'review' } });

  console.log(`[seed] done: ${allEmps.length} employees, 10 users`);
}

// Allow `node src/seed.js` against a real database.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { connectDB, disconnectDB } = await import('./config/db.js');
  if (!process.env.MONGO_URI) {
    console.error('Set MONGO_URI to seed a persistent database. (The in-memory database seeds itself on server start.)');
    process.exit(1);
  }
  await connectDB();
  if (await User.exists({})) {
    console.error('Database already has users; refusing to seed over existing data.');
  } else await seed();
  await disconnectDB();
}
