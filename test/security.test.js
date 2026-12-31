import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { verifyMetaSignature } from '../lib/webhook-security.js';
import { encryptToken, decryptToken } from '../lib/token-crypto.js';

const secret = 'test-meta-secret';
const body = Buffer.from(JSON.stringify({ object: 'instagram', entry: [] }));
const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
const key = randomBytes(32).toString('hex');

test('accepts a valid Meta webhook signature', () => {
  assert.equal(verifyMetaSignature(body, signature, secret), true);
});
test('rejects a modified body', () => {
  assert.equal(verifyMetaSignature(Buffer.from(body.toString() + ' '), signature, secret), false);
});
test('rejects malformed or missing signatures', () => {
  assert.equal(verifyMetaSignature(body, 'bad', secret), false);
  assert.equal(verifyMetaSignature(body, null, secret), false);
});
test('rejects missing secret and non-buffer bodies', () => {
  assert.equal(verifyMetaSignature(body, signature, ''), false);
  assert.equal(verifyMetaSignature(body.toString(), signature, secret), false);
});
test('encrypts and decrypts an access token', () => {
  const encrypted = encryptToken('example-access-token', key);
  assert.notEqual(encrypted.ciphertext, Buffer.from('example-access-token').toString('base64'));
  assert.equal(decryptToken(encrypted, key), 'example-access-token');
});
test('uses a fresh IV for each encryption', () => {
  const a = encryptToken('same-token', key);
  const b = encryptToken('same-token', key);
  assert.notEqual(a.iv, b.iv);
});
test('rejects tampered ciphertext and incorrect keys', () => {
  const encrypted = encryptToken('secret-token', key);
  encrypted.ciphertext = Buffer.from('tampered').toString('base64');
  assert.throws(() => decryptToken(encrypted, key));
  const fresh = encryptToken('secret-token', key);
  assert.throws(() => decryptToken(fresh, randomBytes(32).toString('hex')));
});
test('rejects invalid encryption keys and empty tokens', () => {
  assert.throws(() => encryptToken('token', 'short'));
  assert.throws(() => encryptToken('', key));
});
