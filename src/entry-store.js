const crypto = require("crypto");

function sanitizeKeySegment(val) {
  return String(val || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
}

function getEffectiveDate(item, fallbackDate) {
  const raw = String(item?.tanggal_pelayanan || item?.attendDate || item?.tanggal_daftar || "").trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  return fallbackDate;
}

function isSelesaiStatus(statusPelayanan) {
  return String(statusPelayanan || "").toLowerCase().includes("selesai");
}

function normalizeGenderCode(val) {
  const s = String(val || "").trim().toUpperCase();
  if (!s) return "";
  if (s === "L" || s.startsWith("LAKI") || s === "M" || s === "MALE" || s === "PRIA") return "L";
  if (s === "P" || s.startsWith("PEREMPUAN") || s === "F" || s === "FEMALE" || s === "WANITA") return "P";
  return s;
}

function getDailyObjectKey(tenantId, dateStr) {
  return `entries/${sanitizeKeySegment(tenantId)}/${dateStr}.json`;
}

function buildTenantPrefix(tenantId) {
  return `entries/${sanitizeKeySegment(tenantId)}/`;
}

function createR2EntryStore(bucket) {
  if (!bucket || typeof bucket.get !== "function" || typeof bucket.put !== "function") {
    return null;
  }

  async function readDayRecords(tenantId, dateStr) {
    const key = getDailyObjectKey(tenantId, dateStr);
    const obj = await bucket.get(key);
    if (!obj) return [];
    const text = typeof obj.text === "function" ? await obj.text() : String(obj);
    if (!text) return [];
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  async function writeDayRecords(tenantId, dateStr, records) {
    const key = getDailyObjectKey(tenantId, dateStr);
    await bucket.put(key, JSON.stringify(records), {
      httpMetadata: { contentType: "application/json; charset=utf-8" }
    });
  }

  async function listDayDates(tenantId, { year = "", startDate = "", endDate = "", maxFiles = 7 } = {}) {
    if (typeof bucket.list !== "function") return [];
    const prefix = buildTenantPrefix(tenantId);
    const dates = [];
    const yearPrefix = /^\d{4}$/.test(String(year || "")) ? `${year}-` : "";
    let cursor = undefined;
    for (let page = 0; page < 5; page++) {
      const listed = await bucket.list({ prefix, cursor, limit: 1000 });
      const objs = Array.isArray(listed?.objects) ? listed.objects : [];
      for (const obj of objs) {
        const m = String(obj.key || "").match(/\/(\d{4}-\d{2}-\d{2})\.json$/);
        if (!m) continue;
        const d = m[1];
        if (yearPrefix && !d.startsWith(yearPrefix)) continue;
        if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && d < startDate) continue;
        if (/^\d{4}-\d{2}-\d{2}$/.test(endDate) && d > endDate) continue;
        dates.push(d);
      }
      if (!listed?.truncated || !listed?.cursor) break;
      cursor = listed.cursor;
    }
    dates.sort((a, b) => b.localeCompare(a));
    return dates.slice(0, maxFiles);
  }

  function mergeNonEmpty(prev, next) {
    return next !== "" ? next : prev;
  }

  /**
   * Upsert a list of normalized entry items into R2 daily files grouped by date.
   * Returns { inserted, updated, summaries: [{ entryDate, totalCount, selesaiCount, lastEntryAt }] }.
   */
  async function upsertEntries(tenantId, normalizedItems, nowIso) {
    const fallbackDate = String(nowIso || new Date().toISOString()).slice(0, 10);
    const grouped = new Map();
    for (const item of normalizedItems) {
      const d = getEffectiveDate(item, fallbackDate);
      if (!grouped.has(d)) grouped.set(d, []);
      grouped.get(d).push(item);
    }

    let inserted = 0;
    let updated = 0;
    const summaries = [];

    for (const [dateStr, items] of grouped.entries()) {
      const records = await readDayRecords(tenantId, dateStr);
      const byDedup = new Map();
      const byTicket = new Map();
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec.dedup_key) byDedup.set(rec.dedup_key, i);
        if (rec.no_tiket) byTicket.set(String(rec.no_tiket).toUpperCase(), i);
      }

      for (const item of items) {
        let idx = -1;
        if (item.dedup_key && byDedup.has(item.dedup_key)) {
          idx = byDedup.get(item.dedup_key);
        } else if (item.no_tiket && byTicket.has(String(item.no_tiket).toUpperCase())) {
          idx = byTicket.get(String(item.no_tiket).toUpperCase());
        }

        if (idx >= 0) {
          const prev = records[idx];
          records[idx] = {
            ...prev,
            petugas_name: mergeNonEmpty(prev.petugas_name || "", item.petugas_name || ""),
            nik: mergeNonEmpty(prev.nik || "", item.nik || ""),
            nama: mergeNonEmpty(prev.nama || "", item.nama || ""),
            kategori: mergeNonEmpty(prev.kategori || "UMUM", item.kategori || ""),
            no_tiket: mergeNonEmpty(prev.no_tiket || "", item.no_tiket || ""),
            status_pendaftaran: mergeNonEmpty(prev.status_pendaftaran || "", item.status_pendaftaran || ""),
            status_pelayanan: mergeNonEmpty(prev.status_pelayanan || "", item.status_pelayanan || ""),
            tanggal_daftar: mergeNonEmpty(prev.tanggal_daftar || "", item.tanggal_daftar || ""),
            tanggal_pelayanan: mergeNonEmpty(prev.tanggal_pelayanan || "", item.tanggal_pelayanan || ""),
            tanggal_lahir: mergeNonEmpty(prev.tanggal_lahir || "", item.tanggal_lahir || ""),
            umur: mergeNonEmpty(prev.umur || "", item.umur || ""),
            jenis_kelamin: mergeNonEmpty(prev.jenis_kelamin || "", normalizeGenderCode(item.jenis_kelamin || "")),
            kategori_usia: mergeNonEmpty(prev.kategori_usia || "", item.kategori_usia || ""),
            pemeriksaan: mergeNonEmpty(prev.pemeriksaan || "", item.pemeriksaan || ""),
            raw_details: mergeNonEmpty(prev.raw_details || "", item.raw_details || ""),
            dedup_key: mergeNonEmpty(prev.dedup_key || "", item.dedup_key || "")
          };
          if (records[idx].dedup_key) byDedup.set(records[idx].dedup_key, idx);
          if (records[idx].no_tiket) byTicket.set(String(records[idx].no_tiket).toUpperCase(), idx);
          updated++;
        } else {
          const rec = {
            id: crypto.randomUUID(),
            tenant_id: tenantId,
            user_id: item.user_id || "",
            petugas_name: item.petugas_name || "",
            nik: item.nik || "",
            nama: item.nama || "",
            kategori: item.kategori || "UMUM",
            no_tiket: item.no_tiket || "",
            status_pendaftaran: item.status_pendaftaran || "Sudah Terdaftar",
            status_pelayanan: item.status_pelayanan || "",
            tanggal_daftar: item.tanggal_daftar || "",
            tanggal_pelayanan: item.tanggal_pelayanan || "",
            tanggal_lahir: item.tanggal_lahir || "",
            umur: item.umur || "",
            jenis_kelamin: normalizeGenderCode(item.jenis_kelamin || ""),
            kategori_usia: item.kategori_usia || "",
            pemeriksaan: item.pemeriksaan || "",
            raw_details: item.raw_details || "",
            dedup_key: item.dedup_key || "",
            created_at: nowIso
          };
          const newIdx = records.length;
          records.push(rec);
          if (rec.dedup_key) byDedup.set(rec.dedup_key, newIdx);
          if (rec.no_tiket) byTicket.set(String(rec.no_tiket).toUpperCase(), newIdx);
          inserted++;
        }
      }

      await writeDayRecords(tenantId, dateStr, records);

      let selesaiCount = 0;
      for (const r of records) {
        if (isSelesaiStatus(r.status_pelayanan)) selesaiCount++;
      }
      summaries.push({
        entryDate: dateStr,
        totalCount: records.length,
        selesaiCount,
        lastEntryAt: nowIso
      });
    }

    return { inserted, updated, summaries };
  }

  function matchesFilter(rec, { q = "", kategori = "", status = "", year = "", ageCategory = "", gender = "", startDate = "", endDate = "" } = {}) {
    if (kategori && kategori !== "ALL" && String(rec.kategori || "").toUpperCase() !== kategori.toUpperCase()) {
      return false;
    }
    if (ageCategory && ageCategory !== "ALL") {
      const recAge = String(rec.kategori_usia || "").toUpperCase();
      if (!recAge || !recAge.includes(ageCategory.toUpperCase())) return false;
    }
    if (gender && gender !== "ALL") {
      const recGender = normalizeGenderCode(rec.jenis_kelamin || "");
      const targetGender = normalizeGenderCode(gender);
      if (recGender !== targetGender) return false;
    }
    if (status === "SELESAI" || status === "DONE") {
      if (!isSelesaiStatus(rec.status_pelayanan)) return false;
    } else if (status === "BELUM" || status === "OTHER") {
      if (isSelesaiStatus(rec.status_pelayanan)) return false;
    }
    const effDate = String(rec.tanggal_pelayanan || rec.tanggal_daftar || String(rec.created_at || "").slice(0, 10));
    if (/^\d{4}$/.test(String(year || "")) && !effDate.startsWith(`${year}-`)) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate) && effDate < startDate) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate) && effDate > endDate) return false;
    if (q) {
      const ql = q.toLowerCase();
      const hay = `${rec.nama || ""} ${rec.nik || ""} ${rec.no_tiket || ""} ${rec.petugas_name || ""} ${rec.kategori_usia || ""} ${rec.pemeriksaan || ""}`.toLowerCase();
      if (!hay.includes(ql)) return false;
    }
    return true;
  }

  async function queryEntries(tenantId, opts = {}) {
    const {
      q = "",
      kategori = "",
      status = "",
      year = "",
      ageCategory = "",
      gender = "",
      startDate = "",
      endDate = "",
      limit = 100,
      offset = 0,
      maxFiles = 7
    } = opts;
    const dates = await listDayDates(tenantId, {
      year,
      startDate,
      endDate,
      maxFiles: startDate || endDate || q || (ageCategory && ageCategory !== "ALL") || (gender && gender !== "ALL") ? Math.max(maxFiles, 31) : maxFiles
    });
    const out = [];
    for (const dateStr of dates) {
      const recs = await readDayRecords(tenantId, dateStr);
      for (const r of recs) {
        if (matchesFilter(r, { q, kategori, status, year, ageCategory, gender, startDate, endDate })) {
          out.push(r);
        }
      }
    }
    out.sort((a, b) => {
      const da = String(a.tanggal_pelayanan || a.tanggal_daftar || String(a.created_at || "").slice(0, 10));
      const db = String(b.tanggal_pelayanan || b.tanggal_daftar || String(b.created_at || "").slice(0, 10));
      if (da !== db) return db.localeCompare(da);
      return String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });
    return out.slice(offset, offset + limit);
  }

  async function deleteAllEntries(tenantId) {
    if (typeof bucket.list !== "function" || typeof bucket.delete !== "function") return 0;
    const prefix = buildTenantPrefix(tenantId);
    let deleted = 0;
    let cursor = undefined;
    for (let page = 0; page < 20; page++) {
      const listed = await bucket.list({ prefix, cursor, limit: 1000 });
      const objs = Array.isArray(listed?.objects) ? listed.objects : [];
      if (objs.length > 0) {
        const keys = objs.map(o => o.key).filter(Boolean);
        if (keys.length > 0) {
          await bucket.delete(keys);
          deleted += keys.length;
        }
      }
      if (!listed?.truncated || !listed?.cursor) break;
      cursor = listed.cursor;
    }
    return deleted;
  }

  return {
    upsertEntries,
    queryEntries,
    listDayDates,
    deleteAllEntries
  };
}

module.exports = {
  createR2EntryStore,
  getDailyObjectKey
};
