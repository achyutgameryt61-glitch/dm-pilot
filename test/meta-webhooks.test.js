import test from 'node:test';
import assert from 'node:assert/strict';
import { subscribePageToInstagramMessages } from '../lib/meta-webhooks.js';

test('subscribes the linked Page to messages using its Page token', async () => {
  let request;
  const result = await subscribePageToInstagramMessages('page-123', 'page-token', {
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return { ok: true, json: async () => ({ success: true }) };
    }
  });
  assert.equal(request.url.origin, 'https://graph.facebook.com');
  assert.match(request.url.pathname, /\/page-123\/subscribed_apps$/);
  assert.equal(request.url.searchParams.get('subscribed_fields'), 'messages');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.authorization, 'Bearer page-token');
  assert.equal(request.options.redirect, 'error');
  assert.deepEqual(result, { subscribed: true });
});

test('rejects missing credentials and Meta subscription failures', async () => {
  await assert.rejects(subscribePageToInstagramMessages('', 'token'), /required/);
  await assert.rejects(subscribePageToInstagramMessages('page', 'token', {
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: { code: 10 } }) })
  }), (error) => error.message.includes('could not subscribe') && error.metaType === 10);
});
