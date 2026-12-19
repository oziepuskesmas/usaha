CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  sender_role TEXT NOT NULL,
  sender_name TEXT DEFAULT '',
  message TEXT NOT NULL,
  tg_message_id INTEGER,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_tenant_time
  ON chat_messages (tenant_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_tg_msg
  ON chat_messages (tg_message_id);
