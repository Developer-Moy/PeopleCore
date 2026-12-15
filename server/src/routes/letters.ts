import { Router, type Request } from 'express';
import type { NamedRef } from '../types/refs.js';
import { z } from 'zod';
import mongoose from 'mongoose';
import Employee from '../models/Employee.js';
import { LetterTemplate, Letter } from '../models/Letter.js';
import { authorize, can, assertInScope } from '../middleware/auth.js';
import { asyncHandler, validate, notFound, badRequest, forbidden, sendPrintable } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { notifyEmployees } from '../utils/notify.js';
import { LETTER_FIELDS, SENSITIVE_FIELDS, placeholdersIn, unknownPlaceholders, letterValues, render, nextLetterNumber, letterHtml } from '../services/letters.js';

// Employee letters from versioned templates, with an issuance log (FR-EMP-12).
const router = Router();
const isId = (v: unknown): boolean => mongoose.isValidObjectId(v);

type TemplateRecord = InstanceType<typeof LetterTemplate>;
type LetterRecord = InstanceType<typeof Letter>;

async function assertCanViewEmployee(req: Request, employeeId: unknown): Promise<void> {
  if (req.user.employee && String(req.user.employee) === String(employeeId)) return;
  if (!can(req.user, 'employee.read')) throw forbidden();
  await assertInScope(req.user, employeeId);
}

function shapeTemplate(t: Pick<TemplateRecord, '_id' | 'code' | 'name' | 'version' | 'subject' | 'body' | 'active' | 'updatedBy' | 'updatedAt'>) {
  const fields = placeholdersIn(`${t.subject}\n${t.body}`);
  return { id: t._id, code: t.code, name: t.name, version: t.version, subject: t.subject, body: t.body, active: t.active, updatedBy: t.updatedBy, updatedAt: t.updatedAt, restricted: fields.some((f) => SENSITIVE_FIELDS.includes(f)) };
}

const shapeLetter = (l: Pick<LetterRecord, '_id' | 'number' | 'subject' | 'purpose' | 'templateCode' | 'templateVersion' | 'issuedByEmail' | 'createdAt'>) => ({ id: l._id, number: l.number, subject: l.subject, purpose: l.purpose, templateCode: l.templateCode, templateVersion: l.templateVersion, issuedBy: l.issuedByEmail, issuedAt: l.createdAt });

router.get(
  '/templates',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const all = req.query.all === 'true';
    const templates = await LetterTemplate.find(all ? {} : { active: true }).sort({ code: 1, version: -1 }).lean();
    res.json({ fields: LETTER_FIELDS, templates: templates.map(shapeTemplate) });
  })
);

// Create a template, or a new version of an existing code (previous version is retired).
router.post(
  '/templates',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({
        code: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]{1,30}$/, 'Use letters, numbers and underscores'),
        name: z.string().trim().min(2, 'Required').max(120),
        subject: z.string().trim().min(2, 'Required').max(200),
        body: z.string().trim().min(10, 'Write the letter text').max(20000),
      }),
      req.body
    );
    const unknown = unknownPlaceholders(`${b.subject}\n${b.body}`);
    if (unknown.length) throw badRequest(`Unknown placeholder(s): ${unknown.map((u) => `{{${u}}}`).join(', ')}`, { body: 'Unknown placeholder' });
    const code = b.code.toUpperCase();
    const latest = await LetterTemplate.findOne({ code }).sort({ version: -1 });
    if (latest) {
      latest.active = false;
      await latest.save();
    }
    const t = await LetterTemplate.create({ ...b, code, version: (latest?.version || 0) + 1, updatedBy: req.user.email });
    await audit(req, { action: 'letter.template_versioned', category: 'employee', entity: 'LetterTemplate', entityId: t._id, after: { code, version: t.version } });
    res.status(201).json(shapeTemplate(t));
  })
);

router.post(
  '/issue',
  authorize('employee.write'),
  asyncHandler(async (req, res) => {
    const b = validate(
      z.object({
        employee: z.string().refine(isId, 'Select an employee'),
        template: z.string().refine(isId, 'Select a template'),
        purpose: z.string().trim().max(300).optional(),
      }),
      req.body
    );
    await assertInScope(req.user, b.employee);
    const template = await LetterTemplate.findById(b.template).lean();
    if (!template?.active) throw badRequest('Choose a current template version', { template: 'Template is not active' });
    const fields = placeholdersIn(`${template.subject}\n${template.body}`);
    if (fields.some((f) => SENSITIVE_FIELDS.includes(f)) && !can(req.user, 'employee.sensitive')) {
      throw forbidden('This letter includes salary details, which your role cannot issue');
    }
    const emp = await Employee.findById(b.employee).populate<{ department: NamedRef | null; branch: NamedRef | null }>('department branch', 'name').lean();
    if (!emp) throw notFound('Employee not found');
    if (emp.status === 'archived') throw badRequest('Letters cannot be issued for archived records');

    const number = await nextLetterNumber();
    const issuer = req.user.employee ? await Employee.findById(req.user.employee, 'firstName lastName designation').lean() : null;
    const issuerName = issuer ? `${issuer.firstName} ${issuer.lastName}${issuer.designation ? `, ${issuer.designation}` : ''}` : 'Human Resources';
    const values = letterValues(emp, { purpose: b.purpose, letterNumber: number, issuerName });
    const letter = await Letter.create({
      number,
      employee: emp._id,
      template: template._id,
      templateCode: template.code,
      templateVersion: template.version,
      subject: render(template.subject, values),
      body: render(template.body, values),
      purpose: b.purpose,
      issuedBy: req.user._id,
      issuedByEmail: req.user.email,
    });
    await audit(req, { action: 'letter.issued', category: 'employee', entity: 'Employee', entityId: emp._id, after: { number, template: template.code, version: template.version } });
    await notifyEmployees([emp._id], { event: 'letter.issued', title: `${template.name} issued`, body: `Reference ${number}`, link: `/employees/${emp._id}` });
    res.status(201).json(shapeLetter(letter));
  })
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    if (!isId(req.query.employee)) throw badRequest('Choose an employee');
    await assertCanViewEmployee(req, req.query.employee);
    const letters = await Letter.find({ employee: req.query.employee }).sort({ createdAt: -1 }).lean();
    res.json(letters.map(shapeLetter));
  })
);

router.get(
  '/:id/print',
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw notFound();
    const letter = await Letter.findById(req.params.id).lean();
    if (!letter) throw notFound('Letter not found');
    await assertCanViewEmployee(req, letter.employee);
    await audit(req, { action: 'letter.viewed', category: 'employee', entity: 'Employee', entityId: letter.employee, note: letter.number });
    sendPrintable(res, letterHtml(letter));
  })
);

export default router;
