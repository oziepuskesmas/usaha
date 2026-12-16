const token = localStorage.getItem("enco_saas_token");
if (!token) location.href = "/";

function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDateTime(isoStr) {
  if (!isoStr) return "-";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "-";
  const p = n => String(n).padStart(2, "0");
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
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
  if (res.status === 401 || res.status === 403) {
    if (res.status === 401) location.href = "/";
    else location.href = "/dashboard";
    throw new Error(data.error || "Akses ditolak");
  }
  return { ok: res.ok, data };
}

function switchAdminTab(target) {
  document.querySelectorAll(".tab-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.tab === target);
  });
  ["tenants", "orders", "bans", "announce"].forEach(t => {
    const el = document.getElementById(`tab-${t}`);
    if (el) el.hidden = t !== target;
  });
}

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    switchAdminTab(target);
    if (target === "bans") loadBans();
    if (target === "announce") loadAnnouncements();
  });
});

window.setupSessionGuard?.({ logoutBtnId: "btn-logout", idleTimeoutMs: 60 * 60 * 1000 });

async function loadOverview() {
  const { ok, data } = await apiFetch("/api/saas/admin/overview");
  if (!ok || !data.success) return;
  const s = data.stats;
  document.getElementById("adm-tenants").textContent = s.totalTenants;
  document.getElementById("adm-paid").textContent = `${s.activeProCount} Aktif / ${s.expiredCount} Expired`;
  document.getElementById("adm-entries").textContent = `${s.todayEntries} / ${s.totalEntries}`;
  document.getElementById("adm-pending").textContent = s.pendingOrders;
}

let tenantsCache = [];
let tenantFilter = "ALL";
let tenantSearchQuery = "";
let activeDetailTenantId = null;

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
    tbody.innerHTML = `<tr><td colspan="9" class="empty-state">Tidak ada Puskesmas yang cocok dengan filter saat ini.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map(t => {
      const isExpired = Boolean(t.expires_at && new Date(t.expires_at) <= new Date());
      const isBanned = t.status !== "ACTIVE" || Boolean(t.is_account_banned);
      const isOnline = Boolean(t.is_online);
      const stLabel = isBanned ? "BANNED" : isExpired ? "EXPIRED" : "ACTIVE";
      const stCls = stLabel === "ACTIVE" ? "badge-pro" : stLabel === "EXPIRED" ? "badge-warn" : "badge-banned";
      const expStr = t.expires_at ? new Date(t.expires_at).toLocaleDateString("id-ID") : "∞";
      const roleLabel = t.owner_role === "SUPERADMIN" ? "SUPERADMIN" : "CLIENT";
      const roleCls = roleLabel === "SUPERADMIN" ? "badge-pro" : "badge-plus";
      const onlinePill = `<span class="online-badge ${isOnline ? "is-online" : "is-offline"}"><span class="online-dot"></span>${isOnline ? "ONLINE" : "Offline"}</span>`;
      const lastHint = t.last_device_name || t.last_ip
        ? `<br><span style="font-size:10.5px;color:var(--muted);" title="Login terakhir">${esc(t.last_device_name || "-")} · ${esc(t.last_ip || "-")}</span>`
        : "";
      return `
        <tr>
          <td><strong>${esc(t.name)}</strong><br><span style="font-size:11px;color:var(--muted);">${esc(t.faskes_code || "-")}</span><br>${onlinePill}</td>
          <td>${esc(t.owner_email || "-")}<br><span class="badge ${roleCls}" style="margin-top:4px;font-size:10px;">${roleLabel}</span></td>
          <td><span class="badge badge-pro">PRO</span></td>
          <td><span class="badge ${stCls}">${stLabel}</span></td>
          <td>${t.used_today}</td>
          <td>${t.active_devices} / ${t.max_devices}${Number(t.online_devices || 0) > 0 ? ` <span style="font-size:10.5px;color:#34d399;font-weight:700;">(${t.online_devices} online)</span>` : ""}${lastHint}</td>
          <td>${t.total_entries}</td>
          <td>${expStr}</td>
          <td>
            <div class="action-row">
              <div class="dur-group" title="Tambah masa aktif">
                <button class="dur-btn" type="button" onclick="addDays('${esc(t.id)}',1)">+1H</button>
                <button class="dur-btn" type="button" onclick="addDays('${esc(t.id)}',7)">+7H</button>
                <button class="dur-btn dur-btn--green" type="button" onclick="addDays('${esc(t.id)}',30)">+30H</button>
              </div>
              <button class="btn btn-primary btn-sm" type="button" onclick="openTenantDetail('${esc(t.id)}')">Detail</button>
              <button class="btn btn-secondary btn-sm" type="button" onclick="openEditTenant('${esc(t.id)}')">Edit</button>
              ${t.owner_role !== "SUPERADMIN" ? `<button class="btn btn-warning btn-sm" type="button" onclick="kickTenantDevices('${esc(t.id)}')" title="Putuskan paksa sesi aktif akun ini">Putuskan</button>` : ""}
              <button class="btn ${isBanned ? "btn-success" : "btn-danger"} btn-sm" type="button" onclick="toggleBanAccount('${esc(t.id)}', ${isBanned ? "true" : "false"})">${isBanned ? "Unban" : "Ban Akun"}</button>
              <button class="btn btn-danger btn-sm" type="button" onclick="deleteTenant('${esc(t.id)}')">Hapus</button>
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
  await Promise.all([loadOverview(), loadTenants(), loadOrders(), loadBans(), loadAnnouncements()]);
  if (activeDetailTenantId && !document.getElementById("modal-tenant-detail")?.hidden) {
    await refreshTenantDetail(activeDetailTenantId);
  }
  window.notifyToast?.("success", "Data diperbarui.");
});

