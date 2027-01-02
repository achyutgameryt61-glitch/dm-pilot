import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sendCustomerVerificationEmail,
  sendCustomerPasswordResetEmail
} from '../lib/customer-email.js';

test('customer email API keeps provider credentials server-side and puts one-time tokens in URL fragments', async () => {
  const previous = {
    apiKey: process.env.RESEND_API_KEY,
    from: process.env.EMAIL_FROM,
    origin: process.env.APP_ORIGIN,
    fetch: globalThis.fetch
  };
  const requests = [];
  process.env.RESEND_API_KEY = 'server-only-resend-test-key';
  process.env.EMAIL_FROM = 'DM Pilot <verified@example.test>';
  process.env.APP_ORIGIN = 'https://dm-pilot.example.test';
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options, body: JSON.parse(options.body) });
    return new Response('{"id":"email-test"}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await sendCustomerVerificationEmail({ email: 'customer@example.test', token: 'verification-token-123456789012345678901234', idempotencyKey: 'dm-pilot/verify_email/1001' });
    await sendCustomerPasswordResetEmail({ email: 'customer@example.test', token: 'reset-token-1234567890123456789012345678', idempotencyKey: 'dm-pilot/password_reset/1002' });
    assert.equal(requests.length, 2);
    for (const [index, item] of requests.entries()) {
      assert.equal(item.url, 'https://api.resend.com/emails');
      assert.equal(item.options.headers.authorization, 'Bearer server-only-resend-test-key');
      assert.equal(item.options.headers['Idempotency-Key'], index === 0 ? 'dm-pilot/verify_email/1001' : 'dm-pilot/password_reset/1002');
      assert.equal(item.body.to[0], 'customer@example.test');
      assert.match(item.body.text, /https:\/\/dm-pilot\.example\.test\/#(?:verify|reset)=/);
      assert.doesNotMatch(item.body.text, /\?verify=|\?reset=/);
      assert.doesNotMatch(item.body.text, /server-only-resend-test-key/);
      assert.equal(item.options.redirect, 'error');
    }
  } finally {
    if (previous.apiKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = previous.apiKey;
    if (previous.from === undefined) delete process.env.EMAIL_FROM; else process.env.EMAIL_FROM = previous.from;
    if (previous.origin === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = previous.origin;
    globalThis.fetch = previous.fetch;
  }
});
