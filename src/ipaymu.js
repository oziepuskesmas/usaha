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

/**
 * Create an iPaymu v2 Direct Payment (QRIS) gateway adapter.
 * When `va` or `apiKey` is omitted, `isConfigured` is false and orders remain manual.
 */
function createIpaymuGateway(options = {}) {
  const va = String(options.va || "").trim();
  const apiKey = String(options.apiKey || "").trim();
  const isSandbox = options.isSandbox === true || options.isSandbox === "true" || options.isSandbox === "1";
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const baseUrl = isSandbox ? "https://sandbox.ipaymu.com/api/v2" : "https://my.ipaymu.com/api/v2";

  const isConfigured = Boolean(va && apiKey);

  function signBody(bodyObj) {
    const jsonBody = JSON.stringify(bodyObj);
    const bodyHash = crypto.createHash("sha256").update(jsonBody).digest("hex").toLowerCase();
    const stringToSign = `POST:${va}:${bodyHash}:${apiKey}`;
    return crypto.createHmac("sha256", apiKey).update(stringToSign).digest("hex").toLowerCase();
  }

  return {
    isConfigured,

    async createQrisPayment({ orderId, amount, productName, buyerName, buyerEmail, buyerPhone, notifyUrl }) {
      if (!isConfigured) return null;

      const payload = {
        name: buyerName || "Pelanggan ENCO",
        phone: buyerPhone || "081234567890",
        email: buyerEmail || "email@mail.com",
        amount: Number(amount),
        notifyUrl,
        referenceId: orderId,
        paymentMethod: "qris",
        paymentChannel: "qris",
        comments: productName || "Paket ENCO Pro"
      };

      const res = await fetchImpl(`${baseUrl}/payment/direct`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          va,
          signature: signBody(payload),
          timestamp: formatTimestamp()
        },
        body: JSON.stringify(payload)
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.Status !== 200 || !data.Data) {
        throw new Error(data.Message || `Gagal membuat QRIS iPaymu (${res.status})`);
      }

      return {
        trxId: String(data.Data.TransactionId || ""),
        sessionId: String(data.Data.SessionId || ""),
        qrString: String(data.Data.QrString || data.Data.PaymentNo || ""),
        qrImage: String(data.Data.QrImage || ""),
        qrTemplate: String(data.Data.QrTemplate || ""),
        expired: String(data.Data.Expired || ""),
        total: Number(data.Data.Total || amount)
      };
    }
  };
}

module.exports = { createIpaymuGateway };