/* ── Modal Detail Akun, History Login, & Ban/Unban ─────────────────────── */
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

function renderClientTypeBadge(type) {
  const t = String(type || "EXTENSION").toUpperCase();
  const cls = t === "APK" ? "badge-apk" : t === "WEB" ? "badge-web" : "badge-ext";
  return `<span class="badge ${cls}" style="font-size:10px;">${esc(t)}</span>`;
}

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
  titleEl.textContent = `Detail Akun — ${tenant.name}`;
  subEl.textContent = `${owner?.email || "-"} · Kode Faskes: ${tenant.faskes_code || "-"} · Role: ${owner?.role || "CLIENT"}`;

  const devicesHtml = devices.length
    ? devices.map(d => {
        const hasIp = d.ip_address && d.ip_address !== "-";
        const hasHw = Boolean(d.hwid);
        const stateLabel = d.is_online
          ? `<span style="font-size:10.5px;color:#34d399;font-weight:700;">● ONLINE</span>`
          : d.is_active
            ? `<span style="font-size:10.5px;color:var(--green);">● Aktif (Idle)</span>`
            : `<span style="font-size:10.5px;color:var(--muted);">○ Keluar${d.kicked_by ? ` (${esc(d.kicked_by)})` : ""}</span>`;
        return `
          <tr>
            <td><strong>${esc(d.device_name)}</strong> ${renderClientTypeBadge(d.client_type)}<br>${stateLabel}</td>
            <td><code>${esc(d.device_id)}</code>${hasHw ? `<br><span style="font-size:11px;color:var(--muted);">HWID: <code>${esc(d.hwid)}</code></span>` : ""}</td>
            <td><code>${esc(d.ip_address || "-")}</code>${d.ip_banned ? ` <span class="badge badge-banned" style="font-size:10px;">IP BANNED</span>` : ""}<br><span style="font-size:11px;color:var(--muted);">${esc(d.location || "-")}</span></td>
            <td>${fmtDateTime(d.last_seen_at)}</td>
            <td>
              <div class="action-row">
                ${hasIp ? `<button type="button" class="btn ${d.ip_banned ? "btn-success" : "btn-danger"} btn-sm" onclick="banOrUnbanTarget('${d.ip_banned ? "unban" : "ban"}','IP','${esc(d.ip_address)}','${esc(tenant.id)}')">${d.ip_banned ? "Unban IP" : "Ban IP"}</button>` : ""}
                ${hasHw ? `<button type="button" class="btn ${d.hwid_banned ? "btn-success" : "btn-danger"} btn-sm" onclick="banOrUnbanTarget('${d.hwid_banned ? "unban" : "ban"}','HWID','${esc(d.hwid)}','${esc(tenant.id)}')">${d.hwid_banned ? "Unban HWID" : "Ban HWID"}</button>` : ""}
                ${d.is_active ? `<button type="button" class="btn btn-warning btn-sm" onclick="adminKickDevice('${esc(d.id)}')">Keluarkan</button>` : ""}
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
            <td>${fmtDateTime(h.created_at)}<br><span style="font-size:10.5px;color:var(--muted);">${esc(h.email || "-")}</span></td>
            <td><strong>${esc(h.device_name || "-")}</strong> ${renderClientTypeBadge(h.client_type)}</td>
            <td>${hasHw ? `<code>${esc(h.hwid)}</code>` : `<span style="color:var(--muted);">-</span>`}${h.hwid_banned ? ` <span class="badge badge-banned" style="font-size:10px;">BANNED</span>` : ""}</td>
            <td><code>${esc(h.ip_address || "-")}</code>${h.ip_banned ? ` <span class="badge badge-banned" style="font-size:10px;">BANNED</span>` : ""}<br><span style="font-size:11px;color:var(--muted);">${esc(h.location || "-")}</span></td>
            <td>
              <div class="action-row">
                ${hasIp ? `<button type="button" class="btn ${h.ip_banned ? "btn-success" : "btn-danger"} btn-sm" onclick="banOrUnbanTarget('${h.ip_banned ? "unban" : "ban"}','IP','${esc(h.ip_address)}','${esc(tenant.id)}')">${h.ip_banned ? "Unban IP" : "Ban IP"}</button>` : ""}
                ${hasHw ? `<button type="button" class="btn ${h.hwid_banned ? "btn-success" : "btn-danger"} btn-sm" onclick="banOrUnbanTarget('${h.hwid_banned ? "unban" : "ban"}','HWID','${esc(h.hwid)}','${esc(tenant.id)}')">${h.hwid_banned ? "Unban HWID" : "Ban HWID"}</button>` : ""}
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
          <td>${esc(b.reason || "-")}</td>
          <td>${fmtDateTime(b.updated_at)}</td>
          <td><button type="button" class="btn btn-success btn-sm" onclick="unbanById('${esc(b.id)}')">Unban</button></td>
        </tr>
      `).join("")
    : `<tr><td colspan="5" class="empty-state">Tidak ada blokir (Ban) aktif untuk akun, IP, maupun HWID terkait.</td></tr>`;

  const personalAnnHtml = announcements.length
    ? announcements.map(a => `
        <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <span class="badge ${a.is_active ? "badge-pro" : "badge-free"}" style="font-size:10px;">${a.is_active ? "Aktif" : "Nonaktif"}</span>
            <strong style="margin-left:6px;">${esc(a.title)}:</strong> <span style="color:var(--text-soft);">${esc(a.message)}</span>
          </div>
          <button type="button" class="btn btn-danger btn-sm" onclick="deleteAnnouncement('${esc(a.id)}')">Hapus</button>
        </div>
      `).join("")
    : `<div style="font-size:12px;color:var(--muted);">Belum ada pengumuman personal untuk akun ini.</div>`;

  bodyEl.innerHTML = `
    <div class="td-summary-bar">
      <div>
        <span class="badge ${is_account_banned ? "badge-banned" : "badge-pro"}">${is_account_banned ? "AKUN BANNED" : "AKUN AKTIF"}</span>
        <span class="online-badge ${is_online ? "is-online" : "is-offline"}" style="margin-left:6px;"><span class="online-dot"></span>${is_online ? "ONLINE" : "Offline"}</span>
        <span style="margin-left:8px;font-size:12.5px;color:var(--muted);">Maks. Device: <strong>${tenant.max_devices}</strong> · Masa Aktif: <strong>${tenant.expires_at ? new Date(tenant.expires_at).toLocaleDateString("id-ID") : "∞"}</strong></span>
      </div>
      <div class="action-row">
        ${owner?.role !== "SUPERADMIN" ? `<button type="button" class="btn btn-warning btn-sm" onclick="kickTenantDevices('${esc(tenant.id)}')">Putuskan Sesi</button>` : ""}
        <button type="button" class="btn btn-secondary btn-sm" onclick="jumpToPersonalAnnouncement('${esc(tenant.id)}')">+ Kirim Pengumuman Personal</button>
        <button type="button" class="btn ${is_account_banned ? "btn-success" : "btn-danger"} btn-sm" onclick="toggleBanAccount('${esc(tenant.id)}', ${is_account_banned ? "true" : "false"})">${is_account_banned ? "Unban Akun" : "Ban Akun"}</button>
      </div>
    </div>

    <div>
      <div class="td-section-title"><span>Perangkat Terdaftar (${devices.length})</span></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Perangkat</th><th>Device ID &amp; HWID</th><th>IP &amp; Lokasi</th><th>Terakhir Aktif</th><th>Aksi</th></tr></thead>
          <tbody>${devicesHtml}</tbody>
        </table>
      </div>
    </div>

    <div>
      <div class="td-section-title"><span>Riwayat Login Perangkat (100 Terbaru)</span></div>
      <div class="table-wrap" style="max-height:260px;overflow-y:auto;">
        <table>
          <thead><tr><th>Waktu &amp; Akun</th><th>Perangkat &amp; Tipe</th><th>HWID</th><th>IP &amp; Lokasi</th><th>Ban / Unban</th></tr></thead>
          <tbody>${historyHtml}</tbody>
        </table>
      </div>
    </div>

    <div>
      <div class="td-section-title"><span>Blokir Aktif Terkait Akun Ini (${bans.length})</span></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Tipe</th><th>Target</th><th>Alasan</th><th>Waktu</th><th>Aksi</th></tr></thead>
          <tbody>${bansHtml}</tbody>
        </table>
      </div>
    </div>

    <div>
      <div class="td-section-title"><span>Pengumuman Personal Akun Ini</span></div>
      <div style="display:flex;flex-direction:column;gap:6px;">${personalAnnHtml}</div>
    </div>
  `;
}

