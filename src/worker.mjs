import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createRouter } = require("./router.js");
const { createD1Adapter, createD1Wilayah } = require("./d1-adapter.js");

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

export default {
  async fetch(request, env) {
    if (env.JWT_SECRET) process.env.JWT_SECRET = env.JWT_SECRET;
    if (env.TURNSTILE_SECRET) process.env.TURNSTILE_SECRET = env.TURNSTILE_SECRET;

    const urlObj = new URL(request.url);
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (urlObj.pathname.startsWith("/api/")) {
      let body = {};
      if (method === "POST" || method === "PATCH" || method === "PUT") {
        const raw = await request.text();
        if (raw) {
          try {
            body = JSON.parse(raw);
          } catch {
            return new Response(JSON.stringify({ success: false, error: "Invalid JSON body" }), {
              status: 400,
              headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS }
            });
          }
        }
      }

      const router = createRouter({
        db: createD1Adapter(env.DB),
        wilayah: createD1Wilayah(env.DB)
      });

      let statusCode = 200;
      let respHeaders = { ...CORS_HEADERS };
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

      await router({ method, headers: reqHeaders, socket: {} }, resShim, urlObj, body);
      return new Response(respBody, { status: statusCode, headers: respHeaders });
    }

    // Serve static assets from ./public (with clean /dashboard and /admin routes)
    if (urlObj.pathname === "/dashboard" || urlObj.pathname === "/admin") {
      const mapped = new URL(urlObj);
      mapped.pathname = `${urlObj.pathname}.html`;
      return env.ASSETS.fetch(new Request(mapped.toString(), request));
    }

    return env.ASSETS.fetch(request);
  }
};
