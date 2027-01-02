ALTER TABLE webhook_inbox
  ADD COLUMN IF NOT EXISTS response_sent BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS webhook_inbox_account_received_idx
  ON webhook_inbox (account_id, received_at DESC);
