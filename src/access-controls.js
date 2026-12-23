const DEFAULT_NOTICES = {
  enco: "Layanan sedang ditutup sementara untuk pemeliharaan. Silakan coba beberapa saat lagi.",
  enok: "Layanan ENOK sedang ditutup sementara untuk pemeliharaan. Silakan coba beberapa saat lagi."
};

async function ensureTableAndDefaults(d1) {
  try {
    await d1.prepare(`
      CREATE TABLE IF NOT EXISTS app_access_controls (
        app_key TEXT PRIMARY KEY,
        allow_register INTEGER NOT NULL DEFAULT 1,
        allow_login INTEGER NOT NULL DEFAULT 1,
        notice_message TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
  } catch (_) {}
}

async function getAppAccess(d1, appKey) {
  const key = String(appKey || "enco").toLowerCase() === "enok" ? "enok" : "enco";
  try {
    const row = await d1
      .prepare("SELECT app_key, allow_register, allow_login, notice_message, updated_at FROM app_access_controls WHERE app_key = ? LIMIT 1")
      .bind(key)
      .first();
    if (!row) {
      return {
        appKey: key,
        allowRegister: true,
        allowLogin: true,
        noticeMessage: DEFAULT_NOTICES[key],
        updatedAt: null
      };
    }
    return {
      appKey: key,
      allowRegister: Number(row.allow_register) !== 0,
      allowLogin: Number(row.allow_login) !== 0,
      noticeMessage: String(row.notice_message || "").trim() || DEFAULT_NOTICES[key],
      updatedAt: row.updated_at || null
    };
  } catch (_) {
    return {
      appKey: key,
      allowRegister: true,
      allowLogin: true,
      noticeMessage: DEFAULT_NOTICES[key],
      updatedAt: null
    };
  }
}

async function getAllAppAccess(d1) {
  const [enco, enok] = await Promise.all([
    getAppAccess(d1, "enco"),
    getAppAccess(d1, "enok")
  ]);
  return { enco, enok };
}

async function setAppAccess(d1, appKey, patch = {}) {
  const key = String(appKey || "enco").toLowerCase() === "enok" ? "enok" : "enco";
  await ensureTableAndDefaults(d1);
  const current = await getAppAccess(d1, key);
  const allowRegister = patch.allowRegister === undefined ? (current.allowRegister ? 1 : 0) : (patch.allowRegister ? 1 : 0);
  const allowLogin = patch.allowLogin === undefined ? (current.allowLogin ? 1 : 0) : (patch.allowLogin ? 1 : 0);
  const noticeMessage = patch.noticeMessage === undefined
    ? current.noticeMessage
    : String(patch.noticeMessage || "").trim().slice(0, 300);

  await d1
    .prepare(`
      INSERT INTO app_access_controls (app_key, allow_register, allow_login, notice_message, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(app_key) DO UPDATE SET
        allow_register = excluded.allow_register,
        allow_login = excluded.allow_login,
        notice_message = excluded.notice_message,
        updated_at = datetime('now')
    `)
    .bind(key, allowRegister, allowLogin, noticeMessage || DEFAULT_NOTICES[key])
    .run();

  return getAppAccess(d1, key);
}

module.exports = {
  getAppAccess,
  getAllAppAccess,
  setAppAccess
};
