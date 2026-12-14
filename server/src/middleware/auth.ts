import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Types } from 'mongoose';
import User, { type SessionUser } from '../models/User.js';
import Employee from '../models/Employee.js';
import { hasPermission, COMPANY_SCOPE_ROLES, type Permission, isRole } from '../config/permissions.js';
import { HttpError, forbidden } from '../utils/http.js';
import { audit } from '../utils/audit.js';

export const SESSION_COOKIE = 'pc_session';

interface SessionPayload {
  sub: string;
  tv: number;
}

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (s) return s;
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET is required');
  return 'peoplecore-dev-only-secret';
}

const idleMinutes = () => parseInt(process.env.SESSION_IDLE_MINUTES ?? '', 10) || 30;

export function issueSession(res: Response, user: { _id: Types.ObjectId; tokenVersion: number }): void {
  const payload: SessionPayload = { sub: String(user._id), tv: user.tokenVersion };
  const token = jwt.sign(payload, secret(), { expiresIn: `${idleMinutes()}m` });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: idleMinutes() * 60 * 1000,
    path: '/',
  });
}

export function clearSession(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

const sessionEnded = () => new HttpError(401, 'Your session has ended. Please sign in again.');

/** Requires a valid session. Sliding idle expiry: each request renews the cookie (FR-AUTH-06). */
export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token: string | undefined = req.cookies?.[SESSION_COOKIE];
    if (!token) throw sessionEnded();
    let payload: SessionPayload;
    try {
      payload = jwt.verify(token, secret()) as SessionPayload;
    } catch {
      throw sessionEnded();
    }
    const user = await User.findById(payload.sub).lean<SessionUser>();
    if (!user || user.status !== 'active' || user.tokenVersion !== payload.tv) {
      clearSession(res);
      throw sessionEnded();
    }
    req.user = user;
    issueSession(res, user);
    next();
  } catch (err) {
    next(err);
  }
}

/** CSRF defence for cookie sessions: state-changing requests must carry a custom header. */
export function requireCsrfHeader(req: Request, _res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'PeopleCore') return next(forbidden('Missing request header'));
  next();
}

/** Server-side permission check (FR-AUTH-04). */
export function authorize(...permissions: Permission[]) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const ok = permissions.some((p) => hasPermission(req.user.roles, p));
    if (ok) return next();
    await audit(req, { action: 'access.denied', category: 'access', outcome: 'denied', note: `${req.method} ${req.originalUrl} needs ${permissions.join('|')}` });
    next(forbidden());
  };
}

export const can = (user: { roles: readonly string[] }, permission: Permission): boolean => hasPermission(user.roles, permission);

type ScopeUser = { roles: readonly string[]; employee?: Types.ObjectId | null };

/**
 * Record scope (SEC-03, FR-REP-04): returns null when the user may see every employee,
 * otherwise the list of Employee ids they may see (self + direct and indirect reports).
 */
export async function employeeScope(user: ScopeUser): Promise<Types.ObjectId[] | null> {
  if (user.roles.some((r) => isRole(r) && COMPANY_SCOPE_ROLES.includes(r))) return null;
  const ids: Types.ObjectId[] = user.employee ? [user.employee] : [];
  if (user.roles.includes('MANAGER') && user.employee) {
    const [res] = await Employee.aggregate<{ reports: Types.ObjectId[] }>([
      { $match: { _id: user.employee } },
      { $graphLookup: { from: 'employees', startWith: '$_id', connectFromField: '_id', connectToField: 'manager', as: 'reports' } },
      { $project: { reports: '$reports._id' } },
    ]);
    if (res) ids.push(...res.reports);
  }
  return ids;
}

export async function assertInScope(user: ScopeUser, employeeId: unknown): Promise<void> {
  const scope = await employeeScope(user);
  if (scope && !scope.some((id) => String(id) === String(employeeId))) throw forbidden('This record is outside your permitted scope');
}
