const token = localStorage.getItem("enco_saas_token");
if (!token) location.href = "/";

const MENU_LABELS = {
  "daftar-layani": "One-Stop CKG",
  "tatalaksana-lanjutan": "Tatalaksana Lanjutan",
  "pendaftaran": "Pendaftaran",
  "pelayanan-instan": "Pasien (Pelayanan Instan)",
  "otomasi": "Pelayanan Utama",
  "pengaturan": "Pengaturan",
  "vpn-proxy": "VPN & Anti-429"
};

const TAB_EYEBROWS = {
  entries: "REKAM HASIL ENTRY PASIEN",
  devices: "MANAJEMEN PERANGKAT TERHUBUNG",
  download: "DOWNLOAD APLIKASI RESMI",
  account: "AKUN, PAKET & TAGIHAN"
};

let currentEntries = [];
const ENTRIES_PAGE_SIZE = 10;
let entriesPage = 1;
let forcedNoticeShown = false;
let latestAnnouncements = [];
let currentUserRole = "";
let isDownloadAllowed = false;
let lastActiveDownloadStatus = null;
const READ_ANNS_KEY = "enco_read_announcements_v1";

function getReadAnnIds() {
  try {
    const raw = localStorage.getItem(READ_ANNS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch (_) {
    return new Set();
  }
}

function saveReadAnnIds(set) {
  try {
    localStorage.setItem(READ_ANNS_KEY, JSON.stringify(Array.from(set).slice(-80)));
  } catch (_) {}
}

function renderAnnouncementsBell(annList = []) {
  latestAnnouncements = Array.isArray(annList) ? annList : [];
  const readSet = getReadAnnIds();
  const unreadCount = latestAnnouncements.filter(a => a?.id && !readSet.has(String(a.id))).length;

  const bellBtn = document.getElementById("btn-notif-bell");
  const badgeEl = document.getElementById("notif-badge");
  const subEl = document.getElementById("notif-popover-sub");
  const listEl = document.getElementById("notif-popover-list");

  if (bellBtn) bellBtn.classList.toggle("has-unread", unreadCount > 0);
  if (badgeEl) {
    badgeEl.hidden = unreadCount === 0;
    badgeEl.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
  }
  if (subEl) {
    subEl.textContent = latestAnnouncements.length
      ? (unreadCount > 0 ? `${unreadCount} pengumuman belum dibaca` : `${latestAnnouncements.length} pengumuman`)
      : "Belum ada pengumuman";
  }
  if (listEl) {
    listEl.innerHTML = latestAnnouncements.length
      ? latestAnnouncements.map(a => {
          const isPersonal = a.target_type === "PERSONAL";
          const isUnread = a?.id && !readSet.has(String(a.id));
          return `
            <div class="notif-item ${isPersonal ? "is-personal" : ""} ${isUnread ? "is-unread" : ""}">
              <div class="notif-item-head">
                <div class="notif-item-title">${escHtml(a.title || "Pengumuman")}</div>
                <span class="badge ${isPersonal ? "badge-warn" : "badge-plus"}" style="font-size:9.5px;padding:2px 7px;">${isPersonal ? "PERSONAL" : "GLOBAL"}</span>
              </div>
              <div class="notif-item-msg">${escHtml(a.message || "")}</div>
              <div class="notif-item-time">${formatDateTime24(a.created_at)}</div>
            </div>
          `;
        }).join("")
      : `<div class="empty-state" style="padding:24px 12px;">Belum ada pengumuman dari admin.</div>`;
  }
}

function markAllAnnouncementsRead() {
  const readSet = getReadAnnIds();
  for (const a of latestAnnouncements) {
    if (a?.id) readSet.add(String(a.id));
  }
  saveReadAnnIds(readSet);
  renderAnnouncementsBell(latestAnnouncements);
}

function escHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDateTime24(isoStr) {
  if (!isoStr) return "-";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "-";
  const pad = n => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function apiFetch(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(opts.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  const isBanned = res.status === 403 && /BANNED|SUSPENDED/i.test(data?.code || "");
  const isRevoked = res.status === 401 && data?.code === "DEVICE_REVOKED";
  if (res.status === 401 || isBanned) {
    localStorage.removeItem("enco_saas_token");
    localStorage.removeItem("enco_saas_user");
    if ((isBanned || isRevoked) && data?.error && !forcedNoticeShown) {
      forcedNoticeShown = true;
      const title = isBanned ? "Akun Diblokir" : "Sesi Diputuskan";
      try {
        sessionStorage.setItem("enco_forced_notice", JSON.stringify({ title, text: data.error }));
      } catch (_) {}
      const tc = window.getEncoSwalColors?.() || { background: "#131822", color: "#f1f5f9" };
      if (window.Swal?.fire) {
        await window.Swal.fire({
          icon: "error",
          title,
          text: data.error,
          confirmButtonText: "OK",
          background: tc.background,
          color: tc.color,
          confirmButtonColor: "#dc2626"
        });
      } else {
        alert(data.error);
      }
    }
    location.href = "/";
    throw new Error(data?.error || "Sesi berakhir");
  }
  return { ok: res.ok, status: res.status, data };
}

function showDownloadLockedPrompt() {
  if (typeof window.Swal?.fire === "function") {
    window.Swal.fire({
      icon: "warning",
      title: "Menu Download Terkunci",
      text: "Menu Download hanya dapat diakses oleh akun ENCO Pro yang sedang aktif. Aktifkan atau perpanjang paket terlebih dahulu untuk mengunduh aplikasi Android & Desktop.",
      showCancelButton: true,
      confirmButtonText: "Aktifkan Sekarang",
      cancelButtonText: "Tutup",
      reverseButtons: true,
      background: "#131822",
      color: "#f1f5f9",
      confirmButtonColor: "#059669"
    }).then(res => {
      if (res.isConfirmed) openPackagesModal();
    });
  } else {
    alert("Menu Download hanya tersedia untuk akun ENCO Pro aktif. Silakan aktifkan/perpanjang paket terlebih dahulu.");
    openPackagesModal();
  }
}

function syncDownloadAccessUI(allowed) {
  isDownloadAllowed = Boolean(allowed);
  const btn = document.getElementById("btn-tab-download");
  const lockEl = document.getElementById("nav-download-lock");
  if (btn) {
    btn.classList.toggle("is-locked", !isDownloadAllowed);
    btn.title = isDownloadAllowed ? "Download Aplikasi" : "Download Aplikasi (Khusus ENCO Pro Aktif)";
    btn.setAttribute("aria-disabled", String(!isDownloadAllowed));
  }
  if (lockEl) lockEl.hidden = isDownloadAllowed;

  const apkLink = document.getElementById("dl-apk-link");
  const deskLink = document.getElementById("dl-desktop-link");
  if (!isDownloadAllowed) {
    if (apkLink) { apkLink.removeAttribute("href"); apkLink.setAttribute("aria-disabled", "true"); }
    if (deskLink) { deskLink.removeAttribute("href"); deskLink.setAttribute("aria-disabled", "true"); }
    const dlTab = document.getElementById("tab-download");
    if (dlTab && !dlTab.hidden) switchTab("account");
  } else {
    if (apkLink && (!apkLink.getAttribute("href") || apkLink.getAttribute("href") === "#")) {
      apkLink.href = apkLink.dataset.resolvedHref || apkLink.dataset.fallbackHref || "#";
      apkLink.removeAttribute("aria-disabled");
    }
    if (deskLink && (!deskLink.getAttribute("href") || deskLink.getAttribute("href") === "#")) {
      deskLink.href = deskLink.dataset.resolvedHref || deskLink.dataset.fallbackHref || "#";
      deskLink.removeAttribute("aria-disabled");
    }
  }
  lastActiveDownloadStatus = isDownloadAllowed;
}

function switchTab(target) {
  const normalized = target === "upgrade" ? "account" : target;
  if (normalized === "download" && !isDownloadAllowed) {
    showDownloadLockedPrompt();
    return;
  }
  document.querySelectorAll(".tab-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.tab === normalized);
  });
  ["entries", "devices", "download", "account"].forEach(t => {
    const el = document.getElementById(`tab-${t}`);
    if (el) el.hidden = t !== normalized;
  });
  if (normalized === "download") loadDownloadMeta();
  const eyebrow = document.getElementById("hdr-page-eyebrow");
  if (eyebrow) eyebrow.textContent = TAB_EYEBROWS[normalized] || "CONTROL PANEL PUSKESMAS";
}

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

function getInitials(name) {
  const parts = String(name || "EN").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "EN";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function openPackagesModal() {
  const modal = document.getElementById("modal-packages");
  const msgEl = document.getElementById("order-msg");
  if (msgEl) msgEl.hidden = true;
  if (!modal) return;
  modal.hidden = false;
  requestAnimationFrame(() => modal.classList.add("is-open"));
  document.body.style.overflow = "hidden";
}

function closePackagesModal() {
  const modal = document.getElementById("modal-packages");
  if (!modal) return;
  modal.classList.remove("is-open");
  document.body.style.overflow = "";
  setTimeout(() => {
    if (!modal.classList.contains("is-open")) modal.hidden = true;
  }, 200);
}

document.getElementById("btn-close-packages")?.addEventListener("click", closePackagesModal);
document.getElementById("modal-packages")?.addEventListener("click", e => {
  if (e.target.id === "modal-packages") closePackagesModal();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") closePackagesModal();
});

document.getElementById("lh-cta")?.addEventListener("click", openPackagesModal);
document.getElementById("lh-redeem-btn")?.addEventListener("click", openRedeemClaimFlow);
document.getElementById("kpi-card-devices")?.addEventListener("click", () => switchTab("devices"));
document.getElementById("kpi-card-upgrade")?.addEventListener("click", () => switchTab("account"));

async function openRedeemClaimFlow() {
  if (typeof window.Swal?.fire !== "function") {
    const code = prompt("Masukkan kode redeem:")?.trim();
    if (!code) return;
    const prev = await apiFetch("/api/saas/redeem/preview", { method: "POST", body: JSON.stringify({ code }) });
    if (!prev.ok || !prev.data.success) return alert(prev.data.error || "Kode redeem tidak valid.");
    const r = prev.data.redeem;
    if (!confirm(`Konfirmasi claim kode ${r.code}?\n${r.title}\nTambahan masa aktif: +${r.duration_days} hari`)) return;
    const clm = await apiFetch("/api/saas/redeem/claim", { method: "POST", body: JSON.stringify({ code: r.code }) });
    if (!clm.ok || !clm.data.success) return alert(clm.data.error || "Gagal klaim kode redeem.");
    alert(`Berhasil! Masa aktif ditambah +${clm.data.claim.duration_days} hari.`);
    loadOverview();
    return;
  }

  // Popup 1: Masukkan kode redeem
  const step1 = await window.Swal.fire({
    title: "Claim Kode Redeem",
    html: `
      <div style="font-size:13px;color:#94a3b8;margin-bottom:12px;line-height:1.5;">
        Masukkan kode redeem Anda.
      </div>
      <input id="swal-redeem-code" class="input" type="text" maxlength="40"
        style="text-align:center;font-weight:800;letter-spacing:1.5px;font-size:15px;" autocomplete="off" />
    `,
    showCancelButton: true,
    confirmButtonText: "Claim",
    cancelButtonText: "Batal",
    reverseButtons: true,
    focusConfirm: false,
    allowOutsideClick: false,
    background: "#131822",
    color: "#f1f5f9",
    confirmButtonColor: "#059669",
    didOpen: () => {
      const inp = document.getElementById("swal-redeem-code");
      inp?.focus();
      inp?.addEventListener("input", () => {
        if (window.Swal.getValidationMessage()) window.Swal.resetValidationMessage();
      });
      inp?.addEventListener("keydown", ev => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          window.Swal.clickConfirm();
        }
      });
    },
    preConfirm: async () => {
      const code = (document.getElementById("swal-redeem-code")?.value || "").trim();
      if (!code || code.length < 3) {
        window.Swal.showValidationMessage("Masukkan kode redeem terlebih dahulu.");
        return false;
      }
      try {
        const res = await apiFetch("/api/saas/redeem/preview", {
          method: "POST",
          body: JSON.stringify({ code })
        });
        if (!res.ok || !res.data.success) {
          window.Swal.showValidationMessage(res.data.error || "Kode redeem tidak valid.");
          return false;
        }
        return res.data.redeem;
      } catch (err) {
        window.Swal.showValidationMessage(err?.message || "Gagal memeriksa kode redeem.");
        return false;
      }
    }
  });

  if (!step1.isConfirmed || !step1.value) return;
  const r = step1.value;
  const escText = v => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const expText = r.expires_at
    ? new Date(r.expires_at).toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" })
    : "Tidak dibatasi";

  // Popup 2: Detail kode redeem + Konfirmasi / Batal
  const step2 = await window.Swal.fire({
    icon: "info",
    title: "Konfirmasi Claim Redeem",
    html: `
      <div style="text-align:left;background:#0b0f17;border:1px solid rgba(148,163,184,0.2);border-radius:12px;padding:14px 16px;font-size:13px;line-height:1.65;color:#e2e8f0;">
        <div style="display:flex;justify-content:space-between;gap:12px;padding-bottom:8px;border-bottom:1px solid rgba(148,163,184,0.14);margin-bottom:8px;">
          <span style="color:#94a3b8;">Kode Redeem</span>
          <strong style="color:#38bdf8;font-family:monospace;letter-spacing:1px;">${escText(r.code)}</strong>
        </div>
        <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:6px;">
          <span style="color:#94a3b8;">Keterangan</span>
          <strong style="text-align:right;">${escText(r.title)}</strong>
        </div>
        <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:6px;">
          <span style="color:#94a3b8;">Hadiah / Benefit</span>
          <strong style="color:#34d399;">ENCO Pro +${Number(r.duration_days)} Hari</strong>
        </div>
        <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:6px;">
          <span style="color:#94a3b8;">Sisa Kuota Kode</span>
          <strong>${Number(r.remaining_uses)} / ${Number(r.max_uses)}</strong>
        </div>
        <div style="display:flex;justify-content:space-between;gap:12px;">
          <span style="color:#94a3b8;">Batas Klaim Kode</span>
          <strong>${escText(expText)}</strong>
        </div>
      </div>
      <div style="margin-top:10px;font-size:12px;color:#94a3b8;">
        Setiap akun hanya dapat mengklaim kode yang sama 1 kali.
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: "Konfirmasi",
    cancelButtonText: "Batal",
    reverseButtons: true,
    allowOutsideClick: false,
    background: "#131822",
    color: "#f1f5f9",
    confirmButtonColor: "#059669",
    showLoaderOnConfirm: true,
    preConfirm: async () => {
      try {
        const res = await apiFetch("/api/saas/redeem/claim", {
          method: "POST",
          body: JSON.stringify({ code: r.code })
        });
        if (!res.ok || !res.data.success) {
          window.Swal.showValidationMessage(res.data.error || "Gagal mengklaim kode redeem.");
          return false;
        }
        return res.data.claim;
      } catch (err) {
        window.Swal.showValidationMessage(err?.message || "Gagal mengklaim kode redeem.");
        return false;
      }
    }
  });

  if (!step2.isConfirmed || !step2.value) return;
  const claim = step2.value;
  await loadOverview();
  const newExp = claim.new_expires_at
    ? new Date(claim.new_expires_at).toLocaleDateString("id-ID", { day: "2-digit", month: "long", year: "numeric" })
    : "Permanen";
  await window.Swal.fire({
    icon: "success",
    title: "Berhasil Diklaim!",
    html: `Kode <strong>${escText(claim.code)}</strong> berhasil digunakan.<br/>Masa aktif ENCO Pro Anda bertambah <strong>+${Number(claim.duration_days)} hari</strong> (berlaku s/d <strong>${escText(newExp)}</strong>).`,
    background: "#131822",
    color: "#f1f5f9",
    confirmButtonColor: "#059669"
  });
}

window.setupSessionGuard?.({ logoutBtnId: "btn-logout", idleTimeoutMs: 60 * 60 * 1000 });

async function loadOverview() {
  const { ok, data } = await apiFetch("/api/saas/entitlement");
  if (!ok || !data.success) return;

  const { user, tenant, entitlement, devices = [], announcement, announcements } = data;
  currentUserRole = String(user.role || "").toUpperCase();
  document.getElementById("hdr-tenant-name").textContent = tenant.name;
  const initials = getInitials(tenant.name || user.full_name);
  ["hdr-avatar-initials", "prof-avatar-initials", "acc-avatar-initials"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = initials;
  });
  const profName = document.getElementById("prof-name");
  const profEmail = document.getElementById("prof-email");
  if (profName) profName.textContent = tenant.name || user.full_name;
  if (profEmail) profEmail.textContent = user.email;

  const isSuper = user.role === "SUPERADMIN";
  const roleLabel = isSuper ? "SUPERADMIN" : "CLIENT";
  const roleCls = `badge ${isSuper ? "badge-pro" : "badge-plus"}`;
  ["prof-role-badge", "acc-role-badge"].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.textContent = roleLabel; el.className = roleCls; }
  });

  const planLabel = `PRO · ${entitlement.status}`;
  const planCls = `badge ${entitlement.canOperate ? "badge-pro" : "badge-err"}`;
  ["prof-plan-badge", "acc-status-badge"].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.textContent = planLabel; el.className = planCls; }
  });

  const adminBtn = document.getElementById("btn-go-admin");
  if (adminBtn) adminBtn.hidden = !isSuper;

  const isExpiredOrSuspended = Boolean(
    entitlement.isExpired ||
    entitlement.isSuspended ||
    (entitlement.expiresAt && new Date(entitlement.expiresAt).getTime() <= Date.now())
  );
  syncDownloadAccessUI(isSuper || (Boolean(entitlement.canOperate) && !isExpiredOrSuspended));

  const annList = Array.isArray(announcements) && announcements.length
    ? announcements
    : (announcement ? [announcement] : []);
  renderAnnouncementsBell(annList);

  document.getElementById("st-plan").textContent = `${entitlement.planName} · ${entitlement.status}`;
  document.getElementById("st-expiry").textContent = entitlement.expiresAt
    ? `Berlaku s/d ${new Date(entitlement.expiresAt).toLocaleDateString("id-ID")}`
    : "Berlaku selamanya";

  const heroEl = document.getElementById("license-hero");
  const lhTitle = document.getElementById("lh-title");
  const lhSub = document.getElementById("lh-sub");
  const lhBadge = document.getElementById("lh-badge");
  const lhCta = document.getElementById("lh-cta");
  const quotaEl = document.getElementById("st-quota");
  const quotaBarEl = document.getElementById("st-quota-bar");

  const maxDevLabel = entitlement.maxDevices === null ? "∞" : entitlement.maxDevices;

  if (!entitlement.expiresAt) {
    quotaEl.textContent = "Selamanya (∞)";
    quotaBarEl.style.width = "100%";
    quotaBarEl.style.background = "";
    heroEl?.classList.remove("is-warn", "is-expired");
    if (lhTitle) lhTitle.textContent = "Lisensi ENCO Pro Aktif Permanen";
    if (lhSub) lhSub.textContent = entitlement.maxDevices === null
      ? "Akses penuh seluruh modul · Perangkat tidak terbatas (Superadmin)."
      : `Akses penuh seluruh modul dan hingga ${maxDevLabel} perangkat aktif bersamaan.`;
    if (lhBadge) { lhBadge.textContent = "ACTIVE"; lhBadge.className = "badge badge-pro"; }
    if (lhCta) { lhCta.textContent = "Perpanjang Sekarang"; lhCta.className = "btn btn-primary btn-sm"; }
  } else {
    const diffMs = new Date(entitlement.expiresAt).getTime() - Date.now();
    const daysLeft = Math.max(0, Math.ceil(diffMs / 86400000));
    if (diffMs <= 0 || entitlement.isExpired || entitlement.isSuspended) {
      quotaEl.textContent = "0 Hari (Expired)";
      quotaBarEl.style.width = "100%";
      quotaBarEl.style.background = "#ef4444";
      heroEl?.classList.remove("is-warn");
      heroEl?.classList.add("is-expired");
      if (lhTitle) lhTitle.textContent = entitlement.isSuspended ? "Akun Sedang Dinonaktifkan" : "Masa Aktif Paket Sudah Habis";
      if (lhSub) lhSub.textContent = "Aktifkan paket 3, 7, atau 30 hari agar aplikasi APK & Desktop bisa berjalan kembali.";
      if (lhBadge) { lhBadge.textContent = entitlement.isSuspended ? "SUSPENDED" : "EXPIRED"; lhBadge.className = "badge badge-err"; }
      if (lhCta) { lhCta.textContent = "Aktifkan Sekarang"; lhCta.className = "btn btn-danger btn-sm"; }
    } else {
      const warn = daysLeft <= 3;
      quotaEl.textContent = `${daysLeft} Hari Lagi`;
      const pct = Math.min(100, Math.max(8, Math.round((daysLeft / 30) * 100)));
      quotaBarEl.style.width = `${pct}%`;
      quotaBarEl.style.background = warn ? "#f59e0b" : "";
      heroEl?.classList.toggle("is-warn", warn);
      heroEl?.classList.remove("is-expired");
      if (lhTitle) lhTitle.textContent = warn ? `Masa Aktif Tersisa ${daysLeft} Hari` : "Lisensi ENCO Pro Aktif";
      if (lhSub) lhSub.textContent = `Berlaku hingga ${new Date(entitlement.expiresAt).toLocaleDateString("id-ID")} · Maks. ${maxDevLabel} perangkat`;
      if (lhBadge) { lhBadge.textContent = "ACTIVE"; lhBadge.className = warn ? "badge badge-warn" : "badge-pro"; }
      if (lhCta) { lhCta.textContent = "Perpanjang Sekarang"; lhCta.className = `btn ${warn ? "btn-warning" : "btn-primary"} btn-sm`; }
    }
  }

  document.getElementById("st-devices").textContent = `${devices.length} / ${maxDevLabel}`;
  document.getElementById("st-parallel").textContent = `Maks. paralel: ${entitlement.maxParallel} proses`;
  const devNavCount = document.getElementById("nav-devices-count");
  if (devNavCount) devNavCount.textContent = devices.length;

  const isPersonal = String(tenant.account_type || "").toUpperCase() === "PERSONAL";
  const pkmHero = document.getElementById("acc-pkm-hero");
  if (pkmHero) pkmHero.textContent = isPersonal ? (user.full_name || tenant.name) : tenant.name;
  document.getElementById("acc-pkm").textContent = isPersonal ? (user.full_name || tenant.name) : tenant.name;
  const faskesEl = document.getElementById("acc-faskes");
  if (faskesEl) faskesEl.textContent = isPersonal ? (tenant.address || "-") : (tenant.faskes_code || "-");
  const faskesLabel = faskesEl?.closest(".acc-info-item")?.querySelector(".acc-info-label");
  if (faskesLabel) faskesLabel.textContent = isPersonal ? "Alamat Lengkap" : (tenant.instansi_type === "RUMAH_SAKIT" ? "Jenis Instansi" : "Kode Faskes");
  if (!isPersonal && tenant.instansi_type === "RUMAH_SAKIT" && faskesEl) {
    faskesEl.textContent = "Rumah Sakit";
  }
  const pkmLabel = document.getElementById("acc-pkm")?.closest(".acc-info-item")?.querySelector(".acc-info-label");
  if (pkmLabel) pkmLabel.textContent = isPersonal ? "Nama Pengguna" : (tenant.instansi_type === "RUMAH_SAKIT" ? "Rumah Sakit" : "Puskesmas");
  document.getElementById("acc-user").textContent = isPersonal ? (user.full_name || tenant.name) : `${user.full_name} (${user.role})`;
  document.getElementById("acc-email").textContent = user.email;

  // Sesuaikan harga paket di popup berdasarkan tipe akun (INSTANSI / PERSONAL)
  const priceMap = isPersonal
    ? { "3_HARI": "Rp 24.000", "7_HARI": "Rp 53.000", "30_HARI": "Rp 225.000" }
    : { "3_HARI": "Rp 18.000", "7_HARI": "Rp 40.000", "30_HARI": "Rp 145.000" };
  lastDashPriceMap = priceMap;
  renderDashPackagePrices(appliedDashVoucher);

  const nowMs = Date.now();
  const gridEl = document.getElementById("devices-grid");
  if (gridEl) {
    gridEl.innerHTML = devices.length
      ? devices.map(d => {
          const isApk = String(d.client_type || "").toUpperCase() === "APK";
          const seenMs = d.last_seen_at ? Date.parse(d.last_seen_at) : 0;
          const isLive = Number.isFinite(seenMs) && (nowMs - seenMs) <= 45000;
          const iconSvg = isApk
            ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`
            : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;
          return `
            <article class="device-card">
              <div class="device-card-head">
                <div class="device-card-ident">
                  <span class="device-icon">${iconSvg}</span>
                  <div style="min-width:0;">
                    <div style="font-weight:700;font-size:14px;color:var(--p-text);word-break:break-word;">${escHtml(d.device_name)}</div>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px;">
                      <span class="badge ${isApk ? "badge-apk" : "badge-ext"}">${escHtml(d.client_type || "EXTENSION")}</span>
                      <span class="online-badge ${isLive ? "is-online" : "is-offline"}"><span class="online-dot"></span>${isLive ? "ONLINE" : "Idle"}</span>
                    </div>
                  </div>
                </div>
                <button class="btn btn-danger btn-sm" type="button" onclick="kickDevice('${escHtml(d.id)}')">Keluarkan</button>
              </div>
              <div class="device-meta-grid">
                <div><div>IP Address</div><div class="device-meta-val mono">${escHtml(d.ip_address || "-")}</div></div>
                <div><div>Lokasi</div><div class="device-meta-val">${escHtml(d.location || "-")}</div></div>
                <div><div>Terakhir Aktif</div><div class="device-meta-val">${formatDateTime24(d.last_seen_at)}</div></div>
                <div><div>Device / HWID</div><div class="device-meta-val mono" title="${escHtml(d.hwid || d.device_id)}">${escHtml((d.hwid || d.device_id || "-").slice(0, 18))}</div></div>
              </div>
            </article>
          `;
        }).join("")
      : `<div class="empty-state" style="grid-column:1/-1;">Belum ada perangkat APK atau Extension yang terhubung. Silakan login dari aplikasi ENCO untuk menghubungkan perangkat.</div>`;
  }
}

window.kickDevice = async id => {
  const res = await (window.notifyConfirm
    ? window.notifyConfirm("Keluarkan Perangkat?", "Perangkat ini akan langsung logout dan tidak bisa mengakses akun sampai login ulang.", "Ya, Keluarkan")
    : Promise.resolve({ isConfirmed: confirm("Keluarkan perangkat ini?") }));
  if (!res?.isConfirmed) return;
  await apiFetch("/api/saas/devices/kick", { method: "POST", body: JSON.stringify({ id }) });
  window.notifyToast?.("success", "Perangkat dikeluarkan.");
  loadOverview();
};

function formatExamSummaryCell(r) {
  const statusBadge = `<span class="badge badge-pro">${escHtml(r.status_pelayanan || "Selesai Pelayanan")}</span>`;
  let rawObj = null;
  if (r.raw_details) {
    try {
      rawObj = typeof r.raw_details === "string" ? JSON.parse(r.raw_details) : r.raw_details;
    } catch (_) {
      rawObj = null;
    }
  }
  const hasDetail = Boolean(r.raw_details && String(r.raw_details).trim() !== "" && String(r.raw_details).trim() !== "{}");
  if (!hasDetail) return statusBadge;
  const previewKeys = rawObj && typeof rawObj === "object" ? Object.keys(rawObj).slice(0, 2) : [];
  const preview = previewKeys.length
    ? `<div style="font-size:11px;color:var(--p-muted);margin-top:3px;">${previewKeys.map(k => `${escHtml(k)}: ${escHtml(String(rawObj[k] ?? "-").slice(0, 24))}`).join(" · ")}</div>`
    : "";
  return `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">${statusBadge}<button type="button" class="btn btn-secondary btn-sm" style="min-height:22px;padding:1px 7px;font-size:11px;" data-view-entry="${escHtml(r.id)}">Detail</button></div>${preview}`;
}

function renderEntriesPagination(totalRows, totalPages) {
  const wrap = document.getElementById("entries-pagination");
  const info = document.getElementById("entries-page-info");
  const btns = document.getElementById("entries-page-buttons");
  if (!wrap || !info || !btns) return;

  if (totalRows === 0) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const start = (entriesPage - 1) * ENTRIES_PAGE_SIZE + 1;
  const end = Math.min(totalRows, entriesPage * ENTRIES_PAGE_SIZE);
  info.textContent = `Menampilkan ${start}–${end} dari ${totalRows} data selesai`;

  const pages = [];
  const pushPage = p => { if (!pages.includes(p) && p >= 1 && p <= totalPages) pages.push(p); };
  pushPage(1);
  for (let p = entriesPage - 1; p <= entriesPage + 1; p++) pushPage(p);
  pushPage(totalPages);
  pages.sort((a, b) => a - b);

  let html = `<button type="button" class="page-btn" data-page="${entriesPage - 1}" ${entriesPage <= 1 ? "disabled" : ""}>‹</button>`;
  let last = 0;
  for (const p of pages) {
    if (last && p - last > 1) {
      html += `<span class="page-ellipsis">…</span>`;
    }
    html += `<button type="button" class="page-btn ${p === entriesPage ? "is-active" : ""}" data-page="${p}">${p}</button>`;
    last = p;
  }
  html += `<button type="button" class="page-btn" data-page="${entriesPage + 1}" ${entriesPage >= totalPages ? "disabled" : ""}>›</button>`;
  btns.innerHTML = html;
}

function renderEntriesTable() {
  const totalRows = currentEntries.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / ENTRIES_PAGE_SIZE));
  if (entriesPage > totalPages) entriesPage = totalPages;
  if (entriesPage < 1) entriesPage = 1;

  const startIdx = (entriesPage - 1) * ENTRIES_PAGE_SIZE;
  const pageRows = currentEntries.slice(startIdx, startIdx + ENTRIES_PAGE_SIZE);

  const tbody = document.getElementById("entries-tbody");
  tbody.innerHTML = pageRows.length
    ? pageRows
        .map(
          r => `
          <tr>
            <td>${formatDateTime24(r.created_at)}</td>
            <td><strong>${escHtml(r.nama || "-")}</strong></td>
            <td class="mono">${escHtml(r.nik || "-")}</td>
            <td>${escHtml(r.kategori || "UMUM")}</td>
            <td class="mono">${escHtml(r.no_tiket || "-")}</td>
            <td>${escHtml(r.tanggal_pelayanan || r.tanggal_daftar || String(r.created_at || "").slice(0, 10) || "-")}</td>
            <td>${formatExamSummaryCell(r)}</td>
            <td>${escHtml(r.petugas_name || "-")}</td>
          </tr>
        `
        )
        .join("")
    : `<tr><td colspan="8" class="empty-state">Belum ada data pemeriksaan yang selesai pada filter ini.</td></tr>`;

  renderEntriesPagination(totalRows, totalPages);
}

