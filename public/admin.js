const token = localStorage.getItem("enco_saas_token");
if (!token) {
  location.replace("/");
} else {
  try {
    const _u = JSON.parse(localStorage.getItem("enco_saas_user") || "null");
    if (!_u || String(_u.role || "").toUpperCase() !== "SUPERADMIN") {
      location.replace("/dashboard");
    }
  } catch (_) {
    location.replace("/");
  }
}

const ADMIN_TAB_TITLES = {
  tenants: "ENCO · Puskesmas & Paket",
  entries: "ENCO · Hasil Entrian ASIK",
  orders: "Global · Persetujuan Order (ENCO & ENOK)",
  revenue: "Global · Laporan Pendapatan (ENCO & ENOK)",
  bans: "Global · Blokir & Ban (ENCO & ENOK)",
  redeem: "Global · Kode Redeem (ENCO & ENOK)",
  announce: "Global · Pengumuman (ENCO & ENOK)",
  enok: "ENOK · Kontrol & Pantau Imunisasi",
  access: "Global · Kontrol Akses Pendaftaran & Login",
  accounts: "Global · Manajemen Akun (Global, ENCO & ENOK)"
};

function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtDateTime(isoStr) {
  if (!isoStr) return "-";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "-";
  const p = n => String(n).padStart(2, "0");
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

(function fillAdminProfileCard() {
  try {
    const raw = localStorage.getItem("enco_saas_user");
    const u = raw ? JSON.parse(raw) : null;
    if (u) {
      const nameEl = document.getElementById("sb-admin-name");
      const metaEl = document.getElementById("sb-admin-email");
      if (nameEl) nameEl.textContent = u.full_name || "Superadmin ENCO";
      if (metaEl) metaEl.textContent = `${u.email || "-"} · ${u.role || "SUPERADMIN"}`;
    }
  } catch (_) {}
})();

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
  if (res.status === 401 || res.status === 403) {
    if (res.status === 401) location.replace("/");
    else location.replace("/dashboard");
    throw new Error(data.error || "Akses ditolak");
  }
  return { ok: res.ok, data };
}

function switchAdminTab(target) {
  document.querySelectorAll(".tab-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.tab === target);
  });
  ["tenants", "entries", "orders", "revenue", "bans", "redeem", "announce", "enok", "access", "accounts"].forEach(t => {
    const el = document.getElementById(`tab-${t}`);
    if (el) el.hidden = t !== target;
  });
  const encoKpi = document.getElementById("enco-kpi-strip");
  if (encoKpi) encoKpi.hidden = (target === "enok" || target === "access" || target === "accounts" || target === "entries" || target === "orders" || target === "bans" || target === "redeem");
  document.getElementById("eco-card-enco")?.classList.toggle("is-active", target !== "enok" && target !== "access");
  document.getElementById("eco-card-enok")?.classList.toggle("is-active", target === "enok");
  document.getElementById("eco-card-access")?.classList.toggle("is-active", target === "access");
  const hdrTitle = document.getElementById("hdr-admin-section");
  if (hdrTitle) hdrTitle.textContent = ADMIN_TAB_TITLES[target] || "Tokozie Admin";
}

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    switchAdminTab(target);
    if (target === "entries") loadAdminEntries();
    if (target === "orders") { loadOrders(); loadGlobalEnokOrders(); }
    if (target === "revenue") { loadRevenue(); loadGlobalEnokRevenue(); loadWithdrawals(); loadIpaymuBalance({ silent: true }); }
    if (target === "bans") loadBans();
    if (target === "redeem") { loadRedeemCodes(); loadGlobalRedeemScopes(); }
    if (target === "announce") loadAnnouncements();
    if (target === "enok") loadEnokAdmin();
    if (target === "access") loadAccessControls();
    if (target === "accounts") loadGlobalAccounts();
  });
});

async function loadEnokAdmin() {
  const [ovRes, uRes] = await Promise.all([
    apiFetch("/api/enok/admin/overview"),
    apiFetch("/api/enok/admin/users?q=" + encodeURIComponent((document.getElementById("enok-adm-user-q")?.value || "").trim()))
  ]);
  if (ovRes.ok && ovRes.data?.overview) {
    const ov = ovRes.data.overview;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v ?? 0); };
    set("enok-adm-users", ov.totalUsers);
    set("enok-adm-users-sub", `${ov.activeUsers} aktif · ${ov.suspendedUsers} nonaktif`);
    set("enok-adm-entries", ov.totalEntries);
    set("enok-adm-entries-sub", `${ov.successEntries} berhasil`);
    set("enok-adm-today", ov.todayEntries);
    set("enok-adm-failed-sub", `${ov.failedEntries} gagal`);
    set("enok-adm-devices", ov.activeDevices);
    const navCnt = document.getElementById("nav-enok-count");
    if (navCnt) {
      navCnt.textContent = String(ov.totalUsers || 0);
      navCnt.hidden = !ov.totalUsers;
    }
    const ecoSub = document.getElementById("eco-enok-sub");
    if (ecoSub) {
      ecoSub.textContent = `${ov.totalUsers || 0} akun · ${ov.totalEntries || 0} rekam data`;
    }
  }
  const tbody = document.getElementById("enok-adm-users-tbody");
  if (!tbody) return;
  const users = uRes.data?.users || [];
  if (!users.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Belum ada akun ENOK terdaftar.</td></tr>`;
    return;
  }
  tbody.innerHTML = users.map(u => {
    const expStr = u.expiresAt ? new Date(u.expiresAt).toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" }) : "Unlimited";
    const statusCls = u.status === "ACTIVE" ? "badge-pro" : (u.status === "SUSPENDED" ? "badge-err" : "badge-warn");
    const toggleTarget = u.status === "SUSPENDED" ? "ACTIVE" : "SUSPENDED";
    const toggleLabel = u.status === "SUSPENDED" ? "Aktifkan" : "Nonaktifkan";
    return `
      <tr>
        <td>
          <strong>${esc(u.institutionName || u.fullName || u.username)}</strong>
          <div style="font-size:11.5px;color:var(--p-muted);">${esc(u.accountType)} · ${esc(u.role)}</div>
        </td>
        <td>
          <div><code>${esc(u.username)}</code></div>
          <div style="font-size:11.5px;color:var(--p-muted);">${esc(u.email)}</div>
        </td>
        <td>
          <div><strong>${esc(u.planLabel)}</strong></div>
          <div style="font-size:11.5px;color:var(--p-muted);">s/d ${esc(expStr)}</div>
        </td>
        <td>
          <div style="font-size:12px;">${u.totalEntries} entry (${u.successEntries} ok)</div>
          <div style="font-size:11px;color:var(--p-muted);">${u.activeDevices} perangkat aktif</div>
        </td>
        <td><span class="badge ${statusCls}">${esc(u.status)}</span></td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary btn-sm" data-enok-add30="${u.id}">+30 Hr</button>
            <button type="button" class="btn btn-secondary btn-sm" data-enok-toggle="${u.id}" data-next-status="${toggleTarget}">${toggleLabel}</button>
            <button type="button" class="btn btn-danger btn-sm" data-enok-del="${u.id}">Hapus</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll("[data-enok-add30]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-enok-add30");
      await apiFetch(`/api/enok/admin/users/${id}/update`, {
        method: "POST",
        body: JSON.stringify({ addDays: 30, status: "ACTIVE" })
      });
      loadEnokAdmin();
    });
  });
  tbody.querySelectorAll("[data-enok-toggle]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-enok-toggle");
      const nextStatus = btn.getAttribute("data-next-status");
      await apiFetch(`/api/enok/admin/users/${id}/update`, {
        method: "POST",
        body: JSON.stringify({ status: nextStatus })
      });
      loadEnokAdmin();
    });
  });
  tbody.querySelectorAll("[data-enok-del]").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm("Hapus akun ENOK ini beserta seluruh rekam datanya?")) return;
      const id = btn.getAttribute("data-enok-del");
      await apiFetch(`/api/enok/admin/users/${id}`, { method: "DELETE" });
      loadEnokAdmin();
    });
  });
}

async function loadEnokAdminEntries() {
  const status = document.getElementById("enok-adm-entry-status")?.value || "";
  const q = (document.getElementById("enok-adm-entry-q")?.value || "").trim();
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (q) params.set("q", q);
  const { ok, data } = await apiFetch("/api/enok/admin/entries?" + params.toString());
  const tbody = document.getElementById("enok-adm-entries-tbody");
  if (!tbody) return;
  const rows = (ok && data?.entries) ? data.entries : [];
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Belum ada rekam entry ENOK.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const bCls = r.status === "SUCCESS" ? "badge-pro" : (r.status === "FAILED" ? "badge-err" : "badge-warn");
    return `
      <tr>
        <td style="white-space:nowrap;">${esc(r.entryDate)}</td>
        <td><strong>${esc(r.accountLabel)}</strong><div style="font-size:11px;color:var(--p-muted);">@${esc(r.username)}</div></td>
        <td><strong>${esc(r.patientName)}</strong><div style="font-size:11px;color:var(--p-muted);">${esc(r.nik || "-")}</div></td>
        <td>${esc(r.posName || "-")}</td>
        <td>${esc(r.vaccineName || "-")}<div style="font-size:11px;color:var(--p-muted);">Batch: ${esc(r.batchNo || "-")}</div></td>
        <td><span class="badge ${bCls}">${esc(r.status)}</span></td>
      </tr>
    `;
  }).join("");
}

document.getElementById("btn-enok-admin-refresh")?.addEventListener("click", () => {
  loadEnokAdmin();
  if (!document.getElementById("enok-sub-entries")?.hidden) loadEnokAdminEntries();
});
document.getElementById("btn-enok-sub-users")?.addEventListener("click", () => {
  document.getElementById("enok-sub-users").hidden = false;
  document.getElementById("enok-sub-entries").hidden = true;
  document.getElementById("btn-enok-sub-users").className = "btn btn-primary btn-sm enok-btn-emerald";
  document.getElementById("btn-enok-sub-entries").className = "btn btn-secondary btn-sm";
  loadEnokAdmin();
});
document.getElementById("btn-enok-sub-entries")?.addEventListener("click", () => {
  document.getElementById("enok-sub-users").hidden = true;
  document.getElementById("enok-sub-entries").hidden = false;
  document.getElementById("btn-enok-sub-users").className = "btn btn-secondary btn-sm";
  document.getElementById("btn-enok-sub-entries").className = "btn btn-primary btn-sm enok-btn-emerald";
  loadEnokAdminEntries();
});
document.getElementById("enok-adm-user-q")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadEnokAdmin();
});
document.getElementById("btn-enok-adm-entry-filter")?.addEventListener("click", loadEnokAdminEntries);

function updateAccessPill(id, isOpen) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = isOpen ? "BUKA" : "TUTUP";
  el.className = isOpen ? "access-pill-open" : "access-pill-closed";
}

function showAccessToast(msg, isErr = false) {
  const el = document.getElementById("access-toast");
  if (!el) return;
  el.textContent = msg;
  el.className = "alert " + (isErr ? "alert-err" : "alert-ok");
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 3500);
}

function applyAccessControlsToUI(controls) {
  if (!controls) return;
  const enco = controls.enco || {};
  const enok = controls.enok || {};
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.checked = v !== false; };
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v || ""); };

  setVal("chk-enco-reg", enco.allowRegister);
  setVal("chk-enco-login", enco.allowLogin);
  setTxt("msg-enco-notice", enco.noticeMessage);
  updateAccessPill("lbl-enco-reg", enco.allowRegister !== false);
  updateAccessPill("lbl-enco-login", enco.allowLogin !== false);

  setVal("chk-enok-reg", enok.allowRegister);
  setVal("chk-enok-login", enok.allowLogin);
  setTxt("msg-enok-notice", enok.noticeMessage);
  updateAccessPill("lbl-enok-reg", enok.allowRegister !== false);
  updateAccessPill("lbl-enok-login", enok.allowLogin !== false);

  const sub = document.getElementById("eco-access-sub");
  if (sub) {
    const closed = [
      enco.allowRegister === false ? "Daftar ENCO" : "",
      enco.allowLogin === false ? "Login ENCO" : "",
      enok.allowRegister === false ? "Daftar ENOK" : "",
      enok.allowLogin === false ? "Login ENOK" : ""
    ].filter(Boolean);
    sub.textContent = closed.length ? `Ditutup: ${closed.join(", ")}` : "Semua Pendaftaran & Login Dibuka";
  }
}

async function loadAccessControls() {
  const { ok, data } = await apiFetch("/api/enok/admin/access-controls");
  if (ok && data?.controls) {
    applyAccessControlsToUI(data.controls);
  }
}

async function saveAccessControl(appKey) {
  const payload = {
    appKey,
    allowRegister: Boolean(document.getElementById(`chk-${appKey}-reg`)?.checked),
    allowLogin: Boolean(document.getElementById(`chk-${appKey}-login`)?.checked),
    noticeMessage: (document.getElementById(`msg-${appKey}-notice`)?.value || "").trim()
  };
  const { ok, data } = await apiFetch("/api/enok/admin/access-controls", {
    method: "POST",
    body: JSON.stringify(payload)
  });
  if (ok && data?.controls) {
    applyAccessControlsToUI(data.controls);
    showAccessToast(`Pengaturan akses ${appKey.toUpperCase()} berhasil disimpan.`);
  } else {
    showAccessToast(data?.error || "Gagal menyimpan pengaturan akses.", true);
  }
}

["enco-reg", "enco-login", "enok-reg", "enok-login"].forEach(key => {
  document.getElementById(`chk-${key}`)?.addEventListener("change", (e) => {
    updateAccessPill(`lbl-${key}`, Boolean(e.target.checked));
  });
});
document.getElementById("btn-save-access-enco")?.addEventListener("click", () => saveAccessControl("enco"));
document.getElementById("btn-save-access-enok")?.addEventListener("click", () => saveAccessControl("enok"));
document.getElementById("btn-access-refresh")?.addEventListener("click", () => loadAccessControls());

document.getElementById("eco-card-enco")?.addEventListener("click", () => {
  switchAdminTab("accounts");
  const sc = document.getElementById("gacc-scope");
  if (sc) sc.value = "ENCO";
  loadGlobalAccounts();
});
document.getElementById("eco-card-enok")?.addEventListener("click", () => {
  switchAdminTab("enok");
  loadEnokAdmin();
});
document.getElementById("eco-card-access")?.addEventListener("click", () => {
  switchAdminTab("access");
  loadAccessControls();
});
// Profile popover (collapse sidebar sudah ditangani otomatis oleh panel-ui.js; hindari double-toggle!)
const _admProfBtn = document.getElementById("btn-admin-profile-menu");
const _admProfPop = document.getElementById("admin-profile-popover");
_admProfBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (_admProfPop) _admProfPop.hidden = !_admProfPop.hidden;
});
document.addEventListener("click", (e) => {
  if (_admProfPop && !_admProfPop.hidden && !document.getElementById("admin-profile-wrap")?.contains(e.target)) {
    _admProfPop.hidden = true;
  }
});

// ---- Global Multi-App Sync Handlers (ENCO + ENOK) ----
async function loadGlobalEnokOrders() {
  const tbody = document.getElementById("global-enok-orders-tbody");
  if (!tbody) return;
  try {
    const { ok, data } = await apiFetch("/api/enok/admin/global/orders");
    const rows = (ok && data?.orders) ? data.orders : [];
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Belum ada order ENOK masuk.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map(o => {
      const rp = "Rp " + Number(o.amount || 0).toLocaleString("id-ID");
      const cls = o.status === "PAID" ? "badge-pro" : (o.status === "PENDING" ? "badge-warn" : "badge-err");
      const acts = o.status === "PENDING"
        ? `<div style="display:flex;gap:6px;"><button type="button" class="btn btn-primary btn-sm enok-btn-emerald" data-ge-app="${esc(o.id)}">Setujui</button><button type="button" class="btn btn-danger btn-sm" data-ge-rej="${esc(o.id)}">Tolak</button></div>`
        : "-";
      return `<tr><td><code>${esc(o.id)}</code></td><td><strong>${esc(o.accountLabel)}</strong><div style="font-size:11px;color:var(--p-muted);">${esc(o.email)}</div></td><td>${esc(o.planLabel)} (${o.durationDays} hr)</td><td>${rp}</td><td><span class="badge ${cls}">${esc(o.status)}</span></td><td>${acts}</td></tr>`;
    }).join("");
    tbody.querySelectorAll("[data-ge-app]").forEach(b => b.addEventListener("click", async () => {
      await apiFetch(`/api/enok/admin/global/orders/${encodeURIComponent(b.dataset.geApp)}/approve`, { method: "POST" });
      loadGlobalEnokOrders(); loadGlobalEnokRevenue();
    }));
    tbody.querySelectorAll("[data-ge-rej]").forEach(b => b.addEventListener("click", async () => {
      await apiFetch(`/api/enok/admin/global/orders/${encodeURIComponent(b.dataset.geRej)}/reject`, { method: "POST" });
      loadGlobalEnokOrders();
    }));
  } catch (_) {}
}

