-- Match the account-scoped ID cursor used by GET /api/inbox.
-- Supports loading older messages without sorting the full account history.
CREATE INDEX IF NOT EXISTS webhook_inbox_account_id_cursor_idx
  ON webhook_inbox (account_id, id DESC);
