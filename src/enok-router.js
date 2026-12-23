const securityPkg = require("./security.js");
const { hashPassword, verifyPassword, signJwt, verifyJwt } = securityPkg;

const ENOK_PLANS = [
  {
    code: "TRIAL",
    label: "Trial / Early Access",
    durationDays: 14,
    price: 0,
    badge: "Gratis",
    features: [
      "Login akun ENOK di web & APK Android",
      "Rekam hasil entry imunisasi ke dashboard",
      "Pantau riwayat & filter data per tanggal",
      "Export rekam data ke CSV / Excel"
    ]
  },
  {
    code: "PRO_3D",
    label: "ENOK Pro 3 Hari",
    durationDays: 3,
    price: 0,
    badge: "Segera Hadir",
    features: ["Akses penuh seluruh fitur ENOK"]
  },
  {
    code: "PRO_7D",
    label: "ENOK Pro 7 Hari",
    durationDays: 7,
    price: 0,
    badge: "Segera Hadir",
    features: ["Akses penuh seluruh fitur ENOK"]
  },
  {
    code: "PRO_30D",
    label: "ENOK Pro 30 Hari",
    durationDays: 30,
    price: 0,
    badge: "Segera Hadir",
    features: ["Akses penuh seluruh fitur ENOK"]
  }
];

function json(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function getBearerToken(req) {
  const auth = String(req?.headers?.authorization || "").trim();
  if (!auth.toLowerCase().startsWith("bearer ")) return "";
  return auth.slice(7).trim();
}

function sanitizeUser(row) {
  if (!row) return null;
  const expired = row.expires_at ? Date.parse(row.expires_at) < Date.now() : false;
  const effectiveStatus = row.status === "ACTIVE" && expired ? "EXPIRED" : row.status;
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone || "",
    accountType: row.account_type || "PERSONAL",
    institutionName: row.institution_name || "",
    role: row.role || "USER",
    planCode: row.plan_code || "TRIAL",
    planLabel: row.plan_label || "Trial / Early Access",
    status: effectiveStatus,
    expiresAt: row.expires_at || null,
    createdAt: row.created_at || null
  };
}

async function authenticateEnok(env, req) {
  const token = getBearerToken(req);
  if (!token) return null;
  const payload = verifyJwt(token);
  if (!payload || payload.scope !== "enok" || !payload.uid) return null;

  const user = await env.DB
    .prepare("SELECT * FROM enok_users WHERE id = ? LIMIT 1")
    .bind(Number(payload.uid))
    .first();
  if (!user) return null;
  if (String(user.status || "").toUpperCase() === "SUSPENDED") return null;

  // Jika login dari device tertentu & device sudah di-kick (is_active = 0), tolak token
  if (payload.did) {
    const dev = await env.DB
      .prepare("SELECT is_active FROM enok_devices WHERE user_id = ? AND device_id = ? LIMIT 1")
      .bind(user.id, String(payload.did))
      .first();
    if (dev && Number(dev.is_active) === 0) return null;
  }

  return { user, payload };
}

