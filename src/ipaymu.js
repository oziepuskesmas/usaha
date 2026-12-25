const crypto = require("node:crypto");

function formatTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

// Kode status transaksi iPaymu:
// -2 expired, 0 pending, 1 berhasil, 2 batal, 3 refund, 4 error, 5 gagal,
// 6 berhasil (belum settlement), 7 escrow
const PAID_CODES = new Set([1, 6]);
const FAILED_CODES = new Set([-2, 2, 3, 4, 5]);

function formatPaymentMethodLabel(via, channel) {
  const v = String(via || "").trim().toUpperCase();
  const c = String(channel || "").trim().toUpperCase();
  if (v === "QRIS" || c === "QRIS") return "QRIS";
  if (v && c && c !== v) return `${v} - ${c}`;
  return v || c || "";
}

function normalizeTransactionStatus(data = {}) {
  const rawCode = data.StatusCode ?? data.status_code ?? data.Status ?? data.status;
  const numeric = Number(rawCode);
  const code = Number.isFinite(numeric) && String(rawCode).trim() !== "" ? numeric : null;
  const desc = String(data.StatusDesc || data.status_desc || (code === null ? rawCode : "") || "").trim().toLowerCase();
  const via = String(data.Via ?? data.via ?? data.PaymentMethod ?? data.payment_method ?? "").trim().toUpperCase();
  const channel = String(data.Channel ?? data.channel ?? data.PaymentChannel ?? data.payment_channel ?? "").trim().toUpperCase();
  const paymentMethod = formatPaymentMethodLabel(via, channel);

  let state = "PENDING";
  if ((code !== null && PAID_CODES.has(code)) || desc === "berhasil" || desc === "success") state = "PAID";
  else if ((code !== null && FAILED_CODES.has(code)) || ["expired", "batal", "gagal", "failed", "refund", "error"].includes(desc)) {
    state = code === -2 || desc === "expired" ? "EXPIRED" : "FAILED";
  }

  return {
    state,
    code,
    desc,
    transactionId: String(data.TransactionId ?? data.transactionId ?? data.trx_id ?? ""),
    referenceId: String(data.ReferenceId ?? data.referenceId ?? data.reference_id ?? ""),
    amount: Number(data.Amount ?? data.amount ?? 0),
    via,
    channel,
    paymentMethod
  };
}

/**
 * iPaymu v2 adapter.
 * - createRedirectPayment: halaman bayar iPaymu (QRIS, VA bank, e-wallet, retail).
 * - checkTransaction: tanya langsung ke iPaymu status transaksi (sumber kebenaran).
 * When `va` or `apiKey` is omitted, `isConfigured` is false and orders remain manual.
 */
function createIpaymuGateway(options = {}) {
  const va = String(options.va || "").trim();
  const apiKey = String(options.apiKey || "").trim();
  const isSandbox = options.isSandbox === true || options.isSandbox === "true" || options.isSandbox === "1";
  const relayUrl = String(options.relayUrl || "").trim().replace(/\/+$/, "");
  const relaySecret = String(options.relaySecret || "").trim();
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const baseUrl = isSandbox ? "https://sandbox.ipaymu.com/api/v2" : "https://my.ipaymu.com/api/v2";

  const isConfigured = Boolean(va && apiKey);

  function signBody(jsonBody) {
    const bodyHash = crypto.createHash("sha256").update(jsonBody).digest("hex").toLowerCase();
    const stringToSign = `POST:${va}:${bodyHash}:${apiKey}`;
    return crypto.createHmac("sha256", apiKey).update(stringToSign).digest("hex").toLowerCase();
  }

  async function post(path, payload) {
    const jsonBody = JSON.stringify(payload);
    const targetUrl = `${baseUrl}${path}`;
    const ipaymuHeaders = {
      "Content-Type": "application/json",
      va,
      signature: signBody(jsonBody),
      timestamp: formatTimestamp()
    };

    const res = relayUrl
      ? await fetchImpl(`${relayUrl}/relay`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-relay-secret": relaySecret
          },
          body: JSON.stringify({
            url: targetUrl,
            method: "POST",
            headers: ipaymuHeaders,
            body: jsonBody
          })
        })
      : await fetchImpl(targetUrl, {
          method: "POST",
          headers: ipaymuHeaders,
          body: jsonBody
        });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || Number(data.Status) !== 200 || !data.Data) {
      throw new Error(data.Message || data.error || `Request iPaymu gagal (${res.status})`);
    }
    return data.Data;
  }

  return {
    isConfigured,

    async createRedirectPayment({ orderId, amount, productName, buyerName, buyerEmail, buyerPhone, notifyUrl, returnUrl, cancelUrl }) {
      if (!isConfigured) return null;
      const payload = {
        product: [productName || "Paket ENCO Pro"],
        qty: ["1"],
        price: [String(Number(amount))],
        description: [productName || "Paket ENCO Pro"],
        referenceId: orderId,
        notifyUrl,
        returnUrl,
        cancelUrl,
        buyerName: String(buyerName || "").trim() || "Pelanggan ENCO"
      };
      // iPaymu mengonversi string kosong "" menjadi null sebelum cek signature -> unauthorized signature.
      // Jadi field opsional hanya dikirim jika terisi.
      const cleanEmail = String(buyerEmail || "").trim();
      const cleanPhone = String(buyerPhone || "").trim();
      if (cleanEmail) payload.buyerEmail = cleanEmail;
      if (cleanPhone) payload.buyerPhone = cleanPhone;

      const data = await post("/payment", payload);
      return {
        sessionId: String(data.SessionID || data.SessionId || ""),
        url: String(data.Url || data.url || "")
      };
    },

    async checkTransaction(transactionId) {
      if (!isConfigured) throw new Error("Gateway iPaymu belum dikonfigurasi.");
      const id = String(transactionId || "").trim();
      if (!id) throw new Error("transactionId wajib diisi.");
      const data = await post("/transaction", { transactionId: /^\d+$/.test(id) ? Number(id) : id });
      return normalizeTransactionStatus(data);
    },

    async checkBalance() {
      if (!isConfigured) throw new Error("Gateway iPaymu belum dikonfigurasi.");
      const data = await post("/balance", { account: va });
      const merchantBalance = Number(data.MerchantBalance ?? data.merchantBalance ?? data.Balance ?? data.balance ?? 0);
      const pendingBalance = Number(data.PendingBalance ?? data.pendingBalance ?? 0);
      return {
        account: String(data.Va ?? data.va ?? va),
        merchantBalance: Number.isFinite(merchantBalance) ? merchantBalance : 0,
        pendingBalance: Number.isFinite(pendingBalance) ? pendingBalance : 0
      };
    }
  };
}

module.exports = { createIpaymuGateway, normalizeTransactionStatus, formatPaymentMethodLabel };