window.openTenantDetail = async id => {
  activeDetailTenantId = id;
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
    const res = await window.Swal.fire({
      title: titleLabel,
      text: `Masukkan alasan (Reason) untuk ban ${targetLabel}:`,
      input: "text",
      inputPlaceholder: "Contoh: Penyalahgunaan akun / batas pemakaian",
      inputAttributes: { maxlength: "200" },
      showCancelButton: true,
      confirmButtonText: "Ban Sekarang",
      cancelButtonText: "Batal",
      background: "#11141c",
      color: "#f8fafc",
      confirmButtonColor: "#ef4444",
      cancelButtonColor: "#334155",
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
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId);
};

/* ── Tab Daftar Blokir / Ban ────────────────────────────────────────────── */
let banFilterMode = "ACTIVE";
async function loadBans() {
  const tbody = document.getElementById("bans-tbody");
  if (!tbody) return;
  const { ok, data } = await apiFetch(`/api/saas/admin/bans${banFilterMode === "ALL" ? "?all=1" : ""}`);
  if (!ok || !data.success) return;
  const rows = data.data || [];
  tbody.innerHTML = rows.length
    ? rows.map(b => `
        <tr>
          <td><span class="badge ${b.is_active ? "badge-banned" : "badge-free"}">${esc(b.ban_type)}</span></td>
          <td><code>${esc(b.ban_value)}</code></td>
          <td>${esc(b.tenant_name || "-")}</td>
          <td>${esc(b.reason || "-")}</td>
          <td><span class="badge ${b.is_active ? "badge-err" : "badge-pro"}">${b.is_active ? "BANNED" : "UNBANNED"}</span></td>
          <td>${fmtDateTime(b.updated_at)}</td>
          <td>
            ${b.is_active
              ? `<button type="button" class="btn btn-success btn-sm" onclick="unbanById('${esc(b.id)}')">Unban</button>`
              : `<button type="button" class="btn btn-danger btn-sm" onclick="banOrUnbanTarget('ban','${esc(b.ban_type)}','${esc(b.ban_value)}','${esc(b.tenant_id || "")}')">Ban Lagi</button>`}
          </td>
        </tr>
      `).join("")
    : `<tr><td colspan="7" class="empty-state">Belum ada data blokir.</td></tr>`;
}

document.querySelectorAll("#ban-filter-pills .filter-pill").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#ban-filter-pills .filter-pill").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    banFilterMode = btn.dataset.banFilter || "ACTIVE";
    loadBans();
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
  loadOverview();
  loadTenants();
};