function getClientIp(req) {
  return String(req?.headers?.["cf-connecting-ip"] || req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
}

function normalizeDateIso(raw) {
  const s = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function makeDedupKey(item) {
  const explicit = String(item.dedupKey || item.dedup_key || "").trim();
  if (explicit) return explicit.slice(0, 160);
  const parts = [
    normalizeDateIso(item.entryDate || item.entry_date),
    String(item.nik || "").replace(/\D/g, ""),
    String(item.patientName || item.patient_name || "").trim().toLowerCase(),
    String(item.vaccineName || item.vaccine_name || "").trim().toLowerCase(),
    String(item.source || "BOT").trim().toUpperCase()
  ];
  return parts.join("|").slice(0, 160);
}

async function handleEnokApi({ env, req, res, urlObj, method, body }) {
  const pathname = urlObj.pathname;

  if (method === "GET" && pathname === "/api/enok/plans") {
    return json(res, 200, { success: true, plans: ENOK_PLANS });
  }

  // POST /api/enok/auth/register
  if (method === "POST" && pathname === "/api/enok/auth/register") {
    const username = String(body.username || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const fullName = String(body.fullName || body.full_name || "").trim();
    const phone = String(body.phone || "").trim();
    const accountType = String(body.accountType || body.account_type || "PERSONAL").toUpperCase() === "INSTANSI"
      ? "INSTANSI"
      : "PERSONAL";
    const institutionName = accountType === "INSTANSI"
      ? String(body.institutionName || body.institution_name || "").trim()
      : "";
    const password = String(body.password || "");

    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
      return json(res, 400, { success: false, error: "Username harus 3–32 karakter (huruf, angka, titik, strip, atau garis bawah)." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json(res, 400, { success: false, error: "Format email tidak valid." });
    }
    if (fullName.length < 2) {
      return json(res, 400, { success: false, error: "Nama lengkap wajib diisi." });
    }
    if (accountType === "INSTANSI" && institutionName.length < 2) {
      return json(res, 400, { success: false, error: "Nama instansi (Puskesmas/RS) wajib diisi." });
    }
    if (password.length < 6) {
      return json(res, 400, { success: false, error: "Password minimal 6 karakter." });
    }

    const exists = await env.DB
      .prepare("SELECT id, username, email FROM enok_users WHERE username = ? OR email = ? LIMIT 1")
      .bind(username, email)
      .first();
    if (exists) {
      const msg = String(exists.email).toLowerCase() === email
        ? "Email sudah terdaftar di ENOK."
        : "Username sudah dipakai. Silakan pilih username lain.";
      return json(res, 409, { success: false, error: msg });
    }

    const pwHash = hashPassword(password);
    const expiresAt = new Date(Date.now() + 14 * 86400 * 1000).toISOString();

    await env.DB
      .prepare(`
        INSERT INTO enok_users
          (username, email, full_name, phone, account_type, institution_name, password_hash, role, plan_code, plan_label, status, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'USER', 'TRIAL', 'Trial / Early Access (14 Hari)', 'ACTIVE', ?)
      `)
      .bind(username, email, fullName, phone, accountType, institutionName, pwHash, expiresAt)
      .run();

    const user = await env.DB
      .prepare("SELECT * FROM enok_users WHERE username = ? LIMIT 1")
      .bind(username)
      .first();

    const token = signJwt({ scope: "enok", uid: user.id, role: user.role, did: "web-dashboard" }, 14 * 86400);
    return json(res, 201, {
      success: true,
      token,
      user: sanitizeUser(user),
      message: "Pendaftaran akun ENOK berhasil."
    });
  }

  // POST /api/enok/auth/login
  if (method === "POST" && pathname === "/api/enok/auth/login") {
    const identifier = String(body.identifier || body.username || body.email || "").trim();
    const password = String(body.password || "");
    const deviceId = String(body.deviceId || body.device_id || req?.headers?.["x-device-id"] || "").trim().slice(0, 100);
    const deviceName = String(body.deviceName || body.device_name || req?.headers?.["x-device-name"] || "Web Browser").trim().slice(0, 120);
    const appVersion = String(body.appVersion || body.app_version || "").trim().slice(0, 40);

    if (!identifier || !password) {
      return json(res, 400, { success: false, error: "Username/email dan password wajib diisi." });
    }

    const user = await env.DB
      .prepare("SELECT * FROM enok_users WHERE username = ? OR email = ? LIMIT 1")
      .bind(identifier, identifier.toLowerCase())
      .first();

    if (!user || !verifyPassword(password, user.password_hash)) {
      return json(res, 401, { success: false, error: "Username/email atau password salah." });
    }
    if (String(user.status || "").toUpperCase() === "SUSPENDED") {
      return json(res, 403, { success: false, error: "Akun ENOK Anda sedang dinonaktifkan." });
    }

    const effectiveDeviceId = deviceId || `web-${user.id}`;
    const ip = getClientIp(req);
    await env.DB
      .prepare(`
        INSERT INTO enok_devices (user_id, device_id, device_name, app_version, ip_address, is_active, last_seen_at)
        VALUES (?, ?, ?, ?, ?, 1, datetime('now'))
        ON CONFLICT(user_id, device_id) DO UPDATE SET
          device_name = excluded.device_name,
          app_version = CASE WHEN excluded.app_version != '' THEN excluded.app_version ELSE enok_devices.app_version END,
          ip_address = excluded.ip_address,
          is_active = 1,
          last_seen_at = datetime('now')
      `)
      .bind(user.id, effectiveDeviceId, deviceName, appVersion, ip)
      .run();

    const token = signJwt(
      { scope: "enok", uid: user.id, role: user.role, did: effectiveDeviceId },
      30 * 86400
    );

    return json(res, 200, {
      success: true,
      token,
      user: sanitizeUser(user)
    });
  }

  // Semua endpoint di bawah ini wajib login ENOK
  const auth = await authenticateEnok(env, req);
  if (!auth) {
    return json(res, 401, { success: false, error: "Sesi ENOK tidak valid atau telah berakhir. Silakan login ulang." });
  }
  const { user, payload } = auth;

  // GET /api/enok/auth/me
  if (method === "GET" && pathname === "/api/enok/auth/me") {
    const today = normalizeDateIso("");
    const stats = await env.DB
      .prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS success_count,
          SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_count,
          SUM(CASE WHEN entry_date = ? THEN 1 ELSE 0 END) AS today_count
        FROM enok_entries
        WHERE user_id = ?
      `)
      .bind(today, user.id)
      .first();

    const devCount = await env.DB
      .prepare("SELECT COUNT(*) AS cnt FROM enok_devices WHERE user_id = ? AND is_active = 1")
      .bind(user.id)
      .first();

    return json(res, 200, {
      success: true,
      user: sanitizeUser(user),
      stats: {
        total: Number(stats?.total || 0),
        success: Number(stats?.success_count || 0),
        failed: Number(stats?.failed_count || 0),
        today: Number(stats?.today_count || 0),
        activeDevices: Number(devCount?.cnt || 0)
      }
    });
  }

  // POST /api/enok/auth/logout
  if (method === "POST" && pathname === "/api/enok/auth/logout") {
    if (payload.did) {
      await env.DB
        .prepare("UPDATE enok_devices SET is_active = 0, last_seen_at = datetime('now') WHERE user_id = ? AND device_id = ?")
        .bind(user.id, String(payload.did))
        .run();
    }
    return json(res, 200, { success: true });
  }

  // POST /api/enok/auth/change-password
  if (method === "POST" && pathname === "/api/enok/auth/change-password") {
    const oldPassword = String(body.oldPassword || body.old_password || "");
    const newPassword = String(body.newPassword || body.new_password || "");
    if (!verifyPassword(oldPassword, user.password_hash)) {
      return json(res, 400, { success: false, error: "Password lama tidak sesuai." });
    }
    if (newPassword.length < 6) {
      return json(res, 400, { success: false, error: "Password baru minimal 6 karakter." });
    }
    const nextHash = hashPassword(newPassword);
    await env.DB
      .prepare("UPDATE enok_users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(nextHash, user.id)
      .run();
    return json(res, 200, { success: true, message: "Password berhasil diperbarui." });
  }

  // POST /api/enok/entries/sync & /api/enok/entries/sync-batch
  if (method === "POST" && (pathname === "/api/enok/entries/sync" || pathname === "/api/enok/entries/sync-batch")) {
    const items = Array.isArray(body.entries)
      ? body.entries
      : [body];
    if (items.length === 0) {
      return json(res, 400, { success: false, error: "Tidak ada data entry untuk direkam." });
    }
    if (items.length > 200) {
      return json(res, 400, { success: false, error: "Maksimal 200 data per pengiriman." });
    }

    let inserted = 0;
    let updated = 0;
    for (const raw of items) {
      const entryDate = normalizeDateIso(raw.entryDate || raw.entry_date);
      const source = String(raw.source || "BOT").trim().toUpperCase().slice(0, 20) || "BOT";
      const patientName = String(raw.patientName || raw.patient_name || "").trim().slice(0, 140);
      const nik = String(raw.nik || "").replace(/\D/g, "").slice(0, 20);
      const dob = String(raw.dob || "").trim().slice(0, 20);
      const posName = String(raw.posName || raw.pos_name || "").trim().slice(0, 140);
      const vaccineName = String(raw.vaccineName || raw.vaccine_name || "").trim().slice(0, 140);
      const batchNo = String(raw.batchNo || raw.batch_no || "").trim().slice(0, 40);
      const rawStatus = String(raw.status || "SUCCESS").trim().toUpperCase();
      const status = rawStatus === "FAILED" || rawStatus === "ERROR" ? "FAILED" : (rawStatus === "DRY_RUN" ? "DRY_RUN" : "SUCCESS");
      const message = String(raw.message || "").trim().slice(0, 300);

      if (!patientName && !nik) continue;
      const dedupKey = makeDedupKey({ dedupKey: raw.dedupKey || raw.dedup_key, entryDate, nik, patientName, vaccineName, source });

      const existing = await env.DB
        .prepare("SELECT id FROM enok_entries WHERE user_id = ? AND dedup_key = ? LIMIT 1")
        .bind(user.id, dedupKey)
        .first();

      if (existing) {
        await env.DB
          .prepare(`
            UPDATE enok_entries
            SET entry_date = ?, source = ?, patient_name = ?, nik = ?, dob = ?, pos_name = ?,
                vaccine_name = ?, batch_no = ?, status = ?, message = ?, updated_at = datetime('now')
            WHERE id = ? AND user_id = ?
          `)
          .bind(entryDate, source, patientName, nik, dob, posName, vaccineName, batchNo, status, message, existing.id, user.id)
          .run();
        updated++;
      } else {
        await env.DB
          .prepare(`
            INSERT INTO enok_entries
              (user_id, dedup_key, entry_date, source, patient_name, nik, dob, pos_name, vaccine_name, batch_no, status, message)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .bind(user.id, dedupKey, entryDate, source, patientName, nik, dob, posName, vaccineName, batchNo, status, message)
          .run();
        inserted++;
      }
    }

    return json(res, 200, { success: true, inserted, updated, totalProcessed: inserted + updated });
  }

  // GET /api/enok/entries
  if (method === "GET" && pathname === "/api/enok/entries") {
    const q = String(urlObj.searchParams.get("q") || "").trim().toLowerCase();
    const status = String(urlObj.searchParams.get("status") || "").trim().toUpperCase();
    const dateFrom = String(urlObj.searchParams.get("from") || "").trim();
    const dateTo = String(urlObj.searchParams.get("to") || "").trim();
    const limit = Math.min(Math.max(Number(urlObj.searchParams.get("limit")) || 50, 1), 200);
    const offset = Math.max(Number(urlObj.searchParams.get("offset")) || 0, 0);

    const where = ["user_id = ?"];
    const binds = [user.id];

    if (status && (status === "SUCCESS" || status === "FAILED" || status === "DRY_RUN")) {
      where.push("status = ?");
      binds.push(status);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
      where.push("entry_date >= ?");
      binds.push(dateFrom);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
      where.push("entry_date <= ?");
      binds.push(dateTo);
    }
    if (q) {
      where.push("(LOWER(patient_name) LIKE ? OR nik LIKE ? OR LOWER(vaccine_name) LIKE ? OR LOWER(pos_name) LIKE ?)");
      const like = `%${q}%`;
      binds.push(like, like, like, like);
    }

    const whereSql = where.join(" AND ");
    const countRow = await env.DB
      .prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN status='SUCCESS' THEN 1 ELSE 0 END) AS success_cnt, SUM(CASE WHEN status='FAILED' THEN 1 ELSE 0 END) AS failed_cnt FROM enok_entries WHERE ${whereSql}`)
      .bind(...binds)
      .first();

    const rowsRes = await env.DB
      .prepare(`
        SELECT id, entry_date, source, patient_name, nik, dob, pos_name, vaccine_name, batch_no, status, message, created_at, updated_at
        FROM enok_entries
        WHERE ${whereSql}
        ORDER BY entry_date DESC, id DESC
        LIMIT ? OFFSET ?
      `)
      .bind(...binds, limit, offset)
      .all();

    return json(res, 200, {
      success: true,
      summary: {
        total: Number(countRow?.total || 0),
        success: Number(countRow?.success_cnt || 0),
        failed: Number(countRow?.failed_cnt || 0)
      },
      entries: (rowsRes?.results || []).map((r) => ({
        id: r.id,
        entryDate: r.entry_date,
        source: r.source,
        patientName: r.patient_name,
        nik: r.nik || "",
        dob: r.dob || "",
        posName: r.pos_name || "",
        vaccineName: r.vaccine_name || "",
        batchNo: r.batch_no || "",
        status: r.status,
        message: r.message || "",
        createdAt: r.created_at,
        updatedAt: r.updated_at
      }))
    });
  }

  // DELETE /api/enok/entries
  if (method === "DELETE" && pathname === "/api/enok/entries") {
    const id = Number(urlObj.searchParams.get("id") || body.id || 0);
    if (!id) {
      return json(res, 400, { success: false, error: "ID entry wajib diisi." });
    }
    await env.DB
      .prepare("DELETE FROM enok_entries WHERE id = ? AND user_id = ?")
      .bind(id, user.id)
      .run();
    return json(res, 200, { success: true });
  }

  // GET /api/enok/devices
  if (method === "GET" && pathname === "/api/enok/devices") {
    const rows = await env.DB
      .prepare(`
        SELECT id, device_id, device_name, app_version, ip_address, is_active, last_seen_at, created_at
        FROM enok_devices
        WHERE user_id = ?
        ORDER BY is_active DESC, last_seen_at DESC
        LIMIT 30
      `)
      .bind(user.id)
      .all();

    return json(res, 200, {
      success: true,
      currentDeviceId: payload.did || "",
      devices: (rows?.results || []).map((d) => ({
        id: d.id,
        deviceId: d.device_id,
        deviceName: d.device_name,
        appVersion: d.app_version || "",
        ipAddress: d.ip_address || "",
        isActive: Number(d.is_active) === 1,
        lastSeenAt: d.last_seen_at,
        createdAt: d.created_at
      }))
    });
  }

  // POST /api/enok/devices/kick
  if (method === "POST" && pathname === "/api/enok/devices/kick") {
    const deviceId = String(body.deviceId || body.device_id || "").trim();
    if (!deviceId) {
      return json(res, 400, { success: false, error: "deviceId wajib diisi." });
    }
    await env.DB
      .prepare("UPDATE enok_devices SET is_active = 0, last_seen_at = datetime('now') WHERE user_id = ? AND device_id = ?")
      .bind(user.id, deviceId)
      .run();
    return json(res, 200, { success: true, message: "Perangkat berhasil diputus." });
  }

  return json(res, 404, { success: false, error: "Endpoint ENOK tidak ditemukan." });
}

module.exports = { handleEnokApi };
