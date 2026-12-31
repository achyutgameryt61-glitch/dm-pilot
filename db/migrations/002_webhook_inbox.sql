CREATE TABLE IF NOT EXISTS webhook_inbox (
  id BIGSERIAL PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  account_id BIGINT NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  sender_instagram_id TEXT NOT NULL,
  message_text TEXT NOT NULL,
  meta_timestamp BIGINT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sending', 'processed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at TIMESTAMPTZ,
  sending_started_at TIMESTAMPTZ,
  processed_at TIMESTAMPTZ,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS webhook_inbox_pending_idx
  ON webhook_inbox (received_at, id)
  WHERE status = 'pending';
