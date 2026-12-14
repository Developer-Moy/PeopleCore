import { Router } from 'express';
import { z } from 'zod';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Employee from '../models/Employee.js';
import { authorize } from '../middleware/auth.js';
import { asyncHandler, validate, notFound, badRequest, conflict } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { randomToken, sha256 } from '../utils/crypto.js';
import { ROLES, ROLE_LABELS, isRole } from '../config/permissions.js';
import type { PersonRef } from '../types/refs.js';
import { runMilestoneAlerts } from '../services/alerts.js';

const router = Router();

// User and role administration (FR-AUTH-04, FR-AUTH-07, FR-ADM-01).
router.get(
  '/users',
  authorize('admin.manage'),
  asyncHandler(async (req, res) => {
    const users = await User.find().populate<{ employee: PersonRef | null }>('employee', 'firstName lastName employeeId').sort({ email: 1 }).lean();
    res.json(users.map((u) => ({ id: u._id, email: u.email, roles: u.roles, roleLabels: u.roles.map((r) => (isRole(r) ? ROLE_LABELS[r] : r)), status: u.status, lastLoginAt: u.lastLoginAt, employee: u.employee && { id: u.employee._id, name: `${u.employee.firstName} ${u.employee.lastName}`, employeeId: u.employee.employeeId } })));
  })
);

// Provision a login account for a pre-existing employee or system role (FR-AUTH-04, FR-AUTH-07, Onboarding Workflow).
router.post(
  '/users',
  authorize('admin.manage'),
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({
        email: z.string().email('Enter a valid work email'),
        roles: z.array(z.enum(Object.values(ROLES))).min(1, 'Select at least one role'),
        employeeId: z.string().refine((v) => !v || mongoose.isValidObjectId(v), 'Invalid employee').optional(),
      }),
      req.body
    );
    const email = b.email.toLowerCase().trim();
    if (await User.exists({ email })) throw conflict('A user account with this email already exists');
    let employee = undefined;
    if (b.employeeId) {
      const emp = await Employee.findById(b.employeeId, '_id status').lean();
      if (!emp) throw badRequest('Employee not found', { employeeId: 'Not found' });
      if (['exited', 'archived'].includes(emp.status ?? '')) throw badRequest('Cannot provision login for exited or archived employee', { employeeId: 'Employee exited' });
      employee = emp._id;
    }
    const token = randomToken();
    const user = await User.create({
      email,
      roles: b.roles,
      employee,
      status: 'pending',
      activationTokenHash: sha256(token),
    });
    const activationPath = `/activate?token=${token}`;
    if (process.env.NODE_ENV !== 'production') console.log(`[dev] activation link for ${email}: ${process.env.CLIENT_URL || 'http://localhost:5173'}${activationPath}`);
    await audit(req, { action: 'rbac.user_provisioned', category: 'rbac', entity: 'User', entityId: user._id, after: { email, roles: b.roles, employee: employee ? String(employee) : null } });
    res.status(201).json({
      id: user._id,
      email: user.email,
      roles: user.roles,
      status: user.status,
      ...(process.env.NODE_ENV !== 'production' && { activationPath }),
    });
  })
);

router.patch(
  '/users/:id',
  authorize('admin.manage'),
  asyncHandler(async (req, res) => {
    const b = validate(z.object({ roles: z.array(z.enum(Object.values(ROLES))).min(1).optional(), status: z.enum(['active', 'suspended', 'deactivated']).optional() }), req.body);
    if (!mongoose.isValidObjectId(req.params.id)) throw notFound();
    if (String(req.params.id) === String(req.user._id) && b.roles && !b.roles.includes('SYS_ADMIN')) throw badRequest('You cannot remove your own administrator role');
    const user = await User.findById(req.params.id);
    if (!user) throw notFound();
    const before = { roles: user.roles, status: user.status };
    if (b.roles) user.roles = b.roles;
    if (b.status) {
      user.status = b.status;
      if (b.status !== 'active') user.tokenVersion += 1; // revoke sessions
    }
    await user.save();
    await audit(req, { action: 'rbac.user_updated', category: 'rbac', entity: 'User', entityId: user._id, before, after: b });
    res.json({ id: user._id, roles: user.roles, status: user.status });
  })
);

// Run the milestone alert job on demand (FR-NOT-04, FR-ADM-03).
router.post(
  '/jobs/milestone-alerts',
  authorize('admin.manage', 'employee.write'),
  asyncHandler(async (req, res) => {
    const result = await runMilestoneAlerts();
    await audit(req, { action: 'admin.job_run', category: 'admin', note: `milestone-alerts: ${JSON.stringify(result)}` });
    res.json(result);
  })
);

export default router;
