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

let currentEntries = [];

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
  if (res.status === 401) {
    localStorage.removeItem("enco_saas_token");
    location.href = "/";
    throw new Error("Sesi berakhir");
  }
  return { ok: res.ok, status: res.status, data };
}

document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.tab;
    ["entries", "account", "devices", "upgrade"].forEach(t => {
      document.getElementById(`tab-${t}`).hidden = t !== target;
    });
  });
});

window.setupSessionGuard?.({ logoutBtnId: "btn-logout", idleTimeoutMs: 60 * 60 * 1000 });

async function loadOverview() {
  const { ok, data } = await apiFetch("/api/saas/entitlement");
  if (!ok || !data.success) return;

  const { user, tenant, entitlement, devices, announcement } = data;
  document.getElementById("hdr-tenant-name").textContent = tenant.name;
  const roleBadge = document.getElementById("hdr-role-badge");
  if (roleBadge) {
    const isSuper = user.role === "SUPERADMIN";
    roleBadge.textContent = isSuper ? "SUPERADMIN" : "CLIENT";
    roleBadge.className = `badge ${isSuper ? "badge-pro" : "badge-plus"}`;
  }
  const badge = document.getElementById("hdr-plan-badge");
  badge.textContent = `PRO (${entitlement.status})`;
  badge.className = `badge ${entitlement.canOperate ? "badge-pro" : "badge-err"}`;

  const adminBtn = document.getElementById("btn-go-admin");
  if (adminBtn) {
    adminBtn.hidden = user.role !== "SUPERADMIN";
  }

  if (announcement) {
    const ann = document.getElementById("ann-banner");
    ann.innerHTML = `<strong>${announcement.title}:</strong> ${announcement.message}`;
    ann.hidden = false;
  }

  document.getElementById("st-plan").textContent = `${entitlement.planName} · ${entitlement.status}`;
  document.getElementById("st-expiry").textContent = entitlement.expiresAt
    ? `Berlaku s/d ${new Date(entitlement.expiresAt).toLocaleDateString("id-ID")}`
    : "Berlaku selamanya";

  const quotaEl = document.getElementById("st-quota");
  const quotaBarEl = document.getElementById("st-quota-bar");
  if (!entitlement.expiresAt) {
    quotaEl.textContent = "Selamanya (∞)";
    quotaBarEl.style.width = "100%";
    quotaBarEl.style.background = "";
  } else {
    const diffMs = new Date(entitlement.expiresAt).getTime() - Date.now();
    const daysLeft = Math.max(0, Math.ceil(diffMs / 86400000));
    if (diffMs <= 0 || entitlement.isExpired) {
      quotaEl.textContent = "0 Hari (Expired)";
      quotaBarEl.style.width = "100%";
      quotaBarEl.style.background = "#ef4444";
    } else {
      quotaEl.textContent = `${daysLeft} Hari Lagi`;
      const pct = Math.min(100, Math.max(8, Math.round((daysLeft / 30) * 100)));
      quotaBarEl.style.width = `${pct}%`;
      quotaBarEl.style.background = daysLeft <= 2 ? "#f59e0b" : "";
    }
  }

  document.getElementById("st-devices").textContent = `${devices.length} / ${entitlement.maxDevices}`;
  document.getElementById("st-parallel").textContent = `Maks. paralel: ${entitlement.maxParallel} proses`;

  // Account info
  document.getElementById("acc-pkm").textContent = tenant.name;
  document.getElementById("acc-faskes").textContent = tenant.faskes_code || "-";
  document.getElementById("acc-user").textContent = `${user.full_name} (${user.role})`;
  document.getElementById("acc-email").textContent = user.email;

  document.getElementById("acc-menus").innerHTML = Object.entries(MENU_LABELS)
    .map(([key, label]) => {
      const unlocked = entitlement.allowedMenus.includes(key);
      return `<span class="badge ${unlocked ? "badge-pro" : "badge-free"}">${unlocked ? "Aktif" : "Terkunci"} · ${label}</span>`;
    })
    .join("");

function formatDateTime24(isoStr) {
  if (!isoStr) return "-";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "-";
  const pad = n => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

  // Devices table
  const devBody = document.getElementById("devices-tbody");
  devBody.innerHTML = devices.length
    ? devices
        .map(
          d => `
          <tr>
            <td>${d.device_name}</td>
            <td><code>${d.device_id}</code></td>
            <td><code>${d.ip_address || "-"}</code></td>
            <td>${d.location || "-"}</td>
            <td>${formatDateTime24(d.last_seen_at)}</td>
            <td><button class="btn btn-danger btn-sm" onclick="kickDevice('${d.id}')">Keluarkan</button></td>
          </tr>
        `
        )
        .join("")
    : `<tr><td colspan="6" style="text-align:center;color:var(--muted);">Belum ada perangkat aktif.</td></tr>`;
}

window.kickDevice = async id => {
  await apiFetch("/api/saas/devices/kick", { method: "POST", body: JSON.stringify({ id }) });
  loadOverview();
};

async function loadEntries(q = "") {
  const { ok, data } = await apiFetch(`/api/saas/entries?limit=100&q=${encodeURIComponent(q)}`);
  if (!ok || !data.success) return;
  currentEntries = data.data || [];
  document.getElementById("st-total-entries").textContent = data.stats?.total ?? 0;
  document.getElementById("st-selesai-entries").textContent = `${data.stats?.selesai ?? 0} selesai pelayanan`;

  const tbody = document.getElementById("entries-tbody");
  tbody.innerHTML = currentEntries.length
    ? currentEntries
        .map(
          r => `
          <tr>
            <td>${new Date(r.created_at).toLocaleString("id-ID")}</td>
            <td><strong>${r.nama || "-"}</strong></td>
            <td>${r.nik || "-"}</td>
            <td>${r.kategori || "UMUM"}</td>
            <td>${r.no_tiket || "-"}</td>
            <td>${r.status_pendaftaran || "-"}</td>
            <td><span class="badge ${String(r.status_pelayanan).includes("Selesai") ? "badge-pro" : "badge-warn"}">${r.status_pelayanan || "-"}</span></td>
            <td>${r.petugas_name || "-"}</td>
          </tr>
        `
        )
        .join("")
    : `<tr><td colspan="8" style="text-align:center;color:var(--muted);">Belum ada hasil entry terekam.</td></tr>`;
}

async function loadUsers() {
  const { ok, data } = await apiFetch("/api/saas/users");
  if (!ok || !data.success) return;
  document.getElementById("users-tbody").innerHTML = (data.data || [])
    .map(
      u => `
      <tr>
        <td>${u.full_name}</td>
        <td>${u.email}</td>
        <td><span class="badge badge-plus">${u.role}</span></td>
        <td>${u.is_active ? "Aktif" : "Nonaktif"}</td>
      </tr>
    `
    )
    .join("");
}

async function loadOrders() {
  const { ok, data } = await apiFetch("/api/saas/orders");
  if (!ok || !data.success) return;
  document.getElementById("orders-tbody").innerHTML = (data.data || []).length
    ? data.data
        .map(
          o => `
          <tr>
            <td><code>${o.id}</code></td>
            <td><span class="badge badge-pro">PRO</span></td>
            <td>${o.duration_days || 30} Hari</td>
            <td>Rp ${Number(o.amount).toLocaleString("id-ID")}</td>
            <td><span class="badge ${o.status === "PAID" ? "badge-pro" : "badge-warn"}">${o.status}</span></td>
            <td>${new Date(o.created_at).toLocaleString("id-ID")}</td>
          </tr>
        `
        )
        .join("")
    : `<tr><td colspan="6" style="text-align:center;color:var(--muted);">Belum ada invoice.</td></tr>`;
}

document.getElementById("entry-search").addEventListener("input", e => {
  loadEntries(e.target.value);
});

document.getElementById("btn-export-csv").addEventListener("click", () => {
  if (!currentEntries.length) {
    window.notifyError?.("Data Kosong", "Belum ada data untuk diexport.");
    return;
  }
  const header = ["Waktu", "Nama", "NIK", "Kategori", "No Tiket", "Status Pendaftaran", "Status Pelayanan", "Petugas"];
  const rows = currentEntries.map(r => [
    r.created_at,
    `"${String(r.nama || "").replace(/"/g, '""')}"`,
    `"'${r.nik || ""}"`,
    r.kategori || "",
    r.no_tiket || "",
    r.status_pendaftaran || "",
    r.status_pelayanan || "",
    `"${String(r.petugas_name || "").replace(/"/g, '""')}"`
  ]);
  const csv = [header.join(","), ...rows.map(r => r.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `rekap-entry-enco-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  window.notifyToast?.("success", "Rekap CSV berhasil diunduh.");
});

document.getElementById("change-password-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msgEl = document.getElementById("cp-msg");
  const oldPassword = document.getElementById("cp-old").value;
  const newPassword = document.getElementById("cp-new").value;
  const confirmPassword = document.getElementById("cp-confirm").value;

  if (newPassword !== confirmPassword) {
    msgEl.className = "alert alert-err";
    msgEl.textContent = "Konfirmasi password baru tidak cocok.";
    msgEl.hidden = false;
    window.notifyError?.("Gagal", "Konfirmasi password baru tidak cocok.");
    return;
  }

  const { ok, data } = await apiFetch("/api/saas/auth/change-password", {
    method: "POST",
    body: JSON.stringify({
      old_password: oldPassword,
      new_password: newPassword,
      confirm_password: confirmPassword
    })
  });
  msgEl.className = ok ? "alert" : "alert alert-err";
  msgEl.textContent = ok ? (data.message || "Password berhasil diperbarui.") : (data.error || "Gagal mengganti password.");
  msgEl.hidden = false;
  if (ok) {
    window.notifySuccess?.("Berhasil", "Password akun berhasil diperbarui.");
    e.target.reset();
  } else {
    window.notifyError?.("Gagal", data.error || "Gagal mengganti password.");
  }
});

document.getElementById("btn-create-order").addEventListener("click", async () => {
  const msgEl = document.getElementById("order-msg");
  const { ok, data } = await apiFetch("/api/saas/orders", {
    method: "POST",
    body: JSON.stringify({
      package_code: document.getElementById("up-pkg").value
    })
  });
  msgEl.className = ok ? "alert" : "alert alert-err";
  const text = ok
    ? `Invoice ${data.order.id} (Rp ${Number(data.order.amount).toLocaleString("id-ID")}) berhasil dibuat. Silakan konfirmasi pembayaran ke Admin.`
    : (data.error || "Gagal membuat order.");
  msgEl.textContent = text;
  msgEl.hidden = false;
  if (ok) {
    if (data.qris && window.showQrisPaymentModal) {
      await window.showQrisPaymentModal({
        order: data.order,
        qris: data.qris,
        token,
        onPaid: () => { loadOverview(); loadOrders(); }
      });
    } else {
      window.notifySuccess?.("Invoice Dibuat", text);
    }
  } else {
    window.notifyError?.("Gagal Membuat Order", text);
  }
  loadOrders();
});

loadOverview();
loadEntries();
loadUsers();
loadOrders();

let livePollInFlight = false;
async function refreshDashboardLive() {
  if (livePollInFlight || document.visibilityState !== "visible") return;
  livePollInFlight = true;
  try {
    await loadOverview();
    const searchVal = document.getElementById("entry-search")?.value || "";
    await loadEntries(searchVal);
  } finally {
    livePollInFlight = false;
  }
}

setInterval(refreshDashboardLive, 3000);
window.addEventListener("focus", refreshDashboardLive);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshDashboardLive();
});
