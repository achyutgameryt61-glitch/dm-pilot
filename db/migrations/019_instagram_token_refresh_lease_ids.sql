-- Unique fencing identifiers prevent a worker whose lease expired from
-- overwriting or releasing a newer worker's Instagram token refresh.
ALTER TABLE instagram_accounts
  ADD COLUMN IF NOT EXISTS token_refresh_lease_id UUID;
