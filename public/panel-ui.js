(function () {
  const THEME_KEY = "enco_theme";

  function applyTheme(theme) {
    const t = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch (_) {}

    const btn = document.getElementById("btn-theme-toggle");
    if (btn) {
      const sun = btn.querySelector("[data-icon-sun]");
      const moon = btn.querySelector("[data-icon-moon]");
      const lbl = btn.querySelector("[data-theme-label]");
      if (sun) sun.hidden = t === "light";
      if (moon) moon.hidden = t === "dark";
      if (lbl) lbl.textContent = t === "dark" ? "Mode Terang" : "Mode Gelap";
      btn.setAttribute("aria-label", t === "dark" ? "Ganti ke Mode Terang" : "Ganti ke Mode Gelap");
    }
  }

  const saved = (() => {
    try {
      return localStorage.getItem(THEME_KEY);
    } catch (_) {
      return null;
    }
  })();
  applyTheme(saved === "light" ? "light" : "dark");

  window.toggleEncoTheme = function () {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    applyTheme(next);
  };

  window.getEncoSwalColors = function () {
    const isLight = document.documentElement.dataset.theme === "light";
    return isLight
      ? { background: "#ffffff", color: "#0f172a", cancelButtonColor: "#64748b" }
      : { background: "#131822", color: "#f1f5f9", cancelButtonColor: "#334155" };
  };

  function setupMobileDrawer() {
    const shell = document.querySelector(".app-shell");
    const openBtn = document.getElementById("btn-mobile-menu");
    const closeBtn = document.getElementById("btn-close-sidebar");
    const backdrop = document.getElementById("sidebar-backdrop");
    if (!shell) return;

    function setOpen(open) {
      shell.classList.toggle("is-sidebar-open", Boolean(open));
      if (backdrop) backdrop.hidden = !open;
      document.body.style.overflow = open ? "hidden" : "";
    }

    openBtn?.addEventListener("click", () => setOpen(true));
    closeBtn?.addEventListener("click", () => setOpen(false));
    backdrop?.addEventListener("click", () => setOpen(false));

    document.querySelectorAll(".sidebar-nav .tab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        if (window.innerWidth < 1024) setOpen(false);
      });
    });

    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && shell.classList.contains("is-sidebar-open")) {
        setOpen(false);
      }
    });
  }

  function setupActionMenus() {
    function closeAllMenus(except = null) {
      document.querySelectorAll(".kebab-menu.is-open").forEach(m => {
        if (m !== except) {
          m.classList.remove("is-open");
          const btn = m.querySelector(".kebab-trigger");
          const dd = m.querySelector(".kebab-dropdown");
          if (btn) btn.setAttribute("aria-expanded", "false");
          if (dd) {
            dd.style.top = "";
            dd.style.left = "";
          }
        }
      });
    }

    function positionDropdown(trigger, dd) {
      const rect = trigger.getBoundingClientRect();
      dd.style.visibility = "hidden";
      dd.style.display = "flex";
      const ddRect = dd.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = rect.right - ddRect.width;
      if (left < 10) left = 10;
      if (left + ddRect.width > vw - 10) left = vw - ddRect.width - 10;
      let top = rect.bottom + 6;
      if (top + ddRect.height > vh - 12 && rect.top - ddRect.height - 6 > 10) {
        top = rect.top - ddRect.height - 6;
      }
      dd.style.left = `${Math.round(left)}px`;
      dd.style.top = `${Math.round(top)}px`;
      dd.style.display = "";
      dd.style.visibility = "";
    }

    document.addEventListener("click", e => {
      const trigger = e.target.closest(".kebab-trigger");
      if (trigger) {
        e.stopPropagation();
        const menu = trigger.closest(".kebab-menu");
        const dd = menu?.querySelector(".kebab-dropdown");
        if (!menu || !dd) return;
        const willOpen = !menu.classList.contains("is-open");
        closeAllMenus(willOpen ? menu : null);
        menu.classList.toggle("is-open", willOpen);
        trigger.setAttribute("aria-expanded", willOpen ? "true" : "false");
        if (willOpen) positionDropdown(trigger, dd);
        return;
      }
      if (!e.target.closest(".kebab-dropdown") || e.target.closest(".kebab-item")) {
        closeAllMenus();
      }
    });

    window.addEventListener("scroll", () => closeAllMenus(), true);
    window.addEventListener("resize", () => closeAllMenus());
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") closeAllMenus();
    });
  }

  function setupSidebarCollapse() {
    const shell = document.querySelector(".app-shell");
    const btn = document.getElementById("btn-collapse-sidebar");
    if (!shell || !btn) return;
    const KEY = "enco_sidebar_collapsed";
    let saved = null;
    try {
      saved = localStorage.getItem(KEY);
    } catch (_) {}
    // Default collapsed (hide) pada desktop kecuali user pernah memilih expand ("0")
    const shouldCollapse = saved !== "0" && window.innerWidth >= 1024;
    shell.classList.toggle("is-collapsed", shouldCollapse);
    btn.setAttribute("aria-expanded", String(!shouldCollapse));

    btn.addEventListener("click", () => {
      const collapsed = shell.classList.toggle("is-collapsed");
      btn.setAttribute("aria-expanded", String(!collapsed));
      try {
        localStorage.setItem(KEY, collapsed ? "1" : "0");
      } catch (_) {}
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    applyTheme(document.documentElement.dataset.theme);
    document.getElementById("btn-theme-toggle")?.addEventListener("click", window.toggleEncoTheme);
    setupMobileDrawer();
    setupSidebarCollapse();
    setupActionMenus();
  });
})();
