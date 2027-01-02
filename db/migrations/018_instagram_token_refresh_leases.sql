-- Claimable leases and retry timing for automatic long-lived Instagram User token refresh.
ALTER TABLE instagram_accounts
  ADD COLUMN IF NOT EXISTS token_refresh_lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS token_refresh_next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS token_refresh_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (token_refresh_attempts >= 0);

CREATE INDEX IF NOT EXISTS instagram_accounts_token_refresh_due_idx
  ON instagram_accounts (token_expires_at, token_refresh_next_attempt_at, id)
  WHERE is_active = TRUE AND token_expires_at IS NOT NULL;
