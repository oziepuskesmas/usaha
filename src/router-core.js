const crypto = require("node:crypto");
const { PACKAGES, getPackagesForAccountType, getPackageConfig, getLocalTodayIso, computeEntitlement } = require("./plans");
const { hashPassword, verifyPassword, signJwt, verifyJwt, buildSessionCookie, buildClearSessionCookie } = require("./security");

async function verifyTurnstileToken(token, remoteIp) {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return false;
  }
  const secret = String(process.env.TURNSTILE_SECRET || "").trim();
  if (!secret) {
    return false;
  }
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

function validateStrongPassword(pw) {
  const s = String(pw || "");
  if (s.length < 6 || !/[A-Z]/.test(s) || !/[^A-Za-z0-9]/.test(s)) {
    return "Password minimal 6 karakter, wajib ada minimal 1 huruf besar dan 1 karakter spesial.";
  }
  return "";
}

const loginAttemptMap = new Map();
const webhookDebounceMap = new Map();

function checkLoginRateLimit(key, maxAttempts = 12, windowMs = 5 * 60 * 1000) {
  const now = Date.now();
  const entry = loginAttemptMap.get(key);
  if (!entry || now > entry.resetAt) {
    loginAttemptMap.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxAttempts) return false;
  entry.count += 1;
  return true;
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8", ...extraHeaders });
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
  const entryStore = deps.entryStore || null;
  const telegramConfig = deps.telegramConfig || {};
  const emailConfig = deps.emailConfig || {};
  const sendOtpEmail = deps.sendOtpEmail || null;

  function hashOtpCode(email, code) {
    return crypto.createHash("sha256").update(`${String(email).toLowerCase()}:${String(code)}`).digest("hex");
  }

  function generateOtpCode() {
    return String(crypto.randomInt(100000, 1000000));
  }

  async function dispatchOtpEmail({ toEmail, otpCode, puskesmasName }) {
    if (typeof sendOtpEmail === "function") {
      return sendOtpEmail({ toEmail, otpCode, puskesmasName });
    }
    const apiKey = String(emailConfig.resendApiKey || "").trim();
    const fromEmail = String(emailConfig.fromEmail || "Tokozie <noreply@tokozie.web.id>").trim();
    if (!apiKey) return { ok: false, error: "RESEND_API_KEY belum dikonfigurasi." };

    const safeName = String(puskesmasName || "Pengguna ENCO")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const html = `
      <div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#0f172a;color:#f1f5f9;border-radius:14px;">
        <h2 style="margin:0 0 8px;font-size:20px;color:#38bdf8;">Kode Verifikasi ENCO</h2>
        <p style="margin:0 0 18px;font-size:14px;color:#cbd5e1;line-height:1.5;">
          Halo <strong>${safeName}</strong>, masukkan kode OTP berikut untuk menyelesaikan pendaftaran akun ENCO Anda:
        </p>
        <div style="text-align:center;padding:16px;background:#1e293b;border-radius:10px;border:1px solid #334155;margin-bottom:18px;">
          <span style="font-size:32px;font-weight:800;letter-spacing:8px;color:#facc15;">${otpCode}</span>
        </div>
        <p style="margin:0;font-size:12px;color:#94a3b8;">
          Kode ini berlaku selama <strong>10 menit</strong>. Jangan bagikan kode ini kepada siapa pun.
        </p>
      </div>
    `;
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        subject: `Kode OTP Pendaftaran ENCO: ${otpCode}`,
        html
      })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      return { ok: false, error: d?.message || `Resend HTTP ${r.status}` };
    }
    return { ok: true, id: d?.id || null };
  }

  async function getTodayUsageCount(tenantId) {
  const today = getLocalTodayIso();
  const row = await db
    .prepare("SELECT count FROM daily_usage WHERE tenant_id = ? AND usage_date = ?")
    .get(tenantId, today);
  return row ? Number(row.count) : 0;
}

async function getAnnouncementsForTenant(tenantId = null) {
  const rows = tenantId
    ? await db
        .prepare(
          `SELECT id, title, message, level, target_type, target_tenant_id, created_at
           FROM announcements
           WHERE is_active = 1
             AND (target_type = 'GLOBAL' OR (target_type = 'PERSONAL' AND target_tenant_id = ?))
           ORDER BY CASE WHEN target_type = 'PERSONAL' THEN 0 ELSE 1 END, created_at DESC
           LIMIT 10`
        )
        .all(tenantId)
    : await db
        .prepare(
          `SELECT id, title, message, level, target_type, target_tenant_id, created_at
           FROM announcements
           WHERE is_active = 1 AND target_type = 'GLOBAL'
           ORDER BY created_at DESC
           LIMIT 5`
        )
        .all();
  return {
    announcement: rows[0] || null,
    announcements: rows
  };
}

function detectClientType({ deviceId = "", deviceName = "", clientType = "", hwid = "", userAgent = "" } = {}) {
  const explicit = String(clientType || "").trim().toUpperCase();
  if (explicit === "APK" || explicit === "ANDROID" || explicit === "EXTENSION" || explicit === "WEB") {
    return explicit === "ANDROID" ? "APK" : explicit;
  }
  if (isWebDevice(deviceId, deviceName)) return "WEB";
  if (
    String(hwid || "").startsWith("AND-") ||
    /android/i.test(deviceName) ||
    String(deviceId || "").startsWith("apk-")
  ) {
    return "APK";
  }
  if (/electron|desktop/i.test(userAgent)) return "DESKTOP";
  return "EXTENSION";
}

function formatActorLabel(user) {
  const role = String(user?.role || "").toUpperCase();
  const labelName = String(user?.full_name || user?.email || "").trim();
  if (role === "SUPERADMIN") {
    return labelName ? `Super Admin (${labelName})` : "Super Admin";
  }
  return labelName ? `Pemilik Akun (${labelName})` : "Pemilik Akun";
}

function formatBanMessage({ bannedBy = "Super Admin", reason = "" } = {}) {
  const actor = String(bannedBy || "Super Admin").trim() || "Super Admin";
  const cleanReason = String(reason || "").trim() || "Tidak ada keterangan";
  return `Akun Anda di Banned Oleh ${actor}\nReason: ${cleanReason}`;
}

async function checkAccessBans({ tenantId = "", ip = "", hwid = "", role = "" } = {}) {
  if (String(role || "").toUpperCase() === "SUPERADMIN") return null;

  const cleanIp = String(ip || "").trim();
  const validIp = cleanIp && cleanIp !== "-" && cleanIp.toLowerCase() !== "unknown" ? cleanIp : "";
  const cleanHwid = String(hwid || "").trim();
  const cleanTenant = String(tenantId || "").trim();

  if (cleanTenant) {
    const accBan = await db
      .prepare("SELECT reason, created_by FROM bans WHERE ban_type = 'ACCOUNT' AND ban_value = ? AND is_active = 1 LIMIT 1")
      .get(cleanTenant);
    if (accBan) {
      const bannedBy = String(accBan.created_by || "Super Admin").trim() || "Super Admin";
      const reason = String(accBan.reason || "").trim();
      return {
        ban_type: "ACCOUNT",
        ban_value: cleanTenant,
        code: "ACCOUNT_BANNED",
        banned_by: bannedBy,
        reason,
        error: formatBanMessage({ bannedBy, reason })
      };
    }
  }

  if (validIp) {
    const ipBan = await db
      .prepare("SELECT reason, created_by FROM bans WHERE ban_type = 'IP' AND ban_value = ? AND is_active = 1 LIMIT 1")
      .get(validIp);
    if (ipBan) {
      const bannedBy = String(ipBan.created_by || "Super Admin").trim() || "Super Admin";
      const reason = String(ipBan.reason || "").trim();
      return {
        ban_type: "IP",
        ban_value: validIp,
        code: "IP_BANNED",
        banned_by: bannedBy,
        reason,
        error: formatBanMessage({ bannedBy, reason })
      };
    }
  }

  if (cleanHwid) {
    const hwBan = await db
      .prepare("SELECT reason, created_by FROM bans WHERE ban_type = 'HWID' AND ban_value = ? AND is_active = 1 LIMIT 1")
      .get(cleanHwid);
    if (hwBan) {
      const bannedBy = String(hwBan.created_by || "Super Admin").trim() || "Super Admin";
      const reason = String(hwBan.reason || "").trim();
      return {
        ban_type: "HWID",
        ban_value: cleanHwid,
        code: "HWID_BANNED",
        banned_by: bannedBy,
        reason,
        error: formatBanMessage({ bannedBy, reason })
      };
    }
  }

  return null;
}

