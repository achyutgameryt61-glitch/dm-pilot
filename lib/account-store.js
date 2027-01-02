import pg from 'pg';
import { encryptToken, decryptToken } from './token-crypto.js';
import { normalizeInboxCursor } from './inbox-pagination.js';
import { readBoundedInteger, getRetryDelaySeconds } from './worker-config.js';

const { Pool } = pg;
let pool;

export function getPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required for persistent DM Pilot storage.');
  }
  if (!pool) {
    const maxConnections = readBoundedInteger(process.env.DB_POOL_MAX, {
      fallback: 5, min: 1, max: 20, name: 'DB_POOL_MAX'
    });
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'disable' ? false : {
        rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false'
      },
      max: maxConnections,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 30_000
    });
  }
  return pool;
}

export async function saveInstagramAccount({ instagramUserId, username = null, accessToken, tokenExpiresAt = null, pageId = null, pageName = null, pageAccessToken = null }) {
  if (!instagramUserId || typeof instagramUserId !== 'string') throw new Error('Instagram user ID is required.');
  const encrypted = encryptToken(accessToken);
  const encryptedPageToken = pageAccessToken ? encryptToken(pageAccessToken) : null;
  const result = await getPool().query(
    `INSERT INTO instagram_accounts
      (instagram_user_id, username, encrypted_access_token, token_expires_at, page_id, page_name, encrypted_page_access_token)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7::jsonb)
     ON CONFLICT (instagram_user_id) DO UPDATE SET
       username = EXCLUDED.username,
       encrypted_access_token = EXCLUDED.encrypted_access_token,
       token_expires_at = EXCLUDED.token_expires_at,
       -- Replace Page credentials as a set; never retain a stale token when
       -- the latest Meta login no longer grants access to the linked Page.
       page_id = EXCLUDED.page_id,
       page_name = EXCLUDED.page_name,
       encrypted_page_access_token = EXCLUDED.encrypted_page_access_token,
       updated_at = NOW(),
       is_active = TRUE
     RETURNING id, instagram_user_id, username, token_expires_at, connected_at`,
    [instagramUserId, username, JSON.stringify(encrypted), tokenExpiresAt, pageId, pageName, encryptedPageToken ? JSON.stringify(encryptedPageToken) : null]
  );
  return result.rows[0];
}

export async function listActiveInstagramAccounts() {
  const result = await getPool().query(
    `SELECT instagram_user_id, username
       FROM instagram_accounts
      WHERE is_active = TRUE
      ORDER BY connected_at ASC`
  );
  return result.rows.map((row) => ({
    id: row.instagram_user_id,
    username: row.username
  }));
}

