import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { app, setupDb, teardownDb, login, employeeOf, EMAILS, PASSWORD } from './helpers.js';
import AuditLog from '../src/models/AuditLog.js';

before(setupDb);
after(teardownDb);

const csrf = { 'X-Requested-With': 'PeopleCore' };

describe('authentication (FR-AUTH)', () => {
  test('valid credentials start a session; wrong password gets a generic error', async () => {
    const ok = await request(app).post('/api/auth/login').set(csrf).send({ email: EMAILS.employee, password: PASSWORD });
    assert.equal(ok.status, 200);
    assert.match(ok.headers['set-cookie'][0], /pc_session=.*HttpOnly.*SameSite=Strict/i);

    const bad = await request(app).post('/api/auth/login').set(csrf).send({ email: EMAILS.employee, password: 'wrong-password-123' });
    const unknown = await request(app).post('/api/auth/login').set(csrf).send({ email: 'nobody@datapollex.com', password: 'wrong-password-123' });
    assert.equal(bad.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(bad.body.error, unknown.body.error, 'unknown accounts must not be distinguishable');
  });

  test('account locks after repeated failures, even with the right password', async () => {
    for (let i = 0; i < 5; i += 1) await request(app).post('/api/auth/login').set(csrf).send({ email: EMAILS.imran, password: 'not-the-password-1' });
    const res = await request(app).post('/api/auth/login').set(csrf).send({ email: EMAILS.imran, password: PASSWORD });
    assert.notEqual(res.status, 200);
    assert.ok(await AuditLog.exists({ action: 'auth.lockout' }), 'lockout is audited (FR-AUTH-08)');
  });

  test('state-changing requests without the CSRF header are refused', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: EMAILS.employee, password: PASSWORD });
    assert.equal(res.status, 403);
  });

  test('API requires a session', async () => {
    const res = await request(app).get('/api/employees');
    assert.equal(res.status, 401);
  });

  test('logout-all revokes every session of the user', async () => {
    const a = await login(EMAILS.auditor);
    const b = await login(EMAILS.auditor);
    assert.equal((await a.post('/api/auth/logout-all')).status, 200);
    assert.equal((await b.get('/api/auth/me')).status, 401);
  });
});

describe('authorization and record scope (FR-AUTH-04, SEC-03)', () => {
  test('an employee cannot open the directory, payroll runs or the audit log', async () => {
    const farah = await login(EMAILS.employee);
    for (const url of ['/api/employees', '/api/payroll/runs', '/api/reports/audit', '/api/admin/users']) {
      assert.equal((await farah.get(url)).status, 403, url);
    }
    assert.ok(await AuditLog.exists({ action: 'access.denied' }), 'denied access is audited');
  });

  test('an employee can read their own record but not a colleague’s', async () => {
    const farah = await login(EMAILS.employee);
    const me = await employeeOf(EMAILS.employee);
    const other = await employeeOf(EMAILS.finance);
    assert.equal((await farah.get(`/api/employees/${me._id}`)).status, 200);
    assert.equal((await farah.get(`/api/employees/${other._id}`)).status, 403);
  });

  test('a manager only sees direct and indirect reports', async () => {
    const tariq = await login(EMAILS.manager);
    const list = await tariq.get('/api/employees?limit=100');
    assert.equal(list.status, 200);
    const ids = list.body.items.map((e: { employeeId: string }) => e.employeeId);
    assert.ok(ids.includes('DP-EMP-0419'), 'sees Farah (report)');
    assert.ok(!ids.includes('DP-EMP-0003'), 'does not see Meera (other branch of the org)');
    const meera = await employeeOf(EMAILS.finance);
    assert.equal((await tariq.get(`/api/employees/${meera._id}`)).status, 403);
  });

  test('bank and tax details are masked; salary needs the sensitive permission', async () => {
    const tariqEmp = await employeeOf(EMAILS.manager);
    const hr = await login(EMAILS.hr);
    const full = await hr.get(`/api/employees/${tariqEmp._id}`);
    assert.match(full.body.bank.accountMasked, /^\*+\d{4}$/);
    assert.equal(full.body.bank.accountNumber, undefined);
    assert.ok(full.body.salary, 'HR sees salary');

    const ceo = await login(EMAILS.ceo);
    const asManager = await ceo.get(`/api/employees/${tariqEmp._id}`);
    assert.equal(asManager.status, 200);
    assert.equal(asManager.body.salary, undefined, 'a manager without employee.sensitive does not see salary');
  });

  test('the audit log is append-only', async () => {
    await assert.rejects(() => AuditLog.updateOne({}, { action: 'tampered' }));
    await assert.rejects(() => AuditLog.deleteMany({}));
  });
});
