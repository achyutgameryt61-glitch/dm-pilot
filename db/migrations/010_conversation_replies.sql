-- Store confirmed outgoing replies so the AI can use both sides of a conversation.
CREATE TABLE IF NOT EXISTS conversation_replies (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES instagram_accounts(id) ON DELETE CASCADE,
  sender_instagram_id TEXT NOT NULL,
  inbox_id BIGINT NOT NULL UNIQUE REFERENCES webhook_inbox(id) ON DELETE CASCADE,
  reply_text TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS conversation_replies_sender_recent_idx
  ON conversation_replies (account_id, sender_instagram_id, sent_at DESC, id DESC);
