import type { Types } from 'mongoose';
import { ApprovalRequest, Delegation } from '../models/Workflow.js';
import User from '../models/User.js';
import { audit } from '../utils/audit.js';
import { notify } from '../utils/notify.js';
import { markRunApproved, markRunReturned } from './payroll.js';

// Local error class until utils/http.ts lands on main.
// TODO: replace with HttpError / badRequest / forbidden / notFound from ../utils/http.js
export class ApprovalServiceError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApprovalServiceError';
    this.status = status;
  }
}

export interface ApprovalUser {
  _id: Types.ObjectId | string;
  email?: string;
  roles: readonly string[];
  employee?: Types.ObjectId | string | null;
}

export interface ApprovalActor {
  userId: string;
  email?: string;
  roles: readonly string[];
  employeeId?: string | null;
}

export interface ApprovalStepInput {
  label?: string;
  approver?: Types.ObjectId | string;
  approverRole?: string;
  dueAt?: Date;
}

export interface CreateApprovalInput {
  type: string;
  title: string;
  summary?: string;
  requester?: Types.ObjectId | string;
  requestedBy?: Types.ObjectId | string;
  ref?: { model: string; id: Types.ObjectId | string };
  payload?: unknown;
  sensitive?: boolean;
  steps?: ApprovalStepInput[];
}

export interface CreateDelegationInput {
  toUserId: string;
  startDate: string | Date;
  endDate: string | Date;
  types?: string[];
}

// Default 24-hour SLA window for pending approvals (BR-09).
const DEFAULT_SLA_WINDOW_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Non-Throwing Notification & Audit Helpers
// ---------------------------------------------------------------------------

async function safeNotify(payload: {
  userId?: Types.ObjectId | string | null;
  event: string;
  title: string;
  body: string;
  link?: string;
}): Promise<void> {
  // Notification failure must never break an approval decision (FR-NOT-02).
  await notify(payload.event, payload.userId, {
    title: payload.title,
    body: payload.body,
    link: payload.link ?? '/approvals',
  });
}

async function safeAudit(
  action: string,
  requestId: unknown,
  actor?: Partial<ApprovalActor>,
  extra?: { before?: unknown; after?: unknown; note?: string }
): Promise<void> {
  await audit(null, {
    action,
    category: 'approval',
    entity: 'ApprovalRequest',
    entityId: requestId,
    actor: (actor?.userId as Types.ObjectId | undefined) ?? null,
    actorEmail: actor?.email,
    before: extra?.before,
    after: extra?.after,
    note: extra?.note,
  });
}

// ---------------------------------------------------------------------------
// Inbox Filter (Imported by routes/dashboard.ts)
// ---------------------------------------------------------------------------

function buildStepTargets(user: { roles: readonly string[]; employee?: unknown }) {
  const targets: Record<string, unknown>[] = [];
  if (user.employee) {
    targets.push({ approver: user.employee });
  }
  if (user.roles.length > 0) {
    targets.push({ approverRole: { $in: [...user.roles] } });
  }
  return targets;
}

/**
 * Synchronous Mongoose filter for dashboard.ts and inbox queries.
 * Excludes the user's own requests so self-approval never appears as actionable.
 */
export function inboxFilter(user: ApprovalUser): Record<string, unknown> {
  const stepTargets = buildStepTargets(user);
  if (stepTargets.length === 0) {
    return { _id: null };
  }

  const filter: Record<string, unknown> = {
    status: { $in: ['pending', 'escalated'] },
    steps: {
      $elemMatch: {
        status: { $in: ['pending', 'escalated'] },
        $or: stepTargets,
      },
    },
  };

  if (user.employee) {
    filter.requester = { $ne: user.employee };
  }
  if (user._id) {
    filter.requestedBy = { $ne: user._id };
  }

  return filter;
}

// ---------------------------------------------------------------------------
// Delegation Lookup & Management
// ---------------------------------------------------------------------------

/**
 * Follow any active delegation for an approver and request type.
 */
