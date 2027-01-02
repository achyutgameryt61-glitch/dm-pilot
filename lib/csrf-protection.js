import { randomBytes, timingSafeEqual } from 'node:crypto';

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export function getOrCreateCsrfToken(session) {
  if (!session || typeof session !== 'object') {
    throw new TypeError('A server-side session is required for CSRF protection.');
  }
  if (typeof session.csrfToken !== 'string' || !TOKEN_PATTERN.test(session.csrfToken)) {
    session.csrfToken = randomBytes(32).toString('hex');
  }
  return session.csrfToken;
}

export function isValidCsrfToken(expectedToken, suppliedToken) {
  if (typeof expectedToken !== 'string' || typeof suppliedToken !== 'string') return false;
  if (!TOKEN_PATTERN.test(expectedToken) || !TOKEN_PATTERN.test(suppliedToken)) return false;
  const expected = Buffer.from(expectedToken, 'hex');
  const supplied = Buffer.from(suppliedToken, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}
