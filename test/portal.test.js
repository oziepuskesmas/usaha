const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const crypto = require("node:crypto");
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-for-unit-tests-min-32-chars-ok";
process.env.INITIAL_ADMIN_EMAIL = process.env.INITIAL_ADMIN_EMAIL || "admin@enco.id";
process.env.INITIAL_ADMIN_PASSWORD = process.env.INITIAL_ADMIN_PASSWORD || "Admin#Test1234";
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
    let respHeaders = {};
    const res = {
      writeHead(code, hdrs = {}) { statusCode = code; respHeaders = { ...respHeaders, ...hdrs }; },
      end(raw) { payload = raw ? JSON.parse(raw) : null; }
    };
    const req = { method, headers, socket: { remoteAddress: "127.0.0.1" } };
    const urlObj = new URL(`http://localhost${path}`);
    await router(req, res, urlObj, body);
    return { status: statusCode, body: payload, headers: respHeaders };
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
  assert.equal(order.body.order.amount, 40000);

  const adminLogin = await call("POST", "/api/saas/auth/login", {
    email: "admin@enco.id",
    password: "Admin#Test1234"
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
  assert.equal(approve.body.order.payment_method, "Manual Admin");

  const rev = await call(
    "GET",
    "/api/saas/admin/revenue",
    null,
    { authorization: `Bearer ${adminLogin.body.token}` }
  );
  assert.equal(rev.status, 200);
  assert.equal(rev.body.success, true);
  assert.equal(rev.body.summary.paidCount, 1);
  assert.equal(rev.body.summary.totalAll, 40000);
  assert.equal(rev.body.data.length, 1);
  assert.equal(rev.body.data[0].payment_method, "Manual Admin");

  const del = await call(
    "DELETE",
    `/api/saas/admin/orders/${order.body.order.id}`,
    null,
    { authorization: `Bearer ${adminLogin.body.token}` }
  );
  assert.equal(del.status, 200);
  assert.equal(del.body.deletedId, order.body.order.id);

  const delAgain = await call(
    "DELETE",
    `/api/saas/admin/orders/${order.body.order.id}`,
    null,
    { authorization: `Bearer ${adminLogin.body.token}` }
  );
  assert.equal(delAgain.status, 404);

  const revAfterDel = await call(
    "GET",
    "/api/saas/admin/revenue",
    null,
    { authorization: `Bearer ${adminLogin.body.token}` }
  );
  assert.equal(revAfterDel.status, 200);
  assert.equal(revAfterDel.body.summary.paidCount, 0);
  assert.equal(revAfterDel.body.summary.totalAll, 0);
});