export async function findEffectiveApprover(
  userId: string,
  type: string
): Promise<{ userId: string; delegatedFrom: string | null }> {
  const now = new Date();
  const delegation = await Delegation.findOne({
    fromUserId: userId,
    active: true,
    startDate: { $lte: now },
    endDate: { $gte: now },
    $or: [{ types: { $size: 0 } }, { types: type }],
  }).lean();

  if (!delegation) {
    return { userId, delegatedFrom: null };
  }
  return {
    userId: String(delegation.toUserId),
    delegatedFrom: userId,
  };
}

async function activeIncomingDelegations(toUserId: Types.ObjectId | string) {
  const now = new Date();
  return Delegation.find({
    toUserId,
    active: true,
    startDate: { $lte: now },
    endDate: { $gte: now },
  }).lean();
}

export async function createDelegation(
  fromUserId: string,
  input: CreateDelegationInput,
  actorEmail?: string
) {
  if (!input.toUserId) {
    throw new ApprovalServiceError(400, 'Delegate user (toUserId) is required');
  }
  if (String(input.toUserId) === String(fromUserId)) {
    throw new ApprovalServiceError(400, 'You cannot delegate approvals to yourself');
  }

  const startDate = new Date(input.startDate);
  const endDate = new Date(input.endDate);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new ApprovalServiceError(400, 'Valid startDate and endDate are required');
  }
  if (endDate < startDate) {
    throw new ApprovalServiceError(400, 'End date cannot be earlier than start date');
  }

  const delegation = await Delegation.create({
    fromUserId,
    toUserId: input.toUserId,
    startDate,
    endDate,
    types: Array.isArray(input.types) ? input.types : [],
    active: true,
  });

  await safeAudit('approval.delegation_create', delegation._id, {
    userId: fromUserId,
    email: actorEmail,
  }, {
    after: { toUserId: input.toUserId, startDate, endDate, types: delegation.types },
  });

  return delegation;
}

export async function listDelegations(userId: string) {
  return Delegation.find({
    $or: [{ fromUserId: userId }, { toUserId: userId }],
  })
    .sort({ createdAt: -1 })
    .lean();
}

export async function removeDelegation(
  delegationId: string,
  actorUserId: string,
  actorEmail?: string
) {
  const delegation = await Delegation.findById(delegationId);
  if (!delegation) {
    throw new ApprovalServiceError(404, 'Delegation not found');
  }
  if (String(delegation.fromUserId) !== String(actorUserId)) {
    throw new ApprovalServiceError(403, 'Only the delegator can remove this delegation');
  }

  delegation.active = false;
  await delegation.save();

  await safeAudit('approval.delegation_remove', delegation._id, {
    userId: actorUserId,
    email: actorEmail,
  });

  return { deleted: true };
}

// ---------------------------------------------------------------------------
// Request Creation & Queries
// ---------------------------------------------------------------------------

export async function createApprovalRequest(
  input: CreateApprovalInput,
  actor?: Partial<ApprovalActor>
) {
  const defaultDue = new Date(Date.now() + DEFAULT_SLA_WINDOW_MS);
  const steps = (input.steps ?? []).map((step) => ({
    label: step.label || 'Approval',
    approver: step.approver,
    approverRole: step.approverRole,
    status: 'pending' as const,
    dueAt: step.dueAt ?? defaultDue,
  }));

  const request = await ApprovalRequest.create({
    type: input.type,
    title: input.title,
    summary: input.summary,
    requester: input.requester,
    requestedBy: input.requestedBy ?? actor?.userId,
    ref: input.ref,
    payload: input.payload,
    sensitive: Boolean(input.sensitive),
    status: 'pending',
    currentStep: 0,
    steps,
    dueAt: steps[0]?.dueAt ?? defaultDue,
    history: [
      {
        actor: actor?.userId,
        actorEmail: actor?.email,
        action: 'submitted',
        at: new Date(),
      },
    ],
  });

  await safeAudit('approval.create', request._id, actor, {
    after: { type: request.type, title: request.title },
  });

  return request;
}

