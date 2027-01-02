import { createHmac } from 'node:crypto';
import { getPool } from './account-store.js';
import { encryptToken, decryptToken } from './token-crypto.js';
import {
  normalizeCustomerEmail,
  validateCustomerPassword
} from './customer-auth.js';
import {
  registerCustomer,
  requestCustomerEmailVerification,
  requestCustomerPasswordReset
} from './customer-accounts.js';

const MAX_REQUEST_ATTEMPTS = 8;
const REQUEST_LEASE_SECONDS = 120;

const REQUEST_PURPOSES = new Set([
  'register', 'legacy_claim', 'verification_resend', 'password_reset'
]);

export function getCustomerEmailRequestKey(purpose, email) {
  const normalizedEmail = normalizeCustomerEmail(email);
  const keyHex = process.env.TOKEN_ENCRYPTION_KEY || '';
  if (!REQUEST_PURPOSES.has(purpose) || !normalizedEmail || !/^[a-f0-9]{64}$/i.test(keyHex)) {
    throw new TypeError('A valid customer email request key input is required.');
  }
  return createHmac('sha256', Buffer.from(keyHex, 'hex'))
    .update(`${purpose}:${normalizedEmail}`)
    .digest('hex');
}

function buildRequestPayload({ purpose, email, password, workspaceName, claimLegacyTenantId }) {
  const normalizedEmail = normalizeCustomerEmail(email);
  if (!normalizedEmail) throw new TypeError('Enter a valid email address.');

  if (purpose === 'verification_resend' || purpose === 'password_reset') {
    return { purpose, email: normalizedEmail };
  }

  if (purpose !== 'register' && purpose !== 'legacy_claim') {
    throw new TypeError('Unsupported customer email request purpose.');
  }
  if (!validateCustomerPassword(password)) {
    throw new TypeError('Password must be 12 to 1024 UTF-8 bytes.');
  }

  const payload = { purpose, email: normalizedEmail, password };
  if (typeof workspaceName === 'string') {
    payload.workspaceName = workspaceName.trim().replace(/[\r\n\0]/g, '').slice(0, 80);
  }
  if (purpose === 'legacy_claim') {
    if (!/^[1-9]\d*$/.test(String(claimLegacyTenantId))) {
      throw new TypeError('A valid legacy workspace identifier is required.');
    }
    payload.claimLegacyTenantId = String(claimLegacyTenantId);
  }
  return payload;
}

export async function enqueueCustomerEmailRequest(input) {
  const payload = buildRequestPayload(input || {});
  const requestKey = getCustomerEmailRequestKey(payload.purpose, payload.email);
  const encryptedPayload = encryptToken(JSON.stringify(payload));
  const result = await getPool().query(
    `INSERT INTO customer_email_requests (purpose, request_key, encrypted_payload)
     VALUES ($1, $2, $3::jsonb)
     RETURNING id`,
    [payload.purpose, requestKey, JSON.stringify(encryptedPayload)]
  );
  return String(result.rows[0].id);
}

function normalizeRequestFilter({ requestIds, requestKeys } = {}) {
  if (requestIds !== undefined &&
      (!Array.isArray(requestIds) || requestIds.length === 0 || requestIds.length > 100 ||
       requestIds.some((id) => !/^[1-9]\d*$/.test(String(id))))) {
    throw new TypeError('Email request ID filter must contain one to 100 valid IDs.');
  }
  if (requestKeys !== undefined &&
      (!Array.isArray(requestKeys) || requestKeys.length === 0 || requestKeys.length > 100 ||
       requestKeys.some((key) => !/^[a-f0-9]{64}$/i.test(String(key))))) {
    throw new TypeError('Email request key filter must contain one to 100 valid fingerprints.');
  }
  if (requestIds !== undefined && requestKeys !== undefined) {
    throw new TypeError('Use either email request IDs or request fingerprints, not both.');
  }
  return {
    ids: requestIds === undefined ? null : [...new Set(requestIds.map(String))],
    keys: requestKeys === undefined ? null : [...new Set(requestKeys.map(String))]
  };
}

