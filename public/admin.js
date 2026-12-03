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

document.getElementById("btn-logout").addEventListener("click", () => {
  localStorage.removeItem("enco_saas_token");
  localStorage.removeItem("enco_saas_user");
  location.href = "/";
});

async function loadOverview() {
  const { ok, data } = await apiFetch("/api/saas/admin/overview");
  if (!ok || !data.success) return;
  const s = data.stats;
  document.getElementById("adm-tenants").textContent = s.totalTenants;
  document.getElementById("adm-paid").textContent = `${s.activeProCount} Aktif / ${s.expiredCount} Expired`;
  document.getElementById("adm-entries").textContent = `${s.todayEntries} / ${s.totalEntries}`;
  document.getElementById("adm-pending").textContent = s.pendingOrders;
}

async function loadTenants() {
  const { ok, data } = await apiFetch("/api/saas/admin/tenants");
  if (!ok || !data.success) return;
  document.getElementById("tenants-tbody").innerHTML = (data.data || [])
    .map(t => {
      const isExpired = Boolean(t.expires_at && new Date(t.expires_at) <= new Date());
      const stLabel = t.status !== "ACTIVE" ? "SUSPENDED" : isExpired ? "EXPIRED" : "ACTIVE";
      const stCls = stLabel === "ACTIVE" ? "badge-pro" : stLabel === "EXPIRED" ? "badge-warn" : "badge-err";
      const expStr = t.expires_at ? new Date(t.expires_at).toLocaleDateString("id-ID") : "∞";
      return `
        <tr>
          <td><strong>${t.name}</strong><br><span style="font-size:11px;color:var(--muted);">${t.faskes_code || "-"}</span></td>
          <td>${t.owner_email || "-"}</td>
          <td><span class="badge badge-pro">PRO</span></td>
          <td><span class="badge ${stCls}">${stLabel}</span></td>
          <td>${t.used_today}</td>
          <td>${t.active_devices} / ${t.max_devices}</td>
          <td>${t.total_entries}</td>
          <td>${expStr}</td>
          <td style="display:flex;gap:4px;flex-wrap:wrap;">
            <button class="btn btn-secondary btn-sm" onclick="addDays('${t.id}',1)">+1 Hari</button>
            <button class="btn btn-primary btn-sm" onclick="addDays('${t.id}',7)">+7 Hari</button>
            <button class="btn btn-success btn-sm" onclick="addDays('${t.id}',30)">+30 Hari</button>
            <button class="btn btn-danger btn-sm" onclick="toggleSuspend('${t.id}','${t.status}')">${t.status === "ACTIVE" ? "Suspend" : "Aktifkan"}</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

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
