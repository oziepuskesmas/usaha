function formatRupiah(num) {
  if (!num) return "Gratis";
  return "Rp " + Number(num).toLocaleString("id-ID");
}

function getDeviceId() {
  let id = localStorage.getItem("enco_web_device_id");
  if (!id) {
    id = "web-" + (crypto.randomUUID ? crypto.randomUUID() : Date.now());
    localStorage.setItem("enco_web_device_id", id);
  }
  return id;
}

async function detectWebClientLabel() {
  const ua = navigator.userAgent || "";
  let browser = "Browser";
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
  else if (/Chrome\//.test(ua)) browser = "Chrome";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Safari\//.test(ua)) browser = "Safari";

  try {
    if (navigator.userAgentData?.getHighEntropyValues) {
      const hints = await navigator.userAgentData.getHighEntropyValues(["model", "platform", "platformVersion"]);
      const model = String(hints?.model || "").trim();
      const plat = String(hints?.platform || navigator.userAgentData.platform || "").trim();
      if (plat === "Android") return `${model || "Android"} · ${browser} Web`;
      if (plat === "Windows") {
        const major = parseInt(String(hints?.platformVersion || "0").split(".")[0], 10) || 0;
        return `${major >= 13 ? "Windows 11 PC" : "Windows PC"} · ${browser} Web`;
      }
      if (plat === "macOS") return `macOS Desktop · ${browser} Web`;
      if (plat) return `${plat} · ${browser} Web`;
    }
  } catch (_) {}

  if (/Android/i.test(ua)) {
    const m = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build\/|\))/i);
    return `${m ? m[1].trim() : "Android"} · ${browser} Web`;
  }
  if (/Windows/i.test(ua)) return `Windows PC · ${browser} Web`;
  if (/Macintosh|Mac OS X/i.test(ua)) return `macOS Desktop · ${browser} Web`;
  if (/Linux/i.test(ua)) return `Linux Desktop · ${browser} Web`;
  return `Web Browser (${browser})`;
}

async function getWebHwid() {
  try {
    const parts = [
      navigator.platform || "",
      String(navigator.hardwareConcurrency || ""),
      String(navigator.deviceMemory || ""),
      `${screen?.width || 0}x${screen?.height || 0}x${screen?.colorDepth || 0}`,
      Intl.DateTimeFormat().resolvedOptions().timeZone || ""
    ];
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      if (gl) {
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        if (dbg) parts.push(String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || ""));
      }
    } catch (_) {}
    const enc = new TextEncoder().encode(parts.join("|"));
    const dig = await crypto.subtle.digest("SHA-256", enc);
    const hex = Array.from(new Uint8Array(dig), b => b.toString(16).padStart(2, "0")).join("").slice(0, 20).toUpperCase();
    return `WEB-${hex}`;
  } catch (_) {
    return getDeviceId();
  }
}

const CHECK_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

const modalLogin = document.getElementById("modal-login");
const modalRegister = document.getElementById("modal-register");

const regModalBox = document.getElementById("register-modal-box");
const regStepTerms = document.getElementById("reg-step-terms");
const regStepForm = document.getElementById("reg-step-form");
const regStepPlans = document.getElementById("reg-step-plans");
const regTermsScroll = document.getElementById("reg-terms-scroll");
const regTermsHint = document.getElementById("reg-terms-hint");
const regTermsAgreeLabel = document.getElementById("reg-terms-agree-label");
const regTermsCheck = document.getElementById("reg-terms-check");
const btnRegTermsDecline = document.getElementById("btn-reg-terms-decline");
const btnRegTermsAccept = document.getElementById("btn-reg-terms-accept");
let regTermsHasScrolledBottom = false;

function openModal(el) {
  el.hidden = false;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      el.classList.add("is-open");
    });
  });
}

function closeModal(el) {
  el.classList.remove("is-open");
  setTimeout(() => {
    if (!el.classList.contains("is-open")) el.hidden = true;
  }, 240);
}

const regProvinceEl = document.getElementById("reg-province");
const regRegencyField = document.getElementById("field-regency");
const regRegencyEl = document.getElementById("reg-regency");
const regDistrictField = document.getElementById("field-district");
const regDistrictEl = document.getElementById("reg-district");
const regPkmField = document.getElementById("field-puskesmas");
const regPkmEl = document.getElementById("reg-pkm");
let provincesLoaded = false;

const searchableRegistry = new Map();

function closeAllSearchable(exceptWrap = null) {
  for (const { wrap, panel } of searchableRegistry.values()) {
    if (wrap !== exceptWrap) {
      wrap.classList.remove("is-open");
      panel.hidden = true;
    }
  }
}

document.addEventListener("click", e => {
  if (!e.target.closest(".ss-wrap")) closeAllSearchable();
});

