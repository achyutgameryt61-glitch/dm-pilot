-- Speed up recovery scans for abandoned worker leases and uncertain sends.
-- These partial indexes stay small because they only include in-flight rows.
CREATE INDEX IF NOT EXISTS webhook_inbox_processing_lease_idx
  ON webhook_inbox (claimed_at, id)
  WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS webhook_inbox_sending_lease_idx
  ON webhook_inbox (sending_started_at, id)
  WHERE status = 'sending';
