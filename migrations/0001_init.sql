CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  faskes_code TEXT DEFAULT '',
  plan TEXT NOT NULL DEFAULT 'PRO',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  expires_at TEXT DEFAULT NULL,
  max_devices INTEGER NOT NULL DEFAULT 5,
  province TEXT DEFAULT '',
  regency TEXT DEFAULT '',
  district TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'TENANT_ADMIN',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT 'Browser',
  last_seen_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(tenant_id, device_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS daily_usage (
  tenant_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, usage_date),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS entry_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  petugas_name TEXT DEFAULT '',
  nik TEXT DEFAULT '',
  nama TEXT DEFAULT '',
  kategori TEXT DEFAULT 'UMUM',
  no_tiket TEXT DEFAULT '',
  status_pendaftaran TEXT DEFAULT '',
  status_pelayanan TEXT DEFAULT '',
  tanggal_daftar TEXT DEFAULT '',
  tanggal_pelayanan TEXT DEFAULT '',
  raw_details TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_entry_logs_tenant_date ON entry_logs(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  menu TEXT NOT NULL,
  file_name TEXT DEFAULT '',
  category TEXT DEFAULT 'UMUM',
  total INTEGER NOT NULL DEFAULT 0,
  berhasil INTEGER NOT NULL DEFAULT 0,
  gagal INTEGER NOT NULL DEFAULT 0,
  pernah_input INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT DEFAULT '',
  package_code TEXT NOT NULL DEFAULT '30_HARI',
  plan TEXT NOT NULL DEFAULT 'PRO',
  duration_days INTEGER NOT NULL DEFAULT 30,
  duration_months INTEGER NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  payment_method TEXT DEFAULT 'QRIS',
  external_ref TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  paid_at TEXT DEFAULT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS puskesmas (
  kode_instansi TEXT PRIMARY KEY,
  unit_kerja TEXT NOT NULL,
  alamat TEXT DEFAULT '',
  kecamatan_norm TEXT NOT NULL,
  kabupaten_norm TEXT NOT NULL,
  provinsi_norm TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_puskesmas_kab ON puskesmas(kabupaten_norm);
