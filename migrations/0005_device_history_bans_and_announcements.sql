-- Riwayat login perangkat, HWID, sistem Ban (Account/IP/HWID), dan pengumuman Global + Personal

ALTER TABLE devices ADD COLUMN hwid TEXT DEFAULT '';
ALTER TABLE devices ADD COLUMN client_type TEXT DEFAULT 'EXTENSION';

CREATE TABLE IF NOT EXISTS login_history (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT DEFAULT '',
  device_id TEXT DEFAULT '',
  device_name TEXT DEFAULT '',
  hwid TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  location TEXT DEFAULT '',
  client_type TEXT DEFAULT 'EXTENSION',
  user_agent TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_login_history_tenant_date ON login_history(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_history_ip ON login_history(ip_address);
CREATE INDEX IF NOT EXISTS idx_login_history_hwid ON login_history(hwid);

CREATE TABLE IF NOT EXISTS bans (
  id TEXT PRIMARY KEY,
  ban_type TEXT NOT NULL,
  ban_value TEXT NOT NULL,
  tenant_id TEXT DEFAULT NULL,
  reason TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(ban_type, ban_value)
);

CREATE INDEX IF NOT EXISTS idx_bans_active ON bans(ban_type, ban_value, is_active);

ALTER TABLE announcements ADD COLUMN target_tenant_id TEXT DEFAULT NULL;
ALTER TABLE announcements ADD COLUMN target_type TEXT NOT NULL DEFAULT 'GLOBAL';
