import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { getPool, closePool } from '../lib/account-store.js';
import {
  registerCustomer,
  verifyCustomerEmail,
  authenticateCustomer,
  getCustomerSessionIdentity,
  requestCustomerPasswordReset,
  requestCustomerEmailVerification,
  deletePendingCustomerRegistration,
  resetCustomerPassword,
  consumeCustomerAuthRateLimit
} from '../lib/customer-accounts.js';

const enabled = Boolean(process.env.DM_PILOT_TEST_DATABASE_URL);

test('database-backed customer auth rate limits are atomic and shared across app instances', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run customer auth integration tests.'
}, async () => {
  const previousSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'integration-test-session-secret-which-is-long-enough-32-bytes';
  try {
    const staleKeyHash = createHmac('sha256', process.env.SESSION_SECRET)
      .update('stale-rate-limit-cleanup-test')
      .digest('hex');
    await getPool().query(
      `INSERT INTO customer_auth_rate_limits
         (key_hash, purpose, window_started_at, attempts, updated_at)
       VALUES ($1, 'login', NOW() - INTERVAL '49 hours', 1, NOW() - INTERVAL '49 hours')
       ON CONFLICT (key_hash) DO UPDATE SET updated_at = NOW() - INTERVAL '49 hours'`,
      [staleKeyHash]
    );

    const clientKey = 'test-client-' + randomUUID();
    assert.equal((await consumeCustomerAuthRateLimit({ scope: 'login', clientKey, maxAttempts: 2, windowSeconds: 60 })).allowed, true);
    assert.equal((await consumeCustomerAuthRateLimit({ scope: 'login', clientKey, maxAttempts: 2, windowSeconds: 60 })).allowed, true);
    const blocked = await consumeCustomerAuthRateLimit({ scope: 'login', clientKey, maxAttempts: 2, windowSeconds: 60 });
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);

    // Simulate the original fixed window expiring while the explicit lockout
    // is still active. The blocked state must survive that rollover.
    const keyHash = createHmac('sha256', process.env.SESSION_SECRET)
      .update('login' + String.fromCharCode(0) + clientKey)
      .digest('hex');
    await getPool().query(
      `UPDATE customer_auth_rate_limits
          SET window_started_at = NOW() - INTERVAL '61 seconds'
        WHERE key_hash = $1`,
      [keyHash]
    );
    const stillBlocked = await consumeCustomerAuthRateLimit({
      scope: 'login', clientKey, maxAttempts: 2, windowSeconds: 60
    });
    assert.equal(stillBlocked.allowed, false);
    assert.ok(stillBlocked.retryAfterSeconds > 0);
    await getPool().query('DELETE FROM customer_auth_rate_limits WHERE key_hash = $1', [keyHash]);

    const staleRow = await getPool().query(
      'SELECT key_hash FROM customer_auth_rate_limits WHERE key_hash = $1',
      [staleKeyHash]
    );
    assert.equal(staleRow.rowCount, 0, 'expired rate-limit keys should be pruned');

    const resetEmailKey = 'request-email:' + randomUUID();
    assert.equal((await consumeCustomerAuthRateLimit({
      scope: 'password_reset', clientKey: resetEmailKey, maxAttempts: 3
    })).allowed, true);
    assert.equal((await consumeCustomerAuthRateLimit({
      scope: 'password_reset', clientKey: resetEmailKey, maxAttempts: 3
    })).allowed, true);
    assert.equal((await consumeCustomerAuthRateLimit({
      scope: 'password_reset', clientKey: resetEmailKey, maxAttempts: 3
    })).allowed, true);
    assert.equal((await consumeCustomerAuthRateLimit({
      scope: 'password_reset', clientKey: resetEmailKey, maxAttempts: 3
    })).allowed, false);
  } finally {
    if (previousSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSecret;
    await closePool();
  }
});

