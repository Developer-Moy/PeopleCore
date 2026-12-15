import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  Loan,
  PAYROLL_RUN_STATUSES,
  PayrollLine,
  PayrollRun,
  Payslip,
  SalaryAssignment,
  SalaryComponent,
  SalaryStructure,
} from '../models/Payroll.js';
import { ApprovalRequest } from '../models/Workflow.js';
import { authorize, can } from '../middleware/auth.js';
import { audit } from '../utils/audit.js';
import {
  PayrollServiceError,
  buildBankFileCsv,
  buildJournalCsv,
  calculateRun,
  cancelRun,
  createRun,
  getReconciliation,
  lockRun,
  moveRunToReview,
  publishPayslips,
  submitRunForApproval,
} from '../services/payroll.js';

const router = Router();
// Default 24-hour SLA window for loan approval requests (BR-09).
const DEFAULT_SLA_WINDOW_MS = 24 * 60 * 60 * 1000;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Local async wrapper until utils/http.ts (asyncHandler) lands on main.
function handle(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch((err: unknown) => {
      if (err instanceof PayrollServiceError) {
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

function actorOf(req: Request) {
  return { userId: String(req.user._id), email: req.user.email };
}

function paramId(req: Request): string {
  return String(req.params.id || '');
}

function parsePagination(query: Request['query']) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

// Owner can always read their own payslip; payroll staff need payroll.read.
function canReadPayslip(req: Request, payslipEmployeeId: unknown): boolean {
  if (req.user.employee && String(req.user.employee) === String(payslipEmployeeId)) {
    return true;
  }
  return can(req.user, 'payroll.read');
}

function escapeHtml(value: unknown): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
  };
  return String(value ?? '').replace(/[&<>"]/g, (ch) => entities[ch] ?? ch);
}

// ---------------------------------------------------------------------------
// 4.1 Payroll Runs
// ---------------------------------------------------------------------------

router.get(
  '/runs',
  authorize('payroll.read'),
  handle(async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) {
      filter.status = req.query.status;
    }

    const [runs, total] = await Promise.all([
      PayrollRun.find(filter).sort({ year: -1, month: -1 }).skip(skip).limit(limit).lean(),
      PayrollRun.countDocuments(filter),
    ]);

    const items = runs.map((run) => ({
      id: run._id,
      code: run.code,
      period: run.period || `${run.year}-${String(run.month).padStart(2, '0')}`,
      status: run.status,
      employeeCount: run.totals?.employees ?? run.lines?.length ?? 0,
      grossTotal: run.totals?.gross ?? 0,
      netTotal: run.totals?.net ?? 0,
    }));

    res.json({ items, total, page, pages: Math.ceil(total / limit) });
  })
);

router.post(
  '/runs',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const period = typeof req.body?.period === 'string' ? req.body.period.trim() : '';
    if (!period) {
      return res.status(400).json({ error: 'period is required (YYYY-MM)' });
    }

    const actor = actorOf(req);
    const run = await createRun(period, actor.userId, actor.email);
    res.status(201).json(run);
  })
);

router.get(
  '/runs/:id',
  authorize('payroll.read'),
  handle(async (req, res) => {
    const run = await PayrollRun.findById(paramId(req)).lean();
    if (!run) return res.status(404).json({ error: 'Payroll run not found' });

    const steps = PAYROLL_RUN_STATUSES.filter((s) => s !== 'cancelled').map((step) => ({
      status: step,
      current: run.status === step,
    }));

    res.json({
      id: run._id,
      code: run.code,
      period: run.period || `${run.year}-${String(run.month).padStart(2, '0')}`,
      status: run.status,
      preparedBy: run.preparedBy,
      approvedBy: run.approvedBy,
      lockedAt: run.lockedAt,
      publishedAt: run.publishedAt,
      summary: {
        gross: run.totals?.gross ?? 0,
        deductions: run.totals?.deductions ?? 0,
        net: run.totals?.net ?? 0,
        exceptions: run.exceptionCount ?? 0,
      },
      steps,
    });
  })
);

router.post(
  '/runs/:id/calculate',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const run = await calculateRun(paramId(req), actorOf(req));
    res.json(run);
  })
);

router.post(
  '/runs/:id/review',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const run = await moveRunToReview(paramId(req), actorOf(req));
    res.json(run);
  })
);

router.post(
  '/runs/:id/submit',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const actor = actorOf(req);
    const result = await submitRunForApproval(paramId(req), actor.userId, actor.email);
    res.json(result);
  })
);

