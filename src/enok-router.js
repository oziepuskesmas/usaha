const securityPkg = require("./security.js");
const accessCtrlPkg = require("./access-controls.js");
const { hashPassword, verifyPassword, signJwt, verifyJwt, parseCookies, SESSION_COOKIE_NAME } = securityPkg;
const { getAppAccess, getAllAppAccess, setAppAccess } = accessCtrlPkg;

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
    avatarId: row.avatar_id || "default",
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

const enokRateMap = new Map();
function checkEnokRateLimit(key, maxAttempts = 15, windowMs = 5 * 60 * 1000) {
  const now = Date.now();
  const entry = enokRateMap.get(key);
  if (!entry || now > entry.resetAt) {
    enokRateMap.set(key, { count: 1, resetAt: now + windowMs });
    if (enokRateMap.size > 5000) {
      for (const [k, v] of enokRateMap.entries()) {
        if (now > v.resetAt) enokRateMap.delete(k);
      }
    }
    return true;
  }
  if (entry.count >= maxAttempts) return false;
  entry.count += 1;
  return true;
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

async function verifySuperadminAccess(env, req) {
  let token = getBearerToken(req);
  if (!token) {
    const cookies = parseCookies(req?.headers?.cookie || "");
    token = String(cookies[SESSION_COOKIE_NAME] || "").trim();
  }
  if (!token) return null;
  const decoded = verifyJwt(token);
  if (!decoded) return null;

  // Token ENCO superadmin (userId) atau token ENOK superadmin (scope=enok & role=SUPERADMIN/ADMIN)
  if (decoded.userId) {
    const saasUser = await env.DB
      .prepare("SELECT id, email, full_name, role, is_active FROM users WHERE id = ? AND is_active = 1 LIMIT 1")
      .bind(String(decoded.userId))
      .first();
    if (saasUser && ["SUPERADMIN", "ADMIN"].includes(String(saasUser.role || "").toUpperCase())) {
      return saasUser;
    }
  }
  if (decoded.scope === "enok" && decoded.uid && ["SUPERADMIN", "ADMIN"].includes(String(decoded.role || "").toUpperCase())) {
    const enokUser = await env.DB
      .prepare("SELECT id, email, full_name, role FROM enok_users WHERE id = ? LIMIT 1")
      .bind(Number(decoded.uid))
      .first();
    if (enokUser && ["SUPERADMIN", "ADMIN"].includes(String(enokUser.role || "").toUpperCase())) {
      return enokUser;
    }
  }
  return null;
}

function escapeTgHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function handleEnokApi({ env, req, res, urlObj, method, body, telegramConfig = {} }) {
  const pathname = urlObj.pathname;

  // Endpoint publik ringan untuk menampilkan status buka/tutup pendaftaran & login di UI
  if (method === "GET" && pathname === "/api/enok/access-status") {
    const controls = await getAllAppAccess(env.DB);
    return json(res, 200, { success: true, controls });
  }

  // ---- Admin / Superadmin Control Endpoints (/api/enok/admin/*) ----
  if (pathname.startsWith("/api/enok/admin/")) {
    const admin = await verifySuperadminAccess(env, req);
    if (!admin) {
      return json(res, 403, { success: false, error: "Akses khusus Superadmin / Admin." });
    }

    if (method === "GET" && pathname === "/api/enok/admin/access-controls") {
      const controls = await getAllAppAccess(env.DB);
      return json(res, 200, { success: true, controls });
    }

    if (method === "POST" && pathname === "/api/enok/admin/access-controls") {
      const appKey = String(body.appKey || body.app_key || "").toLowerCase();
      if (appKey !== "enco" && appKey !== "enok") {
        return json(res, 400, { success: false, error: "appKey harus 'enco' atau 'enok'." });
      }
      const updated = await setAppAccess(env.DB, appKey, {
        allowRegister: body.allowRegister,
        allowLogin: body.allowLogin,
        noticeMessage: body.noticeMessage
      });
      const controls = await getAllAppAccess(env.DB);
      return json(res, 200, { success: true, updated, controls, message: `Kontrol akses ${appKey.toUpperCase()} berhasil disimpan.` });
    }

    // ---- Unified Global Multi-App Admin Endpoints (ENCO + ENOK) ----
    if (method === "GET" && pathname === "/api/enok/admin/global/orders") {
      const rows = await env.DB
        .prepare(`
          SELECT o.*, u.username, u.email, u.full_name, u.institution_name
          FROM enok_orders o
          LEFT JOIN enok_users u ON u.id = o.user_id
          ORDER BY o.created_at DESC
          LIMIT 200
        `)
        .all();
      return json(res, 200, {
        success: true,
        orders: (rows?.results || []).map((o) => ({
          id: o.id,
          appScope: "ENOK",
          userId: o.user_id,
          accountLabel: o.institution_name || o.full_name || o.username || "-",
          email: o.email || "",
          packageCode: o.package_code,
          planLabel: o.plan_label,
          durationDays: Number(o.duration_days || 0),
          amount: Number(o.amount || 0),
          status: o.status,
          paymentMethod: o.payment_method || "MANUAL",
          createdAt: o.created_at,
          paidAt: o.paid_at || null
        }))
      });
    }

    if (method === "POST" && pathname.startsWith("/api/enok/admin/global/orders/") && pathname.endsWith("/approve")) {
      const orderId = pathname.slice("/api/enok/admin/global/orders/".length, -"/approve".length);
      const ord = await env.DB.prepare("SELECT * FROM enok_orders WHERE id = ? LIMIT 1").bind(orderId).first();
      if (!ord) return json(res, 404, { success: false, error: "Order ENOK tidak ditemukan." });
      if (ord.status !== "PAID") {
        await env.DB.prepare("UPDATE enok_orders SET status = 'PAID', paid_at = datetime('now') WHERE id = ?").bind(orderId).run();
        const usr = await env.DB.prepare("SELECT * FROM enok_users WHERE id = ? LIMIT 1").bind(ord.user_id).first();
        if (usr) {
          const baseMs = usr.expires_at && Date.parse(usr.expires_at) > Date.now() ? Date.parse(usr.expires_at) : Date.now();
          const nextExp = new Date(baseMs + Number(ord.duration_days || 30) * 86400 * 1000).toISOString();
          await env.DB.prepare("UPDATE enok_users SET status = 'ACTIVE', plan_code = ?, plan_label = ?, expires_at = ?, updated_at = datetime('now') WHERE id = ?")
            .bind(ord.package_code || "PRO_30D", ord.plan_label || "ENOK Pro", nextExp, usr.id).run();
        }
      }
      return json(res, 200, { success: true, message: "Order ENOK disetujui dan masa aktif ditambahkan." });
    }

    if (method === "POST" && pathname.startsWith("/api/enok/admin/global/orders/") && pathname.endsWith("/reject")) {
      const orderId = pathname.slice("/api/enok/admin/global/orders/".length, -"/reject".length);
      await env.DB.prepare("UPDATE enok_orders SET status = 'REJECTED' WHERE id = ?").bind(orderId).run();
      return json(res, 200, { success: true, message: "Order ENOK ditolak." });
    }

    if (method === "GET" && pathname === "/api/enok/admin/global/revenue") {
      const stats = await env.DB
        .prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total FROM enok_orders WHERE status = 'PAID'")
        .first();
      return json(res, 200, {
        success: true,
        revenue: {
          paidCount: Number(stats?.cnt || 0),
          totalAmount: Number(stats?.total || 0)
        }
      });
    }

    if (method === "POST" && pathname === "/api/enok/admin/global/bans/scope") {
      const banId = String(body.id || "").trim();
      const appScope = ["ENCO", "ENOK", "ALL"].includes(String(body.appScope || "").toUpperCase())
        ? String(body.appScope).toUpperCase()
        : "ENCO";
      if (!banId) return json(res, 400, { success: false, error: "ID ban wajib diisi." });
      await env.DB.prepare("UPDATE bans SET app_scope = ?, updated_at = datetime('now') WHERE id = ?").bind(appScope, banId).run();
      return json(res, 200, { success: true, appScope });
    }

    if (method === "GET" && pathname === "/api/enok/admin/global/bans") {
      const rows = await env.DB.prepare("SELECT * FROM bans ORDER BY created_at DESC LIMIT 200").all();
      return json(res, 200, { success: true, bans: rows?.results || [] });
    }

    if (method === "POST" && pathname === "/api/enok/admin/global/bans") {
      const banType = String(body.banType || "ACCOUNT").toUpperCase();
      const banValue = String(body.banValue || "").trim();
      const reason = String(body.reason || "").trim().slice(0, 240);
      const appScope = ["ENCO", "ENOK", "ALL"].includes(String(body.appScope || "").toUpperCase())
        ? String(body.appScope).toUpperCase()
        : "ALL";
      if (!banValue) return json(res, 400, { success: false, error: "Nilai blokir wajib diisi." });
      const id = "ban_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
      const nowIso = new Date().toISOString();
      await env.DB
        .prepare(`
          INSERT INTO bans (id, ban_type, ban_value, tenant_id, reason, is_active, created_by, created_at, updated_at, app_scope)
          VALUES (?, ?, ?, NULL, ?, 1, ?, ?, ?, ?)
          ON CONFLICT(ban_type, ban_value) DO UPDATE SET
            reason = excluded.reason,
            is_active = 1,
            app_scope = excluded.app_scope,
            updated_at = excluded.updated_at
        `)
        .bind(id, banType, banValue, reason, admin.email || "superadmin", nowIso, nowIso, appScope)
        .run();
      return json(res, 201, { success: true, message: `Blokir ${banType} (${appScope}) berhasil disimpan.` });
    }

    if (method === "GET" && pathname === "/api/enok/admin/global/redeem") {
      const rows = await env.DB.prepare("SELECT * FROM redeem_codes ORDER BY created_at DESC LIMIT 200").all();
      return json(res, 200, { success: true, codes: rows?.results || [] });
    }

    if (method === "POST" && pathname === "/api/enok/admin/global/redeem/scope") {
      const id = String(body.id || "").trim();
      const appScope = ["ENCO", "ENOK", "ALL"].includes(String(body.appScope || "").toUpperCase())
        ? String(body.appScope).toUpperCase()
        : "ALL";
      if (!id) return json(res, 400, { success: false, error: "ID kode wajib diisi." });
      await env.DB.prepare("UPDATE redeem_codes SET app_scope = ? WHERE id = ?").bind(appScope, id).run();
      return json(res, 200, { success: true, appScope });
    }

    if (method === "GET" && pathname === "/api/enok/admin/global/announcements") {
      const rows = await env.DB.prepare("SELECT * FROM announcements ORDER BY created_at DESC LIMIT 100").all();
      return json(res, 200, { success: true, announcements: rows?.results || [] });
    }

    if (method === "POST" && pathname === "/api/enok/admin/global/announcements") {
      const title = String(body.title || "").trim().slice(0, 160);
      const message = String(body.message || "").trim().slice(0, 1000);
      const level = String(body.level || "info").toLowerCase();
      const appScope = ["ENCO", "ENOK", "ALL"].includes(String(body.appScope || "").toUpperCase())
        ? String(body.appScope).toUpperCase()
        : "ALL";
      if (!title || !message) return json(res, 400, { success: false, error: "Judul dan isi pengumuman wajib diisi." });
      const id = "ann_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
      const nowIso = new Date().toISOString();
      await env.DB
        .prepare("INSERT INTO announcements (id, title, message, level, is_active, created_at, target_type, app_scope) VALUES (?, ?, ?, ?, 1, ?, 'GLOBAL', ?)")
        .bind(id, title, message, level, nowIso, appScope)
        .run();
      return json(res, 201, { success: true, message: `Pengumuman (${appScope}) berhasil dipublikasikan.` });
    }

    // Unified Global Account Management (GLOBAL Superadmin/Admin + ENCO + ENOK)
    if (method === "GET" && pathname === "/api/enok/admin/global/accounts") {
      const q = String(urlObj.searchParams.get("q") || "").trim().toLowerCase();
      const scopeFilter = String(urlObj.searchParams.get("scope") || "ALL").toUpperCase();
      const nowMs = Date.now();
      const onlineCutoffMs = 3 * 60 * 1000;

      const encoRes = await env.DB
        .prepare(`
          SELECT u.id, u.email, u.full_name, u.role, u.is_active, u.created_at,
                 t.id AS tenant_id, t.name AS tenant_name, t.faskes_code, t.plan, t.status AS tenant_status, t.expires_at,
                 (SELECT COUNT(*) FROM devices d WHERE d.tenant_id = t.id AND d.is_active = 1) AS active_devices,
                 (SELECT MAX(d.last_seen_at) FROM devices d WHERE d.tenant_id = t.id AND d.is_active = 1) AS last_seen_at,
                 (SELECT d.ip_address FROM devices d WHERE d.tenant_id = t.id AND d.is_active = 1 ORDER BY d.last_seen_at DESC LIMIT 1) AS last_ip,
                 (SELECT d.device_name FROM devices d WHERE d.tenant_id = t.id AND d.is_active = 1 ORDER BY d.last_seen_at DESC LIMIT 1) AS last_device_name,
                 (SELECT COALESCE(SUM(s.total_count), 0) FROM entry_daily_summary s WHERE s.tenant_id = t.id) AS total_entries
          FROM users u
          LEFT JOIN tenants t ON t.id = u.tenant_id
          ORDER BY u.created_at DESC
          LIMIT 300
        `)
        .all();

      const enokRes = await env.DB
        .prepare(`
          SELECT u.id, u.username, u.email, u.full_name, u.institution_name, u.role, u.status, u.plan_label, u.expires_at, u.created_at,
                 (SELECT COUNT(*) FROM enok_devices d WHERE d.user_id = u.id AND d.is_active = 1) AS active_devices,
                 (SELECT MAX(d.last_seen_at) FROM enok_devices d WHERE d.user_id = u.id AND d.is_active = 1) AS last_seen_at,
                 (SELECT d.ip_address FROM enok_devices d WHERE d.user_id = u.id AND d.is_active = 1 ORDER BY d.last_seen_at DESC LIMIT 1) AS last_ip,
                 (SELECT d.device_name FROM enok_devices d WHERE d.user_id = u.id AND d.is_active = 1 ORDER BY d.last_seen_at DESC LIMIT 1) AS last_device_name,
                 (SELECT COUNT(*) FROM enok_entries e WHERE e.user_id = u.id) AS total_entries
          FROM enok_users u
          ORDER BY u.id DESC
          LIMIT 300
        `)
        .all();

      const parseSeenMs = (raw) => {
        if (!raw) return 0;
        const s = String(raw).includes("T") ? String(raw) : String(raw).replace(" ", "T") + "Z";
        const ms = Date.parse(s);
        return Number.isFinite(ms) ? ms : 0;
      };

      const allAccounts = [];
      let countGlobal = 0;
      let countEnco = 0;
      let countEnok = 0;
      let countOnline = 0;

      for (const u of (encoRes?.results || [])) {
        const rUpper = String(u.role || "").toUpperCase();
        const isGlobal = rUpper === "SUPERADMIN" || rUpper === "ADMIN";
        const normalizedRole = isGlobal ? "SUPERADMIN" : (rUpper === "ENOK" ? "ENOK" : "ENCO");
        const appScope = isGlobal ? "GLOBAL" : (normalizedRole === "ENOK" ? "ENOK" : "ENCO");
        if (isGlobal) countGlobal++;
        else if (normalizedRole === "ENOK") countEnok++;
        else countEnco++;
        const seenMs = parseSeenMs(u.last_seen_at);
        const isOnline = seenMs > 0 && (nowMs - seenMs) <= onlineCutoffMs;
        if (isOnline) countOnline++;
        const isExpired = Boolean(u.expires_at && Date.parse(u.expires_at) <= nowMs);
        const rawStatus = Number(u.is_active) === 1 ? (u.tenant_status || "ACTIVE") : "SUSPENDED";
        const effStatus = rawStatus !== "ACTIVE" ? "SUSPENDED" : (isExpired ? "EXPIRED" : "ACTIVE");
        allAccounts.push({
          source: "ENCO_USERS",
          id: String(u.id),
          tenantId: u.tenant_id || "",
          faskesCode: u.faskes_code || "",
          appScope,
          displayName: u.tenant_name || u.full_name || u.email,
          fullName: u.full_name || "",
          username: "",
          email: u.email || "",
          role: normalizedRole,
          status: effStatus,
          planLabel: isGlobal ? "All-Access" : (u.plan || "TRIAL"),
          expiresAt: u.expires_at || null,
          activeDevices: Number(u.active_devices || 0),
          totalEntries: Number(u.total_entries || 0),
          isOnline,
          lastIp: u.last_ip || "",
          lastDeviceName: u.last_device_name || "",
          createdAt: u.created_at || null
        });
      }

      for (const e of (enokRes?.results || [])) {
        const rUpper = String(e.role || "").toUpperCase();
        const isGlobal = rUpper === "SUPERADMIN" || rUpper === "ADMIN";
        const normalizedRole = isGlobal ? "SUPERADMIN" : (rUpper === "ENCO" ? "ENCO" : "ENOK");
        const appScope = isGlobal ? "GLOBAL" : (normalizedRole === "ENCO" ? "ENCO" : "ENOK");
        if (isGlobal) countGlobal++;
        else if (normalizedRole === "ENCO") countEnco++;
        else countEnok++;
        const seenMs = parseSeenMs(e.last_seen_at);
        const isOnline = seenMs > 0 && (nowMs - seenMs) <= onlineCutoffMs;
        if (isOnline) countOnline++;
        const isExpired = Boolean(e.expires_at && Date.parse(e.expires_at) <= nowMs);
        const rawStatus = String(e.status || "ACTIVE").toUpperCase();
        const effStatus = rawStatus !== "ACTIVE" ? "SUSPENDED" : (isExpired ? "EXPIRED" : "ACTIVE");
        allAccounts.push({
          source: "ENOK_USERS",
          id: String(e.id),
          tenantId: "",
          faskesCode: "",
          appScope,
          displayName: e.institution_name || e.full_name || e.username,
          fullName: e.full_name || "",
          username: e.username || "",
          email: e.email || "",
          role: normalizedRole,
          status: effStatus,
          planLabel: isGlobal ? "All-Access" : (e.plan_label || "Trial"),
          expiresAt: e.expires_at || null,
          activeDevices: Number(e.active_devices || 0),
          totalEntries: Number(e.total_entries || 0),
          isOnline,
          lastIp: e.last_ip || "",
          lastDeviceName: e.last_device_name || "",
          createdAt: e.created_at || null
        });
      }

      const filtered = allAccounts.filter((a) => {
        if (scopeFilter !== "ALL" && a.appScope !== scopeFilter) return false;
        if (!q) return true;
        return (
          a.displayName.toLowerCase().includes(q) ||
          a.fullName.toLowerCase().includes(q) ||
          a.username.toLowerCase().includes(q) ||
          a.email.toLowerCase().includes(q) ||
          a.faskesCode.toLowerCase().includes(q) ||
          a.lastIp.toLowerCase().includes(q) ||
          a.role.toLowerCase().includes(q)
        );
      });

      return json(res, 200, {
        success: true,
        summary: {
          total: allAccounts.length,
          global: countGlobal,
          enco: countEnco,
          enok: countEnok,
          online: countOnline
        },
        accounts: filtered
      });
    }

    if (method === "POST" && pathname === "/api/enok/admin/global/accounts/extend") {
      const source = String(body.source || "").toUpperCase();
      const id = String(body.id || "").trim();
      const tenantId = String(body.tenantId || "").trim();
      const days = Math.min(Math.max(Number(body.days || 30), 1), 3650);
      if (!id) return json(res, 400, { success: false, error: "ID akun wajib diisi." });

      if (source === "ENCO_USERS") {
        let tid = tenantId;
        if (!tid) {
          const u = await env.DB.prepare("SELECT tenant_id FROM users WHERE id = ? LIMIT 1").bind(id).first();
          tid = u?.tenant_id || "";
        }
        if (!tid) return json(res, 404, { success: false, error: "Tenant ENCO tidak ditemukan." });
        const t = await env.DB.prepare("SELECT expires_at FROM tenants WHERE id = ? LIMIT 1").bind(tid).first();
        const baseMs = t?.expires_at && Date.parse(t.expires_at) > Date.now() ? Date.parse(t.expires_at) : Date.now();
        const nextExp = new Date(baseMs + days * 86400 * 1000).toISOString();
        await env.DB.prepare("UPDATE tenants SET status = 'ACTIVE', expires_at = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(nextExp, tid).run();
        await env.DB.prepare("UPDATE users SET is_active = 1 WHERE id = ?").bind(id).run();
        return json(res, 200, { success: true, expiresAt: nextExp, message: `Masa aktif ENCO ditambah +${days} hari.` });
      }
      if (source === "ENOK_USERS") {
        const eu = await env.DB.prepare("SELECT expires_at FROM enok_users WHERE id = ? LIMIT 1").bind(Number(id)).first();
        if (!eu) return json(res, 404, { success: false, error: "Akun ENOK tidak ditemukan." });
        const baseMs = eu.expires_at && Date.parse(eu.expires_at) > Date.now() ? Date.parse(eu.expires_at) : Date.now();
        const nextExp = new Date(baseMs + days * 86400 * 1000).toISOString();
        await env.DB.prepare("UPDATE enok_users SET status = 'ACTIVE', expires_at = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(nextExp, Number(id)).run();
        return json(res, 200, { success: true, expiresAt: nextExp, message: `Masa aktif ENOK ditambah +${days} hari.` });
      }
      return json(res, 400, { success: false, error: "Sumber akun tidak valid." });
    }

    if (method === "DELETE" && pathname === "/api/enok/admin/global/accounts") {
      const source = String(urlObj.searchParams.get("source") || body.source || "").toUpperCase();
      const id = String(urlObj.searchParams.get("id") || body.id || "").trim();
      const tenantId = String(urlObj.searchParams.get("tenantId") || body.tenantId || "").trim();
      if (!id) return json(res, 400, { success: false, error: "ID akun wajib diisi." });

      if (source === "ENCO_USERS") {
        if (id === String(admin.id)) {
          return json(res, 400, { success: false, error: "Tidak bisa menghapus akun Anda sendiri." });
        }
        if (tenantId) {
          await env.DB.prepare("DELETE FROM tenants WHERE id = ?").bind(tenantId).run();
        } else {
          await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run();
        }
        return json(res, 200, { success: true, message: "Akun ENCO berhasil dihapus." });
      }
      if (source === "ENOK_USERS") {
        await env.DB.prepare("DELETE FROM enok_users WHERE id = ?").bind(Number(id)).run();
        return json(res, 200, { success: true, message: "Akun ENOK berhasil dihapus." });
      }
      return json(res, 400, { success: false, error: "Sumber akun tidak valid." });
    }

    if (method === "POST" && pathname === "/api/enok/admin/global/accounts/status") {
      const source = String(body.source || "").toUpperCase();
      const id = String(body.id || "").trim();
      const nextStatus = String(body.status || "ACTIVE").toUpperCase() === "SUSPENDED" ? "SUSPENDED" : "ACTIVE";
      if (!id) return json(res, 400, { success: false, error: "ID akun wajib diisi." });

      if (source === "ENCO_USERS") {
        if (id === String(admin.id) && nextStatus === "SUSPENDED") {
          return json(res, 400, { success: false, error: "Tidak bisa menonaktifkan akun Anda sendiri." });
        }
        const activeFlag = nextStatus === "ACTIVE" ? 1 : 0;
        await env.DB.prepare("UPDATE users SET is_active = ? WHERE id = ?").bind(activeFlag, id).run();
        return json(res, 200, { success: true, message: `Status akun diperbarui menjadi ${nextStatus}.` });
      }
      if (source === "ENOK_USERS") {
        await env.DB.prepare("UPDATE enok_users SET status = ?, updated_at = datetime('now') WHERE id = ?").bind(nextStatus, Number(id)).run();
        return json(res, 200, { success: true, message: `Status akun ENOK diperbarui menjadi ${nextStatus}.` });
      }
      return json(res, 400, { success: false, error: "Sumber akun tidak valid." });
    }

    if (method === "POST" && pathname === "/api/enok/admin/global/accounts/reset-password") {
      const source = String(body.source || "").toUpperCase();
      const id = String(body.id || "").trim();
      const newPassword = String(body.newPassword || "");
      if (!id || newPassword.length < 6) {
        return json(res, 400, { success: false, error: "Password baru minimal 6 karakter." });
      }
      const nextHash = hashPassword(newPassword);
      if (source === "ENCO_USERS") {
        await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(nextHash, id).run();
        return json(res, 200, { success: true, message: "Password akun ENCO/Global berhasil direset." });
      }
      if (source === "ENOK_USERS") {
        await env.DB.prepare("UPDATE enok_users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").bind(nextHash, Number(id)).run();
        return json(res, 200, { success: true, message: "Password akun ENOK berhasil direset." });
      }
      return json(res, 400, { success: false, error: "Sumber akun tidak valid." });
    }

    if (method === "POST" && pathname === "/api/enok/admin/global/accounts/role") {
      const source = String(body.source || "").toUpperCase();
      const id = String(body.id || "").trim();
      const nextRole = String(body.role || "ENCO").toUpperCase();
      const allowedRoles = ["SUPERADMIN", "ENCO", "ENOK"];
      if (!id || !allowedRoles.includes(nextRole)) {
        return json(res, 400, { success: false, error: "Role harus SUPERADMIN, ENCO, atau ENOK." });
      }
      if (source === "ENCO_USERS") {
        if (id === String(admin.id) && nextRole !== "SUPERADMIN") {
          return json(res, 400, { success: false, error: "Tidak bisa menurunkan role akun Anda sendiri." });
        }
        await env.DB.prepare("UPDATE users SET role = ? WHERE id = ?").bind(nextRole, id).run();
        return json(res, 200, { success: true, message: `Role akun diperbarui menjadi ${nextRole}.` });
      }
      if (source === "ENOK_USERS") {
        await env.DB.prepare("UPDATE enok_users SET role = ?, updated_at = datetime('now') WHERE id = ?").bind(nextRole, Number(id)).run();
        return json(res, 200, { success: true, message: `Role akun ENOK diperbarui menjadi ${nextRole}.` });
      }
      return json(res, 400, { success: false, error: "Sumber akun tidak valid." });
    }

    if (method === "GET" && pathname === "/api/enok/admin/overview") {
      const today = normalizeDateIso("");
      const uStats = await env.DB
        .prepare(`
          SELECT
            COUNT(*) AS total_users,
            SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active_users,
            SUM(CASE WHEN status = 'SUSPENDED' THEN 1 ELSE 0 END) AS suspended_users
          FROM enok_users
        `)
        .first();
      const eStats = await env.DB
        .prepare(`
          SELECT
            COUNT(*) AS total_entries,
            SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS success_entries,
            SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed_entries,
            SUM(CASE WHEN entry_date = ? THEN 1 ELSE 0 END) AS today_entries
          FROM enok_entries
        `)
        .bind(today)
        .first();
      const dStats = await env.DB
        .prepare("SELECT COUNT(*) AS active_devices FROM enok_devices WHERE is_active = 1")
        .first();

      return json(res, 200, {
        success: true,
        overview: {
          totalUsers: Number(uStats?.total_users || 0),
          activeUsers: Number(uStats?.active_users || 0),
          suspendedUsers: Number(uStats?.suspended_users || 0),
          totalEntries: Number(eStats?.total_entries || 0),
          successEntries: Number(eStats?.success_entries || 0),
          failedEntries: Number(eStats?.failed_entries || 0),
          todayEntries: Number(eStats?.today_entries || 0),
          activeDevices: Number(dStats?.active_devices || 0)
        }
      });
    }

    if (method === "GET" && pathname === "/api/enok/admin/users") {
      const q = String(urlObj.searchParams.get("q") || "").trim().toLowerCase();
      const where = [];
      const binds = [];
      if (q) {
        where.push("(LOWER(u.username) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(u.full_name) LIKE ? OR LOWER(u.institution_name) LIKE ?)");
        const like = `%${q}%`;
        binds.push(like, like, like, like);
      }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const rows = await env.DB
        .prepare(`
          SELECT
            u.*,
            (SELECT COUNT(*) FROM enok_entries e WHERE e.user_id = u.id) AS total_entries,
            (SELECT COUNT(*) FROM enok_entries e WHERE e.user_id = u.id AND e.status = 'SUCCESS') AS success_entries,
            (SELECT COUNT(*) FROM enok_devices d WHERE d.user_id = u.id AND d.is_active = 1) AS active_devices
          FROM enok_users u
          ${whereSql}
          ORDER BY u.id DESC
          LIMIT 200
        `)
        .bind(...binds)
        .all();

      return json(res, 200, {
        success: true,
        users: (rows?.results || []).map((r) => ({
          ...sanitizeUser(r),
          totalEntries: Number(r.total_entries || 0),
          successEntries: Number(r.success_entries || 0),
          activeDevices: Number(r.active_devices || 0)
        }))
      });
    }

    if (method === "POST" && pathname.startsWith("/api/enok/admin/users/") && pathname.endsWith("/update")) {
      const idPart = pathname.slice("/api/enok/admin/users/".length, -"/update".length);
      const targetId = Number(idPart);
      if (!targetId) return json(res, 400, { success: false, error: "ID user tidak valid." });

      const existing = await env.DB.prepare("SELECT * FROM enok_users WHERE id = ? LIMIT 1").bind(targetId).first();
      if (!existing) return json(res, 404, { success: false, error: "Akun ENOK tidak ditemukan." });

      const nextStatus = body.status ? String(body.status).toUpperCase() : existing.status;
      const nextPlanCode = body.planCode ? String(body.planCode).trim() : existing.plan_code;
      const nextPlanLabel = body.planLabel ? String(body.planLabel).trim() : existing.plan_label;
      let nextExpires = existing.expires_at;

      if (body.addDays && Number(body.addDays) !== 0) {
        const baseMs = existing.expires_at && Date.parse(existing.expires_at) > Date.now()
          ? Date.parse(existing.expires_at)
          : Date.now();
        nextExpires = new Date(baseMs + Number(body.addDays) * 86400 * 1000).toISOString();
      } else if (body.expiresAt !== undefined) {
        nextExpires = body.expiresAt ? String(body.expiresAt) : null;
      }

      if (body.newPassword && String(body.newPassword).length >= 6) {
        const newHash = hashPassword(String(body.newPassword));
        await env.DB
          .prepare("UPDATE enok_users SET status = ?, plan_code = ?, plan_label = ?, expires_at = ?, password_hash = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(nextStatus, nextPlanCode, nextPlanLabel, nextExpires, newHash, targetId)
          .run();
      } else {
        await env.DB
          .prepare("UPDATE enok_users SET status = ?, plan_code = ?, plan_label = ?, expires_at = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(nextStatus, nextPlanCode, nextPlanLabel, nextExpires, targetId)
          .run();
      }

      const updated = await env.DB.prepare("SELECT * FROM enok_users WHERE id = ? LIMIT 1").bind(targetId).first();
      return json(res, 200, { success: true, user: sanitizeUser(updated), message: "Akun ENOK berhasil diperbarui." });
    }

    if (method === "DELETE" && pathname.startsWith("/api/enok/admin/users/")) {
      const targetId = Number(pathname.slice("/api/enok/admin/users/".length));
      if (!targetId) return json(res, 400, { success: false, error: "ID user tidak valid." });
      await env.DB.prepare("DELETE FROM enok_users WHERE id = ?").bind(targetId).run();
      return json(res, 200, { success: true });
    }

    if (method === "GET" && pathname === "/api/enok/admin/entries") {
      const q = String(urlObj.searchParams.get("q") || "").trim().toLowerCase();
      const status = String(urlObj.searchParams.get("status") || "").trim().toUpperCase();
      const userId = Number(urlObj.searchParams.get("userId") || 0);
      const where = [];
      const binds = [];
      if (userId) {
        where.push("e.user_id = ?");
        binds.push(userId);
      }
      if (status && (status === "SUCCESS" || status === "FAILED" || status === "DRY_RUN")) {
        where.push("e.status = ?");
        binds.push(status);
      }
      if (q) {
        where.push("(LOWER(e.patient_name) LIKE ? OR e.nik LIKE ? OR LOWER(e.vaccine_name) LIKE ? OR LOWER(u.username) LIKE ? OR LOWER(u.full_name) LIKE ?)");
        const like = `%${q}%`;
        binds.push(like, like, like, like, like);
      }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const rows = await env.DB
        .prepare(`
          SELECT
            e.id, e.user_id, e.entry_date, e.source, e.patient_name, e.nik, e.dob,
            e.pos_name, e.vaccine_name, e.batch_no, e.status, e.message, e.created_at,
            u.username, u.full_name, u.institution_name
          FROM enok_entries e
          LEFT JOIN enok_users u ON u.id = e.user_id
          ${whereSql}
          ORDER BY e.entry_date DESC, e.id DESC
          LIMIT 200
        `)
        .bind(...binds)
        .all();

      return json(res, 200, {
        success: true,
        entries: (rows?.results || []).map((r) => ({
          id: r.id,
          userId: r.user_id,
          accountLabel: r.institution_name || r.full_name || r.username || "-",
          username: r.username || "",
          entryDate: r.entry_date,
          source: r.source,
          patientName: r.patient_name,
          nik: r.nik || "",
          posName: r.pos_name || "",
          vaccineName: r.vaccine_name || "",
          batchNo: r.batch_no || "",
          status: r.status,
          message: r.message || "",
          createdAt: r.created_at
        }))
      });
    }

    return json(res, 404, { success: false, error: "Endpoint admin ENOK tidak ditemukan." });
  }

  if (method === "GET" && pathname === "/api/enok/plans") {
    return json(res, 200, { success: true, plans: ENOK_PLANS });
  }

  // POST /api/enok/auth/register
  if (method === "POST" && pathname === "/api/enok/auth/register") {
    const regIp = getClientIp(req) || "unknown";
    if (!checkEnokRateLimit(`enok:reg:${regIp}`, 10, 10 * 60 * 1000)) {
      return json(res, 429, { success: false, error: "Terlalu banyak percobaan pendaftaran. Silakan tunggu beberapa menit." });
    }
    const enokAccess = await getAppAccess(env.DB, "enok");
    if (!enokAccess.allowRegister) {
      return json(res, 403, { success: false, error: enokAccess.noticeMessage || "Pendaftaran ENOK sedang ditutup sementara." });
    }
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
    const loginIp = getClientIp(req) || "unknown";
    if (
      !checkEnokRateLimit(`enok:login:ip:${loginIp}`, 30, 5 * 60 * 1000) ||
      (identifier && !checkEnokRateLimit(`enok:login:id:${identifier.toLowerCase()}`, 12, 5 * 60 * 1000))
    ) {
      return json(res, 429, { success: false, error: "Terlalu banyak percobaan login. Silakan coba lagi beberapa menit." });
    }
    const password = String(body.password || "");
    const deviceId = String(body.deviceId || body.device_id || req?.headers?.["x-device-id"] || "").trim().slice(0, 100);
    const deviceName = String(body.deviceName || body.device_name || req?.headers?.["x-device-name"] || "Web Browser").trim().slice(0, 120);
    const appVersion = String(body.appVersion || body.app_version || "").trim().slice(0, 40);

    if (!identifier || !password) {
      return json(res, 400, { success: false, error: "Username/email dan password wajib diisi." });
    }

    let user = await env.DB
      .prepare("SELECT * FROM enok_users WHERE username = ? OR email = ? LIMIT 1")
      .bind(identifier, identifier.toLowerCase())
      .first();

    let authenticated = Boolean(user && verifyPassword(password, user.password_hash));

    // Akun SUPERADMIN / ADMIN dari sistem utama (users) bisa masuk ke semua aplikasi termasuk ENOK
    if (!authenticated) {
      const saasAdmin = await env.DB
        .prepare("SELECT id, email, full_name, password_hash, role, is_active FROM users WHERE LOWER(email) = ? AND is_active = 1 AND UPPER(role) IN ('SUPERADMIN', 'ADMIN') LIMIT 1")
        .bind(identifier.toLowerCase())
        .first();
      if (saasAdmin && verifyPassword(password, saasAdmin.password_hash)) {
        const adminUsername = String(saasAdmin.email).split("@")[0].replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 32) || "superadmin";
        if (user) {
          await env.DB
            .prepare("UPDATE enok_users SET role = ?, status = 'ACTIVE', plan_code = 'SUPERADMIN', plan_label = 'Superadmin All-Access', expires_at = NULL, password_hash = ?, updated_at = datetime('now') WHERE id = ?")
            .bind(String(saasAdmin.role).toUpperCase(), saasAdmin.password_hash, user.id)
            .run();
        } else {
          await env.DB
            .prepare(`
              INSERT INTO enok_users (username, email, full_name, phone, account_type, institution_name, password_hash, role, plan_code, plan_label, status, expires_at)
              VALUES (?, ?, ?, '', 'INSTANSI', 'Superadmin All-Access', ?, ?, 'SUPERADMIN', 'Superadmin All-Access', 'ACTIVE', NULL)
              ON CONFLICT(email) DO UPDATE SET
                role = excluded.role,
                status = 'ACTIVE',
                plan_code = 'SUPERADMIN',
                plan_label = 'Superadmin All-Access',
                expires_at = NULL,
                password_hash = excluded.password_hash,
                updated_at = datetime('now')
            `)
            .bind(adminUsername, String(saasAdmin.email).toLowerCase(), saasAdmin.full_name || "Superadmin", saasAdmin.password_hash, String(saasAdmin.role).toUpperCase())
            .run();
        }
        user = await env.DB
          .prepare("SELECT * FROM enok_users WHERE email = ? LIMIT 1")
          .bind(String(saasAdmin.email).toLowerCase())
          .first();
        authenticated = Boolean(user);
      }
    }

    if (!user || !authenticated) {
      return json(res, 401, { success: false, error: "Username/email atau password salah." });
    }
    const roleUpper = String(user.role || "").toUpperCase();
    if (roleUpper === "ENCO") {
      return json(res, 403, { success: false, error: "Akun ini hanya memiliki akses ke aplikasi ENCO." });
    }
    if (roleUpper !== "SUPERADMIN" && roleUpper !== "ADMIN") {
      const enokAccess = await getAppAccess(env.DB, "enok");
      if (!enokAccess.allowLogin) {
        return json(res, 403, { success: false, error: enokAccess.noticeMessage || "Login ENOK sedang ditutup sementara untuk pemeliharaan." });
      }
      const ipCheck = getClientIp(req);
      const banHit = await env.DB
        .prepare(`
          SELECT reason FROM bans
          WHERE is_active = 1
            AND app_scope IN ('ENOK', 'ALL')
            AND (
              (UPPER(ban_type) IN ('ACCOUNT', 'EMAIL') AND (LOWER(ban_value) = ? OR LOWER(ban_value) = ?))
              OR (UPPER(ban_type) = 'IP' AND ban_value = ?)
            )
          LIMIT 1
        `)
        .bind(String(user.email || "").toLowerCase(), String(user.username || "").toLowerCase(), ipCheck)
        .first();
      if (banHit) {
        return json(res, 403, { success: false, error: "Akun atau IP Anda sedang diblokir." + (banHit.reason ? " Alasan: " + banHit.reason : "") });
      }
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

  // POST /api/enok/auth/sso (Khusus SUPERADMIN / ADMIN yang sudah login di dashboard admin/ENCO)
  if (method === "POST" && pathname === "/api/enok/auth/sso") {
    const rawToken = getBearerToken(req);
    if (!rawToken) return json(res, 401, { success: false, error: "Token admin tidak ditemukan." });
    const decoded = verifyJwt(rawToken);
    if (!decoded || !decoded.userId) {
      return json(res, 401, { success: false, error: "Token admin tidak valid." });
    }
    const saasUser = await env.DB
      .prepare("SELECT id, email, full_name, password_hash, role, is_active FROM users WHERE id = ? AND is_active = 1 LIMIT 1")
      .bind(decoded.userId)
      .first();
    if (!saasUser || !["SUPERADMIN", "ADMIN"].includes(String(saasUser.role || "").toUpperCase())) {
      return json(res, 403, { success: false, error: "SSO hanya tersedia untuk akun SUPERADMIN / ADMIN." });
    }
    const emailLower = String(saasUser.email || "").trim().toLowerCase();
    const uname = (emailLower.split("@")[0] || "superadmin").replace(/[^a-z0-9._-]/g, "");
    const existing = await env.DB
      .prepare("SELECT * FROM enok_users WHERE LOWER(email) = ? LIMIT 1")
      .bind(emailLower)
      .first();
    let enokUser = existing;
    if (existing) {
      await env.DB
        .prepare("UPDATE enok_users SET role = ?, status = 'ACTIVE', plan_code = 'SUPERADMIN', plan_label = 'Superadmin All-Access', expires_at = NULL, updated_at = datetime('now') WHERE id = ?")
        .bind(saasUser.role, existing.id)
        .run();
      enokUser = await env.DB.prepare("SELECT * FROM enok_users WHERE id = ? LIMIT 1").bind(existing.id).first();
    } else {
      await env.DB
        .prepare(`
          INSERT INTO enok_users (username, email, full_name, phone, account_type, institution_name, password_hash, role, plan_code, plan_label, status, expires_at)
          VALUES (?, ?, ?, '', 'INSTANSI', 'Superadmin All-Access', ?, ?, 'SUPERADMIN', 'Superadmin All-Access', 'ACTIVE', NULL)
        `)
        .bind(uname, emailLower, saasUser.full_name || "Superadmin", saasUser.password_hash || "", saasUser.role)
        .run();
      enokUser = await env.DB.prepare("SELECT * FROM enok_users WHERE LOWER(email) = ? LIMIT 1").bind(emailLower).first();
    }
    if (!enokUser) return json(res, 500, { success: false, error: "Gagal menyiapkan sesi SSO ENOK." });
    const enokToken = signJwt(
      { scope: "enok", uid: enokUser.id, role: enokUser.role, did: "web-sso-admin" },
      30 * 86400
    );
    return json(res, 200, { success: true, token: enokToken, user: sanitizeUser(enokUser) });
  }

  // Semua endpoint di bawah ini wajib login ENOK
  const auth = await authenticateEnok(env, req);
  if (!auth) {
    return json(res, 401, { success: false, error: "Sesi ENOK tidak valid atau telah berakhir. Silakan login ulang." });
  }
  const { user, payload } = auth;

  // PATCH /api/enok/auth/avatar
  if (method === "PATCH" && pathname === "/api/enok/auth/avatar") {
    const allowed = new Set(["default", "m1", "m2", "m3", "m4", "m5", "f1", "f2", "f3", "f4", "f5"]);
    const raw = String(body.avatar_id || body.avatarId || "default").trim().toLowerCase();
    const avatarId = allowed.has(raw) ? raw : "default";
    await env.DB
      .prepare("UPDATE enok_users SET avatar_id = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(avatarId, user.id)
      .run();
    const updated = await env.DB.prepare("SELECT * FROM enok_users WHERE id = ? LIMIT 1").bind(user.id).first();
    return json(res, 200, { success: true, avatar_id: avatarId, user: sanitizeUser(updated) });
  }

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

  // GET /api/enok/announcements (pengumuman target ENOK atau ALL)
  if (method === "GET" && pathname === "/api/enok/announcements") {
    const rows = await env.DB
      .prepare("SELECT id, title, message, level, app_scope, created_at FROM announcements WHERE is_active = 1 AND app_scope IN ('ENOK', 'ALL') ORDER BY created_at DESC LIMIT 30")
      .all();
    return json(res, 200, { success: true, announcements: rows?.results || [] });
  }

  // POST /api/enok/redeem/claim (claim kode redeem target ENOK atau ALL)
  if (method === "POST" && pathname === "/api/enok/redeem/claim") {
    const code = String(body.code || "").trim();
    if (!code) return json(res, 400, { success: false, error: "Kode redeem wajib diisi." });
    const rc = await env.DB
      .prepare("SELECT * FROM redeem_codes WHERE code = ? AND is_active = 1 AND app_scope IN ('ENOK', 'ALL') AND (code_type IS NULL OR UPPER(code_type) = 'DURATION') LIMIT 1")
      .bind(code)
      .first();
    if (!rc) return json(res, 404, { success: false, error: "Kode redeem tidak ditemukan atau tidak berlaku untuk ENOK." });
    if (rc.expires_at && Date.parse(rc.expires_at) < Date.now()) {
      return json(res, 400, { success: false, error: "Kode redeem sudah kedaluwarsa." });
    }
    const tenantKey = `enok_${user.id}`;
    const already = await env.DB
      .prepare("SELECT id FROM redeem_claims WHERE redeem_code_id = ? AND tenant_id = ? LIMIT 1")
      .bind(rc.id, tenantKey)
      .first();
    if (already) return json(res, 400, { success: false, error: "Akun Anda sudah pernah menggunakan kode redeem ini." });

    const days = Number(rc.duration_days || 0);
    if (days <= 0) return json(res, 400, { success: false, error: "Kode redeem tidak memiliki durasi masa aktif." });

    // Increment atomik agar tidak bisa tembus kuota saat ada request bersamaan
    const updCode = await env.DB
      .prepare("UPDATE redeem_codes SET used_count = used_count + 1 WHERE id = ? AND is_active = 1 AND used_count < max_uses")
      .bind(rc.id)
      .run();
    if (!updCode?.meta?.changes) {
      return json(res, 400, { success: false, error: "Kuota pemakaian kode redeem sudah habis." });
    }

    const baseMs = user.expires_at && Date.parse(user.expires_at) > Date.now() ? Date.parse(user.expires_at) : Date.now();
    const newExpires = new Date(baseMs + days * 86400 * 1000).toISOString();
    const nowIso = new Date().toISOString();
    const claimId = "clm_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);

    await env.DB.prepare("INSERT INTO redeem_claims (id, redeem_code_id, code, tenant_id, user_id, duration_days, new_expires_at, claimed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(claimId, rc.id, rc.code, tenantKey, String(user.id), days, newExpires, nowIso).run();
    await env.DB.prepare("UPDATE enok_users SET status = 'ACTIVE', expires_at = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(newExpires, user.id).run();

    return json(res, 200, { success: true, durationDays: days, newExpiresAt: newExpires, message: `Berhasil! Masa aktif ENOK bertambah ${days} hari.` });
  }

  // GET /api/enok/chat/messages (sinkron dengan Admin & Telegram yang sama)
  if (method === "GET" && pathname === "/api/enok/chat/messages") {
    const chatKey = `enok_${user.id}`;
    const resRows = await env.DB
      .prepare(`
        SELECT id, sender_role, sender_name, message, created_at
        FROM chat_messages
        WHERE tenant_id = ?
        ORDER BY created_at DESC
        LIMIT 60
      `)
      .bind(chatKey)
      .all();
    const rows = (resRows?.results || []).reverse();
    return json(res, 200, { success: true, data: rows });
  }

  // POST /api/enok/chat/send (kirim ke chat_messages & forward ke grup Telegram admin yang sama)
  if (method === "POST" && pathname === "/api/enok/chat/send") {
    const text = String(body?.message || "").trim();
    if (!text) return json(res, 400, { success: false, error: "Pesan tidak boleh kosong." });
    if (text.length > 1500) return json(res, 400, { success: false, error: "Pesan maksimal 1500 karakter." });

    const chatKey = `enok_${user.id}`;
    const senderLabel = user.institution_name || user.full_name || user.username || "User ENOK";
    const msgId = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID()
      : "enokmsg_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    const nowIso = new Date().toISOString();
    let tgMessageId = null;

    const botToken = String(telegramConfig.botToken || env.TELEGRAM_BOT_TOKEN || "").trim();
    const targetChatId = String(telegramConfig.chatId || env.TELEGRAM_CHAT_ID || "").trim();

    if (botToken && targetChatId) {
      try {
        const tgText = [
          `🟢 <b>[ENOK] ${escapeTgHtml(senderLabel)}</b>`,
          `👤 ${escapeTgHtml(user.username || "-")} · 📧 ${escapeTgHtml(user.email || "-")}`,
          ``,
          `<blockquote>${escapeTgHtml(text)}</blockquote>`,
          ``,
          `<i>Balas (Reply) pesan ini untuk membalas ke user.</i>`
        ].join("\n");

        const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({
            chat_id: targetChatId,
            text: tgText,
            parse_mode: "HTML",
            disable_web_page_preview: true
          })
        });
        const tgData = await tgRes.json().catch(() => ({}));
        if (tgData?.ok && tgData?.result?.message_id) {
          tgMessageId = Number(tgData.result.message_id);
        }
      } catch (_) {}
    }

    await env.DB
      .prepare(`
        INSERT INTO chat_messages (id, tenant_id, sender_role, sender_name, message, tg_message_id, created_at)
        VALUES (?, ?, 'USER', ?, ?, ?, ?)
      `)
      .bind(msgId, chatKey, senderLabel, text, tgMessageId, nowIso)
      .run();

    return json(res, 200, {
      success: true,
      deliveredToTelegram: Boolean(tgMessageId),
      message: {
        id: msgId,
        sender_role: "USER",
        sender_name: senderLabel,
        message: text,
        created_at: nowIso
      }
    });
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
