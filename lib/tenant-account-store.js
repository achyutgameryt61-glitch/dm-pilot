import { getPool } from './account-store.js';
import { encryptToken, decryptToken } from './token-crypto.js';

function validTenantId(value) {
  return /^\d{1,18}$/.test(String(value ?? ''));
}

function requireTenantId(value) {
  if (!validTenantId(value)) throw new TypeError('Authenticated tenant context is required.');
  return String(value);
}

export async function listTenantInstagramAccounts(tenantId) {
  const tenant = requireTenantId(tenantId);
  const result = await getPool().query(
    `SELECT instagram_user_id, username
       FROM instagram_accounts
      WHERE tenant_id = $1 AND is_active = TRUE AND auth_provider = 'instagram_login'
      ORDER BY connected_at ASC`,
    [tenant]
  );
  return result.rows.map((row) => ({ id: row.instagram_user_id, username: row.username }));
}

export async function getTenantInstagramAccount(instagramUserId, tenantId) {
  const tenant = requireTenantId(tenantId);
  if (typeof instagramUserId !== 'string' || !instagramUserId) return null;
  const result = await getPool().query(
    `SELECT id, instagram_user_id, username, encrypted_access_token,
            token_expires_at, connected_at, is_active, page_id, page_name,
            encrypted_page_access_token
       FROM instagram_accounts
      WHERE instagram_user_id = $1 AND tenant_id = $2 AND is_active = TRUE
        AND auth_provider = 'instagram_login'`,
    [instagramUserId, tenant]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    instagramUserId: row.instagram_user_id,
    username: row.username,
    accessToken: decryptToken(row.encrypted_access_token),
    pageId: row.page_id,
    pageName: row.page_name,
    pageAccessToken: row.encrypted_page_access_token ? decryptToken(row.encrypted_page_access_token) : null,
    tokenExpiresAt: row.token_expires_at,
    connectedAt: row.connected_at,
    isActive: row.is_active
  };
}

export async function saveTenantInstagramAccount({
  tenantId, instagramUserId, username = null, accessToken,
  tokenExpiresAt = null, pageId = null, pageName = null,
  pageAccessToken = null
}) {
  const tenant = requireTenantId(tenantId);
  if (!instagramUserId || typeof instagramUserId !== 'string' ||
      !accessToken) throw new TypeError('Valid Instagram account credentials are required.');
  const encryptedAccessToken = encryptToken(accessToken);
  const encryptedPageAccessToken = pageAccessToken ? encryptToken(pageAccessToken) : null;
  const result = await getPool().query(
    `INSERT INTO instagram_accounts
       (tenant_id, instagram_user_id, username, encrypted_access_token,
        token_expires_at, page_id, page_name, encrypted_page_access_token, auth_provider)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::jsonb, 'instagram_login')
     ON CONFLICT (instagram_user_id) DO UPDATE SET
       username = EXCLUDED.username,
       encrypted_access_token = EXCLUDED.encrypted_access_token,
       token_expires_at = EXCLUDED.token_expires_at,
       token_refresh_lease_expires_at = NULL,
       token_refresh_next_attempt_at = COALESCE(EXCLUDED.token_expires_at - INTERVAL '7 days', NOW()),
       token_refresh_attempts = 0,
       auth_provider = 'instagram_login',
       page_id = EXCLUDED.page_id,
       page_name = EXCLUDED.page_name,
       encrypted_page_access_token = EXCLUDED.encrypted_page_access_token,
       updated_at = NOW(), is_active = TRUE
     WHERE instagram_accounts.tenant_id = EXCLUDED.tenant_id
     RETURNING id, instagram_user_id, username, token_expires_at, connected_at`,
    [tenant, instagramUserId, username, JSON.stringify(encryptedAccessToken),
     tokenExpiresAt, pageId, pageName,
     encryptedPageAccessToken ? JSON.stringify(encryptedPageAccessToken) : null]
  );
  if (!result.rowCount) {
    const error = new Error('This Instagram account is already connected to another workspace.');
    error.code = 'INSTAGRAM_ACCOUNT_OWNED_BY_OTHER_TENANT';
    throw error;
  }
  return result.rows[0];
}