async function loadOrders() {
  const { ok, data } = await apiFetch("/api/saas/admin/orders");
  if (!ok || !data.success) return;
  document.getElementById("orders-tbody").innerHTML = (data.data || []).length
    ? data.data
        .map(
          o => `
          <tr>
            <td><code>${esc(o.id)}</code></td>
            <td>${esc(o.tenant_name)}</td>
            <td><span class="badge badge-pro">PRO</span></td>
            <td>${o.duration_days || 30} Hari</td>
            <td>Rp ${Number(o.amount).toLocaleString("id-ID")}</td>
            <td><span class="badge ${o.status === "PAID" ? "badge-pro" : "badge-warn"}">${esc(o.status)}</span></td>
            <td>${o.status === "PENDING" ? `<button class="btn btn-success btn-sm" onclick="approveOrder('${esc(o.id)}')">Konfirmasi &amp; Aktifkan</button>` : "-"}</td>
          </tr>
        `
        )
        .join("")
    : `<tr><td colspan="7" style="text-align:center;color:var(--muted);">Belum ada order.</td></tr>`;
}

window.approveOrder = async id => {
  await apiFetch(`/api/saas/admin/orders/${id}/approve`, { method: "POST", body: "{}" });
  loadOverview();
  loadTenants();
  loadOrders();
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
          ? `<span class="badge badge-warn">PERSONAL</span><br><span style="font-size:11px;color:var(--muted);">${esc(a.target_tenant_name || a.target_tenant_id || "-")}</span>`
          : `<span class="badge badge-plus">GLOBAL</span><br><span style="font-size:11px;color:var(--muted);">Semua Akun</span>`;
        const lvlCls = a.level === "warning" ? "badge-warn" : "badge-ext";
        return `
          <tr>
            <td>${targetHtml}</td>
            <td><span class="badge ${lvlCls}">${esc(String(a.level || "info").toUpperCase())}</span></td>
            <td><strong>${esc(a.title)}</strong><br><span style="font-size:12px;color:var(--text-soft);">${esc(a.message)}</span></td>
            <td><span class="badge ${a.is_active ? "badge-pro" : "badge-free"}">${a.is_active ? "Aktif" : "Nonaktif"}</span></td>
            <td>${fmtDateTime(a.created_at)}</td>
            <td>
              <div class="action-row">
                <button type="button" class="btn btn-secondary btn-sm" onclick="toggleAnnouncement('${esc(a.id)}')">${a.is_active ? "Nonaktifkan" : "Aktifkan"}</button>
                <button type="button" class="btn btn-danger btn-sm" onclick="deleteAnnouncement('${esc(a.id)}')">Hapus</button>
              </div>
            </td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="6" class="empty-state">Belum ada pengumuman.</td></tr>`;
}

