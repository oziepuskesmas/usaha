const { DatabaseSync } = require("node:sqlite");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { hashPassword } = require("./security");

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    faskes_code TEXT DEFAULT '',
    plan TEXT NOT NULL DEFAULT 'FREE',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    expires_at TEXT DEFAULT NULL,
    max_devices INTEGER NOT NULL DEFAULT 1,
    province TEXT DEFAULT '',
    regency TEXT DEFAULT '',
    district TEXT DEFAULT '',
    last_active_at TEXT DEFAULT NULL,
    last_kicked_by TEXT DEFAULT '',
    last_kicked_at TEXT DEFAULT NULL,
    account_type TEXT NOT NULL DEFAULT 'INSTANSI',
    instansi_type TEXT NOT NULL DEFAULT 'PUSKESMAS',
    address TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'CLIENT',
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
    hwid TEXT DEFAULT '',
    client_type TEXT DEFAULT 'EXTENSION',
    ip_address TEXT,
    location TEXT,
    last_seen_at TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    kicked_by TEXT DEFAULT '',
    kicked_at TEXT DEFAULT NULL,
    UNIQUE(tenant_id, device_id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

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
    dedup_key TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_entry_logs_tenant_date ON entry_logs(tenant_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS entry_daily_summary (
    tenant_id TEXT NOT NULL,
    entry_date TEXT NOT NULL,
    total_count INTEGER NOT NULL DEFAULT 0,
    selesai_count INTEGER NOT NULL DEFAULT 0,
    last_entry_at TEXT,
    PRIMARY KEY (tenant_id, entry_date)
  );

  CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    sender_role TEXT NOT NULL,
    sender_name TEXT DEFAULT '',
    message TEXT NOT NULL,
    tg_message_id INTEGER,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_otps (
    email TEXT PRIMARY KEY,
    otp_hash TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_sent_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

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
    voucher_code TEXT DEFAULT '',
    original_amount INTEGER DEFAULT 0,
    discount_amount INTEGER DEFAULT 0,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info',
    is_active INTEGER NOT NULL DEFAULT 1,
    target_tenant_id TEXT DEFAULT NULL,
    target_type TEXT NOT NULL DEFAULT 'GLOBAL',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS redeem_codes (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    redeem_type TEXT NOT NULL DEFAULT 'DURATION',
    duration_days INTEGER NOT NULL DEFAULT 3,
    discount_type TEXT NOT NULL DEFAULT 'PERCENT',
    discount_value INTEGER NOT NULL DEFAULT 0,
    max_uses INTEGER NOT NULL DEFAULT 1,
    used_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT DEFAULT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS redeem_claims (
    id TEXT PRIMARY KEY,
    redeem_code_id TEXT NOT NULL,
    code TEXT NOT NULL,
    redeem_type TEXT NOT NULL DEFAULT 'DURATION',
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    duration_days INTEGER NOT NULL,
    discount_amount INTEGER NOT NULL DEFAULT 0,
    order_id TEXT DEFAULT '',
    new_expires_at TEXT NOT NULL,
    claimed_at TEXT NOT NULL,
    UNIQUE(redeem_code_id, tenant_id)
  );
`;

function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function seedIfEmpty(db) {
  const existingUsers = db.prepare("SELECT COUNT(*) AS cnt FROM users").get();
  if (existingUsers.cnt > 0) return;

  const now = new Date();
  const nowIso = now.toISOString();

  const initAdminEmail = String(process.env.INITIAL_ADMIN_EMAIL || "").trim().toLowerCase();
  const initAdminPass = String(process.env.INITIAL_ADMIN_PASSWORD || "");
  if (initAdminEmail && initAdminPass.length >= 10) {
    const adminTenantId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO tenants (id, name, faskes_code, plan, status, expires_at, max_devices, created_at)
      VALUES (?, ?, ?, 'PRO', 'ACTIVE', NULL, 10, ?)
    `).run(adminTenantId, "ENCO HQ (Admin)", "HQ-001", nowIso);

    db.prepare(`
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 'SUPERADMIN', 1, ?)
    `).run(crypto.randomUUID(), adminTenantId, initAdminEmail, hashPassword(initAdminPass), "Superadmin ENCO", nowIso);
  }

  if (process.env.SEED_DEMO === "1" && process.env.INITIAL_DEMO_PASSWORD) {
    const demoExpires = new Date(now.getTime() + 7 * 86400000).toISOString();
    const demoTenantId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO tenants (id, name, faskes_code, plan, status, expires_at, max_devices, created_at)
      VALUES (?, ?, ?, 'PRO', 'ACTIVE', ?, 5, ?)
    `).run(demoTenantId, "Puskesmas Demo Soreang", "1000099999", demoExpires, nowIso);

    db.prepare(`
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 'CLIENT', 1, ?)
    `).run(crypto.randomUUID(), demoTenantId, "demo@puskesmas.id", hashPassword(process.env.INITIAL_DEMO_PASSWORD), "Petugas Demo", nowIso);
  }

  const annCount = db.prepare("SELECT COUNT(*) AS cnt FROM announcements").get();
  if (annCount.cnt === 0) {
    db.prepare(`
      INSERT INTO announcements (id, title, message, level, is_active, created_at)
      VALUES (?, ?, ?, 'info', 1, ?)
    `).run(
      crypto.randomUUID(),
      "Selamat Datang di ENCO Control Panel",
      "Kelola lisensi aktif, pantau hasil entry CKG secara real-time, dan atur perangkat terhubung dengan mudah. Pilih paket 3 Hari, 7 Hari, atau 30 Hari sesuai kebutuhan tim Anda.",
      nowIso
    );
  }
}

/**
 * Create and initialize an ENCO SQLite database instance (disk or ":memory:").
 */
function createDatabase(dbPath) {
  const target = dbPath || path.join(__dirname, "..", "data", "enco_saas.db");
  if (target !== ":memory:") {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  const instance = new DatabaseSync(target);
  if (target !== ":memory:") {
    instance.exec("PRAGMA journal_mode = WAL;");
  }
  instance.exec("PRAGMA foreign_keys = ON;");
  instance.exec(SCHEMA_SQL);
  ensureColumn(instance, "tenants", "province", "TEXT DEFAULT ''");
  ensureColumn(instance, "tenants", "regency", "TEXT DEFAULT ''");
  ensureColumn(instance, "tenants", "district", "TEXT DEFAULT ''");
  ensureColumn(instance, "orders", "user_id", "TEXT DEFAULT ''");
  ensureColumn(instance, "orders", "plan", "TEXT NOT NULL DEFAULT 'PRO'");
  ensureColumn(instance, "orders", "duration_days", "INTEGER NOT NULL DEFAULT 30");
  ensureColumn(instance, "orders", "payment_url", "TEXT DEFAULT ''");
  ensureColumn(instance, "orders", "session_id", "TEXT DEFAULT ''");
  ensureColumn(instance, "devices", "hwid", "TEXT DEFAULT ''");
  ensureColumn(instance, "devices", "client_type", "TEXT DEFAULT 'EXTENSION'");
  ensureColumn(instance, "announcements", "target_tenant_id", "TEXT DEFAULT NULL");
  ensureColumn(instance, "announcements", "target_type", "TEXT NOT NULL DEFAULT 'GLOBAL'");
  ensureColumn(instance, "devices", "kicked_by", "TEXT DEFAULT ''");
  ensureColumn(instance, "devices", "kicked_at", "TEXT DEFAULT NULL");
  ensureColumn(instance, "tenants", "last_active_at", "TEXT DEFAULT NULL");
  ensureColumn(instance, "tenants", "last_kicked_by", "TEXT DEFAULT ''");
  ensureColumn(instance, "tenants", "last_kicked_at", "TEXT DEFAULT NULL");
  ensureColumn(instance, "entry_logs", "dedup_key", "TEXT DEFAULT ''");
  instance.exec("CREATE INDEX IF NOT EXISTS idx_entry_logs_tenant_dedup ON entry_logs(tenant_id, dedup_key);");
  instance.exec("UPDATE tenants SET plan = 'PRO', max_devices = 5 WHERE plan IN ('FREE', 'PLUS');");
  seedIfEmpty(instance);
  return instance;
}

const db = createDatabase();

module.exports = { db, createDatabase };
