(function () {
  const hasSwal = () => typeof window.Swal !== "undefined";

  window.notifySuccess = function (title, text) {
    if (!hasSwal()) {
      alert(text ? `${title}\n${text}` : title);
      return Promise.resolve({ isConfirmed: true });
    }
    return window.Swal.fire({
      icon: "success",
      title,
      text: text || "",
      background: "#131317",
      color: "#f4f4f5",
      confirmButtonColor: "#05df72",
      allowOutsideClick: false,
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyError = function (title, text) {
    if (!hasSwal()) {
      alert(text ? `${title}\n${text}` : title);
      return Promise.resolve({ isConfirmed: true });
    }
    return window.Swal.fire({
      icon: "error",
      title,
      text: text || "",
      background: "#131317",
      color: "#f4f4f5",
      confirmButtonColor: "#356eff",
      allowOutsideClick: false,
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyToast = function (icon, title) {
    if (!hasSwal()) return Promise.resolve();
    return window.Swal.fire({
      toast: true,
      position: "top-end",
      icon: icon || "info",
      title,
      showConfirmButton: false,
      timer: 2600,
      timerProgressBar: true,
      background: "#131317",
      color: "#f4f4f5",
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyConfirm = function (title, text, confirmButtonText = "Ya, Lanjutkan") {
    if (!hasSwal()) {
      return Promise.resolve({ isConfirmed: confirm(text ? `${title}\n${text}` : title) });
    }
    return window.Swal.fire({
      icon: "warning",
      title,
      text: text || "",
      showCancelButton: true,
      confirmButtonText,
      cancelButtonText: "Batal",
      background: "#131317",
      color: "#f4f4f5",
      confirmButtonColor: "#356eff",
      cancelButtonColor: "#27272a",
      allowOutsideClick: false,
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.setupSessionGuard = function ({ logoutBtnId = "btn-logout", idleTimeoutMs = 3600000 } = {}) {
    const ACTIVITY_KEY = "enco_last_activity";
    let loggedOut = false;

    function clearSession() {
      localStorage.removeItem("enco_saas_token");
      localStorage.removeItem("enco_saas_user");
      localStorage.removeItem(ACTIVITY_KEY);
    }

    async function performAutoLogout() {
      if (loggedOut) return;
      loggedOut = true;
      clearSession();
      if (hasSwal()) {
        await window.Swal.fire({
          icon: "info",
          title: "Sesi Berakhir",
          text: "Anda otomatis keluar karena tidak ada aktivitas selama 1 jam.",
          confirmButtonText: "Masuk Ulang",
          background: "#131317",
          color: "#f4f4f5",
          confirmButtonColor: "#356eff",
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
        clearSession();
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
      await window.Swal.fire({
        title: "Lanjut ke Pembayaran",
        html: `
          <div style="text-align:center;">
            <div style="font-size:13px;color:#a1a1aa;margin-bottom:8px;">Invoice <code>${order.id}</code></div>
            <div style="font-size:22px;font-weight:800;color:#05df72;margin-bottom:12px;">${amountStr}</div>
            <div style="font-size:12.5px;color:#d4d4d8;line-height:1.5;">Anda akan diarahkan ke halaman iPaymu. Pilih QRIS, Virtual Account bank, e-wallet, atau gerai retail. Masa aktif bertambah otomatis setelah pembayaran terverifikasi.</div>
          </div>
        `,
        confirmButtonText: "Bayar Sekarang",
        background: "#131317",
        color: "#f4f4f5",
        confirmButtonColor: "#356eff",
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
