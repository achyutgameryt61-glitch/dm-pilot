-- Durable intake for customer registration, verification-resend, and
-- password-reset requests. The request payload may contain a password or
-- email address and is encrypted at rest until the worker processes it.
CREATE TABLE IF NOT EXISTS customer_email_requests (
  id BIGSERIAL PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (
    purpose IN ('register', 'legacy_claim', 'verification_resend', 'password_reset')
  ),
  request_key TEXT NOT NULL CHECK (request_key ~ '^[a-f0-9]{64}
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_expires_at TIMESTAMPTZ,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS customer_email_requests_ready_idx
  ON customer_email_requests (available_at, created_at, id)
  WHERE status IN ('pending', 'processing');
),
  encrypted_payload JSONB NOT NULL CHECK (jsonb_typeof(encrypted_payload) = 'object'),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_expires_at TIMESTAMPTZ,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS customer_email_requests_ready_idx
  ON customer_email_requests (available_at, created_at, id)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS customer_email_requests_key_state_idx
  ON customer_email_requests (request_key, status, available_at, created_at, id);