window.toggleAnnouncement = async id => {
  const { ok, data } = await apiFetch(`/api/saas/admin/announcements/${encodeURIComponent(id)}/toggle`, {
    method: "POST",
    body: "{}"
  });
  if (!ok || !data.success) return window.notifyError?.("Gagal", data.error || "Gagal mengubah status.");
  loadAnnouncements();
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId);
};

window.deleteAnnouncement = async id => {
  const { ok, data } = await apiFetch(`/api/saas/admin/announcements/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });
  if (!ok || !data.success) return window.notifyError?.("Gagal", data.error || "Gagal menghapus pengumuman.");
  window.notifyToast?.("success", "Pengumuman dihapus.");
  loadAnnouncements();
  if (activeDetailTenantId) await refreshTenantDetail(activeDetailTenantId);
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

loadOverview();
loadTenants();
loadOrders();
loadBans();
loadAnnouncements();

setInterval(() => {
  if (document.visibilityState !== "visible") return;
  if (window.Swal?.isVisible?.()) return;
  const tenantsTab = document.getElementById("tab-tenants");
  if (tenantsTab && !tenantsTab.hidden) {
    loadOverview();
    loadTenants();
  }
  if (activeDetailTenantId && modalDetail && !modalDetail.hidden) {
    refreshTenantDetail(activeDetailTenantId, { silent: true });
  }
}, 6000);
