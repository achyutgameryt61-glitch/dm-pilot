import test from 'node:test';
import assert from 'node:assert/strict';
import { isWithinInstagramReplyWindow, sendInstagramTextMessage } from '../lib/instagram-send.js';

test('enforces standard 24-hour reply window', () => {
  const now = 2_000_000_000_000;
  assert.equal(isWithinInstagramReplyWindow(now - 60_000, now), true);
  assert.equal(isWithinInstagramReplyWindow(now - 24 * 60 * 60 * 1000 - 1, now), false);
  assert.equal(isWithinInstagramReplyWindow(now + 60_000, now), true);
  assert.equal(isWithinInstagramReplyWindow('bad', now), false);
});

test('sends via Instagram professional account ID with Instagram Login token', async () => {
  let request;
  const result = await sendInstagramTextMessage({
    instagramUserId: 'ig-account-1', recipientId: 'ig-scoped-user', accessToken: 'instagram-user-token', text: 'Hello!',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({ recipient_id: 'ig-scoped-user', message_id: 'out-1' }) };
    }
  });
  assert.equal(request.url, 'https://graph.instagram.com/v27.0/ig-account-1/messages');
  assert.equal(request.options.headers.authorization, 'Bearer instagram-user-token');
  assert.equal(request.options.redirect, 'error');
  assert.deepEqual(request.body, { recipient: { id: 'ig-scoped-user' }, message: { text: 'Hello!' } });
  assert.deepEqual(result, { messageId: 'out-1', recipientId: 'ig-scoped-user' });
});

test('requires Instagram Login token and rejects provider errors', async () => {
  await assert.rejects(sendInstagramTextMessage({
    instagramUserId: 'ig', recipientId: 'u', accessToken: '', text: 'Hello'
  }), /Instagram Login access token/);
  await assert.rejects(sendInstagramTextMessage({
    instagramUserId: 'ig', recipientId: 'u', accessToken: 't', text: 'hello',
    fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 10 } }) })
  }), (error) => error.message === 'Meta Instagram message send failed.' && error.metaCode === 10);
});

test('rejects messages outside the supported reply window', () => {
  const now = 2_000_000_000_000;
  assert.equal(isWithinInstagramReplyWindow(now - 24 * 60 * 60 * 1000, now), true);
  assert.equal(isWithinInstagramReplyWindow(now - 24 * 60 * 60 * 1000 - 1, now), false);
  assert.equal(isWithinInstagramReplyWindow(now + 5 * 60 * 1000 + 1, now), false);
  assert.equal(isWithinInstagramReplyWindow(0, now), false);
  assert.equal(isWithinInstagramReplyWindow(null, now), false);
});

test('rejects unsafe reply content and malformed API versions', async () => {
  const base = { instagramUserId: 'ig', recipientId: 'u', accessToken: 't' };
  await assert.rejects(sendInstagramTextMessage({ ...base, text: '   ' }), /non-empty Instagram reply/);
  await assert.rejects(sendInstagramTextMessage({ ...base, text: 'x'.repeat(1001) }), /1000 characters/);
  await assert.rejects(sendInstagramTextMessage({ ...base, text: 'Hello', graphVersion: 'v27.0/../evil' }), /Invalid Meta Graph API version/);
});

test('uses a bounded request timeout for Meta message sends', async () => {
  let receivedSignal;
  await sendInstagramTextMessage({
    instagramUserId: 'ig', recipientId: 'u', accessToken: 't', text: 'Hello', timeoutMs: 1234,
    fetchImpl: async (_url, options) => {
      receivedSignal = options.signal;
      return { ok: true, json: async () => ({ message_id: 'out-2' }) };
    }
  });
  assert.ok(receivedSignal instanceof AbortSignal);
  assert.equal(receivedSignal.aborted, false);
});