async function loadEntries(q = "", resetPage = false) {
  if (resetPage) entriesPage = 1;
  const yearEl = document.getElementById("entry-year");
  const year = yearEl?.value || String(new Date().getFullYear());
  const kat = document.getElementById("entry-kategori")?.value || "ALL";
  const ageCat = document.getElementById("entry-age-category")?.value || "ALL";
  const gender = document.getElementById("entry-gender")?.value || "ALL";
  const startD = document.getElementById("entry-start-date")?.value || "";
  const endD = document.getElementById("entry-end-date")?.value || "";
  const qs = new URLSearchParams({ limit: "2000", status: "SELESAI", year });
  if (q) qs.set("q", q);
  if (kat !== "ALL") qs.set("kategori", kat);
  if (ageCat !== "ALL") qs.set("age_category", ageCat);
  if (gender !== "ALL") qs.set("gender", gender);
  if (startD) qs.set("start_date", startD);
  if (endD) qs.set("end_date", endD);

  const { ok, data } = await apiFetch(`/api/saas/entries?${qs.toString()}`);
  if (!ok || !data.success) return;
  if (yearEl && Array.isArray(data.availableYears) && data.availableYears.length) {
    const activeYear = String(data.year || year);
    yearEl.innerHTML = data.availableYears
      .map(y => `<option value="${escHtml(y)}"${String(y) === activeYear ? " selected" : ""}>${escHtml(y)}</option>`)
      .join("");
  }
  currentEntries = (data.data || []).filter(r =>
    String(r.status_pelayanan || "").toLowerCase().includes("selesai")
  );
  const doneTotal = data.stats?.selesai ?? currentEntries.length;
  document.getElementById("st-total-entries").textContent = Number(doneTotal).toLocaleString("id-ID");
  document.getElementById("st-selesai-entries").textContent = `${Number(doneTotal).toLocaleString("id-ID")} selesai (${data.year || year})`;
  renderEntriesTable();
}

