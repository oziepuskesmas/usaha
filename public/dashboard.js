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

let forcedNoticeShown = false;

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
      if (window.Swal?.fire) {
        await window.Swal.fire({
          icon: "error",
          title,
          text: data.error,
          confirmButtonText: "OK",
          background: "#11141c",
          color: "#f8fafc",
          confirmButtonColor: "#ef4444"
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

  const { user, tenant, entitlement, devices, announcement, announcements } = data;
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

  const annList = Array.isArray(announcements) && announcements.length
    ? announcements
    : (announcement ? [announcement] : []);
  const annEl = document.getElementById("ann-banner");
  if (annEl) {
    if (annList.length) {
      const esc = s => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      annEl.innerHTML = `<div class="ann-stack">${annList.map(a => {
        const tag = a.target_type === "PERSONAL"
          ? `<span class="badge badge-warn" style="flex-shrink:0;">PERSONAL</span>`
          : `<span class="badge badge-plus" style="flex-shrink:0;">GLOBAL</span>`;
        return `<div class="ann-item-row">${tag}<div><strong>${esc(a.title)}:</strong> ${esc(a.message)}</div></div>`;
      }).join("")}</div>`;
      annEl.hidden = false;
    } else {
      annEl.hidden = true;
    }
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
  const escHtml = s => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const devBody = document.getElementById("devices-tbody");
  devBody.innerHTML = devices.length
    ? devices
        .map(
          d => `
          <tr>
            <td><strong>${escHtml(d.device_name)}</strong>${d.client_type ? `<br><span class="badge ${d.client_type === "APK" ? "badge-apk" : "badge-ext"}" style="margin-top:4px;font-size:10px;">${escHtml(d.client_type)}</span>` : ""}</td>
            <td><code>${escHtml(d.device_id)}</code>${d.hwid ? `<br><span style="font-size:11px;color:var(--muted);">HWID: <code>${escHtml(d.hwid)}</code></span>` : ""}</td>
            <td><code>${escHtml(d.ip_address || "-")}</code></td>
            <td>${escHtml(d.location || "-")}</td>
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
  const STATUS_LABEL = { PAID: "LUNAS", PENDING: "MENUNGGU", EXPIRED: "KEDALUWARSA", FAILED: "GAGAL" };
  const STATUS_CLS = { PAID: "badge-pro", PENDING: "badge-warn", EXPIRED: "badge-err", FAILED: "badge-err" };
  document.getElementById("orders-tbody").innerHTML = (data.data || []).length
    ? data.data
        .map(o => {
          const actions = o.status === "PENDING"
            ? `${o.payment_url ? `<a class="btn btn-primary btn-sm" href="${o.payment_url}">Bayar</a> ` : ""}<button class="btn btn-sm" type="button" onclick="checkOrderStatus('${o.id}')">Cek Status</button>`
            : "-";
          return `
          <tr>
            <td><code>${o.id}</code></td>
            <td><span class="badge badge-pro">PRO</span></td>
            <td>${o.duration_days || 30} Hari</td>
            <td>Rp ${Number(o.amount).toLocaleString("id-ID")}</td>
            <td><span class="badge ${STATUS_CLS[o.status] || "badge-warn"}">${STATUS_LABEL[o.status] || o.status}</span></td>
            <td>${new Date(o.created_at).toLocaleString("id-ID")}</td>
            <td>${actions}</td>
          </tr>
        `;
        })
        .join("")
    : `<tr><td colspan="7" style="text-align:center;color:var(--muted);">Belum ada invoice.</td></tr>`;
}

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

// Kembali dari halaman iPaymu: verifikasi ke server (yang cek langsung ke iPaymu).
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

  window.Swal?.fire({
    title: "Memverifikasi Pembayaran...",
    html: "Mengecek dana masuk ke iPaymu. Mohon tunggu.",
    background: "#131317",
    color: "#f4f4f5",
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
});

loadOverview();
loadEntries();
loadUsers();
loadOrders();
handlePaymentReturn();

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