function renderSearchableList(selectEl, query = "") {
  const entry = searchableRegistry.get(selectEl);
  if (!entry) return;
  const { listEl } = entry;
  const q = query.trim().toLowerCase();
  listEl.innerHTML = "";
  let totalRendered = 0;

  const appendOption = (opt, container) => {
    if (!opt.value) return;
    if (q && !opt.textContent.toLowerCase().includes(q)) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ss-option" + (opt.value === selectEl.value ? " is-selected" : "");
    btn.textContent = opt.textContent;
    btn.addEventListener("click", () => {
      selectEl.value = opt.value;
      closeAllSearchable();
      syncSearchableSelect(selectEl);
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    });
    container.appendChild(btn);
    totalRendered++;
  };

  for (const child of selectEl.children) {
    if (child.tagName === "OPTGROUP") {
      const groupWrap = document.createElement("div");
      let groupCount = 0;
      for (const opt of child.children) {
        const before = totalRendered;
        appendOption(opt, groupWrap);
        if (totalRendered > before) groupCount++;
      }
      if (groupCount > 0) {
        const lbl = document.createElement("div");
        lbl.className = "ss-group";
        lbl.textContent = child.label;
        listEl.appendChild(lbl);
        listEl.appendChild(groupWrap);
      }
    } else if (child.tagName === "OPTION") {
      appendOption(child, listEl);
    }
  }

  if (totalRendered === 0) {
    const empty = document.createElement("div");
    empty.className = "ss-empty";
    empty.textContent = q ? `Tidak ditemukan "${query}"` : "Belum ada data";
    listEl.appendChild(empty);
  }
}

function syncSearchableSelect(selectEl) {
  const entry = searchableRegistry.get(selectEl);
  if (!entry) return;
  const { trigger, triggerText, searchInput } = entry;
  const selectedOpt = selectEl.options[selectEl.selectedIndex];
  const hasVal = Boolean(selectEl.value && selectedOpt);
  triggerText.textContent = hasVal ? selectedOpt.textContent : (selectEl.options[0]?.textContent || "Pilih...");
  triggerText.classList.toggle("is-placeholder", !hasVal);
  trigger.disabled = selectEl.disabled;
  renderSearchableList(selectEl, searchInput.value || "");
}

function initSearchableSelect(selectEl, searchPlaceholder) {
  if (!selectEl || searchableRegistry.has(selectEl)) return;
  const wrap = document.createElement("div");
  wrap.className = "ss-wrap";
  selectEl.parentNode.insertBefore(wrap, selectEl);
  selectEl.classList.add("ss-native");
  selectEl.tabIndex = -1;
  wrap.appendChild(selectEl);

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "ss-trigger";
  const triggerText = document.createElement("span");
  triggerText.className = "ss-trigger-text is-placeholder";
  trigger.appendChild(triggerText);
  trigger.insertAdjacentHTML(
    "beforeend",
    `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;opacity:.75;"><polyline points="6 9 12 15 18 9"/></svg>`
  );

  const panel = document.createElement("div");
  panel.className = "ss-panel";
  panel.hidden = true;
  panel.innerHTML = `<div class="ss-search-wrap"><input type="text" class="ss-search" placeholder="${searchPlaceholder}" /></div><div class="ss-list"></div>`;

  wrap.appendChild(trigger);
  wrap.appendChild(panel);

  const searchInput = panel.querySelector(".ss-search");
  const listEl = panel.querySelector(".ss-list");

  trigger.addEventListener("click", () => {
    if (selectEl.disabled) return;
    const willOpen = panel.hidden;
    closeAllSearchable(willOpen ? wrap : null);
    panel.hidden = !willOpen;
    wrap.classList.toggle("is-open", willOpen);
    if (willOpen) {
      searchInput.value = "";
      renderSearchableList(selectEl, "");
      setTimeout(() => searchInput.focus(), 10);
    }
  });

  searchInput.addEventListener("input", () => {
    renderSearchableList(selectEl, searchInput.value);
  });

  searchableRegistry.set(selectEl, { wrap, trigger, triggerText, panel, searchInput, listEl });
  syncSearchableSelect(selectEl);
}

initSearchableSelect(regProvinceEl, "Cari provinsi...");
initSearchableSelect(regRegencyEl, "Cari kab / kota...");
initSearchableSelect(regDistrictEl, "Cari kecamatan...");
initSearchableSelect(regPkmEl, "Cari instansi / puskesmas...");

function resetSelect(selectEl, fieldEl, placeholder) {
  selectEl.innerHTML = `<option value="">${placeholder}</option>`;
  selectEl.value = "";
  selectEl.disabled = true;
  if (fieldEl) fieldEl.hidden = true;
  syncSearchableSelect(selectEl);
}

function escHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function ensureProvincesLoaded() {
  if (provincesLoaded || !regProvinceEl) return;
  try {
    const res = await fetch("/api/saas/wilayah/provinces");
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || "Gagal memuat provinsi");
    regProvinceEl.innerHTML = `<option value="">-- Pilih Provinsi --</option>` +
      data.items.map(p => `<option value="${escHtml(p.id)}" data-name="${escHtml(p.name)}">${escHtml(p.name)}</option>`).join("");
    provincesLoaded = true;
    syncSearchableSelect(regProvinceEl);
  } catch (err) {
    regProvinceEl.innerHTML = `<option value="">Gagal memuat provinsi (${escHtml(err.message)})</option>`;
    syncSearchableSelect(regProvinceEl);
  }
}

