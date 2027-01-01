import routerCorePkg from "./router-core.js";
import enokRouterPkg from "./enok-router.js";
import d1AdapterPkg from "./d1-adapter.js";
import ipaymuPkg from "./ipaymu.js";
import entryStorePkg from "./entry-store.js";
import dynamoBucketPkg from "./dynamo-bucket.js";
import securityPkg from "./security.js";

const { createRouter } = routerCorePkg;
const { handleEnokApi } = enokRouterPkg;
const { createD1Adapter, createD1Wilayah } = d1AdapterPkg;
const { createIpaymuGateway } = ipaymuPkg;
const { createR2EntryStore } = entryStorePkg;
const { createDynamoBucket } = dynamoBucketPkg;
const { verifyAdminCookieAccess } = securityPkg;

const ALLOWED_ADMIN_ORIGINS = new Set(["https://tokozie.web.id", "https://enco.web.id"]);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
};

function getCorsHeaders(request, pathname) {
  const isAdminPath = pathname.startsWith("/api/saas/admin/") || pathname.startsWith("/api/enok/admin/");
  const origin = String(request.headers.get("origin") || "").trim();
  const base = {
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-IPv4, X-Device-Id, X-Device-Name, X-Device-HWID, X-Client-Type",
    ...SECURITY_HEADERS
  };
  if (isAdminPath) {
    if (ALLOWED_ADMIN_ORIGINS.has(origin)) {
      return { ...base, "Access-Control-Allow-Origin": origin, "Vary": "Origin" };
    }
    return base;
  }
  return { ...base, "Access-Control-Allow-Origin": "*" };
}

