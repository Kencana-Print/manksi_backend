const db = require("../../config/database");
const {
  validasiPeriode,
  bolehLihatSemuaCabang,
  cabangUser,
} = require("./lhk/lhkCommon");

const T = {
  hdr: "tpemakaian_bahan_hdr",
  dtl: "tpemakaian_bahan_dtl",
  spk: "tspk",
  memoSpk: "tmemospk",
  bahan: "tbahan",
  lhk: "tlhk_cetak_hdr",
  realHdr: "tproduksiminta_hdr",
  realDtl: "tproduksiminta_dtl",
  realAlok: "tproduksiminta_dtl3",
  mintaHdr: "tmintabahan_hdr",
  mintaDtl: "tmintabahan_dtl",
};

// Non-superadmin hanya melihat dokumen untuk LHK Cetak pabriknya (alias h = hdr)
const filterCabang = (user) => {
  if (bolehLihatSemuaCabang(user)) {
    return { sql: "", params: [] };
  }
  return {
    sql: `AND EXISTS (
            SELECT 1 FROM ${T.lhk} c
            WHERE c.lch_nomor = h.pmb_lhk_nomor
              AND UPPER(TRIM(c.lch_pab_kode)) = ?)`,
    params: [cabangUser(user)],
  };
};

// Satu baris per (dokumen, SPK/MAP, bahan) dalam periode, beserta:
//  minta     = total Permintaan Bahan format baru untuk SPK/MAP + bahan itu
//  diterima  = total Realisasi aktif SPK/MAP itu untuk bahan itu
//  pakai_kum = total Aktual semua dokumen SPK/MAP itu untuk bahan itu
//  waste_kum = idem untuk Waste
// Sisa = diterima - pakai_kum - waste_kum (dihitung di query pemanggil).
// Posisi saat ini, TIDAK dibatasi tanggal dokumen: Realisasi boleh bertanggal
// sesudah LHK (input terlambat) dan form juga menghitung saldo roll tanpa
// batas tanggal. Placeholder: 2 buah (tglAwal, tglAkhir).
// "* 1e0" supaya DECIMAL kembali sebagai angka.
const SQL_BARIS = `
  SELECT d.pmbd_pmb_nomor AS nomor,
         d.pmbd_spk_nomor AS spk,
         d.pmbd_bhn_kode AS bhn_kode,
         SUM(d.pmbd_pakai) * 1e0 AS pakai,
         SUM(d.pmbd_waste) * 1e0 AS waste,
         COUNT(DISTINCT d.pmbd_barcode) AS jml_roll,
         COUNT(DISTINCT CASE WHEN d.pmbd_retur = 'Y' THEN d.pmbd_barcode END)
           AS jml_retur,
         GROUP_CONCAT(DISTINCT NULLIF(d.pmbd_keterangan, '') SEPARATOR '; ') AS ket,
         IFNULL((
           SELECT SUM(md.mind_jumlah)
           FROM ${T.mintaDtl} md
           JOIN ${T.mintaHdr} mh ON mh.min_nomor = md.mind_nomor
           WHERE md.mind_spk_nomor = d.pmbd_spk_nomor
             AND mh.min_bhn_kode = d.pmbd_bhn_kode
         ), 0) * 1e0 AS minta,
         (IFNULL((
           SELECT SUM(rd.promind_Jumlah)
           FROM ${T.realHdr} rh
           JOIN ${T.realDtl} rd ON rd.promind_promin_Nomor = rh.promin_nomor
           WHERE rh.promin_spk_nomor = d.pmbd_spk_nomor
             AND rh.promin_aktif = 'Y'
             AND rd.promind_bhn_kode = d.pmbd_bhn_kode
         ), 0)
         + IFNULL((
           SELECT SUM(ra.promind3_jumlah)
           FROM ${T.realAlok} ra
           JOIN ${T.realHdr} rh2 ON rh2.promin_nomor = ra.promind3_promin_nomor
           WHERE ra.promind3_spk_nomor = d.pmbd_spk_nomor
             AND rh2.promin_aktif = 'Y'
             AND EXISTS (SELECT 1 FROM ${T.realDtl} rd2
                         WHERE rd2.promind_promin_Nomor = rh2.promin_nomor
                           AND rd2.promind_bhn_kode = d.pmbd_bhn_kode)
         ), 0)) * 1e0 AS diterima,
         IFNULL((
           SELECT SUM(y.pmbd_pakai)
           FROM ${T.hdr} x
           JOIN ${T.dtl} y ON y.pmbd_pmb_nomor = x.pmb_nomor
           WHERE y.pmbd_spk_nomor = d.pmbd_spk_nomor
             AND y.pmbd_bhn_kode = d.pmbd_bhn_kode
         ), 0) * 1e0 AS pakai_kum,
         IFNULL((
           SELECT SUM(y.pmbd_waste)
           FROM ${T.hdr} x
           JOIN ${T.dtl} y ON y.pmbd_pmb_nomor = x.pmb_nomor
           WHERE y.pmbd_spk_nomor = d.pmbd_spk_nomor
             AND y.pmbd_bhn_kode = d.pmbd_bhn_kode
         ), 0) * 1e0 AS waste_kum
  FROM ${T.dtl} d
  JOIN ${T.hdr} h ON h.pmb_nomor = d.pmbd_pmb_nomor
  WHERE h.pmb_tanggal BETWEEN ? AND ?
  GROUP BY d.pmbd_pmb_nomor, d.pmbd_spk_nomor, d.pmbd_bhn_kode, h.pmb_tanggal
`;