let lastEnokRevenueTotal = 0;
let lastWithdrawDeducted = 0;
function updateCombinedRevenueBanner() {
  const el = document.getElementById("global-combined-rev-total");
  const encoTxt = document.getElementById("rev-total-all")?.textContent || "0";
  const encoNum = Number(String(encoTxt).replace(/[^\d]/g, "")) || 0;
  const combined = encoNum + lastEnokRevenueTotal;
  if (el) el.textContent = "Rp " + combined.toLocaleString("id-ID");
  const remEl = document.getElementById("wd-remaining-est");
  if (remEl) {
    const rem = combined - lastWithdrawDeducted;
    remEl.textContent = (rem < 0 ? "-Rp " : "Rp ") + Math.abs(rem).toLocaleString("id-ID");
  }
}

async function loadGlobalEnokRevenue() {
  try {
    const { ok, data } = await apiFetch("/api/enok/admin/global/revenue");
    if (!ok || !data?.revenue) return;
    lastEnokRevenueTotal = Number(data.revenue.totalAmount || 0);
    const sub = document.getElementById("global-enok-rev-sub");
    const tot = document.getElementById("global-enok-rev-total");
    if (sub) sub.textContent = `${data.revenue.paidCount || 0} transaksi lunas ENOK`;
    if (tot) tot.textContent = "Rp " + lastEnokRevenueTotal.toLocaleString("id-ID");
    updateCombinedRevenueBanner();
  } catch (_) {}
}

async function loadGlobalRedeemScopes() {
  const wrap = document.getElementById("global-redeem-scope-list");
  if (!wrap) return;
  try {
    const { ok, data } = await apiFetch("/api/enok/admin/global/redeem");
    const codes = (ok && data?.codes) ? data.codes : [];
    if (!codes.length) {
      wrap.textContent = "Belum ada kode redeem.";
      return;
    }
    wrap.innerHTML = codes.map(c => {
      const sc = String(c.app_scope || "ENCO").toUpperCase();
      return `<div style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:10px;background:rgba(0,0,0,0.22);border:1px solid var(--p-border);">
        <code style="font-weight:700;color:#ecfdf5;">${esc(c.code)}</code>
        <select class="select" style="width:92px;padding:3px 6px;font-size:11px;min-height:26px;" data-rc-scope="${esc(c.id)}">
          <option value="ENCO" ${sc === "ENCO" ? "selected" : ""}>ENCO</option>
          <option value="ENOK" ${sc === "ENOK" ? "selected" : ""}>ENOK</option>
          <option value="ALL" ${sc === "ALL" ? "selected" : ""}>ALL</option>
        </select>
      </div>`;
    }).join("");
    wrap.querySelectorAll("[data-rc-scope]").forEach(sel => sel.addEventListener("change", async () => {
      await apiFetch("/api/enok/admin/global/redeem/scope", {
        method: "POST",
        body: JSON.stringify({ id: sel.dataset.rcScope, appScope: sel.value })
      });
    }));
  } catch (_) {}
}

document.getElementById("btn-global-orders-refresh")?.addEventListener("click", () => { loadOrders(); loadGlobalEnokOrders(); });
document.getElementById("btn-open-ban-modal")?.addEventListener("click", () => { const m = document.getElementById("ban-modal"); if (m) m.hidden = false; });
document.getElementById("btn-ban-modal-close")?.addEventListener("click", () => { const m = document.getElementById("ban-modal"); if (m) m.hidden = true; });
document.getElementById("btn-ban-modal-cancel")?.addEventListener("click", () => { const m = document.getElementById("ban-modal"); if (m) m.hidden = true; });
document.querySelectorAll("[data-rdm-subtab]").forEach(btn => {
  btn.addEventListener("click", () => {
    const key = btn.dataset.rdmSubtab;
    document.querySelectorAll("[data-rdm-subtab]").forEach(b => {
      const active = b.dataset.rdmSubtab === key;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
    });
    ["codes", "claims", "scopes"].forEach(k => {
      const pane = document.getElementById(`rdm-pane-${k}`);
      if (pane) pane.hidden = (k !== key);
    });
  });
});
document.getElementById("btn-global-redeem-refresh")?.addEventListener("click", loadGlobalRedeemScopes);

document.getElementById("global-ban-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("gb-msg");
  const { ok, data } = await apiFetch("/api/enok/admin/global/bans", {
    method: "POST",
    body: JSON.stringify({
      appScope: document.getElementById("gb-scope")?.value || "ALL",
      banType: document.getElementById("gb-type")?.value || "ACCOUNT",
      banValue: document.getElementById("gb-value")?.value.trim() || "",
      reason: document.getElementById("gb-reason")?.value.trim() || ""
    })
  });
  if (msg) { msg.textContent = ok ? (data?.message || "Blokir disimpan.") : (data?.error || "Gagal menyimpan."); msg.hidden = false; }
  if (ok) { e.target.reset(); if (typeof loadBans === "function") loadBans(); }
});

document.getElementById("global-ann-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("ga-msg");
  const { ok, data } = await apiFetch("/api/enok/admin/global/announcements", {
    method: "POST",
    body: JSON.stringify({
      appScope: document.getElementById("ga-scope")?.value || "ALL",
      title: document.getElementById("ga-title")?.value.trim() || "",
      message: document.getElementById("ga-message")?.value.trim() || ""
    })
  });
  if (msg) { msg.textContent = ok ? (data?.message || "Pengumuman dipublikasikan.") : (data?.error || "Gagal mempublikasikan."); msg.hidden = false; }
  if (ok) { e.target.reset(); if (typeof loadAnnouncements === "function") loadAnnouncements(); }
});

// ---- Global Account Management (Global + ENCO + ENOK) ----
let gaccStatusFilter = "ALL";
let gaccCache = [];

function showGaccToast(msg, isErr = false) {
  const el = document.getElementById("gacc-toast");
  if (!el) return;
  el.textContent = msg;
  el.className = "alert " + (isErr ? "alert-err" : "alert-ok");
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 3500);
}

