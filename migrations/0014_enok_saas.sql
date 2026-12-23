-- Migrasi terpisah khusus ENOK (Entry Otomatis ASIK)
-- Semua tabel memakai prefix enok_* agar tidak bercampur dengan data ENCO.

CREATE TABLE IF NOT EXISTS enok_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  account_type TEXT NOT NULL DEFAULT 'PERSONAL',
  institution_name TEXT DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'USER',
  plan_code TEXT NOT NULL DEFAULT 'TRIAL',
  plan_label TEXT NOT NULL DEFAULT 'Trial / Early Access',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS enok_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT DEFAULT 'Android Device',
  app_version TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, device_id),
  FOREIGN KEY (user_id) REFERENCES enok_users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS enok_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  dedup_key TEXT NOT NULL,
  entry_date TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'BOT',
  patient_name TEXT NOT NULL DEFAULT '',
  nik TEXT DEFAULT '',
  dob TEXT DEFAULT '',
  pos_name TEXT DEFAULT '',
  vaccine_name TEXT NOT NULL DEFAULT '',
  batch_no TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'SUCCESS',
  message TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, dedup_key),
  FOREIGN KEY (user_id) REFERENCES enok_users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_enok_entries_user_date ON enok_entries(user_id, entry_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_enok_entries_user_status ON enok_entries(user_id, status);
CREATE INDEX IF NOT EXISTS idx_enok_devices_user ON enok_devices(user_id, is_active);