regProvinceEl?.addEventListener("change", async () => {
  const provId = regProvinceEl.value;
  resetSelect(regRegencyEl, regRegencyField, "-- Pilih Kab / Kota --");
  resetSelect(regDistrictEl, regDistrictField, "-- Pilih Kecamatan --");
  resetSelect(regPkmEl, regPkmField, "-- Pilih Instansi / Puskesmas --");
  if (!provId) return;

  regRegencyField.hidden = false;
  regRegencyEl.innerHTML = `<option value="">Memuat Kab / Kota...</option>`;
  syncSearchableSelect(regRegencyEl);
  try {
    const res = await fetch(`/api/saas/wilayah/regencies?province_id=${encodeURIComponent(provId)}`);
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || "Gagal memuat Kab/Kota");
    regRegencyEl.innerHTML = `<option value="">-- Pilih Kab / Kota --</option>` +
      data.items.map(r => `<option value="${escHtml(r.id)}" data-name="${escHtml(r.name)}">${escHtml(r.name)}</option>`).join("");
    regRegencyEl.disabled = false;
    syncSearchableSelect(regRegencyEl);
  } catch (err) {
    regRegencyEl.innerHTML = `<option value="">Gagal memuat (${err.message})</option>`;
    syncSearchableSelect(regRegencyEl);
  }
});

regRegencyEl?.addEventListener("change", async () => {
  const regId = regRegencyEl.value;
  resetSelect(regDistrictEl, regDistrictField, "-- Pilih Kecamatan --");
  resetSelect(regPkmEl, regPkmField, "-- Pilih Instansi / Puskesmas --");
  if (!regId) return;

  regDistrictField.hidden = false;
  regDistrictEl.innerHTML = `<option value="">Memuat Kecamatan...</option>`;
  syncSearchableSelect(regDistrictEl);
  try {
    const res = await fetch(`/api/saas/wilayah/districts?regency_id=${encodeURIComponent(regId)}`);
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || "Gagal memuat Kecamatan");
    regDistrictEl.innerHTML = `<option value="">-- Pilih Kecamatan --</option>` +
      data.items.map(d => `<option value="${escHtml(d.id)}" data-name="${escHtml(d.name)}">${escHtml(d.name)}</option>`).join("");
    regDistrictEl.disabled = false;
    syncSearchableSelect(regDistrictEl);
  } catch (err) {
    regDistrictEl.innerHTML = `<option value="">Gagal memuat (${err.message})</option>`;
    syncSearchableSelect(regDistrictEl);
  }
});

const regStepType = document.getElementById("reg-step-type");
const regSelectedTypeBadge = document.getElementById("reg-selected-type-badge");
const rowInstansiType = document.getElementById("row-instansi-type");
const regAccountTypeEl = document.getElementById("reg-account-type");
const regInstansiTypeEl = document.getElementById("reg-instansi-type");
const fieldInstansiType = document.getElementById("field-instansi-type");
const fieldPersonalName = document.getElementById("field-personal-name");
const fieldHospital = document.getElementById("field-hospital");
const fieldPersonalAddress = document.getElementById("field-personal-address");
const regFullnameEl = document.getElementById("reg-fullname");
const regHospitalNameEl = document.getElementById("reg-hospital-name");
const regAddressEl = document.getElementById("reg-address");

function syncRegisterAccountTypeUI() {
  const accType = regAccountTypeEl?.value || "INSTANSI";
  const instType = regInstansiTypeEl?.value || "PUSKESMAS";
  const isPersonal = accType === "PERSONAL";
  const isHospital = !isPersonal && instType === "RUMAH_SAKIT";
  const isPuskesmas = !isPersonal && instType === "PUSKESMAS";

  if (rowInstansiType) rowInstansiType.hidden = isPersonal;
  if (fieldInstansiType) fieldInstansiType.hidden = isPersonal;
  if (regSelectedTypeBadge) {
    regSelectedTypeBadge.textContent = isPersonal ? "Personal" : "Instansi";
    regSelectedTypeBadge.className = isPersonal ? "badge badge-pro" : "badge badge-plus";
  }
  if (fieldPersonalName) fieldPersonalName.hidden = !isPersonal;
  if (fieldPersonalAddress) fieldPersonalAddress.hidden = !isPersonal;
  if (fieldHospital) fieldHospital.hidden = !isHospital;
  if (regPkmField) {
    if (!isPuskesmas) regPkmField.hidden = true;
    else if (regDistrictEl?.value) regPkmField.hidden = false;
  }
  if (regFullnameEl) regFullnameEl.required = isPersonal;
  if (regAddressEl) regAddressEl.required = isPersonal;
  if (regHospitalNameEl) regHospitalNameEl.required = isHospital;
  if (regPkmEl) regPkmEl.required = isPuskesmas;
}

regAccountTypeEl?.addEventListener("change", syncRegisterAccountTypeUI);
regInstansiTypeEl?.addEventListener("change", syncRegisterAccountTypeUI);
syncRegisterAccountTypeUI();

document.querySelectorAll("[data-pick-account]").forEach(btn => {
  btn.addEventListener("click", () => {
    const chosen = btn.dataset.pickAccount === "PERSONAL" ? "PERSONAL" : "INSTANSI";
    if (regAccountTypeEl) regAccountTypeEl.value = chosen;
    syncRegisterAccountTypeUI();
    document.getElementById("reg-msg").hidden = true;
    if (regStepType) regStepType.hidden = true;
    regStepForm.hidden = false;
    regStepPlans.hidden = true;
    ensureProvincesLoaded();
    if (window.turnstile) window.turnstile.reset("#reg-turnstile");
  });
});

document.getElementById("btn-reg-back-type")?.addEventListener("click", () => {
  document.getElementById("reg-msg").hidden = true;
  regStepForm.hidden = true;
  regStepPlans.hidden = true;
  if (regStepType) regStepType.hidden = false;
});