export default {
  async fetch(request, env) {
    if (env.JWT_SECRET) process.env.JWT_SECRET = env.JWT_SECRET;
    if (env.TURNSTILE_SECRET) process.env.TURNSTILE_SECRET = env.TURNSTILE_SECRET;

    const urlObj = new URL(request.url);
    const method = request.method.toUpperCase();
    const host = urlObj.hostname.toLowerCase();

    const corsHeaders = getCorsHeaders(request, urlObj.pathname);
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // Redirect domain lama (enco.web.id / www.*) ke domain utama tokozie.web.id
    // Jalur /api/* tetap dilayani langsung agar APK/Desktop lama & webhook tidak putus.
    if (
      (host === "enco.web.id" || host === "www.enco.web.id" || host === "www.tokozie.web.id") &&
      !urlObj.pathname.startsWith("/api/") &&
      (method === "GET" || method === "HEAD")
    ) {
      const nextPath = (urlObj.pathname === "/index.html") ? "/" : urlObj.pathname;
      const target = new URL(nextPath + urlObj.search, "https://tokozie.web.id");
      return new Response(null, {
        status: 301,
        headers: {
          Location: target.toString(),
          "Cache-Control": "public, max-age=300"
        }
      });
    }

    if (urlObj.pathname.startsWith("/api/")) {
      let body = {};
      if (method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE") {
        const MAX_BODY_BYTES = 2 * 1024 * 1024;
        const contentLen = Number(request.headers.get("content-length") || 0);
        if (contentLen > MAX_BODY_BYTES) {
          return new Response(JSON.stringify({ success: false, error: "Ukuran request terlalu besar." }), {
            status: 413,
            headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders }
          });
        }
        const raw = await request.text();
        if (raw.length > MAX_BODY_BYTES) {
          return new Response(JSON.stringify({ success: false, error: "Ukuran request terlalu besar." }), {
            status: 413,
            headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders }
          });
        }
        if (raw) {
          const ct = (request.headers.get("content-type") || "").toLowerCase();
          if (ct.includes("application/x-www-form-urlencoded")) {
            body = Object.fromEntries(new URLSearchParams(raw));
          } else {
            try {
              body = JSON.parse(raw);
            } catch {
              return new Response(JSON.stringify({ success: false, error: "Invalid JSON body" }), {
                status: 400,
                headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders }
              });
            }
          }
        }
      }

      if (urlObj.pathname.startsWith("/api/enok/")) {
        let statusCode = 200;
        let respHeaders = { ...corsHeaders };
        let respBody = "";
        const resShim = {
          writeHead(code, headers = {}) {
            statusCode = code;
            respHeaders = { ...respHeaders, ...headers };
          },
          end(data = "") {
            respBody = data;
          }
        };
        const reqHeaders = {};
        request.headers.forEach((v, k) => {
          reqHeaders[k.toLowerCase()] = v;
        });
        await handleEnokApi({
          env,
          req: { method, headers: reqHeaders },
          res: resShim,
          urlObj,
          method,
          body,
          telegramConfig: {
            botToken: env.TELEGRAM_BOT_TOKEN || "",
            chatId: env.TELEGRAM_CHAT_ID || ""
          }
        });
        return new Response(respBody, { status: statusCode, headers: respHeaders });
      }

      const router = createRouter({
        db: createD1Adapter(env.DB),
        wilayah: createD1Wilayah(env.DB),
        entryStore: createR2EntryStore(createDynamoBucket(env) || env.ENTRIES_R2),
        telegramConfig: {
          botToken: env.TELEGRAM_BOT_TOKEN || "",
          chatId: env.TELEGRAM_CHAT_ID || "",
          webhookSecret: env.TELEGRAM_WEBHOOK_SECRET || ""
        },
        emailConfig: {
          resendApiKey: env.RESEND_API_KEY || "",
          fromEmail: env.RESEND_FROM_EMAIL || "Tokozie <noreply@tokozie.web.id>"
        },
        paymentGateway: createIpaymuGateway({
          va: env.IPAYMU_VA,
          apiKey: env.IPAYMU_API_KEY,
          isSandbox: env.IPAYMU_SANDBOX,
          relayUrl: env.IPAYMU_RELAY_URL,
          relaySecret: env.IPAYMU_RELAY_SECRET
        })
      });

      let statusCode = 200;
      let respHeaders = { ...corsHeaders };
      let respBody = "";

      const resShim = {
        writeHead(code, headers = {}) {
          statusCode = code;
          respHeaders = { ...respHeaders, ...headers };
        },
        end(data = "") {
          respBody = data;
        }
      };

      const reqHeaders = {};
      request.headers.forEach((v, k) => {
        reqHeaders[k.toLowerCase()] = v;
      });

      await router({ method, headers: reqHeaders, cf: request.cf || {}, socket: {} }, resShim, urlObj, body);
      return new Response(respBody, { status: statusCode, headers: respHeaders });
    }

    // Server-side gate untuk halaman & script Superadmin (/admin, /admin.html, /admin.js)
    if (urlObj.pathname === "/admin" || urlObj.pathname === "/admin.html" || urlObj.pathname === "/admin.js") {
      const access = await verifyAdminCookieAccess(createD1Adapter(env.DB), request.headers.get("cookie") || "");
      if (!access.allowed) {
        if (urlObj.pathname === "/admin.js") {
          return new Response("Forbidden", {
            status: access.status,
            headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store, private" }
          });
        }
        return new Response(null, {
          status: 302,
          headers: { Location: access.redirect, "Cache-Control": "no-store, private" }
        });
      }
      if (urlObj.pathname === "/admin.html") {
        return new Response(null, {
          status: 302,
          headers: { Location: "/admin", "Cache-Control": "no-store, private" }
        });
      }
      // Jangan rewrite /admin -> /admin.html: dengan html_handling default (auto-trailing-slash),
      // env.ASSETS.fetch('/admin.html') membalas 307 ke /admin sehingga memicu ERR_TOO_MANY_REDIRECTS.
      const assetRes = await env.ASSETS.fetch(request);
      const nextHeaders = new Headers(assetRes.headers);
      nextHeaders.set("Cache-Control", "no-store, private");
      Object.entries(SECURITY_HEADERS).forEach(([k, v]) => nextHeaders.set(k, v));
      return new Response(assetRes.body, { status: assetRes.status, headers: nextHeaders });
    }

    // Halaman utama tokozie.web.id menyajikan portal pilihan ENCO / ENOK (public/index.html) secara langsung tanpa redirect.
    // Serve landing page ENCO di /enco (public/enco.html) tanpa rewrite .html agar tidak memicu ERR_TOO_MANY_REDIRECTS.
    if (urlObj.pathname === "/index.html" && (method === "GET" || method === "HEAD")) {
      const target = new URL("/" + urlObj.search, urlObj.origin);
      return new Response(null, {
        status: 302,
        headers: { Location: target.toString(), "Cache-Control": "no-store" }
      });
    }
    if (urlObj.pathname === "/enco") {
      return env.ASSETS.fetch(request);
    }
    if (urlObj.pathname === "/enco/") {
      const mapped = new URL(urlObj);
      mapped.pathname = "/enco";
      return env.ASSETS.fetch(new Request(mapped.toString(), request));
    }

    // Serve halaman Coming Soon ENOK di /enok
    // Jangan rewrite /enok -> /enok.html: html_handling default membalas 307 ke /enok (ERR_TOO_MANY_REDIRECTS).
    if (urlObj.pathname === "/enok") {
      return env.ASSETS.fetch(request);
    }
    if (urlObj.pathname === "/enok/") {
      const mapped = new URL(urlObj);
      mapped.pathname = "/enok";
      return env.ASSETS.fetch(new Request(mapped.toString(), request));
    }

    // Serve Dashboard & Auth ENOK terpisah di /dashboardenok (tanpa rewrite .html)
    if (urlObj.pathname === "/dashboardenok") {
      return env.ASSETS.fetch(request);
    }
    if (urlObj.pathname === "/dashboardenok/") {
      const mapped = new URL(urlObj);
      mapped.pathname = "/dashboardenok";
      return env.ASSETS.fetch(new Request(mapped.toString(), request));
    }

    // Serve static assets from ./public with clean URL routes
    // Jangan rewrite /<slug> -> /<slug>.html: html_handling default membalas 307 balik ke /<slug> (ERR_TOO_MANY_REDIRECTS).
    const CLEAN_ROUTES = new Set(["/dashboard", "/syarat-ketentuan", "/refund-policy", "/faq", "/kontak"]);
    if (CLEAN_ROUTES.has(urlObj.pathname)) {
      return env.ASSETS.fetch(request);
    }
    if (urlObj.pathname.endsWith("/") && CLEAN_ROUTES.has(urlObj.pathname.slice(0, -1))) {
      const mapped = new URL(urlObj);
      mapped.pathname = urlObj.pathname.slice(0, -1);
      return env.ASSETS.fetch(new Request(mapped.toString(), request));
    }

    return env.ASSETS.fetch(request);
  }
};