export async function claimNextCustomerEmailRequest(options = {}) {
  const filter = normalizeRequestFilter(options);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE customer_email_requests
          SET status = 'failed', lease_expires_at = NULL,
              encrypted_payload = '{}'::jsonb,
              last_error_code = 'retry_attempts_exhausted', updated_at = NOW()
        WHERE attempts >= $1
          AND ($2::bigint[] IS NULL OR id = ANY($2::bigint[]))
          AND ($3::text[] IS NULL OR request_key = ANY($3::text[]))
          AND (
            (status = 'pending' AND available_at <= NOW())
            OR (status = 'processing' AND lease_expires_at <= NOW())
          )`,
      [MAX_REQUEST_ATTEMPTS, filter.ids, filter.keys]
    );
    const result = await client.query(
      `WITH candidate AS (
         SELECT id
           FROM customer_email_requests
          WHERE attempts < $1
            AND ($2::bigint[] IS NULL OR id = ANY($2::bigint[]))
            AND ($3::text[] IS NULL OR request_key = ANY($3::text[]))
            AND (
              (status = 'pending' AND available_at <= NOW())
              OR (status = 'processing' AND lease_expires_at <= NOW())
            )
          ORDER BY CASE WHEN status = 'pending' THEN available_at ELSE lease_expires_at END,
                   created_at, id
          LIMIT 1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE customer_email_requests AS request
          SET status = 'processing',
              attempts = request.attempts + 1,
              lease_expires_at = NOW() + ($4::integer * INTERVAL '1 second'),
              last_error_code = NULL,
              updated_at = NOW()
         FROM candidate
        WHERE request.id = candidate.id
       RETURNING request.id, request.purpose, request.encrypted_payload, request.attempts`,
      [MAX_REQUEST_ATTEMPTS, filter.ids, filter.keys, REQUEST_LEASE_SECONDS]
    );
    await client.query('COMMIT');
    return result.rows[0] ? {
      id: String(result.rows[0].id),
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

async function updateClaimedRequest(request, { status, errorCode = null, retryDelaySeconds = 0 }) {
  const result = await getPool().query(
    `UPDATE customer_email_requests
        SET status = $3,
            encrypted_payload = CASE WHEN $3 IN ('completed', 'failed') THEN '{}'::jsonb ELSE encrypted_payload END,
            available_at = CASE
              WHEN $3 = 'pending' THEN NOW() + ($4::integer * INTERVAL '1 second')
              ELSE available_at
            END,
            lease_expires_at = NULL,
            last_error_code = $5,
            updated_at = NOW()
      WHERE id = $1 AND status = 'processing' AND attempts = $2`,
    [request.id, request.attempt, status, retryDelaySeconds, errorCode]
  );
  return result.rowCount === 1;
}

async function executeCustomerEmailRequest(request, payload) {
  if (payload.purpose !== request.purpose || normalizeCustomerEmail(payload.email) !== payload.email) {
    const error = new Error('Customer email request payload is invalid.');
    error.retryable = false;
    throw error;
  }

  switch (request.purpose) {
    case 'register':
      if (!validateCustomerPassword(payload.password)) {
        const error = new Error('Registration request password is invalid.');
        error.retryable = false;
        throw error;
      }
      await registerCustomer({
        email: payload.email,
        password: payload.password,
        workspaceName: payload.workspaceName
      });
      return;
    case 'legacy_claim':
      if (!validateCustomerPassword(payload.password) ||
          !/^[1-9]\d*$/.test(String(payload.claimLegacyTenantId))) {
        const error = new Error('Legacy claim request payload is invalid.');
        error.retryable = false;
        throw error;
      }
      await registerCustomer({
        email: payload.email,
        password: payload.password,
        claimLegacyTenantId: payload.claimLegacyTenantId
      });
      return;
    case 'verification_resend':
      await requestCustomerEmailVerification(payload.email, { sourceRequestId: request.id });
      return;
    case 'password_reset':
      await requestCustomerPasswordReset(payload.email, { sourceRequestId: request.id });
      return;
    default: {
      const error = new Error('Unsupported customer email request purpose.');
      error.retryable = false;
      throw error;
    }
  }
}

function classifyRequestFailure(error) {
  const permanent = error?.retryable === false ||
    error instanceof TypeError ||
    error?.message === 'The private legacy workspace cannot be claimed.';
  const code = permanent ? 'invalid_request' : 'request_processing_failed';
  return { permanent, code };
}

export async function processNextCustomerEmailRequest(options = {}) {
  const request = await claimNextCustomerEmailRequest(options);
  if (!request) return false;

  try {
    let payload;
    try {
      payload = JSON.parse(decryptToken(request.encryptedPayload));
    } catch {
      const error = new Error('Customer email request could not be decrypted.');
      error.retryable = false;
      throw error;
    }
    await executeCustomerEmailRequest(request, payload);
    await updateClaimedRequest(request, { status: 'completed' });
  } catch (error) {
    const failure = classifyRequestFailure(error);
    const retry = !failure.permanent && request.attempt < MAX_REQUEST_ATTEMPTS;
    const retryDelaySeconds = retry
      ? Math.min(900, 15 * (2 ** Math.max(0, request.attempt - 1)))
      : 0;
    await updateClaimedRequest(request, {
      status: retry ? 'pending' : 'failed',
      errorCode: failure.code,
      retryDelaySeconds
    });
    console.error('Customer email request processing failed:', JSON.stringify({
      requestId: request.id,
      attempt: request.attempt,
      retrying: retry,
      errorCode: failure.code
    }));
  }
  return true;
}
