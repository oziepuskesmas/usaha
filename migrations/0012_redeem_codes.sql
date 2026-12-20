CREATE TABLE IF NOT EXISTS redeem_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  duration_days INTEGER NOT NULL DEFAULT 3,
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
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  duration_days INTEGER NOT NULL,
  new_expires_at TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  UNIQUE(redeem_code_id, tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_redeem_codes_code ON redeem_codes(code);
CREATE INDEX IF NOT EXISTS idx_redeem_claims_code ON redeem_claims(redeem_code_id, claimed_at DESC);
CREATE INDEX IF NOT EXISTS idx_redeem_claims_tenant ON redeem_claims(tenant_id, claimed_at DESC);
