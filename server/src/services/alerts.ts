import type { Types } from 'mongoose';
import Employee from '../models/Employee.js';
import { errorMessage } from '../utils/http.js';
import User from '../models/User.js';
import { ApprovalRequest } from '../models/Workflow.js';
import { notifyUsers } from '../utils/notify.js';
import { dateRangeLabel } from '../utils/dates.js';

/**
 * Milestone alerts (FR-NOT-04): probation reviews, contract end dates, document
 * expiry, and approvals past their SLA. Every alert carries a dedupe key, so the
 * job is safe to run as often as needed; each person is told once per milestone.
 * Look-ahead windows are draft policy values pending DataPollex approval.
 */
export const ALERT_WINDOWS = { probationDays: 14, contractDays: 30, documentDays: 30 };

const DAY = 864e5;
const iso = (d: Date | string): string => new Date(d).toISOString().slice(0, 10);
const label = (d: Date | string): string => dateRangeLabel(iso(d));

export interface AlertCounts {
  probation: number;
  contract: number;
  documents: number;
  approvals: number;
}
export type AlertRun = AlertCounts & { at: Date };

let lastRun: AlertRun | null = null;
export const alertStatus = () => lastRun;

async function usersFor({ employees = [], roles = [] }: { employees?: Array<Types.ObjectId | null | undefined>; roles?: string[] }): Promise<Types.ObjectId[]> {
  const or: Record<string, unknown>[] = [];
  const ids = employees.filter((e): e is Types.ObjectId => !!e);
  if (ids.length) or.push({ employee: { $in: ids } });
  if (roles.length) or.push({ roles: { $in: roles } });
  if (!or.length) return [];
  return (await User.find({ status: 'active', $or: or }, '_id').lean()).map((u) => u._id);
}

export async function runMilestoneAlerts(now: Date = new Date()): Promise<AlertRun> {
  const counts: AlertCounts = { probation: 0, contract: 0, documents: 0, approvals: 0 };
  const within = (days: number): Date => new Date(now.getTime() + days * DAY);

  // Probation reviews: the manager and HR (confirmation decision).
  const probation = await Employee.find({ status: 'probation', probationEndDate: { $lte: within(ALERT_WINDOWS.probationDays) } }, 'firstName lastName manager probationEndDate').lean();
  for (const e of probation) {
    const end = e.probationEndDate!;
    const overdue = end < now;
    counts.probation += await notifyUsers(await usersFor({ employees: [e.manager], roles: ['HR_ADMIN'] }), {
      event: 'probation.due',
      title: `Probation review ${overdue ? 'overdue' : 'due'}: ${e.firstName} ${e.lastName}`,
      body: `Probation ends ${label(end)}. Confirm, extend or end employment.`,
      link: `/employees/${e._id}`,
      key: `probation:${e._id}:${iso(end)}`,
    });
  }

  // Contract end dates: the manager and HR (renew or separate).
  const contracts = await Employee.find({ status: { $in: ['probation', 'active', 'notice'] }, contractEndDate: { $lte: within(ALERT_WINDOWS.contractDays) } }, 'firstName lastName manager contractEndDate').lean();
  for (const e of contracts) {
    const end = e.contractEndDate!;
    counts.contract += await notifyUsers(await usersFor({ employees: [e.manager], roles: ['HR_ADMIN'] }), {
      event: 'contract.ending',
      title: `Contract ${end < now ? 'ended' : 'ending'}: ${e.firstName} ${e.lastName}`,
      body: `Contract end date ${label(end)}. Renew or start separation.`,
      link: `/employees/${e._id}`,
      key: `contract:${e._id}:${iso(end)}`,
    });
  }

  // Document expiry: the employee (to renew it) and HR.
  const docs = await Employee.find({ status: { $nin: ['exited', 'archived'] }, 'documents.expiresOn': { $lte: within(ALERT_WINDOWS.documentDays) } }, 'firstName lastName documents').lean();
  for (const e of docs) {
    for (const d of e.documents.filter((x) => x.expiresOn && x.expiresOn <= within(ALERT_WINDOWS.documentDays))) {
      const expires = d.expiresOn!;
      const expired = expires < now;
      counts.documents += await notifyUsers(await usersFor({ employees: [e._id], roles: ['HR_ADMIN'] }), {
        event: 'document.expiring',
        title: `${d.name} ${expired ? 'has expired' : 'is expiring'}: ${e.firstName} ${e.lastName}`,
        body: `${expired ? 'Expired' : 'Expires'} ${label(expires)}. Upload a renewed copy.`,
        link: `/employees/${e._id}`,
        key: `document:${d._id}:${iso(expires)}`,
      });
    }
  }

  // Approvals past their SLA: remind whoever must act on the current step.
  const overdue = await ApprovalRequest.find({ status: 'pending' }).lean();
  for (const a of overdue) {
    const step = a.steps[a.currentStep];
    if (!step?.dueAt || step.dueAt > now) continue;
    const targets = step.approverRole ? await usersFor({ roles: [step.approverRole] }) : await usersFor({ employees: [step.delegateTo || step.approver] });
    // Never remind the requester about their own request (FR-AUTH-09).
    const requesterUsers = new Set((await usersFor({ employees: [a.requester] })).map(String));
    counts.approvals += await notifyUsers(targets.filter((u) => !requesterUsers.has(String(u))), {
      event: 'approval.overdue',
      title: `Overdue approval: ${a.title}`,
      body: `${step.label || 'Approval step'} was due ${label(step.dueAt)}.`,
      link: '/approvals',
      key: `approval-overdue:${a._id}:${a.currentStep}`,
    });
  }

  lastRun = { at: new Date(), ...counts };
  return lastRun;
}

export function startAlertScheduler({ intervalMs = 6 * 3600e3, firstRunMs = 10e3 } = {}) {
  const run = () => runMilestoneAlerts().catch((e) => console.error('[alerts]', errorMessage(e)));
  setTimeout(run, firstRunMs).unref();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return timer;
}
