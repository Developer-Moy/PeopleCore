import { Router, type NextFunction, type Request, type Response } from 'express';
import { Notification, NotificationTemplate } from '../models/Workflow.js';
import User, { type ChannelPrefs } from '../models/User.js';
import { authorize } from '../middleware/auth.js';
import { audit } from '../utils/audit.js';
import { renderTemplate } from '../utils/notify.js';
import { PayrollServiceError } from '../services/payroll.js';
import {
  ApprovalServiceError,
  approveRequest,
  createDelegation,
  getInbox,
  getRequest,
  getSummary,
  listDelegations,
  rejectRequest,
  removeDelegation,
  returnRequest,
  type ApprovalActor,
} from '../services/approvals.js';

const router = Router();

// Local async wrapper until utils/http.ts lands on main.
function handle(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch((err: unknown) => {
      if (err instanceof ApprovalServiceError || err instanceof PayrollServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      const e = err as { code?: number; name?: string } | null;
      if (e?.code === 11000) {
        res.status(409).json({ error: 'A record with these details already exists' });
        return;
      }
      if (e?.name === 'CastError') {
        res.status(400).json({ error: 'Invalid identifier' });
        return;
      }
      next(err);
    });
  };
}

function actorOf(req: Request): ApprovalActor {
  return {
    userId: String(req.user._id),
    email: req.user.email,
    roles: req.user.roles,
    employeeId: req.user.employee ? String(req.user.employee) : null,
  };
}

function paramValue(req: Request, key: string): string {
  return String(req.params[key] || '');
}

function parsePagination(query: Request['query']) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

// Notification preference catalog for Layout.tsx PreferencesModal.
const PREFERENCE_EVENTS = [
  { event: 'approval.submitted', label: 'Approval Requests', mandatory: false },
  { event: 'approval.decision', label: 'Approval Decisions', mandatory: false },
  { event: 'payslip.published', label: 'Payslip Published', mandatory: true },
  { event: 'payroll.submitted', label: 'Payroll Submissions', mandatory: true },
];

// ---------------------------------------------------------------------------
// 5. Approvals Inbox & Summary (Specific routes registered BEFORE /:id)
// ---------------------------------------------------------------------------

router.get(
  '/summary',
  authorize('approval.act'),
  handle(async (req, res) => {
    const summary = await getSummary(req.user);
    res.json(summary);
  })
);

router.get(
  '/inbox',
  authorize('approval.act'),
  handle(async (req, res) => {
    const { page, limit } = parsePagination(req.query);
    const type = typeof req.query.type === 'string' ? req.query.type : undefined;
    const inbox = await getInbox(req.user, { type, page, limit });
    res.json(inbox);
  })
);

// ---------------------------------------------------------------------------
// 5.1 Delegations
// ---------------------------------------------------------------------------

router.get(
  '/delegations',
  authorize('approval.act'),
  handle(async (req, res) => {
    const items = await listDelegations(String(req.user._id));
    res.json({ items });
  })
);

router.post(
  '/delegations',
  authorize('approval.act'),
  handle(async (req, res) => {
    const { toUserId, startDate, endDate, types } = req.body ?? {};
    const delegation = await createDelegation(
      String(req.user._id),
      { toUserId, startDate, endDate, types },
      req.user.email
    );
    res.status(201).json(delegation);
  })
);

router.delete(
  '/delegations/:id',
  authorize('approval.act'),
  handle(async (req, res) => {
    const result = await removeDelegation(
      paramValue(req, 'id'),
      String(req.user._id),
      req.user.email
    );
    res.json(result);
  })
);

// ---------------------------------------------------------------------------
// 6. Notifications & Templates (Mounted under /api/approvals and/or /api/notifications)
// ---------------------------------------------------------------------------

router.get(
  '/notifications',
  handle(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query);
    const filter: Record<string, unknown> = { user: req.user._id };
    if (req.query.unread === 'true') {
      filter.read = false;
    }

    const [items, total, unread] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Notification.countDocuments(filter),
      Notification.countDocuments({ user: req.user._id, read: false }),
    ]);

    res.json({
      items,
      unread,
      unreadCount: unread,
      total,
      page,
      pages: Math.ceil(total / limit),
    });
  })
);

// Supports both Layout.tsx (/notifications/read) and Section 6 (/notifications/read-all).
async function markAllNotificationsRead(req: Request, res: Response) {
  const result = await Notification.updateMany(
    { user: req.user._id, read: false },
    { $set: { read: true, readAt: new Date() } }
  );
  res.json({ updated: result.modifiedCount });
}

router.post('/notifications/read', handle(markAllNotificationsRead));
router.post('/notifications/read-all', handle(markAllNotificationsRead));

router.post(
  '/notifications/:id/read',
  handle(async (req, res) => {
    const notification = await Notification.findById(paramValue(req, 'id'));
    if (!notification) {
      return res.status(404).json({ error: 'Notification not found' });
    }
    if (String(notification.user) !== String(req.user._id)) {
      return res.status(403).json({ error: 'You cannot modify another user’s notification' });
    }

    if (!notification.read) {
      notification.read = true;
      notification.readAt = new Date();
      await notification.save();
    }
    res.json({ id: notification._id, readAt: notification.readAt });
  })
);