async function recordLoginHistory({
  tenantId,
  userId,
  email = "",
  deviceId = "",
  deviceName = "",
  hwid = "",
  ip = "-",
  location = "-",
  clientType = "EXTENSION",
  userAgent = ""
}) {
  try {
    await db
      .prepare(
        `INSERT INTO login_history (
          id, tenant_id, user_id, email, device_id, device_name, hwid,
          ip_address, location, client_type, user_agent, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        tenantId,
        userId,
        String(email || ""),
        String(deviceId || ""),
        String(deviceName || "Unknown Device").slice(0, 120),
        String(hwid || "").slice(0, 120),
        String(ip || "-").slice(0, 80),
        String(location || "-").slice(0, 140),
        String(clientType || "EXTENSION").slice(0, 24),
        String(userAgent || "").slice(0, 240),
        new Date().toISOString()
      );
  } catch (err) {
    console.warn("[recordLoginHistory] skipped:", err?.message || err);
  }
}

function getClientMeta(req) {
  const candidates = [
    req.headers["cf-connecting-ip"],
    req.headers["cf-pseudo-ipv4"],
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

  const nowIso = new Date().toISOString();
  const tokenIssuedMs = Number(decoded.iatMs || (decoded.iat ? Number(decoded.iat) * 1000 : 0));
  const tenantKickMs = tenant.last_kicked_at ? Date.parse(tenant.last_kicked_at) : NaN;
  if (Number.isFinite(tenantKickMs) && tokenIssuedMs > 0 && tokenIssuedMs < tenantKickMs) {
    return { revokedDevice: true, kickedBy: tenant.last_kicked_by || "Super Admin" };
  }

  const { ip, location } = getClientMeta(req);
  const hdrHwid = String(req.headers["x-device-hwid"] || "").trim();
  const hdrDevName = String(req.headers["x-device-name"] || "").trim();
  const hdrClientType = String(req.headers["x-client-type"] || "").trim();
  let effectiveHwid = hdrHwid;

  if (decoded.deviceId && !isWebDevice(decoded.deviceId, "")) {
    const dev = await db
      .prepare("SELECT id, is_active, device_name, hwid, client_type, kicked_by FROM devices WHERE tenant_id = ? AND device_id = ?")
      .get(tenant.id, decoded.deviceId);
    if (dev && !dev.is_active) {
      return { revokedDevice: true, kickedBy: dev.kicked_by || tenant.last_kicked_by || "Super Admin" };
    }
    if (dev) {
      effectiveHwid = dev.hwid || hdrHwid;
      const nextDevName = hdrDevName || dev.device_name || "Browser Extension";
      const nextHwid = dev.hwid || hdrHwid || "";
      const nextClientType = hdrClientType || dev.client_type || detectClientType({ deviceId: decoded.deviceId, deviceName: nextDevName, hwid: nextHwid });
      await db.prepare("UPDATE devices SET last_seen_at = ?, ip_address = ?, location = ?, device_name = ?, hwid = ?, client_type = ? WHERE id = ?")
        .run(nowIso, ip, location, nextDevName, nextHwid, nextClientType, dev.id);
    }
  }

  const banHit = await checkAccessBans({ tenantId: tenant.id, ip, hwid: effectiveHwid, role: user.role });
  if (banHit) {
    return { banned: banHit };
  }

  await db.prepare("UPDATE tenants SET last_active_at = ? WHERE id = ?").run(nowIso, tenant.id);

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
  if (ctx.banned) {
    sendJson(res, 403, {
      success: false,
      code: ctx.banned.code,
      banned_by: ctx.banned.banned_by,
      reason: ctx.banned.reason,
      error: ctx.banned.error
    });
    return null;
  }
  if (ctx.revokedDevice) {
    const actor = ctx.kickedBy || "Super Admin";
    sendJson(res, 401, {
      success: false,
      code: "DEVICE_REVOKED",
      kicked_by: actor,
      error: `Akun Anda di Keluarkan Paksa Oleh ${actor}`
    });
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

function affectedRows(result) {
  return Number(result?.changes ?? result?.meta?.changes ?? 0);
}

/**
 * Verifikasi pembayaran langsung ke iPaymu (bukan percaya isi webhook/klien).
 * Masa aktif hanya ditambah jika: status berhasil, ReferenceId = invoice,
 * nominal >= harga paket, dan invoice belum pernah dibayar (atomic update).
 */
const ORDER_EXPIRE_MS = 24 * 60 * 60 * 1000;

async function expireStalePendingOrders(tenantId = null) {
  const cutoffIso = new Date(Date.now() - ORDER_EXPIRE_MS).toISOString();
  if (tenantId) {
    await db
      .prepare("UPDATE orders SET status = 'CANCELLED' WHERE tenant_id = ? AND status = 'PENDING' AND created_at <= ?")
      .run(tenantId, cutoffIso);
  } else {
    await db
      .prepare("UPDATE orders SET status = 'CANCELLED' WHERE status = 'PENDING' AND created_at <= ?")
      .run(cutoffIso);
  }
}

async function verifyAndSettleOrder(order, trxIdHint = "") {
  if (!order || order.status === "PAID") return { order, verified: order?.status === "PAID" };
  if (order.status === "PENDING") {
    const createdMs = Date.parse(order.created_at || "");
    if (Number.isFinite(createdMs) && Date.now() - createdMs >= ORDER_EXPIRE_MS) {
      await db.prepare("UPDATE orders SET status = 'CANCELLED' WHERE id = ? AND status = 'PENDING'").run(order.id);
      const cancelled = await db.prepare("SELECT * FROM orders WHERE id = ?").get(order.id);
      return { order: cancelled || { ...order, status: "CANCELLED" }, verified: false, reason: "Tagihan telah melewati batas waktu 1x24 jam dan dibatalkan otomatis." };
    }
  }
  if (order.status === "CANCELLED") {
    return { order, verified: false, reason: "Transaksi telah dibatalkan." };
  }
  if (!paymentGateway || !paymentGateway.isConfigured || typeof paymentGateway.checkTransaction !== "function") {
    return { order, verified: false, reason: "Gateway pembayaran belum dikonfigurasi." };
  }
  const trxId = String(trxIdHint || order.external_ref || "").trim();
  if (!trxId) return { order, verified: false, reason: "Pembayaran belum dilakukan." };

  let trx;
  try {
    trx = await paymentGateway.checkTransaction(trxId);
  } catch (err) {
    return { order, verified: false, reason: err.message };
  }

  if (trx.referenceId !== order.id) {
    return { order, verified: false, reason: "Transaksi tidak cocok dengan invoice ini." };
  }

  const resolvedMethod = String(trx.paymentMethod || "").trim();
  if (trx.state === "PAID") {
    if (!(Number(trx.amount) + 0.5 >= Number(order.amount))) {
      return { order, verified: false, reason: "Nominal pembayaran tidak sesuai." };
    }
    const upd = await db.prepare(
      `UPDATE orders
       SET status = 'PAID', paid_at = ?, external_ref = ?,
           payment_method = CASE WHEN ? <> '' THEN ? ELSE payment_method END
       WHERE id = ? AND status <> 'PAID'`
    ).run(new Date().toISOString(), trx.transactionId || trxId, resolvedMethod, resolvedMethod, order.id);
    if (affectedRows(upd) > 0) {
      await activatePlanForTenant(order.tenant_id, order.duration_days || 30);
    }
  } else if (trx.state === "EXPIRED" || trx.state === "FAILED") {
    await db.prepare(
      `UPDATE orders
       SET status = ?, external_ref = ?,
           payment_method = CASE WHEN ? <> '' THEN ? ELSE payment_method END
       WHERE id = ? AND status = 'PENDING'`
    ).run(trx.state, trx.transactionId || trxId, resolvedMethod, resolvedMethod, order.id);
  } else if (!order.external_ref || resolvedMethod) {
    await db.prepare(
      `UPDATE orders
       SET external_ref = CASE WHEN COALESCE(external_ref, '') = '' THEN ? ELSE external_ref END,
           payment_method = CASE WHEN ? <> '' THEN ? ELSE payment_method END
       WHERE id = ? AND status = 'PENDING'`
    ).run(trx.transactionId || trxId, resolvedMethod, resolvedMethod, order.id);
  }

  const fresh = await db.prepare("SELECT * FROM orders WHERE id = ?").get(order.id);
  return { order: fresh, verified: fresh?.status === "PAID", state: trx.state };
}

  return async function handleApi(req, res, urlObj, body) {
  const pathname = urlObj.pathname;
  const method = req.method.toUpperCase();

  // ── 1. Public: Packages (Pro 3 Hari, 7 Hari, 30 Hari) ────────────────────
  if (method === "GET" && pathname === "/api/saas/plans") {
    const accountType = String(urlObj.searchParams.get("account_type") || "INSTANSI").toUpperCase() === "PERSONAL"
      ? "PERSONAL"
      : "INSTANSI";
    return sendJson(res, 200, {
      success: true,
      accountType,
      plans: getPackagesForAccountType(accountType)
    });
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

  // ── 2. Public: Register Puskesmas / Rumah Sakit / Personal ──────────────
  if (method === "POST" && pathname === "/api/saas/auth/register") {
    try {
      const encoAccess = await db.prepare("SELECT allow_register, notice_message FROM app_access_controls WHERE app_key = 'enco' LIMIT 1").get();
      if (encoAccess && Number(encoAccess.allow_register) === 0) {
        return sendJson(res, 403, {
          success: false,
          error: String(encoAccess.notice_message || "").trim() || "Pendaftaran ENCO sedang ditutup sementara."
        });
      }
    } catch (_) {}
    const accountType = String(body.account_type || "INSTANSI").toUpperCase() === "PERSONAL" ? "PERSONAL" : "INSTANSI";
    const instansiType = accountType === "INSTANSI"
      ? (String(body.instansi_type || "PUSKESMAS").toUpperCase() === "RUMAH_SAKIT" ? "RUMAH_SAKIT" : "PUSKESMAS")
      : "";
    const address = String(body.address || "").trim();
    const rawName = String(body.puskesmas_name || body.tenant_name || body.hospital_name || "").trim();
    const fullName = String(body.full_name || rawName || "").trim();
    const puskesmasName = accountType === "PERSONAL" ? fullName : rawName;
    const faskesCode = accountType === "INSTANSI" && instansiType === "PUSKESMAS" ? String(body.faskes_code || "").trim() : "";
    const province = String(body.province || "").trim();
    const regency = String(body.regency || "").trim();
    const district = String(body.district || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const repassword = String(body.repassword ?? password);
    const deviceId = String(body.device_id || "").trim();
    const deviceName = String(body.device_name || "Web Browser").trim();
    const hwid = String(body.hwid || req.headers["x-device-hwid"] || "").trim();
    const clientLabel = String(body.client_label || deviceName || "Web Browser").trim();
    const clientType = detectClientType({
      deviceId,
      deviceName,
      clientType: body.client_type || req.headers["x-client-type"],
      hwid,
      userAgent: body.user_agent || req.headers["user-agent"]
    });

    if (accountType === "PERSONAL") {
      if (!email || !password || !repassword || !fullName || !province || !regency || !district || !address) {
        return sendJson(res, 400, {
          success: false,
          error: "Semua field wajib diisi (Nama Lengkap, Email, Password, Re-Password, Provinsi, Kab/Kota, Kecamatan, dan Alamat Lengkap)."
        });
      }
    } else if (!email || !password || !repassword || !province || !regency || !district || !puskesmasName) {
      return sendJson(res, 400, {
        success: false,
        error: instansiType === "RUMAH_SAKIT"
          ? "Semua field wajib diisi (Email, Password, Re-Password, Provinsi, Kab/Kota, Kecamatan, dan Nama Rumah Sakit)."
          : "Semua field wajib diisi (Email, Password, Re-Password, Provinsi, Kab/Kota, Kecamatan, dan Instansi/Puskesmas)."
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

    const { ip: regIp, location: regLocation } = getClientMeta(req, body);
    const regBan = await checkAccessBans({ ip: regIp, hwid, role: "CLIENT" });
    if (regBan) {
      return sendJson(res, 403, { success: false, code: regBan.code, error: regBan.error });
    }

    const exists = await db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (exists) {
      return sendJson(res, 409, { success: false, error: "Email sudah terdaftar." });
    }

    const otpEnabled = Boolean(sendOtpEmail || String(emailConfig.resendApiKey || "").trim());
    if (otpEnabled) {
      const nowMs = Date.now();
      const prevOtp = await db.prepare("SELECT last_sent_at FROM email_otps WHERE email = ?").get(email);
      if (prevOtp && (nowMs - Number(prevOtp.last_sent_at || 0)) < 60000) {
        const waitSec = Math.max(1, Math.ceil((60000 - (nowMs - Number(prevOtp.last_sent_at))) / 1000));
        return sendJson(res, 429, { success: false, error: `Tunggu ${waitSec} detik sebelum meminta kode OTP baru.` });
      }
      const otpCode = generateOtpCode();
      const otpHash = hashOtpCode(email, otpCode);
      const pendingPayload = JSON.stringify({
        accountType,
        instansiType,
        address,
        puskesmasName,
        faskesCode,
        province,
        regency,
        district,
        fullName,
        email,
        passwordHash: hashPassword(password),
        deviceId,
        deviceName,
        hwid,
        clientLabel,
        clientType,
        regIp,
        regLocation,
        userAgent: body.user_agent || req.headers["user-agent"] || ""
      });
      const mailRes = await dispatchOtpEmail({ toEmail: email, otpCode, puskesmasName });
      if (!mailRes.ok) {
        return sendJson(res, 502, { success: false, error: `Gagal mengirim email OTP: ${mailRes.error || "coba lagi."}` });
      }
      await db.prepare(`
        INSERT INTO email_otps (email, otp_hash, payload_json, attempts, last_sent_at, expires_at)
        VALUES (?, ?, ?, 0, ?, ?)
        ON CONFLICT(email) DO UPDATE SET
          otp_hash = excluded.otp_hash,
          payload_json = excluded.payload_json,
          attempts = 0,
          last_sent_at = excluded.last_sent_at,
          expires_at = excluded.expires_at
      `).run(email, otpHash, pendingPayload, nowMs, nowMs + 10 * 60 * 1000);

      return sendJson(res, 200, {
        success: true,
        requiresOtp: true,
        email,
        expiresInSec: 600,
        message: `Kode OTP 6 digit telah dikirim ke ${email}.`
      });
    }

    const nowIso = new Date().toISOString();
    const tenantId = crypto.randomUUID();
    const userId = crypto.randomUUID();

    // Akun baru langsung berstatus EXPIRED sampai memilih & mengaktifkan paket 3/7/30 hari
    await db.prepare(`
      INSERT INTO tenants (id, name, faskes_code, plan, status, expires_at, max_devices, province, regency, district, account_type, instansi_type, address, created_at)
      VALUES (?, ?, ?, 'PRO', 'ACTIVE', ?, 5, ?, ?, ?, ?, ?, ?, ?)
    `).run(tenantId, puskesmasName, faskesCode, nowIso, province, regency, district, accountType, instansiType, address, nowIso);

    await db.prepare(`
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 'CLIENT', 1, ?)
    `).run(userId, tenantId, email, hashPassword(password), fullName, nowIso);

    const webRegister = isWebDevice(deviceId, deviceName);
    if (deviceId && !webRegister) {
      await db.prepare(`
        INSERT INTO devices (id, tenant_id, user_id, device_id, device_name, hwid, client_type, ip_address, location, last_seen_at, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(crypto.randomUUID(), tenantId, userId, deviceId, deviceName, hwid, clientType, regIp, regLocation, nowIso);
    }
    await recordLoginHistory({
      tenantId,
      userId,
      email,
      deviceId,
      deviceName: webRegister ? clientLabel : deviceName,
      hwid,
      ip: regIp,
      location: regLocation,
      clientType,
      userAgent: body.user_agent || req.headers["user-agent"] || ""
    });

    const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
    const entitlement = computeEntitlement(tenant, 0, "CLIENT");
    const token = signJwt({ userId, tenantId, role: "CLIENT", deviceId: (!webRegister && deviceId) ? deviceId : null });
    const annBundle = await getAnnouncementsForTenant(tenantId);

    return sendJson(res, 201, {
      success: true,
      token,
      user: { id: userId, email, full_name: fullName, role: "CLIENT" },
      tenant: {
        id: tenant.id,
        name: tenant.name,
        faskes_code: tenant.faskes_code,
        account_type: tenant.account_type || "INSTANSI",
        instansi_type: tenant.instansi_type || "PUSKESMAS",
        address: tenant.address || ""
      },
      entitlement,
      announcement: annBundle.announcement,
      announcements: annBundle.announcements
    }, { "Set-Cookie": buildSessionCookie(token, 7 * 86400, req) });
  }

  if (method === "POST" && pathname === "/api/saas/auth/register/verify-otp") {
    try {
      const encoAccess = await db.prepare("SELECT allow_register, notice_message FROM app_access_controls WHERE app_key = 'enco' LIMIT 1").get();
      if (encoAccess && Number(encoAccess.allow_register) === 0) {
        return sendJson(res, 403, {
          success: false,
          error: String(encoAccess.notice_message || "").trim() || "Pendaftaran ENCO sedang ditutup sementara."
        });
      }
    } catch (_) {}
    const email = String(body?.email || "").trim().toLowerCase();
    const otp = String(body?.otp || "").trim();
    if (!email || !/^\d{6}$/.test(otp)) {
      return sendJson(res, 400, { success: false, error: "Masukkan 6 digit kode OTP yang valid." });
    }
    const row = await db.prepare("SELECT * FROM email_otps WHERE email = ?").get(email);
    if (!row) {
      return sendJson(res, 400, { success: false, error: "Kode OTP tidak ditemukan atau sudah digunakan. Silakan daftar ulang." });
    }
    if (Date.now() > Number(row.expires_at || 0)) {
      await db.prepare("DELETE FROM email_otps WHERE email = ?").run(email);
      return sendJson(res, 400, { success: false, error: "Kode OTP sudah kedaluwarsa. Silakan kirim ulang kode." });
    }
    if (Number(row.attempts || 0) >= 5) {
      await db.prepare("DELETE FROM email_otps WHERE email = ?").run(email);
      return sendJson(res, 429, { success: false, error: "Terlalu banyak percobaan salah. Silakan daftar ulang." });
    }
    const expectedHash = String(row.otp_hash || "");
    const actualHash = hashOtpCode(email, otp);
    const a = Buffer.from(actualHash);
    const b = Buffer.from(expectedHash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      await db.prepare("UPDATE email_otps SET attempts = attempts + 1 WHERE email = ?").run(email);
      return sendJson(res, 400, { success: false, error: "Kode OTP salah. Periksa kembali email Anda." });
    }

    let pending = null;
    try { pending = JSON.parse(row.payload_json || "{}"); } catch (_) {}
    if (!pending || !pending.email || !pending.passwordHash) {
      await db.prepare("DELETE FROM email_otps WHERE email = ?").run(email);
      return sendJson(res, 400, { success: false, error: "Data pendaftaran tidak valid. Silakan ulangi." });
    }

    const exists = await db.prepare("SELECT id FROM users WHERE email = ?").get(pending.email);
    if (exists) {
      await db.prepare("DELETE FROM email_otps WHERE email = ?").run(email);
      return sendJson(res, 409, { success: false, error: "Email sudah terdaftar." });
    }

    await db.prepare("DELETE FROM email_otps WHERE email = ?").run(email);
    const nowIso = new Date().toISOString();
    const tenantId = crypto.randomUUID();
    const userId = crypto.randomUUID();

    await db.prepare(`
      INSERT INTO tenants (id, name, faskes_code, plan, status, expires_at, max_devices, province, regency, district, account_type, instansi_type, address, created_at)
      VALUES (?, ?, ?, 'PRO', 'ACTIVE', ?, 5, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tenantId,
      pending.puskesmasName,
      pending.faskesCode || "",
      nowIso,
      pending.province,
      pending.regency,
      pending.district,
      pending.accountType || "INSTANSI",
      pending.instansiType || (pending.accountType === "PERSONAL" ? "" : "PUSKESMAS"),
      pending.address || "",
      nowIso
    );

    await db.prepare(`
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 'CLIENT', 1, ?)
    `).run(userId, tenantId, pending.email, pending.passwordHash, pending.fullName || pending.puskesmasName, nowIso);

    const webRegister = isWebDevice(pending.deviceId, pending.deviceName);
    if (pending.deviceId && !webRegister) {
      await db.prepare(`
        INSERT INTO devices (id, tenant_id, user_id, device_id, device_name, hwid, client_type, ip_address, location, last_seen_at, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(crypto.randomUUID(), tenantId, userId, pending.deviceId, pending.deviceName, pending.hwid || "", pending.clientType || "WEB", pending.regIp || "", pending.regLocation || "", nowIso);
    }
    await recordLoginHistory({
      tenantId,
      userId,
      email: pending.email,
      deviceId: pending.deviceId || "",
      deviceName: webRegister ? (pending.clientLabel || pending.deviceName) : pending.deviceName,
      hwid: pending.hwid || "",
      ip: pending.regIp || "",
      location: pending.regLocation || "",
      clientType: pending.clientType || "WEB",
      userAgent: pending.userAgent || ""
    });

    const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
    const entitlement = computeEntitlement(tenant, 0, "CLIENT");
    const token = signJwt({ userId, tenantId, role: "CLIENT", deviceId: (!webRegister && pending.deviceId) ? pending.deviceId : null });
    const annBundle = await getAnnouncementsForTenant(tenantId);

    return sendJson(res, 201, {
      success: true,
      token,
      user: { id: userId, email: pending.email, full_name: pending.fullName || pending.puskesmasName, role: "CLIENT" },
      tenant: {
        id: tenant.id,
        name: tenant.name,
        faskes_code: tenant.faskes_code,
        account_type: tenant.account_type || "INSTANSI",
        instansi_type: tenant.instansi_type || "PUSKESMAS",
        address: tenant.address || ""
      },
      entitlement,
      announcement: annBundle.announcement,
      announcements: annBundle.announcements
    }, { "Set-Cookie": buildSessionCookie(token, 7 * 86400, req) });
  }

  if (method === "POST" && pathname === "/api/saas/auth/register/resend-otp") {
    const email = String(body?.email || "").trim().toLowerCase();
    if (!email) return sendJson(res, 400, { success: false, error: "Email wajib diisi." });
    const row = await db.prepare("SELECT * FROM email_otps WHERE email = ?").get(email);
    if (!row) return sendJson(res, 400, { success: false, error: "Sesi pendaftaran tidak ditemukan. Silakan daftar ulang." });
    const nowMs = Date.now();
    const elapsed = nowMs - Number(row.last_sent_at || 0);
    if (elapsed < 60000) {
      const waitSec = Math.max(1, Math.ceil((60000 - elapsed) / 1000));
      return sendJson(res, 429, { success: false, error: `Tunggu ${waitSec} detik sebelum kirim ulang OTP.` });
    }
    let pending = {};
    try { pending = JSON.parse(row.payload_json || "{}"); } catch (_) {}
    const otpCode = generateOtpCode();
    const mailRes = await dispatchOtpEmail({ toEmail: email, otpCode, puskesmasName: pending.puskesmasName });
    if (!mailRes.ok) {
      return sendJson(res, 502, { success: false, error: `Gagal mengirim ulang OTP: ${mailRes.error || "coba lagi."}` });
    }
    await db.prepare(`
      UPDATE email_otps SET otp_hash = ?, attempts = 0, last_sent_at = ?, expires_at = ?
      WHERE email = ?
    `).run(hashOtpCode(email, otpCode), nowMs, nowMs + 10 * 60 * 1000, email);
    return sendJson(res, 200, { success: true, message: `Kode OTP baru telah dikirim ke ${email}.` });
  }

  // ── 3. Public: Login (Web & Ekstensi) ────────────────────────────────────
  if (method === "POST" && pathname === "/api/saas/auth/login") {
    const email = String(body.email || "").trim().toLowerCase();
    const { ip: rateIp } = getClientMeta(req);
    if (!checkLoginRateLimit(`ip:${rateIp}`, 25, 5 * 60 * 1000) || (email && !checkLoginRateLimit(`em:${email}`, 12, 5 * 60 * 1000))) {
      return sendJson(res, 429, { success: false, error: "Terlalu banyak percobaan login. Silakan coba lagi beberapa menit." });
    }
    const password = String(body.password || "");
    const deviceId = String(body.device_id || req.headers["x-device-id"] || "").trim();
    const deviceName = String(body.device_name || req.headers["x-device-name"] || "Browser Extension").trim();
    const hwid = String(body.hwid || req.headers["x-device-hwid"] || "").trim();
    const clientLabel = String(body.client_label || deviceName || "Web Control Panel").trim();
    const clientType = detectClientType({
      deviceId,
      deviceName,
      clientType: body.client_type || req.headers["x-client-type"],
      hwid,
      userAgent: body.user_agent || req.headers["user-agent"]
    });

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
    const roleUpper = String(user.role || "").toUpperCase();
    if (roleUpper === "ENOK") {
      return sendJson(res, 403, { success: false, error: "Akun ini hanya memiliki akses ke aplikasi ENOK." });
    }
    if (roleUpper !== "SUPERADMIN" && roleUpper !== "ADMIN") {
      try {
        const encoAccess = await db.prepare("SELECT allow_login, notice_message FROM app_access_controls WHERE app_key = 'enco' LIMIT 1").get();
        if (encoAccess && Number(encoAccess.allow_login) === 0) {
          return sendJson(res, 403, {
            success: false,
            error: String(encoAccess.notice_message || "").trim() || "Login ENCO sedang ditutup sementara untuk pemeliharaan."
          });
        }
      } catch (_) {}
    }

    const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(user.tenant_id);
    if (!tenant) {
      return sendJson(res, 404, { success: false, error: "Data Puskesmas tidak ditemukan." });
    }

    const usedToday = await getTodayUsageCount(tenant.id);
    const entitlement = computeEntitlement(tenant, usedToday, user.role);
    const { ip, location } = getClientMeta(req, body);

    const existingDevForBan = deviceId && !isWebDevice(deviceId, deviceName)
      ? await db.prepare("SELECT * FROM devices WHERE tenant_id = ? AND device_id = ?").get(tenant.id, deviceId)
      : null;
    const effectiveLoginHwid = existingDevForBan?.hwid || hwid;
    const loginBan = await checkAccessBans({ tenantId: tenant.id, ip, hwid: effectiveLoginHwid, role: user.role });
    if (loginBan) {
      return sendJson(res, 403, {
        success: false,
        code: loginBan.code,
        banned_by: loginBan.banned_by,
        reason: loginBan.reason,
        error: loginBan.error
      });
    }
    if (hwid && hwid !== effectiveLoginHwid) {
      const hwidBan = await checkAccessBans({ tenantId: tenant.id, ip, hwid, role: user.role });
      if (hwidBan) {
        return sendJson(res, 403, {
          success: false,
          code: hwidBan.code,
          banned_by: hwidBan.banned_by,
          reason: hwidBan.reason,
          error: hwidBan.error
        });
      }
    }

    if (entitlement.isSuspended) {
      return sendJson(res, 403, {
        success: false,
        code: "ACCOUNT_SUSPENDED",
        banned_by: "Super Admin",
        reason: "Akun dinonaktifkan",
        error: formatBanMessage({ bannedBy: "Super Admin", reason: "Akun dinonaktifkan" })
      });
    }

    const now = new Date().toISOString();
    const webLogin = isWebDevice(deviceId, deviceName);
    if (deviceId && !webLogin) {
      const isSuper = String(user.role || "").toUpperCase() === "SUPERADMIN";
      const forceKick = body.force_kick === true || body.forceKick === true || body.force_kick === 1 || body.force_kick === "1";

      if (!isSuper && entitlement.maxDevices !== null) {
        // Opsi 1: Auto-release perangkat lain yang sudah offline > 3 menit agar tidak nyangkut
        const staleCutoffIso = new Date(Date.now() - 3 * 60 * 1000).toISOString();
        await db
          .prepare(`
            UPDATE devices
            SET is_active = 0, kicked_by = 'auto-offline', kicked_at = ?
            WHERE user_id = ?
              AND is_active = 1
              AND device_id != ?
              AND device_id NOT LIKE 'web-%'
              AND device_name != 'Web Control Panel'
              AND (last_seen_at IS NULL OR last_seen_at = '' OR last_seen_at < ?)
          `)
          .run(now, user.id, deviceId, staleCutoffIso);

        // Opsi 2: Jika masih ada perangkat lain yang benar-benar online, minta konfirmasi kick
        const activeOtherDevices = await db
          .prepare(`
            SELECT id, device_name, hwid, ip_address, location, last_seen_at, client_type
            FROM devices
            WHERE user_id = ?
              AND is_active = 1
              AND device_id != ?
              AND device_id NOT LIKE 'web-%'
              AND device_name != 'Web Control Panel'
            ORDER BY last_seen_at DESC
          `)
          .all(user.id, deviceId);

        if (activeOtherDevices.length >= entitlement.maxDevices) {
          if (forceKick) {
            await db
              .prepare(`
                UPDATE devices
                SET is_active = 0, kicked_by = 'user-takeover', kicked_at = ?
                WHERE user_id = ?
                  AND is_active = 1
                  AND device_id != ?
                  AND device_id NOT LIKE 'web-%'
                  AND device_name != 'Web Control Panel'
              `)
              .run(now, user.id, deviceId);
          } else {
            const firstDev = activeOtherDevices[0]?.device_name || "perangkat lain";
            return sendJson(res, 403, {
              success: false,
              code: "DEVICE_LIMIT_REACHED",
              canForceKick: true,
              error: `Akun sedang digunakan di ${firstDev}. Keluarkan perangkat tersebut dan lanjut masuk di sini?`,
              maxDevices: entitlement.maxDevices,
              activeDevices: activeOtherDevices
            });
          }
        }
      }

      const existingDev = await db.prepare("SELECT * FROM devices WHERE tenant_id = ? AND device_id = ?")
        .get(tenant.id, deviceId);

      if (existingDev) {
        await db.prepare("UPDATE devices SET user_id = ?, device_name = ?, hwid = ?, client_type = ?, ip_address = ?, location = ?, last_seen_at = ?, is_active = 1, kicked_by = '', kicked_at = NULL WHERE id = ?")
          .run(user.id, deviceName, existingDev.hwid || hwid || "", clientType, ip, location, now, existingDev.id);
      } else {
        await db.prepare(`
          INSERT INTO devices (id, tenant_id, user_id, device_id, device_name, hwid, client_type, ip_address, location, last_seen_at, is_active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(crypto.randomUUID(), tenant.id, user.id, deviceId, deviceName, hwid, clientType, ip, location, now);
      }
    }

    await recordLoginHistory({
      tenantId: tenant.id,
      userId: user.id,
      email: user.email,
      deviceId,
      deviceName: webLogin ? clientLabel : deviceName,
      hwid,
      ip,
      location,
      clientType,
      userAgent: body.user_agent || req.headers["user-agent"] || ""
    });

    await db.prepare("UPDATE tenants SET last_active_at = ? WHERE id = ?").run(now, tenant.id);

    const ttlSec = body.remember_me ? 30 * 86400 : 7 * 86400;
    const token = signJwt({ userId: user.id, tenantId: tenant.id, role: user.role, deviceId: (!webLogin && deviceId) ? deviceId : null }, ttlSec);
    const annBundle = await getAnnouncementsForTenant(tenant.id);
    return sendJson(res, 200, {
      success: true,
      token,
      user: { id: user.id, email: user.email, full_name: user.full_name, role: user.role },
      tenant: { id: tenant.id, name: tenant.name, faskes_code: tenant.faskes_code },
      entitlement,
      announcement: annBundle.announcement,
      announcements: annBundle.announcements
    }, { "Set-Cookie": buildSessionCookie(token, ttlSec, req) });
  }

  // ── 4. Auth: Live Entitlement & Info Akun ────────────────────────────────
  if (method === "GET" && pathname === "/api/saas/entitlement") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const isSuper = String(ctx.user.role || "").toUpperCase() === "SUPERADMIN";
    const devices = isSuper
      ? await db.prepare("SELECT id, device_id, device_name, hwid, client_type, ip_address, location, last_seen_at FROM devices WHERE tenant_id = ? AND is_active = 1 AND device_id NOT LIKE 'web-%' AND device_name != 'Web Control Panel' ORDER BY last_seen_at DESC")
          .all(ctx.tenant.id)
      : await db.prepare("SELECT id, device_id, device_name, hwid, client_type, ip_address, location, last_seen_at FROM devices WHERE tenant_id = ? AND user_id = ? AND is_active = 1 AND device_id NOT LIKE 'web-%' AND device_name != 'Web Control Panel' ORDER BY last_seen_at DESC")
          .all(ctx.tenant.id, ctx.user.id);
    const annBundle = await getAnnouncementsForTenant(ctx.tenant.id);

    return sendJson(res, 200, {
      success: true,
      user: { id: ctx.user.id, email: ctx.user.email, full_name: ctx.user.full_name, role: ctx.user.role },
      tenant: {
        id: ctx.tenant.id,
        name: ctx.tenant.name,
        faskes_code: ctx.tenant.faskes_code,
        account_type: ctx.tenant.account_type || "INSTANSI",
        instansi_type: ctx.tenant.instansi_type || "PUSKESMAS",
        address: ctx.tenant.address || ""
      },
      entitlement: ctx.entitlement,
      devices,
      announcement: annBundle.announcement,
      announcements: annBundle.announcements
    });
  }

  // ── 4b. Auth: Ganti Password ─────────────────────────────────────────────
  if (method === "PATCH" && pathname === "/api/saas/auth/avatar") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const allowed = new Set(["default", "m1", "m2", "m3", "m4", "m5", "f1", "f2", "f3", "f4", "f5"]);
    const raw = String(body.avatar_id || body.avatarId || "default").trim().toLowerCase();
    const avatarId = allowed.has(raw) ? raw : "default";
    await db.prepare("UPDATE users SET avatar_id = ? WHERE id = ?").run(avatarId, ctx.user.id);
    return sendJson(res, 200, { success: true, avatar_id: avatarId });
  }

  if (method === "POST" && pathname === "/api/saas/auth/change-password") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const oldPassword = String(body.old_password || "");
    const newPassword = String(body.new_password || "");
    const confirmPassword = String(body.confirm_password ?? newPassword);

    if (!oldPassword || !newPassword) {
      return sendJson(res, 400, { success: false, error: "Password lama dan password baru wajib diisi." });
    }
    const pwErr = validateStrongPassword(newPassword);
    if (pwErr) {
      return sendJson(res, 400, { success: false, error: pwErr });
    }
    if (newPassword !== confirmPassword) {
      return sendJson(res, 400, { success: false, error: "Konfirmasi password baru tidak cocok." });
    }
    if (!verifyPassword(oldPassword, ctx.user.password_hash)) {
      return sendJson(res, 401, { success: false, error: "Password lama tidak sesuai." });
    }

    const nowIso = new Date().toISOString();
    await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(newPassword), ctx.user.id);
    await db.prepare("UPDATE tenants SET last_kicked_at = ?, last_kicked_by = ? WHERE id = ?")
      .run(nowIso, "Ganti Password", ctx.tenant.id);
    return sendJson(res, 200, { success: true, message: "Password berhasil diperbarui. Silakan login kembali." }, {
      "Set-Cookie": buildClearSessionCookie(req)
    });
  }

  // ── 4c. Auth: Logout Perangkat Ekstensi & Hapus Cookie Web ───────────────
  if (method === "POST" && pathname === "/api/saas/auth/logout") {
    const authHeader = req.headers.authorization || "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (bearer) {
      const ctx = await getAuthContext(req);
      if (ctx && !ctx.revokedDevice && !ctx.banned && ctx.user && ctx.tenant) {
        if (ctx.deviceId) {
          await db.prepare("UPDATE devices SET is_active = 0, kicked_by = '', kicked_at = NULL WHERE tenant_id = ? AND device_id = ?")
            .run(ctx.tenant.id, ctx.deviceId);
        }
        await db.prepare("UPDATE tenants SET last_active_at = NULL WHERE id = ?").run(ctx.tenant.id);
      }
    }
    return sendJson(res, 200, { success: true }, { "Set-Cookie": buildClearSessionCookie(req) });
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
    const updatedEntitlement = computeEntitlement(ctx.tenant, updatedUsage, ctx.user.role);
    return sendJson(res, 200, { success: true, entitlement: updatedEntitlement });
  }

  function computeEntryDedupKey(item) {
    const cleanTicket = String(item?.no_tiket || item?.nomor_tiket || item?.ticketNumber || "").trim().toUpperCase();
    if (cleanTicket) return `T:${cleanTicket}`;
    const rawNik = String(item?.nik || "").trim();
    const cleanNik = rawNik.replace(/\D/g, "") || rawNik;
    if (!cleanNik) return "";
    const tglPel = String(item?.tanggal_pelayanan || item?.attendDate || "").trim().slice(0, 10);
    const tglDaf = String(item?.tanggal_daftar || "").trim().slice(0, 10);
    return `N:${cleanNik}:${tglPel || tglDaf || "ANY"}`;
  }

  // ── 6. Auth: Rekam Hasil Entry Pasien (Single & Batch, Anti-Duplikat) ────
  if (method === "POST" && (pathname === "/api/saas/sync-patient" || pathname === "/api/saas/sync-patients-batch")) {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    if (!ctx.entitlement.canOperate) {
      return sendJson(res, 403, {
        success: false,
        code: "SUBSCRIPTION_EXPIRED",
        error: "Masa aktif paket telah habis. Silakan perpanjang paket terlebih dahulu."
      });
    }

    const list = pathname.endsWith("-batch")
      ? (Array.isArray(body.patients) ? body.patients : [])
      : [body];
    if (list.length > 500) {
      return sendJson(res, 400, {
        success: false,
        error: "Maksimal 500 data pasien per batch."
      });
    }

    const now = new Date().toISOString();
    if (entryStore) {
      const normalized = [];
      let skipped = 0;
      for (const item of list) {
        if (!item || (!item.nik && !item.nama && !item.no_tiket && !item.nomor_tiket)) continue;
        const statusPelayanan = String(item.status_pelayanan || "").trim();
        // Hanya rekam data yang sudah selesai diperiksa / selesai pelayanan
        if (!statusPelayanan.toLowerCase().includes("selesai")) {
          skipped++;
          continue;
        }
        const rawDetails = item.raw_details
          ? (typeof item.raw_details === "string" ? item.raw_details : JSON.stringify(item.raw_details))
          : "";
        normalized.push({
          user_id: ctx.user.id,
          petugas_name: String(item.petugas_enco || item.petugas_name || ctx.user.full_name || "").trim(),
          nik: String(item.nik || "").trim(),
          nama: String(item.nama || item.name || "").trim(),
          kategori: String(item.kategori || item.category || "UMUM").trim().toUpperCase(),
          no_tiket: String(item.no_tiket || item.nomor_tiket || item.ticketNumber || "").trim(),
          status_pendaftaran: String(item.status_pendaftaran || "Sudah Terdaftar").trim(),
          status_pelayanan: statusPelayanan,
          tanggal_daftar: String(item.tanggal_daftar || "").trim().slice(0, 10),
          tanggal_pelayanan: String(item.tanggal_pelayanan || item.attendDate || "").trim().slice(0, 10),
          tanggal_lahir: String(item.tanggal_lahir || item.tgl_lahir || item.birthDate || "").trim().slice(0, 10),
          umur: String(item.umur || item.age || "").trim(),
          jenis_kelamin: String(item.jenis_kelamin || item.jk || item.gender || "").trim(),
          kategori_usia: String(item.kategori_usia || item.age_category || item.ageCategory || "").trim(),
          pemeriksaan: item.pemeriksaan ? (typeof item.pemeriksaan === "string" ? item.pemeriksaan : JSON.stringify(item.pemeriksaan)) : "",
          raw_details: rawDetails,
          dedup_key: computeEntryDedupKey(item)
        });
      }
      if (normalized.length === 0) {
        return sendJson(res, 200, { success: true, inserted: 0, updated: 0, skipped, total: 0, storage: "r2" });
      }
      const { inserted, updated, summaries } = await entryStore.upsertEntries(ctx.tenant.id, normalized, now);
      const summaryStmt = db.prepare(`
        INSERT INTO entry_daily_summary (tenant_id, entry_date, total_count, selesai_count, last_entry_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, entry_date) DO UPDATE SET
          total_count = excluded.total_count,
          selesai_count = excluded.selesai_count,
          last_entry_at = excluded.last_entry_at
      `);
      for (const s of summaries) {
        await summaryStmt.run(ctx.tenant.id, s.entryDate, s.totalCount, s.selesaiCount, s.lastEntryAt);
      }
      return sendJson(res, 200, { success: true, inserted, updated, skipped, total: inserted + updated, storage: "r2" });
    }

    const insertStmt = db.prepare(`
      INSERT INTO entry_logs (
        id, tenant_id, user_id, petugas_name, nik, nama, kategori, no_tiket,
        status_pendaftaran, status_pelayanan, tanggal_daftar, tanggal_pelayanan, raw_details, dedup_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateStmt = db.prepare(`
      UPDATE entry_logs
      SET petugas_name = CASE WHEN ? != '' THEN ? ELSE petugas_name END,
          nik = CASE WHEN ? != '' THEN ? ELSE nik END,
          nama = CASE WHEN ? != '' THEN ? ELSE nama END,
          kategori = CASE WHEN ? != '' THEN ? ELSE kategori END,
          no_tiket = CASE WHEN ? != '' THEN ? ELSE no_tiket END,
          status_pendaftaran = CASE WHEN ? != '' THEN ? ELSE status_pendaftaran END,
          status_pelayanan = CASE WHEN ? != '' THEN ? ELSE status_pelayanan END,
          tanggal_daftar = CASE WHEN ? != '' THEN ? ELSE tanggal_daftar END,
          tanggal_pelayanan = CASE WHEN ? != '' THEN ? ELSE tanggal_pelayanan END,
          raw_details = CASE WHEN ? != '' THEN ? ELSE raw_details END,
          dedup_key = CASE WHEN ? != '' THEN ? ELSE dedup_key END
      WHERE id = ?
    `);

    let inserted = 0;
    let updated = 0;
    for (const item of list) {
      if (!item || (!item.nik && !item.nama && !item.no_tiket && !item.nomor_tiket)) continue;
      const petugas = String(item.petugas_enco || item.petugas_name || ctx.user.full_name || "").trim();
      const nik = String(item.nik || "").trim();
      const nama = String(item.nama || item.name || "").trim();
      const kategori = String(item.kategori || item.category || "UMUM").trim().toUpperCase();
      const noTiket = String(item.no_tiket || item.nomor_tiket || item.ticketNumber || "").trim();
      const statusPendaftaran = String(item.status_pendaftaran || "Sudah Terdaftar").trim();
      const statusPelayanan = String(item.status_pelayanan || "").trim();
      const tglDaftar = String(item.tanggal_daftar || "").trim().slice(0, 10);
      const tglPelayanan = String(item.tanggal_pelayanan || item.attendDate || "").trim().slice(0, 10);
      const rawDetails = item.raw_details ? (typeof item.raw_details === "string" ? item.raw_details : JSON.stringify(item.raw_details)) : "";
      const dedupKey = computeEntryDedupKey(item);

      let existing = null;
      if (dedupKey) {
        existing = await db
          .prepare("SELECT id FROM entry_logs WHERE tenant_id = ? AND dedup_key = ? LIMIT 1")
          .get(ctx.tenant.id, dedupKey);
        if (!existing && noTiket) {
          existing = await db
            .prepare("SELECT id FROM entry_logs WHERE tenant_id = ? AND UPPER(no_tiket) = ? LIMIT 1")
            .get(ctx.tenant.id, noTiket.toUpperCase());
        }
      }

      if (existing?.id) {
        await updateStmt.run(
          petugas, petugas,
          nik, nik,
          nama, nama,
          kategori, kategori,
          noTiket, noTiket,
          statusPendaftaran, statusPendaftaran,
          statusPelayanan, statusPelayanan,
          tglDaftar, tglDaftar,
          tglPelayanan, tglPelayanan,
          rawDetails, rawDetails,
          dedupKey, dedupKey,
          existing.id
        );
        updated++;
      } else {
        await insertStmt.run(
          crypto.randomUUID(),
          ctx.tenant.id,
          ctx.user.id,
          petugas,
          nik,
          nama,
          kategori,
          noTiket,
          statusPendaftaran,
          statusPelayanan,
          tglDaftar,
          tglPelayanan,
          rawDetails,
          dedupKey,
          now
        );
        inserted++;
      }
    }

    return sendJson(res, 200, { success: true, inserted, updated, total: inserted + updated });
  }

  function buildEntryFilterSql(alias = "entry_logs", { tenantId = "", q = "", kategori = "", status = "", startDate = "", endDate = "" } = {}) {
    const conds = [];
    const params = [];
    const col = name => `${alias}.${name}`;
    const effDateExpr = `COALESCE(NULLIF(${col("tanggal_pelayanan")}, ''), NULLIF(${col("tanggal_daftar")}, ''), substr(${col("created_at")}, 1, 10))`;

    if (tenantId) {
      conds.push(`${col("tenant_id")} = ?`);
      params.push(tenantId);
    }
    if (q) {
      const like = `%${q.toLowerCase()}%`;
      conds.push(`(LOWER(${col("nama")}) LIKE ? OR ${col("nik")} LIKE ? OR LOWER(${col("no_tiket")}) LIKE ? OR LOWER(${col("petugas_name")}) LIKE ?)`);
      params.push(like, like, like, like);
    }
    if (kategori && kategori !== "ALL") {
      conds.push(`UPPER(${col("kategori")}) = ?`);
      params.push(kategori.toUpperCase());
    }
    if (status === "SELESAI" || status === "DONE") {
      conds.push(`${col("status_pelayanan")} LIKE '%Selesai%'`);
    } else if (status === "BELUM" || status === "OTHER") {
      conds.push(`(${col("status_pelayanan")} IS NULL OR ${col("status_pelayanan")} NOT LIKE '%Selesai%')`);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      conds.push(`${effDateExpr} >= ?`);
      params.push(startDate);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      conds.push(`${effDateExpr} <= ?`);
      params.push(endDate);
    }
    return {
      whereSql: conds.length ? `WHERE ${conds.join(" AND ")}` : "",
      params
    };
  }

  // ── 7. Auth: List & Statistik Hasil Entry (Client hanya lihat data Puskesmas sendiri) ──
  if (method === "GET" && pathname === "/api/saas/entries") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;

    const q = String(urlObj.searchParams.get("q") || "").trim();
    const kategori = String(urlObj.searchParams.get("kategori") || "").trim().toUpperCase();
    const status = String(urlObj.searchParams.get("status") || "").trim().toUpperCase();
    const currentYear = String(new Date().getFullYear());
    const rawYear = String(urlObj.searchParams.get("year") || "").trim();
    const year = /^\d{4}$/.test(rawYear) ? rawYear : currentYear;
    const ageCategory = String(urlObj.searchParams.get("age_category") || "").trim().toUpperCase();
    const gender = String(urlObj.searchParams.get("gender") || "").trim().toUpperCase();
    const startDate = String(urlObj.searchParams.get("start_date") || "").trim();
    const endDate = String(urlObj.searchParams.get("end_date") || "").trim();
    const limit = Math.min(500, Math.max(1, parseInt(urlObj.searchParams.get("limit") || "100", 10) || 100));
    const offset = Math.max(0, parseInt(urlObj.searchParams.get("offset") || "0", 10) || 0);

    if (entryStore) {
      // Hanya tampilkan data yang sudah selesai diperiksa / selesai pelayanan (default: tahun berjalan)
      const allCompleted = await entryStore.queryEntries(ctx.tenant.id, {
        q,
        kategori,
        status: "SELESAI",
        year,
        ageCategory,
        gender,
        startDate,
        endDate,
        limit: 5000,
        offset: 0,
        maxFiles: startDate || endDate || q || ageCategory || gender ? 62 : 31
      });
      const rows = allCompleted.slice(offset, offset + limit);
      const sumRow = await db.prepare(`
        SELECT COALESCE(SUM(selesai_count), 0) AS selesai
        FROM entry_daily_summary
        WHERE tenant_id = ? AND substr(entry_date, 1, 4) = ?
      `).get(ctx.tenant.id, year);
      const yearRows = await db.prepare(`
        SELECT DISTINCT substr(entry_date, 1, 4) AS yr
        FROM entry_daily_summary
        WHERE tenant_id = ?
        ORDER BY yr DESC
      `).all(ctx.tenant.id);
      const availableYears = Array.from(new Set([currentYear, ...yearRows.map(r => String(r.yr || "")).filter(y => /^\d{4}$/.test(y))])).sort((a, b) => b.localeCompare(a));
      const selesaiTotal = Number(sumRow?.selesai || 0);
      return sendJson(res, 200, {
        success: true,
        year,
        availableYears,
        data: rows,
        totalFiltered: allCompleted.length,
        stats: {
          total: selesaiTotal,
          selesai: selesaiTotal,
          usedToday: ctx.entitlement.usedToday
        },
        storage: "r2"
      });
    }

    const { whereSql, params } = buildEntryFilterSql("el", {
      tenantId: ctx.tenant.id,
      q,
      kategori,
      status,
      startDate,
      endDate
    });

    const rows = await db.prepare(`
      SELECT el.id, el.petugas_name, el.nik, el.nama, el.kategori, el.no_tiket,
             el.status_pendaftaran, el.status_pelayanan, el.tanggal_daftar, el.tanggal_pelayanan, el.created_at
      FROM entry_logs el
      ${whereSql}
      ORDER BY COALESCE(NULLIF(el.tanggal_pelayanan, ''), NULLIF(el.tanggal_daftar, ''), substr(el.created_at, 1, 10)) DESC, el.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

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

  // ── 7b. Auth: Hapus Semua Rekam Hasil Entry (wajib konfirmasi "Saya Yakin") ──
  if (method === "DELETE" && pathname === "/api/saas/entries") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const confirmText = String(urlObj.searchParams.get("confirm") || body?.confirm_text || "");
    if (confirmText !== "Saya Yakin") {
      return sendJson(res, 400, {
        success: false,
        error: "Konfirmasi harus diketik persis: Saya Yakin"
      });
    }

    let deletedFiles = 0;
    if (entryStore && typeof entryStore.deleteAllEntries === "function") {
      deletedFiles = await entryStore.deleteAllEntries(ctx.tenant.id);
    }
    try {
      await db.prepare("DELETE FROM entry_daily_summary WHERE tenant_id = ?").run(ctx.tenant.id);
    } catch (_) {}
    await db.prepare("DELETE FROM entry_logs WHERE tenant_id = ?").run(ctx.tenant.id);

    return sendJson(res, 200, {
      success: true,
      deletedFiles,
      message: "Semua data rekam hasil entry berhasil dihapus."
    });
  }

  // ── 7c. Live Chat 2 Arah (User Login <-> Telegram Group Admin) ───────────
  function escapeTgHtml(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  if (method === "GET" && pathname === "/api/saas/chat/messages") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const rows = await db.prepare(`
      SELECT id, sender_role, sender_name, message, created_at
      FROM chat_messages
      WHERE tenant_id = ?
      ORDER BY created_at DESC
      LIMIT 60
    `).all(ctx.tenant.id);
    return sendJson(res, 200, {
      success: true,
      data: rows.reverse()
    });
  }

  if (method === "POST" && pathname === "/api/saas/chat/send") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const text = String(body?.message || "").trim();
    if (!text) {
      return sendJson(res, 400, { success: false, error: "Pesan tidak boleh kosong." });
    }
    if (text.length > 1500) {
      return sendJson(res, 400, { success: false, error: "Pesan maksimal 1500 karakter." });
    }

    const msgId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    let tgMessageId = null;
    const botToken = String(telegramConfig.botToken || "").trim();
    const targetChatId = String(telegramConfig.chatId || "").trim();

    if (botToken && targetChatId) {
      try {
        const tgText = [
          `👤 <b>${escapeTgHtml(ctx.tenant.name || ctx.user.full_name || "Client")}</b>`,
          `📧 ${escapeTgHtml(ctx.user.email || "-")}`,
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
        } else {
          console.warn("[telegram] sendMessage gagal:", tgData?.description || tgRes.status);
        }
      } catch (err) {
        console.warn("[telegram] sendMessage error:", err?.message || err);
      }
    }

    await db.prepare(`
      INSERT INTO chat_messages (id, tenant_id, sender_role, sender_name, message, tg_message_id, created_at)
      VALUES (?, ?, 'USER', ?, ?, ?, ?)
    `).run(msgId, ctx.tenant.id, ctx.tenant.name || ctx.user.full_name || "Client", text, tgMessageId, nowIso);

    return sendJson(res, 200, {
      success: true,
      deliveredToTelegram: Boolean(tgMessageId),
      message: {
        id: msgId,
        sender_role: "USER",
        sender_name: ctx.tenant.name || ctx.user.full_name || "Client",
        message: text,
        created_at: nowIso
      }
    });
  }

  if (method === "POST" && pathname === "/api/saas/telegram/webhook") {
    const expectedSecret = String(telegramConfig.webhookSecret || "").trim();
    if (!expectedSecret) {
      return sendJson(res, 503, { ok: false, error: "Webhook secret belum dikonfigurasi." });
    }
    const provided = String(req.headers["x-telegram-bot-api-secret-token"] || "");
    const a = Buffer.from(provided);
    const b = Buffer.from(expectedSecret);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return sendJson(res, 401, { ok: false });
    }

    const msg = body?.message || body?.edited_message;
    const replyToId = msg?.reply_to_message?.message_id;
    const incomingText = String(msg?.text || "").trim();
    const incomingChatId = String(msg?.chat?.id || "");
    const allowedChatId = String(telegramConfig.chatId || "").trim();

    if (allowedChatId && incomingChatId && incomingChatId !== allowedChatId) {
      return sendJson(res, 200, { ok: true, ignored: "wrong_chat" });
    }
    if (!replyToId || !incomingText || msg?.from?.is_bot) {
      return sendJson(res, 200, { ok: true, ignored: "not_reply" });
    }

    const orig = await db.prepare(`
      SELECT tenant_id FROM chat_messages
      WHERE tg_message_id = ?
      ORDER BY created_at DESC LIMIT 1
    `).get(Number(replyToId));

    if (!orig?.tenant_id) {
      return sendJson(res, 200, { ok: true, ignored: "no_match" });
    }

    const adminName = String(msg?.from?.first_name || "Admin").trim();
    await db.prepare(`
      INSERT INTO chat_messages (id, tenant_id, sender_role, sender_name, message, tg_message_id, created_at)
      VALUES (?, ?, 'ADMIN', ?, ?, ?, ?)
    `).run(crypto.randomUUID(), orig.tenant_id, adminName, incomingText.slice(0, 1500), Number(msg.message_id || 0), new Date().toISOString());

    return sendJson(res, 200, { ok: true, saved: true });
  }

  // ── 7d. Superadmin Live Chat Inbox (Sinkron dengan Telegram) ────────────
  if (method === "GET" && pathname === "/api/saas/admin/chat/conversations") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const rows = await db.prepare(`
      SELECT cm.tenant_id,
             COALESCE(t.name, cm.tenant_id) AS tenant_name,
             COALESCE(t.faskes_code, '') AS faskes_code,
             COUNT(*) AS total_messages,
             MAX(cm.created_at) AS last_at
      FROM chat_messages cm
      LEFT JOIN tenants t ON t.id = cm.tenant_id
      GROUP BY cm.tenant_id, t.name, t.faskes_code
      ORDER BY last_at DESC
      LIMIT 50
    `).all();
    const convs = [];
    for (const r of rows) {
      let labelName = r.tenant_name;
      if (String(r.tenant_id || "").startsWith("enok_")) {
        const enokUid = Number(String(r.tenant_id).slice(5));
        if (enokUid) {
          try {
            const eu = await db.prepare("SELECT full_name, username, institution_name FROM enok_users WHERE id = ? LIMIT 1").get(enokUid);
            if (eu) labelName = `[ENOK] ${eu.institution_name || eu.full_name || eu.username}`;
          } catch (_) {}
        }
      }
      const lastMsg = await db.prepare(`
        SELECT message, sender_role, sender_name, created_at
        FROM chat_messages
        WHERE tenant_id = ?
        ORDER BY created_at DESC LIMIT 1
      `).get(r.tenant_id);
      convs.push({
        tenant_id: r.tenant_id,
        tenant_name: labelName,
        faskes_code: r.faskes_code,
        total_messages: Number(r.total_messages || 0),
        last_at: r.last_at,
        last_message: lastMsg?.message || "",
        last_role: lastMsg?.sender_role || "USER"
      });
    }
    return sendJson(res, 200, { success: true, data: convs });
  }

  if (method === "GET" && pathname === "/api/saas/admin/chat/messages") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const tenantId = String(urlObj.searchParams.get("tenant_id") || "").trim();
    if (!tenantId) return sendJson(res, 400, { success: false, error: "tenant_id wajib diisi." });
    const rows = await db.prepare(`
      SELECT id, tenant_id, sender_role, sender_name, message, created_at
      FROM chat_messages
      WHERE tenant_id = ?
      ORDER BY created_at DESC
      LIMIT 80
    `).all(tenantId);
    return sendJson(res, 200, { success: true, data: rows.reverse() });
  }

  if (method === "POST" && pathname === "/api/saas/admin/chat/send") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const tenantId = String(body?.tenant_id || "").trim();
    const text = String(body?.message || "").trim();
    if (!tenantId || !text) {
      return sendJson(res, 400, { success: false, error: "Tujuan dan pesan wajib diisi." });
    }
    if (text.length > 1500) {
      return sendJson(res, 400, { success: false, error: "Pesan maksimal 1500 karakter." });
    }
    const tenant = await db.prepare("SELECT id, name FROM tenants WHERE id = ?").get(tenantId);
    if (!tenant) return sendJson(res, 404, { success: false, error: "Akun Puskesmas tidak ditemukan." });

    const adminName = String(ctx.user.full_name || "Admin").trim();
    const msgId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    await db.prepare(`
      INSERT INTO chat_messages (id, tenant_id, sender_role, sender_name, message, tg_message_id, created_at)
      VALUES (?, ?, 'ADMIN', ?, ?, NULL, ?)
    `).run(msgId, tenantId, adminName, text, nowIso);

    const botToken = String(telegramConfig.botToken || "").trim();
    const targetChatId = String(telegramConfig.chatId || "").trim();
    if (botToken && targetChatId) {
      try {
        const tgNote = `↩️ <b>Balasan dari Superadmin (${escapeTgHtml(adminName)})</b>\n🏥 <b>${escapeTgHtml(tenant.name)}</b>\n\n${escapeTgHtml(text)}`;
        await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            chat_id: targetChatId,
            text: tgNote,
            parse_mode: "HTML",
            disable_web_page_preview: true
          })
        });
      } catch (_) {}
    }

    return sendJson(res, 200, {
      success: true,
      message: { id: msgId, tenant_id: tenantId, sender_role: "ADMIN", sender_name: adminName, message: text, created_at: nowIso }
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
    if (!ctx.entitlement.canOperate) {
      return sendJson(res, 403, {
        success: false,
        code: "SUBSCRIPTION_EXPIRED",
        error: "Masa aktif paket telah habis. Silakan perpanjang paket terlebih dahulu."
      });
    }
    const id = String(body.id || crypto.randomUUID());
    const existingOwner = await db.prepare("SELECT tenant_id FROM sessions WHERE id = ?").get(id);
    if (existingOwner && existingOwner.tenant_id !== ctx.tenant.id) {
      return sendJson(res, 403, { success: false, error: "Akses sesi ditolak." });
    }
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
      WHERE sessions.tenant_id = excluded.tenant_id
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
    const actorLabel = formatActorLabel(ctx.user);
    const nowIso = new Date().toISOString();
    await db.prepare("UPDATE devices SET is_active = 0, kicked_by = ?, kicked_at = ? WHERE id = ? AND tenant_id = ?")
      .run(actorLabel, nowIso, targetId, ctx.tenant.id);
    return sendJson(res, 200, { success: true, kicked_by: actorLabel });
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
    if (!email || !fullName) {
      return sendJson(res, 400, { success: false, error: "Nama dan email wajib diisi." });
    }
    const pwErr = validateStrongPassword(password);
    if (pwErr) {
      return sendJson(res, 400, { success: false, error: pwErr });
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
    await expireStalePendingOrders(ctx.tenant.id);
    const rows = await db.prepare("SELECT * FROM orders WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 20")
      .all(ctx.tenant.id);
    return sendJson(res, 200, { success: true, data: rows });
  }

  if (method === "POST" && pathname === "/api/saas/orders") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const accType = ctx.tenant.account_type || "INSTANSI";
    const pkg = getPackageConfig(body.package_code || body.duration_days || "30_HARI", accType);
    const orderId = `INV-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const rawVoucher = String(body.voucher_code || "").trim();
    const nowIso = new Date().toISOString();

    let originalAmount = pkg.price;
    let discountAmount = 0;
    let finalAmount = pkg.price;
    let appliedVoucher = null;

    if (rawVoucher) {
      const check = await validateRedeemCodeForTenant(rawVoucher, ctx.tenant.id, "DISCOUNT");
      if (!check.ok) {
        return sendJson(res, check.status, { success: false, error: check.error });
      }
      const r = check.row;
      const calc = computeVoucherDiscount(originalAmount, r);
      discountAmount = calc.discountAmount;
      finalAmount = calc.finalAmount;

      const upd = await db
        .prepare(`
          UPDATE redeem_codes
          SET used_count = used_count + 1
          WHERE id = ?
            AND is_active = 1
            AND redeem_type = 'DISCOUNT'
            AND used_count < max_uses
            AND (expires_at IS NULL OR expires_at = '' OR expires_at > ?)
        `)
        .run(r.id, nowIso);
      if (affectedRows(upd) !== 1) {
        return sendJson(res, 409, { success: false, error: "Voucher diskon sudah tidak dapat digunakan (kuota habis atau dinonaktifkan)." });
      }
      try {
        await db.prepare(`
          INSERT INTO redeem_claims (id, redeem_code_id, code, redeem_type, tenant_id, user_id, duration_days, discount_amount, order_id, new_expires_at, claimed_at)
          VALUES (?, ?, ?, 'DISCOUNT', ?, ?, 0, ?, ?, ?, ?)
        `).run(crypto.randomUUID(), r.id, r.code, ctx.tenant.id, ctx.user.id, discountAmount, orderId, "-", nowIso);
      } catch (_) {
        await db.prepare("UPDATE redeem_codes SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END WHERE id = ?").run(r.id);
        return sendJson(res, 400, { success: false, error: "Akun Anda sudah pernah menggunakan voucher diskon ini." });
      }
      appliedVoucher = r;
    }

    await db.prepare(`
      INSERT INTO orders (id, tenant_id, user_id, package_code, plan, duration_days, duration_months, amount, status, payment_method, voucher_code, original_amount, discount_amount, created_at)
      VALUES (?, ?, ?, ?, 'PRO', ?, 1, ?, 'PENDING', ?, ?, ?, ?, ?)
    `).run(
      orderId, ctx.tenant.id, ctx.user.id, pkg.code, pkg.days, finalAmount,
      String(body.payment_method || "QRIS"),
      appliedVoucher ? appliedVoucher.code : "",
      originalAmount, discountAmount, nowIso
    );

    let payment = null;
    if (paymentGateway && paymentGateway.isConfigured) {
      try {
        const rawHost = String(req.headers.host || "").trim().toLowerCase();
        const isLocal = rawHost.startsWith("localhost") || rawHost.startsWith("127.0.0.1");
        const configuredBase = String(process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
        // Sementara tetap pakai enco.web.id untuk callback/return iPaymu hingga tokozie.web.id selesai dikonfirmasi iPaymu.
        const origin = configuredBase || (isLocal ? `http://${rawHost}` : "https://enco.web.id");
        payment = await paymentGateway.createRedirectPayment({
          orderId,
          amount: finalAmount,
          productName: appliedVoucher ? `ENCO ${pkg.name} (Voucher ${appliedVoucher.code})` : `ENCO ${pkg.name}`,
          buyerName: ctx.tenant.name,
          buyerEmail: ctx.user.email,
          notifyUrl: `${origin}/api/saas/webhooks/ipaymu`,
          returnUrl: `${origin}/dashboard?payment_return=1&order=${encodeURIComponent(orderId)}`,
          cancelUrl: `${origin}/dashboard?payment_cancel=1&order=${encodeURIComponent(orderId)}`
        });
        if (!payment?.url) throw new Error("iPaymu tidak mengembalikan URL pembayaran.");
        await db.prepare("UPDATE orders SET payment_url = ?, session_id = ? WHERE id = ?")
          .run(payment.url, payment.sessionId || "", orderId);
      } catch (err) {
        await db.prepare("UPDATE orders SET status = 'FAILED' WHERE id = ?").run(orderId);
        if (appliedVoucher) {
          await db.prepare("DELETE FROM redeem_claims WHERE redeem_code_id = ? AND order_id = ?").run(appliedVoucher.id, orderId);
          await db.prepare("UPDATE redeem_codes SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END WHERE id = ?").run(appliedVoucher.id);
        }
        return sendJson(res, 502, { success: false, error: err.message });
      }
    }

    const order = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    return sendJson(res, 201, { success: true, order, payment });
  }

  // Cek status pembayaran (dipanggil halaman bayar / setelah kembali dari iPaymu)
  if (method === "POST" && /^\/api\/saas\/orders\/[^/]+\/verify$/.test(pathname)) {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const orderId = decodeURIComponent(pathname.split("/")[4]);
    const order = await db.prepare("SELECT * FROM orders WHERE id = ? AND tenant_id = ?").get(orderId, ctx.tenant.id);
    if (!order) return sendJson(res, 404, { success: false, error: "Invoice tidak ditemukan." });
    const result = await verifyAndSettleOrder(order, String(body.trx_id || body.trxId || "").trim());
    return sendJson(res, 200, {
      success: true,
      order: result.order,
      verified: result.verified,
      message: result.verified ? "Pembayaran terverifikasi." : (result.reason || "Pembayaran belum terverifikasi.")
    });
  }

  if (method === "GET" && pathname.startsWith("/api/saas/orders/")) {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const orderId = decodeURIComponent(pathname.split("/")[4]);
    const order = await db.prepare("SELECT * FROM orders WHERE id = ? AND tenant_id = ?").get(orderId, ctx.tenant.id);
    if (!order) return sendJson(res, 404, { success: false, error: "Invoice tidak ditemukan." });
    return sendJson(res, 200, { success: true, order });
  }

  // ── 11b. Public Webhook: iPaymu Payment Notification ────────────────────
  // Isi webhook TIDAK dipercaya: status selalu dicek ulang ke API iPaymu.
  if (method === "POST" && pathname === "/api/saas/webhooks/ipaymu") {
    const refId = String(body.reference_id || body.referenceId || "").trim();
    const trxId = String(body.trx_id || body.trxId || "").trim();
    if (!refId || !trxId) return sendJson(res, 200, { success: false, error: "Data notifikasi tidak lengkap." });

    const order = await db.prepare("SELECT * FROM orders WHERE id = ?").get(refId);
    if (!order) return sendJson(res, 200, { success: false, error: "Invoice tidak ditemukan." });

    const nowMs = Date.now();
    const lastCheck = webhookDebounceMap.get(refId) || 0;
    if (nowMs - lastCheck < 15000) {
      return sendJson(res, 200, { success: true, verified: order.status === "PAID", debounced: true });
    }
    webhookDebounceMap.set(refId, nowMs);

    const result = await verifyAndSettleOrder(order, trxId);
    return sendJson(res, 200, { success: true, verified: result.verified });
  }

  // ── 12. Superadmin Endpoints ─────────────────────────────────────────────
  if (method === "GET" && pathname === "/api/saas/admin/entries") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const tenantId = String(urlObj.searchParams.get("tenant_id") || "").trim();
    const q = String(urlObj.searchParams.get("q") || "").trim();
    const kategori = String(urlObj.searchParams.get("kategori") || "").trim().toUpperCase();
    const status = String(urlObj.searchParams.get("status") || "").trim().toUpperCase();
    const currentYear = String(new Date().getFullYear());
    const rawYear = String(urlObj.searchParams.get("year") || "").trim();
    const year = /^\d{4}$/.test(rawYear) ? rawYear : currentYear;
    const ageCategory = String(urlObj.searchParams.get("age_category") || "").trim().toUpperCase();
    const gender = String(urlObj.searchParams.get("gender") || "").trim().toUpperCase();
    const startDate = String(urlObj.searchParams.get("start_date") || "").trim();
    const endDate = String(urlObj.searchParams.get("end_date") || "").trim();
    const limit = Math.min(500, Math.max(1, parseInt(urlObj.searchParams.get("limit") || "200", 10) || 200));
    const offset = Math.max(0, parseInt(urlObj.searchParams.get("offset") || "0", 10) || 0);
    const todayIso = getLocalTodayIso();

    if (entryStore) {
      const byTenantRows = await db.prepare(`
        SELECT t.id AS tenant_id, t.name AS tenant_name, t.faskes_code,
          COALESCE(SUM(CASE WHEN substr(s.entry_date, 1, 4) = ? THEN s.total_count ELSE 0 END), 0) AS total_entries,
          COALESCE(SUM(CASE WHEN substr(s.entry_date, 1, 4) = ? THEN s.selesai_count ELSE 0 END), 0) AS selesai_entries,
          COALESCE(SUM(CASE WHEN s.entry_date = ? AND substr(s.entry_date, 1, 4) = ? THEN s.total_count ELSE 0 END), 0) AS today_entries,
          MAX(CASE WHEN substr(s.entry_date, 1, 4) = ? THEN s.last_entry_at ELSE NULL END) AS last_entry_at
        FROM tenants t
        LEFT JOIN entry_daily_summary s ON s.tenant_id = t.id
        GROUP BY t.id, t.name, t.faskes_code
        ORDER BY total_entries DESC, t.name ASC
      `).all(year, year, todayIso, year, year);

      const yearRows = await db.prepare(`
        SELECT DISTINCT substr(entry_date, 1, 4) AS yr
        FROM entry_daily_summary
        ORDER BY yr DESC
      `).all();
      const availableYears = Array.from(new Set([currentYear, ...yearRows.map(r => String(r.yr || "")).filter(y => /^\d{4}$/.test(y))])).sort((a, b) => b.localeCompare(a));

      const byTenant = byTenantRows.map(r => ({
        ...r,
        total_entries: Number(r.total_entries || 0),
        selesai_entries: Number(r.selesai_entries || 0),
        today_entries: Number(r.today_entries || 0)
      }));

      let targetTenants = [];
      if (tenantId) {
        const match = byTenant.find(t => t.tenant_id === tenantId);
        targetTenants = match ? [match] : [{ tenant_id: tenantId, tenant_name: "", faskes_code: "" }];
      } else {
        targetTenants = byTenant.filter(t => t.total_entries > 0).slice(0, 5);
      }

      const rows = [];
      for (const t of targetTenants) {
        const recs = await entryStore.queryEntries(t.tenant_id, {
          q,
          kategori,
          status,
          year,
          ageCategory,
          gender,
          startDate,
          endDate,
          limit,
          offset: tenantId ? offset : 0,
          maxFiles: tenantId ? 7 : 2
        });
        for (const r of recs) {
          rows.push({
            ...r,
            tenant_id: t.tenant_id,
            tenant_name: t.tenant_name || "",
            faskes_code: t.faskes_code || ""
          });
        }
      }
      rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));

      const scopedRows = tenantId ? byTenant.filter(t => t.tenant_id === tenantId) : byTenant;
      const total = scopedRows.reduce((s, r) => s + r.total_entries, 0);
      const selesai = scopedRows.reduce((s, r) => s + r.selesai_entries, 0);
      const today = scopedRows.reduce((s, r) => s + r.today_entries, 0);

      return sendJson(res, 200, {
        success: true,
        year,
        availableYears,
        byTenant,
        data: rows.slice(0, limit),
        stats: { total, selesai, today },
        storage: "r2"
      });
    }

    const byTenant = await db.prepare(`
      SELECT t.id AS tenant_id, t.name AS tenant_name, t.faskes_code,
        COUNT(el.id) AS total_entries,
        SUM(CASE WHEN el.status_pelayanan LIKE '%Selesai%' THEN 1 ELSE 0 END) AS selesai_entries,
        SUM(CASE WHEN COALESCE(NULLIF(el.tanggal_pelayanan, ''), NULLIF(el.tanggal_daftar, ''), substr(el.created_at, 1, 10)) = ? THEN 1 ELSE 0 END) AS today_entries,
        MAX(el.created_at) AS last_entry_at
      FROM tenants t
      LEFT JOIN entry_logs el ON el.tenant_id = t.id
      GROUP BY t.id, t.name, t.faskes_code
      ORDER BY total_entries DESC, t.name ASC
    `).all(todayIso);

    const { whereSql, params } = buildEntryFilterSql("el", {
      tenantId,
      q,
      kategori,
      status,
      startDate,
      endDate
    });

    const rows = await db.prepare(`
      SELECT el.id, el.tenant_id, t.name AS tenant_name, t.faskes_code,
             el.petugas_name, el.nik, el.nama, el.kategori, el.no_tiket,
             el.status_pendaftaran, el.status_pelayanan, el.tanggal_daftar, el.tanggal_pelayanan, el.created_at
      FROM entry_logs el
      JOIN tenants t ON t.id = el.tenant_id
      ${whereSql}
      ORDER BY COALESCE(NULLIF(el.tanggal_pelayanan, ''), NULLIF(el.tanggal_daftar, ''), substr(el.created_at, 1, 10)) DESC, el.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const agg = await db.prepare(`
      SELECT COUNT(*) AS total,
             SUM(CASE WHEN el.status_pelayanan LIKE '%Selesai%' THEN 1 ELSE 0 END) AS selesai,
             SUM(CASE WHEN COALESCE(NULLIF(el.tanggal_pelayanan, ''), NULLIF(el.tanggal_daftar, ''), substr(el.created_at, 1, 10)) = ? THEN 1 ELSE 0 END) AS today
      FROM entry_logs el
      ${whereSql}
    `).get(todayIso, ...params);

    return sendJson(res, 200, {
      success: true,
      byTenant: byTenant.map(r => ({
        ...r,
        total_entries: Number(r.total_entries || 0),
        selesai_entries: Number(r.selesai_entries || 0),
        today_entries: Number(r.today_entries || 0)
      })),
      data: rows,
      stats: {
        total: Number(agg?.total || 0),
        selesai: Number(agg?.selesai || 0),
        today: Number(agg?.today || 0)
      }
    });
  }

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
    const onlineCutoffIso = new Date(Date.now() - 45000).toISOString();
    const tenants = await db.prepare(`
      SELECT t.*,
        COALESCE((SELECT count FROM daily_usage d WHERE d.tenant_id = t.id AND d.usage_date = ?), 0) AS used_today,
        (SELECT COUNT(*) FROM devices dv WHERE dv.tenant_id = t.id AND dv.is_active = 1 AND dv.device_id NOT LIKE 'web-%' AND dv.device_name != 'Web Control Panel') AS active_devices,
        (SELECT COUNT(*) FROM devices dv WHERE dv.tenant_id = t.id AND dv.is_active = 1 AND dv.device_id NOT LIKE 'web-%' AND dv.device_name != 'Web Control Panel' AND dv.last_seen_at >= ?) AS online_devices,
        (SELECT COUNT(*) FROM entry_logs el WHERE el.tenant_id = t.id) AS total_entries,
        (SELECT email FROM users u WHERE u.tenant_id = t.id ORDER BY created_at ASC LIMIT 1) AS owner_email,
        (SELECT role FROM users u WHERE u.tenant_id = t.id ORDER BY created_at ASC LIMIT 1) AS owner_role,
        (SELECT COUNT(*) FROM login_history lh WHERE lh.tenant_id = t.id) AS login_count,
        (SELECT lh.ip_address FROM login_history lh WHERE lh.tenant_id = t.id ORDER BY lh.created_at DESC LIMIT 1) AS last_ip,
        (SELECT lh.device_name FROM login_history lh WHERE lh.tenant_id = t.id ORDER BY lh.created_at DESC LIMIT 1) AS last_device_name,
        (SELECT lh.hwid FROM login_history lh WHERE lh.tenant_id = t.id ORDER BY lh.created_at DESC LIMIT 1) AS last_hwid,
        (SELECT lh.client_type FROM login_history lh WHERE lh.tenant_id = t.id ORDER BY lh.created_at DESC LIMIT 1) AS last_client_type,
        EXISTS(SELECT 1 FROM bans b WHERE b.ban_type = 'ACCOUNT' AND b.ban_value = t.id AND b.is_active = 1) AS is_account_banned
      FROM tenants t
      ORDER BY t.created_at DESC
    `).all(today, onlineCutoffIso);
    const enrichedTenants = tenants.map(t => {
      const onlineDevs = Number(t.online_devices || 0);
      const lastActiveOnline = Boolean(t.last_active_at && String(t.last_active_at) >= onlineCutoffIso);
      const isOnline = (onlineDevs > 0 || lastActiveOnline) && String(t.status || "").toUpperCase() === "ACTIVE" && !t.is_account_banned;
      return {
        ...t,
        online_devices: onlineDevs,
        is_online: isOnline
      };
    });
    return sendJson(res, 200, { success: true, data: enrichedTenants });
  }

  if (method === "GET" && /^\/api\/saas\/admin\/tenants\/[^/]+\/detail$/.test(pathname)) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const tenantId = decodeURIComponent(pathname.split("/")[5]);
    const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ?").get(tenantId);
    if (!tenant) return sendJson(res, 404, { success: false, error: "Tenant tidak ditemukan." });
    const onlineCutoffIso = new Date(Date.now() - 45000).toISOString();

    const users = await db.prepare("SELECT id, email, full_name, role, is_active, created_at FROM users WHERE tenant_id = ? ORDER BY created_at ASC")
      .all(tenantId);
    const devices = await db.prepare(
      `SELECT id, user_id, device_id, device_name, hwid, client_type, ip_address, location, last_seen_at, is_active, kicked_by, kicked_at
       FROM devices
       WHERE tenant_id = ?
       ORDER BY is_active DESC, last_seen_at DESC`
    ).all(tenantId);
    const history = await db.prepare(
      `SELECT id, user_id, email, device_id, device_name, hwid, ip_address, location, client_type, user_agent, created_at
       FROM login_history
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 100`
    ).all(tenantId);

    const activeBans = await db.prepare("SELECT * FROM bans WHERE is_active = 1").all();
    const bannedAccounts = new Set();
    const bannedIps = new Set();
    const bannedHwids = new Set();
    for (const b of activeBans) {
      if (b.ban_type === "ACCOUNT") bannedAccounts.add(b.ban_value);
      else if (b.ban_type === "IP") bannedIps.add(b.ban_value);
      else if (b.ban_type === "HWID") bannedHwids.add(b.ban_value);
    }

    const devicesWithBan = devices.map(d => ({
      ...d,
      is_online: Boolean(d.is_active && d.last_seen_at && String(d.last_seen_at) >= onlineCutoffIso),
      ip_banned: Boolean(d.ip_address && bannedIps.has(d.ip_address)),
      hwid_banned: Boolean(d.hwid && bannedHwids.has(d.hwid))
    }));
    const historyWithBan = history.map(h => ({
      ...h,
      ip_banned: Boolean(h.ip_address && bannedIps.has(h.ip_address)),
      hwid_banned: Boolean(h.hwid && bannedHwids.has(h.hwid))
    }));

    const relatedIps = new Set([...devices.map(d => d.ip_address), ...history.map(h => h.ip_address)].filter(v => v && v !== "-"));
    const relatedHwids = new Set([...devices.map(d => d.hwid), ...history.map(h => h.hwid)].filter(Boolean));
    const tenantBans = activeBans.filter(b =>
      (b.ban_type === "ACCOUNT" && b.ban_value === tenantId) ||
      (b.ban_type === "IP" && (b.tenant_id === tenantId || relatedIps.has(b.ban_value))) ||
      (b.ban_type === "HWID" && (b.tenant_id === tenantId || relatedHwids.has(b.ban_value)))
    );

    const personalAnnouncements = await db.prepare(
      `SELECT id, title, message, level, target_type, target_tenant_id, is_active, created_at
       FROM announcements
       WHERE target_type = 'PERSONAL' AND target_tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 20`
    ).all(tenantId);

    const isAccountBanned = bannedAccounts.has(tenantId) || String(tenant.status || "").toUpperCase() !== "ACTIVE";
    const tenantIsOnline = !isAccountBanned && (
      devicesWithBan.some(d => d.is_online) ||
      Boolean(tenant.last_active_at && String(tenant.last_active_at) >= onlineCutoffIso)
    );

    return sendJson(res, 200, {
      success: true,
      tenant,
      owner: users[0] || null,
      users,
      is_account_banned: isAccountBanned,
      is_online: tenantIsOnline,
      devices: devicesWithBan,
      login_history: historyWithBan,
      bans: tenantBans,
      announcements: personalAnnouncements
    });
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

    if (body.status !== undefined) {
      const nowBan = new Date().toISOString();
      const actorLabel = formatActorLabel(ctx.user);
      if (nextStatus !== "ACTIVE") {
        await db.prepare(`
          INSERT INTO bans (id, ban_type, ban_value, tenant_id, reason, is_active, created_by, created_at, updated_at)
          VALUES (?, 'ACCOUNT', ?, ?, 'Akun dinonaktifkan oleh admin', 1, ?, ?, ?)
          ON CONFLICT(ban_type, ban_value) DO UPDATE SET is_active = 1, created_by = excluded.created_by, updated_at = excluded.updated_at
        `).run(crypto.randomUUID(), tenantId, tenantId, actorLabel, nowBan, nowBan);
        await db.prepare("UPDATE tenants SET last_active_at = NULL WHERE id = ?").run(tenantId);
      } else {
        await db.prepare("UPDATE bans SET is_active = 0, updated_at = ? WHERE ban_type = 'ACCOUNT' AND ban_value = ?")
          .run(nowBan, tenantId);
      }
    }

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

  if (method === "GET" && pathname === "/api/saas/admin/revenue") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    await expireStalePendingOrders();

    const startDate = String(urlObj.searchParams.get("start_date") || "").trim();
    const endDate = String(urlObj.searchParams.get("end_date") || "").trim();
    const tenantId = String(urlObj.searchParams.get("tenant_id") || "").trim();

    const todayIso = getLocalTodayIso();
    const monthPrefix = todayIso.slice(0, 7);

    const allOrders = await db.prepare(`
      SELECT o.id, o.tenant_id, t.name AS tenant_name, t.faskes_code,
             o.plan AS plan_code, o.duration_days, o.amount, o.status,
             o.payment_method, o.external_ref,
             o.voucher_code, o.original_amount, o.discount_amount,
             o.created_at, o.paid_at
      FROM orders o
      JOIN tenants t ON t.id = o.tenant_id
      ORDER BY COALESCE(NULLIF(o.paid_at, ''), o.created_at) DESC
    `).all();

    let totalAll = 0;
    let monthTotal = 0;
    let todayTotal = 0;
    let paidCount = 0;
    let pendingCount = 0;
    let pendingAmount = 0;

    const filteredPaid = [];
    const pkgMap = new Map([
      ["3", { key: "3", label: "Pro 3 Hari", days: 3, count: 0, amount: 0 }],
      ["7", { key: "7", label: "Pro 7 Hari", days: 7, count: 0, amount: 0 }],
      ["30", { key: "30", label: "Pro 30 Hari", days: 30, count: 0, amount: 0 }]
    ]);
    const dayMap = new Map();
    const tenantSet = new Map();

    for (const o of allOrders) {
      const amt = Number(o.amount || 0);
      const effIso = String(o.paid_at || o.created_at || "");
      const effDate = effIso.slice(0, 10);
      if (o.tenant_id && !tenantSet.has(o.tenant_id)) {
        tenantSet.set(o.tenant_id, o.tenant_name || o.tenant_id);
      }

      if (o.status === "PENDING") {
        pendingCount++;
        pendingAmount += amt;
        continue;
      }
      if (o.status !== "PAID") continue;

      totalAll += amt;
      paidCount++;
      if (effDate.startsWith(monthPrefix)) monthTotal += amt;
      if (effDate === todayIso) todayTotal += amt;

      if (tenantId && o.tenant_id !== tenantId) continue;
      if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && effDate < startDate) continue;
      if (/^\d{4}-\d{2}-\d{2}$/.test(endDate) && effDate > endDate) continue;

      filteredPaid.push({
        id: o.id,
        tenant_id: o.tenant_id,
        tenant_name: o.tenant_name || "-",
        faskes_code: o.faskes_code || "-",
        plan_code: o.plan_code || "PRO",
        duration_days: Number(o.duration_days || 30),
        amount: amt,
        status: o.status,
        payment_method: o.payment_method || "",
        external_ref: o.external_ref || "",
        voucher_code: o.voucher_code || "",
        original_amount: Number(o.original_amount || 0),
        discount_amount: Number(o.discount_amount || 0),
        paid_at: o.paid_at || o.created_at,
        created_at: o.created_at
      });

      const dKey = String(Number(o.duration_days || 30));
      if (!pkgMap.has(dKey)) {
        pkgMap.set(dKey, { key: dKey, label: `Pro ${dKey} Hari`, days: Number(dKey), count: 0, amount: 0 });
      }
      const pkg = pkgMap.get(dKey);
      pkg.count++;
      pkg.amount += amt;

      if (/^\d{4}-\d{2}-\d{2}$/.test(effDate)) {
        dayMap.set(effDate, (dayMap.get(effDate) || 0) + amt);
      }
    }

    const filteredTotal = filteredPaid.reduce((s, r) => s + r.amount, 0);
    const filteredCount = filteredPaid.length;
    const avgOrder = filteredCount > 0 ? Math.round(filteredTotal / filteredCount) : 0;

    const byDay = Array.from(dayMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([date, amount]) => ({ date, amount }));

    const byPackage = Array.from(pkgMap.values()).sort((a, b) => a.days - b.days);
    const tenants = Array.from(tenantSet.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return sendJson(res, 200, {
      success: true,
      summary: {
        totalAll,
        monthTotal,
        todayTotal,
        paidCount,
        pendingCount,
        pendingAmount,
        filteredTotal,
        filteredCount,
        avgOrder
      },
      byPackage,
      byDay,
      tenants,
      data: filteredPaid
    });
  }

  // ── 12b. Superadmin: Penarikan Dana (Withdraw) & Cek Saldo iPaymu ────────
  if (method === "GET" && pathname === "/api/saas/admin/ipaymu/balance") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    if (!paymentGateway || !paymentGateway.isConfigured) {
      return sendJson(res, 400, { success: false, error: "Gateway iPaymu belum dikonfigurasi." });
    }
    try {
      const balance = await paymentGateway.checkBalance();
      return sendJson(res, 200, { success: true, balance, checked_at: new Date().toISOString() });
    } catch (err) {
      return sendJson(res, 502, { success: false, error: err.message || "Gagal memeriksa saldo iPaymu." });
    }
  }

  if (method === "GET" && pathname === "/api/saas/admin/withdrawals") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const rows = await db.prepare(`
      SELECT id, app_scope, amount, fee_amount, bank_account, reference_code, note, withdrawn_at, created_by, created_at
      FROM withdrawals
      ORDER BY withdrawn_at DESC, created_at DESC
      LIMIT 200
    `).all();
    let totalWithdrawn = 0;
    let totalFee = 0;
    for (const r of rows) {
      totalWithdrawn += Number(r.amount || 0);
      totalFee += Number(r.fee_amount || 0);
    }
    return sendJson(res, 200, {
      success: true,
      summary: {
        count: rows.length,
        totalWithdrawn,
        totalFee,
        totalDeducted: totalWithdrawn + totalFee
      },
      data: rows
    });
  }

  if (method === "POST" && pathname === "/api/saas/admin/withdrawals") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const rawScope = String(body.app_scope || "ALL").trim().toUpperCase();
    const appScope = (rawScope === "ENCO" || rawScope === "ENOK") ? rawScope : "ALL";
    const amount = Math.round(Number(body.amount || 0));
    const feeAmount = Math.max(0, Math.round(Number(body.fee_amount || 0)));
    const bankAccount = String(body.bank_account || "").trim().slice(0, 120);
    const referenceCode = String(body.reference_code || "").trim().slice(0, 80);
    const note = String(body.note || "").trim().slice(0, 240);
    const rawDate = String(body.withdrawn_at || "").trim();
    const withdrawnAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : getLocalTodayIso();
    if (!Number.isFinite(amount) || amount <= 0) {
      return sendJson(res, 400, { success: false, error: "Nominal penarikan harus lebih dari 0." });
    }
    const id = `WD-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const nowIso = new Date().toISOString();
    const createdBy = String(ctx.user?.email || ctx.user?.name || "SUPERADMIN").slice(0, 100);
    await db.prepare(`
      INSERT INTO withdrawals (id, app_scope, amount, fee_amount, bank_account, reference_code, note, withdrawn_at, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, appScope, amount, feeAmount, bankAccount, referenceCode, note, withdrawnAt, createdBy, nowIso);
    const row = await db.prepare("SELECT * FROM withdrawals WHERE id = ?").get(id);
    return sendJson(res, 201, { success: true, data: row });
  }

  if (method === "DELETE" && pathname.startsWith("/api/saas/admin/withdrawals/")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const wdId = decodeURIComponent(pathname.split("/")[5] || "").trim();
    if (!wdId) return sendJson(res, 400, { success: false, error: "ID penarikan tidak valid." });
    const existing = await db.prepare("SELECT id FROM withdrawals WHERE id = ?").get(wdId);
    if (!existing) return sendJson(res, 404, { success: false, error: "Catatan penarikan tidak ditemukan." });
    await db.prepare("DELETE FROM withdrawals WHERE id = ?").run(wdId);
    return sendJson(res, 200, { success: true });
  }

  if (method === "GET" && pathname === "/api/saas/admin/orders") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    await expireStalePendingOrders();
    const rows = await db.prepare(`
      SELECT o.*, t.name AS tenant_name, t.faskes_code
      FROM orders o
      JOIN tenants t ON t.id = o.tenant_id
      ORDER BY o.created_at DESC LIMIT 50
    `).all();
    return sendJson(res, 200, { success: true, data: rows });
  }

  if (method === "POST" && pathname.startsWith("/api/saas/admin/orders/") && pathname.endsWith("/cancel")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const orderId = decodeURIComponent(pathname.split("/")[5] || "");
    const order = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    if (!order) return sendJson(res, 404, { success: false, error: "Order tidak ditemukan." });
    if (order.status === "PAID") {
      return sendJson(res, 400, { success: false, error: "Order yang sudah LUNAS tidak dapat dibatalkan." });
    }
    await db.prepare("UPDATE orders SET status = 'CANCELLED' WHERE id = ? AND status <> 'PAID'").run(orderId);
    const updated = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    return sendJson(res, 200, { success: true, order: updated });
  }

  if (method === "POST" && pathname.startsWith("/api/saas/admin/orders/") && pathname.endsWith("/approve")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const orderId = pathname.split("/")[5];
    const order = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    if (!order) return sendJson(res, 404, { success: false, error: "Order tidak ditemukan." });
    if (order.status === "PAID") return sendJson(res, 200, { success: true, order });

    const upd = await db.prepare(
      `UPDATE orders
       SET status = 'PAID', paid_at = ?,
           payment_method = CASE WHEN COALESCE(external_ref, '') = '' THEN 'Manual Admin' ELSE payment_method END
       WHERE id = ? AND status <> 'PAID'`
    ).run(new Date().toISOString(), orderId);
    if (affectedRows(upd) > 0) {
      await activatePlanForTenant(order.tenant_id, order.duration_days || 30);
    }

    const updated = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    return sendJson(res, 200, { success: true, order: updated });
  }

  if (method === "DELETE" && /^\/api\/saas\/admin\/orders\/[^/]+$/.test(pathname)) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const orderId = decodeURIComponent(pathname.split("/")[5] || "").trim();
    const order = await db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    if (!order) return sendJson(res, 404, { success: false, error: "Order tidak ditemukan." });
    await db.prepare("DELETE FROM orders WHERE id = ?").run(orderId);
    return sendJson(res, 200, { success: true, deletedId: orderId });
  }

  if (method === "POST" && /^\/api\/saas\/admin\/tenants\/[^/]+\/kick$/.test(pathname)) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const tenantId = decodeURIComponent(pathname.split("/")[5]);
    if (tenantId === ctx.tenant.id) {
      return sendJson(res, 400, { success: false, error: "Tidak dapat memutus paksa akun Superadmin yang sedang aktif." });
    }
    const tenant = await db.prepare("SELECT id FROM tenants WHERE id = ?").get(tenantId);
    if (!tenant) return sendJson(res, 404, { success: false, error: "Tenant tidak ditemukan." });
    const actorLabel = formatActorLabel(ctx.user);
    const nowIso = new Date().toISOString();
    await db.prepare("UPDATE devices SET is_active = 0, kicked_by = ?, kicked_at = ? WHERE tenant_id = ?")
      .run(actorLabel, nowIso, tenantId);
    await db.prepare("UPDATE tenants SET last_active_at = NULL, last_kicked_by = ?, last_kicked_at = ? WHERE id = ?")
      .run(actorLabel, nowIso, tenantId);
    return sendJson(res, 200, { success: true, kicked_by: actorLabel, kicked_at: nowIso });
  }

  if (method === "POST" && pathname === "/api/saas/admin/devices/kick") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const id = String(body.id || "").trim();
    if (!id) return sendJson(res, 400, { success: false, error: "ID device wajib diisi." });
    const actorLabel = formatActorLabel(ctx.user);
    const nowIso = new Date().toISOString();
    await db.prepare("UPDATE devices SET is_active = 0, kicked_by = ?, kicked_at = ? WHERE id = ?")
      .run(actorLabel, nowIso, id);
    return sendJson(res, 200, { success: true, kicked_by: actorLabel });
  }

  if (method === "GET" && pathname === "/api/saas/admin/bans") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const showAll = urlObj.searchParams.get("all") === "1";
    const rows = await db.prepare(
      `SELECT b.*, t.name AS tenant_name
       FROM bans b
       LEFT JOIN tenants t ON t.id = COALESCE(b.tenant_id, CASE WHEN b.ban_type = 'ACCOUNT' THEN b.ban_value ELSE NULL END)
       ${showAll ? "" : "WHERE b.is_active = 1"}
       ORDER BY b.is_active DESC, b.updated_at DESC
       LIMIT 200`
    ).all();
    return sendJson(res, 200, { success: true, data: rows });
  }

  if (method === "POST" && pathname === "/api/saas/admin/bans") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const banType = String(body.ban_type || "").trim().toUpperCase();
    const banValue = String(body.ban_value || "").trim();
    const tenantId = body.tenant_id ? String(body.tenant_id).trim() : (banType === "ACCOUNT" ? banValue : null);
    const reason = String(body.reason || "").trim();

    if (!["ACCOUNT", "IP", "HWID"].includes(banType)) {
      return sendJson(res, 400, { success: false, error: "Tipe ban harus ACCOUNT, IP, atau HWID." });
    }
    if (!banValue || banValue === "-" || banValue.toLowerCase() === "unknown") {
      return sendJson(res, 400, { success: false, error: "Nilai target ban tidak valid atau kosong." });
    }
    if (banType === "ACCOUNT" && banValue === ctx.tenant.id) {
      return sendJson(res, 400, { success: false, error: "Tidak dapat mem-banned akun Superadmin yang sedang aktif." });
    }

    const now = new Date().toISOString();
    const actorLabel = formatActorLabel(ctx.user);
    await db.prepare(`
      INSERT INTO bans (id, ban_type, ban_value, tenant_id, reason, is_active, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(ban_type, ban_value) DO UPDATE SET
        tenant_id = COALESCE(excluded.tenant_id, bans.tenant_id),
        reason = CASE WHEN excluded.reason != '' THEN excluded.reason ELSE bans.reason END,
        is_active = 1,
        created_by = excluded.created_by,
        updated_at = excluded.updated_at
    `).run(crypto.randomUUID(), banType, banValue, tenantId, reason, actorLabel, now, now);

    if (banType === "ACCOUNT") {
      await db.prepare("UPDATE tenants SET status = 'SUSPENDED', last_active_at = NULL WHERE id = ?").run(banValue);
    }

    return sendJson(res, 200, { success: true, banned_by: actorLabel, reason });
  }

  if (method === "POST" && pathname === "/api/saas/admin/bans/unban") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const id = String(body.id || "").trim();
    const banType = String(body.ban_type || "").trim().toUpperCase();
    const banValue = String(body.ban_value || "").trim();
    const now = new Date().toISOString();

    let targetRow = null;
    if (id) {
      targetRow = await db.prepare("SELECT * FROM bans WHERE id = ?").get(id);
      if (targetRow) {
        await db.prepare("UPDATE bans SET is_active = 0, updated_at = ? WHERE id = ?").run(now, id);
      }
    } else if (banType && banValue) {
      targetRow = await db.prepare("SELECT * FROM bans WHERE ban_type = ? AND ban_value = ?").get(banType, banValue);
      await db.prepare("UPDATE bans SET is_active = 0, updated_at = ? WHERE ban_type = ? AND ban_value = ?")
        .run(now, banType, banValue);
    } else {
      return sendJson(res, 400, { success: false, error: "Parameter id atau (ban_type & ban_value) wajib diisi." });
    }

    const resolvedType = targetRow?.ban_type || banType;
    const resolvedValue = targetRow?.ban_value || banValue;
    if (resolvedType === "ACCOUNT" && resolvedValue) {
      await db.prepare("UPDATE tenants SET status = 'ACTIVE' WHERE id = ?").run(resolvedValue);
    }

    return sendJson(res, 200, { success: true });
  }

  if (method === "GET" && pathname === "/api/saas/admin/announcements") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const rows = await db.prepare(
      `SELECT a.*,
        t.name AS target_tenant_name,
        (SELECT u.email FROM users u WHERE u.tenant_id = a.target_tenant_id ORDER BY u.created_at ASC LIMIT 1) AS target_email
       FROM announcements a
       LEFT JOIN tenants t ON t.id = a.target_tenant_id
       ORDER BY a.created_at DESC
       LIMIT 60`
    ).all();
    return sendJson(res, 200, { success: true, data: rows });
  }

  if (method === "POST" && pathname === "/api/saas/admin/announcements") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const title = String(body.title || "").trim();
    const message = String(body.message || "").trim();
    const level = ["info", "warning", "urgent"].includes(String(body.level || "info").toLowerCase())
      ? String(body.level || "info").toLowerCase()
      : "info";
    const targetType = String(body.target_type || "GLOBAL").trim().toUpperCase() === "PERSONAL" ? "PERSONAL" : "GLOBAL";
    const targetTenantId = targetType === "PERSONAL" ? String(body.target_tenant_id || "").trim() : null;

    if (!title || !message) {
      return sendJson(res, 400, { success: false, error: "Judul dan isi pengumuman wajib diisi." });
    }
    if (targetType === "PERSONAL") {
      if (!targetTenantId) {
        return sendJson(res, 400, { success: false, error: "Pilih akun / Puskesmas tujuan untuk pengumuman personal." });
      }
      const targetTenant = await db.prepare("SELECT id FROM tenants WHERE id = ?").get(targetTenantId);
      if (!targetTenant) {
        return sendJson(res, 404, { success: false, error: "Akun tujuan tidak ditemukan." });
      }
    } else if (body.replace_global !== false) {
      await db.prepare("UPDATE announcements SET is_active = 0 WHERE target_type = 'GLOBAL'").run();
    }

    const id = crypto.randomUUID();
    await db.prepare(`
      INSERT INTO announcements (id, title, message, level, is_active, target_type, target_tenant_id, created_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    `).run(id, title, message, level, targetType, targetTenantId, new Date().toISOString());
    return sendJson(res, 201, { success: true, id });
  }

  if (method === "POST" && /^\/api\/saas\/admin\/announcements\/[^/]+\/toggle$/.test(pathname)) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const id = decodeURIComponent(pathname.split("/")[5]);
    const row = await db.prepare("SELECT id, is_active FROM announcements WHERE id = ?").get(id);
    if (!row) return sendJson(res, 404, { success: false, error: "Pengumuman tidak ditemukan." });
    const nextActive = row.is_active ? 0 : 1;
    await db.prepare("UPDATE announcements SET is_active = ? WHERE id = ?").run(nextActive, id);
    return sendJson(res, 200, { success: true, is_active: nextActive });
  }

  if (method === "DELETE" && pathname.startsWith("/api/saas/admin/announcements/")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const id = decodeURIComponent(pathname.split("/")[5]);
    await db.prepare("DELETE FROM announcements WHERE id = ?").run(id);
    return sendJson(res, 200, { success: true });
  }

  // ── Redeem Codes (User Claim & Superadmin CRUD) ─────────────────────────
  function computeVoucherDiscount(originalPrice, row) {
    const orig = Math.max(0, Number(originalPrice) || 0);
    const dType = String(row?.discount_type || "PERCENT").toUpperCase();
    const dVal = Math.max(0, Number(row?.discount_value) || 0);
    let discountAmount = 0;
    if (dType === "PERCENT") {
      const pct = Math.min(99, Math.max(0, dVal));
      discountAmount = Math.floor((orig * pct) / 100);
    } else {
      discountAmount = Math.min(Math.max(0, orig - 1000), dVal);
    }
    const finalAmount = Math.max(1000, orig - discountAmount);
    return {
      originalAmount: orig,
      discountAmount: Math.max(0, orig - finalAmount),
      finalAmount
    };
  }

  async function validateRedeemCodeForTenant(rawCode, tenantId, expectedType = "DURATION") {
    const code = String(rawCode || "").trim();
    if (!code || code.length < 3 || code.length > 40) {
      return { ok: false, status: 400, error: "Masukkan kode redeem yang valid." };
    }
    const row = await db.prepare("SELECT * FROM redeem_codes WHERE code = ?").get(code);
    if (!row) {
      return { ok: false, status: 404, error: "Kode redeem / voucher tidak ditemukan." };
    }
    const rowType = String(row.redeem_type || "DURATION").toUpperCase();
    if (expectedType && rowType !== expectedType) {
      if (rowType === "DISCOUNT") {
        return { ok: false, status: 400, error: "Kode ini adalah voucher diskon pembelian. Gunakan saat memilih paket pembayaran." };
      }
      return { ok: false, status: 400, error: "Kode ini adalah kode tambah durasi. Gunakan melalui tombol Claim Redeem di kotak masa aktif." };
    }
    if (!row.is_active) {
      return { ok: false, status: 400, error: "Kode redeem / voucher sedang dinonaktifkan." };
    }
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
      return { ok: false, status: 400, error: "Kode redeem / voucher sudah kadaluarsa." };
    }
    if (Number(row.used_count) >= Number(row.max_uses)) {
      return { ok: false, status: 400, error: "Kuota pemakaian kode sudah habis." };
    }
    const existingClaim = await db
      .prepare("SELECT id FROM redeem_claims WHERE redeem_code_id = ? AND tenant_id = ?")
      .get(row.id, tenantId);
    if (existingClaim) {
      return { ok: false, status: 400, error: "Akun Anda sudah pernah menggunakan kode ini." };
    }
    return { ok: true, row };
  }

  if (method === "POST" && pathname === "/api/saas/redeem/preview") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const mode = String(body.mode || "DURATION").toUpperCase() === "DISCOUNT" ? "DISCOUNT" : "DURATION";
    const check = await validateRedeemCodeForTenant(body.code, ctx.tenant.id, mode);
    if (!check.ok) {
      return sendJson(res, check.status, { success: false, error: check.error });
    }
    const r = check.row;
    const accType = ctx.tenant.account_type || "INSTANSI";
    const pricing = mode === "DISCOUNT"
      ? ["3_HARI", "7_HARI", "30_HARI"].reduce((acc, pkgCode) => {
          const pkg = getPackageConfig(pkgCode, accType);
          acc[pkgCode] = computeVoucherDiscount(pkg.price, r);
          return acc;
        }, {})
      : null;
    return sendJson(res, 200, {
      success: true,
      redeem: {
        id: r.id,
        code: r.code,
        redeem_type: String(r.redeem_type || "DURATION").toUpperCase(),
        title: r.title || (mode === "DISCOUNT" ? "Voucher Diskon Pembelian" : `Bonus ENCO Pro ${r.duration_days} Hari`),
        duration_days: Number(r.duration_days || 0),
        discount_type: String(r.discount_type || "PERCENT").toUpperCase(),
        discount_value: Number(r.discount_value || 0),
        max_uses: Number(r.max_uses),
        used_count: Number(r.used_count),
        remaining_uses: Math.max(0, Number(r.max_uses) - Number(r.used_count)),
        expires_at: r.expires_at || null,
        pricing
      }
    });
  }

  if (method === "POST" && pathname === "/api/saas/redeem/claim") {
    const ctx = await requireAuth(req, res);
    if (!ctx) return;
    const check = await validateRedeemCodeForTenant(body.code, ctx.tenant.id, "DURATION");
    if (!check.ok) {
      return sendJson(res, check.status, { success: false, error: check.error });
    }
    const r = check.row;
    const nowIso = new Date().toISOString();

    // Atomic quota decrement guard
    const upd = await db
      .prepare(`
        UPDATE redeem_codes
        SET used_count = used_count + 1
        WHERE id = ?
          AND is_active = 1
          AND redeem_type = 'DURATION'
          AND used_count < max_uses
          AND (expires_at IS NULL OR expires_at = '' OR expires_at > ?)
      `)
      .run(r.id, nowIso);
    if (affectedRows(upd) !== 1) {
      return sendJson(res, 409, { success: false, error: "Kode redeem sudah tidak dapat diklaim (kuota habis atau dinonaktifkan)." });
    }

    const days = Math.max(1, Number(r.duration_days) || 1);
    const tenantFresh = await db.prepare("SELECT expires_at FROM tenants WHERE id = ?").get(ctx.tenant.id);
    const isPermanent = tenantFresh && tenantFresh.expires_at === null && ctx.user.role === "SUPERADMIN";
    const now = new Date();
    const baseDate = tenantFresh?.expires_at && new Date(tenantFresh.expires_at) > now
      ? new Date(tenantFresh.expires_at)
      : now;
    const newExpiresAt = isPermanent
      ? null
      : new Date(baseDate.getTime() + days * 86400000).toISOString();

    try {
      await db.prepare(`
        INSERT INTO redeem_claims (id, redeem_code_id, code, redeem_type, tenant_id, user_id, duration_days, discount_amount, order_id, new_expires_at, claimed_at)
        VALUES (?, ?, ?, 'DURATION', ?, ?, ?, 0, '', ?, ?)
      `).run(crypto.randomUUID(), r.id, r.code, ctx.tenant.id, ctx.user.id, days, newExpiresAt || "PERMANENT", nowIso);
    } catch (_) {
      // Roll back quota increment if unique constraint triggered
      await db.prepare("UPDATE redeem_codes SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END WHERE id = ?").run(r.id);
      return sendJson(res, 400, { success: false, error: "Akun Anda sudah pernah mengklaim kode redeem ini." });
    }

    if (!isPermanent) {
      await db.prepare(`
        UPDATE tenants
        SET plan = 'PRO', status = 'ACTIVE', expires_at = ?, max_devices = 1
        WHERE id = ?
      `).run(newExpiresAt, ctx.tenant.id);
    }

    return sendJson(res, 200, {
      success: true,
      claim: {
        code: r.code,
        title: r.title || `Bonus ENCO Pro ${days} Hari`,
        duration_days: days,
        new_expires_at: newExpiresAt
      }
    });
  }

  if (method === "GET" && pathname === "/api/saas/admin/redeem") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const codes = await db.prepare("SELECT * FROM redeem_codes ORDER BY created_at DESC").all();
    const claims = await db.prepare(`
      SELECT c.*, t.name AS tenant_name, u.email AS user_email
      FROM redeem_claims c
      LEFT JOIN tenants t ON t.id = c.tenant_id
      LEFT JOIN users u ON u.id = c.user_id
      ORDER BY c.claimed_at DESC
      LIMIT 300
    `).all();
    return sendJson(res, 200, { success: true, codes, claims });
  }

  if (method === "POST" && pathname === "/api/saas/admin/redeem") {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    let code = String(body.code || "").trim();
    if (!code) {
      const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
      code = `ENCO-${rand}`;
    }
    if (code.length < 3 || code.length > 40) {
      return sendJson(res, 400, { success: false, error: "Kode redeem harus 3–40 karakter." });
    }
    const redeemType = String(body.redeem_type || "DURATION").toUpperCase() === "DISCOUNT" ? "DISCOUNT" : "DURATION";
    const title = String(body.title || "").trim().slice(0, 120) || (redeemType === "DISCOUNT" ? "Voucher Diskon Pembelian" : "Bonus ENCO Pro");
    const durationDays = redeemType === "DURATION" ? Math.min(3650, Math.max(1, parseInt(body.duration_days, 10) || 3)) : 0;
    const discountType = String(body.discount_type || "PERCENT").toUpperCase() === "FIXED" ? "FIXED" : "PERCENT";
    let discountValue = 0;
    if (redeemType === "DISCOUNT") {
      discountValue = Math.max(0, parseInt(body.discount_value, 10) || 0);
      if (discountType === "PERCENT" && (discountValue < 1 || discountValue > 99)) {
        return sendJson(res, 400, { success: false, error: "Diskon persen harus antara 1% sampai 99%." });
      }
      if (discountType === "FIXED" && discountValue < 1000) {
        return sendJson(res, 400, { success: false, error: "Diskon nominal minimal Rp 1.000." });
      }
    }
    const maxUses = Math.min(100000, Math.max(1, parseInt(body.max_uses, 10) || 1));
    let expiresAt = null;
    if (body.expires_at) {
      const rawExp = String(body.expires_at).trim();
      const parsed = rawExp.length === 10 ? new Date(`${rawExp}T23:59:59+07:00`) : new Date(rawExp);
      if (Number.isNaN(parsed.getTime())) {
        return sendJson(res, 400, { success: false, error: "Tanggal batas kadaluarsa kode tidak valid." });
      }
      expiresAt = parsed.toISOString();
    }
    const exists = await db.prepare("SELECT id FROM redeem_codes WHERE code = ?").get(code);
    if (exists) {
      return sendJson(res, 409, { success: false, error: `Kode "${code}" sudah ada. Gunakan kode lain.` });
    }
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    await db.prepare(`
      INSERT INTO redeem_codes (id, code, title, redeem_type, duration_days, discount_type, discount_value, max_uses, used_count, expires_at, is_active, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)
    `).run(id, code, title, redeemType, durationDays, discountType, discountValue, maxUses, expiresAt, ctx.user.email || ctx.user.id, createdAt);
    return sendJson(res, 201, {
      success: true,
      data: {
        id, code, title, redeem_type: redeemType, duration_days: durationDays,
        discount_type: discountType, discount_value: discountValue,
        max_uses: maxUses, used_count: 0, expires_at: expiresAt, is_active: 1, created_at: createdAt
      }
    });
  }

  if (method === "PATCH" && pathname.startsWith("/api/saas/admin/redeem/")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const id = decodeURIComponent(pathname.split("/")[5]);
    const row = await db.prepare("SELECT * FROM redeem_codes WHERE id = ?").get(id);
    if (!row) return sendJson(res, 404, { success: false, error: "Kode redeem tidak ditemukan." });
    const nextActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : (row.is_active ? 0 : 1);
    await db.prepare("UPDATE redeem_codes SET is_active = ? WHERE id = ?").run(nextActive, id);
    return sendJson(res, 200, { success: true, is_active: nextActive });
  }

  if (method === "DELETE" && pathname.startsWith("/api/saas/admin/redeem/")) {
    const ctx = await requireSuperadmin(req, res);
    if (!ctx) return;
    const id = decodeURIComponent(pathname.split("/")[5]);
    const del = await db.prepare("DELETE FROM redeem_codes WHERE id = ?").run(id);
    if (affectedRows(del) === 0) return sendJson(res, 404, { success: false, error: "Kode redeem tidak ditemukan." });
    return sendJson(res, 200, { success: true });
  }

  return sendJson(res, 404, { success: false, error: `Endpoint ${method} ${pathname} tidak ditemukan.` });
  };
}

module.exports = { createRouter };