regDistrictEl?.addEventListener("change", async () => {
  const regId = regRegencyEl.value;
  const provName = regProvinceEl.options[regProvinceEl.selectedIndex]?.dataset?.name || "";
  const regName = regRegencyEl.options[regRegencyEl.selectedIndex]?.dataset?.name || "";
  const distOpt = regDistrictEl.options[regDistrictEl.selectedIndex];
  const distName = distOpt?.dataset?.name || "";
  resetSelect(regPkmEl, regPkmField, "-- Pilih Instansi / Puskesmas --");
  if (!regDistrictEl.value) return;
  const accType = regAccountTypeEl?.value || "INSTANSI";
  const instType = regInstansiTypeEl?.value || "PUSKESMAS";
  if (accType !== "INSTANSI" || instType !== "PUSKESMAS") return;

  regPkmField.hidden = false;
  regPkmEl.innerHTML = `<option value="">Memuat Instansi / Puskesmas...</option>`;
  syncSearchableSelect(regPkmEl);
  try {
    const qs = new URLSearchParams({
      regency_id: regId,
      province_name: provName,
      regency_name: regName,
      district_name: distName
    });
    const res = await fetch(`/api/saas/wilayah/puskesmas?${qs.toString()}`);
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || "Gagal memuat Puskesmas");
    if (!data.items.length) {
      regPkmEl.innerHTML = `<option value="">Tidak ada data Puskesmas di wilayah ini</option>`;
      syncSearchableSelect(regPkmEl);
      return;
    }
    const matched = data.items.filter(i => i.is_district_match);
    const others = data.items.filter(i => !i.is_district_match);
    let html = `<option value="">-- Pilih Instansi / Puskesmas --</option>`;
    if (matched.length) {
      html += `<optgroup label="Kecamatan ${escHtml(distName)}">` +
        matched.map(p => `<option value="${escHtml(p.unit_kerja)}" data-code="${escHtml(p.kode_instansi)}">${escHtml(p.unit_kerja)} (${escHtml(p.kode_instansi)})</option>`).join("") +
        `</optgroup>`;
    }
    if (others.length) {
      html += `<optgroup label="Puskesmas Lainnya di ${escHtml(regName)}">` +
        others.map(p => `<option value="${escHtml(p.unit_kerja)}" data-code="${escHtml(p.kode_instansi)}">${escHtml(p.unit_kerja)} (${escHtml(p.kode_instansi)})</option>`).join("") +
        `</optgroup>`;
    }
    regPkmEl.innerHTML = html;
    regPkmEl.disabled = false;
    syncSearchableSelect(regPkmEl);
  } catch (err) {
    regPkmEl.innerHTML = `<option value="">Gagal memuat (${err.message})</option>`;
    syncSearchableSelect(regPkmEl);
  }
});

function syncRegTermsControls() {
  if (regTermsCheck) regTermsCheck.disabled = !regTermsHasScrolledBottom;
  if (regTermsAgreeLabel) regTermsAgreeLabel.classList.toggle("is-disabled", !regTermsHasScrolledBottom);
  if (btnRegTermsDecline) btnRegTermsDecline.disabled = !regTermsHasScrolledBottom;
  if (btnRegTermsAccept) btnRegTermsAccept.disabled = !regTermsHasScrolledBottom || !regTermsCheck?.checked;
  if (regTermsHint) {
    regTermsHint.classList.toggle("is-ready", regTermsHasScrolledBottom);
    regTermsHint.innerHTML = regTermsHasScrolledBottom
      ? `<span>✓ Anda sudah membaca hingga akhir. Centang kotak di bawah untuk setuju, atau klik Tolak untuk membatalkan.</span>`
      : `<span>↓ Gulir teks di atas sampai bagian paling bawah untuk mengaktifkan kotak centang dan tombol.</span>`;
  }
}

function checkRegTermsScrolledToBottom() {
  if (!regTermsScroll || regTermsHasScrolledBottom) return;
  const reachedBottom = regTermsScroll.scrollTop + regTermsScroll.clientHeight >= regTermsScroll.scrollHeight - 16;
  if (reachedBottom) {
    regTermsHasScrolledBottom = true;
    syncRegTermsControls();
  }
}

function resetRegTermsStep() {
  regTermsHasScrolledBottom = false;
  if (regTermsScroll) regTermsScroll.scrollTop = 0;
  if (regTermsCheck) regTermsCheck.checked = false;
  syncRegTermsControls();
}

regTermsScroll?.addEventListener("scroll", checkRegTermsScrolledToBottom, { passive: true });
regTermsCheck?.addEventListener("change", syncRegTermsControls);

btnRegTermsDecline?.addEventListener("click", () => {
  if (!regTermsHasScrolledBottom) return;
  closeModal(modalRegister);
  window.notifyToast?.("info", "Pendaftaran dibatalkan karena Syarat & Ketentuan ditolak.");
});

btnRegTermsAccept?.addEventListener("click", () => {
  if (!regTermsHasScrolledBottom || !regTermsCheck?.checked) return;
  if (regStepTerms) regStepTerms.hidden = true;
  if (regStepType) regStepType.hidden = false;
  regStepForm.hidden = true;
  regStepPlans.hidden = true;
});