test('customer registration requires email verification and password reset revokes old sessions', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run customer auth integration tests.'
}, async () => {
  const email = `customer-${randomUUID()}@example.test`;
  const firstPassword = 'first-customer-password-123';
  const secondPassword = 'second-customer-password-456';
  let registration;
  let raceRegistration;
  try {
    registration = await registerCustomer({ email, password: firstPassword, workspaceName: 'Private test workspace' });
    assert.equal(registration.created, true);
    assert.equal(await authenticateCustomer({ email, password: firstPassword }), null);

    const resentVerification = await requestCustomerEmailVerification(email);
    assert.ok(resentVerification?.token);
    assert.equal(await deletePendingCustomerRegistration(registration.userId, registration.verificationToken), false);
    assert.equal(await verifyCustomerEmail(registration.verificationToken), false);
    assert.equal(await verifyCustomerEmail(resentVerification.token), true);
    assert.equal(await verifyCustomerEmail(resentVerification.token), false);
    assert.equal(await requestCustomerEmailVerification(email), null);

    // Verification and failed-delivery cleanup must serialize on the user
    // row: exactly one may win, without a token/user lock-order deadlock.
    const raceEmail = `verification-race-${randomUUID()}@example.test`;
    raceRegistration = await registerCustomer({
      email: raceEmail,
      password: 'verification-race-password-123'
    });
    const [raceVerified, raceDeleted] = await Promise.all([
      verifyCustomerEmail(raceRegistration.verificationToken),
      deletePendingCustomerRegistration(
        raceRegistration.userId,
        raceRegistration.verificationToken
      )
    ]);
    assert.notEqual(raceVerified, raceDeleted);
    assert.equal(
      Boolean(await authenticateCustomer({
        email: raceEmail,
        password: 'verification-race-password-123'
      })),
      raceVerified
    );

    const identity = await authenticateCustomer({ email, password: firstPassword });
    assert.ok(identity);
    assert.equal(identity.tenantId, registration.tenantId);
    assert.equal(identity.sessionVersion, 0);

    const sessionIdentity = await getCustomerSessionIdentity(identity.userId);
    assert.equal(sessionIdentity.tenantId, registration.tenantId);
    assert.equal(sessionIdentity.sessionVersion, 0);

    // Concurrent reset requests must leave exactly one usable link.
    const thirdPassword = 'third-customer-password-789';
    const [resetA, resetB] = await Promise.all([
      requestCustomerPasswordReset(email),
      requestCustomerPasswordReset(email)
    ]);
    assert.ok(resetA?.token);
    assert.ok(resetB?.token);
    const [resetAApplied, resetBApplied] = await Promise.all([
      resetCustomerPassword(resetA.token, secondPassword),
      resetCustomerPassword(resetB.token, thirdPassword)
    ]);
    assert.notEqual(resetAApplied, resetBApplied);
    assert.equal(await authenticateCustomer({ email, password: firstPassword }), null);

    const finalPassword = resetAApplied ? secondPassword : thirdPassword;
    const renewed = await authenticateCustomer({ email, password: finalPassword });
    assert.ok(renewed);
    assert.equal(renewed.sessionVersion, 1);
    assert.equal((await getCustomerSessionIdentity(identity.userId)).sessionVersion, 1);
  } finally {
    if (registration?.userId) {
      await getPool().query('DELETE FROM customer_users WHERE id = $1', [registration.userId]);
    }
    if (registration?.tenantId) {
      await getPool().query('DELETE FROM tenants WHERE id = $1', [registration.tenantId]);
    }
    if (raceRegistration?.userId) {
      await getPool().query('DELETE FROM customer_users WHERE id = $1', [raceRegistration.userId]);
    }
    if (raceRegistration?.tenantId) {
      await getPool().query('DELETE FROM tenants WHERE id = $1', [raceRegistration.tenantId]);
    }
    await closePool();
  }
});

test('legacy workspace claim rejects suspended tenants and accepts the active private tenant', {
  skip: !enabled && 'Set DM_PILOT_TEST_DATABASE_URL to run customer auth integration tests.'
}, async () => {
  const legacy = await getPool().query(
    `SELECT id, status FROM tenants
      WHERE name = 'Legacy owner workspace'
      ORDER BY id LIMIT 1`
  );
  assert.equal(legacy.rowCount, 1);
  const tenantId = String(legacy.rows[0].id);
  const previousStatus = legacy.rows[0].status;
  const email = `legacy-claim-${randomUUID()}@example.test`;
  const password = 'legacy-claim-customer-password-123';
  let registration;
  try {
    await getPool().query(
      "UPDATE tenants SET status = 'suspended' WHERE id = $1",
      [tenantId]
    );
    await assert.rejects(
      registerCustomer({ email, password, claimLegacyTenantId: tenantId }),
      /private legacy workspace cannot be claimed/i
    );

    await getPool().query(
      "UPDATE tenants SET status = 'active' WHERE id = $1",
      [tenantId]
    );
    registration = await registerCustomer({
      email,
      password,
      claimLegacyTenantId: tenantId
    });
    assert.equal(registration.created, true);
    assert.equal(registration.tenantId, tenantId);
    assert.equal(await verifyCustomerEmail(registration.verificationToken), true);
    const identity = await authenticateCustomer({ email, password });
    assert.ok(identity);
    assert.equal(identity.tenantId, tenantId);
  } finally {
    if (registration?.userId) {
      await getPool().query('DELETE FROM customer_users WHERE id = $1', [registration.userId]);
    }
    await getPool().query(
      'UPDATE tenants SET status = $2 WHERE id = $1',
      [tenantId, previousStatus]
    );
    await closePool();
  }
});
