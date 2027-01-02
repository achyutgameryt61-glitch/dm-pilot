import { randomBytes, createHmac } from 'node:crypto';
import { getPool } from './account-store.js';
import { enqueueCustomerEmail } from './customer-email-outbox.js';
import {
  normalizeCustomerEmail,
  validateCustomerPassword,
  hashCustomerPassword,
  verifyCustomerPassword,
  createOpaqueAuthToken,
  hashOpaqueAuthToken
} from './customer-auth.js';

let dummyHashPromise;
let lastCustomerRateLimitCleanupAt = 0;

async function pruneOldCustomerRateLimits() {
  const now = Date.now();
  if (now - lastCustomerRateLimitCleanupAt < 15 * 60 * 1000) return;
  // Set the local throttle before awaiting so concurrent requests on this
  // instance do not all issue the same cleanup query.
  lastCustomerRateLimitCleanupAt = now;
  try {
    // The longest supported lockout window is 24 hours. Keep rows for 48
    // hours so no active block is erased while stale client keys are bounded.
    await getPool().query(
      `DELETE FROM customer_auth_rate_limits
        WHERE updated_at < NOW() - INTERVAL '48 hours'`
    );
  } catch (error) {
    lastCustomerRateLimitCleanupAt = 0;
    throw error;
  }
}
function getDummyHash() {
  // Unknown-email login attempts still perform a full scrypt verification.
  if (!dummyHashPromise) {
    dummyHashPromise = hashCustomerPassword(randomBytes(32).toString('base64url'));
  }
  return dummyHashPromise;
}

function safeWorkspaceName(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const name = value.trim().replace(/[\r\n\0]/g, '').slice(0, 80);
  return name || fallback;
}

