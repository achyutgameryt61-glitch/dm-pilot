import test from 'node:test';
import assert from 'node:assert/strict';
import { subscribeInstagramAccountToMessages } from '../lib/meta-webhooks.js';

test('subscribes the Instagram professional account to messages with its Instagram Login token', async () => {
  let request;
  const result = await subscribeInstagramAccountToMessages('ig-123', 'instagram-user-token', {
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return { ok: true, json: async () => ({ success: true }) };
    }
  });
  assert.equal(request.url.origin, 'https://graph.instagram.com');
  assert.match(request.url.pathname, /\/ig-123\/subscribed_apps$/);
  assert.equal(request.url.searchParams.get('subscribed_fields'), 'messages,messaging_postbacks');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.authorization, 'Bearer instagram-user-token');
  assert.equal(request.options.redirect, 'error');
  assert.deepEqual(result, { subscribed: true });
});

test('rejects missing credentials and Meta subscription failures', async () => {
  await assert.rejects(subscribeInstagramAccountToMessages('', 'token'), /required/);
  await assert.rejects(subscribeInstagramAccountToMessages('ig', 'token', {
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: { code: 10 } }) })
  }), (error) => error.message.includes('could not subscribe') && error.metaType === 10);
});
