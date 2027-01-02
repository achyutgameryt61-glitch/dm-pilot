import test from 'node:test';
import assert from 'node:assert/strict';
import { getVerifiedWebhookChallenge } from '../lib/meta-webhook-verification.js';

const valid = {
  mode: 'subscribe',
  token: 'private-verify-token',
  challenge: '123456789',
  verifyToken: 'private-verify-token'
};

test('accepts a valid Meta webhook subscription handshake', () => {
  assert.equal(getVerifiedWebhookChallenge(valid), '123456789');
});

test('rejects a missing server verification token', () => {
  assert.equal(getVerifiedWebhookChallenge({ ...valid, verifyToken: undefined }), null);
  assert.equal(getVerifiedWebhookChallenge({ ...valid, verifyToken: '' }), null);
});

test('rejects missing or mismatched request values', () => {
  assert.equal(getVerifiedWebhookChallenge({ ...valid, token: undefined }), null);
  assert.equal(getVerifiedWebhookChallenge({ ...valid, challenge: '' }), null);
  assert.equal(getVerifiedWebhookChallenge({ ...valid, mode: 'unsubscribe' }), null);
  assert.equal(getVerifiedWebhookChallenge({ ...valid, token: 'wrong-token' }), null);
  assert.equal(getVerifiedWebhookChallenge({ ...valid, token: 'x' }), null);
  assert.equal(getVerifiedWebhookChallenge({ ...valid, challenge: '<script>alert(1)</script>' }), null);
  assert.equal(getVerifiedWebhookChallenge({ ...valid, challenge: '1'.repeat(257) }), null);
});

test('webhook challenge route always returns an explicitly non-HTML content type', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(source, /res\.type\('text\/plain'\)\.status\(200\)\.send\(challenge\)/);
});