document.getElementById("entries-page-buttons")?.addEventListener("click", e => {
  const btn = e.target.closest("[data-page]");
  if (!btn || btn.disabled) return;
  entriesPage = Number(btn.dataset.page || 1);
  renderEntriesTable();
});

document.addEventListener("click", e => {
  const btn = e.target.closest("[data-view-entry]");
  if (!btn) return;
  const id = btn.dataset.viewEntry;
  const rec = currentEntries.find(x => String(x.id) === String(id));
  if (!rec || !window.Swal?.fire) return;
  let bodyHtml = "";
  try {
    const parsed = typeof rec.raw_details === "string" ? JSON.parse(rec.raw_details) : rec.raw_details;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      bodyHtml = Object.entries(parsed)
        .map(([k, v]) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--p-border);font-size:12.5px;"><span style="color:var(--p-muted);">${escHtml(k)}</span><strong style="color:var(--p-text);text-align:right;overflow-wrap:anywhere;">${escHtml(typeof v === "object" ? JSON.stringify(v) : String(v ?? "-"))}</strong></div>`)
        .join("");
    } else {
      bodyHtml = `<pre style="text-align:left;white-space:pre-wrap;font-size:12px;margin:0;">${escHtml(String(rec.raw_details || "-"))}</pre>`;
    }
  } catch (_) {
    bodyHtml = `<pre style="text-align:left;white-space:pre-wrap;font-size:12px;margin:0;">${escHtml(String(rec.raw_details || "-"))}</pre>`;
  }
  const tc = window.getEncoSwalColors?.() || { background: "#131822", color: "#f1f5f9" };
  window.Swal.fire({
    title: rec.nama || "Detail Pemeriksaan",
    html: `<div style="text-align:left;max-height:360px;overflow-y:auto;padding-right:4px;">
      <div style="font-size:12px;color:var(--p-muted);margin-bottom:10px;">NIK: <strong style="color:var(--p-text);">${escHtml(rec.nik || "-")}</strong> · Tiket: <strong style="color:var(--p-text);">${escHtml(rec.no_tiket || "-")}</strong></div>
      ${bodyHtml}
    </div>`,
    background: tc.background,
    color: tc.color,
    confirmButtonText: "Tutup",
    customClass: { popup: "enco-swal-popup" }
  });
});