export async function deactivateTenantInstagramAccount(instagramUserId, tenantId) {
  const tenant = requireTenantId(tenantId);
  const result = await getPool().query(
    `UPDATE instagram_accounts
        SET is_active = FALSE, updated_at = NOW()
      WHERE instagram_user_id = $1 AND tenant_id = $2
      RETURNING id`,
    [instagramUserId, tenant]
  );
  return result.rowCount === 1;
}

export async function getTenantAccountSettings(accountId, tenantId) {
  const tenant = requireTenantId(tenantId);
  const result = await getPool().query(
    `SELECT reply_instructions, automation_enabled, updated_at
       FROM account_settings
      WHERE account_id = $1 AND tenant_id = $2`,
    [accountId, tenant]
  );
  const row = result.rows[0];
  return row ? {
    replyInstructions: row.reply_instructions || '',
    automationEnabled: Boolean(row.automation_enabled),
    updatedAt: row.updated_at
  } : { replyInstructions: '', automationEnabled: false, updatedAt: null };
}

export async function saveTenantAccountSettings(accountId, tenantId, {
  replyInstructions = '', automationEnabled = false
}) {
  const tenant = requireTenantId(tenantId);
  const result = await getPool().query(
    `INSERT INTO account_settings
       (account_id, tenant_id, reply_instructions, automation_enabled)
     SELECT account.id, account.tenant_id, $3, $4
       FROM instagram_accounts AS account
      WHERE account.id = $1 AND account.tenant_id = $2 AND account.is_active = TRUE
        AND account.auth_provider = 'instagram_login'
     ON CONFLICT (account_id) DO UPDATE SET
       reply_instructions = EXCLUDED.reply_instructions,
       automation_enabled = EXCLUDED.automation_enabled,
       updated_at = NOW()
     WHERE account_settings.tenant_id = EXCLUDED.tenant_id
     RETURNING account_id, reply_instructions, automation_enabled, updated_at`,
    [accountId, tenant, String(replyInstructions).slice(0, 6000), Boolean(automationEnabled)]
  );
  if (!result.rowCount) return null;
  return result.rows[0];
}

export async function getTenantAccountAnalytics(accountId, tenantId) {
  const tenant = requireTenantId(tenantId);
  const result = await getPool().query(
    `SELECT
       COUNT(*)::integer AS total_messages,
       COUNT(*) FILTER (WHERE received_at >= NOW() - INTERVAL '24 hours')::integer AS new_messages_24h,
       COUNT(*) FILTER (WHERE response_sent = TRUE)::integer AS total_replies,
       COUNT(*) FILTER (WHERE response_sent = TRUE AND received_at >= NOW() - INTERVAL '24 hours')::integer AS replies_24h,
       COUNT(*) FILTER (WHERE status = 'failed')::integer AS needs_attention,
       COUNT(*) FILTER (WHERE status = 'failed' AND received_at >= NOW() - INTERVAL '24 hours')::integer AS needs_attention_24h
       FROM webhook_inbox
      WHERE account_id = $1 AND tenant_id = $2`,
    [accountId, tenant]
  );
  const row = result.rows[0] || {};
  return {
    totalMessages: Number(row.total_messages || 0),
    newMessages24h: Number(row.new_messages_24h || 0),
    totalReplies: Number(row.total_replies || 0),
    replies24h: Number(row.replies_24h || 0),
    needsAttention: Number(row.needs_attention || 0),
    needsAttention24h: Number(row.needs_attention_24h || 0)
  };
}

