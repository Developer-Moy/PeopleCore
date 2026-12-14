import type { Request } from 'express';
import type { Types } from 'mongoose';
import AuditLog, { type AuditCategory } from '../models/AuditLog.js';
import { errorMessage } from './http.js';

const SECRET_KEYS = /password|token|secret|hash|otp|mfa/i;

function scrub(obj: unknown): unknown {
  if (!obj || typeof obj !== 'object') return obj;
  const out: Record<string, unknown> | unknown[] = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEYS.test(k)) continue;
    (out as Record<string, unknown>)[k] = v && typeof v === 'object' && !(v instanceof Date) ? scrub(v) : v;
  }
  return out;
}

export interface AuditEvent {
  action: string;
  category: AuditCategory;
  entity?: string;
  entityId?: unknown;
  outcome?: 'success' | 'failure' | 'denied';
  before?: unknown;
  after?: unknown;
  note?: string;
  actor?: Types.ObjectId | null;
  actorEmail?: string;
}

/** Write an audit event. Never throws: an audit failure is logged, not surfaced. */
export async function audit(req: Request | null, { action, category, entity, entityId, outcome = 'success', before, after, note, actor, actorEmail }: AuditEvent): Promise<void> {
  try {
    await AuditLog.create({
      actor: actor ?? req?.user?._id,
      actorEmail: actorEmail ?? req?.user?.email,
      action,
      category,
      entity,
      entityId: entityId ? String(entityId) : undefined,
      outcome,
      before: scrub(before),
      after: scrub(after),
      ip: req?.ip,
      note,
    });
  } catch (err) {
    console.error('[audit] failed to write event', action, errorMessage(err));
  }
}