function renderGlobalAccountsTable() {
  const tbody = document.getElementById("gacc-tbody");
  if (!tbody) return;
  const rows = gaccCache.filter(a => {
    if (gaccStatusFilter === "ONLINE") return Boolean(a.isOnline);
    if (gaccStatusFilter === "ACTIVE") return a.status === "ACTIVE";
    if (gaccStatusFilter === "EXPIRED") return a.status === "EXPIRED";
    if (gaccStatusFilter === "SUSPENDED") return a.status === "SUSPENDED";
    return true;
  });
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">Tidak ada akun yang cocok dengan filter saat ini.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map(a => {
    const appBadge = a.appScope === "GLOBAL"
      ? `<span class="badge" style="background:rgba(139,92,246,0.18);border:1px solid rgba(167,139,250,0.45);color:#c4b5fd;">GLOBAL</span>`
      : (a.appScope === "ENOK"
        ? `<span class="badge" style="background:rgba(16,185,129,0.16);border:1px solid rgba(52,211,153,0.42);color:#34d399;">ENOK</span>`
        : `<span class="badge badge-plus">ENCO</span>`);
    const stCls = a.status === "ACTIVE" ? "badge-pro" : (a.status === "SUSPENDED" ? "badge-banned" : "badge-warn");
    const toggleTarget = a.status === "SUSPENDED" ? "ACTIVE" : "SUSPENDED";
    const toggleLabel = a.status === "SUSPENDED" ? "Aktifkan" : "Suspend";
    const expStr = a.expiresAt ? new Date(a.expiresAt).toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" }) : "∞";
    const ident = [a.email, a.username ? `@${a.username}` : ""].filter(Boolean).join(" · ");
    const onlinePill = `<span class="online-badge ${a.isOnline ? "is-online" : "is-offline"}"><span class="online-dot"></span>${a.isOnline ? "ONLINE" : "Offline"}</span>`;
    const lastHint = a.lastDeviceName || a.lastIp
      ? `<div style="font-size:11px;color:var(--p-muted);margin-top:3px;">${esc(a.lastDeviceName || "-")} · ${esc(a.lastIp || "-")}</div>`
      : "";
    const detailBtn = a.source === "ENCO_USERS" && a.tenantId
      ? `<button type="button" class="btn btn-secondary btn-sm" data-gacc-detail="${esc(a.tenantId)}">Detail</button>`
      : `<button type="button" class="btn btn-secondary btn-sm" data-gacc-enok-go="1">Detail</button>`;
    const deleteBtn = a.role === "SUPERADMIN"
      ? ""
      : `<button type="button" class="btn btn-danger btn-sm" data-gacc-del="${esc(a.id)}" data-gacc-src="${esc(a.source)}" data-gacc-tid="${esc(a.tenantId)}" data-gacc-name="${esc(a.displayName)}">Hapus</button>`;
    return `
      <tr>
        <td>${appBadge}</td>
        <td>
          <div style="font-weight:700;color:var(--p-text);">${esc(a.displayName)}</div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px;">
            ${a.faskesCode ? `<span class="mono" style="font-size:11px;color:var(--p-muted);">${esc(a.faskesCode)}</span>` : ""}
            ${onlinePill}
          </div>
          ${lastHint}
        </td>
        <td><span style="font-size:12.5px;">${esc(ident || "-")}</span></td>
        <td>
          <select class="select" style="width:130px;padding:4px 8px;font-size:11.5px;min-height:28px;" data-gacc-role="${esc(a.id)}" data-gacc-src="${esc(a.source)}">
            <option value="SUPERADMIN" ${a.role === "SUPERADMIN" ? "selected" : ""}>SUPERADMIN</option>
            <option value="ENCO" ${a.role === "ENCO" ? "selected" : ""}>ENCO</option>
            <option value="ENOK" ${a.role === "ENOK" ? "selected" : ""}>ENOK</option>
          </select>
        </td>
        <td>
          <span class="badge ${stCls}">${esc(a.status)}</span>
          <div style="font-size:11px;color:var(--p-muted);margin-top:3px;">${esc(a.planLabel)} · s/d ${esc(expStr)}</div>
        </td>
        <td>
          <div style="font-size:12px;">${a.activeDevices || 0} perangkat</div>
          <div style="font-size:11px;color:var(--p-muted);">${a.totalEntries || 0} entry</div>
        </td>
        <td style="text-align:right;">
          <div style="display:flex;gap:5px;justify-content:flex-end;flex-wrap:wrap;">
            ${detailBtn}
            <button type="button" class="btn btn-secondary btn-sm" data-gacc-ext="${esc(a.id)}" data-gacc-src="${esc(a.source)}" data-gacc-tid="${esc(a.tenantId)}">+30 Hr</button>
            <button type="button" class="btn btn-secondary btn-sm" data-gacc-pw="${esc(a.id)}" data-gacc-src="${esc(a.source)}" data-gacc-name="${esc(a.displayName)}">Reset PW</button>
            <button type="button" class="btn ${a.status === "SUSPENDED" ? "btn-primary enok-btn-emerald" : "btn-danger"} btn-sm" data-gacc-toggle="${esc(a.id)}" data-gacc-src="${esc(a.source)}" data-gacc-next="${toggleTarget}">${toggleLabel}</button>
            ${deleteBtn}
          </div>
        </td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll("[data-gacc-role]").forEach(sel => {
    sel.addEventListener("change", async () => {
      const res = await apiFetch("/api/enok/admin/global/accounts/role", {
        method: "POST",
        body: JSON.stringify({ source: sel.dataset.gaccSrc, id: sel.dataset.gaccRole, role: sel.value })
      });
      if (res.ok) { showGaccToast(res.data?.message || "Role diperbarui."); loadGlobalAccounts(); }
      else { showGaccToast(res.data?.error || "Gagal ubah role.", true); loadGlobalAccounts(); }
    });
  });

  tbody.querySelectorAll("[data-gacc-toggle]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const res = await apiFetch("/api/enok/admin/global/accounts/status", {
        method: "POST",
        body: JSON.stringify({ source: btn.dataset.gaccSrc, id: btn.dataset.gaccToggle, status: btn.dataset.gaccNext })
      });
      if (res.ok) { showGaccToast(res.data?.message || "Status diperbarui."); loadGlobalAccounts(); }
      else { showGaccToast(res.data?.error || "Gagal ubah status.", true); }
    });
  });

  tbody.querySelectorAll("[data-gacc-ext]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const res = await apiFetch("/api/enok/admin/global/accounts/extend", {
        method: "POST",
        body: JSON.stringify({ source: btn.dataset.gaccSrc, id: btn.dataset.gaccExt, tenantId: btn.dataset.gaccTid, days: 30 })
      });
      if (res.ok) { showGaccToast(res.data?.message || "Masa aktif +30 hari."); loadGlobalAccounts(); }
      else { showGaccToast(res.data?.error || "Gagal tambah masa aktif.", true); }
    });
  });

  tbody.querySelectorAll("[data-gacc-pw]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const newPassword = prompt(`Masukkan password baru untuk "${btn.dataset.gaccName}" (min. 6 karakter):`);
      if (newPassword === null) return;
      if (newPassword.length < 6) { showGaccToast("Password baru minimal 6 karakter.", true); return; }
      const res = await apiFetch("/api/enok/admin/global/accounts/reset-password", {
        method: "POST",
        body: JSON.stringify({ source: btn.dataset.gaccSrc, id: btn.dataset.gaccPw, newPassword })
      });
      if (res.ok) showGaccToast(res.data?.message || "Password berhasil direset.");
      else showGaccToast(res.data?.error || "Gagal reset password.", true);
    });
  });

  tbody.querySelectorAll("[data-gacc-detail]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (typeof window.openTenantDetail === "function") window.openTenantDetail(btn.dataset.gaccDetail);
    });
  });

  tbody.querySelectorAll("[data-gacc-enok-go]").forEach(btn => {
    btn.addEventListener("click", () => {
      switchAdminTab("enok");
      loadEnokAdmin();
    });
  });

  tbody.querySelectorAll("[data-gacc-del]").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm(`Hapus akun "${btn.dataset.gaccName}" secara permanen?`)) return;
      const qp = new URLSearchParams({ source: btn.dataset.gaccSrc, id: btn.dataset.gaccDel, tenantId: btn.dataset.gaccTid || "" });
      const res = await apiFetch("/api/enok/admin/global/accounts?" + qp.toString(), { method: "DELETE" });
      if (res.ok) { showGaccToast(res.data?.message || "Akun dihapus."); loadGlobalAccounts(); loadTenants?.(); }
      else { showGaccToast(res.data?.error || "Gagal menghapus akun.", true); }
    });
  });
}

async function loadGlobalAccounts() {
  const scope = document.getElementById("gacc-scope")?.value || "ALL";
  const q = (document.getElementById("gacc-q")?.value || "").trim();
  const params = new URLSearchParams();
  if (scope) params.set("scope", scope);
  if (q) params.set("q", q);

  const tbody = document.getElementById("gacc-tbody");
  let res;
  try {
    res = await apiFetch("/api/enok/admin/global/accounts?" + params.toString());
  } catch (err) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="empty-state">Gagal memuat akun: ${esc(err?.message || "Error")}</td></tr>`;
    return;
  }
  const { ok, data } = res;
  if (!ok || !data?.success) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="empty-state">Gagal memuat akun: ${esc(data?.error || "Respon tidak valid")}</td></tr>`;
    return;
  }

  const s = data.summary || {};
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v ?? 0); };
  set("gacc-total", s.total);
  set("gacc-global", s.global);
  set("gacc-enco", s.enco);
  set("gacc-enok", s.enok);
  const pillOn = document.getElementById("gacc-pill-online");
  if (pillOn) pillOn.textContent = `(${s.online || 0})`;
  const navCnt = document.getElementById("nav-accounts-count");
  if (navCnt) {
    navCnt.textContent = String(s.total || 0);
    navCnt.hidden = !s.total;
  }

  gaccCache = data.accounts || [];
  renderGlobalAccountsTable();
}

document.getElementById("btn-gacc-add")?.addEventListener("click", () => {
  document.getElementById("btn-add-tenant")?.click();
});
document.querySelectorAll("#gacc-status-pills .filter-pill").forEach(btn => {
  btn.addEventListener("click", () => {
    gaccStatusFilter = btn.dataset.gstatus || "ALL";
    document.querySelectorAll("#gacc-status-pills .filter-pill").forEach(b => b.classList.toggle("is-active", b === btn));
    renderGlobalAccountsTable();
  });
});
document.getElementById("btn-accounts-refresh")?.addEventListener("click", loadGlobalAccounts);
document.getElementById("btn-gacc-filter")?.addEventListener("click", loadGlobalAccounts);
document.getElementById("gacc-scope")?.addEventListener("change", loadGlobalAccounts);
document.getElementById("gacc-q")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadGlobalAccounts();
});

// Muat ringkasan ENOK & kontrol akses di latar belakang agar badge & kartu ekosistem langsung live
setTimeout(() => {
  switchAdminTab("accounts");
  loadEnokAdmin().catch(() => {});
  loadAccessControls().catch(() => {});
  loadGlobalEnokRevenue().catch(() => {});
  loadGlobalAccounts().catch(() => {});
}, 250);

document.getElementById("kpi-adm-online")?.addEventListener("click", () => {
  switchAdminTab("accounts");
  gaccStatusFilter = "ONLINE";
  document.querySelectorAll("#gacc-status-pills .filter-pill").forEach(b => {
    b.classList.toggle("is-active", b.dataset.gstatus === "ONLINE");
  });
  renderGlobalAccountsTable();
});

document.getElementById("kpi-adm-orders")?.addEventListener("click", () => {
  switchAdminTab("orders");
  loadOrders();
});

window.setupSessionGuard?.({ logoutBtnId: "btn-logout", idleTimeoutMs: 60 * 60 * 1000 });

async function loadOverview() {
  const { ok, data } = await apiFetch("/api/saas/admin/overview");
  if (!ok || !data.success) return false;
  const s = data.stats;
  document.getElementById("adm-tenants").textContent = s.totalTenants;
  document.getElementById("adm-paid").textContent = `${s.activeProCount} Aktif / ${s.expiredCount} Expired`;
  document.getElementById("adm-entries").textContent = `${s.todayEntries} / ${s.totalEntries}`;
  document.getElementById("adm-pending").textContent = s.pendingOrders;

  const navPending = document.getElementById("nav-pending-count");
  if (navPending) {
    navPending.textContent = s.pendingOrders;
    navPending.hidden = !s.pendingOrders;
    navPending.classList.toggle("is-alert", s.pendingOrders > 0);
  }
  return true;
}

let tenantsCache = [];
let tenantFilter = "ALL";
let tenantSearchQuery = "";
let activeDetailTenantId = null;
let activeDetailSubtab = "devices";

function syncAnnouncementTargetDropdown() {
  const sel = document.getElementById("ann-target-tenant");
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML =
    `<option value="">-- Pilih Akun / Puskesmas --</option>` +
    tenantsCache
      .map(t => `<option value="${esc(t.id)}">${esc(t.name)} (${esc(t.owner_email || "-")})</option>`)
      .join("");
  if (prev && tenantsCache.some(t => t.id === prev)) {
    sel.value = prev;
  }
}

function updateOnlineCounts() {
  const onlineCount = tenantsCache.filter(t => t.is_online).length;
  const kpiOnline = document.getElementById("adm-online");
  const pillCount = document.getElementById("pill-online-count");
  if (kpiOnline) kpiOnline.textContent = onlineCount;
  if (pillCount) pillCount.textContent = `(${onlineCount})`;
}

function renderTenantsTable() {
  const q = tenantSearchQuery.trim().toLowerCase();
  const filtered = tenantsCache.filter(t => {
    const isExpired = Boolean(t.expires_at && new Date(t.expires_at) <= new Date());
    const stLabel = t.status !== "ACTIVE" || t.is_account_banned ? "SUSPENDED" : isExpired ? "EXPIRED" : "ACTIVE";
    if (tenantFilter === "ONLINE") {
      if (!t.is_online) return false;
    } else if (tenantFilter !== "ALL" && stLabel !== tenantFilter) {
      return false;
    }
    if (q) {
      const hay = `${t.name || ""} ${t.faskes_code || ""} ${t.owner_email || ""} ${t.last_ip || ""} ${t.last_device_name || ""} ${t.last_hwid || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const tbody = document.getElementById("tenants-tbody");
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Tidak ada Puskesmas yang cocok dengan filter saat ini.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map(t => {
      const isExpired = Boolean(t.expires_at && new Date(t.expires_at) <= new Date());
      const isBanned = t.status !== "ACTIVE" || Boolean(t.is_account_banned);
      const isOnline = Boolean(t.is_online);
      const stLabel = isBanned ? "BANNED" : isExpired ? "EXPIRED" : "ACTIVE";
      const stCls = stLabel === "ACTIVE" ? "badge-pro" : stLabel === "EXPIRED" ? "badge-warn" : "badge-banned";
      const expStr = t.expires_at ? new Date(t.expires_at).toLocaleDateString("id-ID") : "∞ (Permanen)";
      const roleLabel = t.owner_role === "SUPERADMIN" ? "SUPERADMIN" : "CLIENT";
      const roleCls = roleLabel === "SUPERADMIN" ? "badge-pro" : "badge-plus";
      const isSuper = t.owner_role === "SUPERADMIN";
      const onlinePill = `<span class="online-badge ${isOnline ? "is-online" : "is-offline"}"><span class="online-dot"></span>${isOnline ? "ONLINE" : "Offline"}</span>`;
      const lastHint = t.last_device_name || t.last_ip
        ? `<div style="font-size:11px;color:var(--p-muted);margin-top:3px;" title="Login terakhir">${esc(t.last_device_name || "-")} · ${esc(t.last_ip || "-")}</div>`
        : "";

      return `
        <tr>
          <td>
            <div style="font-weight:700;color:var(--p-text);">${esc(t.name)}</div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px;">
              <span class="mono" style="font-size:11px;color:var(--p-muted);">${esc(t.faskes_code || "-")}</span>
              ${onlinePill}
            </div>
          </td>
          <td>
            <div style="font-size:13px;color:var(--p-text);">${esc(t.owner_email || "-")}</div>
            <span class="badge ${roleCls}" style="margin-top:4px;font-size:10px;">${roleLabel}</span>
          </td>
          <td>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="badge ${stCls}">${stLabel}</span>
            </div>
            <div style="font-size:11.5px;color:var(--p-muted);margin-top:4px;">Berlaku: ${expStr}</div>
          </td>
          <td>
            <div style="font-weight:700;color:var(--p-text);">${t.active_devices} / ${isSuper ? "∞" : t.max_devices}${Number(t.online_devices || 0) > 0 ? ` <span style="font-size:11px;color:var(--p-green);">(${t.online_devices} live)</span>` : ""}</div>
            ${lastHint}
          </td>
          <td>
            <div style="font-weight:700;color:var(--p-text);">${t.used_today} <span style="font-weight:500;color:var(--p-muted);font-size:11.5px;">hari ini</span></div>
            <div style="font-size:11.5px;color:var(--p-muted);margin-top:2px;">Total: ${t.total_entries}</div>
          </td>
          <td>
            <div class="action-row" style="justify-content:flex-end;">
              ${!isSuper && isOnline ? `<button class="btn btn-warning btn-sm" type="button" onclick="kickTenantDevices('${esc(t.id)}')" title="Putuskan paksa sesi aktif">Putuskan</button>` : ""}
              <button class="btn btn-primary btn-sm" type="button" onclick="openTenantDetail('${esc(t.id)}')">Kelola</button>
              <div class="kebab-menu">
                <button class="kebab-trigger" type="button" aria-haspopup="true" aria-expanded="false" aria-label="Menu aksi ${esc(t.name)}">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
                </button>
                <div class="kebab-dropdown" role="menu">
                  <div class="kebab-label">Tambah Masa Aktif</div>
                  <button class="kebab-item" type="button" onclick="addDays('${esc(t.id)}',1)"><span>+1 Hari</span><span class="mono" style="color:var(--p-muted);">PRO</span></button>
                  <button class="kebab-item" type="button" onclick="addDays('${esc(t.id)}',7)"><span>+7 Hari</span><span class="mono" style="color:var(--p-muted);">PRO</span></button>
                  <button class="kebab-item" type="button" onclick="addDays('${esc(t.id)}',30)"><span>+30 Hari</span><span class="mono" style="color:var(--p-green);">PRO</span></button>
                  <div class="kebab-divider"></div>
                  <button class="kebab-item" type="button" onclick="openEditTenant('${esc(t.id)}')">Edit Data Akun</button>
                  <button class="kebab-item" type="button" onclick="jumpToPersonalAnnouncement('${esc(t.id)}')">Kirim Pengumuman Personal</button>
                  ${!isSuper ? `<button class="kebab-item" type="button" onclick="kickTenantDevices('${esc(t.id)}')">Putuskan Semua Sesi</button>` : ""}
                  <button class="kebab-item ${isBanned ? "is-success" : "is-danger"}" type="button" onclick="toggleBanAccount('${esc(t.id)}', ${isBanned ? "true" : "false"})">${isBanned ? "Unban Akun" : "Ban Akun"}</button>
                  ${!isSuper ? `<div class="kebab-divider"></div><button class="kebab-item is-danger" type="button" onclick="deleteTenant('${esc(t.id)}')">Hapus Akun</button>` : ""}
                </div>
              </div>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function loadTenants() {
  const { ok, data } = await apiFetch("/api/saas/admin/tenants");
  if (!ok || !data.success) return;
  tenantsCache = data.data || [];
  updateOnlineCounts();
  renderTenantsTable();
  syncAnnouncementTargetDropdown();
}

document.getElementById("tenant-search")?.addEventListener("input", e => {
  tenantSearchQuery = e.target.value;
  renderTenantsTable();
});

document.querySelectorAll("#tenant-filter-pills .filter-pill").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#tenant-filter-pills .filter-pill").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    tenantFilter = btn.dataset.filter || "ALL";
    renderTenantsTable();
  });
});

document.getElementById("btn-refresh-admin")?.addEventListener("click", async () => {
  await Promise.all([loadOverview(), loadTenants(), loadAdminEntries(), loadOrders(), loadBans(), loadAnnouncements()]);
  if (activeDetailTenantId && !document.getElementById("modal-tenant-detail")?.hidden) {
    await refreshTenantDetail(activeDetailTenantId, { silent: true });
  }
  window.notifyToast?.("success", "Data diperbarui.");
});

/* ── Slide-Over Drawer: Detail Akun, History Login, & Ban/Unban ───────── */
const modalDetail = document.getElementById("modal-tenant-detail");
function openDetailModalShell() {
  modalDetail.hidden = false;
  requestAnimationFrame(() => requestAnimationFrame(() => modalDetail.classList.add("is-open")));
}
function closeDetailModal() {
  activeDetailTenantId = null;
  modalDetail.classList.remove("is-open");
  setTimeout(() => { if (!modalDetail.classList.contains("is-open")) modalDetail.hidden = true; }, 240);
}
document.getElementById("btn-close-detail-modal")?.addEventListener("click", closeDetailModal);
modalDetail?.addEventListener("click", e => {
  if (e.target === modalDetail) closeDetailModal();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && modalDetail && !modalDetail.hidden) closeDetailModal();
});

function renderClientTypeBadge(type) {
  const t = String(type || "EXTENSION").toUpperCase();
  const cls = t === "APK" ? "badge-apk" : t === "WEB" ? "badge-web" : "badge-ext";
  return `<span class="badge ${cls}" style="font-size:10px;">${esc(t)}</span>`;
}

window.switchDetailSubtab = subtab => {
  activeDetailSubtab = subtab;
  document.querySelectorAll("#td-subtabs .drawer-subtab").forEach(btn => {
    btn.classList.toggle("is-active", btn.dataset.subtab === subtab);
  });
  ["devices", "history", "bans", "announcements"].forEach(name => {
    const panel = document.getElementById(`td-pane-${name}`);
    if (panel) panel.hidden = name !== subtab;
  });
};

async function refreshTenantDetail(tenantId, { silent = false } = {}) {
  const bodyEl = document.getElementById("td-modal-body");
  const subEl = document.getElementById("td-modal-sub");
  const titleEl = document.getElementById("td-modal-title");
  if (!silent) {
    bodyEl.innerHTML = `<div class="empty-state">Memuat riwayat perangkat &amp; login...</div>`;
  }

  const { ok, data } = await apiFetch(`/api/saas/admin/tenants/${encodeURIComponent(tenantId)}/detail`);
  if (!ok || !data.success) {
    bodyEl.innerHTML = `<div class="alert alert-err">${esc(data.error || "Gagal memuat detail akun.")}</div>`;
    return;
  }

  const { tenant, owner, is_account_banned, is_online, devices = [], login_history = [], bans = [], announcements = [] } = data;
  titleEl.textContent = `Kelola · ${tenant.name}`;
  subEl.textContent = `${owner?.email || "-"} · Kode Faskes: ${tenant.faskes_code || "-"} · Role: ${owner?.role || "CLIENT"}`;

  const devicesHtml = devices.length
    ? devices.map(d => {
        const hasIp = d.ip_address && d.ip_address !== "-";
        const hasHw = Boolean(d.hwid);
        const stateLabel = d.is_online
          ? `<span style="font-size:11px;color:var(--p-green);font-weight:700;">● ONLINE</span>`
          : d.is_active
            ? `<span style="font-size:11px;color:var(--p-accent);font-weight:600;">● Aktif (Idle)</span>`
            : `<span style="font-size:11px;color:var(--p-muted);">○ Keluar${d.kicked_by ? ` (${esc(d.kicked_by)})` : ""}</span>`;
        return `
          <tr>
            <td><strong>${esc(d.device_name)}</strong> ${renderClientTypeBadge(d.client_type)}<br>${stateLabel}</td>
            <td><code>${esc(d.device_id)}</code>${hasHw ? `<br><span style="font-size:11px;color:var(--p-muted);">HWID: <code>${esc(d.hwid)}</code></span>` : ""}</td>
            <td><code>${esc(d.ip_address || "-")}</code>${d.ip_banned ? ` <span class="badge badge-banned" style="font-size:10px;">IP BANNED</span>` : ""}<br><span style="font-size:11px;color:var(--p-muted);">${esc(d.location || "-")}</span></td>
            <td>${fmtDateTime(d.last_seen_at)}</td>
            <td>
              <div class="action-row">
                ${hasIp ? `<button type="button" class="btn ${d.ip_banned ? "btn-success" : "btn-danger"} btn-sm" data-ban-action="${d.ip_banned ? "unban" : "ban"}" data-ban-type="IP" data-ban-value="${esc(d.ip_address)}" data-tenant-id="${esc(tenant.id)}">${d.ip_banned ? "Unban IP" : "Ban IP"}</button>` : ""}
                ${hasHw ? `<button type="button" class="btn ${d.hwid_banned ? "btn-success" : "btn-danger"} btn-sm" data-ban-action="${d.hwid_banned ? "unban" : "ban"}" data-ban-type="HWID" data-ban-value="${esc(d.hwid)}" data-tenant-id="${esc(tenant.id)}">${d.hwid_banned ? "Unban HWID" : "Ban HWID"}</button>` : ""}
                ${d.is_active ? `<button type="button" class="btn btn-warning btn-sm" data-kick-device="${esc(d.id)}">Keluarkan</button>` : ""}
              </div>
            </td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="5" class="empty-state">Belum ada perangkat APK / Extension terdaftar.</td></tr>`;

  const historyHtml = login_history.length
    ? login_history.map(h => {
        const hasIp = h.ip_address && h.ip_address !== "-";
        const hasHw = Boolean(h.hwid);
        return `
          <tr>
            <td>${fmtDateTime(h.created_at)}<br><span style="font-size:10.5px;color:var(--p-muted);">${esc(h.email || "-")}</span></td>
            <td><strong>${esc(h.device_name || "-")}</strong> ${renderClientTypeBadge(h.client_type)}</td>
            <td>${hasHw ? `<code>${esc(h.hwid)}</code>` : `<span style="color:var(--p-muted);">-</span>`}${h.hwid_banned ? ` <span class="badge badge-banned" style="font-size:10px;">BANNED</span>` : ""}</td>
            <td><code>${esc(h.ip_address || "-")}</code>${h.ip_banned ? ` <span class="badge badge-banned" style="font-size:10px;">BANNED</span>` : ""}<br><span style="font-size:11px;color:var(--p-muted);">${esc(h.location || "-")}</span></td>
            <td>
              <div class="action-row">
                ${hasIp ? `<button type="button" class="btn ${h.ip_banned ? "btn-success" : "btn-danger"} btn-sm" data-ban-action="${h.ip_banned ? "unban" : "ban"}" data-ban-type="IP" data-ban-value="${esc(h.ip_address)}" data-tenant-id="${esc(tenant.id)}">${h.ip_banned ? "Unban IP" : "Ban IP"}</button>` : ""}
                ${hasHw ? `<button type="button" class="btn ${h.hwid_banned ? "btn-success" : "btn-danger"} btn-sm" data-ban-action="${h.hwid_banned ? "unban" : "ban"}" data-ban-type="HWID" data-ban-value="${esc(h.hwid)}" data-tenant-id="${esc(tenant.id)}">${h.hwid_banned ? "Unban HWID" : "Ban HWID"}</button>` : ""}
              </div>
            </td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="5" class="empty-state">Belum ada riwayat login terekam untuk akun ini.</td></tr>`;

  const bansHtml = bans.length
    ? bans.map(b => `
        <tr>
          <td><span class="badge badge-banned">${esc(b.ban_type)}</span></td>
          <td><code>${esc(b.ban_value)}</code></td>
          <td><strong>${esc(b.reason || "-")}</strong><br><span style="font-size:11px;color:var(--p-muted);">Oleh: ${esc(b.created_by || "Super Admin")}</span></td>
          <td>${fmtDateTime(b.updated_at)}</td>
          <td><button type="button" class="btn btn-success btn-sm" data-unban-id="${esc(b.id)}">Unban</button></td>
        </tr>
      `).join("")
    : `<tr><td colspan="5" class="empty-state">Tidak ada blokir (Ban) aktif untuk akun, IP, maupun HWID terkait.</td></tr>`;

  const personalAnnHtml = announcements.length
    ? announcements.map(a => `
        <div class="section-subcard" style="padding:10px 12px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <span class="badge ${a.is_active ? "badge-pro" : "badge-free"}" style="font-size:10px;">${a.is_active ? "Aktif" : "Nonaktif"}</span>
            <strong style="margin-left:6px;">${esc(a.title)}:</strong> <span style="color:var(--p-text-soft);">${esc(a.message)}</span>
          </div>
          <button type="button" class="btn btn-danger btn-sm" onclick="deleteAnnouncement('${esc(a.id)}')">Hapus</button>
        </div>
      `).join("")
    : `<div class="empty-state">Belum ada pengumuman personal untuk akun ini.</div>`;

  bodyEl.innerHTML = `
    <div class="td-summary-bar">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span class="badge ${is_account_banned ? "badge-banned" : "badge-pro"}">${is_account_banned ? "AKUN BANNED" : "AKUN AKTIF"}</span>
        <span class="online-badge ${is_online ? "is-online" : "is-offline"}"><span class="online-dot"></span>${is_online ? "ONLINE" : "Offline"}</span>
        <span style="font-size:12.5px;color:var(--p-muted);">Maks. Device: <strong>${owner?.role === "SUPERADMIN" ? "∞ (Tanpa Batas)" : tenant.max_devices}</strong> · Berlaku: <strong>${tenant.expires_at ? new Date(tenant.expires_at).toLocaleDateString("id-ID") : "∞"}</strong></span>
      </div>
      <div class="action-row">
        ${owner?.role !== "SUPERADMIN" ? `<button type="button" class="btn btn-warning btn-sm" onclick="kickTenantDevices('${esc(tenant.id)}')">Putuskan Sesi</button>` : ""}
        <button type="button" class="btn ${is_account_banned ? "btn-success" : "btn-danger"} btn-sm" onclick="toggleBanAccount('${esc(tenant.id)}', ${is_account_banned ? "true" : "false"})">${is_account_banned ? "Unban Akun" : "Ban Akun"}</button>
      </div>
    </div>

    <div class="drawer-subtabs" id="td-subtabs">
      <button type="button" class="drawer-subtab ${activeDetailSubtab === "devices" ? "is-active" : ""}" data-subtab="devices" onclick="switchDetailSubtab('devices')">Perangkat (${devices.length})</button>
      <button type="button" class="drawer-subtab ${activeDetailSubtab === "history" ? "is-active" : ""}" data-subtab="history" onclick="switchDetailSubtab('history')">Riwayat Login (${login_history.length})</button>
      <button type="button" class="drawer-subtab ${activeDetailSubtab === "bans" ? "is-active" : ""}" data-subtab="bans" onclick="switchDetailSubtab('bans')">Blokir Aktif (${bans.length})</button>
      <button type="button" class="drawer-subtab ${activeDetailSubtab === "announcements" ? "is-active" : ""}" data-subtab="announcements" onclick="switchDetailSubtab('announcements')">Pengumuman (${announcements.length})</button>
    </div>

    <div id="td-pane-devices" ${activeDetailSubtab === "devices" ? "" : "hidden"}>
      <div class="table-wrap" style="margin-top:0;">
        <table>
          <thead><tr><th>Perangkat</th><th>Device ID &amp; HWID</th><th>IP &amp; Lokasi</th><th>Terakhir Aktif</th><th>Aksi</th></tr></thead>
          <tbody>${devicesHtml}</tbody>
        </table>
      </div>
    </div>

    <div id="td-pane-history" ${activeDetailSubtab === "history" ? "" : "hidden"}>
      <div class="table-wrap" style="margin-top:0;">
        <table>
          <thead><tr><th>Waktu &amp; Akun</th><th>Perangkat &amp; Tipe</th><th>HWID</th><th>IP &amp; Lokasi</th><th>Ban / Unban</th></tr></thead>
          <tbody>${historyHtml}</tbody>
        </table>
      </div>
    </div>

    <div id="td-pane-bans" ${activeDetailSubtab === "bans" ? "" : "hidden"}>
      <div class="table-wrap" style="margin-top:0;">
        <table>
          <thead><tr><th>Tipe</th><th>Target</th><th>Reason &amp; Oleh</th><th>Waktu</th><th>Aksi</th></tr></thead>
          <tbody>${bansHtml}</tbody>
        </table>
      </div>
    </div>

    <div id="td-pane-announcements" ${activeDetailSubtab === "announcements" ? "" : "hidden"}>
      <div style="display:flex;justify-content:flex-end;margin-bottom:10px;">
        <button type="button" class="btn btn-primary btn-sm" onclick="jumpToPersonalAnnouncement('${esc(tenant.id)}')">+ Kirim Pengumuman Personal</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">${personalAnnHtml}</div>
    </div>
  `;
}

window.openTenantDetail = async id => {
  activeDetailTenantId = id;
  activeDetailSubtab = "devices";
  openDetailModalShell();
  await refreshTenantDetail(id);
};

window.jumpToPersonalAnnouncement = tenantId => {
  closeDetailModal();
  switchAdminTab("announce");
  const typeSel = document.getElementById("ann-target-type");
  const wrap = document.getElementById("ann-tenant-wrap");
  const tenantSel = document.getElementById("ann-target-tenant");
  if (typeSel) typeSel.value = "PERSONAL";
  if (wrap) wrap.hidden = false;
  syncAnnouncementTargetDropdown();
  if (tenantSel) tenantSel.value = tenantId;
  loadAnnouncements();
};

async function promptBanReason(titleLabel, targetLabel) {
  if (window.Swal?.fire) {
    const tc = window.getEncoSwalColors?.() || { background: "#131822", color: "#f1f5f9", cancelButtonColor: "#334155" };
    const res = await window.Swal.fire({
      title: titleLabel,
      text: `Masukkan alasan (Reason) untuk ban ${targetLabel}:`,
      input: "text",
      inputPlaceholder: "Contoh: Penyalahgunaan akun / batas pemakaian",
      inputAttributes: { maxlength: "200" },
      showCancelButton: true,
      confirmButtonText: "Ban Sekarang",
      cancelButtonText: "Batal",
      background: tc.background,
      color: tc.color,
      confirmButtonColor: "#dc2626",
      cancelButtonColor: tc.cancelButtonColor,
      customClass: { popup: "enco-swal-popup" },
      inputValidator: value => {
        if (!String(value || "").trim()) return "Reason / alasan ban wajib diisi!";
      }
    });
    if (!res.isConfirmed) return null;
    return String(res.value || "").trim();
  }
  const raw = window.prompt(`Masukkan Reason ban ${targetLabel}:`);
  if (raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  return trimmed;
}

window.kickTenantDevices = async tenantId => {
  const t = tenantsCache.find(x => x.id === tenantId);
  const res = await (window.notifyConfirm
    ? window.notifyConfirm("Putuskan Paksa Sesi?", `Akun "${t?.name || tenantId}" akan langsung logout di semua perangkat APK, Extension, dan Web.`, "Ya, Putuskan")
    : Promise.resolve({ isConfirmed: confirm("Putuskan paksa semua sesi aktif akun ini?") }));
  if (!res?.isConfirmed) return;

  const { ok, data } = await apiFetch(`/api/saas/admin/tenants/${encodeURIComponent(tenantId)}/kick`, {
    method: "POST",
    body: "{}"
  });
  if (!ok || !data.success) return window.notifyError?.("Gagal", data.error || "Gagal memutus sesi akun.");
  window.notifyToast?.("success", `Sesi akun diputus oleh ${data.kicked_by || "Super Admin"}.`);
  await loadTenants();
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId, { silent: true });
};

window.adminKickDevice = async deviceRowId => {
  const { ok, data } = await apiFetch("/api/saas/admin/devices/kick", {
    method: "POST",
    body: JSON.stringify({ id: deviceRowId })
  });
  if (!ok || !data.success) return window.notifyError?.("Gagal", data.error || "Gagal mengeluarkan device.");
  window.notifyToast?.("success", "Perangkat dikeluarkan paksa.");
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId, { silent: true });
  loadTenants();
};

window.toggleBanAccount = async (tenantId, currentlyBanned) => {
  if (currentlyBanned) {
    const { ok, data } = await apiFetch("/api/saas/admin/bans/unban", {
      method: "POST",
      body: JSON.stringify({ ban_type: "ACCOUNT", ban_value: tenantId })
    });
    if (!ok || !data.success) return window.notifyError?.("Gagal Unban", data.error || "Tidak bisa unban akun.");
    window.notifyToast?.("success", "Akun berhasil di-unban (Aktif kembali).");
  } else {
    const t = tenantsCache.find(x => x.id === tenantId);
    const reason = await promptBanReason("Ban Akun", t?.name || tenantId);
    if (reason === null) return;
    const { ok, data } = await apiFetch("/api/saas/admin/bans", {
      method: "POST",
      body: JSON.stringify({ ban_type: "ACCOUNT", ban_value: tenantId, tenant_id: tenantId, reason })
    });
    if (!ok || !data.success) return window.notifyError?.("Gagal Ban", data.error || "Tidak bisa ban akun.");
    window.notifyToast?.("success", "Akun berhasil dibanned.");
  }
  await Promise.all([loadOverview(), loadTenants(), loadBans()]);
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId, { silent: true });
};

window.banOrUnbanTarget = async (action, banType, banValue, tenantId = "") => {
  if (!banValue || banValue === "-") return;
  if (action === "unban") {
    const { ok, data } = await apiFetch("/api/saas/admin/bans/unban", {
      method: "POST",
      body: JSON.stringify({ ban_type: banType, ban_value: banValue })
    });
    if (!ok || !data.success) return window.notifyError?.("Gagal Unban", data.error || "Gagal membuka blokir.");
    window.notifyToast?.("success", `${banType} ${banValue} berhasil di-unban.`);
  } else {
    const reason = await promptBanReason(`Ban ${banType}`, banValue);
    if (reason === null) return;
    const { ok, data } = await apiFetch("/api/saas/admin/bans", {
      method: "POST",
      body: JSON.stringify({
        ban_type: banType,
        ban_value: banValue,
        tenant_id: tenantId || null,
        reason
      })
    });
    if (!ok || !data.success) return window.notifyError?.("Gagal Ban", data.error || "Gagal memblokir target.");
    window.notifyToast?.("success", `${banType} ${banValue} berhasil dibanned.`);
  }
  await Promise.all([loadTenants(), loadBans()]);
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId, { silent: true });
};

window.unbanById = async banId => {
  const { ok, data } = await apiFetch("/api/saas/admin/bans/unban", {
    method: "POST",
    body: JSON.stringify({ id: banId })
  });
  if (!ok || !data.success) return window.notifyError?.("Gagal", data.error || "Gagal unban.");
  window.notifyToast?.("success", "Blokir dibuka (Unbanned).");
  await Promise.all([loadOverview(), loadTenants(), loadBans()]);
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId, { silent: true });
};

/* ── Tab Daftar Blokir / Ban ────────────────────────────────────────────── */
let banFilterMode = "ACTIVE";
let banTypeFilter = "ALL";
let bansCache = [];

function renderBansTable() {
  const tbody = document.getElementById("bans-tbody");
  if (!tbody) return;
  const activeRows = bansCache.filter(b => b.is_active);
  const accEl = document.getElementById("ban-stat-acc");
  const ipEl = document.getElementById("ban-stat-ip");
  const hwEl = document.getElementById("ban-stat-hwid");
  if (accEl) accEl.textContent = activeRows.filter(b => b.ban_type === "ACCOUNT").length;
  if (ipEl) ipEl.textContent = activeRows.filter(b => b.ban_type === "IP").length;
  if (hwEl) hwEl.textContent = activeRows.filter(b => b.ban_type === "HWID").length;

  const navBans = document.getElementById("nav-bans-count");
  if (navBans) {
    navBans.textContent = activeRows.length;
    navBans.hidden = activeRows.length === 0;
  }

  const rows = bansCache.filter(b => banTypeFilter === "ALL" || b.ban_type === banTypeFilter);
  tbody.innerHTML = rows.length
    ? rows.map(b => `
        <tr>
          <td><span class="badge ${b.is_active ? "badge-banned" : "badge-free"}">${esc(b.ban_type)}</span></td>
          <td><code>${esc(b.ban_value)}</code></td>
          <td>${esc(b.tenant_name || "-")}</td>
          <td><strong>${esc(b.reason || "-")}</strong><br><span style="font-size:11px;color:var(--p-muted);">Oleh: ${esc(b.created_by || "Super Admin")}</span></td>
          <td><span class="badge ${b.is_active ? "badge-err" : "badge-pro"}">${b.is_active ? "BANNED" : "UNBANNED"}</span></td>
          <td>${fmtDateTime(b.updated_at)}</td>
          <td>
            ${b.is_active
              ? `<button type="button" class="btn btn-success btn-sm" data-unban-id="${esc(b.id)}">Unban</button>`
              : `<button type="button" class="btn btn-danger btn-sm" data-ban-action="ban" data-ban-type="${esc(b.ban_type)}" data-ban-value="${esc(b.ban_value)}" data-tenant-id="${esc(b.tenant_id || "")}">Ban Lagi</button>`}
          </td>
        </tr>
      `).join("")
    : `<tr><td colspan="7" class="empty-state">Belum ada data blokir.</td></tr>`;
}

async function loadBans() {
  const { ok, data } = await apiFetch(`/api/saas/admin/bans${banFilterMode === "ALL" ? "?all=1" : ""}`);
  if (!ok || !data.success) return;
  bansCache = data.data || [];
  renderBansTable();
}

document.querySelectorAll("#ban-filter-pills .filter-pill").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#ban-filter-pills .filter-pill").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    banFilterMode = btn.dataset.banFilter || "ACTIVE";
    loadBans();
  });
});

document.querySelectorAll("#ban-type-pills .filter-pill").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#ban-type-pills .filter-pill").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    banTypeFilter = btn.dataset.banType || "ALL";
    renderBansTable();
  });
});

document.getElementById("manual-ban-form")?.addEventListener("submit", async e => {
  e.preventDefault();
  const banType = document.getElementById("mb-type").value;
  const banValue = document.getElementById("mb-value").value.trim();
  const reason = document.getElementById("mb-reason").value.trim();
  const { ok, data } = await apiFetch("/api/saas/admin/bans", {
    method: "POST",
    body: JSON.stringify({ ban_type: banType, ban_value: banValue, reason })
  });
  if (!ok || !data.success) return window.notifyError?.("Gagal Ban", data.error || "Gagal menambah blokir.");
  window.notifyToast?.("success", `${banType} ${banValue} berhasil dibanned.`);
  e.target.reset();
  await Promise.all([loadTenants(), loadBans()]);
});

/* ── Modal Tambah / Edit Puskesmas ─────────────────────────────────────── */
const modalTenant = document.getElementById("modal-tenant");
function openTenantModal() {
  modalTenant.hidden = false;
  requestAnimationFrame(() => requestAnimationFrame(() => modalTenant.classList.add("is-open")));
}
function closeTenantModal() {
  modalTenant.classList.remove("is-open");
  setTimeout(() => { if (!modalTenant.classList.contains("is-open")) modalTenant.hidden = true; }, 240);
}

document.getElementById("btn-close-tenant-modal")?.addEventListener("click", closeTenantModal);

document.getElementById("btn-add-tenant")?.addEventListener("click", () => {
  document.getElementById("tenant-modal-title").textContent = "Tambah Puskesmas";
  document.getElementById("t-id").value = "";
  document.getElementById("tenant-form").reset();
  document.getElementById("t-devices").value = "5";
  document.getElementById("t-days").value = "30";
  document.getElementById("t-role").value = "CLIENT";
  document.getElementById("t-status").value = "ACTIVE";
  document.getElementById("t-pass").required = true;
  document.getElementById("t-pass-label").textContent = "Password (min. 6 karakter)";
  document.getElementById("t-days-wrap").hidden = false;
  document.getElementById("t-exp-wrap").hidden = true;
  openTenantModal();
});

window.openEditTenant = id => {
  const t = tenantsCache.find(x => x.id === id);
  if (!t) return;
  document.getElementById("tenant-modal-title").textContent = "Edit Puskesmas";
  document.getElementById("t-id").value = t.id;
  document.getElementById("t-name").value = t.name || "";
  document.getElementById("t-faskes").value = t.faskes_code || "";
  document.getElementById("t-devices").value = t.max_devices || 5;
  document.getElementById("t-email").value = t.owner_email || "";
  document.getElementById("t-role").value = t.owner_role === "SUPERADMIN" ? "SUPERADMIN" : "CLIENT";
  document.getElementById("t-pass").value = "";
  document.getElementById("t-pass").required = false;
  document.getElementById("t-pass-label").textContent = "Password Baru (opsional, kosongkan jika tetap)";
  document.getElementById("t-status").value = t.status || "ACTIVE";
  document.getElementById("t-days-wrap").hidden = true;
  document.getElementById("t-exp-wrap").hidden = false;
  document.getElementById("t-expires").value = t.expires_at ? t.expires_at.slice(0, 10) : "";
  openTenantModal();
};

document.getElementById("tenant-form")?.addEventListener("submit", async e => {
  e.preventDefault();
  const id = document.getElementById("t-id").value;
  const payload = {
    name: document.getElementById("t-name").value.trim(),
    faskes_code: document.getElementById("t-faskes").value.trim(),
    max_devices: parseInt(document.getElementById("t-devices").value, 10) || 5,
    email: document.getElementById("t-email").value.trim(),
    role: document.getElementById("t-role").value,
    password: document.getElementById("t-pass").value,
    status: document.getElementById("t-status").value
  };

  if (id) {
    const expVal = document.getElementById("t-expires").value;
    payload.expires_at = expVal ? new Date(`${expVal}T23:59:59.000Z`).toISOString() : null;
    const { ok, data } = await apiFetch(`/api/saas/admin/tenants/${id}/update`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    if (!ok || !data.success) return window.notifyError?.("Gagal Update", data.error || "Gagal memperbarui data.");
    closeTenantModal();
    window.notifySuccess?.("Tersimpan", "Data Puskesmas berhasil diperbarui.");
  } else {
    payload.duration_days = parseInt(document.getElementById("t-days").value, 10) || 0;
    const { ok, data } = await apiFetch("/api/saas/admin/tenants", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    if (!ok || !data.success) return window.notifyError?.("Gagal Tambah", data.error || "Gagal menambah Puskesmas.");
    closeTenantModal();
    window.notifySuccess?.("Berhasil", "Puskesmas baru berhasil ditambahkan.");
  }
  loadOverview();
  loadTenants();
});

window.deleteTenant = async id => {
  const t = tenantsCache.find(x => x.id === id);
  const res = await (window.notifyConfirm
    ? window.notifyConfirm("Hapus Puskesmas?", `Yakin ingin menghapus "${t?.name || id}" beserta akun & datanya?`, "Ya, Hapus")
    : Promise.resolve({ isConfirmed: confirm("Yakin ingin menghapus Puskesmas ini?") }));
  if (!res?.isConfirmed) return;

  const { ok, data } = await apiFetch(`/api/saas/admin/tenants/${id}`, { method: "DELETE" });
  if (!ok || !data.success) return window.notifyError?.("Gagal Hapus", data.error || "Tidak dapat menghapus data.");
  window.notifyToast?.("success", "Puskesmas berhasil dihapus.");
  loadOverview();
  loadTenants();
};

window.addDays = async (id, days) => {
  await apiFetch(`/api/saas/admin/tenants/${id}/update`, {
    method: "POST",
    body: JSON.stringify({ plan: "PRO", status: "ACTIVE", add_days: days })
  });
  window.notifyToast?.("success", `Masa aktif ditambah +${days} hari.`);
  loadOverview();
  loadTenants();
};

function formatPaymentMethodText(o) {
  const rawMethod = String(o?.payment_method || "").trim();
  const ref = String(o?.external_ref || "").trim();
  const lower = rawMethod.toLowerCase();
  if (lower === "manual admin" || lower === "manual" || (o?.status === "PAID" && !ref)) {
    return "Manual Admin";
  }
  const label = rawMethod || (ref ? "iPaymu" : "-");
  return ref ? `${label} (iPaymu #${ref})` : label;
}

function renderPaymentMethodCell(o) {
  const rawMethod = String(o?.payment_method || "").trim();
  const ref = String(o?.external_ref || "").trim();
  const lower = rawMethod.toLowerCase();
  const isManual = lower === "manual admin" || lower === "manual" || (o?.status === "PAID" && !ref);
  if (isManual) {
    return `<span class="badge badge-warn">Manual Admin</span>`;
  }
  const label = rawMethod || (ref ? "iPaymu" : "QRIS");
  const sub = ref
    ? `iPaymu · #${esc(ref)}`
    : (o?.session_id || o?.payment_url) ? "Via iPaymu" : "";
  return `
    <div>
      <span class="badge badge-plus">${esc(label)}</span>
      ${sub ? `<div style="margin-top:3px;font-size:11px;color:var(--p-muted);">${sub}</div>` : ""}
    </div>
  `;
}

let ordersCache = [];
let ordersStatusFilter = "ALL";
let enokOrdersCount = 0;

function updateOrdersKpis() {
  const pending = ordersCache.filter(o => o.status === "PENDING").length;
  const paid = ordersCache.filter(o => o.status === "PAID").length;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
  set("ord-kpi-pending", pending.toLocaleString("id-ID"));
  set("ord-kpi-paid", paid.toLocaleString("id-ID"));
  set("ord-kpi-total", (ordersCache.length + enokOrdersCount).toLocaleString("id-ID"));
  set("ord-kpi-sub", `ENCO ${ordersCache.length} · ENOK ${enokOrdersCount}`);
  set("ord-badge-enco", ordersCache.length);
  set("ord-badge-enok", enokOrdersCount);
}

function renderOrdersTable() {
  const tbody = document.getElementById("orders-tbody");
  if (!tbody) return;
  const q = (document.getElementById("ord-search")?.value || "").trim().toLowerCase();
  const rows = ordersCache.filter(o => {
    if (ordersStatusFilter === "PENDING" && o.status !== "PENDING") return false;
    if (ordersStatusFilter === "PAID" && o.status !== "PAID") return false;
    if (ordersStatusFilter === "FAILED" && !["CANCELLED", "EXPIRED", "FAILED"].includes(o.status)) return false;
    if (q) {
      const hay = `${o.id || ""} ${o.tenant_name || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  tbody.innerHTML = rows.length
    ? rows
        .map(
          o => `
          <tr>
            <td><code>${esc(o.id)}</code></td>
            <td><strong>${esc(o.tenant_name)}</strong></td>
            <td><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span style="font-size:10px;font-weight:800;letter-spacing:0.04em;padding:2px 7px;border-radius:999px;background:rgba(14,165,233,0.16);color:#38bdf8;border:1px solid rgba(56,189,248,0.38);">ENCO</span><span class="badge badge-pro">PRO · ${o.duration_days || 30} Hari</span></div></td>
            <td><strong>Rp ${Number(o.amount).toLocaleString("id-ID")}</strong>${o.voucher_code ? `<div style="margin-top:4px;font-size:11px;display:flex;align-items:center;gap:5px;flex-wrap:wrap;"><span class="badge badge-plus" style="font-size:10px;padding:1px 6px;">🎟 ${esc(o.voucher_code)}</span>${Number(o.original_amount) > Number(o.amount) ? `<span style="color:var(--p-muted);text-decoration:line-through;">Rp ${Number(o.original_amount).toLocaleString("id-ID")}</span>` : ""}</div>` : ""}</td>
            <td>${renderPaymentMethodCell(o)}</td>
            <td><span class="badge ${o.status === "PAID" ? "badge-pro" : (o.status === "CANCELLED" || o.status === "EXPIRED" || o.status === "FAILED") ? "badge-err" : "badge-warn"}">${o.status === "PAID" ? "LUNAS" : o.status === "PENDING" ? "MENUNGGU" : o.status === "CANCELLED" || o.status === "EXPIRED" ? "BATAL" : esc(o.status)}</span></td>
            <td>
              <div class="action-row">
                ${o.status === "PENDING" ? `<button class="btn btn-success btn-sm" data-approve-order="${esc(o.id)}">Konfirmasi &amp; Aktifkan</button><button class="btn btn-secondary btn-sm" data-cancel-order="${esc(o.id)}">Batal</button>` : ""}
                <button class="btn btn-danger btn-sm" data-delete-order="${esc(o.id)}" data-order-status="${esc(o.status)}">Hapus</button>
              </div>
            </td>
          </tr>
        `
        )
        .join("")
    : `<tr><td colspan="7" class="empty-state">Tidak ada order pada filter ini.</td></tr>`;
}

document.querySelectorAll("[data-ord-subtab]").forEach(btn => {
  btn.addEventListener("click", () => {
    const key = btn.dataset.ordSubtab;
    document.querySelectorAll("[data-ord-subtab]").forEach(b => {
      const active = b.dataset.ordSubtab === key;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
    });
    ["enco", "enok"].forEach(k => {
      const pane = document.getElementById(`ord-pane-${k}`);
      if (pane) pane.hidden = (k !== key);
    });
  });
});

document.querySelectorAll("#ord-status-pills [data-ord-status]").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#ord-status-pills .filter-pill").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    ordersStatusFilter = btn.dataset.ordStatus || "ALL";
    renderOrdersTable();
  });
});

document.getElementById("ord-search")?.addEventListener("input", renderOrdersTable);

async function loadOrders() {
  const { ok, data } = await apiFetch("/api/saas/admin/orders");
  if (!ok || !data.success) return;
  ordersCache = data.data || [];
  updateOrdersKpis();
  renderOrdersTable();
}

window.approveOrder = async id => {
  await apiFetch(`/api/saas/admin/orders/${encodeURIComponent(id)}/approve`, { method: "POST", body: "{}" });
  window.notifyToast?.("success", "Order dikonfirmasi & masa aktif ditambahkan.");
  loadOverview();
  loadTenants();
  loadOrders();
  loadRevenue();
};

window.cancelOrder = async id => {
  const confirmed = window.notifyConfirm
    ? await window.notifyConfirm("Batalkan Transaksi?", `Invoice ${id} akan diubah statusnya menjadi BATAL.`, "Ya, Batalkan")
    : confirm(`Batalkan invoice ${id}?`);
  if (!confirmed) return;
  const { ok, data } = await apiFetch(`/api/saas/admin/orders/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
  if (ok && data?.success) {
    window.notifyToast?.("success", `Invoice ${id} berhasil dibatalkan.`);
    loadOverview();
    loadOrders();
    loadRevenue();
  } else {
    window.notifyError?.("Gagal Membatalkan", data?.error || "Tidak dapat membatalkan transaksi.");
  }
};

window.deleteOrder = async (id, status) => {
  const msg = status === "PAID"
    ? `Invoice ${id} berstatus LUNAS. Menghapusnya akan menghilangkan data dari riwayat order & Laporan Pendapatan (tidak mengurangi masa aktif akun). Lanjutkan?`
    : `Invoice ${id} akan dihapus permanen dari daftar order.`;
  const confirmed = window.notifyConfirm
    ? await window.notifyConfirm("Hapus Order?", msg, "Ya, Hapus")
    : confirm(msg);
  if (!confirmed) return;
  const { ok, data } = await apiFetch(`/api/saas/admin/orders/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (ok && data?.success) {
    window.notifyToast?.("success", `Order ${id} berhasil dihapus.`);
    loadOverview();
    loadOrders();
    loadRevenue();
  } else {
    window.notifyError?.("Gagal Menghapus", data?.error || "Tidak dapat menghapus order.");
  }
};

/* ── Tab Pengumuman (Global & Personal) ────────────────────────────────── */
const annTargetTypeEl = document.getElementById("ann-target-type");
const annTenantWrapEl = document.getElementById("ann-tenant-wrap");
annTargetTypeEl?.addEventListener("change", () => {
  const isPersonal = annTargetTypeEl.value === "PERSONAL";
  if (annTenantWrapEl) annTenantWrapEl.hidden = !isPersonal;
  if (isPersonal) syncAnnouncementTargetDropdown();
});

async function loadAnnouncements() {
  const tbody = document.getElementById("ann-tbody");
  if (!tbody) return;
  const { ok, data } = await apiFetch("/api/saas/admin/announcements");
  if (!ok || !data.success) return;
  const rows = data.data || [];
  tbody.innerHTML = rows.length
    ? rows.map(a => {
        const isPersonal = a.target_type === "PERSONAL";
        const targetHtml = isPersonal
          ? `<span class="badge badge-warn">PERSONAL</span><br><span style="font-size:11px;color:var(--p-muted);">${esc(a.target_tenant_name || a.target_tenant_id || "-")}</span>`
          : `<span class="badge badge-plus">GLOBAL</span><br><span style="font-size:11px;color:var(--p-muted);">Semua Akun</span>`;
        const lvlCls = a.level === "warning" ? "badge-warn" : "badge-ext";
        return `
          <tr>
            <td>${targetHtml}</td>
            <td><span class="badge ${lvlCls}">${esc(String(a.level || "info").toUpperCase())}</span></td>
            <td><strong>${esc(a.title)}</strong><br><span style="font-size:12px;color:var(--p-text-soft);">${esc(a.message)}</span><br><span style="font-size:11px;color:var(--p-muted);">${fmtDateTime(a.created_at)}</span></td>
            <td><span class="badge ${a.is_active ? "badge-pro" : "badge-free"}">${a.is_active ? "Aktif" : "Nonaktif"}</span></td>
            <td>
              <div class="action-row">
                <button type="button" class="btn btn-secondary btn-sm" onclick="toggleAnnouncement('${esc(a.id)}')">${a.is_active ? "Off" : "On"}</button>
                <button type="button" class="btn btn-danger btn-sm" onclick="deleteAnnouncement('${esc(a.id)}')">Hapus</button>
              </div>
            </td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="5" class="empty-state">Belum ada pengumuman.</td></tr>`;
}

window.toggleAnnouncement = async id => {
  const { ok, data } = await apiFetch(`/api/saas/admin/announcements/${encodeURIComponent(id)}/toggle`, {
    method: "POST",
    body: "{}"
  });
  if (!ok || !data.success) return window.notifyError?.("Gagal", data.error || "Gagal mengubah status.");
  loadAnnouncements();
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId, { silent: true });
};

window.deleteAnnouncement = async id => {
  const { ok, data } = await apiFetch(`/api/saas/admin/announcements/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });
  if (!ok || !data.success) return window.notifyError?.("Gagal", data.error || "Gagal menghapus pengumuman.");
  window.notifyToast?.("success", "Pengumuman dihapus.");
  loadAnnouncements();
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId, { silent: true });
};

document.getElementById("ann-form")?.addEventListener("submit", async e => {
  e.preventDefault();
  const msgEl = document.getElementById("ann-msg");
  const targetType = document.getElementById("ann-target-type").value;
  const targetTenantId = document.getElementById("ann-target-tenant").value;
  const level = document.getElementById("ann-level").value;
  const { ok, data } = await apiFetch("/api/saas/admin/announcements", {
    method: "POST",
    body: JSON.stringify({
      target_type: targetType,
      target_tenant_id: targetType === "PERSONAL" ? targetTenantId : null,
      level,
      title: document.getElementById("ann-title").value,
      message: document.getElementById("ann-body").value
    })
  });
  msgEl.className = ok ? "alert" : "alert alert-err";
  msgEl.textContent = ok
    ? (targetType === "PERSONAL" ? "Pengumuman personal berhasil dikirim." : "Pengumuman global berhasil dipublikasikan.")
    : (data.error || "Gagal.");
  msgEl.hidden = false;
  if (ok) {
    window.notifySuccess?.("Terkirim", "Pengumuman berhasil dipublikasikan.");
    document.getElementById("ann-title").value = "";
    document.getElementById("ann-body").value = "";
    loadAnnouncements();
  } else {
    window.notifyError?.("Gagal", data.error || "Gagal mempublikasikan pengumuman.");
  }
});

/* ── Tab Hasil Entrian ASIK per Puskesmas ──────────────────────────────── */
let adminEntriesCache = [];
let adminEntriesPage = 1;
const ADM_ENTRIES_PAGE_SIZE = 10;

function renderAdminEntriesPagination(totalRows, totalPages) {
  const wrap = document.getElementById("adm-entries-pagination");
  const info = document.getElementById("adm-entries-page-info");
  const btns = document.getElementById("adm-entries-page-buttons");
  if (!wrap || !info || !btns) return;
  if (!totalRows) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const startIdx = (adminEntriesPage - 1) * ADM_ENTRIES_PAGE_SIZE + 1;
  const endIdx = Math.min(totalRows, adminEntriesPage * ADM_ENTRIES_PAGE_SIZE);
  info.textContent = `Menampilkan ${startIdx}–${endIdx} dari ${totalRows.toLocaleString("id-ID")} data (Halaman ${adminEntriesPage}/${totalPages})`;

  const pages = [];
  const winStart = Math.max(1, adminEntriesPage - 2);
  const winEnd = Math.min(totalPages, adminEntriesPage + 2);
  if (winStart > 1) {
    pages.push(1);
    if (winStart > 2) pages.push("...");
  }
  for (let p = winStart; p <= winEnd; p++) pages.push(p);
  if (winEnd < totalPages) {
    if (winEnd < totalPages - 1) pages.push("...");
    pages.push(totalPages);
  }

  let html = `<button type="button" class="page-btn" data-adm-ent-page="${adminEntriesPage - 1}" ${adminEntriesPage <= 1 ? "disabled" : ""}>‹</button>`;
  for (const p of pages) {
    if (p === "...") {
      html += `<span style="padding:0 6px;color:var(--p-muted);font-size:12px;">...</span>`;
    } else {
      html += `<button type="button" class="page-btn ${p === adminEntriesPage ? "is-active" : ""}" data-adm-ent-page="${p}">${p}</button>`;
    }
  }
  html += `<button type="button" class="page-btn" data-adm-ent-page="${adminEntriesPage + 1}" ${adminEntriesPage >= totalPages ? "disabled" : ""}>›</button>`;
  btns.innerHTML = html;
}

function renderAdminEntriesTable() {
  const tbody = document.getElementById("adm-entries-tbody");
  if (!tbody) return;
  const totalRows = adminEntriesCache.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / ADM_ENTRIES_PAGE_SIZE));
  if (adminEntriesPage > totalPages) adminEntriesPage = totalPages;
  if (adminEntriesPage < 1) adminEntriesPage = 1;
  const slice = adminEntriesCache.slice(
    (adminEntriesPage - 1) * ADM_ENTRIES_PAGE_SIZE,
    adminEntriesPage * ADM_ENTRIES_PAGE_SIZE
  );
  tbody.innerHTML = slice.length
    ? slice.map((r, idx) => {
        const jk = String(r.jenis_kelamin || "").trim() || "-";
        const usia = String(r.kategori_usia || r.umur || "").trim() || "-";
        const hasDetail = Boolean(r.pemeriksaan || r.raw_details);
        const globalIdx = (adminEntriesPage - 1) * ADM_ENTRIES_PAGE_SIZE + idx;
        return `
        <tr>
          <td>${esc(r.tanggal_pelayanan || r.tanggal_daftar || "-")}<br><span style="font-size:10.5px;color:var(--p-muted);">${fmtDateTime(r.created_at)}</span></td>
          <td><strong>${esc(r.tenant_name || "-")}</strong><br><span class="mono" style="font-size:10.5px;color:var(--p-muted);">${esc(r.faskes_code || "-")}</span></td>
          <td><strong>${esc(r.nama || "-")}</strong></td>
          <td class="mono">${esc(r.nik || "-")}</td>
          <td><span class="badge badge-plus">${esc(r.kategori || "UMUM")}</span></td>
          <td style="font-size:12px;color:var(--p-muted);white-space:nowrap;">${esc(jk)} · ${esc(usia)}</td>
          <td class="mono">${esc(r.no_tiket || "-")}</td>
          <td><span class="badge ${String(r.status_pelayanan).includes("Selesai") ? "badge-pro" : "badge-warn"}">${esc(r.status_pelayanan || "-")}</span></td>
          <td>${hasDetail ? `<button type="button" class="btn btn-secondary btn-sm" data-adm-view-exam="${globalIdx}">Lihat</button>` : `<span style="color:var(--p-muted);font-size:12px;">-</span>`}</td>
          <td>${esc(r.petugas_name || "-")}</td>
        </tr>
      `;
      }).join("")
    : `<tr><td colspan="10" class="empty-state">Belum ada hasil entrian pada filter ini.</td></tr>`;
  renderAdminEntriesPagination(totalRows, totalPages);
}

document.addEventListener("click", e => {
  const btn = e.target.closest("[data-adm-view-exam]");
  if (!btn) return;
  const idx = Number(btn.dataset.admViewExam);
  const rec = adminEntriesCache[idx];
  if (!rec || !window.Swal?.fire) return;
  const raw = rec.pemeriksaan || rec.raw_details || "";
  let bodyHtml = "";
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      bodyHtml = Object.entries(parsed)
        .map(([k, v]) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--p-border);font-size:12.5px;"><span style="color:var(--p-muted);">${esc(k)}</span><strong style="color:var(--p-text);text-align:right;overflow-wrap:anywhere;">${esc(typeof v === "object" ? JSON.stringify(v) : String(v ?? "-"))}</strong></div>`)
        .join("");
    } else {
      bodyHtml = `<pre style="text-align:left;white-space:pre-wrap;font-size:12px;margin:0;">${esc(String(raw || "-"))}</pre>`;
    }
  } catch (_) {
    bodyHtml = `<pre style="text-align:left;white-space:pre-wrap;font-size:12px;margin:0;">${esc(String(raw || "-"))}</pre>`;
  }
  const tc = window.getEncoSwalColors?.() || { background: "#131822", color: "#f1f5f9" };
  window.Swal.fire({
    title: `Pemeriksaan · ${rec.nama || "Pasien"}`,
    html: `<div style="text-align:left;max-height:60vh;overflow:auto;">${bodyHtml || "-"}</div>`,
    background: tc.background,
    color: tc.color,
    confirmButtonText: "Tutup"
  });
});

