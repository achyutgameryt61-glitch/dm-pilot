ALTER TABLE webhook_inbox
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS webhook_inbox_due_idx
  ON webhook_inbox (next_attempt_at, received_at, id)
  WHERE status = 'pending';