async function loadUsers() {
  const { ok, data } = await apiFetch("/api/saas/users");
  if (!ok || !data.success) return;
  document.getElementById("users-tbody").innerHTML = (data.data || [])
    .map(
      u => `
      <tr>
        <td>${escHtml(u.full_name)}</td>
        <td>${escHtml(u.email)}</td>
        <td><span class="badge badge-plus">${escHtml(u.role)}</span></td>
        <td>${u.is_active ? "Aktif" : "Nonaktif"}</td>
      </tr>
    `
    )
    .join("");
}

async function loadOrders() {
  const { ok, data } = await apiFetch("/api/saas/orders");
  if (!ok || !data.success) return;
  const rows = data.data || [];
  const pendingCount = rows.filter(o => o.status === "PENDING").length;
  const pendingEl = document.getElementById("st-pending-orders");
  const pendingSub = document.getElementById("st-pending-sub");
  const navOrders = document.getElementById("nav-orders-count");
  if (pendingEl) pendingEl.textContent = pendingCount;
  if (pendingSub) pendingSub.textContent = pendingCount > 0 ? "Klik untuk bayar / cek status" : "Semua tagihan lunas";
  if (navOrders) {
    navOrders.textContent = pendingCount;
    navOrders.hidden = pendingCount === 0;
    navOrders.classList.toggle("is-alert", pendingCount > 0);
  }

  const STATUS_LABEL = { PAID: "LUNAS", PENDING: "MENUNGGU", CANCELLED: "BATAL", EXPIRED: "BATAL", FAILED: "GAGAL" };
  const STATUS_CLS = { PAID: "badge-pro", PENDING: "badge-warn", CANCELLED: "badge-err", EXPIRED: "badge-err", FAILED: "badge-err" };
  const isSuper = currentUserRole === "SUPERADMIN";
  const nowMs = Date.now();
  document.getElementById("orders-tbody").innerHTML = rows.length
    ? rows
        .map(o => {
          const createdMs = o.created_at ? Date.parse(o.created_at) : NaN;
          const expireMs = Number.isFinite(createdMs) ? createdMs + 24 * 60 * 60 * 1000 : NaN;
          const remMs = Number.isFinite(expireMs) ? expireMs - nowMs : 0;
          const remText = o.status === "PENDING" && Number.isFinite(expireMs)
            ? (remMs > 0
                ? `<div style="font-size:11px;color:var(--p-muted);margin-top:3px;">Batas: ${formatDateTime24(new Date(expireMs).toISOString())}</div>`
                : `<div style="font-size:11px;color:var(--p-red,#f87171);margin-top:3px;">Lewat batas 24 jam</div>`)
            : "";
          const cancelBtn = isSuper
            ? ` <button class="btn btn-danger btn-sm" type="button" data-cancel-order="${escHtml(o.id)}">Batal</button>`
            : "";
          const actions = o.status === "PENDING"
            ? `${o.payment_url ? `<a class="btn btn-primary btn-sm" href="${escHtml(o.payment_url)}">Bayar</a> ` : ""}<button class="btn btn-secondary btn-sm" type="button" onclick="checkOrderStatus('${escHtml(o.id)}')">Cek Status</button>${cancelBtn}`
            : "-";
          const voucherHtml = o.voucher_code
            ? `<div style="margin-top:4px;font-size:11px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span class="badge badge-plus" style="font-size:10px;padding:1px 6px;">🎟 ${escHtml(o.voucher_code)}</span>
                ${Number(o.original_amount) > Number(o.amount) ? `<span style="color:var(--p-muted);text-decoration:line-through;">Rp ${Number(o.original_amount).toLocaleString("id-ID")}</span>` : ""}
              </div>`
            : "";
          return `
          <tr>
            <td><code>${escHtml(o.id)}</code></td>
            <td><span class="badge badge-pro">PRO</span></td>
            <td>${o.duration_days || 30} Hari</td>
            <td>Rp ${Number(o.amount).toLocaleString("id-ID")}${voucherHtml}</td>
            <td><span class="badge ${STATUS_CLS[o.status] || "badge-warn"}">${STATUS_LABEL[o.status] || escHtml(o.status)}</span></td>
            <td>${formatDateTime24(o.created_at)}${remText}</td>
            <td><div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">${actions}</div></td>
          </tr>
        `;
        })
        .join("")
    : `<tr><td colspan="7" class="empty-state">Belum ada riwayat invoice.</td></tr>`;
}