test("D1 adapter and D1 migration SQL run full registration flow", async () => {
  const rawSqlite = new DatabaseSync(":memory:");
  const initSql = fs.readFileSync(path.join(__dirname, "..", "migrations", "0001_init.sql"), "utf8");
  rawSqlite.exec(initSql);
  const mig003 = fs.readFileSync(path.join(__dirname, "..", "migrations", "0003_devices_ip_location_and_max1.sql"), "utf8");
  rawSqlite.exec(mig003);
  const mig004 = fs.readFileSync(path.join(__dirname, "..", "migrations", "0004_orders_payment_url.sql"), "utf8");
  rawSqlite.exec(mig004);
  const mig005 = fs.readFileSync(path.join(__dirname, "..", "migrations", "0005_device_history_bans_and_announcements.sql"), "utf8");
  rawSqlite.exec(mig005);
  const mig006 = fs.readFileSync(path.join(__dirname, "..", "migrations", "0006_online_status_kick_metadata.sql"), "utf8");
  rawSqlite.exec(mig006);
  const mig007 = fs.readFileSync(path.join(__dirname, "..", "migrations", "0007_entry_dedup_key.sql"), "utf8");
  rawSqlite.exec(mig007);
  const mig011 = fs.readFileSync(path.join(__dirname, "..", "migrations", "0011_tenant_account_type.sql"), "utf8");
  rawSqlite.exec(mig011);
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

function createIpaymuHarness() {
  const db = createDatabase(":memory:");
  const transactions = new Map();
  const stubGateway = {
    isConfigured: true,
    async createRedirectPayment({ orderId }) {
      return { sessionId: `SID-${orderId}`, url: `https://sandbox.ipaymu.com/payment/SID-${orderId}` };
    },
    async checkTransaction(trxId) {
      const trx = transactions.get(String(trxId));
      if (!trx) throw new Error("Transaksi tidak ditemukan");
      return { transactionId: String(trxId), ...trx };
    }
  };
  const router = createRouter({
    db,
    wilayah: createWilayah({ fetchImpl: async () => ({ ok: true, json: async () => [] }) }),
    verifyTurnstile: async () => true,
    paymentGateway: stubGateway
  });

  async function call(method, path, body = {}, headers = {}) {
    let statusCode = 0;
    let payload = null;
    const res = { writeHead(c) { statusCode = c; }, end(raw) { payload = raw ? JSON.parse(raw) : null; } };
    await router({ method, headers, socket: {} }, res, new URL(`http://localhost${path}`), body);
    return { status: statusCode, body: payload };
  }

  async function registerAndOrder(email, packageCode = "7_HARI") {
    const reg = await call("POST", "/api/saas/auth/register", {
      email,
      password: "Password!1",
      repassword: "Password!1",
      province: "JAWA BARAT",
      regency: "KABUPATEN BANDUNG",
      district: "BANJARAN",
      puskesmas_name: "PUSKESMAS BANJARAN KOTA",
      faskes_code: "1000065000",
      turnstile_token: "VALID_TOKEN"
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.body.entitlement.canOperate, false, "akun baru harus terkunci sebelum bayar");
    const auth = { authorization: `Bearer ${reg.body.token}`, host: "enco.web.id" };
    const order = await call("POST", "/api/saas/orders", { package_code: packageCode }, auth);
    assert.equal(order.status, 201);
    return { auth, tenantId: reg.body.tenant.id, order: order.body.order, payment: order.body.payment };
  }

  return { db, call, transactions, registerAndOrder };
}

test("iPaymu order returns redirect payment URL and stays locked until paid", async () => {
  const { registerAndOrder, call } = createIpaymuHarness();
  const { auth, order, payment } = await registerAndOrder("redirect@mail.com");
  assert.match(payment.url, /ipaymu\.com\/payment\//);
  assert.equal(order.status, "PENDING");
  assert.equal(order.payment_url, payment.url);

  const ent = await call("GET", "/api/saas/entitlement", {}, auth);
  assert.equal(ent.body.entitlement.canOperate, false);
});

test("forged iPaymu webhook does not activate account", async () => {
  const { registerAndOrder, call, db, transactions, } = createIpaymuHarness();
  const { tenantId, order } = await registerAndOrder("forged@mail.com");
  const before = db.prepare("SELECT expires_at FROM tenants WHERE id = ?").get(tenantId).expires_at;

  // Transaksi tidak ada di iPaymu
  await call("POST", "/api/saas/webhooks/ipaymu", { reference_id: order.id, trx_id: "FAKE-1", status: "berhasil", status_code: "1" });
  // Transaksi asli tapi masih pending
  transactions.set("TRX-PENDING", { state: "PENDING", referenceId: order.id, amount: order.amount });
  await call("POST", "/api/saas/webhooks/ipaymu", { reference_id: order.id, trx_id: "TRX-PENDING", status: "berhasil", status_code: "1" });
  // Transaksi berhasil milik invoice lain
  transactions.set("TRX-OTHER", { state: "PAID", referenceId: "INV-LAIN", amount: order.amount });
  await call("POST", "/api/saas/webhooks/ipaymu", { reference_id: order.id, trx_id: "TRX-OTHER", status: "berhasil" });
  // Transaksi berhasil tapi nominal kurang
  transactions.set("TRX-CHEAP", { state: "PAID", referenceId: order.id, amount: 1000 });
  await call("POST", "/api/saas/webhooks/ipaymu", { reference_id: order.id, trx_id: "TRX-CHEAP", status: "berhasil" });

  const row = db.prepare("SELECT status FROM orders WHERE id = ?").get(order.id);
  assert.equal(row.status, "PENDING");
  const after = db.prepare("SELECT expires_at FROM tenants WHERE id = ?").get(tenantId).expires_at;
  assert.equal(after, before);
});

test("verified iPaymu payment extends active period exactly once", async () => {
  const { registerAndOrder, call, db, transactions } = createIpaymuHarness();
  const { auth, tenantId, order } = await registerAndOrder("paid@mail.com", "7_HARI");
  transactions.set("TRX-OK", { state: "PAID", referenceId: order.id, amount: order.amount });

  const hook = await call("POST", "/api/saas/webhooks/ipaymu", { reference_id: order.id, trx_id: "TRX-OK", status: "berhasil" });
  assert.equal(hook.body.verified, true);
  const firstExpiry = db.prepare("SELECT expires_at FROM tenants WHERE id = ?").get(tenantId).expires_at;
  const days = (new Date(firstExpiry) - Date.now()) / 86400000;
  assert.ok(days > 6.9 && days <= 7.01, `masa aktif harus +7 hari, dapat ${days}`);

  // Notifikasi ganda + cek status manual tidak menambah dua kali
  await call("POST", "/api/saas/webhooks/ipaymu", { reference_id: order.id, trx_id: "TRX-OK", status: "berhasil" });
  const verify = await call("POST", `/api/saas/orders/${order.id}/verify`, { trx_id: "TRX-OK" }, auth);
  assert.equal(verify.body.verified, true);
  assert.equal(db.prepare("SELECT expires_at FROM tenants WHERE id = ?").get(tenantId).expires_at, firstExpiry);

  const ent = await call("GET", "/api/saas/entitlement", {}, auth);
  assert.equal(ent.body.entitlement.canOperate, true);
});

test("verify endpoint (return from iPaymu) settles payment and marks expired invoices", async () => {
  const { registerAndOrder, call, transactions } = createIpaymuHarness();
  const first = await registerAndOrder("verify@mail.com", "3_HARI");
  transactions.set("TRX-RET", { state: "PAID", referenceId: first.order.id, amount: first.order.amount });
  const ok = await call("POST", `/api/saas/orders/${first.order.id}/verify`, { trx_id: "TRX-RET" }, first.auth);
  assert.equal(ok.body.verified, true);
  assert.equal(ok.body.order.status, "PAID");

  const second = await call("POST", "/api/saas/orders", { package_code: "30_HARI" }, first.auth);
  const secondId = second.body.order.id;
  transactions.set("TRX-EXP", { state: "EXPIRED", referenceId: secondId, amount: 135000 });
  const exp = await call("POST", `/api/saas/orders/${secondId}/verify`, { trx_id: "TRX-EXP" }, first.auth);
  assert.equal(exp.body.verified, false);
  assert.equal(exp.body.order.status, "EXPIRED");
});

test("iPaymu transaction status normalization", () => {
  const { normalizeTransactionStatus } = require("../src/ipaymu");
  assert.equal(normalizeTransactionStatus({ Status: 1, StatusDesc: "Berhasil", ReferenceId: "INV-1", Amount: 5000 }).state, "PAID");
  assert.equal(normalizeTransactionStatus({ Status: 6 }).state, "PAID");
  assert.equal(normalizeTransactionStatus({ Status: 0, StatusDesc: "Pending" }).state, "PENDING");
  assert.equal(normalizeTransactionStatus({ Status: -2 }).state, "EXPIRED");
  assert.equal(normalizeTransactionStatus({ Status: 2 }).state, "FAILED");
  assert.equal(normalizeTransactionStatus({ Status: 1, ReferenceId: "INV-9" }).referenceId, "INV-9");
  const qris = normalizeTransactionStatus({ Status: 1, Via: "qris", Channel: "mpm", ReferenceId: "INV-Q", Amount: 18000 });
  assert.equal(qris.paymentMethod, "QRIS");
  const va = normalizeTransactionStatus({ Status: 1, Via: "va", Channel: "bca", ReferenceId: "INV-VA", Amount: 40000 });
  assert.equal(va.paymentMethod, "VA - BCA");
  const ewallet = normalizeTransactionStatus({ Status: 1, Via: "ewallet", Channel: "dana", ReferenceId: "INV-EW", Amount: 24000 });
  assert.equal(ewallet.paymentMethod, "EWALLET - DANA");
});

test("createRedirectPayment omits empty optional fields to avoid iPaymu signature mismatch", async () => {
  const { createIpaymuGateway } = require("../src/ipaymu");
  let sentBody = null;
  const gw = createIpaymuGateway({
    va: "1179000000",
    apiKey: "TEST-KEY",
    isSandbox: true,
    fetchImpl: async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ Status: 200, Data: { SessionID: "S1", Url: "https://sandbox.ipaymu.com/payment/S1" } }) };
    }
  });
  const res = await gw.createRedirectPayment({
    orderId: "INV-1",
    amount: 5000,
    productName: "ENCO Pro 3 Hari",
    buyerName: "Puskesmas A",
    buyerEmail: "a@mail.com",
    buyerPhone: "",
    notifyUrl: "https://example.com/notify",
    returnUrl: "https://example.com/return",
    cancelUrl: "https://example.com/cancel"
  });
  assert.equal(res.url, "https://sandbox.ipaymu.com/payment/S1");
  assert.equal("buyerPhone" in sentBody, false);
  assert.equal(sentBody.buyerEmail, "a@mail.com");
});

