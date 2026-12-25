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
  const sidebar = document.querySelector(".sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const profilePopover = document.getElementById("profile-popover");
  const modalPw = document.getElementById("modal-change-pw");

  let selectedAccountType = "INSTANSI";
  let lastEntries = [];
  let enokAccess = { allowRegister: true, allowLogin: true, noticeMessage: "" };

  function applyEnokAccessBanner(mode) {
    const loginBanner = document.getElementById("access-closed-login");
    const regBanner = document.getElementById("access-closed-register");
    if (mode === "register") {
      if (loginBanner) loginBanner.hidden = true;
      if (!enokAccess.allowRegister) {
        if (regBanner) {
          regBanner.textContent = enokAccess.noticeMessage || "Pendaftaran ENOK sedang ditutup sementara.";
          regBanner.hidden = false;
        }
        registerForm.hidden = true;
      } else {
        if (regBanner) regBanner.hidden = true;
        registerForm.hidden = false;
      }
    } else {
      if (regBanner) regBanner.hidden = true;
      if (loginBanner) {
        if (!enokAccess.allowLogin) {
          loginBanner.textContent = (enokAccess.noticeMessage || "Login ENOK sedang ditutup sementara.") + " (Khusus Superadmin/Admin tetap dapat masuk.)";
          loginBanner.hidden = false;
        } else {
          loginBanner.hidden = true;
        }
      }
    }
  }

  async function fetchEnokAccessStatus() {
    try {
      const res = await fetch("/api/enok/access-status", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (data?.controls?.enok) {
        enokAccess = data.controls.enok;
        const isRegMode = tabRegBtn.classList.contains("active");
        applyEnokAccessBanner(isRegMode ? "register" : "login");
      }
    } catch (_) {}
  }

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function initials(name) {
    const clean = String(name || "EK").trim().split(/\s+/).filter(Boolean);
    if (!clean.length) return "EK";
    if (clean.length === 1) return clean[0].slice(0, 2).toUpperCase();
    return (clean[0][0] + clean[1][0]).toUpperCase();
  }

  function getToken() { return localStorage.getItem(TOKEN_KEY) || ""; }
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
    applyEnokAccessBanner(mode);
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
    const fab = document.getElementById("btn-chat-toggle");
    const cw = document.getElementById("chat-widget");
    if (fab) fab.hidden = true;
    if (cw) cw.hidden = true;
    const params = new URLSearchParams(location.search);
    if (params.get("mode") === "register") switchAuthMode("register");
  }

  function showPanel() {
    authView.hidden = true;
    panelView.hidden = false;
    const fab = document.getElementById("btn-chat-toggle");
    if (fab) fab.hidden = false;
  }

  function switchTab(tab) {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-tab") === tab);
    });
    ["account", "entries", "devices", "download"].forEach((t) => {
      const el = document.getElementById("tab-" + t);
      if (el) el.hidden = t !== tab;
    });
    const eyebrows = {
      account: "AKUN & MASA AKTIF ENOK",
      entries: "REKAM HASIL ENTRY IMUNISASI",
      devices: "PERANGKAT TERHUBUNG",
      download: "APLIKASI ANDROID ENOK"
    };
    document.getElementById("hdr-page-eyebrow").textContent = eyebrows[tab] || "CONTROL PANEL ENOK";
    if (tab === "entries") loadEntries().catch(() => {});
    if (tab === "devices") loadDevices().catch(() => {});
    if (sidebar) sidebar.classList.remove("is-open");
    if (backdrop) backdrop.hidden = true;
    if (profilePopover) profilePopover.hidden = true;
  }

  function formatDate(iso) {
    if (!iso) return "-";
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
    } catch { return iso; }
  }

  function formatDateTime(raw) {
    if (!raw) return "-";
    try {
      const s = String(raw).includes("T") ? raw : String(raw).replace(" ", "T") + "Z";
      const d = new Date(s);
      if (isNaN(d.getTime())) return raw;
      return d.toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch { return raw; }
  }

  function calcRemainingDays(expiresAt) {
    if (!expiresAt) return null;
    const ms = Date.parse(expiresAt) - Date.now();
    return Math.max(0, Math.ceil(ms / 86400000));
  }

  async function loadMe() {
    const data = await api("/api/enok/auth/me");
    const u = data.user || {};
    const st = data.stats || {};
    localStorage.setItem(USER_KEY, JSON.stringify(u));

    const displayTitle = u.institutionName || u.fullName || u.username || "Control Panel ENOK";
    const init = initials(displayTitle);
    document.getElementById("hdr-tenant-name").textContent = displayTitle;
    document.getElementById("hdr-avatar-initials").textContent = init;
    document.getElementById("prof-avatar-initials").textContent = init;
    document.getElementById("acc-avatar-initials").textContent = init;
    const isSuper = ["SUPERADMIN", "ADMIN"].includes(String(u.role || "").toUpperCase());
    const adminLink = document.getElementById("link-enok-to-admin");
    const encoLink = document.getElementById("link-enok-to-enco");
    if (adminLink) adminLink.hidden = !isSuper;
    if (encoLink) encoLink.hidden = !isSuper;
    document.getElementById("prof-name").textContent = u.fullName || u.username || "-";
    document.getElementById("prof-email").textContent = u.email || "-";
    document.getElementById("prof-role-badge").textContent = u.accountType || "PERSONAL";
    document.getElementById("prof-plan-badge").textContent = `${u.planCode || "TRIAL"} · ${u.status || "ACTIVE"}`;

    const remDays = calcRemainingDays(u.expiresAt);
    document.getElementById("lh-title").textContent = `${u.planLabel || "Trial"} · ${u.status || "ACTIVE"}`;
    document.getElementById("lh-badge").textContent = u.status || "ACTIVE";
    document.getElementById("lh-sub").textContent = u.expiresAt
      ? `Berlaku hingga ${formatDate(u.expiresAt)} · Login APK menggunakan username: ${u.username}`
      : `Login APK menggunakan username: ${u.username}`;
    document.getElementById("st-quota").textContent = remDays !== null ? `${remDays} Hari` : "Aktif";
    document.getElementById("st-quota-bar").style.width = remDays !== null ? `${Math.min(100, Math.round((remDays / 14) * 100))}%` : "100%";

    document.getElementById("st-total-entries").textContent = String(st.total ?? 0);
    document.getElementById("st-selesai-entries").textContent = `${st.success ?? 0} berhasil disimpan`;
    document.getElementById("st-plan").textContent = u.status || "ACTIVE";
    document.getElementById("st-expiry").textContent = u.expiresAt ? `s/d ${formatDate(u.expiresAt)}` : "Aktif";
    document.getElementById("st-devices").textContent = String(st.activeDevices ?? 0);
    document.getElementById("nav-devices-count").textContent = String(st.activeDevices ?? 0);
    document.getElementById("st-today-entries").textContent = String(st.today ?? 0);
    document.getElementById("st-failed-entries").textContent = `${st.failed ?? 0} gagal / perlu cek`;

    document.getElementById("acc-pkm-hero").textContent = displayTitle;
    document.getElementById("acc-role-badge").textContent = u.accountType || "PERSONAL";
    document.getElementById("acc-status-badge").textContent = `${u.planCode || "TRIAL"} · ${u.status || "ACTIVE"}`;
    document.getElementById("acc-pkm").textContent = u.accountType === "INSTANSI" ? (u.institutionName || "-") : "Personal";
    document.getElementById("acc-username").textContent = u.username || "-";
    document.getElementById("acc-user").textContent = u.fullName || "-";
    document.getElementById("acc-email").textContent = u.email || "-";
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
      `Menampilkan ${rows.length} dari ${s.total ?? 0} data · Berhasil: ${s.success ?? 0} | Gagal: ${s.failed ?? 0}`;

    const tbody = document.getElementById("entries-tbody");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">Belum ada data rekam entry imunisasi.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((r) => {
      const badge = r.status === "SUCCESS"
        ? `<span class="badge badge-pro">Berhasil</span>`
        : (r.status === "FAILED"
          ? `<span class="badge enok-badge-err">Gagal</span>`
          : `<span class="badge enok-badge-warn">Simulasi</span>`);
      const errNote = r.message && r.status === "FAILED"
        ? `<div style="font-size:11px;color:#fca5a5;margin-top:3px;">${esc(r.message)}</div>`
        : "";
      return `
        <tr>
          <td style="white-space:nowrap;">${esc(r.entryDate)}</td>
          <td><strong>${esc(r.patientName || "-")}</strong>${r.dob ? `<div style="font-size:11px;color:var(--p-muted);">${esc(r.dob)}</div>` : ""}</td>
          <td><code>${esc(r.nik || "-")}</code></td>
          <td>${esc(r.posName || "-")}</td>
          <td><div>${esc(r.vaccineName || "-")}</div><div style="font-size:11px;color:var(--p-muted);">Batch: ${esc(r.batchNo || "-")}</div></td>
          <td><span class="badge badge-plus">${esc(r.source || "BOT")}</span></td>
          <td>${badge}${errNote}</td>
          <td><button type="button" class="btn btn-danger btn-sm" data-del-entry="${r.id}">Hapus</button></td>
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
    const grid = document.getElementById("devices-grid");
    if (!rows.length) {
      grid.innerHTML = `<div class="empty-state">Belum ada perangkat terdaftar.</div>`;
      return;
    }
    grid.innerHTML = rows.map((d) => {
      const isMe = d.deviceId === curId;
      const badge = d.isActive
        ? `<span class="badge badge-pro">Aktif</span>`
        : `<span class="badge enok-badge-warn">Keluar</span>`;
      const action = d.isActive
        ? `<button type="button" class="btn btn-danger btn-sm" data-kick-dev="${esc(d.deviceId)}">${isMe ? "Logout Perangkat Ini" : "Putuskan Sesi"}</button>`
        : "";
      return `
        <div class="device-card-enok">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div>
              <strong>${esc(d.deviceName || "Perangkat")}${isMe ? " (Ini)" : ""}</strong>
              <div style="font-size:11.5px;color:var(--p-muted);">${esc(d.deviceId)}</div>
            </div>
            ${badge}
          </div>
          <div style="font-size:12.5px;color:var(--p-muted);line-height:1.6;">
            <div>Versi: ${esc(d.appVersion || "-")}</div>
            <div>IP: ${esc(d.ipAddress || "-")}</div>
            <div>Terakhir Aktif: ${esc(formatDateTime(d.lastSeenAt))}</div>
          </div>
          ${action}
        </div>
      `;
    }).join("");

    grid.querySelectorAll("[data-kick-dev]").forEach((btn) => {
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
    const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [headers.map(cell).join(",")];
    for (const r of lastEntries) {
      lines.push([r.entryDate, r.patientName, r.nik, r.dob, r.posName, r.vaccineName, r.batchNo, r.source, r.status, r.message].map(cell).join(","));
    }
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ENOK-Rekam-Entry-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Auth Events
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
      const did = localStorage.getItem("enok_web_did") || (() => {
        const id = "web-" + Math.random().toString(36).slice(2, 10);
        localStorage.setItem("enok_web_did", id);
        return id;
      })();
      const data = await api("/api/enok/auth/login", {
        method: "POST",
        body: JSON.stringify({
          identifier: document.getElementById("login-identifier").value.trim(),
          password: document.getElementById("login-password").value,
          deviceId: did,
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

  // Panel Navigation (persis ENCO)
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.getAttribute("data-tab")));
  });
  document.getElementById("kpi-card-entries").addEventListener("click", () => switchTab("entries"));
  document.getElementById("kpi-card-devices").addEventListener("click", () => switchTab("devices"));
  document.getElementById("btn-prof-account").addEventListener("click", () => switchTab("account"));

  document.getElementById("btn-collapse-sidebar").addEventListener("click", () => {
    panelView.classList.toggle("is-collapsed");
  });
  document.getElementById("btn-mobile-menu").addEventListener("click", () => {
    sidebar.classList.add("is-open");
    backdrop.hidden = false;
  });
  document.getElementById("btn-close-sidebar").addEventListener("click", () => {
    sidebar.classList.remove("is-open");
    backdrop.hidden = true;
  });
  backdrop.addEventListener("click", () => {
    sidebar.classList.remove("is-open");
    backdrop.hidden = true;
  });

  document.getElementById("btn-profile-menu").addEventListener("click", (e) => {
    e.stopPropagation();
    profilePopover.hidden = !profilePopover.hidden;
  });
  document.addEventListener("click", (e) => {
    if (!document.getElementById("profile-wrap").contains(e.target)) {
      profilePopover.hidden = true;
    }
  });

  document.getElementById("btn-theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("enok_theme", next);
    const label = document.querySelector("[data-theme-label]");
    if (label) label.textContent = next === "light" ? "Mode Gelap" : "Mode Terang";
  });

  document.getElementById("btn-logout").addEventListener("click", async () => {
    try { await api("/api/enok/auth/logout", { method: "POST" }); } catch {}
    clearSession();
    showAuth();
  });

  document.getElementById("btn-filter-apply").addEventListener("click", () => loadEntries().catch((e) => alert(e.message)));
  document.getElementById("btn-export-csv").addEventListener("click", exportEntriesCsv);
  document.getElementById("btn-devices-refresh").addEventListener("click", () => loadDevices().catch((e) => alert(e.message)));

  document.getElementById("btn-open-change-password").addEventListener("click", () => {
    document.getElementById("pw-msg").hidden = true;
    modalPw.hidden = false;
  });
  document.getElementById("btn-close-pw").addEventListener("click", () => {
    modalPw.hidden = true;
  });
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

  // ---- Floating Live Chat (Sinkron ke Admin Tokozie & Grup Telegram yang sama) ----
  const chatToggleBtn = document.getElementById("btn-chat-toggle");
  const chatCloseBtn = document.getElementById("btn-chat-close");
  const chatWidget = document.getElementById("chat-widget");
  const chatMsgsEl = document.getElementById("chat-messages");
  const chatForm = document.getElementById("chat-form");
  const chatInput = document.getElementById("chat-input");
  const chatSendBtn = document.getElementById("btn-chat-send");
  let chatPollTimer = null;

  function renderEnokChat(rows) {
    if (!chatMsgsEl) return;
    if (!rows || !rows.length) {
      chatMsgsEl.innerHTML = `<div class="chat-empty">Halo! Ada yang bisa kami bantu? Pesan Anda langsung diteruskan ke admin kami.</div>`;
      return;
    }
    const wasAtBottom = chatMsgsEl.scrollHeight - chatMsgsEl.scrollTop - chatMsgsEl.clientHeight < 60;
    chatMsgsEl.innerHTML = rows.map((m) => {
      const isAdmin = String(m.sender_role || "").toUpperCase() === "ADMIN";
      const cls = isAdmin ? "chat-bubble is-admin" : "chat-bubble is-user";
      const who = isAdmin ? "Admin" : "Anda";
      const tm = m.created_at ? new Date(m.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : "";
      return `<div class="${cls}">
        <div class="chat-meta">${esc(who)}${tm ? " · " + esc(tm) : ""}</div>
        <div class="chat-text">${esc(m.message).replace(/\n/g, "<br>")}</div>
      </div>`;
    }).join("");
    if (wasAtBottom) chatMsgsEl.scrollTop = chatMsgsEl.scrollHeight;
  }

  async function loadEnokChat() {
    if (!getToken()) return;
    try {
      const data = await api("/api/enok/chat/messages");
      renderEnokChat(data.data || []);
    } catch (_) {}
  }

  function setEnokChatOpen(open) {
    if (!chatWidget || !chatToggleBtn) return;
    chatWidget.hidden = !open;
    const icoOpen = chatToggleBtn.querySelector(".chat-fab-icon-open");
    const icoClose = chatToggleBtn.querySelector(".chat-fab-icon-close");
    if (icoOpen) icoOpen.hidden = open;
    if (icoClose) icoClose.hidden = !open;
    if (open) {
      loadEnokChat();
      if (!chatPollTimer) chatPollTimer = setInterval(loadEnokChat, 5000);
      setTimeout(() => chatInput?.focus(), 60);
    } else if (chatPollTimer) {
      clearInterval(chatPollTimer);
      chatPollTimer = null;
    }
  }

  chatToggleBtn?.addEventListener("click", () => setEnokChatOpen(chatWidget.hidden));
  chatCloseBtn?.addEventListener("click", () => setEnokChatOpen(false));
  chatInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      chatForm?.requestSubmit();
    }
  });
  chatForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = (chatInput?.value || "").trim();
    if (!text) return;
    if (chatSendBtn) chatSendBtn.disabled = true;
    try {
      await api("/api/enok/chat/send", {
        method: "POST",
        body: JSON.stringify({ message: text })
      });
      if (chatInput) chatInput.value = "";
      await loadEnokChat();
      if (chatMsgsEl) chatMsgsEl.scrollTop = chatMsgsEl.scrollHeight;
    } catch (err) {
      alert(err.message || "Gagal mengirim pesan.");
    } finally {
      if (chatSendBtn) chatSendBtn.disabled = false;
    }
  });

  // ---- Claim Redeem ENOK ----
  const modalRedeem = document.getElementById("modal-enok-redeem");
  const redeemMsg = document.getElementById("enok-redeem-msg");
  const redeemForm = document.getElementById("enok-redeem-form");
  const redeemInput = document.getElementById("enok-redeem-code");
  const redeemSubmit = document.getElementById("btn-enok-redeem-submit");

  document.getElementById("btn-open-enok-redeem")?.addEventListener("click", () => {
    if (redeemMsg) redeemMsg.hidden = true;
    if (redeemInput) redeemInput.value = "";
    if (modalRedeem) modalRedeem.hidden = false;
    setTimeout(() => redeemInput?.focus(), 60);
  });
  document.getElementById("btn-close-enok-redeem")?.addEventListener("click", () => {
    if (modalRedeem) modalRedeem.hidden = true;
  });
  redeemForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = (redeemInput?.value || "").trim();
    if (!code) return;
    if (redeemMsg) redeemMsg.hidden = true;
    if (redeemSubmit) redeemSubmit.disabled = true;
    try {
      const data = await api("/api/enok/redeem/claim", {
        method: "POST",
        body: JSON.stringify({ code })
      });
      if (redeemMsg) {
        redeemMsg.className = "enok-alert enok-alert-ok";
        redeemMsg.textContent = data.message || "Kode redeem berhasil diklaim.";
        redeemMsg.hidden = false;
      }
      if (redeemInput) redeemInput.value = "";
      await loadMe();
    } catch (err) {
      if (redeemMsg) {
        redeemMsg.className = "enok-alert enok-alert-err";
        redeemMsg.textContent = err.message || "Gagal klaim kode redeem.";
        redeemMsg.hidden = false;
      }
    } finally {
      if (redeemSubmit) redeemSubmit.disabled = false;
    }
  });

  // ---- Lonceng Pengumuman ENOK ----
  const notifWrap = document.getElementById("enok-notif-wrap");
  const notifBtn = document.getElementById("btn-enok-notif");
  const notifPop = document.getElementById("enok-notif-popover");
  const notifBadge = document.getElementById("enok-notif-badge");
  const notifSub = document.getElementById("enok-notif-sub");
  const notifList = document.getElementById("enok-notif-list");
  const READ_KEY = "enok_ann_read_at";
  let enokAnnCache = [];

  function renderEnokAnnouncements() {
    const readAtMs = Number(localStorage.getItem(READ_KEY) || 0);
    const unread = enokAnnCache.filter((a) => {
      const ms = Date.parse(a.created_at || "") || 0;
      return ms > readAtMs;
    }).length;
    if (notifBadge) {
      notifBadge.textContent = String(unread);
      notifBadge.hidden = unread <= 0;
    }
    if (notifSub) {
      notifSub.textContent = enokAnnCache.length ? `${enokAnnCache.length} pengumuman · ${unread} baru` : "Belum ada pengumuman";
    }
    if (!notifList) return;
    if (!enokAnnCache.length) {
      notifList.innerHTML = `<div class="empty-state" style="padding:18px 12px;font-size:12.5px;">Belum ada pengumuman untuk ENOK.</div>`;
      return;
    }
    notifList.innerHTML = enokAnnCache.map((a) => {
      const dt = a.created_at ? formatDateTime(a.created_at) : "";
      const scopeTag = a.app_scope === "ALL" ? "Global" : "ENOK";
      return `<div class="notif-item">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
          <strong style="font-size:12.5px;color:var(--p-text);">${esc(a.title)}</strong>
          <span class="badge badge-pro" style="font-size:9.5px;padding:2px 6px;">${scopeTag}</span>
        </div>
        <div style="font-size:12px;color:var(--p-muted);line-height:1.45;">${esc(a.message)}</div>
        ${dt ? `<div style="font-size:10.5px;color:var(--p-muted);opacity:0.75;margin-top:4px;">${esc(dt)}</div>` : ""}
      </div>`;
    }).join("");
  }

  async function loadEnokAnnouncements() {
    if (!getToken()) return;
    try {
      const data = await api("/api/enok/announcements");
      enokAnnCache = data.announcements || [];
      renderEnokAnnouncements();
    } catch (_) {}
  }

  notifBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!notifPop) return;
    const willOpen = notifPop.hidden;
    notifPop.hidden = !willOpen;
    notifBtn.setAttribute("aria-expanded", String(willOpen));
    if (profilePopover) profilePopover.hidden = true;
    if (willOpen) loadEnokAnnouncements();
  });
  document.getElementById("btn-enok-notif-read")?.addEventListener("click", () => {
    localStorage.setItem(READ_KEY, String(Date.now()));
    renderEnokAnnouncements();
  });
  document.addEventListener("click", (e) => {
    if (notifPop && !notifPop.hidden && notifWrap && !notifWrap.contains(e.target)) {
      notifPop.hidden = true;
      notifBtn?.setAttribute("aria-expanded", "false");
    }
  });

  async function tryAdminSso() {
    const adminToken = localStorage.getItem("enco_saas_token") || "";
    if (!adminToken) return false;
    try {
      const res = await fetch("/api/enok/auth/sso", {
        method: "POST",
        headers: { Authorization: "Bearer " + adminToken }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.token) {
        setSession(data.token, data.user);
        return true;
      }
    } catch (_) {}
    return false;
  }

  fetchEnokAccessStatus();
  if (getToken()) {
    showPanel();
    loadMe().then(() => { loadEntries(); loadEnokAnnouncements(); }).catch(() => {
      tryAdminSso().then((ok) => {
        if (ok) { showPanel(); loadMe().then(() => { loadEntries(); loadEnokAnnouncements(); }).catch(() => showAuth()); }
        else showAuth();
      });
    });
  } else {
    tryAdminSso().then((ok) => {
      if (ok) { showPanel(); loadMe().then(() => { loadEntries(); loadEnokAnnouncements(); }).catch(() => showAuth()); }
      else showAuth();
    });
  }
})();
