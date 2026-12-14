import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setupDb, must, teardownDb, login, employeeOf, EMAILS } from './helpers.js';
import Employee from '../src/models/Employee.js';
import User from '../src/models/User.js';
import AuditLog from '../src/models/AuditLog.js';
import { Notification, ApprovalRequest } from '../src/models/Workflow.js';
import { LetterTemplate, Letter } from '../src/models/Letter.js';
import { runMilestoneAlerts } from '../src/services/alerts.js';
import { PERMISSIONS } from '../src/config/permissions.js';
import { notifyUsers } from '../src/utils/notify.js';

before(setupDb);
after(teardownDb);

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const EICAR = Buffer.from('%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n');

describe('employee documents (FR-EMP-02, SEC-06)', () => {
  let farahId: string;
  let docId: string;

  test('an employee uploads their own document; it starts unverified and is audited', async () => {
    farahId = String((await employeeOf(EMAILS.employee))._id);
    const farah = await login(EMAILS.employee);
    const res = await farah.post(`/api/employees/${farahId}/documents`).field('name', 'Passport').field('category', 'identity').field('expiresOn', '2030-05-01').attach('file', PDF, 'passport.pdf');
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.verified, false);
    assert.equal(res.body.hasFile, true);
    assert.equal(res.body.mimeType, 'application/pdf');
    docId = res.body.id;
    assert.ok(await AuditLog.exists({ action: 'employee.document_uploaded' }));
  });

  test('wrong extensions, mismatched content and infected files are rejected', async () => {
    const farah = await login(EMAILS.employee);
    const url = `/api/employees/${farahId}/documents`;
    const exe = await farah.post(url).field('name', 'Tool').field('category', 'other').attach('file', Buffer.from('MZ...'), 'tool.exe');
    assert.equal(exe.status, 400);
    const fake = await farah.post(url).field('name', 'Fake').field('category', 'other').attach('file', Buffer.from('<html>not a pdf</html>'), 'fake.pdf');
    assert.equal(fake.status, 400);
    assert.match(fake.body.error, /does not match/);
    const virus = await farah.post(url).field('name', 'Test').field('category', 'other').attach('file', EICAR, 'eicar.pdf');
    assert.equal(virus.status, 400);
    assert.match(virus.body.error, /security scan/);
  });

  test('self-service cannot upload contracts', async () => {
    const farah = await login(EMAILS.employee);
    const res = await farah.post(`/api/employees/${farahId}/documents`).field('name', 'My contract').field('category', 'contract').attach('file', PDF, 'c.pdf');
    assert.equal(res.status, 400);
  });

  test('the owner and HR can download; a manager and a colleague cannot', async () => {
    const url = `/api/employees/${farahId}/documents/${docId}/file`;
    const own = await (await login(EMAILS.employee)).get(url);
    assert.equal(own.status, 200);
    assert.equal(own.headers['x-content-type-options'], 'nosniff');
    assert.match(own.headers['content-disposition'], /^attachment/);
    assert.ok(Buffer.from(own.body).subarray(0, 5).toString() === '%PDF-' || own.text?.startsWith('%PDF-'));

    assert.equal((await (await login(EMAILS.hr)).get(url)).status, 200);
    assert.equal((await (await login(EMAILS.manager)).get(url)).status, 403, 'managers see metadata only');
    assert.equal((await (await login(EMAILS.imran)).get(url)).status, 403);
    assert.ok(await AuditLog.exists({ action: 'employee.document_downloaded' }));
  });

  test('only HR verifies documents', async () => {
    const url = `/api/employees/${farahId}/documents/${docId}`;
    assert.equal((await (await login(EMAILS.employee)).patch(url).send({ verified: true })).status, 403);
    const res = await (await login(EMAILS.hr)).patch(url).send({ verified: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.verified, true);
    assert.equal(res.body.verifiedBy, EMAILS.hr);
  });
});

