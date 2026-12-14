import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType } from 'zod';

export type FieldErrors = Record<string, string>;

export class HttpError extends Error {
  status: number;
  details?: FieldErrors;
  constructor(status: number, message: string, details?: FieldErrors) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (msg: string, details?: FieldErrors) => new HttpError(400, msg, details);
export const forbidden = (msg = 'You do not have permission to perform this action') => new HttpError(403, msg);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const conflict = (msg: string) => new HttpError(409, msg);

/** Query-string values as Express 5 parses them. */
export type Query = Record<string, string | undefined>;

/** Route handler with typed params; rejected promises go to the error middleware. */
export type Handler<P extends Record<string, string> = Record<string, string>> = (
  req: Request<P, unknown, any, Query>,
  res: Response,
  next: NextFunction
) => unknown;

export const asyncHandler =
  <P extends Record<string, string> = Record<string, string>>(fn: Handler<P>): RequestHandler<P, unknown, any, Query> =>
  (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

/** Parse a zod schema or throw a 400 with field errors (UI-03 inline validation). */
export function validate<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const fields: FieldErrors = {};
    for (const issue of result.error.issues) fields[issue.path.join('.') || '_'] = issue.message;
    throw badRequest('Please correct the highlighted fields', fields);
  }
  return result.data;
}

export function paginate(query: Query) {
  const page = Math.max(1, parseInt(query.page ?? '', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit ?? '', 10) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

export function escapeRegex(s: unknown): string {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface CsvColumn<T> {
  label: string;
  value: keyof T | ((row: T) => unknown);
}

export function toCsv<T>(rows: T[], columns: CsvColumn<T>[]): string {
  const esc = (v: unknown) => {
    if (v == null) return '';
    let s = String(v);
    // Prevent CSV formula injection when opened in spreadsheet software.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map((c) => esc(c.label)).join(',');
  const body = rows.map((r) => columns.map((c) => esc(typeof c.value === 'function' ? c.value(r) : r[c.value])).join(','));
  return [header, ...body].join('\n');
}

/**
 * Send a self-contained printable HTML page. The CSP is locked down for the page:
 * no network access, inline styles only, and inline scripts only with this nonce.
 */
export function sendPrintable(res: Response, html: string): void {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(html.replace(/<script>/g, `<script nonce="${nonce}">`));
}

/** Error message of an unknown thrown value. */
export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
