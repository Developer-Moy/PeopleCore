// Plain notification event catalog and default templates (FR-NOT-01..05).
// Templates use {{variable}} placeholders and can be overridden in NotificationTemplate.

export const NOTIFICATION_EVENTS = {
  APPROVAL_SUBMITTED: 'approval_submitted',
  APPROVAL_DECIDED: 'approval_decided',
  APPROVAL_OVERDUE: 'approval_overdue',
  PAYSLIP_PUBLISHED: 'payslip_published',
  PAYROLL_SUBMITTED: 'payroll_submitted',
  PAYROLL_APPROVED: 'payroll_approved',
  PAYROLL_RETURNED: 'payroll_returned',
  PAYROLL_LOCKED: 'payroll_locked',
} as const;

export type NotificationEventKey =
  (typeof NOTIFICATION_EVENTS)[keyof typeof NOTIFICATION_EVENTS];

export interface DefaultNotificationTemplate {
  event: NotificationEventKey;
  label: string;
  subject: string;
  body: string;
  channel: 'in_app' | 'email' | 'both';
  mandatory: boolean;
  link: string;
}

export const DEFAULT_NOTIFICATION_TEMPLATES: Record<
  NotificationEventKey,
  DefaultNotificationTemplate
> = {
  [NOTIFICATION_EVENTS.APPROVAL_SUBMITTED]: {
    event: NOTIFICATION_EVENTS.APPROVAL_SUBMITTED,
    label: 'Approval Request Submitted',
    subject: 'Action needed: {{title}}',
    body: '{{requester}} submitted {{title}}. Review it in PeopleCore.',
    channel: 'both',
    mandatory: false,
    link: '/approvals',
  },
  [NOTIFICATION_EVENTS.APPROVAL_DECIDED]: {
    event: NOTIFICATION_EVENTS.APPROVAL_DECIDED,
    label: 'Approval Decision',
    subject: '{{title}} was {{status}}',
    body: 'Your request {{title}} was {{status}} by {{approver}}.',
    channel: 'both',
    mandatory: false,
    link: '/approvals',
  },
  [NOTIFICATION_EVENTS.APPROVAL_OVERDUE]: {
    event: NOTIFICATION_EVENTS.APPROVAL_OVERDUE,
    label: 'Approval SLA Escalation',
    subject: 'SLA Alert: {{title}} is overdue',
    body: 'Approval request {{title}} exceeded the 24h SLA and was escalated.',
    channel: 'both',
    mandatory: true,
    link: '/approvals',
  },
  [NOTIFICATION_EVENTS.PAYSLIP_PUBLISHED]: {
    event: NOTIFICATION_EVENTS.PAYSLIP_PUBLISHED,
    label: 'Payslip Published',
    subject: 'Your {{period}} payslip is ready',
    body: 'Your payslip for {{period}} ({{code}}) is now available in PeopleCore.',
    channel: 'both',
    // Payslip release is a critical payroll notice and cannot be muted (FR-NOT-05).
    mandatory: true,
    link: '/payroll',
  },
  [NOTIFICATION_EVENTS.PAYROLL_SUBMITTED]: {
    event: NOTIFICATION_EVENTS.PAYROLL_SUBMITTED,
    label: 'Payroll Run Submitted',
    subject: 'Payroll {{code}} awaiting approval',
    body: 'Payroll run {{code}} for {{period}} is ready for Finance Approver sign-off.',
    channel: 'both',
    mandatory: true,
    link: '/payroll',
  },
  [NOTIFICATION_EVENTS.PAYROLL_APPROVED]: {
    event: NOTIFICATION_EVENTS.PAYROLL_APPROVED,
    label: 'Payroll Run Approved',
    subject: 'Payroll {{code}} approved',
    body: 'Payroll run {{code}} was approved by {{approver}} and is ready to lock.',
    channel: 'both',
    mandatory: true,
    link: '/payroll',
  },
  [NOTIFICATION_EVENTS.PAYROLL_RETURNED]: {
    event: NOTIFICATION_EVENTS.PAYROLL_RETURNED,
    label: 'Payroll Run Returned',
    subject: 'Payroll {{code}} returned to review',
    body: 'Payroll run {{code}} was returned to review: {{reason}}',
    channel: 'both',
    mandatory: true,
    link: '/payroll',
  },
  [NOTIFICATION_EVENTS.PAYROLL_LOCKED]: {
    event: NOTIFICATION_EVENTS.PAYROLL_LOCKED,
    label: 'Payroll Run Locked',
    subject: 'Payroll {{code}} locked',
    body: 'Payroll run {{code}} is locked and employee payslips have been generated.',
    channel: 'both',
    mandatory: true,
    link: '/payroll',
  },
};

// Maps dotted event names from seed.ts and sibling modules to the catalog keys above.
export const EVENT_ALIASES: Record<string, NotificationEventKey> = {
  'approval.submitted': NOTIFICATION_EVENTS.APPROVAL_SUBMITTED,
  'approval.decision': NOTIFICATION_EVENTS.APPROVAL_DECIDED,
  'approval.escalated': NOTIFICATION_EVENTS.APPROVAL_OVERDUE,
  'payslip.published': NOTIFICATION_EVENTS.PAYSLIP_PUBLISHED,
  'payroll.submitted': NOTIFICATION_EVENTS.PAYROLL_SUBMITTED,
  'payroll.approved': NOTIFICATION_EVENTS.PAYROLL_APPROVED,
  'payroll.returned': NOTIFICATION_EVENTS.PAYROLL_RETURNED,
  'payroll.locked': NOTIFICATION_EVENTS.PAYROLL_LOCKED,
};

export function normalizeEventKey(eventKey: string): string {
  return EVENT_ALIASES[eventKey] ?? eventKey;
}

export function getDefaultTemplate(eventKey: string): DefaultNotificationTemplate | null {
  const key = normalizeEventKey(eventKey) as NotificationEventKey;
  return DEFAULT_NOTIFICATION_TEMPLATES[key] ?? null;
}
