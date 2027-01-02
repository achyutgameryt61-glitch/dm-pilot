-- Link an email outbox row to the durable request that created it.
-- One request may create at most one verification/reset delivery, even if
-- the request worker crashes after committing the account/token/outbox work.
ALTER TABLE customer_email_outbox
  ADD COLUMN IF NOT EXISTS source_request_id BIGINT
  REFERENCES customer_email_requests(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS customer_email_outbox_source_request_uidx
  ON customer_email_outbox (source_request_id)
  WHERE source_request_id IS NOT NULL;
