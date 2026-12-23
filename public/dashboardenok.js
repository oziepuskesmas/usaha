(function () {
  const TOKEN_KEY = "enok_saas_token";
  const USER_KEY = "enok_saas_user";

  const authView = document.getElementById("enok-auth-view");
  const panelView = document.getElementById("enok-panel-view");
  const authMsg = document.getElementById("auth-msg");
  const loginForm = document.getElementById("enok-login-form");
  const registerForm = document.getElementById("enok-register-form");
  const tabLoginBtn = document.getElementById("auth-tab-login");
  const tabRegBtn = document.getElementById("auth-tab-register");
  const regInstansiWrap = document.getElementById("reg-instansi-wrap");

  let selectedAccountType = "INSTANSI";
  let lastEntries = [];

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || "";
  }

  function setSession(token, user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user || {}));
  }

  function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  }

  function showAuthMsg(text, isOk = false) {
    authMsg.textContent = text;
    authMsg.className = "enok-alert " + (isOk ? "enok-alert-ok" : "enok-alert-err");
    authMsg.hidden = !text;
  }

  function switchAuthMode(mode) {
    showAuthMsg("");
    if (mode === "register") {
      tabRegBtn.classList.add("active");
      tabLoginBtn.classList.remove("active");
      registerForm.hidden = false;
      loginForm.hidden = true;
    } else {
      tabLoginBtn.classList.add("active");
      tabRegBtn.classList.remove("active");
      loginForm.hidden = false;
      registerForm.hidden = true;
    }
  }

  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    const token = getToken();
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== "/api/enok/auth/login") {
      clearSession();
      showAuth();
      throw new Error(data.error || "Sesi berakhir, silakan login ulang.");
    }
    if (!res.ok || data.success === false) {
      throw new Error(data.error || `Gagal (${res.status})`);
    }
    return data;
  }

  function showAuth() {
    panelView.hidden = true;
    authView.hidden = false;
    const params = new URLSearchParams(location.search);
    if (params.get("mode") === "register") switchAuthMode("register");
  }

  function showPanel() {
    authView.hidden = true;
    panelView.hidden = false;
  }

  function formatDate(iso) {
    if (!iso) return "-";
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
    } catch {
      return iso;
    }
  }

  function formatDateTime(raw) {
    if (!raw) return "-";
    try {
      const s = String(raw).includes("T") ? raw : String(raw).replace(" ", "T") + "Z";
      const d = new Date(s);
      if (isNaN(d.getTime())) return raw;
      return d.toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch {
      return raw;
    }
  }

  async function loadMe() {
    const data = await api("/api/enok/auth/me");
    const u = data.user || {};
    const st = data.stats || {};
    localStorage.setItem(USER_KEY, JSON.stringify(u));

    document.getElementById("hdr-title").textContent = u.institutionName || u.fullName || u.username || "Dashboard ENOK";
    const statusBadge = document.getElementById("hdr-status-badge");
    const profBadge = document.getElementById("prof-status-badge");
    const isOk = u.status === "ACTIVE";
    const badgeCls = "enok-badge " + (isOk ? "enok-badge-ok" : "enok-badge-warn");
    statusBadge.className = badgeCls;
    statusBadge.textContent = u.status || "ACTIVE";
    profBadge.className = badgeCls;
    profBadge.textContent = u.status || "ACTIVE";

    document.getElementById("kpi-total").textContent = String(st.total ?? 0);
    document.getElementById("kpi-success").textContent = String(st.success ?? 0);
    document.getElementById("kpi-failed").textContent = String(st.failed ?? 0);
    document.getElementById("kpi-today").textContent = String(st.today ?? 0);

    document.getElementById("prof-details").innerHTML = `
      <div><span style="color:#6ee7b7aa;">Nama:</span> <strong>${esc(u.fullName)}</strong></div>
      <div><span style="color:#6ee7b7aa;">Username (APK):</span> <strong>${esc(u.username)}</strong></div>
      <div><span style="color:#6ee7b7aa;">Email:</span> ${esc(u.email)}</div>
      <div><span style="color:#6ee7b7aa;">Tipe Akun:</span> ${esc(u.accountType === "INSTANSI" ? "Instansi (" + (u.institutionName || "-") + ")" : "Personal")}</div>
      <div><span style="color:#6ee7b7aa;">Paket:</span> <strong>${esc(u.planLabel)}</strong></div>
      <div><span style="color:#6ee7b7aa;">Masa Aktif Hingga:</span> ${esc(u.expiresAt ? formatDate(u.expiresAt) : "Tidak dibatasi")}</div>
      <div><span style="color:#6ee7b7aa;">Perangkat Aktif:</span> ${esc(st.activeDevices ?? 0)}</div>
    `;
  }

  async function loadEntries() {
    const q = document.getElementById("f-q").value.trim();
    const status = document.getElementById("f-status").value;
    const from = document.getElementById("f-from").value;
    const to = document.getElementById("f-to").value;

    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (status) params.set("status", status);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    params.set("limit", "200");

    const data = await api("/api/enok/entries?" + params.toString());
    const rows = data.entries || [];
    lastEntries = rows;
    const s = data.summary || {};

    document.getElementById("entries-summary").textContent =
      `Menampilkan ${rows.length} dari ${s.total ?? 0} data — Berhasil: ${s.success ?? 0} | Gagal: ${s.failed ?? 0}`;

    const tbody = document.getElementById("entries-tbody");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:#6ee7b7aa;padding:24px;">Belum ada data rekam entry imunisasi.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((r) => {
      const badge = r.status === "SUCCESS"
        ? `<span class="enok-badge enok-badge-ok">Berhasil</span>`
        : (r.status === "FAILED"
          ? `<span class="enok-badge enok-badge-err">Gagal</span>`
          : `<span class="enok-badge enok-badge-warn">Simulasi</span>`);
      const errNote = r.message ? `<div style="font-size:11px;color:#fca5a5;margin-top:3px;">${esc(r.message)}</div>` : "";
      return `
        <tr>
          <td style="white-space:nowrap;">${esc(r.entryDate)}</td>
          <td>
            <div style="font-weight:700;color:#ecfdf5;">${esc(r.patientName || "-")}</div>
            <div style="font-size:11.5px;color:#6ee7b7aa;">${esc(r.nik || "-")}${r.dob ? " • " + esc(r.dob) : ""}</div>
          </td>
          <td>${esc(r.posName || "-")}</td>
          <td>
            <div>${esc(r.vaccineName || "-")}</div>
            <div style="font-size:11px;color:#6ee7b7aa;">Batch: ${esc(r.batchNo || "-")}</div>
          </td>
          <td>${esc(r.source || "BOT")}</td>
          <td>${badge}${errNote}</td>
          <td>
            <button type="button" class="enok-btn enok-btn-danger enok-btn-sm" data-del-entry="${r.id}">Hapus</button>
          </td>
        </tr>
      `;
    }).join("");

    tbody.querySelectorAll("[data-del-entry]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Hapus data rekam entry ini?")) return;
        const id = btn.getAttribute("data-del-entry");
        await api("/api/enok/entries?id=" + encodeURIComponent(id), { method: "DELETE" });
        await Promise.all([loadEntries(), loadMe()]);
      });
    });
  }

  async function loadDevices() {
    const data = await api("/api/enok/devices");
    const rows = data.devices || [];
    const curId = data.currentDeviceId || "";
    const tbody = document.getElementById("devices-tbody");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#6ee7b7aa;padding:20px;">Belum ada perangkat terdaftar.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map((d) => {
      const status = d.isActive
        ? `<span class="enok-badge enok-badge-ok">Aktif</span>`
        : `<span class="enok-badge enok-badge-warn">Keluar</span>`;
      const isMe = d.deviceId === curId;
      const action = d.isActive
        ? `<button type="button" class="enok-btn enok-btn-danger enok-btn-sm" data-kick-dev="${esc(d.deviceId)}">${isMe ? "Logout" : "Putuskan"}</button>`
        : `<span style="color:#6ee7b766;font-size:12px;">-</span>`;
      return `
        <tr>
          <td>
            <div style="font-weight:700;color:#ecfdf5;">${esc(d.deviceName || "Perangkat")}${isMe ? " <small style='color:#34d399;'>(Ini)</small>" : ""}</div>
            <div style="font-size:11px;color:#6ee7b788;">${esc(d.deviceId)}</div>
          </td>
          <td>${esc(d.appVersion || "-")}</td>
          <td>${esc(d.ipAddress || "-")}</td>
          <td style="white-space:nowrap;">${esc(formatDateTime(d.lastSeenAt))}</td>
          <td>${status}</td>
          <td>${action}</td>
        </tr>
      `;
    }).join("");

    tbody.querySelectorAll("[data-kick-dev]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const deviceId = btn.getAttribute("data-kick-dev");
        if (!confirm("Putuskan sesi perangkat ini?")) return;
        await api("/api/enok/devices/kick", { method: "POST", body: JSON.stringify({ deviceId }) });
        if (deviceId === curId) {
          clearSession();
          showAuth();
          return;
        }
        await Promise.all([loadDevices(), loadMe()]);
      });
    });
  }

  function exportEntriesCsv() {
    if (!lastEntries.length) {
      alert("Tidak ada data untuk diexport.");
      return;
    }
    const headers = ["Tanggal", "Nama Sasaran", "NIK", "Tanggal Lahir", "Pos Imunisasi", "Vaksin", "Batch", "Sumber", "Status", "Keterangan"];
    const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [headers.map(csvCell).join(",")];
    for (const r of lastEntries) {
      lines.push([
        r.entryDate, r.patientName, r.nik, r.dob, r.posName, r.vaccineName, r.batchNo, r.source, r.status, r.message
      ].map(csvCell).join(","));
    }
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ENOK-Rekam-Entry-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Event bindings
  tabLoginBtn.addEventListener("click", () => switchAuthMode("login"));
  tabRegBtn.addEventListener("click", () => switchAuthMode("register"));

  document.querySelectorAll(".enok-type-card").forEach((card) => {
    card.addEventListener("click", () => {
      document.querySelectorAll(".enok-type-card").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      selectedAccountType = card.getAttribute("data-type") || "PERSONAL";
      regInstansiWrap.hidden = selectedAccountType !== "INSTANSI";
    });
  });

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showAuthMsg("");
    const btn = document.getElementById("btn-login-submit");
    btn.disabled = true;
    try {
      const data = await api("/api/enok/auth/login", {
        method: "POST",
        body: JSON.stringify({
          identifier: document.getElementById("login-identifier").value.trim(),
          password: document.getElementById("login-password").value,
          deviceId: "web-" + (localStorage.getItem("enok_web_did") || (() => {
            const id = Math.random().toString(36).slice(2, 10);
            localStorage.setItem("enok_web_did", id);
            return id;
          })()),
          deviceName: "Web Browser"
        })
      });
      setSession(data.token, data.user);
      showPanel();
      await Promise.all([loadMe(), loadEntries()]);
    } catch (err) {
      showAuthMsg(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  registerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showAuthMsg("");
    const btn = document.getElementById("btn-register-submit");
    btn.disabled = true;
    try {
      const data = await api("/api/enok/auth/register", {
        method: "POST",
        body: JSON.stringify({
          accountType: selectedAccountType,
          institutionName: document.getElementById("reg-institution").value.trim(),
          fullName: document.getElementById("reg-fullname").value.trim(),
          username: document.getElementById("reg-username").value.trim(),
          email: document.getElementById("reg-email").value.trim(),
          phone: document.getElementById("reg-phone").value.trim(),
          password: document.getElementById("reg-password").value
        })
      });
      setSession(data.token, data.user);
      showPanel();
      await Promise.all([loadMe(), loadEntries()]);
    } catch (err) {
      showAuthMsg(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  document.querySelectorAll(".enok-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-tab");
      document.querySelectorAll(".enok-nav-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      ["account", "entries", "devices", "download"].forEach((t) => {
        document.getElementById("tab-" + t).hidden = t !== tab;
      });
      const eyebrows = {
        account: "RINGKASAN AKUN ENOK",
        entries: "RIWAYAT & EXPORT REKAM DATA",
        devices: "MANAJEMEN PERANGKAT",
        download: "INFORMASI APLIKASI ANDROID"
      };
      document.getElementById("hdr-eyebrow").textContent = eyebrows[tab] || "ENOK PANEL";
      if (tab === "entries") loadEntries().catch(() => {});
      if (tab === "devices") loadDevices().catch(() => {});
      document.getElementById("enok-sidebar").classList.remove("open");
      document.getElementById("enok-backdrop").classList.remove("open");
    });
  });

  document.getElementById("btn-enok-menu").addEventListener("click", () => {
    document.getElementById("enok-sidebar").classList.add("open");
    document.getElementById("enok-backdrop").classList.add("open");
  });
  document.getElementById("enok-backdrop").addEventListener("click", () => {
    document.getElementById("enok-sidebar").classList.remove("open");
    document.getElementById("enok-backdrop").classList.remove("open");
  });

  document.getElementById("btn-enok-logout").addEventListener("click", async () => {
    try { await api("/api/enok/auth/logout", { method: "POST" }); } catch {}
    clearSession();
    showAuth();
  });

  document.getElementById("btn-filter-apply").addEventListener("click", () => loadEntries().catch((e) => alert(e.message)));
  document.getElementById("btn-export-csv").addEventListener("click", exportEntriesCsv);
  document.getElementById("btn-devices-refresh").addEventListener("click", () => loadDevices().catch((e) => alert(e.message)));

  document.getElementById("enok-pw-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = document.getElementById("pw-msg");
    msg.hidden = true;
    try {
      const data = await api("/api/enok/auth/change-password", {
        method: "POST",
        body: JSON.stringify({
          oldPassword: document.getElementById("pw-old").value,
          newPassword: document.getElementById("pw-new").value
        })
      });
      msg.className = "enok-alert enok-alert-ok";
      msg.textContent = data.message || "Password berhasil diubah.";
      msg.hidden = false;
      e.target.reset();
    } catch (err) {
      msg.className = "enok-alert enok-alert-err";
      msg.textContent = err.message;
      msg.hidden = false;
    }
  });

  // Init
  if (getToken()) {
    showPanel();
    loadMe().then(() => loadEntries()).catch(() => showAuth());
  } else {
    showAuth();
  }
})();