router.post(
  '/runs/:id/lock',
  authorize('payroll.approve'),
  handle(async (req, res) => {
    const actor = actorOf(req);
    const run = await lockRun(paramId(req), actor.userId, actor.email);
    res.json(run);
  })
);

router.post(
  '/runs/:id/cancel',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason) {
      return res.status(400).json({ error: 'Cancellation reason is required' });
    }

    const actor = actorOf(req);
    const run = await cancelRun(paramId(req), reason, actor.userId, actor.email);
    res.json(run);
  })
);

// ---------------------------------------------------------------------------
// 4.2 Lines, Exceptions & Reconciliation
// ---------------------------------------------------------------------------

router.get(
  '/runs/:id/lines',
  authorize('payroll.read'),
  handle(async (req, res) => {
    const runId = paramId(req);
    const run = await PayrollRun.findById(runId).lean();
    if (!run) return res.status(404).json({ error: 'Payroll run not found' });

    const { page, limit, skip } = parsePagination(req.query);
    const checkFilter = typeof req.query.check === 'string' ? req.query.check : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const standaloneCount = await PayrollLine.countDocuments({ runId });
    if (standaloneCount > 0) {
      const filter: Record<string, unknown> = { runId };
      if (checkFilter) filter.check = checkFilter;
      if (search) filter.employeeName = new RegExp(escapeRegex(search), 'i');

      const [docs, total] = await Promise.all([
        PayrollLine.find(filter).sort({ employeeName: 1 }).skip(skip).limit(limit).lean(),
        PayrollLine.countDocuments(filter),
      ]);

      const items = docs.map((d) => ({
        id: d._id,
        employeeId: d.employeeId,
        employeeCode: d.employeeCode,
        employeeName: d.employeeName,
        gross: d.gross,
        deductions: d.totalDeductions,
        netPay: d.netPay,
        check: d.check,
        flags: d.flags,
        earnings: d.earnings,
        deductionItems: d.deductions,
      }));
      return res.json({ items, total, page, pages: Math.ceil(total / limit) });
    }

    // Fallback to embedded run.lines (e.g. seeded runs).
    let lines = [...(run.lines ?? [])];
    if (checkFilter) lines = lines.filter((l) => l.check === checkFilter);
    if (search) {
      lines = lines.filter(
        (l) =>
          (l.name || '').toLowerCase().includes(search) ||
          (l.employeeId || '').toLowerCase().includes(search)
      );
    }
    const total = lines.length;
    const items = lines.slice(skip, skip + limit).map((l) => ({
      id: l._id,
      employeeId: l.employee,
      employeeCode: l.employeeId,
      employeeName: l.name,
      gross: l.gross,
      deductions: l.totalDeductions,
      netPay: l.net,
      check: l.check,
      flags: l.flags,
      earnings: l.earnings,
      deductionItems: l.deductions,
      ytdNet: l.ytdNet,
    }));
    res.json({ items, total, page, pages: Math.ceil(total / limit) });
  })
);

router.get(
  '/runs/:id/exceptions',
  authorize('payroll.read'),
  handle(async (req, res) => {
    const run = await PayrollRun.findById(paramId(req)).lean();
    if (!run) return res.status(404).json({ error: 'Payroll run not found' });

    const blockingFlags = ['missing_bank', 'negative_net', 'no_salary_structure'];
    const items = (run.lines ?? [])
      .filter((line) => line.flags.some((f) => blockingFlags.includes(f)))
      .map((line) => {
        const type = line.flags.find((f) => blockingFlags.includes(f)) || 'exception';
        return {
          lineId: line._id,
          employeeName: line.name,
          type,
          message: line.flags.join(', ').replace(/_/g, ' '),
        };
      });

    res.json({ items });
  })
);

router.get(
  '/runs/:id/reconciliation',
  authorize('payroll.read'),
  handle(async (req, res) => {
    const reconciliation = await getReconciliation(paramId(req));
    res.json(reconciliation);
  })
);

// ---------------------------------------------------------------------------
// 4.3 Exports (CSV, Audited)
// ---------------------------------------------------------------------------

router.get(
  '/runs/:id/export/bank',
  authorize('payroll.export'),
  handle(async (req, res) => {
    const runId = paramId(req);
    const csv = await buildBankFileCsv(runId, actorOf(req));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="payroll-bank-${runId}.csv"`);
    res.send(csv);
  })
);

router.get(
  '/runs/:id/export/journal',
  authorize('payroll.export'),
  handle(async (req, res) => {
    const runId = paramId(req);
    const csv = await buildJournalCsv(runId, actorOf(req));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="payroll-journal-${runId}.csv"`);
    res.send(csv);
  })
);