async function loadAdminEntries(resetPage = true) {
  if (resetPage) adminEntriesPage = 1;
  const yearEl = document.getElementById("adm-entry-year");
  const tenantEl = document.getElementById("adm-entry-tenant");
  const katEl = document.getElementById("adm-entry-kategori");
  const ageCatEl = document.getElementById("adm-entry-age-category");
  const genderEl = document.getElementById("adm-entry-gender");
  const startEl = document.getElementById("adm-entry-start");
  const endEl = document.getElementById("adm-entry-end");
  const searchEl = document.getElementById("adm-entry-search");
  if (!tenantEl) return;

  const year = yearEl?.value || String(new Date().getFullYear());
  const qs = new URLSearchParams({ year });
  if (tenantEl.value) qs.set("tenant_id", tenantEl.value);
  if (katEl?.value && katEl.value !== "ALL") qs.set("kategori", katEl.value);
  if (ageCatEl?.value && ageCatEl.value !== "ALL") qs.set("age_category", ageCatEl.value);
  if (genderEl?.value && genderEl.value !== "ALL") qs.set("gender", genderEl.value);
  if (startEl?.value) qs.set("start_date", startEl.value);
  if (endEl?.value) qs.set("end_date", endEl.value);
  if (searchEl?.value.trim()) qs.set("q", searchEl.value.trim());
  qs.set("limit", "300");

  const { ok, data } = await apiFetch(`/api/saas/admin/entries?${qs.toString()}`);
  if (!ok || !data.success) return;

  if (yearEl && Array.isArray(data.availableYears) && data.availableYears.length) {
    const activeYear = String(data.year || year);
    yearEl.innerHTML = data.availableYears
      .map(y => `<option value="${esc(y)}"${String(y) === activeYear ? " selected" : ""}>${esc(y)}</option>`)
      .join("");
  }

  const prevTenant = tenantEl.value;
  const byTenant = data.byTenant || [];
  tenantEl.innerHTML = `<option value="">Semua Puskesmas (${byTenant.length})</option>` +
    byTenant.map(bt => `<option value="${esc(bt.tenant_id)}">${esc(bt.tenant_name)} (${bt.total_entries})</option>`).join("");
  if (prevTenant && byTenant.some(bt => bt.tenant_id === prevTenant)) {
    tenantEl.value = prevTenant;
  }

  const totalNum = Number(data.stats?.total ?? 0);
  const selesaiNum = Number(data.stats?.selesai ?? 0);
  const todayNum = Number(data.stats?.today ?? 0);
  const pctDone = totalNum > 0 ? Math.round((selesaiNum / totalNum) * 100) : 0;

  document.getElementById("adm-ent-total").textContent = totalNum.toLocaleString("id-ID");
  document.getElementById("adm-ent-selesai").textContent = selesaiNum.toLocaleString("id-ID");
  document.getElementById("adm-ent-today").textContent = todayNum.toLocaleString("id-ID");
  const pctEl = document.getElementById("adm-ent-selesai-pct");
  if (pctEl) pctEl.textContent = `${pctDone}% dari total data`;

  const faskesBadge = document.getElementById("ent-badge-faskes");
  if (faskesBadge) faskesBadge.textContent = String(byTenant.length);

  const lbl = document.getElementById("adm-entries-filter-label");
  if (lbl) {
    const selOpt = byTenant.find(bt => bt.tenant_id === tenantEl.value);
    lbl.textContent = selOpt ? `Menampilkan data: ${selOpt.tenant_name}` : "Menampilkan semua Puskesmas";
  }

  const maxTotal = Math.max(...byTenant.map(bt => Number(bt.total_entries || 0)), 1);
  const tTbody = document.getElementById("adm-entries-tenants-tbody");
  if (tTbody) {
    tTbody.innerHTML = byTenant.length
      ? byTenant.map(bt => {
          const tVal = Number(bt.total_entries || 0);
          const sVal = Number(bt.selesai_entries || 0);
          const hVal = Number(bt.today_entries || 0);
          const sharePct = totalNum > 0 ? Math.round((tVal / totalNum) * 100) : 0;
          const barPct = tVal > 0 ? Math.max(4, Math.round((tVal / maxTotal) * 100)) : 0;
          const dimStyle = tVal === 0 ? "opacity:0.58;" : "";
          return `
          <tr style="${dimStyle}">
            <td><strong>${esc(bt.tenant_name)}</strong></td>
            <td class="mono">${esc(bt.faskes_code || "-")}</td>
            <td><strong>${hVal.toLocaleString("id-ID")}</strong></td>
            <td><span class="badge badge-pro">${sVal.toLocaleString("id-ID")}</span></td>
            <td style="min-width:150px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <strong>${tVal.toLocaleString("id-ID")}</strong>
                <span style="font-size:11px;color:var(--p-muted);">${sharePct}%</span>
              </div>
              <div class="progress-track" style="height:5px;margin-top:4px;">
                <div class="progress-fill" style="width:${barPct}%;"></div>
              </div>
            </td>
            <td>
              <button type="button" class="btn ${tenantEl.value === bt.tenant_id ? "btn-primary" : "btn-secondary"} btn-sm" onclick="selectAdminEntryTenant('${esc(bt.tenant_id)}', true)">
                ${tenantEl.value === bt.tenant_id ? "Lihat Rincian" : "Lihat Data"}
              </button>
            </td>
          </tr>
        `;
        }).join("")
      : `<tr><td colspan="6" class="empty-state">Belum ada Puskesmas terdaftar.</td></tr>`;
  }

  adminEntriesCache = data.data || [];
  const rowsBadge = document.getElementById("ent-badge-rows");
  if (rowsBadge) rowsBadge.textContent = String(adminEntriesCache.length);
  renderAdminEntriesTable();
}

