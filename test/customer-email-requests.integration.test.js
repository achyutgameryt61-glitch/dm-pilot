import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

const enabled = Boolean(process.env.DM_PILOT_TEST_DATABASE_URL);

test('customer email intake is durably encrypted, recovers expired leases, and acknowledges only after storage', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run customer email request integration tests.'
}, async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.DM_PILOT_TEST_DATABASE_URL;
  process.env.DATABASE_SSL = 'disable';
  process.env.TOKEN_ENCRYPTION_KEY ||= randomBytes(32).toString('hex');

  const { getPool, closePool } = await import('../lib/account-store.js');
  const { registerCustomer, requestCustomerEmailVerification, requestCustomerPasswordReset, verifyCustomerEmail } = await import('../lib/customer-accounts.js');
  const { decryptToken } = await import('../lib/token-crypto.js');
  const {
    enqueueCustomerEmailRequest,
    claimNextCustomerEmailRequest,
    processNextCustomerEmailRequest
  } = await import('../lib/customer-email-requests.js');
  const pool = getPool();
  const email = `durable-intake-${randomUUID()}@example.test`;
  const password = 'durable-intake-password-123';
  const requestIds = [];
  let userId;
  let tenantId;

  try {
    const requestId = await enqueueCustomerEmailRequest({
      purpose: 'register',
      email,
      password,
      workspaceName: 'Durable test workspace'
    });
    requestIds.push(requestId);

    const stored = await pool.query(
      'SELECT purpose, status, attempts, encrypted_payload FROM customer_email_requests WHERE id = $1',
      [requestId]
    );
    assert.equal(stored.rowCount, 1);
    assert.equal(stored.rows[0].purpose, 'register');
    assert.equal(stored.rows[0].status, 'pending');
    assert.equal(Number(stored.rows[0].attempts), 0);
    const ciphertext = JSON.stringify(stored.rows[0].encrypted_payload);
    assert.ok(!ciphertext.includes(email), 'recipient email must be encrypted at rest');
    assert.ok(!ciphertext.includes(password), 'registration password must be encrypted at rest');
    assert.match(ciphertext, /ciphertext/);

    // A successful HTTP acknowledgement can now happen: the encrypted
    // command is committed even though the customer account does not exist yet.
    const before = await pool.query(
      'SELECT id FROM customer_users WHERE email_normalized = $1',
      [email]
    );
    assert.equal(before.rowCount, 0);

    // Simulate a worker crash twice after claiming the durable command.
    const firstLease = await claimNextCustomerEmailRequest({ requestIds: [requestId] });
    assert.equal(firstLease.id, requestId);
    assert.equal(firstLease.attempt, 1);

    // Simulate a crash after the account/token/outbox transaction commits
    // but before the request row is acknowledged. The retry must be safe.
    const firstAttempt = await registerCustomer({
      email,
      password,
      workspaceName: 'Durable test workspace'
    });
    assert.equal(firstAttempt.created, true);
    userId = String(firstAttempt.userId);
    tenantId = String(firstAttempt.tenantId);
    await pool.query(
      'UPDATE customer_email_requests SET lease_expires_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [requestId]
    );
    const recoveredLease = await claimNextCustomerEmailRequest({ requestIds: [requestId] });
    assert.equal(recoveredLease.id, requestId);
    assert.equal(recoveredLease.attempt, 2);
    await pool.query(
      'UPDATE customer_email_requests SET lease_expires_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [requestId]
    );

    assert.equal(await processNextCustomerEmailRequest({ requestIds: [requestId] }), true);
    const finished = await pool.query(
      'SELECT status, attempts, encrypted_payload FROM customer_email_requests WHERE id = $1',
      [requestId]
    );
    assert.equal(finished.rows[0].status, 'completed');
    assert.equal(Number(finished.rows[0].attempts), 3);
    assert.deepEqual(finished.rows[0].encrypted_payload, {}, 'completed command payload is erased');

    const customer = await pool.query(
      'SELECT id FROM customer_users WHERE email_normalized = $1',
      [email]
    );
    assert.equal(customer.rowCount, 1);
    userId = String(customer.rows[0].id);
    const membership = await pool.query(
      'SELECT tenant_id FROM tenant_memberships WHERE user_id = $1',
      [userId]
    );
    assert.equal(membership.rowCount, 1);
    tenantId = String(membership.rows[0].tenant_id);

    const outbox = await pool.query(
      'SELECT purpose, status, encrypted_payload FROM customer_email_outbox WHERE user_id = $1',
      [userId]
    );
    assert.equal(outbox.rowCount, 1);
    assert.equal(outbox.rows[0].purpose, 'verify_email');
    assert.equal(outbox.rows[0].status, 'pending');
    const queuedEmail = JSON.stringify(outbox.rows[0].encrypted_payload);
    assert.ok(!queuedEmail.includes(email));
    assert.match(queuedEmail, /ciphertext/);

    // Verification resend is idempotent if the worker crashes after the
    // account/token/outbox transaction commits but before intake completion.
    const resendRequestId = await enqueueCustomerEmailRequest({
      purpose: 'verification_resend',
      email
    });
    requestIds.push(resendRequestId);
    assert.ok(await claimNextCustomerEmailRequest({ requestIds: [resendRequestId] }));
    await requestCustomerEmailVerification(email, { sourceRequestId: resendRequestId });
    let resendOutbox = await pool.query(
      'SELECT id, status, encrypted_payload FROM customer_email_outbox WHERE source_request_id = $1',
      [resendRequestId]
    );
    assert.equal(resendOutbox.rowCount, 1);
    await pool.query(
      'UPDATE customer_email_requests SET lease_expires_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [resendRequestId]
    );
    assert.equal(await processNextCustomerEmailRequest({ requestIds: [resendRequestId] }), true);
    resendOutbox = await pool.query(
      'SELECT id, status, encrypted_payload FROM customer_email_outbox WHERE source_request_id = $1',
      [resendRequestId]
    );
    assert.equal(resendOutbox.rowCount, 1, 'retry must reuse the original verification outbox row');
    const activeVerificationTokens = await pool.query(
      `SELECT id FROM customer_auth_tokens
        WHERE user_id = $1 AND purpose = 'verify_email'
          AND used_at IS NULL AND expires_at > NOW()`,
      [userId]
    );
    assert.equal(activeVerificationTokens.rowCount, 1, 'retry must not create another active verification link');

    const resendPayload = JSON.parse(decryptToken(resendOutbox.rows[0].encrypted_payload));
    assert.equal(await verifyCustomerEmail(resendPayload.token), true);

    // Password reset uses the same request-ID idempotency fence.
    const resetRequestId = await enqueueCustomerEmailRequest({
      purpose: 'password_reset',
      email
    });
    requestIds.push(resetRequestId);
    assert.ok(await claimNextCustomerEmailRequest({ requestIds: [resetRequestId] }));
    await requestCustomerPasswordReset(email, { sourceRequestId: resetRequestId });
    let resetOutbox = await pool.query(
      'SELECT id, status, encrypted_payload FROM customer_email_outbox WHERE source_request_id = $1',
      [resetRequestId]
    );
    assert.equal(resetOutbox.rowCount, 1);
    await pool.query(
      'UPDATE customer_email_requests SET lease_expires_at = NOW() - INTERVAL \'1 second\' WHERE id = $1',
      [resetRequestId]
    );
    assert.equal(await processNextCustomerEmailRequest({ requestIds: [resetRequestId] }), true);
    resetOutbox = await pool.query(
      'SELECT id, status, encrypted_payload FROM customer_email_outbox WHERE source_request_id = $1',
      [resetRequestId]
    );
    assert.equal(resetOutbox.rowCount, 1, 'retry must reuse the original reset outbox row');
    const activeResetTokens = await pool.query(
      `SELECT id FROM customer_auth_tokens
        WHERE user_id = $1 AND purpose = 'password_reset'
          AND used_at IS NULL AND expires_at > NOW()`,
      [userId]
    );
    assert.equal(activeResetTokens.rowCount, 1, 'retry must not create another active reset link');

    // Unknown-address requests are still durably accepted and processed,
    // but they produce no customer or email outbox record.
    const unknownEmail = `unknown-intake-${randomUUID()}@example.test`;
    const unknownRequestId = await enqueueCustomerEmailRequest({
      purpose: 'verification_resend',
      email: unknownEmail
    });
    requestIds.push(unknownRequestId);
    assert.equal(await processNextCustomerEmailRequest({ requestIds: [unknownRequestId] }), true);
    const unknownResult = await pool.query(
      'SELECT status, encrypted_payload FROM customer_email_requests WHERE id = $1',
      [unknownRequestId]
    );
    assert.equal(unknownResult.rows[0].status, 'completed');
    assert.deepEqual(unknownResult.rows[0].encrypted_payload, {});
    const unknownCustomer = await pool.query(
      'SELECT id FROM customer_users WHERE email_normalized = $1',
      [unknownEmail]
    );
    assert.equal(unknownCustomer.rowCount, 0);

    // A command that has exhausted its retry budget becomes terminal and
    // its encrypted payload is removed without running business logic.
    const exhaustedId = await enqueueCustomerEmailRequest({
      purpose: 'verification_resend',
      email: `exhausted-intake-${randomUUID()}@example.test`
    });
    requestIds.push(exhaustedId);
    await pool.query(
      `UPDATE customer_email_requests
          SET attempts = 8, available_at = NOW() - INTERVAL '1 second'
        WHERE id = $1`,
      [exhaustedId]
    );
    assert.equal(await processNextCustomerEmailRequest({ requestIds: [exhaustedId] }), false);
    const exhausted = await pool.query(
      'SELECT status, last_error_code, encrypted_payload FROM customer_email_requests WHERE id = $1',
      [exhaustedId]
    );
    assert.equal(exhausted.rows[0].status, 'failed');
    assert.equal(exhausted.rows[0].last_error_code, 'retry_attempts_exhausted');
    assert.deepEqual(exhausted.rows[0].encrypted_payload, {});
  } finally {
    if (userId) await pool.query('DELETE FROM customer_users WHERE id = $1', [userId]).catch(() => {});
    if (tenantId) await pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]).catch(() => {});
    if (requestIds.length) {
      await pool.query('DELETE FROM customer_email_requests WHERE id = ANY($1::bigint[])', [requestIds]).catch(() => {});
    }
    await closePool();
  }
});
