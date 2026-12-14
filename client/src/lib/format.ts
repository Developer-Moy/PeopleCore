const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const COMPANY_TZ = 'Asia/Dhaka';

type DateInput = string | number | Date | null | undefined;

export function fmtDate(value: DateInput): string {
  if (!value) return '—';
  const s =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? value
      : new Intl.DateTimeFormat('en-CA', { timeZone: COMPANY_TZ }).format(new Date(value));
  const [y, m, d] = s.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
}

export function fmtRange(start: string, end?: string | null): string {
  if (!end || start === end) return fmtDate(start);
  const [y1, m1, d1] = start.split('-');
  const [y2, m2, d2] = end.split('-');
  if (y1 === y2 && m1 === m2) return `${Number(d1)}–${Number(d2)} ${MONTHS[Number(m1) - 1]} ${y1}`;
  return `${fmtDate(start)} – ${fmtDate(end)}`;
}

export function fmtTime(value: DateInput): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-GB', { timeZone: COMPANY_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
}

export function fmtDateTime(value: DateInput): string {
  if (!value) return '—';
  return `${fmtDate(new Intl.DateTimeFormat('en-CA', { timeZone: COMPANY_TZ }).format(new Date(value)))} · ${fmtTime(value)}`;
}

export function money(n: number | null | undefined, { compact = false }: { compact?: boolean } = {}): string {
  if (n == null || Number.isNaN(n)) return '—';
  if (compact && Math.abs(n) >= 1000) return `$${(n / 1000).toFixed(1)}K`;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(n);
}

export function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: COMPANY_TZ }).format(new Date());
}

const STATUS_LABELS: Record<string, string> = {
  preboarding: 'Preboarding',
  probation: 'Probation',
  active: 'Active',
  notice: 'Notice',
  exited: 'Exited',
  archived: 'Archived',
  present: 'Present',
  late: 'Late',
  half_day: 'Half-Day',
  absent: 'Absent',
  on_leave: 'On Leave',
  holiday: 'Holiday',
  weekend: 'Weekend',
  exception: 'Exception',
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  returned: 'Returned',
  cancelled: 'Cancelled',
  draft: 'Draft',
  calculated: 'Calculated',
  review: 'Review',
  pending_approval: 'Pending Approval',
  locked: 'Locked',
  scheduled: 'Scheduled',
  in_progress: 'In Progress',
  completed: 'Completed',
  assigned: 'Assigned',
  in_stock: 'In Stock',
  return_pending: 'Return Pending',
  maintenance: 'Maintenance',
};

export type Tone = 'success' | 'warn' | 'danger' | 'info' | '';

const TONES: Record<Exclude<Tone, ''>, string[]> = {
  success: ['active', 'present', 'approved', 'completed', 'locked', 'assigned', 'verified', 'success'],
  warn: ['probation', 'pending', 'late', 'half_day', 'in_progress', 'review', 'pending_approval', 'return_pending', 'calculated'],
  danger: ['notice', 'exception', 'rejected', 'absent', 'exited', 'failure', 'denied', 'maintenance'],
  info: ['preboarding', 'holiday', 'scheduled', 'on_leave', 'in_stock', 'draft', 'returned'],
};

export function tone(status: string | null | undefined): Tone {
  if (!status) return '';
  for (const [t, list] of Object.entries(TONES)) if (list.includes(status)) return t as Tone;
  return '';
}

export const label = (status: string | null | undefined): string => {
  if (status && Object.hasOwn(STATUS_LABELS, status)) return STATUS_LABELS[status];
  const s = String(status || '').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
