const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { handleApi } = require("./src/router");
const { db } = require("./src/db");
const { verifyAdminCookieAccess } = require("./src/security");

const PORT = Number(process.env.PORT) || 3700;
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const MAX_BYTES = 15 * 1024 * 1024;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        reject(new Error("Payload terlalu besar"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      const ct = String(req.headers["content-type"] || "").toLowerCase();
      if (ct.includes("application/x-www-form-urlencoded")) {
        return resolve(Object.fromEntries(new URLSearchParams(raw)));
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Format JSON tidak valid"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(res, filePath) {
  const safePath = path.normalize(filePath);
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(safePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  let urlObj;
  try {
    urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ success: false, error: "Bad Request: malformed Host or URL" }));
    return;
  }
  const pathname = urlObj.pathname;

  if (pathname.startsWith("/api/")) {
    try {
      const body = req.method === "POST" || req.method === "PUT" ? await readJsonBody(req) : {};
      await handleApi(req, res, urlObj, body);
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ success: false, error: err.message || "Bad Request" }));
    }
    return;
  }

  // Page routes
  if (pathname === "/" || pathname === "/index.html") {
    return serveStatic(res, path.join(PUBLIC_DIR, "index.html"));
  }
  if (pathname === "/dashboard" || pathname === "/dashboard.html") {
    return serveStatic(res, path.join(PUBLIC_DIR, "dashboard.html"));
  }
  if (pathname === "/admin" || pathname === "/admin.html" || pathname === "/admin.js") {
    const access = await verifyAdminCookieAccess(db, req.headers.cookie || "");
    if (!access.allowed) {
      if (pathname === "/admin.js") {
        res.writeHead(access.status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store, private" });
        res.end("Forbidden");
        return;
      }
      res.writeHead(302, { Location: access.redirect, "Cache-Control": "no-store, private" });
      res.end();
      return;
    }
    res.setHeader("Cache-Control", "no-store, private");
    const targetFile = pathname === "/admin.js" ? "admin.js" : "admin.html";
    return serveStatic(res, path.join(PUBLIC_DIR, targetFile));
  }

  return serveStatic(res, path.join(PUBLIC_DIR, pathname.replace(/^\/+/, "")));
});

server.listen(PORT, () => {
  console.log(`[ENCO SaaS] Server berjalan di http://localhost:${PORT}`);
});
