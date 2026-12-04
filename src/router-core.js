const crypto = require("node:crypto");
const { PACKAGES, getPackageConfig, getLocalTodayIso, computeEntitlement } = require("./plans");
const { hashPassword, verifyPassword, signJwt, verifyJwt } = require("./security");

async function verifyTurnstileToken(token, remoteIp) {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return false;
  }
  const secret = process.env.TURNSTILE_SECRET || "1x0000000000000000000000000000000AA";
  try {
    const body = new URLSearchParams({
      secret,
      response: token
    });
    if (remoteIp) body.set("remoteip", remoteIp);

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10000),
      body
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data && data.success === true;
  } catch {
    return false;
  }
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

/**
 * Create the ENCO SaaS router module with injectable adapters at its seam:
 * `{ db, wilayah, verifyTurnstile }` for production or in-memory test doubles.
 */
function createRouter(deps = {}) {
  const db = deps.db;
  const wilayah = deps.wilayah;
  const verifyTurnstile = deps.verifyTurnstile || verifyTurnstileToken;
  const paymentGateway = deps.paymentGateway || null;

  async function getTodayUsageCount(tenantId) {
  const today = getLocalTodayIso();
  const row = await db
    .prepare("SELECT count FROM daily_usage WHERE tenant_id = ? AND usage_date = ?")
    .get(tenantId, today);
  return row ? Number(row.count) : 0;
}

async function getActiveAnnouncement() {
  return (
    (await db
      .prepare("SELECT id, title, message, level, created_at FROM announcements WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1")
      .get()) || null
  );
}

function getClientMeta(req, body) {
  const candidates = [
    body?.client_ipv4,
    req.headers["x-client-ipv4"],
    req.headers["cf-pseudo-ipv4"],
    req.headers["cf-connecting-ip"],
    req.headers["x-forwarded-for"],
    req.socket?.remoteAddress
  ];
  let fallbackIp = "";
  let ipv4 = "";
  for (const raw of candidates) {
    if (!raw) continue;
    for (const part of String(raw).split(",")) {
      let val = part.trim();
      if (!val) continue;
      if (val.startsWith("::ffff:")) val = val.slice(7);
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(val)) {
        ipv4 = val;
        break;
      }
      if (!fallbackIp) fallbackIp = val;
    }
    if (ipv4) break;
  }
  const ip = ipv4 || fallbackIp || "-";
  const cf = req.cf || {};
  const locParts = [cf.city, cf.region, cf.country].filter(Boolean);
  const location = locParts.length ? locParts.join(", ") : "-";
  return { ip, location };
}

function isWebDevice(deviceId, deviceName) {
  const idStr = String(deviceId || "").trim().toLowerCase();
  const nameStr = String(deviceName || "").trim().toLowerCase();
  return nameStr === "web control panel" || idStr.startsWith("web-");
}

async function getAuthContext(req) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) return null;
  const decoded = verifyJwt(token);
  if (!decoded?.userId) return null;

  const user = await db.prepare("SELECT * FROM users WHERE id = ? AND is_active = 1").get(decoded.userId);
  if (!user) return null;
  const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(user.tenant_id);
  if (!tenant) return null;

  if (decoded.deviceId && !isWebDevice(decoded.deviceId, "")) {
    const dev = await db
      .prepare("SELECT id, is_active FROM devices WHERE tenant_id = ? AND device_id = ?")
      .get(tenant.id, decoded.deviceId);
    if (dev && !dev.is_active) {
      return { revokedDevice: true };
    }
    if (dev) {
      const { ip, location } = getClientMeta(req);
      await db.prepare("UPDATE devices SET last_seen_at = ?, ip_address = ?, location = ? WHERE id = ?")
        .run(new Date().toISOString(), ip, location, dev.id);
    }
  }

  const usedToday = await getTodayUsageCount(tenant.id);
  const entitlement = computeEntitlement(tenant, usedToday, user.role);
  return { user, tenant, entitlement, deviceId: decoded.deviceId || null };
}

async function requireAuth(req, res) {
  const ctx = await getAuthContext(req);
  if (!ctx) {
    sendJson(res, 401, { success: false, error: "Sesi tidak valid atau sudah berakhir. Silakan login ulang." });
    return null;
  }
  if (ctx.revokedDevice) {
    sendJson(res, 401, { success: false, code: "DEVICE_REVOKED", error: "Perangkat ini telah dikeluarkan dari Control Panel." });
    return null;
  }
  return ctx;
}

async function requireSuperadmin(req, res) {
  const ctx = await requireAuth(req, res);
  if (!ctx) return null;
  if (ctx.user.role !== "SUPERADMIN") {
    sendJson(res, 403, { success: false, error: "Akses ditolak: khusus Superadmin." });
    return null;
  }
  return ctx;
}

