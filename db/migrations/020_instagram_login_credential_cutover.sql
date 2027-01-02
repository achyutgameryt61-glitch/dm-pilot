-- Switch existing accounts from Meta Unified Login credentials to
-- Instagram API with Instagram Login. Old tokens are not valid credentials
-- for graph.instagram.com and must never be reused by the new worker.
--
-- Preserve account rows, tenant ownership, usernames, reply instructions and
-- inbox history. Existing accounts must reconnect through Instagram Login;
-- the same canonical Instagram user ID upserts and reactivates the same row.
ALTER TABLE instagram_accounts
  ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'legacy_unified_login';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'instagram_accounts_auth_provider_check'
       AND conrelid = 'instagram_accounts'::regclass
  ) THEN
    ALTER TABLE instagram_accounts
      ADD CONSTRAINT instagram_accounts_auth_provider_check
      CHECK (auth_provider IN ('legacy_unified_login', 'instagram_login'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS instagram_accounts_tenant_provider_active_idx
  ON instagram_accounts (tenant_id, auth_provider, is_active, connected_at);

-- Disable all old send paths and scrub incompatible credentials. The migration
-- runner applies this file transactionally before the new web/worker code starts.
UPDATE instagram_accounts
   SET is_active = FALSE,
       encrypted_access_token = '{}'::jsonb,
       token_expires_at = NOW(),
       token_refresh_lease_expires_at = NULL,
       token_refresh_lease_id = NULL,
       token_refresh_next_attempt_at = NOW(),
       token_refresh_attempts = 0,
       page_id = NULL,
       page_name = NULL,
       encrypted_page_access_token = NULL,
       updated_at = NOW()
 WHERE auth_provider = 'legacy_unified_login';

UPDATE account_settings AS settings
   SET automation_enabled = FALSE,
       updated_at = NOW()
  FROM instagram_accounts AS account
 WHERE settings.account_id = account.id
   AND settings.tenant_id = account.tenant_id
   AND account.auth_provider = 'legacy_unified_login';