// Alias used by attendance/leave branches.
export const createApproval = createApprovalRequest;

function requestMatchesCategory(type: string, category: string): boolean {
  if (!category || category === 'all') return true;
  if (category === 'attendance') {
    return type === 'attendance_correction' || type === 'overtime' || type === 'attendance';
  }
  if (category === 'payroll') {
    return type === 'payroll' || type === 'loan' || type === 'profile_change';
  }
  return type === category;
}

async function fetchActionableRequests(user: ApprovalUser) {
  const incoming = await activeIncomingDelegations(user._id);
  const delegatorIds = incoming.map((d) => d.fromUserId);
  const delegators = delegatorIds.length
    ? await User.find({ _id: { $in: delegatorIds } }, '_id roles employee').lean()
    : [];

  const orClauses: Record<string, unknown>[] = [];
  const ownTargets = buildStepTargets(user);
  if (ownTargets.length > 0) {
    orClauses.push({
      steps: {
        $elemMatch: {
          status: { $in: ['pending', 'escalated'] },
          $or: ownTargets,
        },
      },
    });
  }

  for (const delegation of incoming) {
    const delegator = delegators.find((u) => String(u._id) === String(delegation.fromUserId));
    if (!delegator) continue;
    const targets = buildStepTargets(delegator);
    if (targets.length === 0) continue;

    const clause: Record<string, unknown> = {
      steps: {
        $elemMatch: {
          status: { $in: ['pending', 'escalated'] },
          $or: targets,
        },
      },
    };
    if (delegation.types.length > 0) {
      clause.type = { $in: delegation.types };
    }
    orClauses.push(clause);
  }

  if (orClauses.length === 0) return [];

  const filter: Record<string, unknown> = {
    status: { $in: ['pending', 'escalated'] },
    $or: orClauses,
  };
  if (user.employee) filter.requester = { $ne: user.employee };
  if (user._id) filter.requestedBy = { $ne: user._id };

  return ApprovalRequest.find(filter).sort({ createdAt: 1 }).lean();
}

export async function getInbox(
  user: ApprovalUser,
  options?: { type?: string; page?: number; limit?: number }
) {
  const allRequests = await fetchActionableRequests(user);
  const now = new Date();

  const counts = {
    all: allRequests.length,
    leave: allRequests.filter((r) => requestMatchesCategory(r.type, 'leave')).length,
    attendance: allRequests.filter((r) => requestMatchesCategory(r.type, 'attendance')).length,
    payroll: allRequests.filter((r) => requestMatchesCategory(r.type, 'payroll')).length,
  };

  const filtered = options?.type
    ? allRequests.filter((r) => requestMatchesCategory(r.type, options.type!))
    : allRequests;

  const page = Math.max(1, options?.page || 1);
  const limit = Math.min(100, Math.max(1, options?.limit || 20));
  const skip = (page - 1) * limit;
  const paged = filtered.slice(skip, skip + limit);

  const items = paged.map((r) => {
    const step = r.steps?.[r.currentStep ?? 0];
    const dueAt = step?.dueAt ?? r.dueAt;
    const isOverdue = Boolean(dueAt && new Date(dueAt) < now) || r.status === 'escalated';
    return {
      id: r._id,
      type: r.type,
      title: r.title,
      subtitle: r.summary || step?.label || '',
      step: (r.currentStep ?? 0) + 1,
      totalSteps: r.steps?.length ?? 1,
      status: r.status,
      requestedBy: r.requestedBy ?? r.requester,
      createdAt: r.createdAt,
      dueAt,
      isOverdue,
    };
  });

  return {
    items,
    counts,
    total: filtered.length,
    page,
    pages: Math.ceil(filtered.length / limit),
  };
}

