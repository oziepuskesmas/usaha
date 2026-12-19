const http = require("http");
const https = require("https");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3000);
const RELAY_SECRET = String(process.env.RELAY_SECRET || "").trim();
if (!RELAY_SECRET) {
  console.error("FATAL: RELAY_SECRET wajib diset di environment variable.");
  process.exit(1);
}
const MAX_REQ_BODY_BYTES = 256 * 1024;
const MAX_UPSTREAM_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_HOSTS = new Set(["my.ipaymu.com", "sandbox.ipaymu.com"]);

function verifySecret(provided) {
  const a = crypto.createHash("sha256").update(String(provided || "")).digest();
  const b = crypto.createHash("sha256").update(RELAY_SECRET).digest();
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req, maxBytes = MAX_REQ_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers["content-length"] || 0);
    if (contentLength > maxBytes) {
      const err = new Error("Ukuran request melebihi batas");
      err.statusCode = 413;
      req.destroy();
      return reject(err);
    }
    const chunks = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        const err = new Error("Ukuran request melebihi batas");
        err.statusCode = 413;
        req.destroy();
        return reject(err);
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (!done) reject(err);
    });
  });
}

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { timeout: 10000 }, (resp) => {
        let data = "";
        resp.on("data", (c) => (data += c));
        resp.on("end", () => {
          try {
            resolve({ status: resp.statusCode || 200, body: JSON.parse(data) });
          } catch {
            resolve({ status: resp.statusCode || 200, body: data });
          }
        });
      })
      .on("error", reject);
  });
}

function forwardToIpaymu({ targetUrl, method, headers, body }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    if (!ALLOWED_HOSTS.has(parsed.hostname)) {
      return reject(new Error("Host tujuan tidak diizinkan"));
    }

    const fwdHeaders = {};
    for (const [k, v] of Object.entries(headers || {})) {
      const lower = String(k).toLowerCase();
      if (lower === "host" || lower === "content-length") continue;
      if (v !== undefined && v !== null) fwdHeaders[k] = String(v);
    }
    if (body) {
      fwdHeaders["Content-Length"] = Buffer.byteLength(body);
    }

    const req = https.request(
      {
        hostname: parsed.hostname,
        port: 443,
        path: parsed.pathname + parsed.search,
        method: method || "POST",
        headers: fwdHeaders,
        timeout: 15000
      },
      (resp) => {
        const respLen = Number(resp.headers["content-length"] || 0);
        if (respLen > MAX_UPSTREAM_BODY_BYTES) {
          resp.destroy();
          return reject(new Error("Respons iPaymu melebihi batas ukuran"));
        }
        const chunks = [];
        let total = 0;
        let done = false;
        resp.on("data", (c) => {
          if (done) return;
          total += c.length;
          if (total > MAX_UPSTREAM_BODY_BYTES) {
            done = true;
            resp.destroy();
            return reject(new Error("Respons iPaymu melebihi batas ukuran"));
          }
          chunks.push(c);
        });
        resp.on("end", () => {
          if (done) return;
          resolve({
            status: resp.statusCode || 502,
            contentType: resp.headers["content-type"] || "application/json",
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
        resp.on("error", (err) => {
          if (!done) reject(err);
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error("Timeout menghubungi iPaymu"));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (req.method === "GET" && urlPath === "/") {
    return sendJson(res, 200, { ok: true, service: "enco-ipaymu-relay" });
  }

  if (req.method === "GET" && urlPath === "/ip") {
    try {
      const out = await httpsGetJson("https://api.ipify.org?format=json");
      return sendJson(res, 200, { ok: true, outbound: out.body });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: String(err.message || err) });
    }
  }

  if (req.method === "POST" && urlPath === "/relay") {
    const token = String(req.headers["x-relay-secret"] || "");
    if (!verifySecret(token)) {
      return sendJson(res, 401, { ok: false, error: "Unauthorized" });
    }
    try {
      const raw = await readBody(req);
      const payload = JSON.parse(raw || "{}");
      if (!payload.url) {
        return sendJson(res, 400, { ok: false, error: "Parameter url wajib diisi" });
      }
      const fwd = await forwardToIpaymu({
        targetUrl: payload.url,
        method: payload.method || "POST",
        headers: payload.headers || {},
        body: typeof payload.body === "string" ? payload.body : payload.body ? JSON.stringify(payload.body) : ""
      });
      res.writeHead(fwd.status, {
        "Content-Type": fwd.contentType,
        "Content-Length": Buffer.byteLength(fwd.body)
      });
      return res.end(fwd.body);
    } catch (err) {
      const code = Number(err.statusCode) || 502;
      return sendJson(res, code, { ok: false, error: String(err.message || err) });
    }
  }

  return sendJson(res, 404, { ok: false, error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`enco-ipaymu-relay listening on port ${PORT}`);
});