// ---------------------------------------------------------------------------
// 4.4 Salary Components & Structures
// ---------------------------------------------------------------------------

router.get(
  '/components',
  authorize('payroll.read'),
  handle(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (typeof req.query.type === 'string' && req.query.type) {
      filter.type = req.query.type;
    }
    const items = await SalaryComponent.find(filter).sort({ name: 1, version: -1 }).lean();
    res.json({ items });
  })
);

router.post(
  '/components',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const { name, type, calculation, value, effectiveFrom, code } = req.body ?? {};
    const validTypes = ['earning', 'deduction', 'employer', 'info'];
    const validCalcs = ['fixed', 'percent'];

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Component name is required' });
    }
    if (!validTypes.includes(type)) {
      return res.status(400).json({ error: 'Valid component type is required' });
    }
    if (!validCalcs.includes(calculation)) {
      return res.status(400).json({ error: 'calculation must be fixed or percent' });
    }
    if (typeof value !== 'number' || Number.isNaN(value) || value < 0) {
      return res.status(400).json({ error: 'value must be a non-negative number' });
    }
    if (!effectiveFrom) {
      return res.status(400).json({ error: 'effectiveFrom date is required' });
    }

    const component = await SalaryComponent.create({
      code: typeof code === 'string' ? code.trim() : undefined,
      name: name.trim(),
      type,
      calculation,
      value,
      effectiveFrom: new Date(effectiveFrom),
      version: 1,
    });

    await audit(req, {
      action: 'payroll.component_create',
      category: 'payroll',
      entity: 'SalaryComponent',
      entityId: component._id,
      after: { name: component.name, type: component.type, version: component.version },
    });
    res.status(201).json(component);
  })
);

router.patch(
  '/components/:id',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const existing = await SalaryComponent.findById(paramId(req));
    if (!existing) return res.status(404).json({ error: 'Salary component not found' });

    const body = req.body ?? {};
    const validTypes = ['earning', 'deduction', 'employer', 'info'];
    const validCalcs = ['fixed', 'percent'];
    if (body.type !== undefined && !validTypes.includes(body.type)) {
      return res.status(400).json({ error: 'Valid component type is required' });
    }
    if (body.calculation !== undefined && !validCalcs.includes(body.calculation)) {
      return res.status(400).json({ error: 'calculation must be fixed or percent' });
    }
    if (body.value !== undefined && (typeof body.value !== 'number' || Number.isNaN(body.value) || body.value < 0)) {
      return res.status(400).json({ error: 'value must be a non-negative number' });
    }

    // Close the old version instead of mutating it in place so historical runs stay auditable (FR-PAY-18).
    const now = new Date();
    existing.effectiveTo = now;
    existing.active = false;
    await existing.save();

    const nextComponent = await SalaryComponent.create({
      code: existing.code,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name,
      type: body.type ?? existing.type,
      calculation: body.calculation ?? existing.calculation,
      value: body.value ?? existing.value,
      effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : now,
      version: existing.version + 1,
      active: true,
    });

    await audit(req, {
      action: 'payroll.component_version',
      category: 'payroll',
      entity: 'SalaryComponent',
      entityId: nextComponent._id,
      before: { version: existing.version, value: existing.value },
      after: { version: nextComponent.version, value: nextComponent.value },
    });
    res.json(nextComponent);
  })
);

router.get(
  '/structures',
  authorize('payroll.read'),
  handle(async (_req, res) => {
    const items = await SalaryStructure.find().sort({ name: 1, version: -1 }).lean();
    res.json({ items });
  })
);

router.post(
  '/structures/assign',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const { employeeId, structureId, basicSalary, effectiveFrom } = req.body ?? {};
    if (!employeeId || !structureId || !effectiveFrom) {
      return res.status(400).json({ error: 'employeeId, structureId, and effectiveFrom are required' });
    }
    if (typeof basicSalary !== 'number' || Number.isNaN(basicSalary) || basicSalary <= 0) {
      return res.status(400).json({ error: 'basicSalary must be a positive number' });
    }

    const assignment = await SalaryAssignment.create({
      employeeId,
      structureId,
      basicSalary,
      effectiveFrom: new Date(effectiveFrom),
    });

    await audit(req, {
      action: 'payroll.structure_assign',
      category: 'payroll',
      entity: 'SalaryAssignment',
      entityId: assignment._id,
      after: { employeeId, structureId, basicSalary },
    });
    res.status(201).json(assignment);
  })
);

