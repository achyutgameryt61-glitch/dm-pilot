CREATE TABLE IF NOT EXISTS customer_auth_rate_limits (
  key_hash CHAR(64) PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'login', 'verify_email', 'password_reset')),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  blocked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS customer_auth_rate_limits_updated_idx
  ON customer_auth_rate_limits (updated_at);
