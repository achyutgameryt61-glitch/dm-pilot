import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const enabled = Boolean(process.env.DM_PILOT_TEST_DATABASE_URL);

test('customer email outbox encrypts payloads, retries transient failures and reuses provider idempotency keys', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run customer email outbox integration tests.'
}, async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.DM_PILOT_TEST_DATABASE_URL;
  process.env.DATABASE_SSL = 'disable';
  process.env.TOKEN_ENCRYPTION_KEY ||= randomBytes(32).toString('hex');

  const previous = {
    appOrigin: process.env.APP_ORIGIN,
    emailFrom: process.env.EMAIL_FROM,
    resendApiKey: process.env.RESEND_API_KEY,
    fetch: globalThis.fetch
  };
  process.env.APP_ORIGIN = 'https://dm-pilot.example.test';
  process.env.EMAIL_FROM = 'DM Pilot <verified@example.test>';
  process.env.RESEND_API_KEY = 'test-only-resend-key';

  const { getPool, closePool } = await import('../lib/account-store.js');
  const { registerCustomer } = await import('../lib/customer-accounts.js');
  const { claimNextCustomerEmailOutboxJob, processNextCustomerEmailOutboxJob } = await import('../lib/customer-email-outbox.js');
  const pool = getPool();
  const email = `outbox-${randomUUID()}@example.test`;
  const password = 'outbox-integration-password-123';
  let registration;
  let exhaustedRegistration;
  const providerCalls = [];

  globalThis.fetch = async (url, options = {}) => {
    providerCalls.push({
      url: String(url),
      idempotencyKey: options.headers?.['Idempotency-Key'],
      body: JSON.parse(options.body)
    });
    if (providerCalls.length === 1) {
      return new Response('temporary provider failure', { status: 503 });
    }
    return new Response('{"id":"outbox-email-test"}', {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    registration = await registerCustomer({ email, password });
    assert.equal(registration.created, true);

    const initial = await pool.query(
      `SELECT id, purpose, status, attempts, encrypted_payload
         FROM customer_email_outbox
        WHERE user_id = $1`,
      [registration.userId]
    );
    assert.equal(initial.rowCount, 1);
    assert.equal(initial.rows[0].purpose, 'verify_email');
    assert.equal(initial.rows[0].status, 'pending');
    assert.equal(initial.rows[0].attempts, 0);

    const storedPayload = JSON.stringify(initial.rows[0].encrypted_payload);
    assert.ok(!storedPayload.includes(email), 'recipient email must be encrypted at rest');
    assert.ok(!storedPayload.includes(registration.verificationToken), 'one-time token must be encrypted at rest');
    assert.match(storedPayload, /ciphertext/);

    // Simulate two worker crashes after claiming the message but before
    // reaching Resend. Once each lease expires, another worker must reclaim
    // the same row with a higher fenced attempt number.
    const firstLease = await claimNextCustomerEmailOutboxJob({
      userIds: [registration.userId]
    });
    assert.equal(firstLease.id, String(initial.rows[0].id));
    assert.equal(firstLease.attempt, 1);
    await pool.query(
      'UPDATE customer_email_outbox SET lease_expires_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [initial.rows[0].id]
    );
    const recoveredLease = await claimNextCustomerEmailOutboxJob({
      userIds: [registration.userId]
    });
    assert.equal(recoveredLease.id, firstLease.id);
    assert.equal(recoveredLease.attempt, 2);
    await pool.query(
      'UPDATE customer_email_outbox SET lease_expires_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [initial.rows[0].id]
    );

    assert.equal(
      await processNextCustomerEmailOutboxJob({ userIds: [registration.userId] }),
      true
    );
    assert.equal(providerCalls.length, 1);
    assert.equal(providerCalls[0].url, 'https://api.resend.com/emails');
    const environmentKey = createHash('sha256').update(new URL(process.env.APP_ORIGIN).host.toLowerCase()).digest('hex').slice(0, 16);
    assert.ok(providerCalls[0].idempotencyKey.startsWith(`dm-pilot/${environmentKey}/verify_email/`));
    assert.ok(providerCalls[0].idempotencyKey.length <= 256);
    assert.match(providerCalls[0].body.text, /#verify=/);

    const afterFailure = await pool.query(
      `SELECT status, attempts, last_error_code, available_at
         FROM customer_email_outbox WHERE id = $1`,
      [initial.rows[0].id]
    );
    assert.equal(afterFailure.rows[0].status, 'pending');
    assert.equal(Number(afterFailure.rows[0].attempts), 3);
    assert.equal(afterFailure.rows[0].last_error_code, 'provider_503');

    await pool.query(
      'UPDATE customer_email_outbox SET available_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [initial.rows[0].id]
    );
    assert.equal(
      await processNextCustomerEmailOutboxJob({ userIds: [registration.userId] }),
      true
    );
    assert.equal(providerCalls.length, 2);
    assert.equal(providerCalls[1].idempotencyKey, providerCalls[0].idempotencyKey);

    const delivered = await pool.query(
      `SELECT status, attempts, sent_at, lease_expires_at, encrypted_payload
         FROM customer_email_outbox WHERE id = $1`,
      [initial.rows[0].id]
    );
    assert.equal(delivered.rows[0].status, 'sent');
    assert.equal(Number(delivered.rows[0].attempts), 4);
    assert.ok(delivered.rows[0].sent_at);
    assert.equal(delivered.rows[0].lease_expires_at, null);
    assert.deepEqual(delivered.rows[0].encrypted_payload, {}, 'sent outbox payload is erased');
    exhaustedRegistration = await registerCustomer({
      email: `outbox-exhausted-${randomUUID()}@example.test`,
      password
    });
    assert.equal(exhaustedRegistration.created, true);
    const exhaustedJob = await pool.query(
      'SELECT id FROM customer_email_outbox WHERE user_id = $1',
      [exhaustedRegistration.userId]
    );
    assert.equal(exhaustedJob.rowCount, 1);
    await pool.query(
      `UPDATE customer_email_outbox
          SET attempts = 8, available_at = NOW() - INTERVAL '1 second'
        WHERE id = $1`,
      [exhaustedJob.rows[0].id]
    );
    assert.equal(
      await processNextCustomerEmailOutboxJob({ userIds: [exhaustedRegistration.userId] }),
      false
    );
    const exhaustedState = await pool.query(
      'SELECT status, last_error_code, encrypted_payload FROM customer_email_outbox WHERE id = $1',
      [exhaustedJob.rows[0].id]
    );
    assert.equal(exhaustedState.rows[0].status, 'failed');
    assert.equal(exhaustedState.rows[0].last_error_code, 'retry_attempts_exhausted');
    assert.deepEqual(exhaustedState.rows[0].encrypted_payload, {}, 'exhausted payload is erased');
    assert.equal(providerCalls.length, 2, 'exhausted jobs must not call the provider again');
  } finally {
    globalThis.fetch = previous.fetch;
    if (exhaustedRegistration?.userId) {
      await pool.query('DELETE FROM customer_users WHERE id = $1', [exhaustedRegistration.userId]).catch(() => {});
    }
    if (exhaustedRegistration?.tenantId) {
      await pool.query('DELETE FROM tenants WHERE id = $1', [exhaustedRegistration.tenantId]).catch(() => {});
    }
    if (registration?.userId) {
      await pool.query('DELETE FROM customer_users WHERE id = $1', [registration.userId]).catch(() => {});
    }
    if (registration?.tenantId) {
      await pool.query('DELETE FROM tenants WHERE id = $1', [registration.tenantId]).catch(() => {});
    }
    if (previous.appOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous.appOrigin;
    if (previous.emailFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = previous.emailFrom;
    if (previous.resendApiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previous.resendApiKey;
    await closePool();
  }
});