document.getElementById("adm-entries-page-buttons")?.addEventListener("click", e => {
  const btn = e.target.closest("[data-adm-ent-page]");
  if (!btn || btn.disabled) return;
  adminEntriesPage = Number(btn.dataset.admEntPage || 1);
  renderAdminEntriesTable();
});

function switchEntSubtab(key) {
  document.querySelectorAll("[data-ent-subtab]").forEach(b => {
    const active = b.dataset.entSubtab === key;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-selected", String(active));
  });
  ["summary", "detail"].forEach(k => {
    const pane = document.getElementById(`ent-pane-${k}`);
    if (pane) pane.hidden = (k !== key);
  });
}

document.querySelectorAll("[data-ent-subtab]").forEach(btn => {
  btn.addEventListener("click", () => switchEntSubtab(btn.dataset.entSubtab));
});

window.selectAdminEntryTenant = (tenantId, openDetail = false) => {
  const sel = document.getElementById("adm-entry-tenant");
  if (sel) sel.value = tenantId || "";
  if (openDetail) switchEntSubtab("detail");
  loadAdminEntries();
};

document.getElementById("btn-adm-all-tenants")?.addEventListener("click", () => window.selectAdminEntryTenant(""));
["adm-entry-year", "adm-entry-tenant", "adm-entry-kategori", "adm-entry-age-category", "adm-entry-gender", "adm-entry-start", "adm-entry-end"].forEach(id => {
  document.getElementById(id)?.addEventListener("change", () => loadAdminEntries());
});
document.getElementById("adm-entry-search")?.addEventListener("input", () => loadAdminEntries());

