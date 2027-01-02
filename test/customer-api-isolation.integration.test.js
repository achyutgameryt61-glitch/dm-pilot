import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

const enabled = Boolean(process.env.DM_PILOT_TEST_DATABASE_URL);

test('HTTP API enforces separate customer sessions and rejects cross-tenant account and inbox access', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run customer API isolation tests.'
}, async () => {
  process.env.NODE_ENV = 'test';
  process.env.DM_PILOT_NO_LISTEN = 'true';
  process.env.DATABASE_URL = process.env.DM_PILOT_TEST_DATABASE_URL;
  process.env.DATABASE_SSL = 'disable';
  process.env.TOKEN_ENCRYPTION_KEY ||= randomBytes(32).toString('hex');
  process.env.SESSION_SECRET = 'http-integration-session-secret-with-more-than-32-bytes';
  const { app } = await import('../server.js');
  const { getPool, enqueueIncomingInstagramMessage, closePool } = await import('../lib/account-store.js');
  const { registerCustomer, verifyCustomerEmail } = await import('../lib/customer-accounts.js');
  const { saveTenantInstagramAccount } = await import('../lib/tenant-account-store.js');
  const { getCustomerEmailRequestKey, processNextCustomerEmailRequest } = await import('../lib/customer-email-requests.js');
  const { processNextCustomerEmailOutboxJob } = await import('../lib/customer-email-outbox.js');
  const previousEmailEnv = {
    appOrigin: process.env.APP_ORIGIN,
    emailFrom: process.env.EMAIL_FROM,
    resendApiKey: process.env.RESEND_API_KEY
  };
  const originalFetch = globalThis.fetch;
  const sentVerificationEmails = [];

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  process.env.APP_ORIGIN = origin;
  process.env.EMAIL_FROM = 'DM Pilot <verified@example.test>';
  process.env.RESEND_API_KEY = 'test-only-resend-key';
  globalThis.fetch = async (url, options = {}) => {
    if (String(url) === 'https://api.resend.com/emails') {
      sentVerificationEmails.push({ url: String(url), options, body: JSON.parse(options.body) });
      return new Response('{"id":"test-email"}', {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return originalFetch(url, options);
  };

  const pool = getPool();
  const suffix = randomUUID();
  const emailA = `http-a-${suffix}@example.test`;
  const emailB = `http-b-${suffix}@example.test`;
  const newRegistrationEmail = `http-register-${suffix}@example.test`;
  const customerEmailRequestKeys = [
    getCustomerEmailRequestKey('register', emailA),
    getCustomerEmailRequestKey('register', newRegistrationEmail),
    getCustomerEmailRequestKey('verification_resend', `pending-resend-${suffix}@example.test`),
    getCustomerEmailRequestKey('verification_resend', `unknown-resend-${suffix}@example.test`),
    getCustomerEmailRequestKey('password_reset', emailA),
    getCustomerEmailRequestKey('password_reset', `unknown-reset-${suffix}@example.test`)
  ];
  let userA;
  let userB;
  let pendingResendUser;
  let cookieA;
  let cookieB;

  async function request(path, { method = 'GET', body, cookie, csrf = true } = {}) {
    const headers = { Origin: origin, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let requestCookie = cookie;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase()) && csrf) {
      const tokenHeaders = { Origin: origin, Accept: 'application/json' };
      if (requestCookie) tokenHeaders.Cookie = requestCookie;
      const tokenResponse = await fetch(origin + '/api/csrf-token', { headers: tokenHeaders });
      const tokenData = await tokenResponse.json().catch(() => ({}));
      assert.equal(tokenResponse.status, 200, 'a session-bound CSRF token should be issued before a mutation');
      assert.match(tokenData.csrfToken || '', /^[a-f0-9]{64}$/);
      const tokenCookieMatch = (tokenResponse.headers.get('set-cookie') || '').match(/dm_pilot\.sid=([^;]+)/);
      if (tokenCookieMatch) requestCookie = `dm_pilot.sid=${tokenCookieMatch[1]}`;
      headers['X-CSRF-Token'] = tokenData.csrfToken;
    }
    if (requestCookie) headers.Cookie = requestCookie;
    const response = await fetch(origin + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const setCookie = response.headers.get('set-cookie') || '';
    const match = setCookie.match(/dm_pilot\.sid=([^;]+)/);
    return {
      response,
      data: await response.json().catch(() => ({})),
      cookie: match ? `dm_pilot.sid=${match[1]}` : requestCookie
    };
  }

  async function waitForEmailRequestCompletion(requestKeys) {
    const deadline = Date.now() + 5000;
    let result;
    while (Date.now() < deadline) {
      await processNextCustomerEmailRequest({ requestKeys });
      result = await pool.query(
        `SELECT status FROM customer_email_requests
          WHERE request_key = ANY($1::text[])`,
        [requestKeys]
      );
      if (result.rowCount === requestKeys.length &&
          result.rows.every((row) => row.status === 'completed')) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(result?.rowCount || 0, requestKeys.length, 'all durable email requests should exist');
    assert.ok(result.rows.every((row) => row.status === 'completed'), 'all durable email requests should complete');
  }

  async function waitForEmailCount(expected) {
    const deadline = Date.now() + 5000;
    while (sentVerificationEmails.length < expected && Date.now() < deadline) {
      await processNextCustomerEmailRequest({ requestKeys: customerEmailRequestKeys });
      const targets = await pool.query(
        'SELECT id FROM customer_users WHERE email_normalized = ANY($1::text[])',
        [[emailA, emailB, newRegistrationEmail, `pending-resend-${suffix}@example.test`]]
      );
      if (targets.rowCount) {
        await processNextCustomerEmailOutboxJob({
          userIds: targets.rows.map((row) => String(row.id))
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(sentVerificationEmails.length, expected, 'expected email delivery was not triggered');
    // Allow the unknown-address lookup to finish too; it must not send.
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(sentVerificationEmails.length, expected, 'unknown email triggered a delivery');
  }

  try {
    const missingCsrf = await request('/api/customer/register', {
      method: 'POST',
      csrf: false,
      body: { email: `csrf-missing-${suffix}@example.test`, password: 'csrf-protection-test-password' }
    });
    assert.equal(missingCsrf.response.status, 403);
    assert.equal(missingCsrf.data.code, 'CSRF_TOKEN_INVALID');

    userA = await registerCustomer({ email: emailA, password: 'customer-a-password-123' });
    userB = await registerCustomer({ email: emailB, password: 'customer-b-password-456' });
    assert.equal(userA.created, true);
    assert.equal(userB.created, true);
    assert.equal(await verifyCustomerEmail(userA.verificationToken), true);
    assert.equal(await verifyCustomerEmail(userB.verificationToken), true);
    const completedVerificationJobs = await pool.query(
      `SELECT status, encrypted_payload FROM customer_email_outbox
        WHERE user_id = ANY($1::bigint[])`,
      [[userA.userId, userB.userId]]
    );
    assert.equal(completedVerificationJobs.rowCount, 2);
    assert.ok(completedVerificationJobs.rows.every((row) => row.status === 'cancelled' && JSON.stringify(row.encrypted_payload) === '{}'));

    const accountA = await saveTenantInstagramAccount({
      tenantId: userA.tenantId,
      instagramUserId: 'http-a-' + suffix,
      username: 'private_http_a',
      accessToken: 'http-private-token-a'
    });
    const accountB = await saveTenantInstagramAccount({
      tenantId: userB.tenantId,
      instagramUserId: 'http-b-' + suffix,
      username: 'private_http_b',
      accessToken: 'http-private-token-b'
    });
    const inboxA = await enqueueIncomingInstagramMessage({
      eventKey: 'http-a-event:' + suffix,
      instagramAccountId: 'http-a-' + suffix,
      senderId: 'http-sender-a',
      text: 'Private HTTP message A',
      timestamp: Date.now()
    });
    const inboxB = await enqueueIncomingInstagramMessage({
      eventKey: 'http-b-event:' + suffix,
      instagramAccountId: 'http-b-' + suffix,
      senderId: 'http-sender-b',
      text: 'Private HTTP message B',
      timestamp: Date.now()
    });
    assert.equal(inboxA.status, 'queued');
    assert.equal(inboxB.status, 'queued');

    const loginA = await request('/api/customer/login', {
      method: 'POST', body: { email: emailA, password: 'customer-a-password-123' }
    });
    assert.equal(loginA.response.status, 200);
    cookieA = loginA.cookie;
    assert.ok(cookieA);

    const listA = await request('/api/accounts/available', { cookie: cookieA });
    assert.deepEqual(listA.data.accounts.map((item) => item.username), ['private_http_a']);
    assert.doesNotMatch(JSON.stringify(listA.data), /private_http_b|http-private-token-b/);

    const selectedA = await request('/api/accounts/select', {
      method: 'POST', cookie: cookieA, body: { accountId: 'http-a-' + suffix }
    });
    assert.equal(selectedA.response.status, 200);
    cookieA = selectedA.cookie || cookieA;

    const guessedB = await request('/api/accounts/select', {
      method: 'POST', cookie: cookieA, body: { accountId: 'http-b-' + suffix }
    });
    assert.equal(guessedB.response.status, 404);

    const inboxForA = await request('/api/inbox?limit=20', { cookie: cookieA });
    assert.equal(inboxForA.response.status, 200);
    assert.equal(inboxForA.data.messages.length, 1);
    assert.equal(inboxForA.data.messages[0].text, 'Private HTTP message A');
    assert.doesNotMatch(JSON.stringify(inboxForA.data), /Private HTTP message B/);

    const foreignCursorA = await request(
      `/api/inbox?limit=20&before=${encodeURIComponent(inboxB.inboxId)}`,
      { cookie: cookieA }
    );
    assert.equal(foreignCursorA.response.status, 200);
    assert.doesNotMatch(JSON.stringify(foreignCursorA.data), /Private HTTP message B/);

    const guessedMessage = await request(`/api/inbox/${inboxB.inboxId}/test-reply`, {
      method: 'POST', cookie: cookieA, body: {}
    });
    assert.equal(guessedMessage.response.status, 409);

    const loginB = await request('/api/customer/login', {
      method: 'POST', body: { email: emailB, password: 'customer-b-password-456' }
    });
    assert.equal(loginB.response.status, 200);
    cookieB = loginB.cookie;
    const listB = await request('/api/accounts/available', { cookie: cookieB });
    assert.deepEqual(listB.data.accounts.map((item) => item.username), ['private_http_b']);
    assert.doesNotMatch(JSON.stringify(listB.data), /private_http_a|http-private-token-a/);

    const guessedA = await request('/api/accounts/select', {
      method: 'POST', cookie: cookieB, body: { accountId: 'http-a-' + suffix }
    });
    assert.equal(guessedA.response.status, 404);

    const selectedB = await request('/api/accounts/select', {
      method: 'POST', cookie: cookieB, body: { accountId: 'http-b-' + suffix }
    });
    assert.equal(selectedB.response.status, 200);
    cookieB = selectedB.cookie || cookieB;
    const inboxForB = await request('/api/inbox?limit=20', { cookie: cookieB });
    assert.equal(inboxForB.response.status, 200);
    assert.equal(inboxForB.data.messages.length, 1);
    assert.equal(inboxForB.data.messages[0].text, 'Private HTTP message B');
    assert.doesNotMatch(JSON.stringify(inboxForB.data), /Private HTTP message A/);

    const foreignCursorB = await request(
      `/api/inbox?limit=20&before=${encodeURIComponent(inboxA.inboxId)}`,
      { cookie: cookieB }
    );
    assert.equal(foreignCursorB.response.status, 200);
    assert.doesNotMatch(JSON.stringify(foreignCursorB.data), /Private HTTP message A/);
    const guessedMessageA = await request(`/api/inbox/${inboxA.inboxId}/test-reply`, {
      method: 'POST', cookie: cookieB, body: {}
    });
    assert.equal(guessedMessageA.response.status, 409);

    // Invalid reset tokens must be rate-limited before password hashing.
    for (let index = 0; index < 10; index += 1) {
      const invalidReset = await request('/api/customer/password-reset/complete', {
        method: 'POST',
        body: { token: 'invalid-reset-token', password: 'new-password-12345' }
      });
      assert.equal(invalidReset.response.status, 400);
    }
    const throttledReset = await request('/api/customer/password-reset/complete', {
      method: 'POST',
      body: { token: 'invalid-reset-token', password: 'new-password-12345' }
    });
    assert.equal(throttledReset.response.status, 429);

    const logoutA = await request('/api/customer/logout', { method: 'POST', cookie: cookieA });
    assert.equal(logoutA.response.status, 200);
    const afterLogout = await request('/api/accounts/available', { cookie: cookieA });
    assert.equal(afterLogout.response.status, 401);

    // Registering an existing and a new email must return the same response.
    // Only the new address should result in a verification email.
    const existingRegistration = await request('/api/customer/register', {
      method: 'POST',
      body: { email: emailA, password: 'existing-registration-password-123' }
    });
    const newRegistration = await request('/api/customer/register', {
      method: 'POST',
      body: { email: newRegistrationEmail, password: 'new-registration-password-123' }
    });
    assert.equal(existingRegistration.response.status, 202);
    assert.equal(newRegistration.response.status, 202);
    assert.deepEqual(existingRegistration.data, newRegistration.data);

    // The generic response is sent only after both commands are durably
    // stored, while the account lookup and account creation remain deferred.
    const registrationQueue = await pool.query(
      `SELECT status, encrypted_payload FROM customer_email_requests
        WHERE request_key = ANY($1::text[])`,
      [customerEmailRequestKeys.slice(0, 2)]
    );
    assert.equal(registrationQueue.rowCount, 2);
    assert.ok(registrationQueue.rows.every((row) => row.status === 'pending'));
    const pendingNewCustomer = await pool.query(
      'SELECT id FROM customer_users WHERE email_normalized = $1',
      [newRegistrationEmail]
    );
    assert.equal(pendingNewCustomer.rowCount, 0);
    assert.ok(registrationQueue.rows.every((row) => {
      const encrypted = JSON.stringify(row.encrypted_payload);
      return !encrypted.includes(emailA) &&
        !encrypted.includes(newRegistrationEmail) &&
        !encrypted.includes('existing-registration-password-123') &&
        !encrypted.includes('new-registration-password-123') &&
        encrypted.includes('ciphertext');
    }));

    await waitForEmailRequestCompletion(customerEmailRequestKeys.slice(0, 2));
    await waitForEmailCount(1);
    const completedRegistrationQueue = await pool.query(
      `SELECT status, encrypted_payload FROM customer_email_requests
        WHERE request_key = ANY($1::text[])`,
      [customerEmailRequestKeys.slice(0, 2)]
    );
    assert.ok(completedRegistrationQueue.rows.every((row) =>
      row.status === 'completed' && JSON.stringify(row.encrypted_payload) === '{}'
    ));
    assert.equal(sentVerificationEmails[0].body.subject, 'Verify your DM Pilot account');
    assert.ok(sentVerificationEmails[0].options.headers['Idempotency-Key']);
    assert.match(sentVerificationEmails[0].body.text, /#verify=/);
    const createdRegistration = await pool.query(
      `SELECT u.id, m.tenant_id
         FROM customer_users u
         JOIN tenant_memberships m ON m.user_id = u.id
        WHERE u.email_normalized = $1`,
      [newRegistrationEmail]
    );
    assert.equal(createdRegistration.rowCount, 1);

    // A pending customer can request a fresh link, while an unknown email
    // receives the same public response and does not trigger an email.
    pendingResendUser = await registerCustomer({
      email: `pending-resend-${suffix}@example.test`,
      password: 'pending-resend-password-123'
    });
    assert.equal(pendingResendUser.created, true);
    const resendResponse = await request('/api/customer/verification/resend', {
      method: 'POST',
      body: { email: `pending-resend-${suffix}@example.test` }
    });
    const unknownResendResponse = await request('/api/customer/verification/resend', {
      method: 'POST',
      body: { email: `unknown-resend-${suffix}@example.test` }
    });
    assert.equal(resendResponse.response.status, 202);
    assert.equal(unknownResendResponse.response.status, 202);
    assert.deepEqual(resendResponse.data, unknownResendResponse.data);
    const resendQueue = await pool.query(
      `SELECT status, encrypted_payload FROM customer_email_requests
        WHERE request_key = ANY($1::text[])`,
      [customerEmailRequestKeys.slice(2, 4)]
    );
    assert.equal(resendQueue.rowCount, 2);
    assert.ok(resendQueue.rows.every((row) => row.status === 'pending'));
    await waitForEmailRequestCompletion(customerEmailRequestKeys.slice(2, 4));

    // Wait for the resend transaction to cancel the original queued token and
    // atomically enqueue its replacement before the test worker drains mail.
    const resendQueueDeadline = Date.now() + 5000;
    let resendQueueRows;
    while (Date.now() < resendQueueDeadline) {
      await processNextCustomerEmailRequest({ requestKeys: customerEmailRequestKeys });
      resendQueueRows = await pool.query(
        `SELECT status, encrypted_payload FROM customer_email_outbox
          WHERE user_id = $1 ORDER BY id`,
        [pendingResendUser.userId]
      );
      if (resendQueueRows.rowCount === 2 &&
          resendQueueRows.rows[0].status === 'cancelled' &&
          resendQueueRows.rows[1].status === 'pending') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(resendQueueRows.rowCount, 2);
    assert.deepEqual(resendQueueRows.rows.map((row) => row.status), ['cancelled', 'pending']);
    await waitForEmailCount(2);
    resendQueueRows = await pool.query(
      `SELECT status, encrypted_payload FROM customer_email_outbox
        WHERE user_id = $1 ORDER BY id`,
      [pendingResendUser.userId]
    );
    assert.deepEqual(resendQueueRows.rows.map((row) => row.status), ['cancelled', 'sent']);
    assert.ok(resendQueueRows.rows.every((row) => JSON.stringify(row.encrypted_payload) === '{}'));
    assert.equal(sentVerificationEmails[1].url, 'https://api.resend.com/emails');
    assert.match(sentVerificationEmails[1].body.text, /#verify=/);
    assert.doesNotMatch(sentVerificationEmails[1].body.text, /\?verify=/);

    // Password-reset requests must be generic for both an existing account
    // and an unknown address, while only the verified account gets an email.
    const resetResponse = await request('/api/customer/password-reset/request', {
      method: 'POST',
      body: { email: emailA }
    });
    const unknownResetResponse = await request('/api/customer/password-reset/request', {
      method: 'POST',
      body: { email: `unknown-reset-${suffix}@example.test` }
    });
    assert.equal(resetResponse.response.status, 200);
    assert.equal(unknownResetResponse.response.status, 200);
    assert.deepEqual(resetResponse.data, unknownResetResponse.data);
    const resetQueue = await pool.query(
      `SELECT status, encrypted_payload FROM customer_email_requests
        WHERE request_key = ANY($1::text[])`,
      [customerEmailRequestKeys.slice(4, 6)]
    );
    assert.equal(resetQueue.rowCount, 2);
    assert.ok(resetQueue.rows.every((row) => row.status === 'pending'));
    await waitForEmailRequestCompletion(customerEmailRequestKeys.slice(4, 6));
    await waitForEmailCount(3);
    const completedResetQueue = await pool.query(
      `SELECT status, encrypted_payload FROM customer_email_requests
        WHERE request_key = ANY($1::text[])`,
      [customerEmailRequestKeys.slice(4, 6)]
    );
    assert.ok(completedResetQueue.rows.every((row) =>
      row.status === 'completed' && JSON.stringify(row.encrypted_payload) === '{}'
    ));
    assert.equal(sentVerificationEmails[2].body.subject, 'Reset your DM Pilot password');
    assert.ok(sentVerificationEmails[2].options.headers['Idempotency-Key']);
    assert.match(sentVerificationEmails[2].body.text, /#reset=/);
    assert.doesNotMatch(sentVerificationEmails[2].body.text, /\?reset=/);
  } finally {
    if (cookieA) await request('/api/customer/logout', { method: 'POST', cookie: cookieA }).catch(() => {});
    if (cookieB) await request('/api/customer/logout', { method: 'POST', cookie: cookieB }).catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    const httpRegistrationCleanup = await pool.query(
      `SELECT u.id, m.tenant_id
         FROM customer_users u
         JOIN tenant_memberships m ON m.user_id = u.id
        WHERE u.email_normalized = $1`,
      [newRegistrationEmail]
    );
    if (httpRegistrationCleanup.rowCount) {
      const registrationUserId = httpRegistrationCleanup.rows[0].id;
      const registrationTenantId = httpRegistrationCleanup.rows[0].tenant_id;
      await pool.query('DELETE FROM customer_users WHERE id = $1', [registrationUserId]);
      await pool.query('DELETE FROM tenants WHERE id = $1', [registrationTenantId]);
    }
    if (userA?.userId) await pool.query('DELETE FROM customer_users WHERE id = $1', [userA.userId]);
    if (userB?.userId) await pool.query('DELETE FROM customer_users WHERE id = $1', [userB.userId]);
    if (pendingResendUser?.userId) await pool.query('DELETE FROM customer_users WHERE id = $1', [pendingResendUser.userId]);
    if (userA?.tenantId) await pool.query('DELETE FROM tenants WHERE id = $1', [userA.tenantId]);
    if (userB?.tenantId) await pool.query('DELETE FROM tenants WHERE id = $1', [userB.tenantId]);
    if (pendingResendUser?.tenantId) await pool.query('DELETE FROM tenants WHERE id = $1', [pendingResendUser.tenantId]);
    await pool.query('DELETE FROM customer_email_requests WHERE request_key = ANY($1::text[])', [customerEmailRequestKeys]);
    globalThis.fetch = originalFetch;
    if (previousEmailEnv.appOrigin === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = previousEmailEnv.appOrigin;
    if (previousEmailEnv.emailFrom === undefined) delete process.env.EMAIL_FROM; else process.env.EMAIL_FROM = previousEmailEnv.emailFrom;
    if (previousEmailEnv.resendApiKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = previousEmailEnv.resendApiKey;
    await closePool();
  }
});
