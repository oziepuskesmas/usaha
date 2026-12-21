const crypto = require("node:crypto");
function getJwtSecret() {
  const secret = String(process.env.JWT_SECRET || "").trim();
  if (secret.length < 32) {
    throw new Error("JWT_SECRET wajib diset di environment (minimal 32 karakter).");
  }
  return secret;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !String(storedHash).includes(":")) return false;
  const [salt, keyHex] = String(storedHash).split(":");
  const expected = Buffer.from(keyHex, "hex");
  const actual = crypto.scryptSync(String(password), salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function b64urlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function b64urlDecode(str) {
  const norm = String(str).replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  return Buffer.from(norm + pad, "base64").toString("utf8");
}

function signJwt(payload, expiresInSec = 7 * 86400) {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const header = b64urlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64urlEncode(
    JSON.stringify({
      ...payload,
      iat: nowSec,
      iatMs: nowMs,
      exp: nowSec + expiresInSec
    })
  );
  const sig = b64urlEncode(
    crypto.createHmac("sha256", getJwtSecret()).update(`${header}.${body}`).digest()
  );
  return `${header}.${body}.${sig}`;
}

function verifyJwt(token) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expectedSig = b64urlEncode(
      crypto.createHmac("sha256", getJwtSecret()).update(`${header}.${body}`).digest()
    );
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(b64urlDecode(body));
    if (parsed.exp && Math.floor(Date.now() / 1000) > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const SESSION_COOKIE_NAME = "enco_saas_session";

function parseCookies(cookieHeader = "") {
  const out = {};
  const raw = String(cookieHeader || "");
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function buildSessionCookie(token, maxAgeSec, req) {
  const host = String(req?.headers?.host || "").toLowerCase();
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").toLowerCase();
  const isLocal = host.startsWith("localhost") || host.startsWith("127.0.0.1") || host.startsWith("[::1]");
  const secure = proto === "https" || !isLocal;
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(String(token || ""))}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(Number(maxAgeSec) || 0))}`
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function buildClearSessionCookie(req) {
  return buildSessionCookie("", 0, req);
}

async function verifyAdminCookieAccess(db, cookieHeader = "") {
  const cookies = parseCookies(cookieHeader);
  const token = String(cookies[SESSION_COOKIE_NAME] || "").trim();
  if (!token) return { allowed: false, status: 401, redirect: "/" };

  const decoded = verifyJwt(token);
  if (!decoded?.userId) return { allowed: false, status: 401, redirect: "/" };

  const user = await db.prepare("SELECT id, role, tenant_id, is_active FROM users WHERE id = ? AND is_active = 1").get(decoded.userId);
  if (!user) return { allowed: false, status: 401, redirect: "/" };

  const tenant = await db.prepare("SELECT id, last_kicked_at FROM tenants WHERE id = ?").get(user.tenant_id);
  if (!tenant) return { allowed: false, status: 401, redirect: "/" };

  const tokenIssuedMs = Number(decoded.iatMs || (decoded.iat ? Number(decoded.iat) * 1000 : 0));
  const tenantKickMs = tenant.last_kicked_at ? Date.parse(tenant.last_kicked_at) : NaN;
  if (Number.isFinite(tenantKickMs) && tokenIssuedMs > 0 && tokenIssuedMs < tenantKickMs) {
    return { allowed: false, status: 401, redirect: "/" };
  }

  if (String(user.role || "").toUpperCase() !== "SUPERADMIN") {
    return { allowed: false, status: 403, redirect: "/dashboard" };
  }

  return { allowed: true, user };
}

module.exports = {
  SESSION_COOKIE_NAME,
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
  verifyAdminCookieAccess
};