test("device detection, login history, ban/unban (account, IP, HWID), and global/personal announcements", async () => {
  const { registerAndOrder, call, transactions } = createIpaymuHarness();
  const clientA = await registerAndOrder("clienta@mail.com", "7_HARI");
  const clientB = await registerAndOrder("clientb@mail.com", "7_HARI");
  transactions.set("TRX-A", { state: "PAID", referenceId: clientA.order.id, amount: clientA.order.amount });
  transactions.set("TRX-B", { state: "PAID", referenceId: clientB.order.id, amount: clientB.order.amount });
  await call("POST", `/api/saas/orders/${clientA.order.id}/verify`, { trx_id: "TRX-A" }, clientA.auth);
  await call("POST", `/api/saas/orders/${clientB.order.id}/verify`, { trx_id: "TRX-B" }, clientB.auth);

  // Login APK dari Samsung SM-S918B dengan HWID & IP khusus
  const apkLogin = await call(
    "POST",
    "/api/saas/auth/login",
    {
      email: "clienta@mail.com",
      password: "Password!1",
      device_id: "apk-dev-1",
      device_name: "Samsung SM-S918B (Android 14)",
      hwid: "AND-11223344556677889900",
      client_type: "APK"
    },
    { "cf-connecting-ip": "36.80.10.22" }
  );
  assert.equal(apkLogin.status, 200);
  const apkAuth = { authorization: `Bearer ${apkLogin.body.token}`, "cf-connecting-ip": "36.80.10.22", "x-device-hwid": "AND-11223344556677889900" };

  // Superadmin login & cek detail riwayat login
  const adminLogin = await call("POST", "/api/saas/auth/login", { email: "admin@enco.id", password: "Admin#Test1234" });
  const adminAuth = { authorization: `Bearer ${adminLogin.body.token}` };
  const detailRes = await call("GET", `/api/saas/admin/tenants/${clientA.tenantId}/detail`, {}, adminAuth);
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.body.devices[0].device_name, "Samsung SM-S918B (Android 14)");
  assert.equal(detailRes.body.devices[0].hwid, "AND-11223344556677889900");
  assert.ok(detailRes.body.login_history.some(h => h.ip_address === "36.80.10.22" && h.client_type === "APK"));

  // Ban HWID -> blokir login & entitlement, lalu Unban HWID -> pulih
  const banHw = await call("POST", "/api/saas/admin/bans", {
    ban_type: "HWID", ban_value: "AND-11223344556677889900", tenant_id: clientA.tenantId, reason: "Uji Ban HWID"
  }, adminAuth);
  assert.equal(banHw.status, 200);
  assert.equal((await call("GET", "/api/saas/entitlement", {}, apkAuth)).status, 403);
  assert.equal((await call("POST", "/api/saas/auth/login", {
    email: "clienta@mail.com", password: "Password!1", device_id: "apk-dev-1", hwid: "AND-11223344556677889900"
  }, { "cf-connecting-ip": "36.80.10.22" })).status, 403);
  await call("POST", "/api/saas/admin/bans/unban", { ban_type: "HWID", ban_value: "AND-11223344556677889900" }, adminAuth);
  assert.equal((await call("GET", "/api/saas/entitlement", {}, apkAuth)).status, 200);

  // Ban IP -> blokir, Unban IP -> pulih
  await call("POST", "/api/saas/admin/bans", { ban_type: "IP", ban_value: "36.80.10.22", tenant_id: clientA.tenantId }, adminAuth);
  assert.equal((await call("GET", "/api/saas/entitlement", {}, apkAuth)).status, 403);
  await call("POST", "/api/saas/admin/bans/unban", { ban_type: "IP", ban_value: "36.80.10.22" }, adminAuth);
  assert.equal((await call("GET", "/api/saas/entitlement", {}, apkAuth)).status, 200);

  // Ban ACCOUNT -> blokir, Unban ACCOUNT -> pulih
  await call("POST", "/api/saas/admin/bans", { ban_type: "ACCOUNT", ban_value: clientA.tenantId }, adminAuth);
  assert.equal((await call("GET", "/api/saas/entitlement", {}, apkAuth)).status, 403);
  await call("POST", "/api/saas/admin/bans/unban", { ban_type: "ACCOUNT", ban_value: clientA.tenantId }, adminAuth);
  assert.equal((await call("GET", "/api/saas/entitlement", {}, apkAuth)).status, 200);

  // Pengumuman Global + Personal hanya untuk Client A
  await call("POST", "/api/saas/admin/announcements", {
    target_type: "GLOBAL", level: "info", title: "Info Global", message: "Untuk semua"
  }, adminAuth);
  await call("POST", "/api/saas/admin/announcements", {
    target_type: "PERSONAL", target_tenant_id: clientA.tenantId, level: "warning", title: "Info Khusus A", message: "Hanya untuk A"
  }, adminAuth);

  const entA = await call("GET", "/api/saas/entitlement", {}, apkAuth);
  const entB = await call("GET", "/api/saas/entitlement", {}, clientB.auth);
  assert.ok(entA.body.announcements.some(a => a.title === "Info Khusus A" && a.target_type === "PERSONAL"));
  assert.ok(entA.body.announcements.some(a => a.title === "Info Global" && a.target_type === "GLOBAL"));
  assert.equal(entB.body.announcements.some(a => a.title === "Info Khusus A"), false);
  assert.ok(entB.body.announcements.some(a => a.title === "Info Global"));
});

