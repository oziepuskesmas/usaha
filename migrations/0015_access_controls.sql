-- Pengaturan buka/tutup pendaftaran & login terpusat untuk semua aplikasi Tokozie (ENCO & ENOK)
CREATE TABLE IF NOT EXISTS app_access_controls (
  app_key TEXT PRIMARY KEY,
  allow_register INTEGER NOT NULL DEFAULT 1,
  allow_login INTEGER NOT NULL DEFAULT 1,
  notice_message TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO app_access_controls (app_key, allow_register, allow_login, notice_message)
VALUES
  ('enco', 1, 1, 'Layanan sedang ditutup sementara untuk pemeliharaan. Silakan coba beberapa saat lagi.'),
  ('enok', 1, 1, 'Layanan ENOK sedang ditutup sementara untuk pemeliharaan. Silakan coba beberapa saat lagi.');
