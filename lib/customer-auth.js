import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const N = 32768;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const MAX_MEMORY = 64 * 1024 * 1024;

export function normalizeCustomerEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().normalize('NFKC').toLowerCase();
  if (email.length < 3 || email.length > 320 || /[\r\n\0]/.test(email)) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export function validateCustomerPassword(value) {
  return typeof value === 'string' &&
    Buffer.byteLength(value, 'utf8') >= 12 &&
    Buffer.byteLength(value, 'utf8') <= 1024;
}

export async function hashCustomerPassword(password) {
  if (!validateCustomerPassword(password)) {
    throw new TypeError('Password must be 12 to 1024 UTF-8 bytes.');
  }
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH, {
    N, r: R, p: P, maxmem: MAX_MEMORY
  });
  return ['scrypt', N, R, P, salt.toString('hex'), derived.toString('hex')].join('$');
}

export async function verifyCustomerPassword(password, encoded) {
  if (!validateCustomerPassword(password) || typeof encoded !== 'string' || encoded.length > 512) return false;
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt' ||
      parts[1] !== String(N) || parts[2] !== String(R) || parts[3] !== String(P) ||
      !/^[a-f0-9]{32}$/i.test(parts[4]) || !/^[a-f0-9]{128}$/i.test(parts[5])) return false;
  const expected = Buffer.from(parts[5], 'hex');
  const actual = await scrypt(password, Buffer.from(parts[4], 'hex'), KEY_LENGTH, {
    N, r: R, p: P, maxmem: MAX_MEMORY
  });
  return timingSafeEqual(actual, expected);
}

export function createOpaqueAuthToken() {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: createHash('sha256').update(token).digest('hex') };
}

export function hashOpaqueAuthToken(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
  return createHash('sha256').update(token).digest('hex');
}