function csvCell(val, forceText = false) {
  let s = String(val ?? "");
  if (forceText || /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

document.getElementById("btn-adm-export-entries")?.addEventListener("click", () => {
  if (!adminEntriesCache.length) {
    window.notifyError?.("Data Kosong", "Tidak ada data entrian untuk diexport.");
    return;
  }
  const header = ["Tgl Pelayanan", "Waktu Sync", "Puskesmas", "Kode Faskes", "Nama", "NIK", "Kategori", "No Tiket", "Status Pendaftaran", "Status Pelayanan", "Petugas"];
  const rows = adminEntriesCache.map(r => [
    csvCell(r.tanggal_pelayanan || r.tanggal_daftar || ""),
    csvCell(r.created_at || ""),
    csvCell(r.tenant_name || ""),
    csvCell(r.faskes_code || ""),
    csvCell(r.nama || ""),
    csvCell(r.nik || "", true),
    csvCell(r.kategori || ""),
    csvCell(r.no_tiket || ""),
    csvCell(r.status_pendaftaran || ""),
    csvCell(r.status_pelayanan || ""),
    csvCell(r.petugas_name || "")
  ]);
  const csv = [header.join(","), ...rows.map(r => r.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `rekap-entrian-puskesmas-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  window.notifyToast?.("success", "Rekap CSV berhasil diunduh.");
});

document.addEventListener("click", e => {
  const banBtn = e.target.closest("[data-ban-action]");
  if (banBtn) {
    banOrUnbanTarget(
      banBtn.dataset.banAction || "",
      banBtn.dataset.banType || "",
      banBtn.dataset.banValue || "",
      banBtn.dataset.tenantId || ""
    );
    return;
  }
  const kickBtn = e.target.closest("[data-kick-device]");
  if (kickBtn) {
    adminKickDevice(kickBtn.dataset.kickDevice || "");
    return;
  }
  const unbanBtn = e.target.closest("[data-unban-id]");
  if (unbanBtn) {
    unbanById(unbanBtn.dataset.unbanId || "");
    return;
  }
  const approveOrderBtn = e.target.closest("[data-approve-order]");
  if (approveOrderBtn) {
    approveOrder(approveOrderBtn.dataset.approveOrder || "");
    return;
  }
  const cancelOrderBtn = e.target.closest("[data-cancel-order]");
  if (cancelOrderBtn) {
    cancelOrder(cancelOrderBtn.dataset.cancelOrder || "");
    return;
  }
  const deleteOrderBtn = e.target.closest("[data-delete-order]");
  if (deleteOrderBtn) {
    deleteOrder(deleteOrderBtn.dataset.deleteOrder || "", deleteOrderBtn.dataset.orderStatus || "");
  }
});

(async function initAdminDashboard() {
  if (!token) return;
  try {
    const allowed = await loadOverview();
    if (!allowed) return;
    document.getElementById("admin-auth-gate-style")?.remove();
    loadTenants();
    loadOrders();
    loadRevenue();
    loadBans();
    loadAnnouncements();
  } catch (_) {
    // Redirect sudah ditangani di apiFetch saat 401/403
  }
})();

/* ── Laporan Pendapatan (Superadmin) ───────────────────────────────────── */
let revRows = [];
let revPage = 1;
const REV_PAGE_SIZE = 10;

function fmtRupiah(val) {
  return `Rp ${Number(val || 0).toLocaleString("id-ID")}`;
}

function renderRevPagination(totalRows, totalPages) {
  const wrap = document.getElementById("rev-pagination");
  const info = document.getElementById("rev-page-info");
  const btns = document.getElementById("rev-page-buttons");
  if (!wrap || !info || !btns) return;
  if (totalRows === 0) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const start = (revPage - 1) * REV_PAGE_SIZE + 1;
  const end = Math.min(totalRows, revPage * REV_PAGE_SIZE);
  info.textContent = `Menampilkan ${start}–${end} dari ${totalRows} transaksi lunas`;

  const pages = [];
  const pushP = p => { if (!pages.includes(p) && p >= 1 && p <= totalPages) pages.push(p); };
  pushP(1);
  for (let p = revPage - 1; p <= revPage + 1; p++) pushP(p);
  pushP(totalPages);
  pages.sort((a, b) => a - b);

  let html = `<button type="button" class="page-btn" data-rev-page="${revPage - 1}" ${revPage <= 1 ? "disabled" : ""}>‹</button>`;
  let last = 0;
  for (const p of pages) {
    if (last && p - last > 1) html += `<span class="page-ellipsis">…</span>`;
    html += `<button type="button" class="page-btn ${p === revPage ? "is-active" : ""}" data-rev-page="${p}">${p}</button>`;
    last = p;
  }
  html += `<button type="button" class="page-btn" data-rev-page="${revPage + 1}" ${revPage >= totalPages ? "disabled" : ""}>›</button>`;
  btns.innerHTML = html;
}

function renderRevTable() {
  const tbody = document.getElementById("rev-tbody");
  if (!tbody) return;
  const totalRows = revRows.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / REV_PAGE_SIZE));
  if (revPage > totalPages) revPage = totalPages;
  if (revPage < 1) revPage = 1;
  const slice = revRows.slice((revPage - 1) * REV_PAGE_SIZE, revPage * REV_PAGE_SIZE);

  tbody.innerHTML = slice.length
    ? slice.map(o => `
      <tr>
        <td><code>${esc(o.id)}</code></td>
        <td>${fmtDateTime(o.paid_at || o.created_at)}</td>
        <td><strong>${esc(o.tenant_name)}</strong></td>
        <td><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span style="font-size:10px;font-weight:800;letter-spacing:0.04em;padding:2px 7px;border-radius:999px;background:rgba(14,165,233,0.16);color:#38bdf8;border:1px solid rgba(56,189,248,0.38);">ENCO</span><span class="badge badge-plus">PRO · ${Number(o.duration_days || 30)} Hari</span></div></td>
        <td style="font-weight:700;color:var(--p-green);">${fmtRupiah(o.amount)}${o.voucher_code ? `<div style="margin-top:4px;font-size:11px;font-weight:500;display:flex;align-items:center;gap:5px;flex-wrap:wrap;"><span class="badge badge-plus" style="font-size:10px;padding:1px 6px;">🎟 ${esc(o.voucher_code)}</span>${Number(o.original_amount) > Number(o.amount) ? `<span style="color:var(--p-muted);text-decoration:line-through;">${fmtRupiah(o.original_amount)}</span>` : ""}</div>` : ""}</td>
        <td>${renderPaymentMethodCell(o)}</td>
        <td><span class="badge badge-pro">LUNAS</span></td>
      </tr>
    `).join("")
    : `<tr><td colspan="7" class="empty-state">Belum ada transaksi lunas pada filter ini.</td></tr>`;

  renderRevPagination(totalRows, totalPages);
}

function renderRevChart(byDay = []) {
  const wrap = document.getElementById("rev-bar-chart");
  if (!wrap) return;
  if (!byDay.length) {
    wrap.innerHTML = `<div class="empty-state" style="padding:28px 8px;">Belum ada data pemasukan pada filter ini.</div>`;
    return;
  }
  const maxAmt = Math.max(...byDay.map(d => Number(d.amount || 0)), 1);
  wrap.innerHTML = byDay.map(d => {
    const pct = Math.max(6, Math.round((Number(d.amount || 0) / maxAmt) * 100));
    const shortDate = String(d.date || "").slice(5); // MM-DD
    return `
      <div class="rev-bar-col" title="${esc(d.date)}: ${fmtRupiah(d.amount)}">
        <div class="rev-bar-val">${d.amount >= 1000 ? `${Math.round(d.amount / 1000)}rb` : d.amount}</div>
        <div class="rev-bar-track">
          <div class="rev-bar-fill" style="height:${pct}%;"></div>
        </div>
        <div class="rev-bar-label">${esc(shortDate)}</div>
      </div>
    `;
  }).join("");
}

function renderRevPackages(byPackage = []) {
  const wrap = document.getElementById("rev-pkg-list");
  if (!wrap) return;
  const totalAmt = byPackage.reduce((s, p) => s + Number(p.amount || 0), 0) || 1;
  wrap.innerHTML = byPackage.map(p => {
    const pct = Math.round((Number(p.amount || 0) / totalAmt) * 100);
    return `
      <div class="rev-pkg-item">
        <div class="rev-pkg-head">
          <div>
            <span style="font-size:10px;font-weight:800;letter-spacing:0.04em;padding:2px 7px;border-radius:999px;background:rgba(14,165,233,0.16);color:#38bdf8;border:1px solid rgba(56,189,248,0.38);margin-right:6px;">ENCO</span><strong>${esc(p.label)}</strong>
            <span style="font-size:11.5px;color:var(--p-muted);margin-left:6px;">${p.count}× laku</span>
          </div>
          <strong style="color:var(--p-green);">${fmtRupiah(p.amount)}</strong>
        </div>
        <div class="progress-track" style="height:6px;margin-top:6px;">
          <div class="progress-fill" style="width:${pct}%;"></div>
        </div>
      </div>
    `;
  }).join("");
}

async function loadRevenue(resetPage = false) {
  if (resetPage) revPage = 1;
  const startD = document.getElementById("rev-start-date")?.value || "";
  const endD = document.getElementById("rev-end-date")?.value || "";
  const tenantId = document.getElementById("rev-tenant-filter")?.value || "";
  const qs = new URLSearchParams();
  if (startD) qs.set("start_date", startD);
  if (endD) qs.set("end_date", endD);
  if (tenantId) qs.set("tenant_id", tenantId);

  const { ok, data } = await apiFetch(`/api/saas/admin/revenue?${qs.toString()}`);
  if (!ok || !data?.success) {
    window.notifyToast?.("error", data?.error || "Gagal memuat laporan pendapatan.");
    return;
  }

  const s = data.summary || {};
  document.getElementById("rev-total-all").textContent = fmtRupiah(s.totalAll);
  document.getElementById("rev-total-all-sub").textContent = `${s.paidCount || 0} transaksi lunas`;
  document.getElementById("rev-total-month").textContent = fmtRupiah(s.monthTotal);
  document.getElementById("rev-total-today").textContent = fmtRupiah(s.todayTotal);
  document.getElementById("rev-total-filtered").textContent = fmtRupiah(s.pendingAmount);
  document.getElementById("rev-pending-sub").textContent = `${s.pendingCount || 0} transaksi menunggu bayar`;
  const txBadge = document.getElementById("fin-badge-tx");
  if (txBadge) txBadge.textContent = String((data.data || []).length);

  const sel = document.getElementById("rev-tenant-filter");
  if (sel && Array.isArray(data.tenants)) {
    const prev = sel.value;
    sel.innerHTML = `<option value="">Semua Puskesmas</option>` +
      data.tenants.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");
    sel.value = prev;
  }

  renderRevChart(data.byDay || []);
  renderRevPackages(data.byPackage || []);
  revRows = data.data || [];
  renderRevTable();
  updateCombinedRevenueBanner();
}

document.getElementById("rev-page-buttons")?.addEventListener("click", e => {
  const btn = e.target.closest("[data-rev-page]");
  if (!btn || btn.disabled) return;
  revPage = Number(btn.dataset.revPage || 1);
  renderRevTable();
});

document.querySelectorAll("#rev-preset-pills [data-rev-preset]").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#rev-preset-pills .filter-pill").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    const preset = btn.dataset.revPreset;
    const sd = document.getElementById("rev-start-date");
    const ed = document.getElementById("rev-end-date");
    const now = new Date();
    const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (preset === "TODAY") {
      if (sd) sd.value = iso(now);
      if (ed) ed.value = iso(now);
    } else if (preset === "7D") {
      const prev = new Date(now.getTime() - 6 * 86400000);
      if (sd) sd.value = iso(prev);
      if (ed) ed.value = iso(now);
    } else if (preset === "MONTH") {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      if (sd) sd.value = iso(first);
      if (ed) ed.value = iso(now);
    } else {
      if (sd) sd.value = "";
      if (ed) ed.value = "";
    }
    loadRevenue(true);
  });
});

["rev-start-date", "rev-end-date", "rev-tenant-filter"].forEach(id => {
  document.getElementById(id)?.addEventListener("change", () => loadRevenue(true));
});

function csvSafeCell(val) {
  let s = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

(function setupRevExportMenu() {
  const wrap = document.getElementById("rev-export-wrap");
  const btn = document.getElementById("btn-rev-export-menu");
  const pop = document.getElementById("rev-export-popover");
  if (!wrap || !btn || !pop) return;
  const setOpen = open => {
    pop.hidden = !open;
    btn.setAttribute("aria-expanded", String(Boolean(open)));
  };
  btn.addEventListener("click", e => { e.stopPropagation(); setOpen(pop.hidden); });
  pop.addEventListener("click", e => {
    const item = e.target.closest("[data-rev-export]");
    if (!item) return;
    setOpen(false);
    if (!revRows.length) {
      window.notifyError?.("Data Kosong", "Belum ada transaksi lunas untuk diexport.");
      return;
    }
    const fmt = item.dataset.revExport;
    const todayStr = new Date().toISOString().slice(0, 10);
    if (fmt === "xlsx") {
      if (!window.XLSX) return window.notifyError?.("Gagal", "Library Excel belum termuat.");
      const data = revRows.map(o => ({
        "No Invoice": o.id,
        "Tanggal Bayar": fmtDateTime(o.paid_at || o.created_at),
        "Puskesmas": o.tenant_name,
        "Durasi (Hari)": o.duration_days,
        "Nominal (Rp)": o.amount,
        "Pembayaran": formatPaymentMethodText(o),
        "Status": "LUNAS"
      }));
      const ws = window.XLSX.utils.json_to_sheet(data);
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, "Pendapatan");
      window.XLSX.writeFile(wb, `laporan-pendapatan-enco-${todayStr}.xlsx`);
      window.notifyToast?.("success", "Laporan Excel berhasil diunduh.");
    } else if (fmt === "pdf") {
      const JsPDF = window.jspdf?.jsPDF;
      if (!JsPDF) return window.notifyError?.("Gagal", "Library PDF belum termuat.");
      const doc = new JsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      doc.setFontSize(14);
      doc.text("Laporan Pendapatan ENCO SaaS", 14, 14);
      const totalAmt = revRows.reduce((s, o) => s + Number(o.amount || 0), 0);
      doc.setFontSize(9.5);
      doc.text(`Total Transaksi Lunas: ${revRows.length} · Total Nominal: ${fmtRupiah(totalAmt)}`, 14, 20);
      doc.autoTable({
        startY: 25,
        head: [["No. Invoice", "Tanggal Bayar", "Puskesmas", "Paket / Durasi", "Nominal", "Pembayaran", "Status"]],
        body: revRows.map(o => [o.id, fmtDateTime(o.paid_at || o.created_at), o.tenant_name, `Pro ${o.duration_days} Hari`, fmtRupiah(o.amount), formatPaymentMethodText(o), "LUNAS"]),
        styles: { fontSize: 8.5, cellPadding: 2.5 },
        headStyles: { fillColor: [37, 99, 235] }
      });
      doc.save(`laporan-pendapatan-enco-${todayStr}.pdf`);
      window.notifyToast?.("success", "Laporan PDF berhasil diunduh.");
    } else {
      const header = ["No Invoice", "Tanggal Bayar", "Puskesmas", "Durasi (Hari)", "Nominal", "Pembayaran", "Status"];
      const lines = revRows.map(o => [
        csvSafeCell(o.id),
        csvSafeCell(fmtDateTime(o.paid_at || o.created_at)),
        csvSafeCell(o.tenant_name),
        csvSafeCell(o.duration_days),
        csvSafeCell(o.amount),
        csvSafeCell(formatPaymentMethodText(o)),
        csvSafeCell("LUNAS")
      ].join(","));
      const blob = new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `laporan-pendapatan-enco-${todayStr}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      window.notifyToast?.("success", "Laporan CSV berhasil diunduh.");
    }
  });
  document.addEventListener("click", e => { if (!pop.hidden && !wrap.contains(e.target)) setOpen(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !pop.hidden) setOpen(false); });
})();

setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (window.Swal?.isVisible?.()) return;
  if (document.querySelector(".kebab-menu.is-open")) return;
  const tenantsTab = document.getElementById("tab-tenants");
  if (tenantsTab && !tenantsTab.hidden) {
    loadOverview();
    loadTenants();
  }
  if (activeDetailTenantId && modalDetail && !modalDetail.hidden) {
    refreshTenantDetail(activeDetailTenantId, { silent: true });
  }
}, 6000);

