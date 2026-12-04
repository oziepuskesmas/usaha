/**
 * Paket tunggal ENCO SaaS: PRO (semua menu & fitur terbuka tanpa batas)
 * Pilihan durasi: 1 Hari, 7 Hari, dan 30 Hari.
 */

const PRO_MENUS = [
  "daftar-layani",
  "tatalaksana-lanjutan",
  "pendaftaran",
  "pelayanan-instan",
  "otomasi",
  "pengaturan",
  "vpn-proxy"
];

const PRO_FEATURES = [
  "Semua 7 menu terbuka (One-Stop CKG, Tatalaksana, Pelayanan, Pasien, Pendaftaran)",
  "Entry tanpa batas (Unlimited data/hari)",
  "Paralel maksimal 5 proses sekaligus",
  "Hingga 5 perangkat browser aktif",
  "VPN / Proxy Anti-429 & Rekam Hasil Entry"
];

const PACKAGES = {
  "1_HARI": {
    code: "1_HARI",
    plan: "PRO",
    name: "Pro 1 Hari",
    days: 1,
    price: 5000,
    maxDevices: 1,
    maxParallel: 5,
    badge: "HARIAN",
    features: PRO_FEATURES
  },
  "7_HARI": {
    code: "7_HARI",
    plan: "PRO",
    name: "Pro 7 Hari",
    days: 7,
    price: 30000,
    maxDevices: 1,
    maxParallel: 5,
    badge: "MINGGUAN",
    features: PRO_FEATURES
  },
  "30_HARI": {
    code: "30_HARI",
    plan: "PRO",
    name: "Pro 30 Hari",
    days: 30,
    price: 135000,
    maxDevices: 1,
    maxParallel: 5,
    badge: "PALING POPULER",
    features: PRO_FEATURES
  }
};

function getPackageConfig(codeOrDays) {
  const raw = String(codeOrDays || "30_HARI").toUpperCase().trim();
  if (PACKAGES[raw]) return PACKAGES[raw];
  const days = parseInt(raw, 10);
  if (days === 1) return PACKAGES["1_HARI"];
  if (days === 7) return PACKAGES["7_HARI"];
  return PACKAGES["30_HARI"];
}

function getLocalTodayIso(dateObj = new Date()) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0")
  ].join("-");
}

function computeEntitlement(tenant, usedToday = 0, userRole = "CLIENT") {
  const now = new Date();
  const isSuspended = String(tenant?.status || "ACTIVE").toUpperCase() !== "ACTIVE";
  const expiresAt = tenant?.expires_at || null;
  const isExpired = Boolean(expiresAt && new Date(expiresAt) <= now);
  const canOperate = !isSuspended && !isExpired;
  const isSuperadmin = String(userRole || "").toUpperCase() === "SUPERADMIN";
  const maxDevices = isSuperadmin
    ? (Number(tenant?.max_devices) > 0 ? Number(tenant.max_devices) : 5)
    : 1;

  return {
    plan: "PRO",
    planName: "Pro",
    status: isSuspended ? "SUSPENDED" : isExpired ? "EXPIRED" : "ACTIVE",
    isSuspended,
    isExpired,
    expiresAt,
    allowedMenus: canOperate ? PRO_MENUS : [],
    maxParallel: canOperate ? 5 : 0,
    maxDevices,
    dailyLimit: null,
    usedToday: Number(usedToday) || 0,
    remainingToday: null,
    canOperate
  };
}

module.exports = {
  PACKAGES,
  PRO_MENUS,
  getPackageConfig,
  getLocalTodayIso,
  computeEntitlement
};
