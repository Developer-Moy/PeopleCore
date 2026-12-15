import type { Types } from 'mongoose';
import { getDefaultTemplate, normalizeEventKey } from '../config/notifications.js';
import { Notification, NotificationTemplate } from '../models/Workflow.js';
import User, { type ChannelPrefs } from '../models/User.js';
import type { Role } from '../config/permissions.js';
import { escalateOverdueRequests } from '../services/approvals.js';

const MAX_EMAIL_ATTEMPTS = 3;
const WORKER_INTERVAL_MS = 30_000;

/**
 * Fill {{variable}} placeholders in a template string using sampleData.
 * Missing variables stay as {{key}} so template previews reveal typos clearly.
 */
export function renderTemplate(
  template: string,
  sampleData: Record<string, unknown> = {}
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const value = sampleData[key];
    if (value === undefined || value === null) return `{{${key}}}`;
    return String(value);
  });
}

/**
 * Single email delivery stub (IF-EMAIL-01).
 * Plug in your SMTP transport (e.g. Nodemailer) or transactional API (SES, Resend, SendGrid) here.
 */
export async function sendEmail(to: string, subject: string, body: string): Promise<void> {
  console.log(`[email] to=${to} subject="${subject}" body="${body}"`);
}

async function resolveTemplate(eventKey: string) {
  const normalized = normalizeEventKey(eventKey);
  const dbTemplate = await NotificationTemplate.findOne({
    event: { $in: [eventKey, normalized] },
    active: true,
  })
    .sort({ version: -1 })
    .lean();

  if (dbTemplate) {
    return {
      subject: dbTemplate.subject,
      body: dbTemplate.body,
      channel: dbTemplate.channel ?? 'both',
      mandatory: Boolean(dbTemplate.mandatory),
      link: getDefaultTemplate(eventKey)?.link ?? '/',
    };
  }

  return getDefaultTemplate(eventKey);
}

/**
 * Queue an in-app and/or email notification for a user.
 * Wrapped in try/catch so notification errors NEVER break a business action (FR-NOT-02).
 */
export async function notify(
  eventKey: string,
  userId: string | Types.ObjectId | null | undefined,
  data: Record<string, unknown> = {}
): Promise<void> {
  if (!userId) return;

  try {
    const template = await resolveTemplate(eventKey);
    const subjectTpl = template?.subject ?? String(data.title || eventKey);
    const bodyTpl = template?.body ?? String(data.body || '');

    const title = renderTemplate(subjectTpl, data);
    const body = renderTemplate(bodyTpl, data);
    const link = typeof data.link === 'string' ? data.link : template?.link ?? '/';

    // Mandatory notices always send; optional ones respect per-user channel settings (FR-NOT-05).
    const user = await User.findById(userId, 'notificationPrefs').lean();
    const prefs = (user?.notificationPrefs || {}) as ChannelPrefs;
    const eventPref = prefs[eventKey] ?? prefs[normalizeEventKey(eventKey)];
    const mandatory = Boolean(template?.mandatory);

    const sendInApp = mandatory || (eventPref?.inApp ?? true);
    const sendMail = mandatory || (eventPref?.email ?? true);
    if (!sendInApp && !sendMail) return;

    await Notification.create({
      user: userId,
      event: eventKey,
      title,
      body,
      link,
      channel: template?.channel ?? 'both',
      read: !sendInApp,
      email: {
        status: sendMail ? 'queued' : 'skipped',
        attempts: 0,
      },
    });
  } catch (err) {
    console.error('[notify] failed to queue notification (non-blocking):', eventKey, err);
  }
}

/**
 * Compatibility helper for attendance/leave modules: notify users linked to employee IDs.
 */

/**
 * Compatibility helper for milestone alerts: notify explicit user IDs with optional dedupe key.
 */
export async function notifyUsers(
  userIds: Array<string | Types.ObjectId | null | undefined>,
  payload: { event: string; title: string; body?: string; link?: string; key?: string }
): Promise<number> {
  const ids = [...new Set(userIds.filter(Boolean).map(String))];
  if (!ids.length) return 0;
  let count = 0;
  for (const id of ids) {
    if (payload.key && (await Notification.exists({ user: id, key: payload.key }))) continue;
    await notify(payload.event, id, {
      title: payload.title,
      body: payload.body ?? '',
      link: payload.link,
    });
    if (payload.key) {
      await Notification.updateOne({ user: id, event: payload.event, title: payload.title, key: { $exists: false } }, { $set: { key: payload.key } });
    }
    count += 1;
  }
  return count;
}

export async function notifyEmployees(
  employeeIds: Array<string | Types.ObjectId>,
  payload: { event: string; title: string; body?: string; link?: string }
): Promise<void> {
  if (!employeeIds.length) return;
  try {
    const users = await User.find({ employee: { $in: employeeIds }, status: 'active' }, '_id').lean();
    for (const user of users) {
      await notify(payload.event, user._id, {
        title: payload.title,
        body: payload.body ?? '',
        link: payload.link,
      });
    }
  } catch (err) {
    console.error('[notify] notifyEmployees failed (non-blocking):', err);
  }
}

/**
 * Compatibility helper for attendance/leave modules: notify active users holding a role.
 */
export async function notifyRole(
  role: string,
  payload: { event: string; title: string; body?: string; link?: string }
): Promise<void> {
  try {
    const users = await User.find({ roles: role as Role, status: 'active' }, '_id').lean();
    for (const user of users) {
      await notify(payload.event, user._id, {
        title: payload.title,
        body: payload.body ?? '',
        link: payload.link,
      });
    }
  } catch (err) {
    console.error('[notify] notifyRole failed (non-blocking):', err);
  }
}

/**
 * Process queued email notifications once, retrying up to MAX_EMAIL_ATTEMPTS before failing.
 */
export async function processNotificationQueue(
  maxBatch = 25
): Promise<{ sent: number; failed: number }> {
  const queued = await Notification.find({ 'email.status': 'queued' })
    .sort({ createdAt: 1 })
    .limit(maxBatch);

  let sent = 0;
  let failed = 0;

  for (const doc of queued) {
    const recipient = await User.findById(doc.user, 'email').lean();
    if (!recipient?.email) {
      doc.set('email.status', 'failed');
      doc.set('email.lastError', 'Recipient email not found');
      await doc.save();
      failed += 1;
      continue;
    }

    try {
      await sendEmail(recipient.email, doc.title, doc.body || '');
      doc.set('email.status', 'sent');
      doc.set('email.sentAt', new Date());
      await doc.save();
      sent += 1;
    } catch (err) {
      const nextAttempts = (doc.email?.attempts ?? 0) + 1;
      const message = err instanceof Error ? err.message : 'Email delivery error';
      doc.set('email.attempts', nextAttempts);
      doc.set('email.lastError', message);
      if (nextAttempts >= MAX_EMAIL_ATTEMPTS) {
        doc.set('email.status', 'failed');
        failed += 1;
      }
      await doc.save();
    }
  }

  return { sent, failed };
}

/**
 * Start the 30-second background worker that delivers queued emails and escalates overdue approvals.
 */
export function startNotificationWorker(intervalMs = WORKER_INTERVAL_MS): () => void {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await processNotificationQueue();
      await escalateOverdueRequests();
    } catch (err) {
      console.error('[notify] worker tick error:', err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, intervalMs);
  // Allow Node to exit cleanly during shutdown or tests without waiting for the timer.
  timer.unref?.();

  return () => clearInterval(timer);
}

// Alias imported by server/src/index.ts.
export const startEmailWorker = startNotificationWorker;