/* ── Superadmin Live Chat Inbox (Sinkron Telegram) ─────────────────────── */
(function setupAdminLiveChat() {
  const fab = document.getElementById("btn-adm-chat-toggle");
  const widget = document.getElementById("adm-chat-widget");
  const closeBtn = document.getElementById("btn-adm-chat-close");
  const convsEl = document.getElementById("adm-chat-convs");
  const threadHeadEl = document.getElementById("adm-chat-thread-head");
  const msgsEl = document.getElementById("adm-chat-messages");
  const form = document.getElementById("adm-chat-form");
  const input = document.getElementById("adm-chat-input");
  const sendBtn = document.getElementById("btn-adm-chat-send");
  if (!fab || !widget || !convsEl || !msgsEl || !form || !input) return;

  const iconOpen = fab.querySelector(".chat-fab-icon-open");
  const iconClose = fab.querySelector(".chat-fab-icon-close");
  let activeTenantId = "";
  let activeTenantName = "";
  let pollTimer = null;

  async function loadConvs() {
    try {
      const { ok, data } = await apiFetch("/api/saas/admin/chat/conversations");
      if (!ok || !data?.success) return;
      const list = data.data || [];
      if (!list.length) {
        convsEl.innerHTML = `<div class="chat-empty" style="font-size:12px;">Belum ada pesan masuk.</div>`;
        return;
      }
      convsEl.innerHTML = list.map(c => {
        const isAct = c.tenant_id === activeTenantId;
        const timeStr = c.last_at ? new Date(c.last_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : "";
        return `
          <button type="button" class="adm-chat-conv-item ${isAct ? "is-active" : ""}" data-chat-tenant="${esc(c.tenant_id)}" data-chat-name="${esc(c.tenant_name)}">
            <div class="adm-chat-conv-top">
              <strong>${esc(c.tenant_name)}</strong>
              <span>${esc(timeStr)}</span>
            </div>
            <div class="adm-chat-conv-preview">${c.last_role === "ADMIN" ? "Anda: " : ""}${esc(c.last_message || "")}</div>
          </button>
        `;
      }).join("");
    } catch (_) {}
  }

  async function loadThread(tenantId) {
    if (!tenantId) return;
    try {
      const { ok, data } = await apiFetch(`/api/saas/admin/chat/messages?tenant_id=${encodeURIComponent(tenantId)}`);
      if (!ok || !data?.success) return;
      const rows = data.data || [];
      const atBottom = msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 100;
      msgsEl.innerHTML = rows.length
        ? rows.map(m => {
            const isAdmin = String(m.sender_role || "").toUpperCase() === "ADMIN";
            const timeStr = m.created_at ? new Date(m.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : "";
            return `
              <div class="chat-bubble-row ${isAdmin ? "is-user" : "is-admin"}">
                <div class="chat-bubble ${isAdmin ? "chat-bubble--user" : "chat-bubble--admin"}">
                  <div class="chat-bubble-sender" style="color:${isAdmin ? "rgba(255,255,255,0.85)" : "#38bdf8"};">${esc(m.sender_name || (isAdmin ? "Admin" : activeTenantName))}</div>
                  <div class="chat-bubble-text">${esc(m.message || "").replace(/\n/g, "<br/>")}</div>
                  <div class="chat-bubble-time">${esc(timeStr)}</div>
                </div>
              </div>
            `;
          }).join("")
        : `<div class="chat-empty">Belum ada pesan di percakapan ini.</div>`;
      if (atBottom) msgsEl.scrollTop = msgsEl.scrollHeight;
    } catch (_) {}
  }

  function setOpen(open) {
    widget.hidden = !open;
    fab.classList.toggle("is-open", open);
    if (iconOpen) iconOpen.hidden = open;
    if (iconClose) iconClose.hidden = !open;
    if (open) {
      loadConvs();
      if (activeTenantId) loadThread(activeTenantId);
      if (!pollTimer) pollTimer = setInterval(() => {
        if (!widget.hidden && document.visibilityState === "visible") {
          loadConvs();
          if (activeTenantId) loadThread(activeTenantId);
        }
      }, 5000);
    } else if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  convsEl.addEventListener("click", e => {
    const item = e.target.closest("[data-chat-tenant]");
    if (!item) return;
    activeTenantId = item.dataset.chatTenant;
    activeTenantName = item.dataset.chatName || "Puskesmas";
    if (threadHeadEl) threadHeadEl.textContent = activeTenantName;
    input.disabled = false;
    if (sendBtn) sendBtn.disabled = false;
    convsEl.querySelectorAll(".adm-chat-conv-item").forEach(el => el.classList.toggle("is-active", el === item));
    loadThread(activeTenantId);
    input.focus();
  });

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
    if (!activeTenantId || !text) return;
    if (sendBtn) sendBtn.disabled = true;
    try {
      const { ok, data } = await apiFetch("/api/saas/admin/chat/send", {
        method: "POST",
        body: JSON.stringify({ tenant_id: activeTenantId, message: text })
      });
      if (ok && data?.success) {
        input.value = "";
        await loadThread(activeTenantId);
        await loadConvs();
      } else {
        window.notifyError?.("Gagal Membalas", data?.error || "Balasan tidak dapat dikirim.");
      }
    } finally {
      if (sendBtn) sendBtn.disabled = false;
      input.focus();
    }
  });
})();

/* ── Kode Redeem (Superadmin CRUD & Riwayat Claim) ─────────────────────── */
function generateRandomRedeemCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "ENCO-";
  for (let i = 0; i < 8; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

const rdmModalEl = document.getElementById("modal-redeem-create");
const rdmTypeEl = document.getElementById("rdm-type");
const rdmDurationFields = document.getElementById("rdm-duration-fields");
const rdmDiscountFields = document.getElementById("rdm-discount-fields");
const rdmDiscTypeEl = document.getElementById("rdm-disc-type");
const rdmDiscValEl = document.getElementById("rdm-disc-val");
const rdmDiscValLabel = document.getElementById("rdm-disc-val-label");
const rdmPresetEl = document.getElementById("rdm-days-preset");
const rdmCustomWrap = document.getElementById("rdm-days-custom-wrap");
const rdmCustomEl = document.getElementById("rdm-days-custom");

function syncRedeemFormType() {
  const isDiscount = (rdmTypeEl?.value || "DURATION") === "DISCOUNT";
  if (rdmDurationFields) rdmDurationFields.hidden = isDiscount;
  if (rdmDiscountFields) rdmDiscountFields.hidden = !isDiscount;
  const isFixed = (rdmDiscTypeEl?.value || "PERCENT") === "FIXED";
  if (rdmDiscValLabel) rdmDiscValLabel.textContent = isFixed ? "Nilai Diskon (Rp)" : "Nilai Diskon (%)";
  if (rdmDiscValEl) {
    rdmDiscValEl.min = isFixed ? "1000" : "1";
    rdmDiscValEl.max = isFixed ? "10000000" : "99";
    rdmDiscValEl.placeholder = isFixed ? "10000" : "10";
  }
}

rdmTypeEl?.addEventListener("change", syncRedeemFormType);
rdmDiscTypeEl?.addEventListener("change", syncRedeemFormType);
syncRedeemFormType();

function openRedeemCreateModal() {
  if (!rdmModalEl) return;
  rdmModalEl.hidden = false;
  requestAnimationFrame(() => rdmModalEl.classList.add("is-open"));
  setTimeout(() => document.getElementById("rdm-title")?.focus(), 80);
}

function closeRedeemCreateModal() {
  if (!rdmModalEl) return;
  rdmModalEl.classList.remove("is-open");
  setTimeout(() => {
    if (!rdmModalEl.classList.contains("is-open")) rdmModalEl.hidden = true;
  }, 180);
}

document.getElementById("btn-open-redeem-modal")?.addEventListener("click", openRedeemCreateModal);
document.getElementById("btn-close-redeem-modal")?.addEventListener("click", closeRedeemCreateModal);
document.getElementById("btn-cancel-redeem-modal")?.addEventListener("click", closeRedeemCreateModal);
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && rdmModalEl && !rdmModalEl.hidden) closeRedeemCreateModal();
});

rdmPresetEl?.addEventListener("change", () => {
  const isCustom = rdmPresetEl.value === "custom";
  if (rdmCustomWrap) rdmCustomWrap.hidden = !isCustom;
  if (!isCustom && rdmCustomEl) rdmCustomEl.value = rdmPresetEl.value;
});

document.getElementById("btn-rdm-gen")?.addEventListener("click", () => {
  const el = document.getElementById("rdm-code");
  if (el) el.value = generateRandomRedeemCode();
});

