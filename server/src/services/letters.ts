import { Letter } from '../models/Letter.js';
import { companyDate, dateRangeLabel } from '../utils/dates.js';
import type { SalaryComponent } from '../models/Employee.js';

/** Placeholders available to letter templates (FR-EMP-12). */
export const LETTER_FIELDS: Record<string, string> = {
  name: 'Employee full name',
  firstName: 'Employee first name',
  employeeId: 'Employee ID',
  designation: 'Designation',
  grade: 'Grade',
  department: 'Department',
  branch: 'Branch / location',
  joinDate: 'Date of joining',
  employmentType: 'Employment type',
  monthlyGross: 'Monthly gross salary (restricted)',
  currency: 'Salary currency (restricted)',
  lastWorkingDay: 'Last working day',
  today: 'Issue date',
  purpose: 'Purpose stated on the request',
  letterNumber: 'Letter reference number',
  issuerName: 'Name of the issuing HR officer',
  company: 'Company name',
};

/** Fields that reveal compensation; only employee.sensitive holders may issue them. */
export const SENSITIVE_FIELDS: string[] = ['monthlyGross', 'currency'];

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1] as string))];
}

export function unknownPlaceholders(text: string): string[] {
  return placeholdersIn(text).filter((p) => !(p in LETTER_FIELDS));
}

const isoDay = (d: Date | string): string => new Date(d).toISOString().slice(0, 10);
const pretty = (d: Date | string | null | undefined): string => (d ? dateRangeLabel(isoDay(d)) : '');

/** Employee with department and branch populated, as letters need them. */
export interface LetterEmployee {
  firstName: string;
  lastName: string;
  employeeId: string;
  designation?: string | null;
  grade?: string | null;
  department?: { name?: string } | null;
  branch?: { name?: string } | null;
  joinDate?: Date | null;
  employmentType?: string | null;
  salary?: { currency?: string | null; components?: SalaryComponent[] } | null;
  separation?: { lastWorkingDay?: Date | null } | null;
}

export type LetterValues = Record<string, string>;

export function letterValues(emp: LetterEmployee, { purpose, letterNumber, issuerName }: { purpose?: string; letterNumber: string; issuerName?: string }): LetterValues {
  const comps = emp.salary?.components || [];
  const gross = comps.filter((c) => c.kind === 'earning').reduce((s, c) => s + (c.amount ?? 0), 0);
  return {
    name: `${emp.firstName} ${emp.lastName}`,
    firstName: emp.firstName,
    employeeId: emp.employeeId,
    designation: emp.designation || '',
    grade: emp.grade || '',
    department: emp.department?.name || '',
    branch: emp.branch?.name || '',
    joinDate: pretty(emp.joinDate),
    employmentType: emp.employmentType ? emp.employmentType.charAt(0).toUpperCase() + emp.employmentType.slice(1) : '',
    monthlyGross: gross.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    currency: emp.salary?.currency || 'USD',
    lastWorkingDay: pretty(emp.separation?.lastWorkingDay),
    today: dateRangeLabel(companyDate()),
    purpose: purpose || '',
    letterNumber,
    issuerName: issuerName || 'Human Resources',
    company: 'DataPollex Ltd.',
  };
}

export function render(text: string, values: LetterValues): string {
  return text.replace(PLACEHOLDER, (_, key: string) => values[key] ?? '');
}

export async function nextLetterNumber(): Promise<string> {
  const year = companyDate().slice(0, 4);
  const prefix = `DP-LTR-${year}-`;
  const last = await Letter.findOne({ number: { $regex: `^${prefix}` } }, 'number').sort({ number: -1 }).lean();
  const n = last ? Number(last.number.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(4, '0')}`;
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v: unknown): string => String(v ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

/** Printable HTML for an issued letter; the rendered text is escaped, never trusted as HTML. */
export interface PrintableLetter {
  number: string;
  subject?: string | null;
  body?: string | null;
  templateCode?: string | null;
  templateVersion?: number | null;
  issuedByEmail?: string | null;
  createdAt: Date;
}

export function letterHtml(letter: PrintableLetter): string {
  const paragraphs = (letter.body ?? '')
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(letter.number)}</title>
<style>body{font:14px/1.6 Georgia,serif;color:#0b1c30;max-width:720px;margin:48px auto;padding:0 24px}header{display:flex;justify-content:space-between;border-bottom:2px solid #0051d5;padding-bottom:12px;margin-bottom:32px;font-family:system-ui}header b{color:#0051d5;font-size:18px}.ref{color:#444650;font-size:12px}h2{font-size:16px}footer{margin-top:48px;font:11px system-ui;color:#444650;border-top:1px solid #c5c6d2;padding-top:8px}@media print{body{margin:0 auto}}</style></head>
<body><header><div><b>DataPollex</b><div class="ref">PeopleCore HRMS</div></div><div class="ref">Ref: ${esc(letter.number)}<br>Issued ${esc(dateRangeLabel(isoDay(letter.createdAt)))}</div></header>
<h2>${esc(letter.subject)}</h2>${paragraphs}
<footer>Template ${esc(letter.templateCode)} v${esc(letter.templateVersion)} · Issued by ${esc(letter.issuedByEmail)} · Verify this letter with DataPollex HR quoting the reference above.</footer>
<script>window.onload=()=>window.print()</script></body></html>`;
}
