ALTER TABLE instagram_accounts
  ADD COLUMN IF NOT EXISTS page_id TEXT,
  ADD COLUMN IF NOT EXISTS page_name TEXT,
  ADD COLUMN IF NOT EXISTS encrypted_page_access_token JSONB;

CREATE INDEX IF NOT EXISTS instagram_accounts_page_id_idx
  ON instagram_accounts (page_id)
  WHERE page_id IS NOT NULL;