document.addEventListener("click", async e => {
  const btn = e.target.closest("[data-cancel-order]");
  if (!btn) return;
  const orderId = btn.dataset.cancelOrder || "";
  if (!orderId) return;
  const confirmed = window.notifyConfirm
    ? await window.notifyConfirm("Batalkan Transaksi?", `Invoice ${orderId} akan diubah statusnya menjadi BATAL.`, "Ya, Batalkan")
    : confirm(`Batalkan invoice ${orderId}?`);
  if (!confirmed) return;
  const { ok, data } = await apiFetch(`/api/saas/admin/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: "POST",
    body: "{}"
  });
  if (ok && data?.success) {
    window.notifyToast?.("success", `Invoice ${orderId} berhasil dibatalkan.`);
    loadOrders();
  } else {
    window.notifyError?.("Gagal Membatalkan", data?.error || "Tidak dapat membatalkan transaksi.");
  }
});

window.checkOrderStatus = async (orderId, trxId = "") => {
  const result = await window.verifyOrderPayment(orderId, token, trxId);
  if (result.ok && result.verified) {
    await window.notifySuccess?.("Pembayaran Terverifikasi", "Dana sudah diterima. Masa aktif paket Pro Anda telah ditambahkan.");
  } else if (result.order?.status === "EXPIRED" || result.order?.status === "FAILED") {
    window.notifyError?.("Pembayaran Tidak Berhasil", "Tagihan kedaluwarsa atau dibatalkan. Silakan buat invoice baru.");
  } else {
    window.notifyToast?.("info", result.message || result.error || "Pembayaran belum terverifikasi.");
  }
  loadOverview();
  loadOrders();
  return result;
};

async function handlePaymentReturn() {
  const params = new URLSearchParams(location.search);
  const orderId = params.get("order");
  if (!orderId) return;
  const isCancel = params.has("payment_cancel");
  const isReturn = params.has("payment_return");
  if (!isCancel && !isReturn) return;
  const trxMatch = location.href.match(/[?&]trx_id=([^&#]+)/);
  const trxId = trxMatch ? decodeURIComponent(trxMatch[1]) : "";
  history.replaceState(null, "", "/dashboard");

  if (isCancel) {
    window.notifyToast?.("info", "Pembayaran dibatalkan. Anda bisa membayar lagi dari Riwayat Tagihan.");
    return;
  }

  const tc = window.getEncoSwalColors?.() || { background: "#131822", color: "#f1f5f9" };
  window.Swal?.fire({
    title: "Memverifikasi Pembayaran...",
    html: "Mengecek dana masuk ke iPaymu. Mohon tunggu.",
    background: tc.background,
    color: tc.color,
    allowOutsideClick: false,
    didOpen: () => window.Swal.showLoading()
  });

  let result = null;
  for (let i = 0; i < 6; i++) {
    result = await window.verifyOrderPayment(orderId, token, trxId);
    if (result.verified || ["EXPIRED", "FAILED"].includes(result.order?.status)) break;
    await new Promise(r => setTimeout(r, 4000));
  }
  window.Swal?.close();

  if (result?.verified) {
    await window.notifySuccess?.("Pembayaran Terverifikasi", "Dana sudah diterima. Masa aktif paket Pro Anda telah ditambahkan.");
  } else if (["EXPIRED", "FAILED"].includes(result?.order?.status)) {
    window.notifyError?.("Pembayaran Tidak Berhasil", "Tagihan kedaluwarsa atau dibatalkan. Silakan buat invoice baru.");
  } else {
    window.notifyToast?.("info", "Pembayaran belum terkonfirmasi. Masa aktif akan bertambah otomatis begitu dana masuk, atau klik Cek Status di Riwayat Tagihan.");
  }
  loadOverview();
  loadOrders();
}

document.getElementById("entry-search")?.addEventListener("input", e => {
  loadEntries(e.target.value, true);
});
["entry-year", "entry-kategori", "entry-age-category", "entry-gender", "entry-start-date", "entry-end-date"].forEach(id => {
  document.getElementById(id)?.addEventListener("change", () => {
    loadEntries(document.getElementById("entry-search")?.value || "", true);
  });
});
document.getElementById("btn-reset-entry-filter")?.addEventListener("click", () => {
  const kat = document.getElementById("entry-kategori");
  const sd = document.getElementById("entry-start-date");
  const ed = document.getElementById("entry-end-date");
  const q = document.getElementById("entry-search");
  if (kat) kat.value = "ALL";
  if (sd) sd.value = "";
  if (ed) ed.value = "";
  if (q) q.value = "";
  loadEntries("", true);
});

function formatExamDetailsPlain(raw) {
  if (!raw) return "-";
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === "object") {
      return Object.entries(parsed).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" | ");
    }
  } catch (_) {}
  return String(raw);
}

function csvCell(val, forceText = false) {
  let s = String(val ?? "");
  if (forceText || /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

function getExportRows() {
  return currentEntries.map(r => ({
    waktu: formatDateTime24(r.created_at),
    nama: r.nama || "",
    nik: r.nik || "",
    kategori: r.kategori || "UMUM",
    no_tiket: r.no_tiket || "",
    tgl_periksa: r.tanggal_pelayanan || r.tanggal_daftar || String(r.created_at || "").slice(0, 10),
    status: r.status_pelayanan || "Selesai Pelayanan",
    data_periksa: formatExamDetailsPlain(r.raw_details),
    petugas: r.petugas_name || ""
  }));
}

function exportEntriesCsv() {
  const rows = getExportRows();
  const header = ["Waktu Entry", "Nama Pasien", "NIK", "Kategori", "No Tiket", "Tgl Periksa", "Status Pelayanan", "Data Periksa", "Petugas"];
  const lines = rows.map(r => [
    csvCell(r.waktu),
    csvCell(r.nama),
    csvCell(r.nik, true),
    csvCell(r.kategori),
    csvCell(r.no_tiket),
    csvCell(r.tgl_periksa),
    csvCell(r.status),
    csvCell(r.data_periksa),
    csvCell(r.petugas)
  ].join(","));
  const csv = [header.join(","), ...lines].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `rekap-entry-enco-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  window.notifyToast?.("success", "Rekap CSV berhasil diunduh.");
}

function exportEntriesXlsx() {
  if (!window.XLSX) {
    window.notifyError?.("Gagal Export XLSX", "Library Excel belum termuat. Coba refresh halaman.");
    return;
  }
  const rows = getExportRows().map(r => ({
    "Waktu Entry": r.waktu,
    "Nama Pasien": r.nama,
    "NIK": String(r.nik || ""),
    "Kategori": r.kategori,
    "No Tiket": r.no_tiket,
    "Tgl Periksa": r.tgl_periksa,
    "Status Pelayanan": r.status,
    "Data Periksa": r.data_periksa,
    "Petugas": r.petugas
  }));
  const ws = window.XLSX.utils.json_to_sheet(rows);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, "Hasil Entry");
  window.XLSX.writeFile(wb, `rekap-entry-enco-${new Date().toISOString().slice(0, 10)}.xlsx`);
  window.notifyToast?.("success", "Rekap Excel (.xlsx) berhasil diunduh.");
}

function exportEntriesPdf() {
  const JsPDF = window.jspdf?.jsPDF;
  if (!JsPDF) {
    window.notifyError?.("Gagal Export PDF", "Library PDF belum termuat. Coba refresh halaman.");
    return;
  }
  const doc = new JsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const tenantName = document.getElementById("hdr-tenant-name")?.textContent || "Puskesmas";
  doc.setFontSize(14);
  doc.text(`Rekam Hasil Entry Pasien · ${tenantName}`, 14, 14);
  doc.setFontSize(9);
  doc.text(`Hanya data selesai diperiksa · Total: ${currentEntries.length} data · Dicetak: ${formatDateTime24(new Date().toISOString())}`, 14, 20);
  const body = getExportRows().map(r => [
    r.waktu, r.nama, r.nik, r.kategori, r.no_tiket, r.tgl_periksa, r.status, r.petugas
  ]);
  doc.autoTable({
    startY: 24,
    head: [["Waktu Entry", "Nama Pasien", "NIK", "Kategori", "No Tiket", "Tgl Periksa", "Status", "Petugas"]],
    body,
    styles: { fontSize: 7.5, cellPadding: 2 },
    headStyles: { fillColor: [37, 99, 235] }
  });
  doc.save(`rekap-entry-enco-${new Date().toISOString().slice(0, 10)}.pdf`);
  window.notifyToast?.("success", "Rekap PDF berhasil diunduh.");
}

(function setupExportMenu() {
  const wrap = document.getElementById("export-wrap");
  const btn = document.getElementById("btn-export-menu");
  const pop = document.getElementById("export-popover");
  if (!wrap || !btn || !pop) return;

  function setOpen(open) {
    pop.hidden = !open;
    btn.setAttribute("aria-expanded", String(Boolean(open)));
  }

  btn.addEventListener("click", e => {
    e.stopPropagation();
    setOpen(pop.hidden);
  });

  pop.addEventListener("click", e => {
    const item = e.target.closest("[data-export]");
    if (!item) return;
    setOpen(false);
    if (!currentEntries.length) {
      window.notifyError?.("Data Kosong", "Belum ada data selesai diperiksa untuk diexport.");
      return;
    }
    const fmt = item.dataset.export;
    if (fmt === "xlsx") exportEntriesXlsx();
    else if (fmt === "pdf") exportEntriesPdf();
    else exportEntriesCsv();
  });

  document.addEventListener("click", e => {
    if (!pop.hidden && !wrap.contains(e.target)) setOpen(false);
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !pop.hidden) setOpen(false);
  });
})();

