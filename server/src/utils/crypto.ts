import crypto from 'node:crypto';

// Field-level encryption for sensitive data at rest (SEC-04): bank account, tax ID.
// AES-256-GCM, key from ENCRYPTION_KEY (64 hex chars). Stored as iv:tag:ciphertext.

function key(): Buffer {
  const hex = process.env.ENCRYPTION_KEY;
  if (hex && /^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
  if (process.env.NODE_ENV === 'production') throw new Error('ENCRYPTION_KEY (64 hex chars) is required');
  // Development-only fallback so the app runs without configuration.
  return crypto.createHash('sha256').update('peoplecore-dev-only-key').digest();
}

export function encrypt(plain: string): string;
export function encrypt(plain: string | null | undefined): string | null | undefined;
export function encrypt(plain: string | null | undefined): string | null | undefined {
  if (plain == null || plain === '') return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
}

export function decrypt(value: string | null | undefined): string | null | undefined {
  if (!value || !String(value).includes(':')) return value;
  const [iv, tag, data] = String(value).split(':') as [string, string, string];
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString('utf8');
}

export function mask(value: string | null | undefined, visible = 4): string | null {
  if (!value) return null;
  return `****${String(value).slice(-visible)}`;
}

export function randomToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
