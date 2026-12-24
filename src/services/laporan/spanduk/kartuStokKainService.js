const db = require("../../../config/database");

// Awalan nomor referensi -> keterangan transaksi
// Gudang produksi tidak punya ledger di tmasterstok_bahan: mutasinya dihitung
// dari Realisasi (IN), Pemakaian Bahan dan Retur sisa roll (OUT), sama dengan
// Laporan Persediaan.
const GUDANG_PRODUKSI = "GP036";
const NAMA_GUDANG_PRODUKSI = "GUDANG PRODUKSI P02";

const KETERANGAN_REFERENSI = [
  ["PBG", "Bukti Penerimaan Barang"],
  ["PROG", "Realisasi Permintaan Bahan"],
  ["PMB", "Pemakaian Bahan"],
  ["RETL", "Retur Sisa Roll"],
  ["RETP", "Retur Permintaan Bahan"],
  ["KOR", "Koreksi Stok"],
];

const galat = (pesan) => Object.assign(new Error(pesan), { status: 400 });

const bulat = (n) => Math.round((Number(n) || 0) * 100) / 100;

const cekPeriode = (tglAwal, tglAkhir) => {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(tglAwal || "") || !re.test(tglAkhir || "")) {
    throw galat("Periode tidak valid (format YYYY-MM-DD)");
  }
  if (tglAwal > tglAkhir) {
    throw galat("Tanggal awal tidak boleh melebihi tanggal akhir");
  }
};

const keteranganReferensi = (nomor) => {
  const ref = String(nomor || "").toUpperCase();
  const cocok = KETERANGAN_REFERENSI.find(([awalan]) => ref.startsWith(awalan));
  return cocok ? cocok[1] : `Lainnya (${ref.slice(0, 4)})`;
};

const filterGudang = (gudang) => (gudang ? "AND m.mst_gdg_kode = ?" : "");

// Mutasi gudang produksi sampai tglAkhir (kode kosong = semua bahan SB)
const getMutasiProduksi = async (tglAkhir, kode = "") => {
  const filterReal = kode ? "AND d.promind_bhn_kode = ?" : "";
  const filterPmb = kode ? "AND d.pmbd_bhn_kode = ?" : "";
  const filterRet = kode ? "AND d.proretd_bhn_kode = ?" : "";
  const tambah = kode ? [kode] : [];

  const [diterima] = await db.query(
    `SELECT d.promind_bhn_kode AS kode, h.promin_nomor AS nomor_ref,
            DATE_FORMAT(h.promin_tanggal, '%Y-%m-%d') AS tanggal,
            SUM(d.promind_Jumlah) AS jml_in, 0 AS jml_out
     FROM tproduksiminta_dtl d
     INNER JOIN tproduksiminta_hdr h ON h.promin_nomor = d.promind_promin_nomor
     WHERE h.promin_aktif = 'Y' AND h.promin_gdgp_kode = ?
       AND h.promin_tanggal <= ? AND d.promind_bhn_kode LIKE 'SB%' ${filterReal}
     GROUP BY d.promind_bhn_kode, h.promin_nomor, h.promin_tanggal`,
    [GUDANG_PRODUKSI, tglAkhir, ...tambah],
  );
  const [dipakai] = await db.query(
    `SELECT d.pmbd_bhn_kode AS kode, h.pmb_nomor AS nomor_ref,
            DATE_FORMAT(h.pmb_tanggal, '%Y-%m-%d') AS tanggal,
            0 AS jml_in, SUM(d.pmbd_pakai + d.pmbd_waste) AS jml_out
     FROM tpemakaian_bahan_dtl d
     INNER JOIN tpemakaian_bahan_hdr h ON h.pmb_nomor = d.pmbd_pmb_nomor
     WHERE h.pmb_tanggal <= ? AND d.pmbd_bhn_kode LIKE 'SB%' ${filterPmb}
     GROUP BY d.pmbd_bhn_kode, h.pmb_nomor, h.pmb_tanggal`,
    [tglAkhir, ...tambah],
  );
  const [retur] = await db.query(
    `SELECT d.proretd_bhn_kode AS kode, h.proret_nomor AS nomor_ref,
            DATE_FORMAT(h.proret_tanggal, '%Y-%m-%d') AS tanggal,
            0 AS jml_in, SUM(d.proretd_jumlah) AS jml_out
     FROM tproduksireturlog_dtl d
     INNER JOIN tproduksireturlog_hdr h ON h.proret_nomor = d.proretd_proret_nomor
     WHERE h.proret_pmb IS NOT NULL AND DATE(h.proret_tanggal) <= ?
       AND d.proretd_bhn_kode LIKE 'SB%' ${filterRet}
     GROUP BY d.proretd_bhn_kode, h.proret_nomor, h.proret_tanggal`,
    [tglAkhir, ...tambah],
  );
  return [...diterima, ...dipakai, ...retur].map((r) => ({
    kode: r.kode,
    nomor_ref: r.nomor_ref,
    tanggal: r.tanggal,
    jml_in: Number(r.jml_in) || 0,
    jml_out: Number(r.jml_out) || 0,
  }));
};

