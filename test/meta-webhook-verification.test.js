import test from 'node:test';
import assert from 'node:assert/strict';
import { getVerifiedWebhookChallenge } from '../lib/meta-webhook-verification.js';

const valid = {
  mode: 'subscribe',
  token: 'private-verify-token',
  challenge: 'challenge-123',
  verifyToken: 'private-verify-token'
};

test('accepts a valid Meta webhook subscription handshake', () => {
  assert.equal(getVerifiedWebhookChallenge(valid), 'challenge-123');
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
});