document.getElementById("btn-delete-all-entries")?.addEventListener("click", async () => {
  if (!window.Swal?.fire) return;
  const tc = window.getEncoSwalColors?.() || { background: "#131822", color: "#f1f5f9" };
  const result = await window.Swal.fire({
    icon: "warning",
    title: "Hapus Semua Data Entry?",
    html: `
      <div style="font-size:13px;line-height:1.5;margin-bottom:10px;">
        Tindakan ini akan menghapus <strong>seluruh riwayat rekam hasil entry</strong> Puskesmas Anda secara permanen.<br/>
        Ketik persis <strong style="color:var(--p-red,#f87171);">Saya Yakin</strong> (huruf besar dan kecil harus sama).
      </div>
      <input id="swal-del-confirm" class="input" type="text" placeholder="Ketik: Saya Yakin" autocomplete="off" />
    `,
    background: tc.background,
    color: tc.color,
    showCancelButton: true,
    confirmButtonText: "Hapus Permanen",
    cancelButtonText: "Batal",
    confirmButtonColor: "#dc2626",
    reverseButtons: true,
    focusConfirm: false,
    customClass: { popup: "enco-swal-popup" },
    didOpen: () => document.getElementById("swal-del-confirm")?.focus(),
    preConfirm: () => {
      const val = document.getElementById("swal-del-confirm")?.value || "";
      if (val !== "Saya Yakin") {
        window.Swal.showValidationMessage('Harus diketik persis "Saya Yakin" (huruf besar/kecil harus sama).');
        return false;
      }
      return val;
    }
  });
  if (!result.isConfirmed) return;

  const { ok, data } = await apiFetch(`/api/saas/entries?confirm=${encodeURIComponent(result.value)}`, {
    method: "DELETE",
    body: JSON.stringify({ confirm_text: result.value })
  });
  if (ok && data?.success) {
    window.notifySuccess?.("Berhasil Dihapus", data.message || "Semua data rekam hasil entry berhasil dihapus.");
    entriesPage = 1;
    currentEntries = [];
    loadEntries("", true);
  } else {
    window.notifyError?.("Gagal Menghapus", data?.error || "Tidak dapat menghapus data entry.");
  }
});

