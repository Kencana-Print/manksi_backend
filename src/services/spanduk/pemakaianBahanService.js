const db = require("../../config/database");
const {
  validasiPeriode,
  adalahSuperadmin,
  bolehLihatSemuaCabang,
  cabangUser,
} = require("./lhk/lhkCommon");

const T = {
  hdr: "tpemakaian_bahan_hdr",
  dtl: "tpemakaian_bahan_dtl",
  spk: "tspk",
  bahan: "tbahan",
  realHdr: "tproduksiminta_hdr",
  realDtl: "tproduksiminta_dtl",
  realAlok: "tproduksiminta_dtl3",
};

// Non-superadmin hanya melihat dokumen untuk SPK cabangnya (alias s = tspk)
const filterCabang = (user) => {
  if (bolehLihatSemuaCabang(user)) {
    return { sql: "", params: [] };
  }
  return {
    sql: "AND UPPER(TRIM(s.spk_cab)) = ?",
    params: [cabangUser(user)],
  };
};

// Satu baris per (dokumen, bahan) dalam periode, beserta:
//  diterima  = total Realisasi aktif SPK itu untuk bahan itu sampai tanggal dokumen
//  pakai_kum = total Pakai semua dokumen SPK itu untuk bahan itu sampai tanggal dokumen
//  waste_kum = idem untuk Waste
// Sisa = diterima - pakai_kum - waste_kum (dihitung di query pemanggil).
// Placeholder: 2 buah (tglAwal, tglAkhir). "* 1e0" supaya DECIMAL kembali sebagai angka.
const SQL_BARIS = `
  SELECT d.pmbd_pmb_nomor AS nomor,
         d.pmbd_bhn_kode AS bhn_kode,
         SUM(d.pmbd_pakai) * 1e0 AS pakai,
         SUM(d.pmbd_waste) * 1e0 AS waste,
         SUM(d.pmbd_barcode <> '') AS jml_roll,
         GROUP_CONCAT(DISTINCT NULLIF(d.pmbd_keterangan, '') SEPARATOR '; ') AS ket,
         (IFNULL((
           SELECT SUM(rd.promind_Jumlah)
           FROM ${T.realHdr} rh
           JOIN ${T.realDtl} rd ON rd.promind_promin_Nomor = rh.promin_nomor
           WHERE rh.promin_spk_nomor = h.pmb_spk_nomor
             AND rh.promin_aktif = 'Y'
             AND rh.promin_tanggal <= h.pmb_tanggal
             AND rd.promind_bhn_kode = d.pmbd_bhn_kode
         ), 0)
         + IFNULL((
           SELECT SUM(ra.promind3_jumlah)
           FROM ${T.realAlok} ra
           JOIN ${T.realHdr} rh2 ON rh2.promin_nomor = ra.promind3_promin_nomor
           JOIN ${T.realDtl} rd2 ON rd2.promind_promin_Nomor = rh2.promin_nomor
           WHERE ra.promind3_spk_nomor = h.pmb_spk_nomor
             AND rh2.promin_aktif = 'Y'
             AND rh2.promin_tanggal <= h.pmb_tanggal
             AND rd2.promind_bhn_kode = d.pmbd_bhn_kode
         ), 0)) * 1e0 AS diterima,
         IFNULL((
           SELECT SUM(y.pmbd_pakai)
           FROM ${T.hdr} x
           JOIN ${T.dtl} y ON y.pmbd_pmb_nomor = x.pmb_nomor
           WHERE x.pmb_spk_nomor = h.pmb_spk_nomor
             AND x.pmb_tanggal <= h.pmb_tanggal
             AND y.pmbd_bhn_kode = d.pmbd_bhn_kode
         ), 0) * 1e0 AS pakai_kum,
         IFNULL((
           SELECT SUM(y.pmbd_waste)
           FROM ${T.hdr} x
           JOIN ${T.dtl} y ON y.pmbd_pmb_nomor = x.pmb_nomor
           WHERE x.pmb_spk_nomor = h.pmb_spk_nomor
             AND x.pmb_tanggal <= h.pmb_tanggal
             AND y.pmbd_bhn_kode = d.pmbd_bhn_kode
         ), 0) * 1e0 AS waste_kum
  FROM ${T.dtl} d
  JOIN ${T.hdr} h ON h.pmb_nomor = d.pmbd_pmb_nomor
  WHERE h.pmb_tanggal BETWEEN ? AND ?
  GROUP BY d.pmbd_pmb_nomor, d.pmbd_bhn_kode, h.pmb_spk_nomor, h.pmb_tanggal
`;

