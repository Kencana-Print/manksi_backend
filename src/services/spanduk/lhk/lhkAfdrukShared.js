const {
  galat,
  teks,
  round2,
  cekTutupBuku,
  buatPembantuLhk,
} = require("./lhkCommon");

const T = {
  hdr: "tlhk_afdruk_hdr",
  dtl: "tlhk_afdruk_dtl",
  dtl2: "tlhk_afdruk_dtl_2", // Detail Plangkan: qty per ukuran per SPK
  hpDtl2: "tlhk_hapusplangkan_dtl_2", // Plangkan dari LHK Hapus Plankan (sumber kunci)
  hpHdr: "tlhk_hapusplangkan_hdr", // tanggal HP, untuk memilih HP terakhir
  ukuran: "tms_plangkan_2", // master 15 ukuran plangkan
  pabrik: "tpabrik",
  spk: "tspk",
  memoSpk: "tmemospk",
  bahan: "tlhk_afdruk_bahan",
  barang: "tbarang_new",
  stok: "tmasterstok_penolong",
  garmenBrg: "tgarmen_brg",
  stokObat: "tmasterstok_obat",
  stokAcc: "tmasterstok_acc",
  stokSparepart: "tmasterstok_sparepart",
  stokAtk: "tmasterstok_atk",
};

// Bahan pemakaian = master tgarmen_brg kategori SPANDUK. Dipakai LHK Afdruk
// dan LHK Hapus Plankan.
const KTG_BAHAN = "SPANDUK";
const MAKS_QTY_BAHAN = 9999999999.99; // decimal(12,2)
const MAKS_KODE_BAHAN = 20; // varchar(20)
// Bahan yang dicatat dan dipotong stoknya di LHK Hapus Plankan. Di Afdruk hanya
// boleh bila sudah ada di LHK itu sendiri (LHK lama). Kode = tgarmen_brg.brg_kode.
const KODE_BAHAN_HP = ["AK260272", "S0007", "S0045", "S0003", "S0001", "S0094"];
const MAKS_KODE_LOKASI_STOK = 3; // mst_cab char(3)

const qtyBahan = (v, label) => {
  const s = teks(v);
  if (!/^\d+(\.\d+)?$/.test(s)) {
    throw galat(`${label} harus angka lebih dari 0 (desimal pakai titik)`);
  }
  const n = round2(Number(s));
  if (n <= 0) {
    throw galat(`${label} harus lebih dari 0`);
  }
  if (n > MAKS_QTY_BAHAN) {
    throw galat(`${label} terlalu besar`);
  }
  return n;
};

// Body.Bahan: [{ Kode_Bahan (string), Qty }], boleh kosong
const siapkanBahan = (daftar) => {
  const list = Array.isArray(daftar) ? daftar : [];
  const sudah = new Set();
  return list.map((t, i) => {
    const label = `Bahan ${i + 1}`;
    const kode = teks(t?.Kode_Bahan).toUpperCase();
    if (!kode) {
      throw galat(`${label}: bahan wajib dipilih`);
    }
    if (kode.length > MAKS_KODE_BAHAN) {
      throw galat(`${label}: kode bahan maksimal ${MAKS_KODE_BAHAN} karakter`);
    }
    if (sudah.has(kode)) {
      throw galat(`${label}: bahan ${kode} sudah ada di daftar`);
    }
    sudah.add(kode);
    return { kode, qty: qtyBahan(t.Qty, `${label}: Qty`) };
  });
};

// Bahan harus ada di master tgarmen_brg kategori SPANDUK dan aktif. Bahan yang
// sudah tercatat di LHK ini (sudahAda) tetap boleh walau dinonaktifkan.
// PK master = (brg_jenis, brg_kode): kode yang sama di dua jenis ditolak.
// Mengembalikan peta kode (huruf besar) -> baris master.
const validasiBahan = async (q, bahan, sudahAda = new Set()) => {
  if (bahan.length === 0) {
    return new Map();
  }
  const [master] = await q.query(
    `SELECT brg_kode, brg_satuan, brg_aktif
     FROM ${T.garmenBrg}
     WHERE brg_ktg = ? AND brg_kode IN (?)`,
    [KTG_BAHAN, bahan.map((b) => b.kode)],
  );
  const peta = new Map();
  for (const m of master) {
    const k = String(m.brg_kode).toUpperCase();
    if (peta.has(k)) {
      throw galat(`Kode bahan ${k} ada di lebih dari satu jenis barang master`);
    }
    peta.set(k, m);
  }
  bahan.forEach((b, i) => {
    const m = peta.get(b.kode);
    if (!m) {
      throw galat(
        `Bahan ${i + 1}: ${b.kode} bukan bahan spanduk atau tidak ada di master`,
      );
    }
    if (m.brg_aktif !== "Y" && !sudahAda.has(b.kode)) {
      throw galat(`Bahan ${i + 1}: ${b.kode} sudah tidak aktif`);
    }
  });
  return peta;
};

// Belum ada pemakai LHK (kunci rantai LHK menunggu keputusan)
const TABEL_PEMAKAI_LHK = [];

const pembantu = buatPembantuLhk({
  T,
  kolomNomorHdr: "lah_nomor",
  kolomNomorDtl: "lad_lah_nomor",
  kolomSpkDtl: "lad_spk_nomor",
  tabelPemakai: TABEL_PEMAKAI_LHK,
});

module.exports = {
  T,
  galat,
  cekTutupBuku,
  filterCabang: pembantu.filterCabang,
  pastikanLhkDiCabang: pembantu.pastikanLhkDiCabang,
  pastikanBelumDipakai: pembantu.pastikanBelumDipakai,
  ambilInfoSpk: pembantu.ambilInfoSpk,
  periksaSumber: pembantu.periksaSumber,
  pastikanPabrik: pembantu.pastikanPabrik,
  KTG_BAHAN,
  siapkanBahan,
  validasiBahan,
  KODE_BAHAN_HP,
  MAKS_KODE_LOKASI_STOK,
};