// ---------------------------------------------------------------------------
// 4.5 Loans & Advances
// ---------------------------------------------------------------------------

router.get(
  '/loans',
  authorize('payroll.read'),
  handle(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (typeof req.query.employeeId === 'string' && req.query.employeeId) {
      filter.employee = req.query.employeeId;
    }
    if (typeof req.query.status === 'string' && req.query.status) {
      filter.status = req.query.status;
    }

    const items = await Loan.find(filter).sort({ createdAt: -1 }).lean();
    res.json({ items });
  })
);

router.post(
  '/loans',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const body = req.body ?? {};
    const employeeId = body.employeeId;
    const kind = body.type ?? body.kind ?? 'loan';
    const { principal, monthlyInstallment, startPeriod } = body;

    if (!employeeId || !startPeriod || typeof startPeriod !== 'string') {
      return res.status(400).json({ error: 'employeeId and startPeriod (YYYY-MM) are required' });
    }
    if (kind !== 'loan' && kind !== 'advance') {
      return res.status(400).json({ error: 'type must be loan or advance' });
    }
    if (typeof principal !== 'number' || !Number.isFinite(principal) || principal <= 0) {
      return res.status(400).json({ error: 'principal must be a positive number' });
    }
    if (
      typeof monthlyInstallment !== 'number' ||
      !Number.isFinite(monthlyInstallment) ||
      monthlyInstallment <= 0
    ) {
      return res.status(400).json({ error: 'monthlyInstallment must be a positive number' });
    }
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(startPeriod.trim());
    if (!match) {
      return res.status(400).json({ error: 'startPeriod must be YYYY-MM' });
    }

    const loan = await Loan.create({
      employee: employeeId,
      kind,
      principal,
      monthlyInstallment,
      balance: principal,
      startYear: Number(match[1]),
      startMonth: Number(match[2]),
      startPeriod: startPeriod.trim(),
      status: 'active',
    });

    await ApprovalRequest.create({
      type: 'loan',
      title: `Loan/Advance Request (${kind})`,
      summary: `Principal $${principal.toFixed(2)} · Installment $${monthlyInstallment.toFixed(2)}/mo`,
      requester: employeeId,
      requestedBy: req.user._id,
      ref: { model: 'Loan', id: loan._id },
      status: 'pending',
      currentStep: 0,
      steps: [
        {
          label: 'Finance Approval',
          approverRole: 'FINANCE_APPROVER',
          status: 'pending',
          dueAt: new Date(Date.now() + DEFAULT_SLA_WINDOW_MS),
        },
      ],
    });

    await audit(req, {
      action: 'payroll.loan_create',
      category: 'payroll',
      entity: 'Loan',
      entityId: loan._id,
      after: { employee: employeeId, kind, principal, monthlyInstallment },
    });
    res.status(201).json(loan);
  })
);

router.patch(
  '/loans/:id',
  authorize('payroll.prepare'),
  handle(async (req, res) => {
    const loan = await Loan.findById(paramId(req));
    if (!loan) return res.status(404).json({ error: 'Loan not found' });

    const { monthlyInstallment, status } = req.body ?? {};
    if (monthlyInstallment !== undefined) {
      if (typeof monthlyInstallment !== 'number' || monthlyInstallment <= 0) {
        return res.status(400).json({ error: 'monthlyInstallment must be a positive number' });
      }
      loan.monthlyInstallment = monthlyInstallment;
    }
    if (status !== undefined) {
      if (!['active', 'closed', 'cancelled'].includes(status)) {
        return res.status(400).json({ error: 'Invalid loan status' });
      }
      loan.status = status;
    }

    await loan.save();
    await audit(req, {
      action: 'payroll.loan_update',
      category: 'payroll',
      entity: 'Loan',
      entityId: loan._id,
      after: { monthlyInstallment: loan.monthlyInstallment, status: loan.status },
    });
    res.json(loan);
  })
);

// ---------------------------------------------------------------------------
// 4.6 Payslips
// ---------------------------------------------------------------------------

router.post(
  '/runs/:id/publish-payslips',
  authorize('payroll.approve'),
  handle(async (req, res) => {
    const result = await publishPayslips(paramId(req), actorOf(req));
    res.json(result);
  })
);