const getGudang = async () => {
  const [rows] = await db.query(
    `SELECT DISTINCT m.mst_gdg_kode AS kode, IFNULL(g.gdg_nama, m.mst_gdg_kode) AS nama
     FROM tmasterstok_bahan m
     LEFT JOIN tgudang g ON g.gdg_kode = m.mst_gdg_kode
     WHERE m.mst_aktif = 'Y' AND m.mst_brg_kode LIKE 'SB%'
     ORDER BY m.mst_gdg_kode`,
  );
  if (!rows.some((r) => r.kode === GUDANG_PRODUKSI)) {
    rows.push({ kode: GUDANG_PRODUKSI, nama: NAMA_GUDANG_PRODUKSI });
  }
  return rows;
};

const getBrowse = async ({ tglAwal, tglAkhir, gudang = "" }) => {
  cekPeriode(tglAwal, tglAkhir);
  const pakaiLedger = gudang !== GUDANG_PRODUKSI;
  const pakaiProduksi = !gudang || gudang === GUDANG_PRODUKSI;

  const hasil = new Map(); // kode -> baris (angka mentah)

  if (pakaiLedger) {
    const params = [tglAwal, tglAwal, tglAwal, tglAkhir];
    if (gudang) params.push(gudang);
    const [rows] = await db.query(
      `SELECT m.mst_brg_kode AS kode, b.Bhn_Name AS nama,
              IFNULL(b.bhn_panjang, 0) AS panjang, IFNULL(b.bhn_lebar, 0) AS lebar,
              b.bhn_konstruksi AS konstruksi,
              SUM(CASE WHEN m.mst_tanggal < ? THEN m.mst_stok_in - m.mst_stok_out ELSE 0 END) AS stock_awal,
              SUM(CASE WHEN m.mst_tanggal >= ? THEN m.mst_stok_in ELSE 0 END) AS jml_in,
              SUM(CASE WHEN m.mst_tanggal >= ? THEN m.mst_stok_out ELSE 0 END) AS jml_out
       FROM tmasterstok_bahan m
       JOIN tbahan b ON b.Bhn_kode = m.mst_brg_kode
       WHERE m.mst_aktif = 'Y' AND m.mst_brg_kode LIKE 'SB%'
         AND m.mst_tanggal <= ? ${filterGudang(gudang)}
       GROUP BY m.mst_brg_kode, b.Bhn_Name, b.bhn_panjang, b.bhn_lebar, b.bhn_konstruksi`,
      params,
    );
    rows.forEach((r) =>
      hasil.set(r.kode, {
        kode: r.kode,
        nama: r.nama,
        panjang: Number(r.panjang),
        lebar: Number(r.lebar),
        konstruksi: r.konstruksi,
        stock_awal: Number(r.stock_awal) || 0,
        jml_in: Number(r.jml_in) || 0,
        jml_out: Number(r.jml_out) || 0,
      }),
    );
  }

  if (pakaiProduksi) {
    const mutasi = await getMutasiProduksi(tglAkhir);
    const kodeBaru = [
      ...new Set(mutasi.map((m) => m.kode).filter((k) => !hasil.has(k))),
    ];
    if (kodeBaru.length) {
      const [info] = await db.query(
        `SELECT Bhn_kode AS kode, Bhn_Name AS nama, IFNULL(bhn_panjang, 0) AS panjang,
                IFNULL(bhn_lebar, 0) AS lebar, bhn_konstruksi AS konstruksi
         FROM tbahan WHERE Bhn_kode IN (?)`,
        [kodeBaru],
      );
      info.forEach((b) =>
        hasil.set(b.kode, {
          kode: b.kode,
          nama: b.nama,
          panjang: Number(b.panjang),
          lebar: Number(b.lebar),
          konstruksi: b.konstruksi,
          stock_awal: 0,
          jml_in: 0,
          jml_out: 0,
        }),
      );
    }
    mutasi.forEach((m) => {
      const r = hasil.get(m.kode);
      if (!r) return;
      if (m.tanggal < tglAwal) r.stock_awal += m.jml_in - m.jml_out;
      else {
        r.jml_in += m.jml_in;
        r.jml_out += m.jml_out;
      }
    });
  }

  return [...hasil.values()]
    .map((r) => {
      const awal = bulat(r.stock_awal);
      const masuk = bulat(r.jml_in);
      const keluar = bulat(r.jml_out);
      return {
        kode: r.kode,
        nama: r.nama,
        divisi: "SPANDUK",
        kategori: "BAHAN BAKU UTAMA",
        konstruksi: r.konstruksi || "-",
        panjang: r.panjang,
        lebar: r.lebar,
        satuan: "YARD",
        stock_awal: awal,
        jml_in: masuk,
        jml_out: keluar,
        stock_akhir: bulat(awal + masuk - keluar),
      };
    })
    .filter((r) => r.stock_awal !== 0 || r.jml_in !== 0 || r.jml_out !== 0)
    .sort((a, b) => a.kode.localeCompare(b.kode));
};

