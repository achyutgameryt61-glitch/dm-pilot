-- DM Pilot durable storage schema (PostgreSQL).
-- Run with: npm run db:migrate
CREATE TABLE IF NOT EXISTS instagram_accounts (
  id BIGSERIAL PRIMARY KEY,
  instagram_user_id TEXT NOT NULL UNIQUE,
  username TEXT,
  encrypted_access_token JSONB NOT NULL,
  token_expires_at TIMESTAMPTZ,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS account_settings (
  account_id BIGINT PRIMARY KEY REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  reply_instructions TEXT NOT NULL DEFAULT '',
  automation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS processed_webhook_events (
  event_key TEXT PRIMARY KEY,
  account_id BIGINT REFERENCES instagram_accounts(id) ON DELETE SET NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS processed_webhook_events_received_at_idx
  ON processed_webhook_events (received_at);
