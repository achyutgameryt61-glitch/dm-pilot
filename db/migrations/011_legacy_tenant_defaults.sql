-- Backward-compatible ownership defaults for the existing private legacy owner.
-- New customer routes must always pass an explicit tenant_id. These triggers
-- only preserve old internal/legacy code paths during the staged migration.

CREATE OR REPLACE FUNCTION dm_pilot_fill_legacy_tenant_id()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  legacy_tenant_id BIGINT;
BEGIN
  IF NEW.tenant_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT id INTO legacy_tenant_id
    FROM tenants
   WHERE name = 'Legacy owner workspace'
   ORDER BY id
   LIMIT 1;

  IF legacy_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Legacy workspace is not configured';
  END IF;

  NEW.tenant_id := legacy_tenant_id;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION dm_pilot_fill_account_child_tenant_id()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  account_tenant_id BIGINT;
BEGIN
  IF NEW.tenant_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT tenant_id INTO account_tenant_id
    FROM instagram_accounts
   WHERE id = NEW.account_id;

  IF account_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Instagram account tenant could not be resolved';
  END IF;

  NEW.tenant_id := account_tenant_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS instagram_accounts_legacy_tenant_default ON instagram_accounts;
CREATE TRIGGER instagram_accounts_legacy_tenant_default
BEFORE INSERT ON instagram_accounts
FOR EACH ROW EXECUTE FUNCTION dm_pilot_fill_legacy_tenant_id();

DROP TRIGGER IF EXISTS account_settings_tenant_default ON account_settings;
CREATE TRIGGER account_settings_tenant_default
BEFORE INSERT ON account_settings
FOR EACH ROW EXECUTE FUNCTION dm_pilot_fill_account_child_tenant_id();

DROP TRIGGER IF EXISTS webhook_inbox_tenant_default ON webhook_inbox;
CREATE TRIGGER webhook_inbox_tenant_default
BEFORE INSERT ON webhook_inbox
FOR EACH ROW EXECUTE FUNCTION dm_pilot_fill_account_child_tenant_id();
