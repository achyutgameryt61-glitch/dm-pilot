import test from 'node:test';
import assert from 'node:assert/strict';
import { getOrCreateCsrfToken, isValidCsrfToken } from '../lib/csrf-protection.js';

test('creates an unpredictable server-side token and reuses it within one session', () => {
  const session = {};
  const token = getOrCreateCsrfToken(session);
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(session.csrfToken, token);
  assert.equal(getOrCreateCsrfToken(session), token);
  assert.notEqual(getOrCreateCsrfToken({}), token);
});

test('validates only the exact session token using a constant-time byte comparison', () => {
  const token = getOrCreateCsrfToken({});
  assert.equal(isValidCsrfToken(token, token), true);
  assert.equal(isValidCsrfToken(token, 'a'.repeat(64)), false);
  assert.equal(isValidCsrfToken(token, 'a'.repeat(63)), false);
  assert.equal(isValidCsrfToken(token, 'g'.repeat(64)), false);
  assert.equal(isValidCsrfToken(token, ['a'.repeat(64)]), false);
  assert.equal(isValidCsrfToken(undefined, token), false);
  assert.equal(isValidCsrfToken(token, undefined), false);
});

test('does not accept malformed or truncated token values', () => {
  const token = getOrCreateCsrfToken({});
  for (const value of ['', 'short', token.slice(1), token.toUpperCase(), null, 123]) {
    assert.equal(isValidCsrfToken(token, value), false);
  }
});