const TOLERANSI_YARD = 0.01;
const bulat2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmtYd = (n) =>
  Number(n).toLocaleString("id-ID", { maximumFractionDigits: 2 });

// Info Retur untuk dokumen pada periode:
//  - roll yang ditandai Retur beserta sisanya (diterima - seluruh aktual + waste)
//  - nomor RETL dan RETP yang tertaut ke dokumen
// Alias h = tpemakaian_bahan_hdr (dipakai filter cabang).
const ambilInfoRetur = async (tglAwal, tglAkhir, cab) => {
  const hasil = {
    yardPerNomor: new Map(),
    infoPerBaris: new Map(),
    retl: new Map(),
    retp: new Map(),
  };
  const [bertanda] = await db.query(
    `SELECT DISTINCT d.pmbd_pmb_nomor AS nomor, d.pmbd_spk_nomor AS spk,
            d.pmbd_bhn_kode AS bhn, d.pmbd_barcode AS barcode
     FROM ${T.dtl} d
     JOIN ${T.hdr} h ON h.pmb_nomor = d.pmbd_pmb_nomor
     WHERE d.pmbd_retur = 'Y' AND h.pmb_tanggal BETWEEN ? AND ?
     ${cab.sql}
     ORDER BY d.pmbd_pmb_nomor, d.pmbd_spk_nomor, d.pmbd_barcode`,
    [tglAwal, tglAkhir, ...cab.params],
  );
  if (bertanda.length === 0) {
    return hasil;
  }

  const barcodes = [...new Set(bertanda.map((r) => r.barcode))];
  const [terima] = await db.query(
    `SELECT d2.promind2_barcode AS barcode, SUM(d2.promind2_jumlah) AS diterima
     FROM tproduksiminta_dtl2 d2
     JOIN ${T.realHdr} rh
       ON rh.promin_nomor = d2.promind2_promin_nomor AND rh.promin_aktif = 'Y'
     WHERE d2.promind2_barcode IN (?)
     GROUP BY d2.promind2_barcode`,
    [barcodes],
  );
  const [pakai] = await db.query(
    `SELECT pmbd_barcode AS barcode, SUM(pmbd_pakai + pmbd_waste) AS terpakai
     FROM ${T.dtl} WHERE pmbd_barcode IN (?) GROUP BY pmbd_barcode`,
    [barcodes],
  );
  const petaTerima = new Map(
    terima.map((r) => [r.barcode, Number(r.diterima)]),
  );
  const petaPakai = new Map(pakai.map((r) => [r.barcode, Number(r.terpakai)]));
  const sisaRoll = (barcode) =>
    Math.max(
      bulat2((petaTerima.get(barcode) || 0) - (petaPakai.get(barcode) || 0)),
      0,
    );

  const sudahDihitung = new Set();
  for (const r of bertanda) {
    const sisa = sisaRoll(r.barcode);
    const kunciBaris = `${r.nomor}|${r.spk}|${r.bhn}`;
    const info = hasil.infoPerBaris.get(kunciBaris) || [];
    info.push(`${r.barcode} (${fmtYd(sisa)} yd)`);
    hasil.infoPerBaris.set(kunciBaris, info);

    // Yard dokumen: tiap roll dihitung sekali walau dipakai beberapa SPK/MAP
    const kunciRoll = `${r.nomor}|${r.barcode}`;
    if (!sudahDihitung.has(kunciRoll) && sisa > TOLERANSI_YARD) {
      sudahDihitung.add(kunciRoll);
      hasil.yardPerNomor.set(
        r.nomor,
        bulat2((hasil.yardPerNomor.get(r.nomor) || 0) + sisa),
      );
    }
  }

  const daftarNomor = [...new Set(bertanda.map((r) => r.nomor))];
  const [retl] = await db.query(
    `SELECT proret_pmb AS pmb, proret_nomor AS retl FROM tproduksireturlog_hdr
     WHERE proret_pmb IN (?)`,
    [daftarNomor],
  );
  retl.forEach((r) => hasil.retl.set(r.pmb, r.retl));
  const [retp] = await db.query(
    `SELECT l.proret_pmb AS pmb, p.proret_nomor AS retp
     FROM tproduksireturlog_hdr l
     JOIN tproduksiretur_hdr p ON p.proret_log = l.proret_nomor
     WHERE l.proret_pmb IN (?)`,
    [daftarNomor],
  );
  retp.forEach((r) => hasil.retp.set(r.pmb, r.retp));
  return hasil;
};