describe('onboarding evidence (FR-EMP-04)', () => {
  test('HR attaches a file as evidence and completes the task; waiving needs a reason', async () => {
    const samira = must(await Employee.findOne({ employeeId: 'DP-EMP-0483' }).lean(), 'Samira');
    const item = must(samira.onboarding.find((i) => i.status === 'pending'), 'a pending onboarding task');
    const findItem = async () => must((await Employee.findById(samira._id).lean())?.onboarding.find((i) => String(i._id) === String(item._id)), 'onboarding task');
    const hr = await login(EMAILS.hr);

    const up = await hr.post(`/api/employees/${samira._id}/documents`).field('name', 'Signed NDA').field('category', 'contract').field('checklistItem', String(item._id)).attach('file', PDF, 'nda.pdf');
    assert.equal(up.status, 201);
    assert.equal(String((await findItem()).evidenceDocument), String(up.body.id));

    const done = await hr.patch(`/api/employees/${samira._id}/onboarding/${item._id}`).send({ status: 'done', evidence: 'NDA signed and countersigned' });
    assert.equal(done.status, 200);
    assert.equal(done.body.completedBy, EMAILS.hr);

    const other = samira.onboarding.find((i) => i.status === 'pending' && String(i._id) !== String(item._id));
    if (other) {
      const waive = await hr.patch(`/api/employees/${samira._id}/onboarding/${other._id}`).send({ status: 'waived', evidence: '' });
      assert.equal(waive.status, 400);
    }
    assert.equal((await findItem()).status, 'done');
  });
});

