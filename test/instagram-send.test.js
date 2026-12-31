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

test('sends text with bearer auth to Instagram Send API', async () => {
  let request;
  const result = await sendInstagramTextMessage({
    instagramAccountId: 'ig-account', recipientId: 'ig-user', accessToken: 'token', text: 'Hello!',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({ recipient_id: 'ig-user', message_id: 'out-1' }) };
    }
  });
  assert.equal(request.url, 'https://graph.instagram.com/v27.0/ig-account/messages');
  assert.equal(request.options.headers.authorization, 'Bearer token');
  assert.deepEqual(request.body, { recipient: { id: 'ig-user' }, message: { text: 'Hello!' } });
  assert.deepEqual(result, { messageId: 'out-1', recipientId: 'ig-user' });
});

test('rejects invalid payload and provider errors', async () => {
  await assert.rejects(sendInstagramTextMessage({ instagramAccountId: 'a', recipientId: 'b', accessToken: 't', text: ' ' }), /non-empty/);
  await assert.rejects(sendInstagramTextMessage({
    instagramAccountId: 'a', recipientId: 'b', accessToken: 't', text: 'hello',
    fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 10 } }) })
  }), (error) => error.message === 'Meta Instagram message send failed.' && error.metaCode === 10);
});