// Browse master: satu baris per dokumen (satu dokumen = satu LHK Cetak).
// Semua angka dalam satuan master (yard).
const getBrowsePemakaianBahan = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user);

  const query = `
    SELECT h.pmb_nomor AS Nomor,
           DATE_FORMAT(h.pmb_tanggal, '%Y-%m-%d') AS Tanggal,
           h.pmb_lhk_nomor AS Nomor_LHK,
           IFNULL(a.daftar_spk, '') AS Daftar_SPK,
           IFNULL(a.jml_spk, 0) AS Jumlah_SPK,
           IFNULL(a.jml_roll, 0) AS Jumlah_Roll,
           IFNULL(a.jml_retur, 0) AS Jumlah_Retur,
           IFNULL(a.total_pakai, 0) AS Total_Pakai,
           IFNULL(a.total_waste, 0) AS Total_Waste,
           h.pmb_keterangan AS Keterangan,
           h.user_create AS User_Input,
           DATE_FORMAT(h.date_create, '%Y-%m-%d %H:%i') AS Tgl_Input
    FROM ${T.hdr} h
    LEFT JOIN (
      SELECT d.pmbd_pmb_nomor AS nomor,
             COUNT(DISTINCT d.pmbd_spk_nomor) AS jml_spk,
             COUNT(DISTINCT d.pmbd_barcode) AS jml_roll,
             COUNT(DISTINCT CASE WHEN d.pmbd_retur = 'Y' THEN d.pmbd_barcode END)
               AS jml_retur,
             ROUND(SUM(d.pmbd_pakai), 3) AS total_pakai,
             ROUND(SUM(d.pmbd_waste), 3) AS total_waste,
             GROUP_CONCAT(DISTINCT d.pmbd_spk_nomor
                          ORDER BY d.pmbd_spk_nomor SEPARATOR ', ') AS daftar_spk
      FROM ${T.dtl} d
      JOIN ${T.hdr} hh ON hh.pmb_nomor = d.pmbd_pmb_nomor
                      AND hh.pmb_tanggal BETWEEN ? AND ?
      GROUP BY d.pmbd_pmb_nomor
    ) a ON a.nomor = h.pmb_nomor
    WHERE h.pmb_tanggal BETWEEN ? AND ?
    ${cab.sql}
    ORDER BY h.pmb_tanggal DESC, h.pmb_nomor DESC
  `;
  const [rows] = await db.query(query, [
    tglAwal,
    tglAkhir,
    tglAwal,
    tglAkhir,
    ...cab.params,
  ]);
  const retur = await ambilInfoRetur(tglAwal, tglAkhir, cab);
  return rows.map((r) => ({
    ...r,
    Yard_Retur: retur.yardPerNomor.get(r.Nomor) || 0,
    No_Retur: retur.retl.get(r.Nomor) || "",
    No_Approve: retur.retp.get(r.Nomor) || "",
  }));
};

// Browse detail: satu baris per (dokumen, SPK/MAP, bahan) pada periode.
// Kebutuhan hanya terisi untuk bahan utama SPK (spk_bhn_kode); bahan TAMBAHAN
// dan MAP kosong.
const getDetailPemakaianBahan = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user);

  const query = `
    SELECT q.nomor AS Nomor,
           h.pmb_lhk_nomor AS Nomor_LHK,
           q.spk AS Nomor_SPK,
           COALESCE(s.spk_nama, m.mspk_nama) AS Nama_SPK,
           q.bhn_kode AS Kode_Bahan,
           b.Bhn_Name AS Nama_Bahan,
           b.Bhn_satuan AS Satuan,
           CASE WHEN q.bhn_kode = s.spk_bhn_kode
                THEN s.spk_bhn_butuh_yard * 1e0 END AS Kebutuhan_Yard,
           q.minta AS Minta,
           q.diterima AS Diterima,
           q.pakai AS Pakai,
           q.waste AS Waste,
           ROUND(q.diterima - q.pakai_kum - q.waste_kum, 3) AS Sisa,
           q.jml_roll AS Jumlah_Roll,
           q.jml_retur AS Jumlah_Retur,
           q.ket AS Keterangan
    FROM (${SQL_BARIS}) q
    JOIN ${T.hdr} h ON h.pmb_nomor = q.nomor
    LEFT JOIN ${T.spk} s ON s.spk_nomor = q.spk
    LEFT JOIN ${T.memoSpk} m ON m.mspk_nomor = q.spk
    LEFT JOIN ${T.bahan} b ON b.Bhn_kode = q.bhn_kode
    WHERE 1 = 1
    ${cab.sql}
    ORDER BY q.nomor, q.spk, q.bhn_kode
  `;
  const [rows] = await db.query(query, [tglAwal, tglAkhir, ...cab.params]);
  const retur = await ambilInfoRetur(tglAwal, tglAkhir, cab);
  return rows.map((r) => ({
    ...r,
    Info_Retur: (
      retur.infoPerBaris.get(`${r.Nomor}|${r.Nomor_SPK}|${r.Kode_Bahan}`) || []
    ).join("; "),
  }));
};

module.exports = {
  getBrowsePemakaianBahan,
  getDetailPemakaianBahan,
};
