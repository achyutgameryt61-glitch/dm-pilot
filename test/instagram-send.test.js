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

test('sends via linked Page ID with Page token and RESPONSE messaging type', async () => {
  let request;
  const result = await sendInstagramTextMessage({
    pageId: 'page-1', recipientId: 'ig-scoped-user', pageAccessToken: 'page-token', text: 'Hello!',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({ recipient_id: 'ig-scoped-user', message_id: 'out-1' }) };
    }
  });
  assert.equal(request.url, 'https://graph.facebook.com/v27.0/page-1/messages');
  assert.equal(request.options.headers.authorization, 'Bearer page-token');
  assert.deepEqual(request.body, {
    recipient: { id: 'ig-scoped-user' },
    messaging_type: 'RESPONSE',
    message: { text: 'Hello!' }
  });
  assert.deepEqual(result, { messageId: 'out-1', recipientId: 'ig-scoped-user' });
});

test('requires a Page token and rejects provider errors', async () => {
  await assert.rejects(sendInstagramTextMessage({
    pageId: 'p', recipientId: 'u', pageAccessToken: '', text: 'Hello'
  }), /Page access token/);
  await assert.rejects(sendInstagramTextMessage({
    pageId: 'p', recipientId: 'u', pageAccessToken: 't', text: 'hello',
    fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 10 } }) })
  }), (error) => error.message === 'Meta Instagram message send failed.' && error.metaCode === 10);
});
