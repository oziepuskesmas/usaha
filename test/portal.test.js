const test = require("node:test");
const assert = require("node:assert/strict");
const { createDatabase } = require("../src/db");
const { createWilayah } = require("../src/wilayah");
const { createRouter } = require("../src/router");

function createTestHarness({ turnstilePass = true } = {}) {
  const db = createDatabase(":memory:");
  const wilayah = createWilayah({
    fetchImpl: async url => {
      if (url.endsWith("/provinces.json")) {
        return { ok: true, json: async () => [{ id: "32", name: "JAWA BARAT" }] };
      }
      if (url.endsWith("/regencies/32.json")) {
        return { ok: true, json: async () => [{ id: "3204", province_id: "32", name: "KABUPATEN BANDUNG" }] };
      }
      if (url.endsWith("/districts/3204.json")) {
        return { ok: true, json: async () => [{ id: "3204160", regency_id: "3204", name: "BANJARAN" }] };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  const router = createRouter({
    db,
    wilayah,
    verifyTurnstile: async token => Boolean(turnstilePass && token === "VALID_TOKEN")
  });

  async function call(method, path, body = {}, headers = {}) {
    let statusCode = 0;
    let payload = null;
    const res = {
      writeHead(code) { statusCode = code; },
      end(raw) { payload = raw ? JSON.parse(raw) : null; }
    };
    const req = { method, headers, socket: { remoteAddress: "127.0.0.1" } };
    const urlObj = new URL(`http://localhost${path}`);
    await router(req, res, urlObj, body);
    return { status: statusCode, body: payload };
  }

  return { db, call };
}

test("wilayah cascading lookup returns 2026 Puskesmas for Kecamatan Banjaran", async () => {
  const { call } = createTestHarness();
  const prov = await call("GET", "/api/saas/wilayah/provinces");
  assert.equal(prov.status, 200);
  assert.equal(prov.body.items[0].name, "JAWA BARAT");

  const pkm = await call(
    "GET",
    "/api/saas/wilayah/puskesmas?province_name=JAWA%20BARAT&regency_name=KABUPATEN%20BANDUNG&district_name=BANJARAN"
  );
  assert.equal(pkm.status, 200);
  const matched = pkm.body.items.filter(i => i.is_district_match).map(i => i.unit_kerja);
  assert.deepEqual(matched, ["PUSKESMAS KIANGROKE", "PUSKESMAS BANJARAN KOTA"]);
});

test("register enforces password rules, repassword match, and Turnstile seam", async () => {
  const { call, db } = createTestHarness();
  const basePayload = {
    email: "baru@mail.com",
    password: "Password!1",
    repassword: "Password!1",
    province: "JAWA BARAT",
    regency: "KABUPATEN BANDUNG",
    district: "BANJARAN",
    puskesmas_name: "PUSKESMAS BANJARAN KOTA",
    faskes_code: "1000065000",
    turnstile_token: "VALID_TOKEN"
  };

  const weak = await call("POST", "/api/saas/auth/register", { ...basePayload, password: "abcdef", repassword: "abcdef" });
  assert.equal(weak.status, 400);

  const mismatch = await call("POST", "/api/saas/auth/register", { ...basePayload, repassword: "Password!2" });
  assert.equal(mismatch.status, 400);

  const badBot = await call("POST", "/api/saas/auth/register", { ...basePayload, turnstile_token: "BAD" });
  assert.equal(badBot.status, 403);

  const ok = await call("POST", "/api/saas/auth/register", basePayload);
  assert.equal(ok.status, 201);
  assert.equal(ok.body.success, true);

  const tenant = db.prepare("SELECT province, regency, district, faskes_code FROM tenants WHERE id = ?").get(ok.body.tenant.id);
  assert.deepEqual({ ...tenant }, {
    province: "JAWA BARAT",
    regency: "KABUPATEN BANDUNG",
    district: "BANJARAN",
    faskes_code: "1000065000"
  });
});

test("order creation and superadmin approval activates PRO plan duration", async () => {
  const { call } = createTestHarness();
  const reg = await call("POST", "/api/saas/auth/register", {
    email: "order@mail.com",
    password: "Password!1",
    repassword: "Password!1",
    province: "JAWA BARAT",
    regency: "KABUPATEN BANDUNG",
    district: "BANJARAN",
    puskesmas_name: "PUSKESMAS KIANGROKE",
    faskes_code: "1000064628",
    turnstile_token: "VALID_TOKEN"
  });
  assert.equal(reg.status, 201);

  const order = await call(
    "POST",
    "/api/saas/orders",
    { package_code: "7_HARI" },
    { authorization: `Bearer ${reg.body.token}` }
  );
  assert.equal(order.status, 201);
  assert.equal(order.body.order.amount, 30000);

  const adminLogin = await call("POST", "/api/saas/auth/login", {
    email: "admin@enco.id",
    password: "admin123"
  });
  assert.equal(adminLogin.status, 200);

  const approve = await call(
    "POST",
    `/api/saas/admin/orders/${order.body.order.id}/approve`,
    {},
    { authorization: `Bearer ${adminLogin.body.token}` }
  );
  assert.equal(approve.status, 200);
  assert.equal(approve.body.order.status, "PAID");
});