// Detail transaksi: satu bahan (kode diisi) atau semua bahan yang punya transaksi (kode kosong)
const getDetail = async ({ kode = "", tglAwal, tglAkhir, gudang = "" }) => {
  cekPeriode(tglAwal, tglAkhir);
  let hasil = [];

  if (gudang !== GUDANG_PRODUKSI) {
    const params = [tglAwal, tglAkhir];
    if (kode) params.push(kode);
    if (gudang) params.push(gudang);
    const [rows] = await db.query(
      `SELECT m.mst_brg_kode AS kode, b.Bhn_Name AS nama,
              IFNULL(b.bhn_panjang, 0) AS panjang, IFNULL(b.bhn_lebar, 0) AS lebar,
              b.bhn_konstruksi AS konstruksi,
              m.mst_noreferensi AS nomor_ref,
              DATE_FORMAT(m.mst_tanggal, '%Y-%m-%d') AS tanggal,
              IFNULL(g.gdg_nama, m.mst_gdg_kode) AS gudang,
              m.mst_stok_in AS jml_in, m.mst_stok_out AS jml_out
       FROM tmasterstok_bahan m
       JOIN tbahan b ON b.Bhn_kode = m.mst_brg_kode
       LEFT JOIN tgudang g ON g.gdg_kode = m.mst_gdg_kode
       WHERE m.mst_aktif = 'Y' AND m.mst_brg_kode LIKE 'SB%'
         AND m.mst_tanggal BETWEEN ? AND ?
         ${kode ? "AND m.mst_brg_kode = ?" : ""} ${filterGudang(gudang)}
       ORDER BY m.mst_brg_kode, m.mst_tanggal, m.date_create, m.mst_noreferensi`,
      params,
    );
    hasil = rows.map((r, i) => ({ ...r, urut: i, ord: 0 }));
  }

  if (!gudang || gudang === GUDANG_PRODUKSI) {
    const mutasi = (await getMutasiProduksi(tglAkhir, kode)).filter(
      (m) => m.tanggal >= tglAwal,
    );
    const kodeList = [...new Set(mutasi.map((m) => m.kode))];
    const info = new Map();
    if (kodeList.length) {
      const [bhn] = await db.query(
        `SELECT Bhn_kode AS kode, Bhn_Name AS nama, IFNULL(bhn_panjang, 0) AS panjang,
                IFNULL(bhn_lebar, 0) AS lebar, bhn_konstruksi AS konstruksi
         FROM tbahan WHERE Bhn_kode IN (?)`,
        [kodeList],
      );
      bhn.forEach((b) => info.set(b.kode, b));
    }
    mutasi.forEach((m, i) => {
      const b = info.get(m.kode) || {};
      hasil.push({
        kode: m.kode,
        nama: b.nama,
        panjang: b.panjang,
        lebar: b.lebar,
        konstruksi: b.konstruksi,
        nomor_ref: m.nomor_ref,
        tanggal: m.tanggal,
        gudang: NAMA_GUDANG_PRODUKSI,
        jml_in: m.jml_in,
        jml_out: m.jml_out,
        urut: i,
        ord: 1,
      });
    });
  }

  hasil.sort(
    (a, b) =>
      a.kode.localeCompare(b.kode) ||
      a.tanggal.localeCompare(b.tanggal) ||
      a.ord - b.ord ||
      a.urut - b.urut,
  );

  return hasil.map((r) => ({
    kode: r.kode,
    nama: r.nama,
    kategori: "BAHAN BAKU UTAMA",
    konstruksi: r.konstruksi || "-",
    panjang: Number(r.panjang) || 0,
    lebar: Number(r.lebar) || 0,
    nomor_ref: r.nomor_ref,
    tanggal: r.tanggal,
    keterangan: keteranganReferensi(r.nomor_ref),
    gudang: r.gudang,
    jml_in: bulat(r.jml_in),
    jml_out: bulat(r.jml_out),
    satuan: "METER",
  }));
};

module.exports = { getGudang, getBrowse, getDetail };
