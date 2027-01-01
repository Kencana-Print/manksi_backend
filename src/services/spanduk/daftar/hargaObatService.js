const db = require("../../../config/database");

const T = { harga: "tharga_obat_spanduk" };

// ── BROWSE ── satu baris per periode bulan
const getBrowseHargaObat = async () => {
  const [rows] = await db.query(
    `SELECT hos_periode AS Periode,
            SUM(hos_harga > 0) AS Jumlah_Harga,
            COUNT(*) AS Jumlah_Baris,
            MAX(hos_tgl_update) AS Terakhir_Update
     FROM ${T.harga}
     GROUP BY hos_periode
     ORDER BY hos_periode DESC`,
  );
  return rows.map((r) => ({
    ...r,
    Jumlah_Harga: Number(r.Jumlah_Harga),
    Jumlah_Baris: Number(r.Jumlah_Baris),
  }));
};

// Harga yang berlaku untuk tiap bulan ('YYYY-MM') di daftarBulan: per obat, harga > 0
// dari periode terakhir yang <= bulan itu (harga 0 = belum berharga). Satu query
// untuk semua bulan. executor = db atau koneksi transaksi.
// Hasil: Map bulan -> Map kode -> { harga, periode } (obat tanpa harga tidak ada).
const ambilHargaBanyakBulan = async (executor, daftarBulan) => {
  const bulan = [...new Set(daftarBulan.filter(Boolean))].sort();
  const hasil = new Map();
  if (bulan.length === 0) return hasil;

  const [rows] = await executor.query(
    `SELECT hos_periode AS periode, hos_brg_kode AS kode, hos_harga AS harga
     FROM ${T.harga}
     WHERE hos_periode <= ? AND hos_harga > 0
     ORDER BY hos_periode`,
    [bulan[bulan.length - 1]],
  );
  for (const b of bulan) {
    const peta = new Map();
    for (const r of rows) {
      if (r.periode > b) break; // urut naik: periode lebih baru menimpa
      peta.set(String(r.kode).trim().toUpperCase(), {
        harga: Number(r.harga),
        periode: r.periode,
      });
    }
    hasil.set(b, peta);
  }
  return hasil;
};

// Satu bulan saja. Hasil: Map kode -> { harga, periode }
const ambilHargaBerlaku = async (executor, bulan) =>
  (await ambilHargaBanyakBulan(executor, [bulan])).get(bulan) ?? new Map();

const dua = (n) => Math.round(n * 100) / 100;

// Harga dan biaya satu baris obat: Biaya = Harga x Aktual pakai (rumus Excel LPO).
// Tanpa harga: Harga dan Biaya null.
const hargaBiayaBaris = (hargaMap, kode, aktual) => {
  const h = hargaMap?.get(String(kode).trim().toUpperCase());
  if (!h) return { Harga: null, Biaya: null, Periode_Harga: null };
  return {
    Harga: h.harga,
    Biaya: dua(h.harga * (Number(aktual) || 0)),
    Periode_Harga: h.periode,
  };
};

// Biaya satu SPK/MAP. baris: [{ Kode, Aktual }] (AIR ikut dengan Kode "AIR").
// Jumlah Biaya = jumlah biaya per obat (yang sudah berharga); Biaya/M =
// Jumlah Biaya / (jumlah x panjang), null bila meter = 0.
// Harga_Kurang = jumlah obat terpakai yang belum punya harga (Jumlah Biaya
// belum lengkap); Harga_Lama = ada harga yang diambil dari periode sebelum bulan LHK.
const hitungBiayaSpk = ({ baris, hargaMap, bulan, jumlah, panjang }) => {
  let total = 0;
  let kurang = 0;
  let lama = false;
  const rinci = baris.map((b) => {
    const r = hargaBiayaBaris(hargaMap, b.Kode, b.Aktual);
    if (r.Biaya === null) {
      if ((Number(b.Aktual) || 0) > 0) kurang += 1;
    } else {
      total += r.Biaya;
      if (r.Periode_Harga !== bulan) lama = true;
    }
    return { Kode: b.Kode, ...r };
  });
  const meter = (Number(jumlah) || 0) * (Number(panjang) || 0);
  return {
    Rinci: rinci,
    Jumlah_Biaya: dua(total),
    Meter: dua(meter),
    Biaya_Per_M: meter > 0 ? dua(total / meter) : null,
    Harga_Kurang: kurang,
    Harga_Lama: lama,
  };
};

module.exports = {
  T,
  getBrowseHargaObat,
  ambilHargaBanyakBulan,
  ambilHargaBerlaku,
  hargaBiayaBaris,
  hitungBiayaSpk,
};
