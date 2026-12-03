const fs = require("node:fs");
const path = require("node:path");

const EMSIFA_BASE = "https://emsifa.github.io/api-wilayah-indonesia/api";

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function normName(val) {
  return String(val || "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normRegency(val) {
  return normName(val)
    .replace(/^KABUPATEN\s+/, "")
    .replace(/^KAB\.?\s+/, "");
}

function normDistrict(val) {
  return normName(val).replace(/^KEC\.?\s+/, "");
}

function loadPuskesmas2026(csvPath) {
  const filePath = csvPath || path.join(__dirname, "..", "data", "puskesmas_2026.csv");
  const rows = [];
  if (!fs.existsSync(filePath)) return rows;

  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const [kode, nama, alamat, kecamatan, kabupaten, provinsi] = parseCsvLine(line);
    if (!kode || !nama) continue;
    const displayName = /^PUSKESMAS\s+/i.test(nama) ? nama.toUpperCase() : `PUSKESMAS ${nama.toUpperCase()}`;
    rows.push({
      kode_instansi: kode,
      unit_kerja: displayName,
      alamat: alamat || "",
      kecamatan_norm: normDistrict(kecamatan),
      kabupaten_norm: normRegency(kabupaten),
      provinsi_norm: normName(provinsi)
    });
  }
  return rows;
}

/**
 * Create a wilayah + 2026 Puskesmas lookup module with an injectable fetch adapter.
 */
function createWilayah(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const puskesmasRows = loadPuskesmas2026(options.csvPath);
  const cache = {
    provinces: null,
    regencies: new Map(),
    districts: new Map()
  };

  async function fetchJsonCached(url, store, key) {
    if (key ? store.has(key) : store.provinces) {
      return key ? store.get(key) : store.provinces;
    }
    const res = await fetchImpl(url);
    if (!res.ok) {
      throw new Error(`Gagal memuat data wilayah (${res.status})`);
    }
    const data = await res.json();
    if (key) {
      store.set(key, data);
    } else {
      store.provinces = data;
    }
    return data;
  }

  return {
    getProvinces() {
      return fetchJsonCached(`${EMSIFA_BASE}/provinces.json`, cache, null);
    },
    getRegencies(provinceId) {
      const cleanId = String(provinceId || "").replace(/[^0-9]/g, "");
      if (!cleanId) return Promise.resolve([]);
      return fetchJsonCached(`${EMSIFA_BASE}/regencies/${cleanId}.json`, cache.regencies, cleanId);
    },
    getDistricts(regencyId) {
      const cleanId = String(regencyId || "").replace(/[^0-9]/g, "");
      if (!cleanId) return Promise.resolve([]);
      return fetchJsonCached(`${EMSIFA_BASE}/districts/${cleanId}.json`, cache.districts, cleanId);
    },
    getPuskesmasList(provinceName, regencyName, districtName) {
      const pNorm = normName(provinceName);
      const rNorm = normRegency(regencyName);
      const dNorm = normDistrict(districtName);

      const inRegency = puskesmasRows.filter(item => {
        if (pNorm && item.provinsi_norm && !item.provinsi_norm.includes(pNorm) && !pNorm.includes(item.provinsi_norm)) {
          return false;
        }
        return item.kabupaten_norm === rNorm;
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

const defaultWilayah = createWilayah();

module.exports = {
  ...defaultWilayah,
  createWilayah
};
