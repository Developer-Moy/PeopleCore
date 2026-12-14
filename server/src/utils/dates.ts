// Company-timezone date helpers (DATA-09). Timestamps are stored in UTC;
// calendar dates (attendance day, leave dates) are YYYY-MM-DD in the company timezone.

export const COMPANY_TZ = process.env.COMPANY_TZ || 'Asia/Dhaka';

export function companyDate(d: Date = new Date(), tz: string = COMPANY_TZ): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function companyTime(d: Date = new Date(), tz: string = COMPANY_TZ): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}

/** Minutes since local midnight for a Date, in the company timezone. */
export function minutesOfDay(d: Date, tz: string = COMPANY_TZ): number {
  const [h = 0, m = 0] = companyTime(d, tz).split(':').map(Number);
  return h * 60 + m;
}

export function hhmmToMinutes(s: string): number {
  const [h = 0, m = 0] = s.split(':').map(Number);
  return h * 60 + m;
}

export function eachDate(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (d <= last) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function weekday(dateStr: string): number {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function monthRange(year: number, month: number): { start: string; end: string } {
  const mm = String(month).padStart(2, '0');
  return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${String(daysInMonth(year, month)).padStart(2, '0')}` };
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "21–24 Dec 2026" style label for YYYY-MM-DD dates. */
export function dateRangeLabel(start: string, end: string = start): string {
  const [y1 = 0, m1 = 1, d1 = 1] = start.split('-').map(Number);
  const [y2 = 0, m2 = 1, d2 = 1] = end.split('-').map(Number);
  if (start === end) return `${d1} ${MONTH_NAMES[m1 - 1]} ${y1}`;
  if (y1 === y2 && m1 === m2) return `${d1}–${d2} ${MONTH_NAMES[m1 - 1]} ${y1}`;
  if (y1 === y2) return `${d1} ${MONTH_NAMES[m1 - 1]} – ${d2} ${MONTH_NAMES[m2 - 1]} ${y1}`;
  return `${d1} ${MONTH_NAMES[m1 - 1]} ${y1} – ${d2} ${MONTH_NAMES[m2 - 1]} ${y2}`;
}