router.get(
  '/preferences',
  handle(async (req, res) => {
    const saved = (req.user.notificationPrefs || {}) as ChannelPrefs;
    const events = PREFERENCE_EVENTS.map((item) => ({
      event: item.event,
      label: item.label,
      mandatory: item.mandatory,
      inApp: item.mandatory ? true : (saved[item.event]?.inApp ?? true),
      email: item.mandatory ? true : (saved[item.event]?.email ?? true),
    }));
    res.json({ events });
  })
);

router.put(
  '/preferences',
  handle(async (req, res) => {
    const incoming = (req.body?.preferences || {}) as ChannelPrefs;
    const sanitized: ChannelPrefs = {};

    for (const item of PREFERENCE_EVENTS) {
      if (item.mandatory) continue;
      const choice = incoming[item.event];
      if (!choice) continue;
      sanitized[item.event] = {
        inApp: Boolean(choice.inApp),
        email: Boolean(choice.email),
      };
    }

    await User.updateOne({ _id: req.user._id }, { $set: { notificationPrefs: sanitized } });
    res.json({ ok: true });
  })
);

router.get(
  '/templates',
  authorize('notification.template'),
  handle(async (_req, res) => {
    const items = await NotificationTemplate.find({ active: true })
      .sort({ event: 1, version: -1 })
      .lean();
    res.json({ items });
  })
);

router.put(
  '/templates/:key',
  authorize('notification.template'),
  handle(async (req, res) => {
    const eventKey = paramValue(req, 'key').trim();
    const { subject, body, channel } = req.body ?? {};
    if (!subject || typeof subject !== 'string' || !body || typeof body !== 'string') {
      return res.status(400).json({ error: 'subject and body are required' });
    }
    if (channel !== undefined && !['in_app', 'email', 'both'].includes(channel)) {
      return res.status(400).json({ error: 'channel must be in_app, email, or both' });
    }

    const latest = await NotificationTemplate.findOne({ event: eventKey }).sort({ version: -1 });
    if (latest) {
      latest.active = false;
      await latest.save();
    }

    const created = await NotificationTemplate.create({
      event: eventKey,
      version: (latest?.version ?? 0) + 1,
      subject: subject.trim(),
      body: body.trim(),
      channel: channel ?? latest?.channel ?? 'both',
      mandatory: latest?.mandatory ?? false,
      active: true,
      updatedBy: req.user.email,
    });

    await audit(req, {
      action: 'notification.template_update',
      category: 'admin',
      entity: 'NotificationTemplate',
      entityId: created._id,
      after: { event: created.event, version: created.version },
    });
    res.json(created);
  })
);

router.post(
  '/templates/:key/preview',
  authorize('notification.template'),
  handle(async (req, res) => {
    const eventKey = paramValue(req, 'key').trim();
    const template = await NotificationTemplate.findOne({ event: eventKey, active: true })
      .sort({ version: -1 })
      .lean();
    if (!template) {
      return res.status(404).json({ error: 'Notification template not found' });
    }

    const rawSample = req.body?.sampleData;
    if (
      rawSample !== undefined &&
      (typeof rawSample !== 'object' || rawSample === null || Array.isArray(rawSample))
    ) {
      return res.status(400).json({ error: 'sampleData must be a plain object' });
    }
    const sampleData = (rawSample || {}) as Record<string, unknown>;
    res.json({
      subject: renderTemplate(template.subject, sampleData),
      body: renderTemplate(template.body, sampleData),
    });
  })
);

router.get(
  '/deliveries',
  authorize('notification.template'),
  handle(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) {
      if (!['queued', 'sent', 'failed', 'skipped'].includes(req.query.status)) {
        return res.status(400).json({ error: 'Invalid delivery status filter' });
      }
      filter['email.status'] = req.query.status;
    }

    const [items, total] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Notification.countDocuments(filter),
    ]);

    res.json({ items, total, page, pages: Math.ceil(total / limit) });
  })
);

// ---------------------------------------------------------------------------
// Individual Approval Item Endpoints (Placed last so /:id does not shadow)
// ---------------------------------------------------------------------------

router.get(
  '/:id',
  authorize('approval.act'),
  handle(async (req, res) => {
    const item = await getRequest(paramValue(req, 'id'));
    res.json(item);
  })
);

router.post(
  '/:id/approve',
  authorize('approval.act'),
  handle(async (req, res) => {
    const comment = typeof req.body?.comment === 'string' ? req.body.comment : undefined;
    const request = await approveRequest(paramValue(req, 'id'), actorOf(req), comment);
    res.json(request);
  })
);

router.post(
  '/:id/reject',
  authorize('approval.act'),
  handle(async (req, res) => {
    const comment = typeof req.body?.comment === 'string' ? req.body.comment : '';
    if (!comment.trim()) {
      return res.status(400).json({ error: 'A comment is required to reject a request' });
    }
    const request = await rejectRequest(paramValue(req, 'id'), actorOf(req), comment);
    res.json(request);
  })
);

router.post(
  '/:id/return',
  authorize('approval.act'),
  handle(async (req, res) => {
    const comment = typeof req.body?.comment === 'string' ? req.body.comment : '';
    if (!comment.trim()) {
      return res.status(400).json({ error: 'A comment is required to return a request' });
    }
    const request = await returnRequest(paramValue(req, 'id'), actorOf(req), comment);
    res.json(request);
  })
);

export default router;