export async function getTenantInboxMessages(accountId, tenantId, limit = 50, beforeId = null) {
  const tenant = requireTenantId(tenantId);
  const safeLimit = Math.max(1, Math.min(101, Number.parseInt(limit, 10) || 50));
  const cursor = beforeId == null ? null : String(beforeId);
  if (cursor !== null && !/^\d{1,18}$/.test(cursor)) throw new TypeError('Invalid inbox cursor.');
  const result = await getPool().query(
    `SELECT id, sender_instagram_id, message_text, status, response_sent,
            received_at, processed_at
       FROM webhook_inbox
      WHERE account_id = $1 AND tenant_id = $2
        AND ($3::bigint IS NULL OR id < $3::bigint)
      ORDER BY id DESC LIMIT $4`,
    [accountId, tenant, cursor, safeLimit]
  );
  return result.rows.map((row) => ({
    id: String(row.id), senderId: row.sender_instagram_id,
    text: row.message_text, status: row.status === 'batched' ? 'processing' : row.status,
    responseSent: Boolean(row.response_sent), receivedAt: row.received_at,
    processedAt: row.processed_at
  }));
}

export async function reserveTenantTestReply(inboxId, accountId, tenantId) {
  const tenant = requireTenantId(tenantId);
  const result = await getPool().query(
    `UPDATE webhook_inbox AS inbox
        SET status = 'sending', sending_started_at = NOW(), attempts = attempts + 1
      WHERE inbox.id = $1 AND inbox.account_id = $2 AND inbox.tenant_id = $3
        AND inbox.status IN ('pending', 'processed') AND inbox.response_sent = FALSE
        AND inbox.meta_timestamp >= (EXTRACT(EPOCH FROM (NOW() - INTERVAL '24 hours')) * 1000)::bigint
        AND inbox.meta_timestamp <= (EXTRACT(EPOCH FROM (NOW() + INTERVAL '5 minutes')) * 1000)::bigint
        AND EXISTS (
          SELECT 1
            FROM instagram_accounts AS account
            JOIN tenants AS tenant
              ON tenant.id = account.tenant_id
             AND tenant.status = 'active'
           WHERE account.id = inbox.account_id
             AND account.tenant_id = inbox.tenant_id
             AND account.is_active = TRUE
             AND account.auth_provider = 'instagram_login'
             AND (account.token_expires_at IS NULL OR account.token_expires_at > NOW())
        )
      RETURNING inbox.id, inbox.sender_instagram_id, inbox.message_text,
                inbox.meta_timestamp, inbox.attempts`,
    [inboxId, accountId, tenant]
  );
  const row = result.rows[0];
  return row ? {
    id: String(row.id), senderId: row.sender_instagram_id,
    messageText: row.message_text, timestamp: Number(row.meta_timestamp),
    attempts: Number(row.attempts)
  } : null;
}

export async function canSendTenantTestReply(inboxId, accountId, tenantId, expectedAttempt) {
  const tenant = requireTenantId(tenantId);
  const result = await getPool().query(
    `SELECT 1
       FROM webhook_inbox AS inbox
       JOIN instagram_accounts AS account
         ON account.id = inbox.account_id
        AND account.tenant_id = inbox.tenant_id
       JOIN tenants AS tenant
         ON tenant.id = account.tenant_id
      WHERE inbox.id = $1
        AND inbox.account_id = $2
        AND inbox.tenant_id = $3
        AND inbox.status = 'sending'
        AND inbox.attempts = $4
        AND inbox.response_sent = FALSE
        AND account.is_active = TRUE
        AND account.auth_provider = 'instagram_login'
        AND (account.token_expires_at IS NULL OR account.token_expires_at > NOW())
        AND tenant.status = 'active'
      LIMIT 1`,
    [inboxId, accountId, tenant, expectedAttempt]
  );
  return result.rowCount === 1;
}

export async function getTenantAccountAutomationProof(accountId, tenantId) {
  const tenant = requireTenantId(tenantId);
  const result = await getPool().query(
    `SELECT COUNT(*)::integer AS received,
            COUNT(*) FILTER (WHERE response_sent = TRUE)::integer AS confirmed_replies
       FROM webhook_inbox WHERE account_id = $1 AND tenant_id = $2`,
    [accountId, tenant]
  );
  const row = result.rows[0] || {};
  return { received: Number(row.received || 0), confirmedReplies: Number(row.confirmed_replies || 0) };
}


