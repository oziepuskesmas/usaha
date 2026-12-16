-- Migration 0007: Entry logs deduplication & date query indexes
ALTER TABLE entry_logs ADD COLUMN dedup_key TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_entry_logs_tenant_dedup ON entry_logs(tenant_id, dedup_key);
CREATE INDEX IF NOT EXISTS idx_entry_logs_tenant_pelayanan_date ON entry_logs(tenant_id, tanggal_pelayanan DESC);
