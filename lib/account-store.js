import pg from 'pg';
import { encryptToken, decryptToken } from './token-crypto.js';

const { Pool } = pg;
let pool;

export function getPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required for persistent DM Pilot storage.');
  }
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
      max: Number(process.env.DB_POOL_MAX || 5),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000
    });
  }
  return pool;
}

export async function saveInstagramAccount({ instagramUserId, username = null, accessToken, tokenExpiresAt = null }) {
  if (!instagramUserId || typeof instagramUserId !== 'string') throw new Error('Instagram user ID is required.');
  const encrypted = encryptToken(accessToken);
  const result = await getPool().query(
    `INSERT INTO instagram_accounts
      (instagram_user_id, username, encrypted_access_token, token_expires_at)
     VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (instagram_user_id) DO UPDATE SET
       username = EXCLUDED.username,
       encrypted_access_token = EXCLUDED.encrypted_access_token,
       token_expires_at = EXCLUDED.token_expires_at,
       updated_at = NOW(),
       is_active = TRUE
     RETURNING id, instagram_user_id, username, token_expires_at, connected_at`,
    [instagramUserId, username, JSON.stringify(encrypted), tokenExpiresAt]
  );
  return result.rows[0];
}

export async function getInstagramAccount(instagramUserId) {
  const result = await getPool().query(
    `SELECT id, instagram_user_id, username, encrypted_access_token,
            token_expires_at, connected_at, is_active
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