document.getElementById("btn-open-change-password")?.addEventListener("click", async () => {
  if (typeof window.Swal?.fire !== "function") return;
  const tc = window.getEncoSwalColors?.() || { background: "#131822", color: "#f1f5f9" };
  const result = await window.Swal.fire({
    title: "Ganti Password",
    background: tc.background,
    color: tc.color,
    html: `
      <div style="display:flex;flex-direction:column;gap:10px;text-align:left;margin-top:6px;">
        <div>
          <label for="swal-cp-old" style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;color:var(--p-text-soft);">Password Lama</label>
          <input id="swal-cp-old" class="input" type="password" placeholder="Masukkan password lama" autocomplete="current-password" />
        </div>
        <div>
          <label for="swal-cp-new" style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;color:var(--p-text-soft);">Password Baru (min. 6 karakter)</label>
          <input id="swal-cp-new" class="input" type="password" minlength="6" placeholder="Masukkan password baru" autocomplete="new-password" />
        </div>
        <div>
          <label for="swal-cp-confirm" style="display:block;font-size:12px;font-weight:600;margin-bottom:4px;color:var(--p-text-soft);">Konfirmasi Password Baru</label>
          <input id="swal-cp-confirm" class="input" type="password" minlength="6" placeholder="Ulangi password baru" autocomplete="new-password" />
        </div>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: "Simpan Password",
    cancelButtonText: "Batal",
    reverseButtons: true,
    focusConfirm: false,
    customClass: { popup: "enco-swal-popup" },
    didOpen: () => {
      document.getElementById("swal-cp-old")?.focus();
    },
    preConfirm: async () => {
      const oldPassword = document.getElementById("swal-cp-old")?.value || "";
      const newPassword = document.getElementById("swal-cp-new")?.value || "";
      const confirmPassword = document.getElementById("swal-cp-confirm")?.value || "";
      if (!oldPassword || !newPassword || !confirmPassword) {
        window.Swal.showValidationMessage("Semua kolom password wajib diisi.");
        return false;
      }
      if (newPassword.length < 6) {
        window.Swal.showValidationMessage("Password baru minimal 6 karakter.");
        return false;
      }
      if (newPassword !== confirmPassword) {
        window.Swal.showValidationMessage("Konfirmasi password baru tidak cocok.");
        return false;
      }
      try {
        const { ok, data } = await apiFetch("/api/saas/auth/change-password", {
          method: "POST",
          body: JSON.stringify({
            old_password: oldPassword,
            new_password: newPassword,
            confirm_password: confirmPassword
          })
        });
        if (!ok) {
          window.Swal.showValidationMessage(data?.error || "Gagal mengganti password.");
          return false;
        }
        return data;
      } catch (err) {
        window.Swal.showValidationMessage(err?.message || "Gagal terhubung ke server.");
        return false;
      }
    }
  });
  if (result.isConfirmed) {
    window.notifySuccess?.("Berhasil", result.value?.message || "Password akun berhasil diperbarui.");
  }
});

let appliedDashVoucher = null;
let lastDashPriceMap = { "3_HARI": "Rp 18.000", "7_HARI": "Rp 40.000", "30_HARI": "Rp 145.000" };

function renderDashPackagePrices(voucher) {
  document.querySelectorAll("#upgrade-plans-grid .price-card").forEach(card => {
    const btn = card.querySelector(".btn-order-pkg");
    const pkgCode = btn?.dataset?.pkg;
    const priceEl = card.querySelector(".price-amount");
    if (!pkgCode || !priceEl) return;
    const disc = voucher?.pricing?.[pkgCode];
    if (disc && disc.discountAmount > 0) {
      priceEl.innerHTML = `<div style="font-size:13px;color:var(--p-muted);text-decoration:line-through;font-weight:600;">Rp ${Number(disc.originalAmount).toLocaleString("id-ID")}</div>Rp ${Number(disc.finalAmount).toLocaleString("id-ID")}`;
    } else if (lastDashPriceMap[pkgCode]) {
      priceEl.textContent = lastDashPriceMap[pkgCode];
    }
  });
}

document.getElementById("btn-dash-voucher-apply")?.addEventListener("click", async () => {
  const input = document.getElementById("dash-voucher-input");
  const msgEl = document.getElementById("dash-voucher-msg");
  const clearBtn = document.getElementById("btn-dash-voucher-clear");
  const code = (input?.value || "").trim();
  if (!code) {
    if (msgEl) { msgEl.style.color = "#f87171"; msgEl.textContent = "Masukkan kode voucher terlebih dahulu."; msgEl.hidden = false; }
    return;
  }
  const { ok, data } = await apiFetch("/api/saas/redeem/preview", {
    method: "POST",
    body: JSON.stringify({ code, mode: "DISCOUNT" })
  });
  if (!ok || !data?.success) {
    appliedDashVoucher = null;
    renderDashPackagePrices(null);
    if (clearBtn) clearBtn.hidden = true;
    if (msgEl) { msgEl.style.color = "#f87171"; msgEl.textContent = data?.error || "Voucher tidak valid."; msgEl.hidden = false; }
    return;
  }
  appliedDashVoucher = data.redeem;
  const label = data.redeem.discount_type === "FIXED"
    ? `Diskon Rp ${Number(data.redeem.discount_value).toLocaleString("id-ID")}`
    : `Diskon ${Number(data.redeem.discount_value)}%`;
  if (msgEl) { msgEl.style.color = "#34d399"; msgEl.textContent = `Voucher ${data.redeem.code} aktif (${label} · ${data.redeem.title})`; msgEl.hidden = false; }
  if (clearBtn) clearBtn.hidden = false;
  renderDashPackagePrices(appliedDashVoucher);
});

document.getElementById("btn-dash-voucher-clear")?.addEventListener("click", () => {
  appliedDashVoucher = null;
  const input = document.getElementById("dash-voucher-input");
  const msgEl = document.getElementById("dash-voucher-msg");
  const clearBtn = document.getElementById("btn-dash-voucher-clear");
  if (input) input.value = "";
  if (msgEl) msgEl.hidden = true;
  if (clearBtn) clearBtn.hidden = true;
  renderDashPackagePrices(null);
});

document.querySelectorAll(".btn-order-pkg").forEach(btn => {
  btn.addEventListener("click", async () => {
    const pkgCode = btn.dataset.pkg;
    if (!pkgCode) return;
    const msgEl = document.getElementById("order-msg");
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Membuat invoice...";
    try {
      const { ok, data } = await apiFetch("/api/saas/orders", {
        method: "POST",
        body: JSON.stringify({
          package_code: pkgCode,
          voucher_code: appliedDashVoucher?.code || ""
        })
      });
      msgEl.className = ok ? "alert" : "alert alert-err";
      const text = ok
        ? (data.payment?.url
            ? `Invoice ${data.order.id} (Rp ${Number(data.order.amount).toLocaleString("id-ID")}) dibuat. Mengarahkan ke halaman pembayaran iPaymu...`
            : `Invoice ${data.order.id} (Rp ${Number(data.order.amount).toLocaleString("id-ID")}) berhasil dibuat. Silakan konfirmasi pembayaran ke Admin.`)
        : (data.error || "Gagal membuat order.");
      msgEl.textContent = text;
      msgEl.hidden = false;
      if (ok) {
        if (data.payment?.url && window.startIpaymuPayment) {
          await window.startIpaymuPayment({ order: data.order, payment: data.payment });
          return;
        }
        window.notifySuccess?.("Invoice Dibuat", text);
      } else {
        window.notifyError?.("Gagal Membuat Order", text);
      }
      loadOrders();
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  });
});

(function setupNotifBellDropdown() {
  const wrap = document.getElementById("notif-wrap");
  const btn = document.getElementById("btn-notif-bell");
  const pop = document.getElementById("notif-popover");
  const markBtn = document.getElementById("btn-notif-mark-read");
  if (!wrap || !btn || !pop) return;

  function setOpen(open) {
    pop.hidden = !open;
    btn.setAttribute("aria-expanded", String(Boolean(open)));
    if (open) markAllAnnouncementsRead();
  }

  btn.addEventListener("click", e => {
    e.stopPropagation();
    const profPop = document.getElementById("profile-popover");
    if (profPop && !profPop.hidden) {
      profPop.hidden = true;
      document.getElementById("btn-profile-menu")?.setAttribute("aria-expanded", "false");
    }
    setOpen(pop.hidden);
  });

  markBtn?.addEventListener("click", e => {
    e.stopPropagation();
    markAllAnnouncementsRead();
  });

  document.addEventListener("click", e => {
    if (!pop.hidden && !wrap.contains(e.target)) setOpen(false);
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !pop.hidden) setOpen(false);
  });
})();

(function setupProfileDropdown() {
  const wrap = document.getElementById("profile-wrap");
  const btn = document.getElementById("btn-profile-menu");
  const pop = document.getElementById("profile-popover");
  const accBtn = document.getElementById("btn-prof-account");
  if (!wrap || !btn || !pop) return;

  function setOpen(open) {
    pop.hidden = !open;
    btn.setAttribute("aria-expanded", String(Boolean(open)));
  }

  btn.addEventListener("click", e => {
    e.stopPropagation();
    const notifPop = document.getElementById("notif-popover");
    if (notifPop && !notifPop.hidden) {
      notifPop.hidden = true;
      document.getElementById("btn-notif-bell")?.setAttribute("aria-expanded", "false");
    }
    setOpen(pop.hidden);
  });

  accBtn?.addEventListener("click", () => {
    setOpen(false);
    switchTab("account");
  });

  document.addEventListener("click", e => {
    if (!pop.hidden && !wrap.contains(e.target)) setOpen(false);
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !pop.hidden) setOpen(false);
  });
})();

loadOverview();
loadEntries();
loadOrders();
handlePaymentReturn();

let livePollInFlight = false;
async function refreshDashboardLive() {
  if (livePollInFlight || document.visibilityState !== "visible") return;
  livePollInFlight = true;
  try {
    await loadOverview();
    const entriesTab = document.getElementById("tab-entries");
    if (entriesTab && !entriesTab.hidden) {
      const searchVal = document.getElementById("entry-search")?.value || "";
      await loadEntries(searchVal);
    }
  } finally {
    livePollInFlight = false;
  }
}

setInterval(refreshDashboardLive, 30000);
window.addEventListener("focus", refreshDashboardLive);
let downloadMetaLoaded = false;
async function loadDownloadMeta() {
  if (!isDownloadAllowed) return;
  if (downloadMetaLoaded) return;
  downloadMetaLoaded = true;
  try {
    const [apkRes, deskRes] = await Promise.allSettled([
      fetch("https://github.com/oziepuskesmas/encosiap/releases/latest/download/apk-latest.json", { cache: "no-store" }),
      fetch("https://github.com/oziepuskesmas/encosiap/releases/latest/download/desktop-latest.json", { cache: "no-store" })
    ]);
    if (apkRes.status === "fulfilled" && apkRes.value.ok) {
      const apk = await apkRes.value.json();
      const verEl = document.getElementById("dl-apk-ver");
      const linkEl = document.getElementById("dl-apk-link");
      if (verEl && apk?.versionName) verEl.textContent = `v${apk.versionName}`;
      if (linkEl && apk?.apkUrl) {
        linkEl.dataset.resolvedHref = apk.apkUrl;
        if (isDownloadAllowed) linkEl.href = apk.apkUrl;
      }
    }
    if (deskRes.status === "fulfilled" && deskRes.value.ok) {
      const desk = await deskRes.value.json();
      const verEl = document.getElementById("dl-desktop-ver");
      const linkEl = document.getElementById("dl-desktop-link");
      if (verEl && desk?.version) verEl.textContent = `v${desk.version}`;
      if (linkEl && desk?.exeUrl) {
        linkEl.dataset.resolvedHref = desk.exeUrl;
        if (isDownloadAllowed) linkEl.href = desk.exeUrl;
      }
    }
  } catch (_) {}
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshDashboardLive();
});

/* ── Floating Live Chat Widget (User Login <-> Telegram Admin) ─────────── */
(function setupLiveChat() {
  const fab = document.getElementById("btn-chat-toggle");
  const widget = document.getElementById("chat-widget");
  const closeBtn = document.getElementById("btn-chat-close");
  const listEl = document.getElementById("chat-messages");
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const sendBtn = document.getElementById("btn-chat-send");
  if (!fab || !widget || !listEl || !form || !input) return;

  const iconOpen = fab.querySelector(".chat-fab-icon-open");
  const iconClose = fab.querySelector(".chat-fab-icon-close");
  let pollTimer = null;
  let lastCount = -1;

  function renderMessages(rows = []) {
    if (!rows.length) {
      listEl.innerHTML = `<div class="chat-empty">Halo! Ada yang bisa kami bantu? Pesan Anda langsung diteruskan ke grup admin kami.</div>`;
      return;
    }
    const shouldScroll = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 90 || rows.length !== lastCount;
    lastCount = rows.length;
    listEl.innerHTML = rows.map(m => {
      const isAdmin = String(m.sender_role || "").toUpperCase() === "ADMIN";
      const timeStr = m.created_at
        ? new Date(m.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })
        : "";
      return `
        <div class="chat-bubble-row ${isAdmin ? "is-admin" : "is-user"}">
          <div class="chat-bubble ${isAdmin ? "chat-bubble--admin" : "chat-bubble--user"}">
            ${isAdmin ? `<div class="chat-bubble-sender">Admin</div>` : ""}
            <div class="chat-bubble-text">${escHtml(m.message || "").replace(/\n/g, "<br/>")}</div>
            <div class="chat-bubble-time">${escHtml(timeStr)}</div>
          </div>
        </div>
      `;
    }).join("");
    if (shouldScroll) listEl.scrollTop = listEl.scrollHeight;
  }

  async function fetchChatMessages() {
    try {
      const { ok, data } = await apiFetch("/api/saas/chat/messages");
      if (ok && data?.success) renderMessages(data.data || []);
    } catch (_) {}
  }

  function setOpen(open) {
    widget.hidden = !open;
    fab.classList.toggle("is-open", open);
    if (iconOpen) iconOpen.hidden = open;
    if (iconClose) iconClose.hidden = !open;
    if (open) {
      fetchChatMessages();
      input.focus();
      if (!pollTimer) pollTimer = setInterval(() => {
        if (!widget.hidden && document.visibilityState === "visible") fetchChatMessages();
      }, 5000);
    } else if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  fab.addEventListener("click", () => setOpen(widget.hidden));
  closeBtn?.addEventListener("click", () => setOpen(false));
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener("submit", async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    if (sendBtn) sendBtn.disabled = true;
    try {
      const { ok, data } = await apiFetch("/api/saas/chat/send", {
        method: "POST",
        body: JSON.stringify({ message: text })
      });
      if (ok && data?.success) {
        input.value = "";
        await fetchChatMessages();
      } else {
        window.notifyError?.("Gagal Mengirim", data?.error || "Pesan tidak dapat dikirim.");
      }
    } finally {
      if (sendBtn) sendBtn.disabled = false;
      input.focus();
    }
  });
})();
