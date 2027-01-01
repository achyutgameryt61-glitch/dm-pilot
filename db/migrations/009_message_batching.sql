-- Durable grouping of rapid messages from the same sender.
-- The leader remains the only item eligible for AI generation and Instagram send.
ALTER TABLE webhook_inbox
  ADD COLUMN IF NOT EXISTS batch_leader_id BIGINT REFERENCES webhook_inbox(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS batch_message_ids BIGINT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS batch_message_text TEXT;

ALTER TABLE webhook_inbox
  DROP CONSTRAINT IF EXISTS webhook_inbox_status_check;

ALTER TABLE webhook_inbox
  ADD CONSTRAINT webhook_inbox_status_check
  CHECK (status IN ('pending', 'processing', 'batched', 'sending', 'processed', 'failed'));

CREATE INDEX IF NOT EXISTS webhook_inbox_batch_leader_idx
  ON webhook_inbox (batch_leader_id)
  WHERE batch_leader_id IS NOT NULL;