function openRegisterFlow() {
  regModalBox.classList.remove("modal-box--wide");
  resetRegTermsStep();
  if (regStepTerms) regStepTerms.hidden = false;
  if (regStepType) regStepType.hidden = Boolean(regStepTerms);
  regStepForm.hidden = true;
  regStepPlans.hidden = true;
  document.getElementById("reg-msg").hidden = true;
  ensureProvincesLoaded();
  openModal(modalRegister);
  requestAnimationFrame(() => {
    requestAnimationFrame(checkRegTermsScrolledToBottom);
  });
}


document.getElementById("btn-open-login")?.addEventListener("click", () => openModal(modalLogin));
document.getElementById("hero-btn-login")?.addEventListener("click", () => openModal(modalLogin));
document.getElementById("btn-open-register")?.addEventListener("click", openRegisterFlow);
document.getElementById("hero-btn-register")?.addEventListener("click", openRegisterFlow);

document.querySelectorAll("[data-close-modal]").forEach(btn => {
  btn.addEventListener("click", () => {
    const target = document.getElementById(btn.dataset.closeModal);
    if (target) closeModal(target);
  });
});

let appliedRegVoucher = null;
let lastLoadedModalPlans = [];

function renderPlansGridPrices(voucher) {
  const grid = document.getElementById("plans-grid");
  if (!grid || !lastLoadedModalPlans.length) return;
  lastLoadedModalPlans.forEach(p => {
    const tag = grid.querySelector(`.price-tag[data-pkg-price="${p.code}"]`);
    if (!tag) return;
    const disc = voucher?.pricing?.[p.code];
    if (disc && disc.discountAmount > 0) {
      tag.innerHTML = `<div style="font-size:13px;color:var(--muted);text-decoration:line-through;font-weight:600;margin-bottom:2px;">${formatRupiah(disc.originalAmount)}</div>${formatRupiah(disc.finalAmount)}<span class="price-sub"> / ${p.days} hari</span>`;
    } else {
      tag.innerHTML = `${formatRupiah(p.price)}<span class="price-sub"> / ${p.days} hari</span>`;
    }
  });
}

document.getElementById("btn-reg-voucher-apply")?.addEventListener("click", async () => {
  const input = document.getElementById("reg-voucher-input");
  const msgEl = document.getElementById("reg-voucher-msg");
  const clearBtn = document.getElementById("btn-reg-voucher-clear");
  const code = (input?.value || "").trim();
  const token = localStorage.getItem("enco_saas_token");
  if (!code) {
    if (msgEl) { msgEl.style.color = "#f87171"; msgEl.textContent = "Masukkan kode voucher terlebih dahulu."; msgEl.hidden = false; }
    return;
  }
  if (!token) {
    if (msgEl) { msgEl.style.color = "#f87171"; msgEl.textContent = "Sesi belum aktif. Silakan lanjut ke Control Panel."; msgEl.hidden = false; }
    return;
  }
  try {
    const res = await fetch("/api/saas/redeem/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code, mode: "DISCOUNT" })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      appliedRegVoucher = null;
      renderPlansGridPrices(null);
      if (clearBtn) clearBtn.hidden = true;
      if (msgEl) { msgEl.style.color = "#f87171"; msgEl.textContent = data.error || "Voucher tidak valid."; msgEl.hidden = false; }
      return;
    }
    appliedRegVoucher = data.redeem;
    const label = data.redeem.discount_type === "FIXED"
      ? `Diskon Rp ${Number(data.redeem.discount_value).toLocaleString("id-ID")}`
      : `Diskon ${Number(data.redeem.discount_value)}%`;
    if (msgEl) { msgEl.style.color = "#34d399"; msgEl.textContent = `Voucher ${data.redeem.code} aktif (${label} · ${data.redeem.title})`; msgEl.hidden = false; }
    if (clearBtn) clearBtn.hidden = false;
    renderPlansGridPrices(appliedRegVoucher);
  } catch (err) {
    if (msgEl) { msgEl.style.color = "#f87171"; msgEl.textContent = err.message; msgEl.hidden = false; }
  }
});

document.getElementById("btn-reg-voucher-clear")?.addEventListener("click", () => {
  appliedRegVoucher = null;
  const input = document.getElementById("reg-voucher-input");
  const msgEl = document.getElementById("reg-voucher-msg");
  const clearBtn = document.getElementById("btn-reg-voucher-clear");
  if (input) input.value = "";
  if (msgEl) msgEl.hidden = true;
  if (clearBtn) clearBtn.hidden = true;
  renderPlansGridPrices(null);
});

