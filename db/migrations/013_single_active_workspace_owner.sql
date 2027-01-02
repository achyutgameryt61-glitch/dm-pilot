-- Each private workspace has exactly one active owner. Additional users,
-- if introduced later, must be invited as admins or members.
CREATE UNIQUE INDEX IF NOT EXISTS tenant_memberships_one_active_owner_idx
  ON tenant_memberships (tenant_id)
  WHERE role = 'owner' AND status = 'active';
