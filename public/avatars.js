(function () {
  const AVATARS = [
    { id: "f1", label: "Perempuan 1", group: "Perempuan" },
    { id: "f2", label: "Perempuan 2", group: "Perempuan" },
    { id: "f3", label: "Perempuan 3", group: "Perempuan" },
    { id: "f4", label: "Perempuan 4", group: "Perempuan" },
    { id: "f5", label: "Perempuan 5", group: "Perempuan" },
    { id: "m1", label: "Laki-laki 1", group: "Laki-laki" },
    { id: "m2", label: "Laki-laki 2", group: "Laki-laki" },
    { id: "m3", label: "Laki-laki 3", group: "Laki-laki" },
    { id: "m4", label: "Laki-laki 4", group: "Laki-laki" },
    { id: "m5", label: "Laki-laki 5", group: "Laki-laki" }
  ];

  const VALID_IDS = new Set(["default", ...AVATARS.map(a => a.id)]);

  function normalizeAvatarId(id) {
    const clean = String(id || "default").trim().toLowerCase();
    return VALID_IDS.has(clean) ? clean : "default";
  }

  function avatarUrl(id) {
    const norm = normalizeAvatarId(id);
    return norm === "default" ? "/avatars/default.svg" : `/avatars/${norm}.png`;
  }

  function applyAvatarToElement(el, id) {
    if (!el) return;
    const url = avatarUrl(id);
    el.innerHTML = `<img src="${url}" alt="Avatar" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block;" />`;
  }

  function applyAvatarToSelectors(selectors, id) {
    selectors.forEach(sel => {
      document.querySelectorAll(sel).forEach(el => applyAvatarToElement(el, id));
    });
  }

  function openAvatarPicker({ currentId = "default", onSelect } = {}) {
    const active = normalizeAvatarId(currentId);
    let selected = active;

    const existing = document.getElementById("tz-avatar-modal");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.id = "tz-avatar-modal";
    overlay.className = "modal-backdrop is-open";
    overlay.style.opacity = "1";
    overlay.style.zIndex = "9999";
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true" style="max-width:520px;">
        <div class="modal-header" style="margin-bottom:14px;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;">
          <div>
            <h3 style="margin:0;font-size:18px;">Pilih Avatar Profil</h3>
            <p class="cp-toolbar-sub" style="margin:4px 0 0;">Pilih salah satu dari 10 avatar 2D bawaan Tokozie.</p>
          </div>
          <button type="button" class="modal-close" data-av-close aria-label="Tutup">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div id="tz-avatar-grid" style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-bottom:16px;">
          ${AVATARS.map(a => `
            <button type="button" data-av-id="${a.id}" style="padding:8px 6px;border-radius:14px;border:2px solid ${a.id === selected ? "#38bdf8" : "rgba(148,163,184,0.2)"};background:${a.id === selected ? "rgba(56,189,248,0.14)" : "rgba(15,23,42,0.45)"};cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:6px;transition:all 0.16s ease;">
              <img src="${avatarUrl(a.id)}" alt="${a.label}" style="width:58px;height:58px;border-radius:14px;display:block;" />
              <span style="font-size:10.5px;font-weight:700;color:#cbd5e1;white-space:nowrap;">${a.label}</span>
            </button>
          `).join("")}
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn btn-secondary btn-sm" data-av-close>Batal</button>
          <button type="button" class="btn btn-primary btn-sm" id="tz-avatar-save">Simpan Avatar</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelectorAll("[data-av-close]").forEach(btn => btn.addEventListener("click", close));
    overlay.addEventListener("click", e => { if (e.target === overlay) close(); });

    overlay.querySelectorAll("[data-av-id]").forEach(btn => {
      btn.addEventListener("click", () => {
        selected = btn.dataset.avId;
        overlay.querySelectorAll("[data-av-id]").forEach(b => {
          const isOn = b.dataset.avId === selected;
          b.style.borderColor = isOn ? "#38bdf8" : "rgba(148,163,184,0.2)";
          b.style.background = isOn ? "rgba(56,189,248,0.14)" : "rgba(15,23,42,0.45)";
        });
      });
    });

    overlay.querySelector("#tz-avatar-save")?.addEventListener("click", async () => {
      const saveBtn = overlay.querySelector("#tz-avatar-save");
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Menyimpan..."; }
      try {
        if (typeof onSelect === "function") await onSelect(selected);
        close();
      } finally {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Simpan Avatar"; }
      }
    });
  }

  window.TOKOZIE_AVATARS = AVATARS;
  window.normalizeTokozieAvatar = normalizeAvatarId;
  window.getTokozieAvatarUrl = avatarUrl;
  window.applyTokozieAvatar = applyAvatarToElement;
  window.applyTokozieAvatars = applyAvatarToSelectors;
  window.openTokozieAvatarPicker = openAvatarPicker;

  // Auto-init & bind click-to-change avatar on ENCO (/dashboard), ENOK (/dashboardenok), and Admin (/admin)
  function autoInitAvatars() {
    const isEnok = location.pathname.startsWith("/dashboardenok");
    const userKey = isEnok ? "enok_saas_user" : "enco_saas_user";
    const tokenKey = isEnok ? "enok_saas_token" : "enco_saas_token";
    const apiPath = isEnok ? "/api/enok/auth/avatar" : "/api/saas/auth/avatar";

    const readUser = () => {
      try { return JSON.parse(localStorage.getItem(userKey) || "null") || {}; } catch (_) { return {}; }
    };
    const saveUserAvatar = (id) => {
      const u = readUser();
      u.avatar_id = id;
      u.avatarId = id;
      try { localStorage.setItem(userKey, JSON.stringify(u)); } catch (_) {}
      try { localStorage.setItem("tz_avatar_" + userKey, id); } catch (_) {}
    };

    const getCurrentId = () => {
      const u = readUser();
      return normalizeAvatarId(u.avatar_id || u.avatarId || localStorage.getItem("tz_avatar_" + userKey) || "default");
    };

    const avatarSelectors = [
      "#hdr-avatar-initials",
      "#prof-avatar-initials",
      "#acc-avatar-initials",
      ".acc-hero-avatar",
      ".profile-avatar",
      ".profile-popover-avatar"
    ];

    const renderCurrent = () => {
      const id = getCurrentId();
      applyAvatarToSelectors(avatarSelectors, id);
    };

    const ensureAvatar = (el) => {
      if (!el) return;
      const id = getCurrentId();
      const targetSrc = avatarUrl(id);
      const img = el.querySelector("img");
      if (img && img.getAttribute("src") === targetSrc) return;
      applyAvatarToElement(el, id);
    };

    const openPicker = () => {
      openAvatarPicker({
        currentId: getCurrentId(),
        onSelect: async (nextId) => {
          const token = localStorage.getItem(tokenKey) || "";
          if (token) {
            const res = await fetch(apiPath, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + token
              },
              body: JSON.stringify({ avatar_id: nextId })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
              window.notifyError?.("Gagal Menyimpan", data.error || "Tidak dapat menyimpan avatar.");
              return;
            }
          }
          saveUserAvatar(nextId);
          renderCurrent();
          window.notifyToast?.("success", "Avatar profil berhasil diperbarui!");
        }
      });
    };

    renderCurrent();
    // Re-apply immediately whenever dashboard/admin JS overwrites initials text (e.g. "OZ")
    const mo = new MutationObserver(() => {
      avatarSelectors.forEach(sel => {
        document.querySelectorAll(sel).forEach(ensureAvatar);
      });
    });
    avatarSelectors.forEach(sel => {
      document.querySelectorAll(sel).forEach(el => {
        mo.observe(el, { childList: true, characterData: true, subtree: true });
      });
    });
    setTimeout(renderCurrent, 600);
    setTimeout(renderCurrent, 1800);

    // Clickable hero avatar box in Identitas Akun
    document.querySelectorAll(".acc-hero-avatar, #acc-avatar-initials").forEach(el => {
      el.style.cursor = "pointer";
      el.title = "Klik untuk ganti avatar";
      el.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPicker();
      });
    });

    // Inject "Ganti Avatar" button into profile popover menu if present
    document.querySelectorAll(".profile-popover-actions").forEach(menu => {
      if (menu.querySelector("[data-tz-change-avatar]")) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "profile-menu-item";
      btn.setAttribute("data-tz-change-avatar", "1");
      btn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"/></svg><span>Ganti Avatar</span>`;
      btn.addEventListener("click", () => {
        openPicker();
      });
      const logoutBtn = menu.querySelector("#btn-logout");
      if (logoutBtn) menu.insertBefore(btn, logoutBtn);
      else menu.appendChild(btn);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", autoInitAvatars);
  } else {
    autoInitAvatars();
  }
})();
