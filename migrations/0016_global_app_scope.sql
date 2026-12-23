-- Unified multi-app scoping (ENCO | ENOK | ALL) untuk kontrol global di Tokozie Admin
ALTER TABLE bans ADD COLUMN app_scope TEXT NOT NULL DEFAULT 'ENCO';
ALTER TABLE redeem_codes ADD COLUMN app_scope TEXT NOT NULL DEFAULT 'ENCO';
ALTER TABLE announcements ADD COLUMN app_scope TEXT NOT NULL DEFAULT 'ENCO';

CREATE TABLE IF NOT EXISTS enok_orders (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  package_code TEXT NOT NULL DEFAULT 'PRO_30D',
  plan_label TEXT NOT NULL DEFAULT 'ENOK Pro',
  duration_days INTEGER NOT NULL DEFAULT 30,
  amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING',
  payment_method TEXT DEFAULT 'MANUAL',
  external_ref TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT DEFAULT NULL,
  FOREIGN KEY (user_id) REFERENCES enok_users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_enok_orders_status ON enok_orders(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_enok_orders_user ON enok_orders(user_id, created_at DESC);
