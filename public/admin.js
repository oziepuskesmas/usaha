const token = localStorage.getItem("enco_saas_token");
if (!token) location.href = "/";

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

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.tab;
    ["tenants", "orders", "announce"].forEach(t => {
      document.getElementById(`tab-${t}`).hidden = t !== target;
    });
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

function renderTenantsTable() {
  const q = tenantSearchQuery.trim().toLowerCase();
  const filtered = tenantsCache.filter(t => {
    const isExpired = Boolean(t.expires_at && new Date(t.expires_at) <= new Date());
    const stLabel = t.status !== "ACTIVE" ? "SUSPENDED" : isExpired ? "EXPIRED" : "ACTIVE";
    if (tenantFilter !== "ALL" && stLabel !== tenantFilter) return false;
    if (q) {
      const hay = `${t.name || ""} ${t.faskes_code || ""} ${t.owner_email || ""}`.toLowerCase();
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
      const stLabel = t.status !== "ACTIVE" ? "SUSPENDED" : isExpired ? "EXPIRED" : "ACTIVE";
      const stCls = stLabel === "ACTIVE" ? "badge-pro" : stLabel === "EXPIRED" ? "badge-warn" : "badge-err";
      const expStr = t.expires_at ? new Date(t.expires_at).toLocaleDateString("id-ID") : "∞";
      const roleLabel = t.owner_role === "SUPERADMIN" ? "SUPERADMIN" : "CLIENT";
      const roleCls = roleLabel === "SUPERADMIN" ? "badge-pro" : "badge-plus";
      return `
        <tr>
          <td><strong>${t.name}</strong><br><span style="font-size:11px;color:var(--muted);">${t.faskes_code || "-"}</span></td>
          <td>${t.owner_email || "-"}<br><span class="badge ${roleCls}" style="margin-top:4px;font-size:10px;">${roleLabel}</span></td>
          <td><span class="badge badge-pro">PRO</span></td>
          <td><span class="badge ${stCls}">${stLabel}</span></td>
          <td>${t.used_today}</td>
          <td>${t.active_devices} / ${t.max_devices}</td>
          <td>${t.total_entries}</td>
          <td>${expStr}</td>
          <td>
            <div class="action-row">
              <div class="dur-group" title="Tambah masa aktif">
                <button class="dur-btn" type="button" onclick="addDays('${t.id}',1)">+1H</button>
                <button class="dur-btn" type="button" onclick="addDays('${t.id}',7)">+7H</button>
                <button class="dur-btn dur-btn--green" type="button" onclick="addDays('${t.id}',30)">+30H</button>
              </div>
              <button class="btn btn-secondary btn-sm" type="button" onclick="openEditTenant('${t.id}')">Edit</button>
              <button class="btn btn-danger btn-sm" type="button" onclick="toggleSuspend('${t.id}','${t.status}')">${t.status === "ACTIVE" ? "Suspend" : "Aktifkan"}</button>
              <button class="btn btn-danger btn-sm" type="button" onclick="deleteTenant('${t.id}')">Hapus</button>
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
  await Promise.all([loadOverview(), loadTenants(), loadOrders()]);
  window.notifyToast?.("success", "Data diperbarui.");
});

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

window.toggleSuspend = async (id, curStatus) => {
  const nextStatus = curStatus === "ACTIVE" ? "SUSPENDED" : "ACTIVE";
  await apiFetch(`/api/saas/admin/tenants/${id}/update`, {
    method: "POST",
    body: JSON.stringify({ status: nextStatus })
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
            <td><code>${o.id}</code></td>
            <td>${o.tenant_name}</td>
            <td><span class="badge badge-pro">PRO</span></td>
            <td>${o.duration_days || 30} Hari</td>
            <td>Rp ${Number(o.amount).toLocaleString("id-ID")}</td>
            <td><span class="badge ${o.status === "PAID" ? "badge-pro" : "badge-warn"}">${o.status}</span></td>
            <td>${o.status === "PENDING" ? `<button class="btn btn-success btn-sm" onclick="approveOrder('${o.id}')">Konfirmasi &amp; Aktifkan</button>` : "-"}</td>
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

document.getElementById("ann-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msgEl = document.getElementById("ann-msg");
  const { ok, data } = await apiFetch("/api/saas/admin/announcements", {
    method: "POST",
    body: JSON.stringify({
      title: document.getElementById("ann-title").value,
      message: document.getElementById("ann-body").value
    })
  });
  msgEl.className = ok ? "alert" : "alert alert-err";
  msgEl.textContent = ok ? "Pengumuman berhasil dipublikasikan." : (data.error || "Gagal.");
  msgEl.hidden = false;
  if (ok) {
    window.notifySuccess?.("Terkirim", "Pengumuman berhasil dipublikasikan.");
    e.target.reset();
  } else {
    window.notifyError?.("Gagal", data.error || "Gagal mempublikasikan pengumuman.");
  }
});

loadOverview();
loadTenants();
loadOrders();