test("live online status, force kick with actor notification, and ban reason formatting", async () => {
  const { registerAndOrder, call, db, transactions } = createIpaymuHarness();
  const client = await registerAndOrder("livecheck@mail.com", "7_HARI");
  transactions.set("TRX-LIVE", { state: "PAID", referenceId: client.order.id, amount: client.order.amount });
  await call("POST", `/api/saas/orders/${client.order.id}/verify`, { trx_id: "TRX-LIVE" }, client.auth);

  const apkLogin = await call(
    "POST",
    "/api/saas/auth/login",
    {
      email: "livecheck@mail.com",
      password: "Password!1",
      device_id: "apk-live-1",
      device_name: "Samsung SM-A546E (Android 14)",
      hwid: "AND-LIVE-998877",
      client_type: "APK"
    },
    { "cf-connecting-ip": "103.22.10.5" }
  );
  assert.equal(apkLogin.status, 200);
  const apkAuth = { authorization: `Bearer ${apkLogin.body.token}`, "cf-connecting-ip": "103.22.10.5", "x-device-hwid": "AND-LIVE-998877" };

  const adminLogin = await call("POST", "/api/saas/auth/login", { email: "admin@enco.id", password: "Admin#Test1234" });
  const adminAuth = { authorization: `Bearer ${adminLogin.body.token}` };

  // Cek online via heartbeat
  await call("GET", "/api/saas/entitlement", {}, apkAuth);
  const tenantsRes1 = await call("GET", "/api/saas/admin/tenants", {}, adminAuth);
  const target1 = tenantsRes1.body.data.find(t => t.id === client.tenantId);
  assert.equal(target1.is_online, true);
  assert.equal(target1.online_devices, 1);

  // Force kick per-tenant -> klien langsung dapat 401 DEVICE_REVOKED + nama Super Admin
  const kickRes = await call("POST", `/api/saas/admin/tenants/${client.tenantId}/kick`, {}, adminAuth);
  assert.equal(kickRes.status, 200);
  assert.match(kickRes.body.kicked_by, /^Super Admin/);

  const afterKick = await call("GET", "/api/saas/entitlement", {}, apkAuth);
  assert.equal(afterKick.status, 401);
  assert.equal(afterKick.body.code, "DEVICE_REVOKED");
  assert.equal(afterKick.body.kicked_by, kickRes.body.kicked_by);
  assert.match(afterKick.body.error, /^Akun Anda di Keluarkan Paksa Oleh Super Admin/);

  // Status tenant kembali offline
  const tenantsRes2 = await call("GET", "/api/saas/admin/tenants", {}, adminAuth);
  const target2 = tenantsRes2.body.data.find(t => t.id === client.tenantId);
  assert.equal(target2.is_online, false);

  // Login ulang langsung setelah kick di detik yang sama tetap berhasil
  const relogin = await call(
    "POST",
    "/api/saas/auth/login",
    {
      email: "livecheck@mail.com",
      password: "Password!1",
      device_id: "apk-live-1",
      device_name: "Samsung SM-A546E (Android 14)",
      hwid: "AND-LIVE-998877",
      client_type: "APK"
    },
    { "cf-connecting-ip": "103.22.10.5" }
  );
  assert.equal(relogin.status, 200);
  const reloginAuth = { authorization: `Bearer ${relogin.body.token}`, "cf-connecting-ip": "103.22.10.5", "x-device-hwid": "AND-LIVE-998877" };
  assert.equal((await call("GET", "/api/saas/entitlement", {}, reloginAuth)).status, 200);

  // Ban dengan Reason custom -> klien dapat format "Akun Anda di Banned Oleh ...\nReason: ..."
  const banRes = await call("POST", "/api/saas/admin/bans", {
    ban_type: "IP",
    ban_value: "103.22.10.5",
    tenant_id: client.tenantId,
    reason: "Login mencurigakan dari IP asing"
  }, adminAuth);
  assert.equal(banRes.status, 200);
  const afterBan = await call("GET", "/api/saas/entitlement", {}, reloginAuth);
  assert.equal(afterBan.status, 403);
  assert.equal(afterBan.body.code, "IP_BANNED");
  assert.equal(afterBan.body.reason, "Login mencurigakan dari IP asing");
  assert.match(afterBan.body.error, /Akun Anda di Banned Oleh Super Admin.*\nReason: Login mencurigakan dari IP asing/);

  // Unban lalu uji status expired
  await call("POST", "/api/saas/admin/bans/unban", { ban_type: "IP", ban_value: "103.22.10.5" }, adminAuth);
  db.prepare("UPDATE tenants SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 60000).toISOString(), client.tenantId);
  const afterExp = await call("GET", "/api/saas/entitlement", {}, reloginAuth);
  assert.equal(afterExp.status, 200);
  assert.equal(afterExp.body.entitlement.isExpired, true);
  assert.equal(afterExp.body.entitlement.canOperate, false);
});

test("superadmin has unlimited devices and entries sync deduplicates with tenant isolation", async () => {
  const { registerAndOrder, call, transactions } = createIpaymuHarness();
  const clientA = await registerAndOrder("pkm-a@mail.com", "7_HARI");
  const clientB = await registerAndOrder("pkm-b@mail.com", "7_HARI");
  transactions.set("TRX-ENT-A", { state: "PAID", referenceId: clientA.order.id, amount: clientA.order.amount });
  transactions.set("TRX-ENT-B", { state: "PAID", referenceId: clientB.order.id, amount: clientB.order.amount });
  await call("POST", `/api/saas/orders/${clientA.order.id}/verify`, { trx_id: "TRX-ENT-A" }, clientA.auth);
  await call("POST", `/api/saas/orders/${clientB.order.id}/verify`, { trx_id: "TRX-ENT-B" }, clientB.auth);

  // Superadmin bisa login di 7 perangkat berbeda tanpa DEVICE_LIMIT_REACHED
  let adminAuth = null;
  for (let i = 1; i <= 7; i++) {
    const res = await call("POST", "/api/saas/auth/login", {
      email: "admin@enco.id",
      password: "Admin#Test1234",
      device_id: `ext-super-${i}`,
      device_name: `Desktop #${i}`,
      client_type: "EXTENSION"
    });
    assert.equal(res.status, 200, `Superadmin login #${i} harus diizinkan`);
    assert.equal(res.body.entitlement.maxDevices, null);
    adminAuth = { authorization: `Bearer ${res.body.token}` };
  }

  // Client A sync hasil scan valid 2 pasien, lalu ulangi sync pasien yang sama -> deduplikasi!
  const sync1 = await call("POST", "/api/saas/sync-patients-batch", {
    patients: [
      { nik: "3204000000000001", nama: "Pasien A1", kategori: "UMUM", no_tiket: "TKT-A1", status_pelayanan: "Selesai Pelayanan", tanggal_pelayanan: "2026-12-16" },
      { nik: "3204000000000002", nama: "Pasien A2", kategori: "SEKOLAH", no_tiket: "TKT-A2", status_pelayanan: "Selesai Pelayanan", tanggal_pelayanan: "2026-12-15" }
    ]
  }, clientA.auth);
  assert.equal(sync1.status, 200);
  assert.equal(sync1.body.inserted, 2);

  const syncRepeat = await call("POST", "/api/saas/sync-patients-batch", {
    patients: [
      { nik: "3204000000000001", nama: "Pasien A1 Updated", kategori: "UMUM", no_tiket: "TKT-A1", status_pelayanan: "Selesai Pelayanan", tanggal_pelayanan: "2026-12-16" }
    ]
  }, clientA.auth);
  assert.equal(syncRepeat.status, 200);
  assert.equal(syncRepeat.body.inserted, 0);
  assert.equal(syncRepeat.body.updated, 1);

  await call("POST", "/api/saas/sync-patients-batch", {
    patients: [
      { nik: "3204000000000003", nama: "Pasien B1", kategori: "UMUM", no_tiket: "TKT-B1", status_pelayanan: "Selesai Pelayanan", tanggal_pelayanan: "2026-12-16" }
    ]
  }, clientB.auth);

  // Client A hanya melihat datanya sendiri, tidak pernah melihat Pasien B1; tidak bisa akses /api/saas/admin/entries
  const entA = await call("GET", "/api/saas/entries?kategori=UMUM", {}, clientA.auth);
  assert.equal(entA.status, 200);
  assert.equal(entA.body.data.length, 1);
  assert.equal(entA.body.data[0].nama, "Pasien A1 Updated");
  assert.equal(entA.body.stats.total, 2);
  assert.equal((await call("GET", "/api/saas/admin/entries", {}, clientA.auth)).status, 403);

  // Superadmin melihat semua Puskesmas dan bisa filter per tenant
  const admAll = await call("GET", "/api/saas/admin/entries", {}, adminAuth);
  assert.equal(admAll.status, 200);
  assert.equal(admAll.body.stats.total, 3);
  assert.ok(admAll.body.byTenant.some(bt => bt.tenant_id === clientA.tenantId && bt.total_entries === 2));
  assert.ok(admAll.body.byTenant.some(bt => bt.tenant_id === clientB.tenantId && bt.total_entries === 1));

  const admOnlyB = await call("GET", `/api/saas/admin/entries?tenant_id=${clientB.tenantId}`, {}, adminAuth);
  assert.equal(admOnlyB.status, 200);
  assert.equal(admOnlyB.body.data.length, 1);
  assert.equal(admOnlyB.body.data[0].nama, "Pasien B1");
});

test("R2 entry store batches daily entries into one file per date with dedup and filtering", async () => {
  const { createR2EntryStore } = require("../src/entry-store");
  const objects = new Map();
  const mockBucket = {
    async get(key) {
      if (!objects.has(key)) return null;
      const val = objects.get(key);
      return { text: async () => val };
    },
    async put(key, value) {
      objects.set(key, String(value));
    },
    async list({ prefix = "" } = {}) {
      const matched = [];
      for (const key of objects.keys()) {
        if (key.startsWith(prefix)) matched.push({ key });
      }
      return { objects: matched, truncated: false };
    }
  };

  const store = createR2EntryStore(mockBucket);
  const res1 = await store.upsertEntries("tenant-1", [
    {
      nik: "3204000000000001",
      nama: "Pasien Satu",
      kategori: "UMUM",
      no_tiket: "TK-001",
      status_pelayanan: "Sedang Diperiksa",
      tanggal_pelayanan: "2026-12-19",
      dedup_key: "nik:3204000000000001|2026-12-19"
    },
    {
      nik: "3204000000000002",
      nama: "Pasien Dua",
      kategori: "SEKOLAH",
      no_tiket: "TK-002",
      status_pelayanan: "Selesai Pelayanan",
      tanggal_pelayanan: "2026-12-19",
      dedup_key: "nik:3204000000000002|2026-12-19"
    }
  ], "2026-12-19T10:00:00.000Z");

  assert.equal(res1.inserted, 2);
  assert.equal(res1.updated, 0);
  assert.equal(objects.size, 1);
  assert.equal(res1.summaries[0].totalCount, 2);
  assert.equal(res1.summaries[0].selesaiCount, 1);

  const res2 = await store.upsertEntries("tenant-1", [
    {
      nik: "3204000000000001",
      nama: "Pasien Satu Updated",
      kategori: "UMUM",
      no_tiket: "TK-001",
      status_pelayanan: "Selesai Pelayanan",
      tanggal_pelayanan: "2026-12-19",
      dedup_key: "nik:3204000000000001|2026-12-19"
    }
  ], "2026-12-19T10:05:00.000Z");

  assert.equal(res2.inserted, 0);
  assert.equal(res2.updated, 1);
  assert.equal(res2.summaries[0].totalCount, 2);
  assert.equal(res2.summaries[0].selesaiCount, 2);

  const onlyUmum = await store.queryEntries("tenant-1", { kategori: "UMUM", q: "Updated" });
  assert.equal(onlyUmum.length, 1);
  assert.equal(onlyUmum[0].nama, "Pasien Satu Updated");
  assert.equal(onlyUmum[0].status_pelayanan, "Selesai Pelayanan");
});

test("server-side admin cookie gate allows only valid SUPERADMIN session cookie", async () => {
  const { verifyAdminCookieAccess } = require("../src/security");
  const { db, call } = createTestHarness();

  const noCookie = await verifyAdminCookieAccess(db, "");
  assert.equal(noCookie.allowed, false);
  assert.equal(noCookie.status, 401);
  assert.equal(noCookie.redirect, "/");

  const badCookie = await verifyAdminCookieAccess(db, "enco_saas_session=forged.jwt.token");
  assert.equal(badCookie.allowed, false);
  assert.equal(badCookie.status, 401);
  assert.equal(badCookie.redirect, "/");

  const reg = await call("POST", "/api/saas/auth/register", {
    email: "client.gate@enco.id",
    password: "Client#Password1",
    repassword: "Client#Password1",
    province: "JAWA BARAT",
    regency: "KABUPATEN BANDUNG",
    district: "BANJARAN",
    puskesmas_name: "PUSKESMAS KIANGROKE",
    faskes_code: "1000064628",
    turnstile_token: "VALID_TOKEN"
  });
  assert.equal(reg.status, 201);
  const clientCookie = String(reg.headers["Set-Cookie"] || "").split(";")[0];
  assert.match(String(reg.headers["Set-Cookie"] || ""), /HttpOnly/i);
  assert.match(String(reg.headers["Set-Cookie"] || ""), /SameSite=Lax/i);

  const clientGate = await verifyAdminCookieAccess(db, clientCookie);
  assert.equal(clientGate.allowed, false);
  assert.equal(clientGate.status, 403);
  assert.equal(clientGate.redirect, "/dashboard");

  const admLogin = await call("POST", "/api/saas/auth/login", {
    email: "admin@enco.id",
    password: "Admin#Test1234"
  }, { host: "enco.web.id", "x-forwarded-proto": "https" });
  assert.equal(admLogin.status, 200);
  const admSetCookie = String(admLogin.headers["Set-Cookie"] || "");
  assert.match(admSetCookie, /HttpOnly/i);
  assert.match(admSetCookie, /Secure/i);
  assert.match(admSetCookie, /SameSite=Lax/i);
  const admCookie = admSetCookie.split(";")[0];

  const admGate = await verifyAdminCookieAccess(db, admCookie);
  assert.equal(admGate.allowed, true);
  assert.equal(String(admGate.user.role).toUpperCase(), "SUPERADMIN");

  const logout = await call("POST", "/api/saas/auth/logout", {}, { host: "enco.web.id", "x-forwarded-proto": "https" });
  assert.equal(logout.status, 200);
  assert.match(String(logout.headers["Set-Cookie"] || ""), /Max-Age=0/i);
});