export async function getSummary(user: ApprovalUser) {
  const items = await fetchActionableRequests(user);
  const now = new Date();

  let leave = 0;
  let timeCorrections = 0;
  let slaAlerts = 0;

  for (const item of items) {
    if (requestMatchesCategory(item.type, 'leave')) leave += 1;
    if (requestMatchesCategory(item.type, 'attendance')) timeCorrections += 1;
    const step = item.steps?.[item.currentStep ?? 0];
    const dueAt = step?.dueAt ?? item.dueAt;
    if (item.status === 'escalated' || (dueAt && new Date(dueAt) < now)) {
      slaAlerts += 1;
    }
  }

  return {
    pendingInbox: items.length,
    leave,
    timeCorrections,
    slaAlerts,
  };
}

export async function getRequest(requestId: string) {
  const request = await ApprovalRequest.findById(requestId).lean();
  if (!request) {
    throw new ApprovalServiceError(404, 'Approval request not found');
  }
  return request;
}

// ---------------------------------------------------------------------------
// Decisions (Self-Approval & Current-Step Authority Rules)
// ---------------------------------------------------------------------------

/**
 * Self-approval is always forbidden (FR-AUTH-09, BR-06) and checked FIRST
 * before any role or step checks run.
 */
function assertNotSelfApproval(
  request: InstanceType<typeof ApprovalRequest>,
  actor: ApprovalActor
): void {
  if (request.requestedBy && String(request.requestedBy) === String(actor.userId)) {
    throw new ApprovalServiceError(403, 'You cannot approve or decide your own request');
  }
  if (
    actor.employeeId &&
    request.requester &&
    String(request.requester) === String(actor.employeeId)
  ) {
    throw new ApprovalServiceError(403, 'You cannot approve or decide your own request');
  }
}

async function assertCanActOnCurrentStep(
  request: InstanceType<typeof ApprovalRequest>,
  actor: ApprovalActor
): Promise<void> {
  const step = request.steps?.[request.currentStep ?? 0];
  if (!step) return;

  if (step.approver && actor.employeeId && String(step.approver) === String(actor.employeeId)) {
    return;
  }
  if (step.approverRole && actor.roles.includes(step.approverRole)) {
    return;
  }

  // Also check if another approver delegated this request type to the actor.
  const incoming = await activeIncomingDelegations(actor.userId);
  for (const delegation of incoming) {
    const typeAllowed = delegation.types.length === 0 || delegation.types.includes(request.type);
    if (!typeAllowed) continue;

    const delegator = await User.findById(delegation.fromUserId, 'roles employee').lean();
    if (!delegator) continue;

    if (step.approver && delegator.employee && String(step.approver) === String(delegator.employee)) {
      return;
    }
    if (step.approverRole && (delegator.roles as string[]).includes(step.approverRole)) {
      return;
    }
  }

  throw new ApprovalServiceError(403, 'Only the assigned current-step approver or delegate can act');
}

async function notifyRequesterDecision(
  request: InstanceType<typeof ApprovalRequest>,
  decision: 'approved' | 'rejected' | 'returned',
  actor: ApprovalActor
) {
  let targetUserId = request.requestedBy;
  if (!targetUserId && request.requester) {
    const userDoc = await User.findOne({ employee: request.requester }, '_id').lean();
    targetUserId = userDoc?._id;
  }
  await safeNotify({
    userId: targetUserId,
    event: 'approval.decision',
    title: `${request.title} was ${decision}`,
    body: `Your request "${request.title}" was ${decision} by ${actor.email || 'approver'}.`,
  });
}

export async function approveRequest(
  requestId: string,
  actor: ApprovalActor,
  comment?: string
) {
  const request = await ApprovalRequest.findById(requestId);
  if (!request) throw new ApprovalServiceError(404, 'Approval request not found');

  // Always check self-approval first (FR-AUTH-09, BR-06).
  assertNotSelfApproval(request, actor);

  if (request.status !== 'pending' && request.status !== 'escalated') {
    throw new ApprovalServiceError(400, `Request is already "${request.status}"`);
  }
  await assertCanActOnCurrentStep(request, actor);

  const stepIndex = request.currentStep ?? 0;
  const step = request.steps[stepIndex];
  const now = new Date();

  if (step) {
    step.status = 'approved';
    step.decidedBy = actor.userId as unknown as Types.ObjectId;
    step.decidedAt = now;
    if (comment) step.comment = comment;
  }

  request.history.push({
    actor: actor.userId,
    actorEmail: actor.email,
    action: 'approved',
    comment,
    at: now,
  });

  const isLastStep = stepIndex + 1 >= request.steps.length;
  if (!isLastStep) {
    request.currentStep = stepIndex + 1;
    request.status = 'pending';
    await request.save();
  } else {
    request.status = 'approved';
    await request.save();

    if (request.type === 'payroll' && request.ref?.id) {
      await markRunApproved(String(request.ref.id), actor.userId, actor.email);
    }
  }

  await safeAudit('approval.approve', request._id, actor, {
    after: { status: request.status, step: stepIndex + 1, comment },
  });
  await notifyRequesterDecision(request, 'approved', actor);

  return request;
}

