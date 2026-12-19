CREATE TABLE IF NOT EXISTS entry_daily_summary (
  tenant_id TEXT NOT NULL,
  entry_date TEXT NOT NULL,
  total_count INTEGER NOT NULL DEFAULT 0,
  selesai_count INTEGER NOT NULL DEFAULT 0,
  last_entry_at TEXT,
  PRIMARY KEY (tenant_id, entry_date)
);

CREATE INDEX IF NOT EXISTS idx_entry_daily_summary_date
  ON entry_daily_summary (entry_date);