// Placed before /payslips/:id so Express does not treat "mine" as a payslip id.
router.get(
  '/payslips/mine',
  handle(async (req, res) => {
    if (!req.user.employee) {
      return res.json({ items: [] });
    }

    const filter: Record<string, unknown> = {
      employeeId: req.user.employee,
      publishedAt: { $exists: true },
    };
    if (typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year)) {
      filter.period = new RegExp(`^${req.query.year}-`);
    }

    const docs = await Payslip.find(filter).sort({ period: -1 }).lean();
    const items = docs.map((p) => {
      const snap = (p.snapshot || {}) as { netPay?: number; gross?: number };
      return {
        id: p._id,
        period: p.period,
        gross: snap.gross ?? 0,
        netPay: snap.netPay ?? 0,
        publishedAt: p.publishedAt,
      };
    });
    res.json({ items });
  })
);

router.get(
  '/payslips/:id',
  handle(async (req, res) => {
    const payslip = await Payslip.findById(paramId(req)).lean();
    if (!payslip) return res.status(404).json({ error: 'Payslip not found' });

    if (!canReadPayslip(req, payslip.employeeId)) {
      return res.status(403).json({ error: 'You do not have permission to view this payslip' });
    }

    res.json(payslip);
  })
);

router.get(
  '/payslips/:id/download',
  handle(async (req, res) => {
    const payslip = await Payslip.findById(paramId(req)).lean();
    if (!payslip) return res.status(404).json({ error: 'Payslip not found' });

    if (!canReadPayslip(req, payslip.employeeId)) {
      return res.status(403).json({ error: 'You do not have permission to download this payslip' });
    }

    // Log every payslip download for security and compliance (FR-PAY-09).
    await audit(req, {
      action: 'export.payslip_download',
      category: 'export',
      entity: 'Payslip',
      entityId: payslip._id,
      note: `period ${payslip.period}`,
    });

    const snap = (payslip.snapshot || {}) as {
      code?: string;
      employeeName?: string;
      employeeCode?: string;
      earnings?: Array<{ name: string; amount: number }>;
      deductions?: Array<{ name: string; amount: number }>;
      gross?: number;
      totalDeductions?: number;
      netPay?: number;
      ytdNet?: number;
    };

    const earningRows = (snap.earnings ?? [])
      .map(
        (e) =>
          `<tr><td>${escapeHtml(e.name)}</td><td class="num">${escapeHtml(Number(e.amount ?? 0).toFixed(2))}</td></tr>`
      )
      .join('');
    const deductionRows = (snap.deductions ?? [])
      .map(
        (d) =>
          `<tr><td>${escapeHtml(d.name)}</td><td class="num">-${escapeHtml(Number(d.amount ?? 0).toFixed(2))}</td></tr>`
      )
      .join('');

    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Payslip ${escapeHtml(payslip.period)}</title>
<style>
  body { font: 13px system-ui, sans-serif; color: #0b1c30; margin: 28px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p { color: #444650; margin: 0 0 16px; }
  table { border-collapse: collapse; width: 100%; max-width: 540px; }
  th, td { border-bottom: 1px solid #c5c6d2; padding: 8px 6px; text-align: left; }
  .num { text-align: right; }
  .total { font-weight: 700; border-top: 2px solid #0b1c30; }
</style>
</head>
<body>
  <h1>Payslip · ${escapeHtml(payslip.period)}</h1>
  <p>${escapeHtml(snap.employeeName || '')} (${escapeHtml(snap.employeeCode || '')}) · Run ${escapeHtml(snap.code || '')}</p>
  <table>
    <thead><tr><th>Item</th><th class="num">Amount (USD)</th></tr></thead>
    <tbody>
      ${earningRows}
      ${deductionRows}
      <tr class="total"><td>Gross Pay</td><td class="num">${escapeHtml((snap.gross ?? 0).toFixed(2))}</td></tr>
      <tr class="total"><td>Total Deductions</td><td class="num">-${escapeHtml((snap.totalDeductions ?? 0).toFixed(2))}</td></tr>
      <tr class="total"><td>Net Pay (YTD ${escapeHtml((snap.ytdNet ?? 0).toFixed(2))})</td><td class="num">${escapeHtml((snap.netPay ?? 0).toFixed(2))}</td></tr>
    </tbody>
  </table>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="payslip-${payslip.period}.html"`);
    res.send(html);
  })
);

export default router;
