import { createHash } from 'node:crypto';
import { getPool } from './account-store.js';
import { encryptToken, decryptToken } from './token-crypto.js';
import { hashOpaqueAuthToken } from './customer-auth.js';
import { sendCustomerVerificationEmail, sendCustomerPasswordResetEmail } from './customer-email.js';

const MAX_DELIVERY_ATTEMPTS = 8;
const LEASE_SECONDS = 120;

export async function enqueueCustomerEmail(client, { userId, purpose, email, token, sourceRequestId = null }) {
  if (!client || typeof client.query !== 'function') throw new TypeError('A transaction client is required.');
  if (!['verify_email', 'password_reset'].includes(purpose)) throw new TypeError('Unsupported customer email purpose.');
  if (!/^[1-9]\d*$/.test(String(userId))) throw new TypeError('A valid customer user ID is required.');
  if (typeof email !== 'string' || email.length < 3 || email.length > 320 || /[\r\n\0]/.test(email)) {
    throw new TypeError('A valid customer email is required.');
  }
  if (typeof token !== 'string' || token.length < 40 || token.length > 64) throw new TypeError('A valid customer email token is required.');
  if (sourceRequestId !== null && !/^[1-9]\\d*$/.test(String(sourceRequestId))) {
    throw new TypeError('A valid source request ID is required.');
  }

  // The verification/reset token and recipient are encrypted together. The
  // database only stores ciphertext, purpose, and the owner row reference.
  const encryptedPayload = encryptToken(JSON.stringify({ email, token }));
  const result = await client.query(
    `INSERT INTO customer_email_outbox
      (user_id, purpose, source_request_id, encrypted_payload)
     VALUES ($1, $2, $3, $4::jsonb)
     RETURNING id`,
    [userId, purpose, sourceRequestId, JSON.stringify(encryptedPayload)]
  );
  return String(result.rows[0].id);
}

function normalizeAllowedUserIds(userIds) {
  if (userIds === undefined) return null;
  if (!Array.isArray(userIds) || userIds.length === 0 || userIds.length > 100 ||
      userIds.some((id) => !/^[1-9]\d*$/.test(String(id)))) {
    throw new TypeError('Email outbox user filter must contain one to 100 valid customer IDs.');
  }
  return [...new Set(userIds.map(String))];
}