// Lease long-lived Instagram User tokens that expire within ten days. The
// 24-hour lower bound preserves Instagram's requirement that a token be
// long-lived for at least a day before its refresh endpoint can be used.
export async function claimInstagramTokensForRefresh({ limit = 10, leaseSeconds = 120 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 600) {
    throw new TypeError('Instagram token refresh lease settings are invalid.');
  }
  const result = await getPool().query(
    `WITH due_accounts AS (
       SELECT id
         FROM instagram_accounts
        WHERE is_active = TRUE
          AND auth_provider = 'instagram_login'
          AND token_expires_at IS NOT NULL
          AND token_expires_at > NOW() + INTERVAL '24 hours'
          AND token_expires_at <= NOW() + INTERVAL '10 days'
          AND token_refresh_next_attempt_at <= NOW()
          AND (token_refresh_lease_expires_at IS NULL OR token_refresh_lease_expires_at <= NOW())
        ORDER BY token_expires_at ASC, id ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE instagram_accounts AS account
        SET token_refresh_lease_expires_at = NOW() + ($2 * INTERVAL '1 second'),
            token_refresh_lease_id = gen_random_uuid()
       FROM due_accounts
      WHERE account.id = due_accounts.id
      RETURNING account.id, account.tenant_id, account.instagram_user_id,
                account.username, account.encrypted_access_token, account.token_expires_at,
                account.token_refresh_lease_expires_at, account.token_refresh_lease_id`,
    [limit, leaseSeconds]
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    tenantId: String(row.tenant_id),
    instagramUserId: row.instagram_user_id,
    username: row.username,
    accessToken: decryptToken(row.encrypted_access_token),
    tokenExpiresAt: row.token_expires_at,
    leaseExpiresAt: row.token_refresh_lease_expires_at,
    leaseId: row.token_refresh_lease_id
  }));
}

export async function completeInstagramTokenRefresh({ accountId, tenantId, accessToken, tokenExpiresAt, leaseId }) {
  const tenant = requireTenantId(tenantId);
  if (!/^[0-9]{1,18}$/.test(String(accountId ?? '')) ||
      typeof accessToken !== 'string' || !accessToken ||
      !(tokenExpiresAt instanceof Date) || !Number.isFinite(tokenExpiresAt.getTime()) ||
      tokenExpiresAt.getTime() <= Date.now() ||
      typeof leaseId !== 'string' || !/^[0-9a-f-]{36}$/i.test(leaseId)) {
    throw new TypeError('Refreshed Instagram token data is invalid.');
  }
  const encryptedAccessToken = encryptToken(accessToken);
  const result = await getPool().query(
    `UPDATE instagram_accounts
        SET encrypted_access_token = $3::jsonb,
            token_expires_at = $4::timestamptz,
            token_refresh_next_attempt_at = $4::timestamptz - INTERVAL '7 days',
            token_refresh_lease_expires_at = NULL,
            token_refresh_lease_id = NULL,
            token_refresh_attempts = 0,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE
        AND auth_provider = 'instagram_login'
        AND token_refresh_lease_id = $5::uuid
        AND token_refresh_lease_expires_at > NOW()
      RETURNING id`,
    [String(accountId), tenant, JSON.stringify(encryptedAccessToken), tokenExpiresAt, leaseId]
  );
  return result.rowCount === 1;
}

export async function releaseInstagramTokenRefresh({ accountId, tenantId, leaseId }) {
  const tenant = requireTenantId(tenantId);
  if (!/^[0-9]{1,18}$/.test(String(accountId ?? '')) ||
      typeof leaseId !== 'string' || !/^[0-9a-f-]{36}$/i.test(leaseId)) return false;
  const result = await getPool().query(
    `UPDATE instagram_accounts
        SET token_refresh_lease_expires_at = NULL,
            token_refresh_next_attempt_at = NOW() + INTERVAL '1 hour',
            token_refresh_attempts = token_refresh_attempts + 1,
            updated_at = NOW()
      WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE
        AND auth_provider = 'instagram_login'
        AND token_refresh_lease_id = $3::uuid
        AND token_refresh_lease_expires_at > NOW()
      RETURNING id`,
    [String(accountId), tenant, leaseId]
  );
  return result.rowCount === 1;
}