async function loadPlansIntoModal(accountType = "INSTANSI") {
  const grid = document.getElementById("plans-grid");
  try {
    const typeParam = String(accountType || "INSTANSI").toUpperCase() === "PERSONAL" ? "PERSONAL" : "INSTANSI";
    const res = await fetch(`/api/saas/plans?account_type=${typeParam}`);
    const data = await res.json();
    if (!data.success) return;
    lastLoadedModalPlans = data.plans || [];
    appliedRegVoucher = null;
    const vInput = document.getElementById("reg-voucher-input");
    const vMsg = document.getElementById("reg-voucher-msg");
    const vClear = document.getElementById("btn-reg-voucher-clear");
    if (vInput) vInput.value = "";
    if (vMsg) vMsg.hidden = true;
    if (vClear) vClear.hidden = true;

    grid.innerHTML = data.plans
      .map(p => {
        const isPopular = p.code === "30_HARI";
        const cardCls = isPopular ? "card price-card price-card--pro" : "card price-card";
        return `
          <div class="${cardCls}">
            <div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <span class="badge badge-pro">${p.name.toUpperCase()}</span>
                <span class="badge ${isPopular ? "badge-pro" : "badge-plus"}" style="font-size:10px;">${p.badge || `${p.days} HARI`}</span>
              </div>
              <div class="price-tag" data-pkg-price="${p.code}">${formatRupiah(p.price)}<span class="price-sub"> / ${p.days} hari</span></div>
              <ul class="feature-list">
                ${p.features.map(f => `<li>${CHECK_SVG}<span>${f}</span></li>`).join("")}
              </ul>
            </div>
            <button type="button" class="btn ${isPopular ? "btn-success" : "btn-primary"} btn-select-plan" data-pkg="${p.code}" style="width:100%;">
              Pilih ${p.name}
            </button>
          </div>
        `;
      })
      .join("");

    grid.querySelectorAll(".btn-select-plan").forEach(btn => {
      btn.addEventListener("click", async () => {
        const token = localStorage.getItem("enco_saas_token");
        const msgEl = document.getElementById("plan-order-msg");
        if (!token) {
          location.href = "/dashboard";
          return;
        }
        btn.disabled = true;
        try {
          const res = await fetch("/api/saas/orders", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
              package_code: btn.dataset.pkg,
              voucher_code: appliedRegVoucher?.code || ""
            })
          });
          const orderData = await res.json();
          if (res.ok && orderData.success) {
            if (orderData.payment?.url && window.startIpaymuPayment) {
              await window.startIpaymuPayment({ order: orderData.order, payment: orderData.payment });
            } else {
              msgEl.className = "alert";
              msgEl.innerHTML = `Invoice <code>${orderData.order.id}</code> (Rp ${Number(orderData.order.amount).toLocaleString("id-ID")}) berhasil dibuat. Mengarahkan ke Control Panel...`;
              msgEl.hidden = false;
              setTimeout(() => { location.href = "/dashboard"; }, 1200);
            }
          } else {
            msgEl.className = "alert alert-err";
            msgEl.textContent = orderData.error || "Gagal membuat invoice.";
            msgEl.hidden = false;
            btn.disabled = false;
          }
        } catch (err) {
          msgEl.className = "alert alert-err";
          msgEl.textContent = err.message;
          msgEl.hidden = false;
          btn.disabled = false;
        }
      });
    });
  } catch (err) {
    grid.innerHTML = `<div class="alert alert-err">Gagal memuat paket: ${err.message}</div>`;
  }
}

function saveSessionAndRedirect(data) {
  localStorage.setItem("enco_saas_token", data.token);
  localStorage.setItem("enco_saas_user", JSON.stringify(data.user));
  localStorage.setItem("enco_last_activity", String(Date.now()));
  if (data.user?.role === "SUPERADMIN") {
    location.href = "/admin";
  } else {
    location.href = "/dashboard";
  }
}

const loginEmailEl = document.getElementById("login-email");
const loginRememberEl = document.getElementById("login-remember");
const savedRememberEmail = localStorage.getItem("enco_remember_email");
if (savedRememberEmail && loginEmailEl && loginRememberEl) {
  loginEmailEl.value = savedRememberEmail;
  loginRememberEl.checked = true;
}

document.getElementById("login-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msgEl = document.getElementById("login-msg");
  msgEl.hidden = true;
  const emailVal = loginEmailEl.value.trim();
  const rememberMe = Boolean(loginRememberEl?.checked);
  const turnstileToken = document.querySelector('#login-form [name="cf-turnstile-response"]')?.value || "";
  if (!turnstileToken) {
    const errText = "Silakan selesaikan verifikasi keamanan Cloudflare terlebih dahulu.";
    msgEl.textContent = errText;
    msgEl.hidden = false;
    window.notifyError?.("Verifikasi Diperlukan", errText);
    return;
  }
  try {
    const [clientLabel, webHwid] = await Promise.all([detectWebClientLabel(), getWebHwid()]);
    const res = await fetch("/api/saas/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: emailVal,
        password: document.getElementById("login-pass").value,
        remember_me: rememberMe,
        turnstile_token: turnstileToken,
        device_id: getDeviceId(),
        device_name: "Web Control Panel",
        client_label: clientLabel,
        hwid: webHwid,
        client_type: "WEB"
      })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      msgEl.textContent = data.error || "Login gagal.";
      msgEl.hidden = false;
      window.notifyError?.("Login Gagal", data.error || "Login gagal.");
      if (window.turnstile) window.turnstile.reset("#login-turnstile");
      return;
    }
    if (rememberMe) {
      localStorage.setItem("enco_remember_email", emailVal);
    } else {
      localStorage.removeItem("enco_remember_email");
    }
    window.notifyToast?.("success", "Login berhasil! Mengalihkan...");
    saveSessionAndRedirect(data);
  } catch (err) {
    msgEl.textContent = err.message;
    msgEl.hidden = false;
    window.notifyError?.("Terjadi Kesalahan", err.message);
  }
});

const regPassEl = document.getElementById("reg-pass");
const regRepassEl = document.getElementById("reg-repass");

