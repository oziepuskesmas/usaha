const EMSIFA_BASE = "https://emsifa.github.io/api-wilayah-indonesia/api";

function normName(val) {
  return String(val || "").toUpperCase().replace(/\s+/g, " ").trim();
}

function normRegency(val) {
  return normName(val).replace(/^KABUPATEN\s+/, "").replace(/^KAB\.?\s+/, "");
}

function normDistrict(val) {
  return normName(val).replace(/^KEC\.?\s+/, "");
}

/**
 * Adapter that wraps Cloudflare D1 to satisfy the `db.prepare(sql).get/all/run` interface.
 */
function createD1Adapter(d1Database) {
  return {
    prepare(sql) {
      const stmt = d1Database.prepare(sql);
      return {
        async get(...args) {
          const row = await (args.length ? stmt.bind(...args) : stmt).first();
          return row || undefined;
        },
        async all(...args) {
          const res = await (args.length ? stmt.bind(...args) : stmt).all();
          return res?.results || [];
        },
        async run(...args) {
          return (args.length ? stmt.bind(...args) : stmt).run();
        }
      };
    }
  };
}

/**
 * Wilayah + 2026 Puskesmas adapter backed by Cloudflare D1 (`puskesmas` table).
 */
function createD1Wilayah(d1Database) {
  const fetchJson = async url => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Gagal memuat data wilayah (${res.status})`);
    return res.json();
  };

  return {
    getProvinces() {
      return fetchJson(`${EMSIFA_BASE}/provinces.json`);
    },
    getRegencies(provinceId) {
      const cleanId = String(provinceId || "").replace(/[^0-9]/g, "");
      return cleanId ? fetchJson(`${EMSIFA_BASE}/regencies/${cleanId}.json`) : Promise.resolve([]);
    },
    getDistricts(regencyId) {
      const cleanId = String(regencyId || "").replace(/[^0-9]/g, "");
      return cleanId ? fetchJson(`${EMSIFA_BASE}/districts/${cleanId}.json`) : Promise.resolve([]);
    },
    async getPuskesmasList(provinceName, regencyName, districtName) {
      const pNorm = normName(provinceName);
      const rNorm = normRegency(regencyName);
      const dNorm = normDistrict(districtName);

      const res = await d1Database
        .prepare(
          `SELECT kode_instansi, unit_kerja, kecamatan_norm, provinsi_norm
           FROM puskesmas
           WHERE kabupaten_norm = ?`
        )
        .bind(rNorm)
        .all();

      const inRegency = (res?.results || []).filter(item => {
        if (pNorm && item.provinsi_norm && !item.provinsi_norm.includes(pNorm) && !pNorm.includes(item.provinsi_norm)) {
          return false;
        }
        return true;
      });

      if (!dNorm) return inRegency;

      const matched = [];
      const others = [];
      for (const item of inRegency) {
        const entry = {
          kode_instansi: item.kode_instansi,
          unit_kerja: item.unit_kerja,
          is_district_match: item.kecamatan_norm === dNorm
        };
        if (entry.is_district_match) {
          matched.push(entry);
        } else {
          others.push(entry);
        }
      }
      return [...matched, ...others];
    }
  };
}

module.exports = { createD1Adapter, createD1Wilayah };
