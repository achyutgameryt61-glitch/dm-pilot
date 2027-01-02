-- Durable, encrypted delivery queue for customer verification and reset emails.
-- Raw email links are encrypted with TOKEN_ENCRYPTION_KEY and never stored in
-- plaintext. A lease allows another worker to recover jobs after a process crash.
CREATE TABLE IF NOT EXISTS customer_email_outbox (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'password_reset')),
  encrypted_payload JSONB NOT NULL CHECK (jsonb_typeof(encrypted_payload) = 'object'),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_expires_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS customer_email_outbox_ready_idx
  ON customer_email_outbox (available_at, created_at, id)
  WHERE status IN ('pending', 'sending');

CREATE INDEX IF NOT EXISTS customer_email_outbox_user_purpose_status_idx
  ON customer_email_outbox (user_id, purpose, status);
