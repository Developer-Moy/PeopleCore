import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomToken } from '../utils/crypto.js';
import { badRequest, notFound } from '../utils/http.js';

export interface UploadedFile {
  buffer: Buffer;
  size: number;
  originalname?: string;
}
export type Scanner = (buffer: Buffer) => Promise<{ clean: boolean }>;

interface Signature {
  mime: string;
  ext: string[];
  test: (b: Buffer) => boolean;
}

/**
 * Private document storage (FR-EMP-02, SEC-06, DATA-06).
 * Files live outside any static/public path and are only streamed through an
 * authorized route. In production point UPLOAD_DIR at an encrypted volume, or
 * swap these functions for an object store with private ACLs.
 */
const DEFAULT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../uploads');
const uploadDir = () => process.env.UPLOAD_DIR || DEFAULT_DIR;

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // proposed limit, pending confirmation (FR-EMP-02)

/** Allowed types are recognised by their content signature, not the client-supplied MIME type. */
const SIGNATURES: Signature[] = [
  { mime: 'application/pdf', ext: ['.pdf'], test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/png', ext: ['.png'], test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: ['.jpg', '.jpeg'], test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ext: ['.docx'],
    test: (b) => b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
  },
];
export const ALLOWED_EXTENSIONS = SIGNATURES.flatMap((s) => s.ext);

/**
 * Malware scanning hook (SEC-06: "where supported"). Replace with the approved
 * scanner (e.g. ClamAV via clamd). The default only rejects the EICAR test file,
 * so the rejection path can be exercised end to end.
 */
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!';
let scanner: Scanner = async (buffer) => ({ clean: !buffer.includes(EICAR) });
export function setScanner(fn: Scanner): void {
  scanner = fn;
}

/** Validate size, extension and content signature, then scan. Returns the detected MIME type. */
export async function inspectFile(file: UploadedFile | undefined): Promise<{ mimeType: string; ext: string }> {
  if (!file?.buffer?.length) throw badRequest('Choose a file to upload', { file: 'Required' });
  if (file.size > MAX_FILE_BYTES) throw badRequest('File is larger than the 10 MB limit', { file: 'Too large' });
  const ext = path.extname(file.originalname || '').toLowerCase();
  const sig = SIGNATURES.find((s) => s.ext.includes(ext));
  if (!sig) throw badRequest(`Only ${ALLOWED_EXTENSIONS.join(', ')} files are accepted`, { file: 'File type not allowed' });
  if (!sig.test(file.buffer)) throw badRequest('The file content does not match its type', { file: 'Content does not match extension' });
  const result = await scanner(file.buffer);
  if (!result.clean) throw badRequest('The file failed the security scan and was not stored', { file: 'Rejected by security scan' });
  return { mimeType: sig.mime, ext };
}

const KEY_RX = /^[a-f0-9]{64}\.[a-z]{3,4}$/;

export async function saveFile(buffer: Buffer, ext: string): Promise<string> {
  const key = `${randomToken()}${ext}`;
  await fs.mkdir(uploadDir(), { recursive: true });
  await fs.writeFile(path.join(uploadDir(), key), buffer, { flag: 'wx' });
  return key;
}

export async function openFile(key: string | null | undefined) {
  if (!key || !KEY_RX.test(key)) throw notFound('No file is stored for this record');
  const full = path.join(uploadDir(), key);
  try {
    await fs.access(full);
  } catch {
    throw notFound('The stored file could not be found');
  }
  return createReadStream(full);
}
