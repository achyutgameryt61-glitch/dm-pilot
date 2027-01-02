-- Customer identities and tenant ownership.
-- Existing single-owner data is placed into a private legacy workspace.
-- No public customer access is enabled by this migration alone.

CREATE TABLE IF NOT EXISTS tenants (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL DEFAULT 'My workspace',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customer_users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  email_normalized TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  email_verified_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending_verification'
    CHECK (status IN ('pending_verification', 'active', 'suspended', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ,
  CHECK (length(email_normalized) BETWEEN 3 AND 320),
  CHECK (length(password_hash) BETWEEN 32 AND 512)
);

CREATE TABLE IF NOT EXISTS tenant_memberships (
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, user_id),
  UNIQUE (user_id)
);

CREATE TABLE IF NOT EXISTS customer_auth_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES customer_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'password_reset')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS customer_auth_tokens_user_purpose_idx
  ON customer_auth_tokens (user_id, purpose, expires_at DESC);

-- Assign all pre-existing customer data to one private legacy tenant.
INSERT INTO tenants (name)
SELECT 'Legacy owner workspace'
WHERE NOT EXISTS (SELECT 1 FROM tenants);

ALTER TABLE instagram_accounts ADD COLUMN IF NOT EXISTS tenant_id BIGINT;
UPDATE instagram_accounts
   SET tenant_id = (SELECT id FROM tenants ORDER BY id LIMIT 1)
 WHERE tenant_id IS NULL;
ALTER TABLE instagram_accounts ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE instagram_accounts
  ADD CONSTRAINT instagram_accounts_tenant_fk
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS instagram_accounts_tenant_active_idx
  ON instagram_accounts (tenant_id, is_active, connected_at);
CREATE UNIQUE INDEX IF NOT EXISTS instagram_accounts_tenant_id_id_uidx
  ON instagram_accounts (tenant_id, id);

ALTER TABLE account_settings ADD COLUMN IF NOT EXISTS tenant_id BIGINT;
UPDATE account_settings AS settings
   SET tenant_id = account.tenant_id
  FROM instagram_accounts AS account
 WHERE settings.account_id = account.id AND settings.tenant_id IS NULL;
ALTER TABLE account_settings ALTER COLUMN tenant_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS account_settings_tenant_idx
  ON account_settings (tenant_id, account_id);
ALTER TABLE account_settings
  ADD CONSTRAINT account_settings_tenant_account_fk
  FOREIGN KEY (tenant_id, account_id)
  REFERENCES instagram_accounts (tenant_id, id) ON DELETE CASCADE;

ALTER TABLE webhook_inbox ADD COLUMN IF NOT EXISTS tenant_id BIGINT;
UPDATE webhook_inbox AS inbox
   SET tenant_id = account.tenant_id
  FROM instagram_accounts AS account
 WHERE inbox.account_id = account.id AND inbox.tenant_id IS NULL;
ALTER TABLE webhook_inbox ALTER COLUMN tenant_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS webhook_inbox_tenant_account_id_idx
  ON webhook_inbox (tenant_id, account_id, id DESC);
ALTER TABLE webhook_inbox
  ADD CONSTRAINT webhook_inbox_tenant_account_fk
  FOREIGN KEY (tenant_id, account_id)
  REFERENCES instagram_accounts (tenant_id, id) ON DELETE CASCADE;

-- Keep global event deduplication, but make the event's account ownership
-- explicit and verifiable through the account table.
CREATE INDEX IF NOT EXISTS processed_webhook_events_account_idx
  ON processed_webhook_events (account_id);
