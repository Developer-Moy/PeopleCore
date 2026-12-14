import './env.js';
import fs from 'node:fs';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../src/app.js';
import { seed } from '../src/seed.js';
import User from '../src/models/User.js';
import Employee from '../src/models/Employee.js';

export { app };
export const PASSWORD = process.env.SEED_PASSWORD ?? '';

export const EMAILS = {
  hr: 'nadia.rahman@datapollex.com', // HR Admin + Payroll Officer + Manager
  finance: 'meera.sen@datapollex.com', // Finance Approver + Manager
  ceo: 'zayed.chowdhury@datapollex.com', // Manager (top of the org)
  manager: 'tariq.hassan@datapollex.com', // Manager of Farah and Imran
  employee: 'farah.chowdhury@datapollex.com', // Employee on probation, no bank details
  imran: 'imran.kabir@datapollex.com',
  admin: 'admin@datapollex.com',
  auditor: 'auditor@datapollex.com',
} as const;

const required = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} must be set for tests`);
  return v;
};

let testReplSet: { getUri: () => string; stop: () => Promise<unknown> } | null = null;

/** Fresh database with the standard seed data. Uses MONGO_URI_TEST if set, otherwise an embedded replica set. */
export async function setupDb(): Promise<void> {
  let uri = process.env.MONGO_URI_TEST?.trim();
  if (!uri) {
    const { MongoMemoryReplSet } = await import('mongodb-memory-server');
    testReplSet = await MongoMemoryReplSet.create({ replSet: { count: 1, name: 'rs0' } });
    uri = testReplSet.getUri();
  }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await seed();
}

export async function teardownDb(): Promise<void> {
  await mongoose.disconnect();
  if (testReplSet) {
    await testReplSet.stop();
    testReplSet = null;
  }
  fs.rmSync(required('UPLOAD_DIR'), { recursive: true, force: true });
}

type Method = 'post' | 'put' | 'patch' | 'delete';

/**
 * A signed-in client. State-changing calls carry the CSRF header automatically;
 * use `raw` for requests that must omit it.
 */
export async function login(email: string, password: string = PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('X-Requested-With', 'PeopleCore').send({ email, password });
  if (res.status !== 200) throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  const withCsrf = (method: Method) => (url: string) => agent[method](url).set('X-Requested-With', 'PeopleCore');
  return { get: (url: string) => agent.get(url), post: withCsrf('post'), put: withCsrf('put'), patch: withCsrf('patch'), delete: withCsrf('delete'), raw: agent };
}

export type Client = Awaited<ReturnType<typeof login>>;

/** The seeded employee record linked to a user; throws if the seed is missing it. */
export async function employeeOf(email: string) {
  const user = await User.findOne({ email }).lean();
  const emp = user?.employee ? await Employee.findById(user.employee).lean() : null;
  if (!emp) throw new Error(`No employee linked to ${email}`);
  return emp;
}

/** Next date (YYYY-MM-DD) on or after `from` that falls on the given weekday (0 = Sunday). */
export function nextWeekday(from: string, day: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  while (d.getUTCDay() !== day) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Test assertion: the value is present. Fails the test with `what` otherwise. */
export function must<T>(value: T, what = 'value'): NonNullable<T> {
  if (value === null || value === undefined) throw new Error(`Expected ${what} to exist`);
  return value;
}