async function finalizeNegativeDecision(
  requestId: string,
  actor: ApprovalActor,
  comment: string,
  decision: 'rejected' | 'returned'
) {
  if (!comment || !comment.trim()) {
    throw new ApprovalServiceError(
      400,
      `A comment is required to ${decision === 'rejected' ? 'reject' : 'return'} a request`
    );
  }

  const request = await ApprovalRequest.findById(requestId);
  if (!request) throw new ApprovalServiceError(404, 'Approval request not found');

  // Always check self-approval first (FR-AUTH-09, BR-06).
  assertNotSelfApproval(request, actor);

  if (request.status !== 'pending' && request.status !== 'escalated') {
    throw new ApprovalServiceError(400, `Request is already "${request.status}"`);
  }
  await assertCanActOnCurrentStep(request, actor);

  const step = request.steps[request.currentStep ?? 0];
  const now = new Date();
  const cleanComment = comment.trim();

  if (step) {
    step.status = decision;
    step.decidedBy = actor.userId as unknown as Types.ObjectId;
    step.decidedAt = now;
    step.comment = cleanComment;
  }
  request.status = decision;
  request.history.push({
    actor: actor.userId,
    actorEmail: actor.email,
    action: decision,
    comment: cleanComment,
    at: now,
  });
  await request.save();

  if (request.type === 'payroll' && request.ref?.id) {
    await markRunReturned(String(request.ref.id), actor.userId, actor.email, cleanComment);
  }

  await safeAudit(
    decision === 'rejected' ? 'approval.reject' : 'approval.return',
    request._id,
    actor,
    { after: { status: decision, comment: cleanComment } }
  );
  await notifyRequesterDecision(request, decision, actor);

  return request;
}

export async function rejectRequest(
  requestId: string,
  actor: ApprovalActor,
  comment: string
) {
  return finalizeNegativeDecision(requestId, actor, comment, 'rejected');
}

export async function returnRequest(
  requestId: string,
  actor: ApprovalActor,
  comment: string
) {
  return finalizeNegativeDecision(requestId, actor, comment, 'returned');
}

// ---------------------------------------------------------------------------
// SLA Escalation (Called by Worker)
// ---------------------------------------------------------------------------

export async function escalateOverdueRequests(): Promise<{ escalated: number }> {
  const now = new Date();
  const pending = await ApprovalRequest.find({ status: 'pending' });
  let escalated = 0;

  for (const request of pending) {
    const step = request.steps?.[request.currentStep ?? 0];
    const dueAt = step?.dueAt ?? request.dueAt;
    if (!dueAt || new Date(dueAt) >= now) continue;

    request.status = 'escalated';
    if (step) step.status = 'escalated';
    request.history.push({
      action: 'escalated',
      comment: 'SLA deadline exceeded (24h)',
      at: now,
    });
    await request.save();
    escalated += 1;

    await safeAudit('approval.escalate', request._id, undefined, {
      after: { status: 'escalated' },
    });

    if (request.requestedBy) {
      await safeNotify({
        userId: request.requestedBy,
        event: 'approval.escalated',
        title: `SLA Escalation: ${request.title}`,
        body: `Approval request "${request.title}" passed its 24h SLA and was escalated.`,
      });
    }
  }

  return { escalated };
}
