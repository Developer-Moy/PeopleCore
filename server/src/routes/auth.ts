import { Router } from 'express';
import argon2 from 'argon2';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Types } from 'mongoose';
import User, { isLocked } from '../models/User.js';
import Employee from '../models/Employee.js';
import { getSetting } from '../models/Org.js';
import { authenticate, issueSession, clearSession } from '../middleware/auth.js';
import { asyncHandler, validate, HttpError, badRequest } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { randomToken, sha256 } from '../utils/crypto.js';
import { ROLE_LABELS, permissionsFor, isRole } from '../config/permissions.js';
import type { NamedRef } from '../types/refs.js';

const router = Router();

// FR-AUTH-02: per-IP rate limit in addition to per-account lockout.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many sign-in attempts. Please wait and try again.' } });
const emailLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests. Please wait and try again.' } });

const GENERIC_LOGIN_ERROR = 'Invalid email or password';
const password = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(128)
  .regex(/[A-Za-z]/, 'Include a letter')
  .regex(/[0-9]/, 'Include a number');

export const hashPassword = (p: string): Promise<string> => argon2.hash(p, { type: argon2.argon2id });

async function profile(user: { _id: Types.ObjectId; email: string; roles: string[]; mfaEnabled?: boolean | null; employee?: Types.ObjectId | null }) {
  const emp = user.employee ? await Employee.findById(user.employee).populate<{ department: NamedRef | null; branch: NamedRef | null }>('department branch', 'name').lean() : null;
  return {
    id: user._id,
    email: user.email,
    roles: user.roles,
    roleLabels: user.roles.map((r) => (isRole(r) ? ROLE_LABELS[r] : r)),
    permissions: permissionsFor(user.roles),
    mfaEnabled: user.mfaEnabled,
    employee: emp && {
      id: emp._id,
      employeeId: emp.employeeId,
      name: `${emp.firstName} ${emp.lastName}`,
      initials: `${emp.firstName[0]}${emp.lastName[0]}`,
      designation: emp.designation,
      department: emp.department?.name,
      branch: emp.branch?.name,
    },
  };
}

router.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { email, password: pw } = validate(z.object({ email: z.string().email('Enter a valid work email'), password: z.string().min(1, 'Required') }), req.body);
    const security = await getSetting('security');
    const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');

    const fail = async (reason: string): Promise<never> => {
      await audit(req, { action: 'auth.login_failed', category: 'auth', outcome: 'failure', actorEmail: email.toLowerCase(), actor: user?._id ?? null, note: reason });
      throw new HttpError(401, GENERIC_LOGIN_ERROR);
    };

    if (!user || !user.passwordHash) {
      await argon2.hash('timing-equaliser').catch(() => {});
      return fail('unknown_account');
    }
    if (isLocked(user)) {
      await audit(req, { action: 'auth.login_locked', category: 'auth', outcome: 'denied', actor: user._id, actorEmail: user.email });
      throw new HttpError(423, 'Account temporarily locked after repeated failed sign-ins. Try again later or reset your password.');
    }
    const ok = await argon2.verify(user.passwordHash, pw);
    if (!ok) {
      user.failedLogins += 1;
      if (user.failedLogins >= security.maxFailedLogins) {
        user.lockUntil = new Date(Date.now() + security.lockMinutes * 60 * 1000);
        user.failedLogins = 0;
        await audit(req, { action: 'auth.lockout', category: 'auth', outcome: 'denied', actor: user._id, actorEmail: user.email });
      }
      await user.save();
      return fail('bad_password');
    }
    if (user.status !== 'active') return fail(`status_${user.status}`);

    user.failedLogins = 0;
    user.lockUntil = undefined;
    user.lastLoginAt = new Date();
    await user.save();
    issueSession(res, user);
    req.user = user;
    await audit(req, { action: 'auth.login', category: 'auth', entity: 'User', entityId: user._id });
    res.json({ user: await profile(user) });
  })
);

router.post(
  '/logout',
  authenticate,
  asyncHandler(async (req, res) => {
    await audit(req, { action: 'auth.logout', category: 'auth' });
    clearSession(res);
    res.json({ ok: true });
  })
);

// Revoke every session for this account (FR-AUTH-06).
router.post(
  '/logout-all',
  authenticate,
  asyncHandler(async (req, res) => {
    await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
    await audit(req, { action: 'auth.sessions_revoked', category: 'auth' });
    clearSession(res);
    res.json({ ok: true });
  })
);

router.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    res.json({ user: await profile(req.user) });
  })
);

// FR-AUTH-03: time-limited, single-use reset tokens. Response never reveals whether the account exists.
router.post(
  '/forgot-password',
  emailLimiter,
  asyncHandler(async (req, res) => {
    const { email } = validate(z.object({ email: z.string().email('Enter a valid work email') }), req.body);
    const security = await getSetting('security');
    const user = await User.findOne({ email: email.toLowerCase(), status: 'active' });
    if (user) {
      const token = randomToken();
      user.resetTokenHash = sha256(token);
      user.resetTokenExpires = new Date(Date.now() + security.resetTokenMinutes * 60 * 1000);
      await user.save();
      await audit(req, { action: 'auth.reset_requested', category: 'auth', actor: user._id, actorEmail: user.email });
      // Until the email provider is configured (IF-EMAIL-01), print the link for developers only.
      if (process.env.NODE_ENV !== 'production') console.log(`[dev] password reset link: ${process.env.CLIENT_URL || 'http://localhost:5173'}/reset-password?token=${token}`);
    }
    res.json({ ok: true, message: 'If that email belongs to an active account, a reset link has been sent.' });
  })
);

router.post(
  '/reset-password',
  emailLimiter,
  asyncHandler(async (req, res) => {
    const body = validate(z.object({ token: z.string().length(64, 'Invalid link'), password }), req.body);
    const user = await User.findOne({ resetTokenHash: sha256(body.token), resetTokenExpires: { $gt: new Date() } }).select('+resetTokenHash +resetTokenExpires');
    if (!user) throw badRequest('This reset link is invalid or has expired. Request a new one.');
    user.passwordHash = await hashPassword(body.password);
    user.resetTokenHash = undefined;
    user.resetTokenExpires = undefined;
    user.failedLogins = 0;
    user.lockUntil = undefined;
    user.tokenVersion += 1; // sign out other sessions
    await user.save();
    await audit(req, { action: 'auth.password_reset', category: 'auth', actor: user._id, actorEmail: user.email });
    res.json({ ok: true });
  })
);

/** Admin-provisioned account activation confirmation (FR-AUTH-07). */
router.post(
  '/activate/confirm',
  emailLimiter,
  asyncHandler(async (req, res) => {
    const body = validate(z.object({ token: z.string().length(64, 'Invalid link'), password: password.optional() }), req.body);
    const user = await User.findOne({ activationTokenHash: sha256(body.token), status: 'pending' }).select('+activationTokenHash +passwordHash');
    if (!user) throw badRequest('This activation link is invalid or has already been used.');
    if (!user.passwordHash && !body.password) throw badRequest('Choose a password to activate your account', { password: 'Required' });
    if (body.password) user.passwordHash = await hashPassword(body.password);
    user.status = 'active';
    user.activationTokenHash = undefined;
    await user.save();
    await audit(req, { action: 'auth.activated', category: 'auth', actor: user._id, actorEmail: user.email });
    res.json({ ok: true });
  })
);

export default router;