document.getElementById("btn-refresh-redeem")?.addEventListener("click", () => loadRedeemCodes());

async function loadRedeemCodes() {
  const codesBody = document.getElementById("redeem-codes-tbody");
  const claimsBody = document.getElementById("redeem-claims-tbody");
  if (!codesBody || !claimsBody) return;
  codesBody.innerHTML = `<tr><td colspan="8" class="empty-state">Memuat daftar kode redeem...</td></tr>`;
  claimsBody.innerHTML = `<tr><td colspan="7" class="empty-state">Memuat riwayat claim...</td></tr>`;
  try {
    const { ok, data } = await apiFetch("/api/saas/admin/redeem");
    if (!ok || !data?.success) throw new Error(data?.error || "Gagal memuat data kode redeem.");
    const codes = Array.isArray(data.codes) ? data.codes : [];
    const claims = Array.isArray(data.claims) ? data.claims : [];

    if (!codes.length) {
      codesBody.innerHTML = `<tr><td colspan="8" class="empty-state">Belum ada kode redeem yang dibuat.</td></tr>`;
    } else {
      codesBody.innerHTML = codes.map(c => {
        const isDiscount = String(c.redeem_type || "DURATION").toUpperCase() === "DISCOUNT";
        const isExpired = c.expires_at && new Date(c.expires_at).getTime() <= Date.now();
        const isDepleted = Number(c.used_count) >= Number(c.max_uses);
        let statusBadge = `<span class="badge badge-pro">AKTIF</span>`;
        if (!c.is_active) statusBadge = `<span class="badge badge-err">NONAKTIF</span>`;
        else if (isExpired) statusBadge = `<span class="badge badge-warn">KADALUARSA</span>`;
        else if (isDepleted) statusBadge = `<span class="badge badge-warn">HABIS</span>`;

        const typeBadge = isDiscount
          ? `<span class="badge badge-plus">DISKON</span>`
          : `<span class="badge badge-pro">DURASI</span>`;
        const benefitText = isDiscount
          ? (String(c.discount_type || "PERCENT").toUpperCase() === "FIXED"
              ? `Diskon Rp ${Number(c.discount_value || 0).toLocaleString("id-ID")}`
              : `Diskon ${Number(c.discount_value || 0)}%`)
          : `+${Number(c.duration_days)} Hari`;

        const expText = c.expires_at ? new Date(c.expires_at).toLocaleDateString("id-ID") : "∞";
        const toggleLabel = c.is_active ? "Nonaktifkan" : "Aktifkan";
        const toggleCls = c.is_active ? "btn-warning" : "btn-success";
        return `
          <tr>
            <td>
              <div style="display:flex;align-items:center;gap:6px;">
                <code style="font-weight:800;letter-spacing:0.5px;">${esc(c.code)}</code>
                <button type="button" class="btn btn-secondary btn-sm btn-rdm-copy" data-code="${esc(c.code)}" style="padding:2px 7px;font-size:11px;">Salin</button>
              </div>
            </td>
            <td>${typeBadge}</td>
            <td>${esc(c.title || "-")}</td>
            <td><strong>${esc(benefitText)}</strong></td>
            <td>${Number(c.used_count)} / ${Number(c.max_uses)}</td>
            <td>${esc(expText)}</td>
            <td>${statusBadge}</td>
            <td>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn ${toggleCls} btn-sm btn-rdm-toggle" data-id="${esc(c.id)}" data-active="${c.is_active ? 1 : 0}">${toggleLabel}</button>
                <button type="button" class="btn btn-danger btn-sm btn-rdm-del" data-id="${esc(c.id)}" data-code="${esc(c.code)}">Hapus</button>
              </div>
            </td>
          </tr>
        `;
      }).join("");

      codesBody.querySelectorAll(".btn-rdm-copy").forEach(btn => {
        btn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(btn.dataset.code || "");
            window.notifyToast?.("success", `Kode ${btn.dataset.code} disalin.`);
          } catch (_) {}
        });
      });

      codesBody.querySelectorAll(".btn-rdm-toggle").forEach(btn => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.id;
          const nextActive = btn.dataset.active === "1" ? 0 : 1;
          btn.disabled = true;
          const { ok: tOk, data: tData } = await apiFetch(`/api/saas/admin/redeem/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify({ is_active: nextActive })
          });
          if (tOk && tData?.success) {
            window.notifyToast?.("success", nextActive ? "Kode redeem diaktifkan kembali." : "Kode redeem dinonaktifkan.");
            loadRedeemCodes();
          } else {
            window.notifyError?.("Gagal", tData?.error || "Tidak dapat mengubah status kode.");
            btn.disabled = false;
          }
        });
      });

      codesBody.querySelectorAll(".btn-rdm-del").forEach(btn => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.id;
          const code = btn.dataset.code;
          const okConfirm = typeof window.Swal?.fire === "function"
            ? (await window.Swal.fire({
                icon: "warning",
                title: "Hapus Kode Redeem?",
                text: `Kode "${code}" akan dihapus permanen. Riwayat claim tetap tersimpan.`,
                showCancelButton: true,
                confirmButtonText: "Hapus",
                cancelButtonText: "Batal",
                reverseButtons: true,
                background: "#131822",
                color: "#f1f5f9",
                confirmButtonColor: "#dc2626"
              })).isConfirmed
            : confirm(`Hapus kode redeem "${code}"?`);
          if (!okConfirm) return;
          const { ok: dOk, data: dData } = await apiFetch(`/api/saas/admin/redeem/${encodeURIComponent(id)}`, {
            method: "DELETE"
          });
          if (dOk && dData?.success) {
            window.notifyToast?.("success", `Kode ${code} dihapus.`);
            loadRedeemCodes();
          } else {
            window.notifyError?.("Gagal Menghapus", dData?.error || "Tidak dapat menghapus kode.");
          }
        });
      });
    }

    if (!claims.length) {
      claimsBody.innerHTML = `<tr><td colspan="7" class="empty-state">Belum ada riwayat claim kode redeem.</td></tr>`;
    } else {
      claimsBody.innerHTML = claims.map(cl => {
        const isDiscount = String(cl.redeem_type || "DURATION").toUpperCase() === "DISCOUNT";
        const typeBadge = isDiscount
          ? `<span class="badge badge-plus">DISKON</span>`
          : `<span class="badge badge-pro">DURASI</span>`;
        const benefitBadge = isDiscount
          ? `<span class="badge badge-plus">-Rp ${Number(cl.discount_amount || 0).toLocaleString("id-ID")}</span>`
          : `<span class="badge badge-pro">+${Number(cl.duration_days)} Hari</span>`;
        const detailText = isDiscount
          ? (cl.order_id ? `Invoice ${cl.order_id}` : "Voucher Pembelian")
          : (cl.new_expires_at === "PERMANENT"
              ? "Permanen"
              : (cl.new_expires_at ? `Aktif s/d ${new Date(cl.new_expires_at).toLocaleDateString("id-ID")}` : "-"));
        return `
          <tr>
            <td>${esc(fmtDateTime(cl.claimed_at))}</td>
            <td><code style="font-weight:700;">${esc(cl.code)}</code></td>
            <td>${typeBadge}</td>
            <td>${esc(cl.tenant_name || cl.tenant_id)}</td>
            <td>${esc(cl.user_email || "-")}</td>
            <td>${benefitBadge}</td>
            <td>${esc(detailText)}</td>
          </tr>
        `;
      }).join("");
    }
  } catch (err) {
    codesBody.innerHTML = `<tr><td colspan="8" class="empty-state">${esc(err.message)}</td></tr>`;
    claimsBody.innerHTML = `<tr><td colspan="7" class="empty-state">-</td></tr>`;
  }
}

document.getElementById("redeem-create-form")?.addEventListener("submit", async e => {
  e.preventDefault();
  const code = (document.getElementById("rdm-code")?.value || "").trim();
  const redeemType = (rdmTypeEl?.value || "DURATION").toUpperCase();
  const title = (document.getElementById("rdm-title")?.value || "").trim();
  const preset = rdmPresetEl?.value || "3";
  const durationDays = preset === "custom"
    ? Math.max(1, parseInt(rdmCustomEl?.value || "3", 10) || 3)
    : Math.max(1, parseInt(preset, 10) || 3);
  const discountType = (rdmDiscTypeEl?.value || "PERCENT").toUpperCase();
  const discountValue = parseInt(rdmDiscValEl?.value || "0", 10) || 0;
  const maxUses = Math.max(1, parseInt(document.getElementById("rdm-max-uses")?.value || "1", 10) || 1);
  const expiresAt = (document.getElementById("rdm-expires")?.value || "").trim();

  const { ok, data } = await apiFetch("/api/saas/admin/redeem", {
    method: "POST",
    body: JSON.stringify({
      code,
      redeem_type: redeemType,
      title,
      duration_days: durationDays,
      discount_type: discountType,
      discount_value: discountValue,
      max_uses: maxUses,
      expires_at: expiresAt || null
    })
  });
  if (!ok || !data?.success) {
    window.notifyError?.("Gagal Membuat Kode", data?.error || "Periksa kembali input Anda.");
    return;
  }
  window.notifyToast?.("success", `Kode ${data.data.code} berhasil dibuat!`);
  e.target.reset();
  if (rdmCustomWrap) rdmCustomWrap.hidden = true;
  if (rdmPresetEl) rdmPresetEl.value = "3";
  if (rdmTypeEl) rdmTypeEl.value = "DURATION";
  syncRedeemFormType();
  closeRedeemCreateModal();
  loadRedeemCodes();
});

// ── Penarikan Dana (Withdraw) & Saldo Live iPaymu ───────────────────────────
function openWithdrawModal() {
  const modal = document.getElementById("withdraw-modal");
  const dateEl = document.getElementById("wd-date");
  if (dateEl && !dateEl.value) {
    const d = new Date();
    dateEl.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  if (modal) modal.hidden = false;
}

function closeWithdrawModal() {
  const modal = document.getElementById("withdraw-modal");
  if (modal) modal.hidden = true;
}

async function loadWithdrawals() {
  const tbody = document.getElementById("wd-tbody");
  if (!tbody) return;
  const { ok, data } = await apiFetch("/api/saas/admin/withdrawals");
  if (!ok || !data?.success) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:#f87171;padding:18px;">${esc(data?.error || "Gagal memuat riwayat penarikan.")}</td></tr>`;
    return;
  }
  const s = data.summary || {};
  lastWithdrawDeducted = Number(s.totalDeducted || 0);
  const totAmtEl = document.getElementById("wd-total-amount");
  const totCntEl = document.getElementById("wd-total-count");
  const totFeeEl = document.getElementById("wd-total-fee");
  if (totAmtEl) totAmtEl.textContent = fmtRupiah(s.totalWithdrawn || 0);
  if (totCntEl) totCntEl.textContent = `${s.count || 0} kali penarikan`;
  if (totFeeEl) totFeeEl.textContent = fmtRupiah(s.totalFee || 0);
  const wdBadge = document.getElementById("fin-badge-wd");
  if (wdBadge) wdBadge.textContent = String(s.count || 0);
  updateCombinedRevenueBanner();

  const rows = Array.isArray(data.data) ? data.data : [];
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--p-muted);padding:18px;">Belum ada catatan penarikan dana.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const scope = String(r.app_scope || "ALL").toUpperCase();
    const scopeColor = scope === "ENOK" ? "#34d399" : scope === "ENCO" ? "#38bdf8" : "#cbd5e1";
    const refNote = [r.reference_code ? `Ref: ${r.reference_code}` : "", r.note || ""].filter(Boolean).join(" · ") || "-";
    return `
      <tr>
        <td><div style="font-weight:700;font-size:12.5px;">${esc(r.id)}</div><div style="font-size:11px;color:var(--p-muted);">${esc(r.withdrawn_at || "-")}</div></td>
        <td><span style="font-weight:800;font-size:11.5px;color:${scopeColor};">${esc(scope)}</span></td>
        <td style="font-size:12.5px;">${esc(r.bank_account || "-")}</td>
        <td style="font-weight:700;color:#f8fafc;">${fmtRupiah(r.amount || 0)}</td>
        <td style="font-size:12.5px;color:#fbbf24;">${fmtRupiah(r.fee_amount || 0)}</td>
        <td style="font-size:12px;color:var(--p-muted);max-width:220px;">${esc(refNote)}</td>
        <td><button type="button" class="btn btn-danger btn-sm btn-del-wd" data-wd-id="${esc(r.id)}">Hapus</button></td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll(".btn-del-wd").forEach(btn => {
    btn.addEventListener("click", async () => {
      const wdId = btn.dataset.wdId;
      if (!wdId) return;
      const okConfirm = window.confirm(`Hapus catatan penarikan ${wdId}?`);
      if (!okConfirm) return;
      const res = await apiFetch(`/api/saas/admin/withdrawals/${encodeURIComponent(wdId)}`, { method: "DELETE" });
      if (!res.ok || !res.data?.success) {
        window.notifyError?.("Gagal Menghapus", res.data?.error || "Tidak dapat menghapus catatan penarikan.");
        return;
      }
      window.notifyToast?.("success", `Catatan ${wdId} dihapus.`);
      loadWithdrawals();
    });
  });
}

document.getElementById("btn-open-withdraw-modal")?.addEventListener("click", openWithdrawModal);
document.getElementById("btn-open-withdraw-modal-2")?.addEventListener("click", openWithdrawModal);
document.getElementById("btn-withdraw-modal-close")?.addEventListener("click", closeWithdrawModal);
document.getElementById("btn-withdraw-cancel")?.addEventListener("click", closeWithdrawModal);

// Sub-tab switcher inside Keuangan & Pendapatan
document.querySelectorAll("[data-fin-subtab]").forEach(btn => {
  btn.addEventListener("click", () => {
    const key = btn.dataset.finSubtab;
    document.querySelectorAll("[data-fin-subtab]").forEach(b => {
      const active = b.dataset.finSubtab === key;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
    });
    ["summary", "transactions", "withdrawals"].forEach(k => {
      const pane = document.getElementById(`fin-pane-${k}`);
      if (pane) pane.hidden = (k !== key);
    });
  });
});

document.getElementById("withdraw-form")?.addEventListener("submit", async e => {
  e.preventDefault();
  const saveBtn = document.getElementById("btn-withdraw-save");
  if (saveBtn) saveBtn.disabled = true;
  try {
    const payload = {
      app_scope: document.getElementById("wd-scope")?.value || "ALL",
      withdrawn_at: document.getElementById("wd-date")?.value || "",
      amount: Number(document.getElementById("wd-amount")?.value || 0),
      fee_amount: Number(document.getElementById("wd-fee")?.value || 0),
      bank_account: (document.getElementById("wd-bank")?.value || "").trim(),
      reference_code: (document.getElementById("wd-ref")?.value || "").trim(),
      note: (document.getElementById("wd-note")?.value || "").trim()
    };
    const { ok, data } = await apiFetch("/api/saas/admin/withdrawals", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    if (!ok || !data?.success) {
      window.notifyError?.("Gagal Menyimpan", data?.error || "Periksa kembali nominal penarikan.");
      return;
    }
    window.notifyToast?.("success", `Penarikan ${data.data?.id || ""} berhasil dicatat!`);
    e.target.reset();
    closeWithdrawModal();
    loadWithdrawals();
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
});

async function loadIpaymuBalance({ silent = false } = {}) {
  const btn = document.getElementById("btn-check-ipaymu-balance");
  const valEl = document.getElementById("wd-ipaymu-live");
  const subEl = document.getElementById("wd-ipaymu-live-sub");
  const prevText = btn ? btn.textContent : "";
  if (btn && !silent) { btn.disabled = true; btn.textContent = "Mengecek..."; }
  if (valEl && valEl.textContent.trim() === "-") valEl.textContent = "Memuat...";
  if (subEl && silent) subEl.textContent = "Mengambil saldo live iPaymu...";
  try {
    const { ok, data } = await apiFetch("/api/saas/admin/ipaymu/balance");
    if (!ok || !data?.success || !data.balance) {
      if (valEl) valEl.textContent = "Gagal";
      if (subEl) subEl.textContent = data?.error || "Tidak dapat menghubungi iPaymu";
      if (!silent) window.notifyError?.("Cek Saldo Gagal", data?.error || "Gagal memeriksa saldo iPaymu.");
      return;
    }
    const b = data.balance;
    if (valEl) valEl.textContent = fmtRupiah(b.merchantBalance || 0);
    if (subEl) {
      const pend = Number(b.pendingBalance || 0);
      subEl.textContent = pend > 0
        ? `Pending: ${fmtRupiah(pend)}`
        : `VA: ${b.account || "-"} · Live`;
    }
    if (!silent) window.notifyToast?.("success", `Saldo iPaymu: ${fmtRupiah(b.merchantBalance || 0)}`);
  } catch (err) {
    if (valEl) valEl.textContent = "Gagal";
    if (subEl) subEl.textContent = err?.message || "Tidak dapat menghubungi iPaymu";
    if (!silent) window.notifyError?.("Cek Saldo Gagal", err?.message || "Gagal memeriksa saldo iPaymu.");
  } finally {
    if (btn && !silent) { btn.disabled = false; btn.textContent = prevText || "Cek Saldo iPaymu"; }
  }
}

document.getElementById("btn-check-ipaymu-balance")?.addEventListener("click", () => {
  loadIpaymuBalance({ silent: false });
});