async function activatePlanForTenant(tenantId, durationDays = 30) {
  const days = Math.max(1, Number(durationDays) || 30);
  const now = new Date();
  const tenant = await db.prepare("SELECT expires_at FROM tenants WHERE id = ?").get(tenantId);
  const baseDate = tenant?.expires_at && new Date(tenant.expires_at) > now ? new Date(tenant.expires_at) : now;
  const expiresAt = new Date(baseDate.getTime() + days * 86400000).toISOString();

  await db.prepare(`
    UPDATE tenants
    SET plan = 'PRO', status = 'ACTIVE', expires_at = ?, max_devices = 1
    WHERE id = ?
  `).run(expiresAt, tenantId);
}

  return async function handleApi(req, res, urlObj, body) {
  const pathname = urlObj.pathname;
  const method = req.method.toUpperCase();

  // ── 1. Public: Packages (Pro 1 Hari, 7 Hari, 30 Hari) ────────────────────
  if (method === "GET" && pathname === "/api/saas/plans") {
    return sendJson(res, 200, { success: true, plans: Object.values(PACKAGES) });
  }

  // ── 1b. Public: Wilayah & Puskesmas Cascading Lookup ────────────────────
  if (method === "GET" && pathname === "/api/saas/wilayah/provinces") {
    try {
      const items = await wilayah.getProvinces();
      return sendJson(res, 200, { success: true, items });
    } catch (err) {
      return sendJson(res, 502, { success: false, error: err.message });
    }
  }

  if (method === "GET" && pathname === "/api/saas/wilayah/regencies") {
    try {
      const items = await wilayah.getRegencies(urlObj.searchParams.get("province_id"));
      return sendJson(res, 200, { success: true, items });
    } catch (err) {
      return sendJson(res, 502, { success: false, error: err.message });
    }
  }

  if (method === "GET" && pathname === "/api/saas/wilayah/districts") {
    try {
      const items = await wilayah.getDistricts(urlObj.searchParams.get("regency_id"));
      return sendJson(res, 200, { success: true, items });
    } catch (err) {
      return sendJson(res, 502, { success: false, error: err.message });
    }
  }

  if (method === "GET" && pathname === "/api/saas/wilayah/puskesmas") {
    const items = await wilayah.getPuskesmasList(
      urlObj.searchParams.get("province_name"),
      urlObj.searchParams.get("regency_name"),
      urlObj.searchParams.get("district_name")
    );
    return sendJson(res, 200, { success: true, items });
  }

  // ── 2. Public: Register Puskesmas Baru (Menunggu Aktivasi / Order) ──────
  if (method === "POST" && pathname === "/api/saas/auth/register") {
    const puskesmasName = String(body.puskesmas_name || body.tenant_name || "").trim();
    const faskesCode = String(body.faskes_code || "").trim();
    const province = String(body.province || "").trim();
    const regency = String(body.regency || "").trim();
    const district = String(body.district || "").trim();
    const fullName = String(body.full_name || puskesmasName).trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const repassword = String(body.repassword ?? password);
    const deviceId = String(body.device_id || "").trim();
    const deviceName = String(body.device_name || "Web Browser").trim();

    if (!email || !password || !repassword || !province || !regency || !district || !puskesmasName) {
      return sendJson(res, 400, {
        success: false,
        error: "Semua field wajib diisi (Email, Password, Re-Password, Provinsi, Kab/Kota, Kecamatan, dan Instansi/Puskesmas)."
      });
    }

    if (password.length < 6 || !/[A-Z]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
      return sendJson(res, 400, {
        success: false,
        error: "Password minimal 6 karakter dan wajib mengandung minimal 1 huruf besar serta 1 karakter spesial."
      });
    }

    if (password !== repassword) {
      return sendJson(res, 400, {
        success: false,
        error: "Password dan Re-Password tidak cocok."
      });
    }

    const turnstileToken = String(body.turnstile_token || body["cf-turnstile-response"] || "").trim();
    const clientIp = String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
    const isHuman = await verifyTurnstile(turnstileToken, clientIp);
    if (!isHuman) {
      return sendJson(res, 403, {
        success: false,
        error: "Verifikasi keamanan Cloudflare gagal atau kedaluwarsa. Silakan ulangi."
      });
    }

    const exists = await db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (exists) {
      return sendJson(res, 409, { success: false, error: "Email sudah terdaftar." });
    }

    const nowIso = new Date().toISOString();
    const tenantId = crypto.randomUUID();
    const userId = crypto.randomUUID();

    // Akun baru langsung berstatus EXPIRED sampai memilih & mengaktifkan paket 1/7/30 hari
    await db.prepare(`
      INSERT INTO tenants (id, name, faskes_code, plan, status, expires_at, max_devices, province, regency, district, created_at)
      VALUES (?, ?, ?, 'PRO', 'ACTIVE', ?, 5, ?, ?, ?, ?)
    `).run(tenantId, puskesmasName, faskesCode, nowIso, province, regency, district, nowIso);

    await db.prepare(`
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 'CLIENT', 1, ?)
    `).run(userId, tenantId, email, hashPassword(password), fullName, nowIso);

    const webRegister = isWebDevice(deviceId, deviceName);
    if (deviceId && !webRegister) {
      const { ip, location } = getClientMeta(req);
      await db.prepare(`
        INSERT INTO devices (id, tenant_id, user_id, device_id, device_name, ip_address, location, last_seen_at, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(crypto.randomUUID(), tenantId, userId, deviceId, deviceName, ip, location, nowIso);
    }

    const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
    const entitlement = computeEntitlement(tenant, 0, "CLIENT");
    const token = signJwt({ userId, tenantId, role: "CLIENT", deviceId: (!webRegister && deviceId) ? deviceId : null });

    return sendJson(res, 201, {
      success: true,
      token,
      user: { id: userId, email, full_name: fullName, role: "CLIENT" },
      tenant: { id: tenant.id, name: tenant.name, faskes_code: tenant.faskes_code },
      entitlement,
      announcement: await getActiveAnnouncement()
    });
  }

  // ── 3. Public: Login (Web & Ekstensi) ────────────────────────────────────
  if (method === "POST" && pathname === "/api/saas/auth/login") {
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const deviceId = String(body.device_id || "").trim();
    const deviceName = String(body.device_name || "Browser Extension").trim();

    if (deviceName === "Web Control Panel" || body.turnstile_token !== undefined) {
      const turnstileToken = String(body.turnstile_token || body["cf-turnstile-response"] || "").trim();
      const clientIp = String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
      const isHuman = await verifyTurnstile(turnstileToken, clientIp);
      if (!isHuman) {
        return sendJson(res, 403, {
          success: false,
          error: "Verifikasi keamanan Cloudflare gagal atau kedaluwarsa. Silakan ulangi."
        });
      }
    }

    const user = await db.prepare("SELECT * FROM users WHERE email = ? AND is_active = 1").get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return sendJson(res, 401, { success: false, error: "Email atau password salah." });
    }

    const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(user.tenant_id);
    if (!tenant) {
      return sendJson(res, 404, { success: false, error: "Data Puskesmas tidak ditemukan." });
    }

    const usedToday = await getTodayUsageCount(tenant.id);
    const entitlement = computeEntitlement(tenant, usedToday, user.role);

    if (entitlement.isSuspended) {
      return sendJson(res, 403, {
        success: false,
        code: "ACCOUNT_SUSPENDED",
        error: "Akun Puskesmas Anda sedang dinonaktifkan oleh admin."
      });
    }

    const now = new Date().toISOString();
    const webLogin = isWebDevice(deviceId, deviceName);
    if (deviceId && !webLogin) {
      const { ip, location } = getClientMeta(req, body);
      const existingDev = await db.prepare("SELECT * FROM devices WHERE tenant_id = ? AND device_id = ?")
        .get(tenant.id, deviceId);

      if (existingDev) {
        await db.prepare("UPDATE devices SET user_id = ?, device_name = ?, ip_address = ?, location = ?, last_seen_at = ?, is_active = 1 WHERE id = ?")
          .run(user.id, deviceName, ip, location, now, existingDev.id);
      } else {
        const isSuper = String(user.role || "").toUpperCase() === "SUPERADMIN";
        const activeCountRow = isSuper
          ? await db.prepare("SELECT COUNT(*) AS cnt FROM devices WHERE tenant_id = ? AND is_active = 1 AND device_id NOT LIKE 'web-%' AND device_name != 'Web Control Panel'").get(tenant.id)
          : await db.prepare("SELECT COUNT(*) AS cnt FROM devices WHERE user_id = ? AND is_active = 1 AND device_id NOT LIKE 'web-%' AND device_name != 'Web Control Panel'").get(user.id);
        if (activeCountRow.cnt >= entitlement.maxDevices) {
          const activeDevices = isSuper
            ? await db.prepare("SELECT id, device_name, ip_address, location, last_seen_at FROM devices WHERE tenant_id = ? AND is_active = 1 AND device_id NOT LIKE 'web-%' AND device_name != 'Web Control Panel'").all(tenant.id)
            : await db.prepare("SELECT id, device_name, ip_address, location, last_seen_at FROM devices WHERE user_id = ? AND is_active = 1 AND device_id NOT LIKE 'web-%' AND device_name != 'Web Control Panel'").all(user.id);
          return sendJson(res, 403, {
            success: false,
            code: "DEVICE_LIMIT_REACHED",
            error: `Batas perangkat akun (${entitlement.maxDevices} perangkat Chrome Extension) sudah penuh. Keluarkan perangkat lama di Control Panel web.`,
            maxDevices: entitlement.maxDevices,
            activeDevices
          });
        }
        await db.prepare(`
          INSERT INTO devices (id, tenant_id, user_id, device_id, device_name, ip_address, location, last_seen_at, is_active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(crypto.randomUUID(), tenant.id, user.id, deviceId, deviceName, ip, location, now);
      }
    }

    const ttlSec = body.remember_me ? 30 * 86400 : 7 * 86400;
    const token = signJwt({ userId: user.id, tenantId: tenant.id, role: user.role, deviceId: (!webLogin && deviceId) ? deviceId : null }, ttlSec);
    return sendJson(res, 200, {
      success: true,
      token,
      user: { id: user.id, email: user.email, full_name: user.full_name, role: user.role },
      tenant: { id: tenant.id, name: tenant.name, faskes_code: tenant.faskes_code },
      entitlement,
      announcement: await getActiveAnnouncement()
    });
  }

  // ── 4. Auth: Live Entitlement & Info Akun ────────────────────────────────
  if (method === "GET" && pathname === "/api/saas/entitlement") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const isSuper = String(ctx.user.role || "").toUpperCase() === "SUPERADMIN";
    const devices = isSuper
      ? await db.prepare("SELECT id, device_id, device_name, ip_address, location, last_seen_at FROM devices WHERE tenant_id = ? AND is_active = 1 AND device_id NOT LIKE 'web-%' AND device_name != 'Web Control Panel' ORDER BY last_seen_at DESC")
          .all(ctx.tenant.id)
      : await db.prepare("SELECT id, device_id, device_name, ip_address, location, last_seen_at FROM devices WHERE tenant_id = ? AND user_id = ? AND is_active = 1 AND device_id NOT LIKE 'web-%' AND device_name != 'Web Control Panel' ORDER BY last_seen_at DESC")
          .all(ctx.tenant.id, ctx.user.id);

    return sendJson(res, 200, {
      success: true,
      user: { id: ctx.user.id, email: ctx.user.email, full_name: ctx.user.full_name, role: ctx.user.role },
      tenant: { id: ctx.tenant.id, name: ctx.tenant.name, faskes_code: ctx.tenant.faskes_code },
      entitlement: ctx.entitlement,
      devices,
      announcement: await getActiveAnnouncement()
    });
  }

  // ── 4b. Auth: Ganti Password ─────────────────────────────────────────────
  if (method === "POST" && pathname === "/api/saas/auth/change-password") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const oldPassword = String(body.old_password || "");
    const newPassword = String(body.new_password || "");
    const confirmPassword = String(body.confirm_password ?? newPassword);

    if (!oldPassword || !newPassword) {
      return sendJson(res, 400, { success: false, error: "Password lama dan password baru wajib diisi." });
    }
    if (newPassword.length < 6) {
      return sendJson(res, 400, { success: false, error: "Password baru minimal 6 karakter." });
    }
    if (newPassword !== confirmPassword) {
      return sendJson(res, 400, { success: false, error: "Konfirmasi password baru tidak cocok." });
    }
    if (!verifyPassword(oldPassword, ctx.user.password_hash)) {
      return sendJson(res, 401, { success: false, error: "Password lama tidak sesuai." });
    }

    await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(newPassword), ctx.user.id);
    return sendJson(res, 200, { success: true, message: "Password berhasil diperbarui." });
  }

  // ── 4c. Auth: Logout Perangkat Ekstensi ──────────────────────────────────
  if (method === "POST" && pathname === "/api/saas/auth/logout") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    if (ctx.deviceId) {
      await db.prepare("UPDATE devices SET is_active = 0 WHERE tenant_id = ? AND device_id = ?")
        .run(ctx.tenant.id, ctx.deviceId);
    }
    return sendJson(res, 200, { success: true });
  }

  // ── 5. Auth: Consume Quota & Validasi Menu (Server-Side Gate) ────────────
  if (method === "POST" && pathname === "/api/saas/quota/consume") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;

    const menu = String(body.menu || "").trim();
    const count = Math.max(1, parseInt(body.count ?? 1, 10) || 1);

    if (!ctx.entitlement.canOperate) {
      return sendJson(res, 403, {
        success: false,
        code: ctx.entitlement.isSuspended ? "ACCOUNT_SUSPENDED" : "SUBSCRIPTION_EXPIRED",
        error: ctx.entitlement.isSuspended
          ? "Akun sedang dinonaktifkan."
          : "Masa aktif paket Pro Anda telah berakhir. Silakan perpanjang paket 1, 7, atau 30 hari.",
        entitlement: ctx.entitlement
      });
    }

    if (menu && !ctx.entitlement.allowedMenus.includes(menu)) {
      return sendJson(res, 403, {
        success: false,
        code: "MENU_LOCKED",
        error: `Menu "${menu}" terkunci.`,
        entitlement: ctx.entitlement
      });
    }

    const today = getLocalTodayIso();
    if (ctx.entitlement.dailyLimit !== null) {
      if (ctx.entitlement.usedToday + count > ctx.entitlement.dailyLimit) {
        return sendJson(res, 403, {
          success: false,
          code: "QUOTA_EXCEEDED",
          error: `Kuota harian paket ${ctx.entitlement.planName} (${ctx.entitlement.dailyLimit} data/hari) telah habis. Upgrade ke Plus/Pro untuk entry tanpa batas.`,
          entitlement: ctx.entitlement
        });
      }
    }

    await db.prepare(`
      INSERT INTO daily_usage (tenant_id, usage_date, count)
      VALUES (?, ?, ?)
      ON CONFLICT(tenant_id, usage_date) DO UPDATE SET count = count + excluded.count
    `).run(ctx.tenant.id, today, count);

    const updatedUsage = await getTodayUsageCount(ctx.tenant.id);
    const updatedEntitlement = computeEntitlement(ctx.tenant, updatedUsage);
    return sendJson(res, 200, { success: true, entitlement: updatedEntitlement });
  }

  // ── 6. Auth: Rekam Hasil Entry Pasien (Single & Batch) ───────────────────
  if (method === "POST" && (pathname === "/api/saas/sync-patient" || pathname === "/api/saas/sync-patients-batch")) {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;

    const list = pathname.endsWith("-batch")
      ? (Array.isArray(body.patients) ? body.patients : [])
      : [body];

    const insertStmt = db.prepare(`
      INSERT INTO entry_logs (
        id, tenant_id, user_id, petugas_name, nik, nama, kategori, no_tiket,
        status_pendaftaran, status_pelayanan, tanggal_daftar, tanggal_pelayanan, raw_details, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const now = new Date().toISOString();
    let inserted = 0;
    for (const item of list) {
      if (!item || (!item.nik && !item.nama)) continue;
      await insertStmt.run(
        crypto.randomUUID(),
        ctx.tenant.id,
        ctx.user.id,
        String(item.petugas_enco || ctx.user.full_name || ""),
        String(item.nik || "").trim(),
        String(item.nama || "").trim(),
        String(item.kategori || "UMUM").trim(),
        String(item.no_tiket || "").trim(),
        String(item.status_pendaftaran || "").trim(),
        String(item.status_pelayanan || "").trim(),
        String(item.tanggal_daftar || "").trim(),
        String(item.tanggal_pelayanan || "").trim(),
        item.raw_details ? JSON.stringify(item.raw_details) : "",
        now
      );
      inserted++;
    }

    return sendJson(res, 200, { success: true, inserted });
  }

  // ── 7. Auth: List & Statistik Hasil Entry ────────────────────────────────
  if (method === "GET" && pathname === "/api/saas/entries") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;

    const q = String(urlObj.searchParams.get("q") || "").trim().toLowerCase();
    const limit = Math.min(200, Math.max(1, parseInt(urlObj.searchParams.get("limit") || "50", 10) || 50));
    const offset = Math.max(0, parseInt(urlObj.searchParams.get("offset") || "0", 10) || 0);

    let rows;
    if (q) {
      const like = `%${q}%`;
      rows = await db.prepare(`
          SELECT id, petugas_name, nik, nama, kategori, no_tiket, status_pendaftaran, status_pelayanan, tanggal_daftar, tanggal_pelayanan, created_at
          FROM entry_logs
          WHERE tenant_id = ? AND (LOWER(nama) LIKE ? OR nik LIKE ? OR LOWER(no_tiket) LIKE ?)
          ORDER BY created_at DESC LIMIT ? OFFSET ?
        `)
        .all(ctx.tenant.id, like, like, like, limit, offset);
    } else {
      rows = await db.prepare(`
          SELECT id, petugas_name, nik, nama, kategori, no_tiket, status_pendaftaran, status_pelayanan, tanggal_daftar, tanggal_pelayanan, created_at
          FROM entry_logs
          WHERE tenant_id = ?
          ORDER BY created_at DESC LIMIT ? OFFSET ?
        `)
        .all(ctx.tenant.id, limit, offset);
    }

    const totalRow = await db.prepare("SELECT COUNT(*) AS cnt FROM entry_logs WHERE tenant_id = ?").get(ctx.tenant.id);
    const doneRow = await db.prepare("SELECT COUNT(*) AS cnt FROM entry_logs WHERE tenant_id = ? AND status_pelayanan LIKE '%Selesai%'")
      .get(ctx.tenant.id);

    return sendJson(res, 200, {
      success: true,
      data: rows,
      stats: {
        total: totalRow.cnt,
        selesai: doneRow.cnt,
        usedToday: ctx.entitlement.usedToday
      }
    });
  }

  // ── 8. Auth: Cloud Sessions (Riwayat Sesi Ekstensi) ──────────────────────
  if (method === "GET" && pathname === "/api/saas/sessions") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const menu = urlObj.searchParams.get("menu");
    const rows = menu
      ? await db.prepare("SELECT id, menu, file_name, category, total, berhasil, gagal, pernah_input, status, timestamp FROM sessions WHERE tenant_id = ? AND menu = ? ORDER BY timestamp DESC LIMIT 30")
          .all(ctx.tenant.id, menu)
      : await db.prepare("SELECT id, menu, file_name, category, total, berhasil, gagal, pernah_input, status, timestamp FROM sessions WHERE tenant_id = ? ORDER BY timestamp DESC LIMIT 30")
          .all(ctx.tenant.id);
    return sendJson(res, 200, { success: true, data: rows });
  }

  if (method === "POST" && pathname === "/api/saas/sessions") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const id = String(body.id || crypto.randomUUID());
    const menu = String(body.menu || "pasien");
    const ts = Number(body.timestamp) || Date.now();
    const dataJson = JSON.stringify(Array.isArray(body.data) ? body.data : []);

    await db.prepare(`
      INSERT INTO sessions (id, tenant_id, user_id, menu, file_name, category, total, berhasil, gagal, pernah_input, status, data_json, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        total = excluded.total,
        berhasil = excluded.berhasil,
        gagal = excluded.gagal,
        pernah_input = excluded.pernah_input,
        status = excluded.status,
        data_json = excluded.data_json,
        timestamp = excluded.timestamp
    `).run(
      id,
      ctx.tenant.id,
      ctx.user.id,
      menu,
      String(body.fileName || ""),
      String(body.category || "UMUM"),
      Number(body.total) || 0,
      Number(body.berhasil) || 0,
      Number(body.gagal) || 0,
      Number(body.pernahInput) || 0,
      String(body.status || "running"),
      dataJson,
      ts
    );

    return sendJson(res, 200, { success: true, id });
  }

  if (method === "GET" && pathname === "/api/saas/sessions/detail") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const id = String(urlObj.searchParams.get("id") || "");
    const row = await db.prepare("SELECT * FROM sessions WHERE id = ? AND tenant_id = ?").get(id, ctx.tenant.id);
    if (!row) return sendJson(res, 404, { success: false, error: "Sesi tidak ditemukan." });
    let data = [];
    try { data = JSON.parse(row.data_json || "[]"); } catch {}
    return sendJson(res, 200, { success: true, session: { ...row, data } });
  }

  // ── 9. Auth: Device Manager ──────────────────────────────────────────────
  if (method === "POST" && pathname === "/api/saas/devices/kick") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const targetId = String(body.id || "");
    await db.prepare("UPDATE devices SET is_active = 0 WHERE id = ? AND tenant_id = ?").run(targetId, ctx.tenant.id);
    return sendJson(res, 200, { success: true });
  }

  // ── 10. Auth: Tenant Users (Operator sub-accounts) ───────────────────────
  if (method === "GET" && pathname === "/api/saas/users") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const users = await db.prepare("SELECT id, email, full_name, role, is_active, created_at FROM users WHERE tenant_id = ? ORDER BY created_at ASC")
      .all(ctx.tenant.id);
    return sendJson(res, 200, { success: true, data: users });
  }

  if (method === "POST" && pathname === "/api/saas/users") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    if (!["CLIENT", "TENANT_ADMIN", "SUPERADMIN"].includes(ctx.user.role)) {
      return sendJson(res, 403, { success: false, error: "Hanya admin Puskesmas yang dapat menambah operator." });
    }
    const email = String(body.email || "").trim().toLowerCase();
    const fullName = String(body.full_name || "").trim();
    const password = String(body.password || "");
    if (!email || !fullName || password.length < 6) {
      return sendJson(res, 400, { success: false, error: "Nama, email, dan password (min. 6 karakter) wajib diisi." });
    }
    if (await db.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
      return sendJson(res, 409, { success: false, error: "Email sudah digunakan." });
    }
    const id = crypto.randomUUID();
    await db.prepare(`
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 'OPERATOR', 1, ?)
    `).run(id, ctx.tenant.id, email, hashPassword(password), fullName, new Date().toISOString());
    return sendJson(res, 201, { success: true, id });
  }

  // ── 11. Auth: Upgrade Orders ─────────────────────────────────────────────
  if (method === "GET" && pathname === "/api/saas/orders") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const rows = await db.prepare("SELECT * FROM orders WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 20")
      .all(ctx.tenant.id);
    return sendJson(res, 200, { success: true, data: rows });
  }

  if (method === "POST" && pathname === "/api/saas/orders") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const pkg = getPackageConfig(body.package_code || body.duration_days || "30_HARI");
    const orderId = `INV-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

    await db.prepare(`
      INSERT INTO orders (id, tenant_id, user_id, package_code, plan, duration_days, duration_months, amount, status, payment_method, created_at)
      VALUES (?, ?, ?, ?, 'PRO', ?, 1, ?, 'PENDING', ?, ?)
    `).run(orderId, ctx.tenant.id, ctx.user.id, pkg.code, pkg.days, pkg.price, String(body.payment_method || "QRIS"), new Date().toISOString());

    let qris = null;
    if (paymentGateway && paymentGateway.isConfigured) {
      try {
        const host = String(req.headers.host || "enco.web.id");
        const proto = host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https";
        qris = await paymentGateway.createQrisPayment({
          orderId,
          amount: pkg.price,
          productName: `ENCO ${pkg.name}`,
          buyerName: ctx.tenant.name,
          buyerEmail: ctx.user.email,
          notifyUrl: `${proto}://${host}/api/saas/webhooks/ipaymu`
        });
        if (qris?.trxId) {
          await db.prepare("UPDATE orders SET external_ref = ? WHERE id = ?").run(qris.trxId, orderId);
        }
      } catch (err) {
        return sendJson(res, 502, { success: false, error: err.message });
      }
    }

    const order = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    return sendJson(res, 201, { success: true, order, qris });
  }

  if (method === "GET" && pathname.startsWith("/api/saas/orders/")) {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const orderId = pathname.split("/")[4];
    const order = await db.prepare("SELECT * FROM orders WHERE id = ? AND tenant_id = ?").get(orderId, ctx.tenant.id);
    if (!order) return sendJson(res, 404, { success: false, error: "Invoice tidak ditemukan." });
    return sendJson(res, 200, { success: true, order });
  }

  // ── 11b. Public Webhook: iPaymu Payment Notification ────────────────────
  if (method === "POST" && pathname === "/api/saas/webhooks/ipaymu") {
    const refId = String(body.reference_id || body.referenceId || "").trim();
    const trxId = String(body.trx_id || body.trxId || "").trim();
    const statusText = String(body.status || "").trim().toLowerCase();
    const statusCode = String(body.status_code ?? "").trim();

    if (refId && (statusText === "berhasil" || statusCode === "1")) {
      const order = await db.prepare("SELECT * FROM orders WHERE id = ?").get(refId);
      if (order && order.status !== "PAID") {
        await db.prepare("UPDATE orders SET status = 'PAID', paid_at = ?, external_ref = ? WHERE id = ?")
          .run(new Date().toISOString(), trxId || order.external_ref || "", refId);
        await activatePlanForTenant(order.tenant_id, order.duration_days || 30);
      }
    }
    return sendJson(res, 200, { success: true });
  }

  // ── 12. Superadmin Endpoints ─────────────────────────────────────────────
  if (method === "GET" && pathname === "/api/saas/admin/overview") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const today = getLocalTodayIso();
    const nowIso = new Date().toISOString();
    const totalTenants = (await db.prepare("SELECT COUNT(*) AS cnt FROM tenants").get())?.cnt || 0;
    const activeProCount = (await db.prepare("SELECT COUNT(*) AS cnt FROM tenants WHERE status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > ?)")
      .get(nowIso))?.cnt || 0;
    const expiredCount = Math.max(0, totalTenants - activeProCount);
    const totalEntries = (await db.prepare("SELECT COUNT(*) AS cnt FROM entry_logs").get())?.cnt || 0;
    const todayEntries = (await db.prepare("SELECT COALESCE(SUM(count), 0) AS cnt FROM daily_usage WHERE usage_date = ?").get(today))?.cnt || 0;
    const pendingOrders = (await db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE status = 'PENDING'").get())?.cnt || 0;

    return sendJson(res, 200, {
      success: true,
      stats: { totalTenants, activeProCount, expiredCount, totalEntries, todayEntries, pendingOrders }
    });
  }

  if (method === "GET" && pathname === "/api/saas/admin/tenants") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const today = getLocalTodayIso();
    const tenants = await db.prepare(`
      SELECT t.*,
        COALESCE((SELECT count FROM daily_usage d WHERE d.tenant_id = t.id AND d.usage_date = ?), 0) AS used_today,
        (SELECT COUNT(*) FROM devices dv WHERE dv.tenant_id = t.id AND dv.is_active = 1 AND dv.device_id NOT LIKE 'web-%' AND dv.device_name != 'Web Control Panel') AS active_devices,
        (SELECT COUNT(*) FROM entry_logs el WHERE el.tenant_id = t.id) AS total_entries,
        (SELECT email FROM users u WHERE u.tenant_id = t.id ORDER BY created_at ASC LIMIT 1) AS owner_email,
        (SELECT role FROM users u WHERE u.tenant_id = t.id ORDER BY created_at ASC LIMIT 1) AS owner_role
      FROM tenants t
      ORDER BY t.created_at DESC
    `).all(today);
    return sendJson(res, 200, { success: true, data: tenants });
  }

  if (method === "POST" && pathname === "/api/saas/admin/tenants") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const name = String(body.name || "").trim();
    const faskesCode = String(body.faskes_code || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const durationDays = Math.max(0, parseInt(body.duration_days, 10) || 0);
    const maxDevices = Math.max(1, parseInt(body.max_devices, 10) || 5);
    const status = body.status ? String(body.status).toUpperCase() : "ACTIVE";
    const role = String(body.role || "CLIENT").toUpperCase() === "SUPERADMIN" ? "SUPERADMIN" : "CLIENT";

    if (!name || !email || password.length < 6) {
      return sendJson(res, 400, { success: false, error: "Nama Puskesmas, email, dan password (min. 6 karakter) wajib diisi." });
    }
    const existing = await db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (existing) {
      return sendJson(res, 409, { success: false, error: "Email sudah terdaftar." });
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = durationDays > 0 ? new Date(now.getTime() + durationDays * 86400000).toISOString() : null;
    const tenantId = crypto.randomUUID();
    const userId = crypto.randomUUID();

    await db.prepare(`
      INSERT INTO tenants (id, name, faskes_code, plan, status, expires_at, max_devices, created_at)
      VALUES (?, ?, ?, 'PRO', ?, ?, ?, ?)
    `).run(tenantId, name, faskesCode, status, expiresAt, maxDevices, nowIso);

    await db.prepare(`
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(userId, tenantId, email, hashPassword(password), name, role, nowIso);

    const created = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
    return sendJson(res, 201, { success: true, tenant: created });
  }

  if (method === "POST" && pathname.startsWith("/api/saas/admin/tenants/") && pathname.endsWith("/update")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const tenantId = pathname.split("/")[5];
    const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
    if (!tenant) return sendJson(res, 404, { success: false, error: "Tenant tidak ditemukan." });

    const nextPlan = "PRO";
    const nextName = body.name !== undefined ? String(body.name).trim() || tenant.name : tenant.name;
    const nextFaskes = body.faskes_code !== undefined ? String(body.faskes_code).trim() : (tenant.faskes_code || "");
    const nextStatus = body.status ? String(body.status).toUpperCase() : tenant.status;
    const nextMaxDev = body.max_devices !== undefined ? Math.max(1, parseInt(body.max_devices, 10) || 5) : (tenant.max_devices || 5);

    let nextExpiresAt = tenant.expires_at;
    if (body.add_days) {
      const days = parseInt(body.add_days, 10) || 1;
      const base = tenant.expires_at && new Date(tenant.expires_at) > new Date() ? new Date(tenant.expires_at) : new Date();
      nextExpiresAt = new Date(base.getTime() + days * 86400000).toISOString();
    } else if (body.expires_at !== undefined) {
      nextExpiresAt = body.expires_at || null;
    }

    await db.prepare(`
      UPDATE tenants SET name = ?, faskes_code = ?, plan = ?, status = ?, expires_at = ?, max_devices = ? WHERE id = ?
    `).run(nextName, nextFaskes, nextPlan, nextStatus, nextExpiresAt, nextMaxDev, tenantId);

    const owner = await db.prepare("SELECT id, email, role FROM users WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1").get(tenantId);
    if (owner) {
      const nextEmail = body.email !== undefined ? String(body.email).trim().toLowerCase() : owner.email;
      const nextPass = body.password ? String(body.password) : "";
      const nextRole = body.role ? (String(body.role).toUpperCase() === "SUPERADMIN" ? "SUPERADMIN" : "CLIENT") : owner.role;
      if (nextEmail && nextEmail !== owner.email) {
        const dup = await db.prepare("SELECT id FROM users WHERE email = ? AND id != ?").get(nextEmail, owner.id);
        if (dup) return sendJson(res, 409, { success: false, error: "Email sudah digunakan akun lain." });
        await db.prepare("UPDATE users SET email = ? WHERE id = ?").run(nextEmail, owner.id);
      }
      if (nextRole && nextRole !== owner.role) {
        await db.prepare("UPDATE users SET role = ? WHERE id = ?").run(nextRole, owner.id);
      }
      if (nextPass) {
        if (nextPass.length < 6) return sendJson(res, 400, { success: false, error: "Password baru minimal 6 karakter." });
        await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(nextPass), owner.id);
      }
    }

    const updated = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
    return sendJson(res, 200, { success: true, tenant: updated });
  }

  if (method === "DELETE" && pathname.startsWith("/api/saas/admin/tenants/")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const tenantId = pathname.split("/")[5];
    if (tenantId === ctx.tenant.id) {
      return sendJson(res, 400, { success: false, error: "Tidak dapat menghapus akun Superadmin yang sedang aktif." });
    }
    const tenant = await db.prepare("SELECT id FROM tenants WHERE id = ?").get(tenantId);
    if (!tenant) return sendJson(res, 404, { success: false, error: "Tenant tidak ditemukan." });
    await db.prepare("DELETE FROM tenants WHERE id = ?").run(tenantId);
    return sendJson(res, 200, { success: true });
  }

  if (method === "GET" && pathname === "/api/saas/admin/orders") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const rows = await db.prepare(`
      SELECT o.*, t.name AS tenant_name, t.faskes_code
      FROM orders o
      JOIN tenants t ON t.id = o.tenant_id
      ORDER BY o.created_at DESC LIMIT 50
    `).all();
    return sendJson(res, 200, { success: true, data: rows });
  }

  if (method === "POST" && pathname.startsWith("/api/saas/admin/orders/") && pathname.endsWith("/approve")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const orderId = pathname.split("/")[5];
    const order = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    if (!order) return sendJson(res, 404, { success: false, error: "Order tidak ditemukan." });
    if (order.status === "PAID") return sendJson(res, 200, { success: true, order });

    await db.prepare("UPDATE orders SET status = 'PAID', paid_at = ? WHERE id = ?").run(new Date().toISOString(), orderId);
    await activatePlanForTenant(order.tenant_id, order.duration_days || 30);

    const updated = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    return sendJson(res, 200, { success: true, order: updated });
  }

  if (method === "POST" && pathname === "/api/saas/admin/announcements") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const title = String(body.title || "").trim();
    const message = String(body.message || "").trim();
    const level = String(body.level || "info");
    if (!title || !message) {
      return sendJson(res, 400, { success: false, error: "Judul dan isi pengumuman wajib diisi." });
    }
    await db.prepare("UPDATE announcements SET is_active = 0").run();
    const id = crypto.randomUUID();
    await db.prepare(`
      INSERT INTO announcements (id, title, message, level, is_active, created_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `).run(id, title, message, level, new Date().toISOString());
    return sendJson(res, 201, { success: true, id });
  }

  return sendJson(res, 404, { success: false, error: `Endpoint ${method} ${pathname} tidak ditemukan.` });
  };
}

module.exports = { createRouter };
