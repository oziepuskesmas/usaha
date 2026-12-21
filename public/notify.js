(function () {
  const hasSwal = () => typeof window.Swal !== "undefined";
  const themeColors = () => {
    if (typeof window.getEncoSwalColors === "function") return window.getEncoSwalColors();
    const isLight = document.documentElement.dataset.theme === "light";
    return isLight
      ? { background: "#ffffff", color: "#0f172a", cancelButtonColor: "#64748b" }
      : { background: "#131822", color: "#f1f5f9", cancelButtonColor: "#334155" };
  };

  window.notifySuccess = function (title, text) {
    if (!hasSwal()) {
      alert(text ? `${title}\n${text}` : title);
      return Promise.resolve({ isConfirmed: true });
    }
    const tc = themeColors();
    return window.Swal.fire({
      icon: "success",
      title,
      text: text || "",
      background: tc.background,
      color: tc.color,
      confirmButtonColor: "#047857",
      allowOutsideClick: false,
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyError = function (title, text) {
    if (!hasSwal()) {
      alert(text ? `${title}\n${text}` : title);
      return Promise.resolve({ isConfirmed: true });
    }
    const tc = themeColors();
    return window.Swal.fire({
      icon: "error",
      title,
      text: text || "",
      background: tc.background,
      color: tc.color,
      confirmButtonColor: "#2563eb",
      allowOutsideClick: false,
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyToast = function (icon, title) {
    if (!hasSwal()) return Promise.resolve();
    const tc = themeColors();
    return window.Swal.fire({
      toast: true,
      position: "top-end",
      icon: icon || "info",
      title,
      showConfirmButton: false,
      timer: 2600,
      timerProgressBar: true,
      background: tc.background,
      color: tc.color,
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyConfirm = function (title, text, confirmButtonText = "Ya, Lanjutkan") {
    if (!hasSwal()) {
      return Promise.resolve({ isConfirmed: confirm(text ? `${title}\n${text}` : title) });
    }
    const tc = themeColors();
    const isDanger = /keluar|hapus|ban|suspend|tolak|cabut/i.test(`${title} ${confirmButtonText}`);
    return window.Swal.fire({
      icon: "warning",
      title,
      text: text || "",
      showCancelButton: true,
      confirmButtonText,
      cancelButtonText: "Batal",
      reverseButtons: true,
      background: tc.background,
      color: tc.color,
      confirmButtonColor: isDanger ? "#dc2626" : "#2563eb",
      cancelButtonColor: tc.cancelButtonColor,
      allowOutsideClick: false,
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.setupSessionGuard = function ({ logoutBtnId = "btn-logout", idleTimeoutMs = 3600000 } = {}) {
    const ACTIVITY_KEY = "enco_last_activity";
    let loggedOut = false;

    async function clearSession() {
      const currentToken = localStorage.getItem("enco_saas_token");
      localStorage.removeItem("enco_saas_token");
      localStorage.removeItem("enco_saas_user");
      localStorage.removeItem(ACTIVITY_KEY);
      try {
        await fetch("/api/saas/auth/logout", {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: currentToken ? { Authorization: `Bearer ${currentToken}` } : {}
        });
      } catch (_) {}
    }

    async function performAutoLogout() {
      if (loggedOut) return;
      loggedOut = true;
      await clearSession();
      if (hasSwal()) {
        const tc = themeColors();
        await window.Swal.fire({
          icon: "info",
          title: "Sesi Berakhir",
          text: "Anda otomatis keluar karena tidak ada aktivitas selama 1 jam.",
          confirmButtonText: "Masuk Ulang",
          background: tc.background,
          color: tc.color,
          confirmButtonColor: "#2563eb",
          allowOutsideClick: false,
          customClass: { popup: "enco-swal-popup" }
        });
      } else {
        alert("Sesi berakhir karena tidak ada aktivitas selama 1 jam.");
      }
      location.href = "/";
    }

    const initialLast = Number(localStorage.getItem(ACTIVITY_KEY) || 0);
    if (initialLast && Date.now() - initialLast >= idleTimeoutMs) {
      performAutoLogout();
      return;
    }

    let lastWrite = Date.now();
    localStorage.setItem(ACTIVITY_KEY, String(lastWrite));

    function markActive() {
      if (loggedOut) return;
      const now = Date.now();
      if (now - lastWrite >= 5000) {
        lastWrite = now;
        localStorage.setItem(ACTIVITY_KEY, String(now));
      }
    }

    ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "click"].forEach(evt => {
      window.addEventListener(evt, markActive, { passive: true });
    });

    setInterval(() => {
      const last = Number(localStorage.getItem(ACTIVITY_KEY) || lastWrite);
      if (Date.now() - last >= idleTimeoutMs) {
        performAutoLogout();
      }
    }, 15000);

    const logoutBtn = document.getElementById(logoutBtnId);
    if (logoutBtn) {
      logoutBtn.addEventListener("click", async () => {
        const res = await window.notifyConfirm(
          "Keluar Akun?",
          "Anda yakin ingin keluar dari Control Panel?",
          "Ya, Keluar"
        );
        if (!res?.isConfirmed) return;
        loggedOut = true;
        await clearSession();
        window.notifyToast?.("success", "Anda telah keluar dari akun.");
        setTimeout(() => { location.href = "/"; }, 450);
      });
    }
  };

  // ── iPaymu: arahkan ke halaman bayar (QRIS, VA bank, e-wallet, retail) ──
  window.startIpaymuPayment = async function ({ order, payment }) {
    if (!payment?.url) return false;
    const amountStr = "Rp " + Number(order.amount || 0).toLocaleString("id-ID");
    if (hasSwal()) {
      const tc = themeColors();
      const subColor = document.documentElement.dataset.theme === "light" ? "#475569" : "#94a3b8";
      const bodyColor = document.documentElement.dataset.theme === "light" ? "#334155" : "#cbd5e1";
      const amtColor = document.documentElement.dataset.theme === "light" ? "#047857" : "#34d399";
      await window.Swal.fire({
        title: "Lanjut ke Pembayaran",
        html: `
          <div style="text-align:center;">
            <div style="font-size:13px;color:${subColor};margin-bottom:8px;">Invoice <code>${order.id}</code></div>
            <div style="font-size:22px;font-weight:800;color:${amtColor};margin-bottom:12px;">${amountStr}</div>
            <div style="font-size:12.5px;color:${bodyColor};line-height:1.5;">Anda akan diarahkan ke halaman iPaymu. Pilih QRIS, Virtual Account bank, e-wallet, atau gerai retail. Masa aktif bertambah otomatis setelah pembayaran terverifikasi.</div>
          </div>
        `,
        confirmButtonText: "Bayar Sekarang",
        background: tc.background,
        color: tc.color,
        confirmButtonColor: "#2563eb",
        allowOutsideClick: false,
        customClass: { popup: "enco-swal-popup" }
      });
    }
    location.href = payment.url;
    return true;
  };

  // Minta server memverifikasi ke iPaymu. Server tidak percaya status dari browser.
  window.verifyOrderPayment = async function (orderId, token, trxId = "") {
    const r = await fetch(`/api/saas/orders/${encodeURIComponent(orderId)}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(trxId ? { trx_id: trxId } : {})
    });
    const d = await r.json().catch(() => ({}));
    return { ok: r.ok, ...d };
  };
})();