function updatePasswordMeter() {
  const pw = regPassEl?.value || "";
  const repw = regRepassEl?.value || "";
  const hasLen = pw.length >= 6;
  const hasUpper = /[A-Z]/.test(pw);
  const hasSpecial = /[^A-Za-z0-9]/.test(pw);
  const hasDigitOrLong = /[0-9]/.test(pw) || pw.length >= 10;
  const isMatch = pw.length > 0 && pw === repw;

  const setRule = (id, ok, label) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle("is-ok", ok);
    el.textContent = `${ok ? "✓" : "○"} ${label}`;
  };
  setRule("pw-rule-len", hasLen, "Min. 6 karakter");
  setRule("pw-rule-upper", hasUpper, "1 Huruf besar");
  setRule("pw-rule-special", hasSpecial, "1 Karakter spesial");
  setRule("pw-rule-match", isMatch, "Password cocok");

  let score = 0;
  if (pw.length > 0) {
    if (hasLen) score++;
    if (hasUpper) score++;
    if (hasSpecial) score++;
    if (hasLen && hasUpper && hasSpecial && hasDigitOrLong) score++;
  }

  const levels = [
    { cls: "", text: "Belum diisi" },
    { cls: "is-weak", text: "Lemah" },
    { cls: "is-fair", text: "Cukup" },
    { cls: "is-good", text: "Kuat" },
    { cls: "is-strong", text: "Sangat Kuat" }
  ];
  const lvl = levels[score] || levels[0];
  const lblEl = document.getElementById("pw-strength-label");
  if (lblEl) {
    lblEl.textContent = lvl.text;
    lblEl.className = "pw-badge" + (lvl.cls ? ` ${lvl.cls}` : "");
  }
  for (let i = 1; i <= 4; i++) {
    const bar = document.getElementById(`pw-bar-${i}`);
    if (!bar) continue;
    bar.className = "pw-bar" + (i <= score && lvl.cls ? ` ${lvl.cls}` : "");
  }
}

regPassEl?.addEventListener("input", updatePasswordMeter);
regRepassEl?.addEventListener("input", updatePasswordMeter);

