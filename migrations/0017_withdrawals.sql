-- Riwayat penarikan dana (withdraw) dari iPaymu untuk monitoring di menu Pendapatan
CREATE TABLE IF NOT EXISTS withdrawals (
  id TEXT PRIMARY KEY,
  app_scope TEXT NOT NULL DEFAULT 'ALL',
  amount INTEGER NOT NULL,
  fee_amount INTEGER NOT NULL DEFAULT 0,
  bank_account TEXT NOT NULL DEFAULT '',
  reference_code TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  withdrawn_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_withdrawals_date ON withdrawals (withdrawn_at DESC, created_at DESC);
