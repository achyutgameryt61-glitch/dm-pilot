import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCustomerEmail,
  validateCustomerPassword,
  hashCustomerPassword,
  verifyCustomerPassword,
  createOpaqueAuthToken,
  hashOpaqueAuthToken
} from '../lib/customer-auth.js';

test('customer email normalization is stable and rejects malformed input', () => {
  assert.equal(normalizeCustomerEmail('  Person@Example.COM '), 'person@example.com');
  assert.equal(normalizeCustomerEmail('not-an-email'), null);
  assert.equal(normalizeCustomerEmail('bad\n@example.com'), null);
  assert.equal(normalizeCustomerEmail('x'.repeat(321) + '@example.com'), null);
});

test('customer passwords enforce length and verify only the matching password', async () => {
  assert.equal(validateCustomerPassword('short'), false);
  assert.equal(validateCustomerPassword('correct horse battery staple'), true);
  const encoded = await hashCustomerPassword('correct horse battery staple');
  assert.match(encoded, /^scrypt\$32768\$8\$1\$/);
  assert.equal(await verifyCustomerPassword('correct horse battery staple', encoded), true);
  assert.equal(await verifyCustomerPassword('different password value', encoded), false);
  assert.equal(await verifyCustomerPassword('correct horse battery staple', 'scrypt$999999999$8$1$00$00'), false);
});

test('opaque verification tokens are random, hashed, and strictly parsed', () => {
  const first = createOpaqueAuthToken();
  const second = createOpaqueAuthToken();
  assert.notEqual(first.token, second.token);
  assert.match(first.tokenHash, /^[a-f0-9]{64}$/);
  assert.equal(hashOpaqueAuthToken(first.token), first.tokenHash);
  assert.equal(hashOpaqueAuthToken('invalid'), null);
  assert.equal(hashOpaqueAuthToken(null), null);
});