export async function getInstagramAccount(instagramUserId) {
  const result = await getPool().query(
    `SELECT id, instagram_user_id, username, encrypted_access_token,
            token_expires_at, connected_at, is_active, page_id, page_name, encrypted_page_access_token
       FROM instagram_accounts WHERE instagram_user_id = $1 AND is_active = TRUE`,
    [instagramUserId]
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

export async function saveAccountSettings(accountId, { replyInstructions = '', automationEnabled = false }) {
  const result = await getPool().query(
    `INSERT INTO account_settings (account_id, reply_instructions, automation_enabled)
     VALUES ($1, $2, $3)
     ON CONFLICT (account_id) DO UPDATE SET
       reply_instructions = EXCLUDED.reply_instructions,
       automation_enabled = EXCLUDED.automation_enabled,
       updated_at = NOW()
     RETURNING account_id, reply_instructions, automation_enabled, updated_at`,
    [accountId, String(replyInstructions).slice(0, 6000), Boolean(automationEnabled)]
  );
  return result.rows[0];
}

export async function getAccountSettings(accountId) {
  const result = await getPool().query(
    `SELECT reply_instructions, automation_enabled, updated_at
       FROM account_settings WHERE account_id = $1`,
    [accountId]
  );
  const row = result.rows[0];
  return row ? {
    replyInstructions: row.reply_instructions || '',
    automationEnabled: Boolean(row.automation_enabled),
    updatedAt: row.updated_at
  } : {
    replyInstructions: '',
    automationEnabled: false,
    updatedAt: null
  };
}

export async function getAccountAnalytics(accountId) {
  const result = await getPool().query(
    `SELECT
       COUNT(*)::integer AS total_messages,
       COUNT(*) FILTER (WHERE received_at >= NOW() - INTERVAL '24 hours')::integer AS new_messages_24h,
       COUNT(*) FILTER (WHERE response_sent = TRUE)::integer AS total_replies,
       COUNT(*) FILTER (WHERE response_sent = TRUE AND received_at >= NOW() - INTERVAL '24 hours')::integer AS replies_24h,
       COUNT(*) FILTER (WHERE status = 'failed')::integer AS needs_attention,
       COUNT(*) FILTER (WHERE status = 'failed' AND received_at >= NOW() - INTERVAL '24 hours')::integer AS needs_attention_24h
     FROM webhook_inbox
     WHERE account_id = $1`,
    [accountId]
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

export async function getAccountInboxMessages(accountId, limit = 50, beforeId = null) {
  const safeLimit = Math.max(1, Math.min(101, Number.parseInt(limit, 10) || 50));
  const cursor = normalizeInboxCursor(beforeId);
  const result = await getPool().query(
    `SELECT id, sender_instagram_id, message_text, status, response_sent,
            received_at, processed_at
       FROM webhook_inbox
      WHERE account_id = $1
        AND ($2::bigint IS NULL OR id < $2::bigint)
      ORDER BY id DESC
      LIMIT $3`,
    [accountId, cursor, safeLimit]
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    senderId: row.sender_instagram_id,
    text: row.message_text,
    status: row.status === 'batched' ? 'processing' : row.status,
    responseSent: Boolean(row.response_sent),
    receivedAt: row.received_at,
    processedAt: row.processed_at
  }));
}

export async function claimWebhookEvent(eventKey, accountId = null) {
  if (!eventKey || typeof eventKey !== 'string') throw new Error('Webhook event key is required.');
  const result = await getPool().query(
    `INSERT INTO processed_webhook_events (event_key, account_id)
     VALUES ($1, $2) ON CONFLICT (event_key) DO NOTHING RETURNING event_key`,
    [eventKey, accountId]
  );
  return result.rowCount === 1;
}

export async function deactivateInstagramAccount(instagramUserId) {
  const result = await getPool().query(
    `UPDATE instagram_accounts SET is_active = FALSE, updated_at = NOW()
      WHERE instagram_user_id = $1 RETURNING id`,
    [instagramUserId]
  );
  return result.rowCount === 1;
}

export async function closePool() {
  if (pool) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}

/**
 * Persist a verified incoming message before acknowledging Meta's webhook.
 * Duplicate message IDs are ignored by the unique event_key constraint.
 */
export async function enqueueIncomingInstagramMessage(message) {
  if (!message?.eventKey || !message.instagramAccountId || !message.senderId ||
      typeof message.text !== 'string' || !message.text.trim()) {
    throw new Error('A validated Instagram message event is required.');
  }
  const result = await getPool().query(
    `INSERT INTO webhook_inbox
       (event_key, account_id, sender_instagram_id, message_text, meta_timestamp)
     SELECT $1, id, $3, $4, $5
       FROM instagram_accounts
      WHERE instagram_user_id = $2 AND is_active = TRUE
     ON CONFLICT (event_key) DO NOTHING
     RETURNING id`,
    [message.eventKey, message.instagramAccountId, message.senderId, message.text, message.timestamp]
  );
  if (result.rowCount === 1) return { status: 'queued', inboxId: result.rows[0].id };
  const account = await getPool().query(
    'SELECT id FROM instagram_accounts WHERE instagram_user_id = $1 AND is_active = TRUE',
    [message.instagramAccountId]
  );
  return account.rowCount ? { status: 'duplicate' } : { status: 'unknown_account' };
}

/**
 * Atomically lease one pending inbox item. Multiple workers can call this
 * concurrently without receiving the same row.
 */
export async function claimNextWebhookMessage(maxAttempts = 5) {
  const pool = getPool();
  const client = await pool.connect();
  let row;
  let batchMessageText;
  let batchMessageIds = [];
  try {
    await client.query('BEGIN');

    // Read a candidate without locking it, then serialize claims by account +
    // sender before taking any inbox row locks. This lock order avoids a
    // deadlock where two workers each lock a different message from the same
    // sender and then wait for the other's row while batching.
    const probe = await client.query(
      `SELECT id, account_id, sender_instagram_id
         FROM webhook_inbox
        WHERE status = 'pending'
          AND attempts < $1
          AND next_attempt_at <= NOW()
          AND received_at <= NOW() - INTERVAL '2 seconds'
          AND NOT EXISTS (
            SELECT 1 FROM webhook_inbox AS recent
             WHERE recent.account_id = webhook_inbox.account_id
               AND recent.sender_instagram_id = webhook_inbox.sender_instagram_id
               AND recent.status = 'pending'
               AND recent.received_at > NOW() - INTERVAL '2 seconds'
          )
        ORDER BY received_at, id
        LIMIT 1`,
      [maxAttempts]
    );
    const candidate = probe.rows[0];
    if (!candidate) {
      await client.query('COMMIT');
      return null;
    }

    await client.query(
      `SELECT pg_advisory_xact_lock(
         hashtextextended($1::text || ':' || $2::text, 0)
       )`,
      [candidate.account_id, candidate.sender_instagram_id]
    );

    // Only one message from a given sender may be processing/sending at once.
    // This prevents concurrent workers from splitting a rapid message burst
    // into separate AI calls and sending multiple overlapping replies.
    const selected = await client.query(
      `SELECT candidate.id
         FROM webhook_inbox AS candidate
        WHERE candidate.account_id = $2
          AND candidate.sender_instagram_id = $3
          AND candidate.status = 'pending'
          AND candidate.attempts < $1
          AND candidate.next_attempt_at <= NOW()
          AND candidate.received_at <= NOW() - INTERVAL '2 seconds'
          AND NOT EXISTS (
            SELECT 1 FROM webhook_inbox AS recent
             WHERE recent.account_id = candidate.account_id
               AND recent.sender_instagram_id = candidate.sender_instagram_id
               AND recent.status = 'pending'
               AND recent.received_at > NOW() - INTERVAL '2 seconds'
          )
          AND NOT EXISTS (
            SELECT 1 FROM webhook_inbox AS active
             WHERE active.account_id = candidate.account_id
               AND active.sender_instagram_id = candidate.sender_instagram_id
               AND active.status IN ('processing', 'sending')
          )
        ORDER BY candidate.received_at, candidate.id
        LIMIT 1
        FOR UPDATE OF candidate`,
      [maxAttempts, candidate.account_id, candidate.sender_instagram_id]
    );
    const selectedId = selected.rows[0]?.id;
    const claimed = selectedId
      ? await client.query(
          `UPDATE webhook_inbox
              SET status = 'processing', claimed_at = NOW(),
                  attempts = attempts + 1, last_error = NULL
            WHERE id = $1 AND status = 'pending' AND attempts < $2
            RETURNING id, event_key, account_id, sender_instagram_id,
                      message_text, meta_timestamp, attempts, received_at,
                      batch_message_text, batch_message_ids`,
          [selectedId, maxAttempts]
        )
      : { rows: [] };
    row = claimed.rows[0];
    if (!row) {
      await client.query('COMMIT');
      return null;
    }

    let memberIds = (row.batch_message_ids || []).map(String);
    if (row.batch_message_text) {
      // Preserve the exact durable batch when a failed AI attempt is reclaimed.
      batchMessageText = row.batch_message_text;
    } else {
      const members = await client.query(
        `SELECT id, message_text
           FROM webhook_inbox
          WHERE account_id = $1
            AND sender_instagram_id = $2
            AND status = 'pending'
            AND attempts < $3
            AND next_attempt_at <= NOW()
            AND id <> $4
            AND received_at >= $5
            AND received_at <= $5::timestamptz + INTERVAL '15 seconds'
          ORDER BY received_at, id
          LIMIT 7
          FOR UPDATE`,
        [row.account_id, row.sender_instagram_id, maxAttempts, row.id, row.received_at]
      );
      memberIds = members.rows.map((item) => String(item.id));
      const messages = [row.message_text, ...members.rows.map((item) => item.message_text)];
      batchMessageText = messages.length > 1
        ? messages.map((message, index) => `${index + 1}. ${String(message).slice(0, 4000)}`).join('\n')
        : row.message_text;
      if (memberIds.length) {
        await client.query(
          `UPDATE webhook_inbox
              SET status = 'batched', batch_leader_id = $1
            WHERE id = ANY($2::bigint[]) AND status = 'pending'`,
          [row.id, memberIds]
        );
      }
      await client.query(
        `UPDATE webhook_inbox
            SET batch_message_ids = $2::bigint[], batch_message_text = $3
          WHERE id = $1 AND status = 'processing' AND attempts = $4`,
        [row.id, memberIds, batchMessageText, row.attempts]
      );
    }
    batchMessageIds = memberIds;
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  const accountResult = await pool.query(
    `SELECT a.instagram_user_id, a.username, a.encrypted_access_token,
            s.reply_instructions, s.automation_enabled
       FROM instagram_accounts a
       LEFT JOIN account_settings s ON s.account_id = a.id
      WHERE a.id = $1 AND a.is_active = TRUE`,
    [row.account_id]
  );
  const account = accountResult.rows[0];
  if (!account) {
    await pool.query(
      `WITH failed_leader AS (
         UPDATE webhook_inbox
            SET status = 'failed', claimed_at = NULL,
                last_error = 'Instagram account is no longer active'
          WHERE id = $1 AND status = 'processing' AND attempts = $2
          RETURNING id
       ), failed_members AS (
         UPDATE webhook_inbox AS member
            SET status = 'failed', last_error = 'Instagram account is no longer active'
           FROM failed_leader
          WHERE member.batch_leader_id = failed_leader.id AND member.status = 'batched'
         RETURNING member.id
       )
       SELECT id FROM failed_leader`,
      [row.id, row.attempts]
    );
    return null;
  }

  let accessToken;
  try {
    accessToken = decryptToken(account.encrypted_access_token);
  } catch {
    await pool.query(
      `WITH failed_leader AS (
         UPDATE webhook_inbox
            SET status = 'failed', claimed_at = NULL,
                last_error = 'Stored Instagram credentials could not be decrypted; reconnect the Instagram account'
          WHERE id = $1 AND status = 'processing' AND attempts = $2
          RETURNING id
       ), failed_members AS (
         UPDATE webhook_inbox AS member
            SET status = 'failed',
                last_error = 'Stored Instagram credentials could not be decrypted; reconnect the Instagram account'
           FROM failed_leader
          WHERE member.batch_leader_id = failed_leader.id AND member.status = 'batched'
         RETURNING member.id
       )
       SELECT id FROM failed_leader`,
      [row.id, row.attempts]
    );
    return null;
  }

  return {
    id: row.id,
    accountId: row.account_id,
    eventKey: row.event_key,
    senderId: row.sender_instagram_id,
    messageText: row.message_text,
    batchMessageText,
    batchMessageIds,
    timestamp: row.meta_timestamp,
    attempts: row.attempts,
    account: {
      instagramUserId: account.instagram_user_id,
      username: account.username,
      accessToken,
      replyInstructions: account.reply_instructions || '',
      automationEnabled: Boolean(account.automation_enabled)
    }
  };
}

export async function getRecentConversationHistory({ accountId, senderId, currentInboxId, limit = 12 }) {
  const safeLimit = Math.max(2, Math.min(20, Number.parseInt(limit, 10) || 12));
  const result = await getPool().query(
    `SELECT role, content
       FROM (
         SELECT 'user'::text AS role, COALESCE(batch_message_text, message_text) AS content, received_at AS created_at, id AS sort_id
           FROM webhook_inbox
          WHERE account_id = $1 AND sender_instagram_id = $2
            AND id <> $3 AND status = 'processed'
            AND batch_leader_id IS NULL
         UNION ALL
         SELECT 'assistant'::text AS role, reply_text AS content, sent_at AS created_at, id AS sort_id
           FROM conversation_replies
          WHERE account_id = $1 AND sender_instagram_id = $2
       ) AS history
      ORDER BY created_at DESC, sort_id DESC
      LIMIT $4`,
    [accountId, senderId, currentInboxId, safeLimit]
  );
  return result.rows.reverse().map((row) => ({
    role: row.role,
    content: String(row.content).slice(0, 2000)
  }));
}

export async function saveConversationReply({ accountId, senderId, inboxId, replyText }) {
  if (!replyText || typeof replyText !== 'string') return;
  await getPool().query(
    `INSERT INTO conversation_replies (account_id, sender_instagram_id, inbox_id, reply_text)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (inbox_id) DO NOTHING`,
    [accountId, senderId, inboxId, replyText.slice(0, 1000)]
  );
}

export async function completeWebhookMessage(inboxId, { responseSent = false, expectedAttempt } = {}) {
  const result = await getPool().query(
    `WITH completed AS (
       UPDATE webhook_inbox
          SET status = 'processed', processed_at = NOW(), claimed_at = NULL,
              last_error = NULL, response_sent = $2
        WHERE id = $1 AND status IN ('processing', 'sending') AND attempts = $3
        RETURNING id
     ), completed_members AS (
       UPDATE webhook_inbox AS member
          SET status = 'processed', processed_at = NOW(), last_error = NULL
         FROM completed
        WHERE member.batch_leader_id = completed.id AND member.status = 'batched'
        RETURNING member.id
     )
     SELECT id FROM completed`,
    [inboxId, Boolean(responseSent), expectedAttempt]
  );
  return result.rowCount === 1;
}

export async function retryWebhookMessage(inboxId, expectedAttempt, error, maxAttempts = 5) {
  const result = await getPool().query(
    `WITH retried AS (
       UPDATE webhook_inbox
          SET status = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'pending' END,
              claimed_at = NULL,
              next_attempt_at = CASE
                WHEN attempts >= $2 THEN next_attempt_at
                ELSE NOW() + ($5::double precision * INTERVAL '1 second')
              END,
              last_error = $3
        WHERE id = $1 AND status = 'processing' AND attempts = $4
        RETURNING id, status, attempts, next_attempt_at
     ), failed_members AS (
       UPDATE webhook_inbox AS member
          SET status = 'failed', last_error = $3
         FROM retried
        WHERE member.batch_leader_id = retried.id
          AND member.status = 'batched' AND retried.status = 'failed'
        RETURNING member.id
     )
     SELECT * FROM retried`,
    [inboxId, maxAttempts, String(error?.message || error || 'Unknown processing error').slice(0, 1000), expectedAttempt, getRetryDelaySeconds({ attempt: expectedAttempt, providerStatus: error?.providerStatus, retryAfter: error?.retryAfter })]
  );
  return result.rows[0] || null;
}

export async function markWebhookMessageSending(inboxId, expectedAttempt) {
  const result = await getPool().query(
    `UPDATE webhook_inbox AS inbox
        SET status = 'sending', sending_started_at = NOW()
      WHERE inbox.id = $1
        AND inbox.status = 'processing'
        AND inbox.attempts = $2
        AND EXISTS (
          SELECT 1
            FROM instagram_accounts AS account
            JOIN account_settings AS settings ON settings.account_id = account.id
           WHERE account.id = inbox.account_id
             AND account.is_active = TRUE
             AND settings.automation_enabled = TRUE
        )
      RETURNING inbox.id`,
    [inboxId, expectedAttempt]
  );
  return result.rowCount === 1;
}

export async function failWebhookMessageProcessing(inboxId, expectedAttempt, error) {
  const result = await getPool().query(
    `WITH failed AS (
       UPDATE webhook_inbox
          SET status = 'failed', claimed_at = NULL, last_error = $2
        WHERE id = $1 AND status = 'processing' AND attempts = $3
        RETURNING id
     ), failed_members AS (
       UPDATE webhook_inbox AS member
          SET status = 'failed', last_error = $2
         FROM failed
        WHERE member.batch_leader_id = failed.id AND member.status = 'batched'
        RETURNING member.id
     )
     SELECT id FROM failed`,
    [inboxId, String(error?.message || error || 'Message processing failed').slice(0, 1000), expectedAttempt]
  );
  return result.rowCount === 1;
}

export async function failWebhookMessageSend(inboxId, expectedAttempt, error) {
  const result = await getPool().query(
    `WITH failed AS (
       UPDATE webhook_inbox
          SET status = 'failed', last_error = $2
        WHERE id = $1 AND status = 'sending' AND attempts = $3
        RETURNING id
     ), failed_members AS (
       UPDATE webhook_inbox AS member
          SET status = 'failed', last_error = $2
         FROM failed
        WHERE member.batch_leader_id = failed.id AND member.status = 'batched'
        RETURNING member.id
     )
     SELECT id FROM failed`,
    [inboxId, String(error?.message || error || 'Unconfirmed Meta send result').slice(0, 1000), expectedAttempt]
  );
  return result.rowCount === 1;
}

export async function expireUncertainWebhookSends(maxAttempts = 5) {
  const result = await getPool().query(
    `WITH stale_processing AS (
       UPDATE webhook_inbox
          SET status = CASE WHEN attempts >= $1 THEN 'failed' ELSE 'pending' END,
              claimed_at = NULL,
              next_attempt_at = CASE
                WHEN attempts >= $1 THEN next_attempt_at
                ELSE NOW()
              END,
              last_error = CASE
                WHEN attempts >= $1 THEN 'Processing lease expired after maximum attempts; manual review required'
                ELSE 'Processing lease expired before send; safely returned to queue'
              END
        WHERE status = 'processing'
          AND claimed_at < NOW() - INTERVAL '5 minutes'
        RETURNING id, status
     ), failed_processing_members AS (
       UPDATE webhook_inbox AS member
          SET status = 'failed',
              last_error = 'Parent processing job exhausted its attempts; manual review required'
         FROM stale_processing AS parent
        WHERE member.batch_leader_id = parent.id
          AND parent.status = 'failed'
          AND member.status = 'batched'
        RETURNING member.id
     ), expired AS (
       UPDATE webhook_inbox
          SET status = 'failed',
              last_error = 'Send result uncertain after worker stopped; manual review required'
        WHERE status = 'sending'
          AND sending_started_at < NOW() - INTERVAL '10 minutes'
        RETURNING id
     ), expired_members AS (
       UPDATE webhook_inbox AS member
          SET status = 'failed',
              last_error = 'Parent message send result uncertain; manual review required'
         FROM expired
        WHERE member.batch_leader_id = expired.id AND member.status = 'batched'
        RETURNING member.id
     )
     SELECT
       (SELECT COUNT(*)::integer FROM stale_processing WHERE status = 'pending') AS recovered_processing,
       (SELECT COUNT(*)::integer FROM stale_processing WHERE status = 'failed') AS failed_processing,
       (SELECT COUNT(*)::integer FROM expired) AS uncertain_sends`,
    [maxAttempts]
  );
  return result.rows[0] || { recovered_processing: 0, failed_processing: 0, uncertain_sends: 0 };
}

export async function reserveOneOffTestReply(inboxId, accountId) {
  const result = await getPool().query(
    `UPDATE webhook_inbox
        SET status = 'sending',
            sending_started_at = NOW(),
            attempts = attempts + 1
      WHERE id = $1
        AND account_id = $2
        AND status IN ('pending', 'processed')
        AND response_sent = FALSE
        AND meta_timestamp >= (EXTRACT(EPOCH FROM (NOW() - INTERVAL '24 hours')) * 1000)::bigint
        AND meta_timestamp <= (EXTRACT(EPOCH FROM (NOW() + INTERVAL '5 minutes')) * 1000)::bigint
      RETURNING id, sender_instagram_id, message_text, meta_timestamp, attempts`,
    [inboxId, accountId]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    senderId: row.sender_instagram_id,
    messageText: row.message_text,
    timestamp: Number(row.meta_timestamp),
    attempts: Number(row.attempts)
  };
}


export async function recordWorkerHeartbeat(workerName = 'dm-pilot') {
  await getPool().query(
    `INSERT INTO worker_heartbeats (worker_name, last_seen_at)
     VALUES ($1, NOW())
     ON CONFLICT (worker_name) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at`,
    [workerName]
  );
}

export async function getWorkerHeartbeat(maxAgeSeconds = 45) {
  const result = await getPool().query(
    `SELECT last_seen_at,
            last_seen_at >= NOW() - ($1::integer * INTERVAL '1 second') AS is_fresh
       FROM worker_heartbeats WHERE worker_name = 'dm-pilot'`,
    [maxAgeSeconds]
  );
  const row = result.rows[0];
  return row ? { lastSeenAt: row.last_seen_at, ready: Boolean(row.is_fresh) } : { lastSeenAt: null, ready: false };
}

export async function getAccountAutomationProof(accountId) {
  const result = await getPool().query(
    `SELECT COUNT(*)::integer AS received,
            COUNT(*) FILTER (WHERE response_sent = TRUE)::integer AS confirmed_replies
       FROM webhook_inbox WHERE account_id = $1`,
    [accountId]
  );
  const row = result.rows[0] || {};
  return { received: Number(row.received || 0), confirmedReplies: Number(row.confirmed_replies || 0) };
}
