const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createDatabase } = require("../src/db");
const { createWilayah } = require("../src/wilayah");
const { createD1Adapter, createD1Wilayah } = require("../src/d1-adapter");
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

test("D1 adapter and D1 migration SQL run full registration flow", async () => {
  const rawSqlite = new DatabaseSync(":memory:");
  const initSql = fs.readFileSync(path.join(__dirname, "..", "migrations", "0001_init.sql"), "utf8");
  rawSqlite.exec(initSql);
  const mig003 = fs.readFileSync(path.join(__dirname, "..", "migrations", "0003_devices_ip_location_and_max1.sql"), "utf8");
  rawSqlite.exec(mig003);
  rawSqlite.prepare(
    "INSERT INTO puskesmas (kode_instansi, unit_kerja, alamat, kecamatan_norm, kabupaten_norm, provinsi_norm) VALUES (?, ?, ?, ?, ?, ?)"
  ).run("1000065000", "PUSKESMAS BANJARAN KOTA", "Jl. Pajagalan No. 18", "BANJARAN", "BANDUNG", "JAWA BARAT");

  const fakeD1 = {
    prepare(sql) {
      const stmt = rawSqlite.prepare(sql);
      const bound = (args = []) => ({
        async first() { return stmt.get(...args) || null; },
        async all() { return { results: stmt.all(...args) }; },
        async run() { return stmt.run(...args); }
      });
      return {
        ...bound([]),
        bind(...args) { return bound(args); }
      };
    }
  };

  const router = createRouter({
    db: createD1Adapter(fakeD1),
    wilayah: createD1Wilayah(fakeD1),
    verifyTurnstile: async token => token === "VALID_TOKEN"
  });

  let statusCode = 0;
  let body = null;
  const res = {
    writeHead(c) { statusCode = c; },
    end(raw) { body = JSON.parse(raw); }
  };

  await router(
    { method: "GET", headers: {}, socket: {} },
    res,
    new URL("http://localhost/api/saas/wilayah/puskesmas?province_name=JAWA%20BARAT&regency_name=KABUPATEN%20BANDUNG&district_name=BANJARAN"),
    {}
  );
  assert.equal(statusCode, 200);
  assert.equal(body.items[0].unit_kerja, "PUSKESMAS BANJARAN KOTA");

  await router(
    { method: "POST", headers: {}, socket: {} },
    res,
    new URL("http://localhost/api/saas/auth/register"),
    {
      email: "d1user@mail.com",
      password: "Password!1",
      repassword: "Password!1",
      province: "JAWA BARAT",
      regency: "KABUPATEN BANDUNG",
      district: "BANJARAN",
      puskesmas_name: "PUSKESMAS BANJARAN KOTA",
      faskes_code: "1000065000",
      turnstile_token: "VALID_TOKEN"
    }
  );
  assert.equal(statusCode, 201);
  assert.equal(body.success, true);

  // Verify authenticated entitlement lookup with device_id works on async D1 adapter
  await router(
    { method: "POST", headers: {}, socket: {} },
    res,
    new URL("http://localhost/api/saas/auth/login"),
    {
      email: "d1user@mail.com",
      password: "Password!1",
      device_id: "web-test-1",
      device_name: "Web Control Panel",
      turnstile_token: "VALID_TOKEN"
    }
  );
  assert.equal(statusCode, 200);
  const token = body.token;

  await router(
    { method: "GET", headers: { authorization: `Bearer ${token}` }, socket: {} },
    res,
    new URL("http://localhost/api/saas/entitlement"),
    {}
  );
  assert.equal(statusCode, 200);
  assert.equal(body.success, true);
});

test("iPaymu QRIS order and webhook activate PRO plan automatically", async () => {
  const { call, db } = createTestHarness();
  const stubGateway = {
    isConfigured: true,
    async createQrisPayment({ orderId, amount }) {
      return { trxId: "TRX-999", qrString: `000201010212${orderId}`, expired: "2026-12-05", total: amount };
    }
  };
  const router = createRouter({
    db,
    wilayah: createWilayah({ fetchImpl: async () => ({ ok: true, json: async () => [] }) }),
    verifyTurnstile: async () => true,
    paymentGateway: stubGateway
  });

  let statusCode = 0;
  let body = null;
  const res = {
    writeHead(c) { statusCode = c; },
    end(raw) { body = JSON.parse(raw); }
  };

  await router(
    { method: "POST", headers: {}, socket: {} },
    res,
    new URL("http://localhost/api/saas/auth/register"),
    {
      email: "qris@mail.com",
      password: "Password!1",
      repassword: "Password!1",
      province: "JAWA BARAT",
      regency: "KABUPATEN BANDUNG",
      district: "BANJARAN",
      puskesmas_name: "PUSKESMAS BANJARAN KOTA",
      faskes_code: "1000065000",
      turnstile_token: "VALID_TOKEN"
    }
  );
  assert.equal(statusCode, 201);
  const token = body.token;

  await router(
    { method: "POST", headers: { authorization: `Bearer ${token}`, host: "enco.web.id" }, socket: {} },
    res,
    new URL("http://localhost/api/saas/orders"),
    { package_code: "7_HARI" }
  );
  assert.equal(statusCode, 201);
  assert.equal(body.qris.trxId, "TRX-999");
  const orderId = body.order.id;

  await router(
    { method: "POST", headers: {}, socket: {} },
    res,
    new URL("http://localhost/api/saas/webhooks/ipaymu"),
    { reference_id: orderId, trx_id: "TRX-999", status: "berhasil", status_code: "1" }
  );
  assert.equal(statusCode, 200);

  await router(
    { method: "GET", headers: { authorization: `Bearer ${token}` }, socket: {} },
    res,
    new URL(`http://localhost/api/saas/orders/${orderId}`),
    {}
  );
  assert.equal(statusCode, 200);
  assert.equal(body.order.status, "PAID");
});