document.getElementById("register-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msgEl = document.getElementById("reg-msg");
  msgEl.hidden = true;

  const accountType = regAccountTypeEl?.value || "INSTANSI";
  const instansiType = accountType === "INSTANSI" ? (regInstansiTypeEl?.value || "PUSKESMAS") : "";
  const email = document.getElementById("reg-email").value.trim();
  const password = document.getElementById("reg-pass").value;
  const repassword = document.getElementById("reg-repass").value;
  const provName = regProvinceEl.options[regProvinceEl.selectedIndex]?.dataset?.name || "";
  const regName = regRegencyEl.options[regRegencyEl.selectedIndex]?.dataset?.name || "";
  const distName = regDistrictEl.options[regDistrictEl.selectedIndex]?.dataset?.name || "";
  const pkmOpt = regPkmEl.options[regPkmEl.selectedIndex];
  const fullNameInput = (regFullnameEl?.value || "").trim();
  const hospitalNameInput = (regHospitalNameEl?.value || "").trim();
  const addressInput = (regAddressEl?.value || "").trim();
  const pkmName = accountType === "PERSONAL"
    ? fullNameInput
    : instansiType === "RUMAH_SAKIT"
      ? hospitalNameInput
      : regPkmEl.value;
  const faskesCode = accountType === "INSTANSI" && instansiType === "PUSKESMAS" ? (pkmOpt?.dataset?.code || "") : "";
  const turnstileToken = document.querySelector('#register-form [name="cf-turnstile-response"]')?.value || "";

  if (
    !email || !password || !repassword || !provName || !regName || !distName || !pkmName ||
    (accountType === "PERSONAL" && !addressInput)
  ) {
    const errText = "Semua kolom wajib diisi secara lengkap.";
    msgEl.textContent = errText;
    msgEl.hidden = false;
    window.notifyError?.("Data Belum Lengkap", errText);
    return;
  }

  if (!turnstileToken) {
    const errText = "Silakan selesaikan verifikasi keamanan Cloudflare terlebih dahulu.";
    msgEl.textContent = errText;
    msgEl.hidden = false;
    window.notifyError?.("Verifikasi Diperlukan", errText);
    return;
  }

  if (password.length < 6 || !/[A-Z]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    const errText = "Password minimal 6 karakter, wajib ada minimal 1 huruf besar dan 1 karakter spesial.";
    msgEl.textContent = errText;
    msgEl.hidden = false;
    window.notifyError?.("Password Tidak Memenuhi Syarat", errText);
    return;
  }

  if (password !== repassword) {
    const errText = "Password dan Re-Password tidak sama.";
    msgEl.textContent = errText;
    msgEl.hidden = false;
    window.notifyError?.("Password Tidak Cocok", errText);
    return;
  }

  try {
    const [clientLabel, webHwid] = await Promise.all([detectWebClientLabel(), getWebHwid()]);
    const res = await fetch("/api/saas/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        account_type: accountType,
        instansi_type: instansiType,
        address: addressInput,
        email,
        password,
        repassword,
        province: provName,
        regency: regName,
        district: distName,
        puskesmas_name: pkmName,
        faskes_code: faskesCode,
        full_name: pkmName,
        turnstile_token: turnstileToken,
        device_id: getDeviceId(),
        device_name: "Web Control Panel",
        client_label: clientLabel,
        hwid: webHwid,
        client_type: "WEB"
      })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      msgEl.textContent = data.error || "Registrasi gagal.";
      msgEl.hidden = false;
      window.notifyError?.("Registrasi Gagal", data.error || "Registrasi gagal.");
      if (window.turnstile) window.turnstile.reset("#reg-turnstile");
      return;
    }

    if (data.requiresOtp) {
      if (typeof window.Swal?.fire !== "function") {
        msgEl.textContent = data.message || "Kode OTP dikirim ke email Anda.";
        msgEl.hidden = false;
        return;
      }
      const otpRes = await window.Swal.fire({
        html: `
          <div class="otp-head-icon">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>
          </div>
          <h3 class="otp-title">Verifikasi Email</h3>
          <p class="otp-subtitle">Masukkan 6 digit kode OTP yang kami kirim ke</p>
          <div class="otp-email-pill">${escHtml(data.email || email)}</div>
          <input id="swal-otp-input" class="otp-input-box" type="text" inputmode="numeric" maxlength="6" placeholder="••••••" autocomplete="one-time-code" aria-label="Kode OTP 6 digit" />
          <div class="otp-meta-row">
            <span>Cek folder Inbox atau Spam. Berlaku 10 menit.</span>
            <button type="button" id="swal-otp-resend" class="otp-resend-btn">Kirim ulang kode OTP</button>
          </div>
        `,
        showCancelButton: true,
        confirmButtonText: "Verifikasi & Aktifkan",
        cancelButtonText: "Batal",
        reverseButtons: true,
        focusConfirm: false,
        allowOutsideClick: false,
        buttonsStyling: false,
        customClass: {
          popup: "enco-otp-popup",
          confirmButton: "enco-otp-confirm",
          cancelButton: "enco-otp-cancel",
          actions: "enco-otp-actions",
          validationMessage: "enco-otp-error"
        },
        didOpen: () => {
          const otpInput = document.getElementById("swal-otp-input");
          otpInput?.focus();
          otpInput?.addEventListener("input", () => {
            otpInput.value = otpInput.value.replace(/\D/g, "").slice(0, 6);
            if (window.Swal.getValidationMessage()) window.Swal.resetValidationMessage();
          });
          otpInput?.addEventListener("keydown", ev => {
            if (ev.key === "Enter") {
              ev.preventDefault();
              window.Swal.clickConfirm();
            }
          });
          const resendBtn = document.getElementById("swal-otp-resend");
          resendBtn?.addEventListener("click", async () => {
            resendBtn.disabled = true;
            resendBtn.textContent = "Mengirim kode baru...";
            try {
              const rr = await fetch("/api/saas/auth/register/resend-otp", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: data.email || email })
              });
              const rd = await rr.json().catch(() => ({}));
              if (rr.ok && rd.success) {
                window.notifyToast?.("success", rd.message || "Kode OTP baru dikirim.");
                let left = 60;
                const timer = setInterval(() => {
                  left--;
                  if (!document.body.contains(resendBtn)) return clearInterval(timer);
                  if (left <= 0) {
                    clearInterval(timer);
                    resendBtn.disabled = false;
                    resendBtn.textContent = "Kirim ulang kode OTP";
                  } else {
                    resendBtn.textContent = `Kirim ulang dalam ${left} detik`;
                  }
                }, 1000);
              } else {
                window.Swal.showValidationMessage(rd.error || "Gagal kirim ulang OTP.");
                resendBtn.disabled = false;
                resendBtn.textContent = "Kirim ulang kode OTP";
              }
            } catch (_) {
              resendBtn.disabled = false;
              resendBtn.textContent = "Kirim ulang kode OTP";
            }
          });
        },
        preConfirm: async () => {
          const code = (document.getElementById("swal-otp-input")?.value || "").trim();
          if (!/^\d{6}$/.test(code)) {
            window.Swal.showValidationMessage("Masukkan 6 digit angka OTP.");
            return false;
          }
          const vr = await fetch("/api/saas/auth/register/verify-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: data.email || email, otp: code })
          });
          const vd = await vr.json().catch(() => ({}));
          if (!vr.ok || !vd.success) {
            window.Swal.showValidationMessage(vd.error || "Kode OTP tidak valid.");
            return false;
          }
          return vd;
        }
      });

      if (!otpRes.isConfirmed || !otpRes.value) {
        if (window.turnstile) window.turnstile.reset("#reg-turnstile");
        return;
      }
      data.token = otpRes.value.token;
      data.user = otpRes.value.user;
    }

    localStorage.setItem("enco_saas_token", data.token);
    localStorage.setItem("enco_saas_user", JSON.stringify(data.user));
    localStorage.setItem("enco_last_activity", String(Date.now()));
    window.notifyToast?.("success", "Akun berhasil diverifikasi! Silakan pilih durasi aktif.");

    // Lanjut ke langkah 2: tampilkan pilihan paket harga di popup
    regStepForm.hidden = true;
    regStepPlans.hidden = false;
    regModalBox.classList.add("modal-box--wide");
    await loadPlansIntoModal(accountType);
  } catch (err) {
    msgEl.textContent = err.message;
    msgEl.hidden = false;
    window.notifyError?.("Terjadi Kesalahan", err.message);
  }
});

(function showPendingForcedNotice() {
  try {
    const raw = sessionStorage.getItem("enco_forced_notice");
    if (!raw) return;
    sessionStorage.removeItem("enco_forced_notice");
    const parsed = JSON.parse(raw);
    if (parsed?.text) {
      window.notifyError?.(parsed.title || "Sesi Berakhir", parsed.text);
    }
  } catch (_) {}
})();
