ALTER TABLE devices ADD COLUMN ip_address TEXT;
ALTER TABLE devices ADD COLUMN location TEXT;
DELETE FROM devices WHERE device_id LIKE 'web-%' OR device_name = 'Web Control Panel';
UPDATE tenants SET max_devices = 1 WHERE id != 'tenant-bankot';