export async function registerCustomer({ email, password, workspaceName, claimLegacyTenantId = null }) {
  const normalizedEmail = normalizeCustomerEmail(email);
  if (!normalizedEmail) throw new TypeError('Enter a valid email address.');
  if (!validateCustomerPassword(password)) throw new TypeError('Password must be at least 12 characters.');
  const passwordHash = await hashCustomerPassword(password);
  const verification = createOpaqueAuthToken();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      'SELECT id FROM customer_users WHERE email_normalized = $1',
      [normalizedEmail]
    );
    if (existing.rowCount) {
      await client.query('ROLLBACK');
      return { created: false, reason: 'unavailable' };
    }
    let tenantId;
    if (claimLegacyTenantId !== null) {
      const legacy = await client.query(
        `SELECT id FROM tenants
          WHERE id = $1 AND name = 'Legacy owner workspace' AND status = 'active'
          FOR UPDATE`,
        [claimLegacyTenantId]
      );
      if (!legacy.rowCount) throw new Error('The private legacy workspace cannot be claimed.');
      tenantId = legacy.rows[0].id;
    } else {
      const tenant = await client.query(
        'INSERT INTO tenants (name) VALUES ($1) RETURNING id',
        [safeWorkspaceName(workspaceName, 'My workspace')]
      );
      tenantId = tenant.rows[0].id;
    }
    const user = await client.query(
      `INSERT INTO customer_users (email, email_normalized, password_hash)
       VALUES ($1, $2, $3) RETURNING id`,
      [normalizedEmail, normalizedEmail, passwordHash]
    );
    await client.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, role, status)
       VALUES ($1, $2, 'owner', 'active')`,
      [tenantId, user.rows[0].id]
    );
    await client.query(
      `INSERT INTO customer_auth_tokens (user_id, token_hash, purpose, expires_at)
       VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '30 minutes')`,
      [user.rows[0].id, verification.tokenHash]
    );
    await enqueueCustomerEmail(client, {
      userId: user.rows[0].id,
      purpose: 'verify_email',
      email: normalizedEmail,
      token: verification.token
    });
    await client.query('COMMIT');
    return {
      created: true,
      userId: String(user.rows[0].id),
      tenantId: String(tenantId),
      verificationToken: verification.token
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return { created: false, reason: 'unavailable' };
    throw error;
  } finally {
    client.release();
  }
}

export async function verifyCustomerEmail(token) {
  const tokenHash = hashOpaqueAuthToken(token);
  if (!tokenHash) return false;
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Lock the customer first, then its verification token. Resend and
    // failed-delivery cleanup use the same lock order to avoid deadlocks.
    const candidate = await client.query(
      `SELECT user_id
         FROM customer_auth_tokens
        WHERE token_hash = $1 AND purpose = 'verify_email'
          AND used_at IS NULL AND expires_at > NOW()`,
      [tokenHash]
    );
    if (!candidate.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    const userId = candidate.rows[0].user_id;
    const user = await client.query(
      `SELECT id FROM customer_users
        WHERE id = $1 AND status = 'pending_verification'
          AND email_verified_at IS NULL
        FOR UPDATE`,
      [userId]
    );
    if (!user.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    const found = await client.query(
      `SELECT id, user_id
         FROM customer_auth_tokens
        WHERE token_hash = $1 AND user_id = $2 AND purpose = 'verify_email'
          AND used_at IS NULL AND expires_at > NOW()
        FOR UPDATE`,
      [tokenHash, userId]
    );
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    const tokenRow = found.rows[0];
    await client.query(
      `UPDATE customer_auth_tokens SET used_at = NOW()
        WHERE id = $1 AND used_at IS NULL`,
      [tokenRow.id]
    );
    const verifiedUser = await client.query(
      `UPDATE customer_users
          SET email_verified_at = COALESCE(email_verified_at, NOW()),
              status = 'active', updated_at = NOW()
        WHERE id = $1 AND status = 'pending_verification'
          AND email_verified_at IS NULL`,
      [tokenRow.user_id]
    );
    if (!verifiedUser.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(
      `UPDATE customer_email_outbox
          SET status = 'cancelled', lease_expires_at = NULL, encrypted_payload = '{}'::jsonb, updated_at = NOW()
        WHERE user_id = $1 AND purpose = 'verify_email'
          AND status IN ('pending', 'sending')`,
      [tokenRow.user_id]
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function authenticateCustomer({ email, password }) {
  const normalizedEmail = normalizeCustomerEmail(email);
  const candidate = await getPool().query(
    `SELECT u.id, u.email, u.password_hash, u.email_verified_at, u.status,
            m.tenant_id, m.status AS membership_status, t.status AS tenant_status,
            u.session_version, u.locked_until
       FROM customer_users u
       JOIN tenant_memberships m ON m.user_id = u.id
       JOIN tenants t ON t.id = m.tenant_id
      WHERE u.email_normalized = $1
      LIMIT 1`,
    [normalizedEmail || 'invalid-login-address']
  );
  const row = candidate.rows[0];
  const passwordHash = row?.password_hash || await getDummyHash();
  const validPassword = await verifyCustomerPassword(password, passwordHash);
  const locked = row?.locked_until && new Date(row.locked_until).getTime() > Date.now();
  if (!row || !validPassword || locked || row.status !== 'active' || !row.email_verified_at ||
      row.membership_status !== 'active' || row.tenant_status !== 'active') {
    if (row && !validPassword && !locked) {
      await getPool().query(
        `UPDATE customer_users
            SET failed_login_count = failed_login_count + 1,
                locked_until = CASE WHEN failed_login_count + 1 >= 10
                  THEN NOW() + INTERVAL '15 minutes' ELSE locked_until END
          WHERE id = $1 AND password_hash = $2 AND session_version = $3`,
        [row.id, row.password_hash, row.session_version]
      );
    }
    return null;
  }
  const updated = await getPool().query(
    `UPDATE customer_users
        SET last_login_at = NOW(), failed_login_count = 0, locked_until = NULL
      WHERE id = $1
        AND password_hash = $2
        AND session_version = $3
        AND status = 'active'
        AND email_verified_at IS NOT NULL
        AND (locked_until IS NULL OR locked_until <= NOW())
      RETURNING session_version`,
    [row.id, row.password_hash, row.session_version]
  );
  if (!updated.rowCount) return null;
  return {
    userId: String(row.id),
    tenantId: String(row.tenant_id),
    email: row.email,
    sessionVersion: Number(updated.rows[0]?.session_version ?? row.session_version ?? 0)
  };
}

export async function getCustomerSessionIdentity(userId) {
  if (!/^\d{1,18}$/.test(String(userId || ''))) return null;
  const result = await getPool().query(
    `SELECT u.id, u.email, m.tenant_id, u.session_version
       FROM customer_users u
       JOIN tenant_memberships m ON m.user_id = u.id
       JOIN tenants t ON t.id = m.tenant_id
      WHERE u.id = $1 AND u.status = 'active'
        AND u.email_verified_at IS NOT NULL
        AND m.status = 'active' AND t.status = 'active'
      LIMIT 1`,
    [userId]
  );
  const row = result.rows[0];
  return row ? {
    userId: String(row.id),
    tenantId: String(row.tenant_id),
    email: row.email,
    sessionVersion: Number(row.session_version || 0)
  } : null;
}


export async function requestCustomerEmailVerification(email, { sourceRequestId = null } = {}) {
  const normalizedEmail = normalizeCustomerEmail(email);
  if (!normalizedEmail) return null;
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT id, email
         FROM customer_users
        WHERE email_normalized = $1
          AND status = 'pending_verification'
          AND email_verified_at IS NULL
        FOR UPDATE`,
      [normalizedEmail]
    );
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return null;
    }
    const user = found.rows[0];
    if (sourceRequestId !== null) {
      const existingRequest = await client.query(
        `SELECT id FROM customer_email_outbox
          WHERE source_request_id = $1 AND user_id = $2 AND purpose = 'verify_email'
          LIMIT 1`,
        [sourceRequestId, user.id]
      );
      if (existingRequest.rowCount) {
        await client.query('COMMIT');
        return { email: user.email, alreadyQueued: true };
      }
    }
    const verification = createOpaqueAuthToken();
    await client.query(
      `UPDATE customer_auth_tokens SET used_at = NOW()
        WHERE user_id = $1 AND purpose = 'verify_email' AND used_at IS NULL`,
      [user.id]
    );
    await client.query(
      `UPDATE customer_email_outbox
          SET status = 'cancelled', lease_expires_at = NULL, encrypted_payload = '{}'::jsonb, updated_at = NOW()
        WHERE user_id = $1 AND purpose = 'verify_email'
          AND status IN ('pending', 'sending')`,
      [user.id]
    );
    await client.query(
      `INSERT INTO customer_auth_tokens (user_id, token_hash, purpose, expires_at)
       VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '30 minutes')`,
      [user.id, verification.tokenHash]
    );
    await enqueueCustomerEmail(client, {
      userId: user.id,
      purpose: 'verify_email',
      email: user.email,
      token: verification.token,
      sourceRequestId
    });
    await client.query('COMMIT');
    return { email: user.email, token: verification.token };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function requestCustomerPasswordReset(email, { sourceRequestId = null } = {}) {
  const normalizedEmail = normalizeCustomerEmail(email);
  if (!normalizedEmail) return null;
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Every password-reset operation locks the customer before auth tokens.
    // This serializes simultaneous requests and guarantees only the newest
    // reset link remains usable.
    const found = await client.query(
      `SELECT id, email FROM customer_users
        WHERE email_normalized = $1 AND status = 'active'
          AND email_verified_at IS NOT NULL
        FOR UPDATE`,
      [normalizedEmail]
    );
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return null;
    }
    const user = found.rows[0];
    if (sourceRequestId !== null) {
      const existingRequest = await client.query(
        `SELECT id FROM customer_email_outbox
          WHERE source_request_id = $1 AND user_id = $2 AND purpose = 'password_reset'
          LIMIT 1`,
        [sourceRequestId, user.id]
      );
      if (existingRequest.rowCount) {
        await client.query('COMMIT');
        return { email: user.email, alreadyQueued: true };
      }
    }
    const reset = createOpaqueAuthToken();
    await client.query(
      `UPDATE customer_auth_tokens SET used_at = NOW()
        WHERE user_id = $1 AND purpose = 'password_reset' AND used_at IS NULL`,
      [user.id]
    );
    await client.query(
      `UPDATE customer_email_outbox
          SET status = 'cancelled', lease_expires_at = NULL, encrypted_payload = '{}'::jsonb, updated_at = NOW()
        WHERE user_id = $1 AND purpose = 'password_reset'
          AND status IN ('pending', 'sending')`,
      [user.id]
    );
    await client.query(
      `INSERT INTO customer_auth_tokens (user_id, token_hash, purpose, expires_at)
       VALUES ($1, $2, 'password_reset', NOW() + INTERVAL '30 minutes')`,
      [user.id, reset.tokenHash]
    );
    await enqueueCustomerEmail(client, {
      userId: user.id,
      purpose: 'password_reset',
      email: user.email,
      token: reset.token,
      sourceRequestId
    });
    await client.query('COMMIT');
    return { email: user.email, token: reset.token };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function resetCustomerPassword(token, newPassword) {
  if (!validateCustomerPassword(newPassword)) {
    throw new TypeError('Password must be at least 12 characters.');
  }
  const tokenHash = hashOpaqueAuthToken(token);
  if (!tokenHash) return false;
  const passwordHash = await hashCustomerPassword(newPassword);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Match requestCustomerPasswordReset and email verification lock order:
    // customer first, then the one-time token.
    const candidate = await client.query(
      `SELECT user_id
         FROM customer_auth_tokens
        WHERE token_hash = $1 AND purpose = 'password_reset'
          AND used_at IS NULL AND expires_at > NOW()`,
      [tokenHash]
    );
    if (!candidate.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    const userId = candidate.rows[0].user_id;
    const user = await client.query(
      `SELECT id FROM customer_users
        WHERE id = $1 AND status = 'active'
          AND email_verified_at IS NOT NULL
        FOR UPDATE`,
      [userId]
    );
    if (!user.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    const found = await client.query(
      `SELECT id, user_id FROM customer_auth_tokens
        WHERE token_hash = $1 AND user_id = $2 AND purpose = 'password_reset'
          AND used_at IS NULL AND expires_at > NOW()
        FOR UPDATE`,
      [tokenHash, userId]
    );
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    const tokenRow = found.rows[0];
    await client.query(
      'UPDATE customer_auth_tokens SET used_at = NOW() WHERE id = $1 AND used_at IS NULL',
      [tokenRow.id]
    );
    const updated = await client.query(
      `UPDATE customer_users
          SET password_hash = $2, session_version = session_version + 1,
              failed_login_count = 0, locked_until = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'active'
          AND email_verified_at IS NOT NULL`,
      [tokenRow.user_id, passwordHash]
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(
      `UPDATE customer_auth_tokens SET used_at = NOW()
        WHERE user_id = $1 AND purpose = 'password_reset' AND used_at IS NULL`,
      [tokenRow.user_id]
    );
    await client.query(
      `UPDATE customer_email_outbox
          SET status = 'cancelled', lease_expires_at = NULL, encrypted_payload = '{}'::jsonb, updated_at = NOW()
        WHERE user_id = $1 AND purpose = 'password_reset'
          AND status IN ('pending', 'sending')`,
      [tokenRow.user_id]
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function deletePendingCustomerRegistration(userId, expectedVerificationToken = null) {
  if (!/^\d{1,18}$/.test(String(userId || ''))) return false;
  const expectedTokenHash = expectedVerificationToken === null
    ? null
    : hashOpaqueAuthToken(expectedVerificationToken);
  if (expectedVerificationToken !== null && !expectedTokenHash) return false;
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT m.tenant_id
         FROM customer_users u
         JOIN tenant_memberships m ON m.user_id = u.id
        WHERE u.id = $1 AND u.status = 'pending_verification'
          AND u.email_verified_at IS NULL
        FOR UPDATE OF u, m`,
      [userId]
    );
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    if (expectedTokenHash) {
      const activeToken = await client.query(
        `SELECT id FROM customer_auth_tokens
          WHERE user_id = $1 AND purpose = 'verify_email'
            AND token_hash = $2 AND used_at IS NULL AND expires_at > NOW()
          FOR UPDATE`,
        [userId, expectedTokenHash]
      );
      if (!activeToken.rowCount) {
        await client.query('ROLLBACK');
        return false;
      }
    }
    const tenantId = found.rows[0].tenant_id;
    await client.query('DELETE FROM customer_users WHERE id = $1', [userId]);
    await client.query(
      `DELETE FROM tenants t
        WHERE t.id = $1
          AND NOT EXISTS (SELECT 1 FROM tenant_memberships m WHERE m.tenant_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM instagram_accounts a WHERE a.tenant_id = t.id)`,
      [tenantId]
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function consumeCustomerAuthRateLimit({
  scope, clientKey, maxAttempts = 10, windowSeconds = 900
}) {
  if (!['register', 'login', 'verify_email', 'password_reset'].includes(scope) ||
      typeof clientKey !== 'string' || !clientKey || clientKey.length > 256 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100 ||
      !Number.isSafeInteger(windowSeconds) || windowSeconds < 30 || windowSeconds > 86400) {
    throw new TypeError('Invalid customer rate-limit request.');
  }
  const secret = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'dm-pilot-development-rate-limit-only');
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('Secure customer rate limiting requires SESSION_SECRET.');
  }
  await pruneOldCustomerRateLimits();
  const keyHash = createHmac('sha256', secret)
    .update(scope + '\0' + clientKey)
    .digest('hex');
  const result = await getPool().query(
    `INSERT INTO customer_auth_rate_limits
       (key_hash, purpose, window_started_at, attempts, updated_at)
     VALUES ($1, $2, NOW(), 1, NOW())
     ON CONFLICT (key_hash) DO UPDATE SET
       purpose = EXCLUDED.purpose,
       window_started_at = CASE
         WHEN customer_auth_rate_limits.blocked_until > NOW()
         THEN customer_auth_rate_limits.window_started_at
         WHEN customer_auth_rate_limits.window_started_at <= NOW() - ($3::integer * INTERVAL '1 second')
         THEN NOW() ELSE customer_auth_rate_limits.window_started_at END,
       attempts = CASE
         WHEN customer_auth_rate_limits.blocked_until > NOW()
         THEN customer_auth_rate_limits.attempts
         WHEN customer_auth_rate_limits.window_started_at <= NOW() - ($3::integer * INTERVAL '1 second')
         THEN 1 ELSE customer_auth_rate_limits.attempts + 1 END,
       blocked_until = CASE
         WHEN customer_auth_rate_limits.blocked_until > NOW()
         THEN customer_auth_rate_limits.blocked_until
         WHEN customer_auth_rate_limits.window_started_at <= NOW() - ($3::integer * INTERVAL '1 second')
         THEN NULL
         WHEN customer_auth_rate_limits.attempts + 1 > $4
         THEN NOW() + ($3::integer * INTERVAL '1 second')
         ELSE NULL END,
       updated_at = NOW()
     RETURNING attempts, blocked_until,
       (blocked_until IS NOT NULL AND blocked_until > NOW()) AS blocked`,
    [keyHash, scope, windowSeconds, maxAttempts]
  );
  const row = result.rows[0];
  const retryAfterSeconds = row?.blocked
    ? Math.max(1, Math.ceil((new Date(row.blocked_until).getTime() - Date.now()) / 1000))
    : 0;
  return { allowed: !row?.blocked, retryAfterSeconds };
}
