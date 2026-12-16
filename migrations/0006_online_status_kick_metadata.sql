-- Migration 0006: Live online presence & forced-kick actor metadata
ALTER TABLE devices ADD COLUMN kicked_by TEXT DEFAULT '';
ALTER TABLE devices ADD COLUMN kicked_at TEXT DEFAULT NULL;

ALTER TABLE tenants ADD COLUMN last_active_at TEXT DEFAULT NULL;
ALTER TABLE tenants ADD COLUMN last_kicked_by TEXT DEFAULT '';
ALTER TABLE tenants ADD COLUMN last_kicked_at TEXT DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_devices_tenant_active_seen ON devices(tenant_id, is_active, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenants_last_active ON tenants(last_active_at DESC);