describe('letters from versioned templates (FR-EMP-12)', () => {
  test('HR issues a letter: rendered from the active version, numbered, logged and visible to the employee', async () => {
    const hr = await login(EMAILS.hr);
    const farahId = String((await employeeOf(EMAILS.employee))._id);
    const tpl = (await hr.get('/api/letters/templates')).body.templates.find((t: { code: string }) => t.code === 'EMPLOYMENT_VERIFICATION');
    const res = await hr.post('/api/letters/issue').send({ employee: farahId, template: tpl.id, purpose: 'Visa application' });
    assert.equal(res.status, 201);
    assert.match(res.body.number, /^DP-LTR-\d{4}-0001$/);
    const letterBody = must((await Letter.findById(res.body.id).lean())?.body, 'letter body');
    assert.match(letterBody, /Farah Chowdhury/);
    assert.match(letterBody, /DP-EMP-0419/);
    assert.match(letterBody, /Visa application/);
    assert.doesNotMatch(letterBody, /\{\{/);
    assert.ok(await AuditLog.exists({ action: 'letter.issued' }));

    const farah = await login(EMAILS.employee);
    const list = await farah.get(`/api/letters?employee=${farahId}`);
    assert.equal(list.body.length, 1);
    const print = await farah.get(`/api/letters/${res.body.id}/print`);
    assert.equal(print.status, 200);
    assert.match(print.headers['content-security-policy'], /script-src 'nonce-/);
    assert.equal((await (await login(EMAILS.imran)).get(`/api/letters/${res.body.id}/print`)).status, 403);
  });

  test('editing a template creates a new version; issued letters keep theirs', async () => {
    const hr = await login(EMAILS.hr);
    const v2 = await hr.post('/api/letters/templates').send({ code: 'EMPLOYMENT_VERIFICATION', name: 'Employment Verification Letter', subject: 'Verification: {{name}}', body: 'This confirms {{name}} works at {{company}}.' });
    assert.equal(v2.status, 201);
    assert.equal(v2.body.version, 2);
    assert.equal(await LetterTemplate.countDocuments({ code: 'EMPLOYMENT_VERIFICATION', active: true }), 1);
    assert.equal(must(await Letter.findOne().lean(), 'letter').templateVersion, 1);

    const bad = await hr.post('/api/letters/templates').send({ code: 'BAD', name: 'Bad', subject: 'Hi {{name}}', body: 'Your password is {{password}} today' });
    assert.equal(bad.status, 400);
  });

  test('salary letters need the sensitive-data permission', async () => {
    const tariq = await employeeOf(EMAILS.manager);
    const salary = must(await LetterTemplate.findOne({ code: 'SALARY_CERTIFICATE', active: true }).lean(), 'salary template');
    const body = { employee: String(tariq._id), template: String(salary._id), purpose: 'Bank loan' };
    const hr = await login(EMAILS.hr);
    // Today HR_ADMIN holds employee.sensitive; simulate a policy where it does not.
    const original = [...PERMISSIONS['employee.sensitive']];
    PERMISSIONS['employee.sensitive'] = original.filter((r) => r !== 'HR_ADMIN' && r !== 'PAYROLL_OFFICER');
    try {
      const denied = await hr.post('/api/letters/issue').send(body);
      assert.equal(denied.status, 403);
      assert.match(denied.body.error, /salary/);
    } finally {
      PERMISSIONS['employee.sensitive'] = original;
    }
    const allowed = await hr.post('/api/letters/issue').send(body);
    assert.equal(allowed.status, 201);
    assert.match(must((await Letter.findById(allowed.body.id).lean())?.body, 'letter body'), /monthly gross salary of USD [\d,]+\.\d{2}/);
  });
});

describe('milestone alerts (FR-NOT-04) and preferences (FR-NOT-05)', () => {
  test('alerts are sent for probation, contracts, documents and overdue approvals — once per milestone', async () => {
    // Seeded probation ends are weeks away; bring one inside the 14-day window.
    await Employee.updateOne({ employeeId: 'DP-EMP-0419' }, { probationEndDate: new Date(Date.now() + 7 * 864e5) });
    const first = await runMilestoneAlerts();
    assert.ok(first.probation > 0, 'probation reviews due');
    assert.ok(first.contract > 0, 'contracts ending');
    assert.ok(first.approvals > 0, 'overdue approvals (Farah’s correction is past SLA)');
    const total = await Notification.countDocuments({ key: { $exists: true } });

    const second = await runMilestoneAlerts();
    assert.deepEqual([second.probation, second.contract, second.documents, second.approvals], [0, 0, 0, 0]);
    assert.equal(await Notification.countDocuments({ key: { $exists: true } }), total);
  });

  test('document expiry reaches the employee', async () => {
    const farah = must(await Employee.findOne({ employeeId: 'DP-EMP-0419' }), 'Farah');
    farah.documents.push({ name: 'Work Permit', category: 'identity', expiresOn: new Date(Date.now() + 10 * 864e5) });
    await farah.save();
    const r = await runMilestoneAlerts();
    assert.ok(r.documents >= 1);
    const user = must(await User.findOne({ email: EMAILS.employee }), 'Farah user');
    assert.ok(await Notification.exists({ user: user._id, event: 'document.expiring', title: /Work Permit/ }));
  });

  test('the requester is never reminded to approve their own request', async () => {
    const overdue = await ApprovalRequest.find({ status: 'pending' }).lean();
    for (const a of overdue) {
      const own = await User.findOne({ employee: a.requester }).lean();
      if (!own) continue;
      assert.equal(await Notification.countDocuments({ user: own._id, key: `approval-overdue:${a._id}:${a.currentStep}` }), 0);
    }
  });

  test('users can switch off optional notices but not mandatory ones', async () => {
    const tariq = await login(EMAILS.manager);
    const prefs = await tariq.get('/api/approvals/preferences');
    assert.equal(prefs.status, 200);
    assert.equal(prefs.body.events.find((e: { event: string }) => e.event === 'payslip.published').mandatory, true);

    const off = await tariq.put('/api/approvals/preferences').send({ preferences: { 'letter.issued': { inApp: false, email: false } } });
    assert.equal(off.status, 200);
    const blocked = await tariq.put('/api/approvals/preferences').send({ preferences: { 'payslip.published': { inApp: false, email: false } } });
    assert.equal(blocked.status, 400);

    // The opt-out is honoured when a letter is issued to Tariq.
    const hr = await login(EMAILS.hr);
    const tariqEmp = await employeeOf(EMAILS.manager);
    const tpl = must(await LetterTemplate.findOne({ code: 'EMPLOYMENT_VERIFICATION', active: true }).lean(), 'template');
    const tariqUser = must(await User.findOne({ email: EMAILS.manager }), 'Tariq user');
    const before = await Notification.countDocuments({ user: tariqUser._id, event: 'letter.issued' });
    assert.equal((await hr.post('/api/letters/issue').send({ employee: String(tariqEmp._id), template: String(tpl._id) })).status, 201);
    assert.equal(await Notification.countDocuments({ user: tariqUser._id, event: 'letter.issued' }), before, 'no new notice after opting out');

    // Even if a stored preference says otherwise, a mandatory notice is delivered on both channels.
    await User.updateOne({ _id: tariqUser._id }, { notificationPrefs: { 'payslip.published': { inApp: false, email: false } } });
    assert.equal(await notifyUsers([tariqUser._id], { event: 'payslip.published', title: 'Payslip ready' }), 1);
    const n = must(await Notification.findOne({ user: tariqUser._id, event: 'payslip.published' }).sort({ createdAt: -1 }).lean(), 'notification');
    assert.equal(n.inApp, true);
    assert.equal(n.email?.status, 'queued');
  });
});
