/**
 * Paket tunggal ENCO SaaS: PRO (semua menu & fitur terbuka tanpa batas)
 * Pilihan durasi: 3 Hari, 7 Hari, dan 30 Hari.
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
  "3_HARI": {
    code: "3_HARI",
    plan: "PRO",
    name: "Pro 3 Hari",
    days: 3,
    price: 18000,
    maxDevices: 1,
    maxParallel: 5,
    badge: "3 HARI",
    features: PRO_FEATURES
  },
  "7_HARI": {
    code: "7_HARI",
    plan: "PRO",
    name: "Pro 7 Hari",
    days: 7,
    price: 40000,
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
    price: 145000,
    maxDevices: 1,
    maxParallel: 5,
    badge: "PALING POPULER",
    features: PRO_FEATURES
  }
};

const PERSONAL_PACKAGES = {
  "3_HARI": {
    code: "3_HARI",
    plan: "PRO",
    name: "Pro 3 Hari",
    days: 3,
    price: 24000,
    maxDevices: 1,
    maxParallel: 5,
    badge: "3 HARI",
    features: PRO_FEATURES
  },
  "7_HARI": {
    code: "7_HARI",
    plan: "PRO",
    name: "Pro 7 Hari",
    days: 7,
    price: 53000,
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
    price: 225000,
    maxDevices: 1,
    maxParallel: 5,
    badge: "PALING POPULER",
    features: PRO_FEATURES
  }
};

function getPackagesMap(accountType = "INSTANSI") {
  return String(accountType || "").toUpperCase() === "PERSONAL" ? PERSONAL_PACKAGES : PACKAGES;
}

function getPackagesForAccountType(accountType = "INSTANSI") {
  return Object.values(getPackagesMap(accountType));
}

function getPackageConfig(codeOrDays, accountType = "INSTANSI") {
  const map = getPackagesMap(accountType);
  const raw = String(codeOrDays || "30_HARI").toUpperCase().trim();
  if (map[raw]) return map[raw];
  const days = parseInt(raw, 10);
  if (days === 3) return map["3_HARI"];
  if (days === 7) return map["7_HARI"];
  return map["30_HARI"];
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
  const maxDevices = isSuperadmin ? null : 1;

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
  PERSONAL_PACKAGES,
  PRO_MENUS,
  getPackagesForAccountType,
  getPackageConfig,
  getLocalTodayIso,
  computeEntitlement
};
