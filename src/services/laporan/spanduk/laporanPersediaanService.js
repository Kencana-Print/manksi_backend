const db = require("../../../config/database");

const GUDANG_UTAMA = "WH006";
// Gudang produksi tidak punya ledger di tmasterstok_bahan: stoknya dihitung
// dari Realisasi (diterima) dikurangi Pemakaian Bahan (aktual + waste).
const GUDANG_PRODUKSI = "GP036";
const NAMA_GUDANG_PRODUKSI = "GUDANG PRODUKSI P02";

const normalisasiTanggal = (tanggal) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal || "")) {
    throw new Error("Tanggal periode tidak valid (format YYYY-MM-DD)");
  }
  return tanggal;
};

const bulat = (n) => Math.round((Number(n) || 0) * 100) / 100;

const getData = async ({ tanggal, sembunyiNol = false }) => {
  const tgl = normalisasiTanggal(tanggal);

  const [bahan] = await db.query(
    `SELECT b.Bhn_kode AS kode, b.Bhn_Name AS nama, b.bhn_konstruksi AS konstruksi,
            IFNULL(b.bhn_lebar, 0) AS lebar, IFNULL(b.bhn_panjang, 0) AS panjang,
            b.bhn_aktif AS aktif
     FROM tbahan b
     WHERE b.Bhn_kode LIKE 'SB%'
     ORDER BY b.Bhn_kode`,
  );

  const [stok] = await db.query(
    `SELECT mst_brg_kode AS kode, mst_gdg_kode AS gdg,
            SUM(mst_stok_in - mst_stok_out) AS stok
     FROM tmasterstok_bahan
     WHERE mst_aktif = 'Y' AND mst_brg_kode LIKE 'SB%' AND mst_tanggal <= ?
     GROUP BY mst_brg_kode, mst_gdg_kode`,
    [tgl],
  );

  // PO terakhir per bahan (hasil sudah terurut terbaru dulu, ambil kemunculan pertama)
  const [po] = await db.query(
    `SELECT d.pod_bhn_kode AS kode,
            COALESCE(NULLIF(d.pod_sup_kode, ''), h.po_sup_kode) AS sup_kode,
            s.sup_nama
     FROM tpo_dtl d
     JOIN tpo_hdr h ON h.po_nomor = d.pod_po_nomor
     LEFT JOIN tsupplier s ON s.sup_kode = COALESCE(NULLIF(d.pod_sup_kode, ''), h.po_sup_kode)
     WHERE d.pod_bhn_kode LIKE 'SB%' AND h.po_jenis = 5 AND h.po_close <> 9
       AND h.po_tanggal <= ?
     ORDER BY h.po_tanggal DESC, h.po_nomor DESC`,
    [tgl],
  );
  const supplierByKode = new Map();
  po.forEach((p) => {
    if (!supplierByKode.has(p.kode)) supplierByKode.set(p.kode, p);
  });

  // Stok gudang produksi = Realisasi aktif ke gudang produksi - Pemakaian (aktual + waste)
  const [diterimaProduksi] = await db.query(
    `SELECT d.promind_bhn_kode AS kode, SUM(d.promind_Jumlah) AS jumlah
     FROM tproduksiminta_dtl d
     INNER JOIN tproduksiminta_hdr h ON h.promin_nomor = d.promind_promin_nomor
     WHERE h.promin_aktif = 'Y' AND h.promin_gdgp_kode = ?
       AND h.promin_tanggal <= ? AND d.promind_bhn_kode LIKE 'SB%'
     GROUP BY d.promind_bhn_kode`,
    [GUDANG_PRODUKSI, tgl],
  );
  const [dipakaiProduksi] = await db.query(
    `SELECT d.pmbd_bhn_kode AS kode, SUM(d.pmbd_pakai + d.pmbd_waste) AS jumlah
     FROM tpemakaian_bahan_dtl d
     INNER JOIN tpemakaian_bahan_hdr h ON h.pmb_nomor = d.pmbd_pmb_nomor
     WHERE h.pmb_tanggal <= ? AND d.pmbd_bhn_kode LIKE 'SB%'
     GROUP BY d.pmbd_bhn_kode`,
    [tgl],
  );
  const stokProduksi = new Map();
  diterimaProduksi.forEach((r) =>
    stokProduksi.set(r.kode, Number(r.jumlah) || 0),
  );
  dipakaiProduksi.forEach((r) =>
    stokProduksi.set(
      r.kode,
      (stokProduksi.get(r.kode) || 0) - (Number(r.jumlah) || 0),
    ),
  );

  // Retur sisa roll (RETL dari Pemakaian) sudah keluar dari produksi sejak RETL
  // dibuat; stok gudang bahan baru bertambah saat RETP di-approve.
  const [returProduksi] = await db.query(
    `SELECT d.proretd_bhn_kode AS kode, SUM(d.proretd_jumlah) AS jumlah
     FROM tproduksireturlog_dtl d
     INNER JOIN tproduksireturlog_hdr h ON h.proret_nomor = d.proretd_proret_nomor
     WHERE h.proret_pmb IS NOT NULL AND DATE(h.proret_tanggal) <= ?
       AND d.proretd_bhn_kode LIKE 'SB%'
     GROUP BY d.proretd_bhn_kode`,
    [tgl],
  );
  returProduksi.forEach((r) =>
    stokProduksi.set(
      r.kode,
      (stokProduksi.get(r.kode) || 0) - (Number(r.jumlah) || 0),
    ),
  );

  const stokByKode = new Map();
  const kodeGudang = new Set([GUDANG_UTAMA, GUDANG_PRODUKSI]);
  stok.forEach((s) => {
    if (!stokByKode.has(s.kode)) stokByKode.set(s.kode, {});
    stokByKode.get(s.kode)[s.gdg] = bulat(s.stok);
    if (bulat(s.stok) !== 0) kodeGudang.add(s.gdg);
  });
  stokProduksi.forEach((v, kode) => {
    if (!stokByKode.has(kode)) stokByKode.set(kode, {});
    stokByKode.get(kode)[GUDANG_PRODUKSI] = bulat(v);
  });

  const kodeList = [...kodeGudang];
  const [namaGudang] = await db.query(
    `SELECT gdg_kode AS kode, gdg_nama AS nama FROM tgudang WHERE gdg_kode IN (?)`,
    [kodeList],
  );
  const namaMap = new Map(namaGudang.map((g) => [g.kode, g.nama]));
  namaMap.set(GUDANG_PRODUKSI, NAMA_GUDANG_PRODUKSI);
  const urutanGudang = (k) =>
    k === GUDANG_UTAMA ? 0 : k === GUDANG_PRODUKSI ? 1 : 2;
  const gudang = kodeList
    .sort((a, b) => urutanGudang(a) - urutanGudang(b) || a.localeCompare(b))
    .map((kode) => ({ kode, nama: namaMap.get(kode) || kode }));

  const total = {
    jumlah: 0,
    stok: Object.fromEntries(gudang.map((g) => [g.kode, 0])),
  };
  const rows = [];

  bahan.forEach((b) => {
    const stokGdg = stokByKode.get(b.kode) || {};
    const perGudang = {};
    let jumlah = 0;
    gudang.forEach((g) => {
      const v = stokGdg[g.kode] || 0;
      perGudang[g.kode] = v;
      jumlah += v;
    });
    jumlah = bulat(jumlah);
    // stok di gudang lain (tidak tampil sebagai kolom) tetap dihitung agar bahan tidak tersembunyi
    const adaStok = Object.values(stokGdg).some((v) => v !== 0);

    if (b.aktif !== 0 && !adaStok) return;
    if (sembunyiNol && !adaStok) return;

    const sup = supplierByKode.get(b.kode);
    rows.push({
      kategori: "BAHAN BAKU UTAMA",
      divisi: "SPANDUK",
      kode: b.kode,
      nama: b.nama,
      konstruksi: b.konstruksi || "-",
      lebar: Number(b.lebar),
      panjang: Number(b.panjang),
      satuan: "YARD",
      supplier_kode: sup?.sup_kode || "-",
      supplier_nama: sup?.sup_nama || "-",
      stok: perGudang,
      jumlah,
    });
    gudang.forEach(
      (g) =>
        (total.stok[g.kode] = bulat(total.stok[g.kode] + perGudang[g.kode])),
    );
    total.jumlah = bulat(total.jumlah + jumlah);
  });

  return { tanggal: tgl, gudang, rows, total };
};

module.exports = { getData };