// Browse master: satu baris per dokumen (SPK + tanggal).
// Kebutuhan = tspk.spk_bhn_butuh_yard. Semua angka dalam satuan master (yard).
const getBrowsePemakaianBahan = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user);

  const query = `
    SELECT h.pmb_nomor AS Nomor,
           DATE_FORMAT(h.pmb_tanggal, '%Y-%m-%d') AS Tanggal,
           h.pmb_spk_nomor AS Nomor_SPK,
           s.spk_nama AS Nama_SPK,
           s.spk_jumlah AS Jumlah_Order,
           s.spk_bhn_kode AS Kode_Bahan_SPK,
           s.spk_bhn_butuh_yard * 1e0 AS Kebutuhan_Yard,
           IFNULL(a.jml_bahan, 0) AS Jumlah_Bahan,
           IFNULL(a.total_pakai, 0) AS Total_Pakai,
           IFNULL(a.total_waste, 0) AS Total_Waste,
           IFNULL(a.total_diterima, 0) AS Total_Diterima,
           IFNULL(a.total_sisa, 0) AS Total_Sisa,
           h.pmb_keterangan AS Keterangan,
           h.user_create AS User_Input,
           DATE_FORMAT(h.date_create, '%Y-%m-%d %H:%i') AS Tgl_Input
    FROM ${T.hdr} h
    LEFT JOIN ${T.spk} s ON s.spk_nomor = h.pmb_spk_nomor
    LEFT JOIN (
      SELECT nomor,
             COUNT(*) AS jml_bahan,
             ROUND(SUM(pakai), 3) AS total_pakai,
             ROUND(SUM(waste), 3) AS total_waste,
             ROUND(SUM(diterima), 3) AS total_diterima,
             ROUND(SUM(diterima - pakai_kum - waste_kum), 3) AS total_sisa
      FROM (${SQL_BARIS}) q
      GROUP BY nomor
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
  return rows;
};

// Browse detail: seluruh baris bahan pada periode.
// Kebutuhan hanya terisi untuk bahan utama SPK (spk_bhn_kode); bahan TAMBAHAN kosong.
const getDetailPemakaianBahan = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user);

  const query = `
    SELECT q.nomor AS Nomor,
           h.pmb_spk_nomor AS Nomor_SPK,
           q.bhn_kode AS Kode_Bahan,
           b.Bhn_Name AS Nama_Bahan,
           b.Bhn_satuan AS Satuan,
           CASE WHEN q.bhn_kode = s.spk_bhn_kode
                THEN s.spk_bhn_butuh_yard * 1e0 END AS Kebutuhan_Yard,
           q.diterima AS Diterima,
           q.pakai AS Pakai,
           q.waste AS Waste,
           ROUND(q.diterima - q.pakai_kum - q.waste_kum, 3) AS Sisa,
           q.ket AS Keterangan
    FROM (${SQL_BARIS}) q
    JOIN ${T.hdr} h ON h.pmb_nomor = q.nomor
    LEFT JOIN ${T.spk} s ON s.spk_nomor = h.pmb_spk_nomor
    LEFT JOIN ${T.bahan} b ON b.Bhn_kode = q.bhn_kode
    WHERE 1 = 1
    ${cab.sql}
    ORDER BY q.nomor, q.bhn_kode
  `;
  const [rows] = await db.query(query, [tglAwal, tglAkhir, ...cab.params]);
  return rows;
};

module.exports = {
  getBrowsePemakaianBahan,
  getDetailPemakaianBahan,
};