export async function claimNextCustomerEmailOutboxJob({ userIds } = {}) {
  const allowedUserIds = normalizeAllowedUserIds(userIds);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // A crashed worker may leave an expired lease on the last allowed
    // attempt. Fence those rows as failed rather than silently attempting
    // a ninth delivery.
    await client.query(
      `UPDATE customer_email_outbox
          SET status = 'failed', lease_expires_at = NULL, encrypted_payload = '{}'::jsonb,
              last_error_code = 'retry_attempts_exhausted', updated_at = NOW()
        WHERE attempts >= $1
          AND ($2::bigint[] IS NULL OR user_id = ANY($2::bigint[]))
          AND (
            (status = 'pending' AND available_at <= NOW())
            OR (status = 'sending' AND lease_expires_at <= NOW())
          )`,
      [MAX_DELIVERY_ATTEMPTS, allowedUserIds]
    );
    const result = await client.query(
      `WITH candidate AS (
         SELECT id
           FROM customer_email_outbox
          WHERE attempts < $1
            AND (
              (status = 'pending' AND available_at <= NOW())
              OR (status = 'sending' AND lease_expires_at <= NOW())
            )
            AND ($2::bigint[] IS NULL OR user_id = ANY($2::bigint[]))
          ORDER BY CASE WHEN status = 'pending' THEN available_at ELSE lease_expires_at END,
                   created_at, id
          LIMIT 1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE customer_email_outbox AS job
          SET status = 'sending',
              attempts = job.attempts + 1,
              lease_expires_at = NOW() + ($3::integer * INTERVAL '1 second'),
              last_error_code = NULL,
              updated_at = NOW()
         FROM candidate
        WHERE job.id = candidate.id
       RETURNING job.id, job.user_id, job.purpose, job.encrypted_payload, job.attempts`,
      [MAX_DELIVERY_ATTEMPTS, allowedUserIds, LEASE_SECONDS]
    );
    await client.query('COMMIT');
    return result.rows[0] ? {
      id: String(result.rows[0].id),
      userId: String(result.rows[0].user_id),
      purpose: result.rows[0].purpose,
      encryptedPayload: result.rows[0].encrypted_payload,
      attempt: Number(result.rows[0].attempts)
    } : null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function isCustomerEmailTokenActive(job, payload) {
  const tokenHash = hashOpaqueAuthToken(payload.token);
  if (!tokenHash || typeof payload.email !== 'string') return false;
  const result = await getPool().query(
    `SELECT 1
       FROM customer_auth_tokens AS auth_token
       JOIN customer_users AS customer ON customer.id = auth_token.user_id
      WHERE auth_token.user_id = $1
        AND auth_token.purpose = $2
        AND auth_token.token_hash = $3
        AND auth_token.used_at IS NULL
        AND auth_token.expires_at > NOW()
        AND customer.email = $4
        AND (
          (auth_token.purpose = 'verify_email'
            AND customer.status = 'pending_verification'
            AND customer.email_verified_at IS NULL)
          OR
          (auth_token.purpose = 'password_reset'
            AND customer.status = 'active'
            AND customer.email_verified_at IS NOT NULL)
        )
      LIMIT 1`,
    [job.userId, job.purpose, tokenHash, payload.email]
  );
  return result.rowCount === 1;
}

async function updateClaimedJob(job, { status, errorCode = null, retryDelaySeconds = 0 }) {
  const result = await getPool().query(
    `UPDATE customer_email_outbox
        SET status = $3,
            encrypted_payload = CASE WHEN $3 IN ('sent', 'failed', 'cancelled') THEN '{}'::jsonb ELSE encrypted_payload END,
            available_at = CASE
              WHEN $3 = 'pending' THEN NOW() + ($4::integer * INTERVAL '1 second')
              ELSE available_at
            END,
            lease_expires_at = NULL,
            sent_at = CASE WHEN $3 = 'sent' THEN NOW() ELSE sent_at END,
            last_error_code = $5,
            updated_at = NOW()
      WHERE id = $1 AND status = 'sending' AND attempts = $2`,
    [job.id, job.attempt, status, retryDelaySeconds, errorCode]
  );
  return result.rowCount === 1;
}

function getDeliveryFailure(error) {
  const providerStatus = Number(error?.providerStatus);
  const retryable = error?.retryable !== false &&
    (!Number.isInteger(providerStatus) ||
      providerStatus === 408 || providerStatus === 409 ||
      providerStatus === 425 || providerStatus === 429 || providerStatus >= 500);
  let code = 'delivery_failed';
  if (Number.isInteger(providerStatus)) code = `provider_${providerStatus}`;
  else if (error?.retryable === false) code = 'permanent_delivery_failure';
  return { retryable, code };
}

export async function processNextCustomerEmailOutboxJob(options = {}) {
  const job = await claimNextCustomerEmailOutboxJob(options);
  if (!job) return false;

  try {
    let payload;
    try {
      payload = JSON.parse(decryptToken(job.encryptedPayload));
    } catch (error) {
      error.retryable = false;
      throw error;
    }
    if (!payload || typeof payload.email !== 'string' || typeof payload.token !== 'string') {
      const error = new Error('Customer email outbox payload is invalid.');
      error.retryable = false;
      throw error;
    }

    // Resends and password resets may invalidate an older token while its
    // email waits in the queue. Never send a link that is no longer active.
    if (!await isCustomerEmailTokenActive(job, payload)) {
      await updateClaimedJob(job, { status: 'cancelled' });
      return true;
    }

    const appHost = new URL(process.env.APP_ORIGIN).host.toLowerCase();
    const environmentKey = createHash('sha256').update(appHost).digest('hex').slice(0, 16);
    const idempotencyKey = `dm-pilot/${environmentKey}/${job.purpose}/${job.id}`;
    if (job.purpose === 'verify_email') {
      await sendCustomerVerificationEmail({ ...payload, idempotencyKey });
    } else if (job.purpose === 'password_reset') {
      await sendCustomerPasswordResetEmail({ ...payload, idempotencyKey });
    } else {
      const error = new Error('Unsupported customer email outbox purpose.');
      error.retryable = false;
      throw error;
    }

    await updateClaimedJob(job, { status: 'sent' });
  } catch (error) {
    const failure = getDeliveryFailure(error);
    const retry = failure.retryable && job.attempt < MAX_DELIVERY_ATTEMPTS;
    const delay = retry
      ? Math.min(3600, 30 * (2 ** Math.max(0, job.attempt - 1)))
      : 0;
    await updateClaimedJob(job, {
      status: retry ? 'pending' : 'failed',
      errorCode: failure.code,
      retryDelaySeconds: delay
    });
    console.error('Customer email outbox delivery failed:', JSON.stringify({
      jobId: job.id,
      attempt: job.attempt,
      retrying: retry,
      errorCode: failure.code
    }));
  }
  return true;
}
