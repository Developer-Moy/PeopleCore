// Loaded before the app so configuration is fixed for the test process.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NODE_ENV = 'test';
process.env.SEED_PASSWORD = 'Test-Only-Seed-Pass-1';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'peoplecore-test-uploads-'));
