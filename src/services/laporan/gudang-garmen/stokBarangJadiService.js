const db = require("../../../config/database");

// Gudang Finished Goods (punya laporan sendiri: Stok FG)
const GUDANG_FG = "GFG01";

const getBrowseGarmen = async (gudang = "", canLihatCus = false) => {
  const params = [];
  let gdgFilter = "";
  if (gudang) {
    gdgFilter = `WHERE mst_gdg_kode LIKE ?`;
    params.push(`%${gudang}%`);
  } else {
    // Area produksi: Gudang FG (GFG01) punya laporan sendiri (Stok FG)
    gdgFilter = `WHERE mst_gdg_kode <> 'GFG01'`;
  }

  const custCols = canLihatCus
    ? "c.Cus_nama AS Customer, c.Cus_alamat AS Alamat"
    : `"" AS Customer, "" AS Alamat`;

  const sql = `
    SELECT x.*, ${custCols}
    FROM (
      SELECT
        b.brg_kode AS Kode,
        DATE_FORMAT(s.spk_Tanggal, '%d-%m-%Y') AS Tanggal,
        b.brg_name AS Nama,
        b.brg_ukuran AS Ukuran,
        b.brg_kain AS Kain,
        b.brg_finishing AS Finishing,
        SUM(m.vstok) AS Stok,
        g.gdg_nama AS Gudang,
        IFNULL(s.spk_cus_kode, o.mspk_cus_kode) AS Kodecus
      FROM tbarang b
      INNER JOIN (
        SELECT mst_brg_kode AS vkode,
               mst_gdg_kode AS vgdg,
               SUM(mst_stok_in - mst_stok_out) AS vstok
        FROM tmasterstok_jadi
        ${gdgFilter}
        GROUP BY mst_brg_kode, mst_gdg_kode
      ) m ON m.vkode = b.brg_kode
      LEFT JOIN tspk s ON s.SPK_Nomor = b.Brg_kode
      LEFT JOIN tgudang g ON g.gdg_kode = m.vgdg
      LEFT JOIN tmemospk o ON o.mSPK_Nomor = b.Brg_kode
      WHERE b.brg_divisi IN (3,4,6)
      GROUP BY b.brg_kode, m.vgdg
    ) x
    LEFT JOIN tcustomer c ON c.Cus_kode = x.Kodecus
    ORDER BY x.Nama
  `;

  const [rows] = await db.query(sql, params);
  return rows;
};

// ─────────────────────────────────────────────────────────
// SPANDUK / MMT (divisi 1 dan 5).
// Sumbernya BUKAN ledger tmasterstok_jadi: ledger WH002/WH-010 tidak
// bermakna (minus besar, nyaris tanpa pemasukan). Sama seperti Delphi
// ufrmBrowsebrgjadi, stok dihitung per SPK:
//   Stok = total STBJ − SJ yang sudah approve (sj_approve = 1)
// Barang yang sudah diterima Gudang FG (dokumen TFG) tidak lagi di gudang
// produksi, dan SJ yang keluar dari GFG01 tidak mengurangi gudang produksi.
// Sebelum Gudang FG berjalan hasilnya identik dengan rumus Delphi.
// ─────────────────────────────────────────────────────────
const getBrowseSpanduk = async (gudang = "", canLihatCus = false) => {
  const custCols = canLihatCus
    ? "c.Cus_nama AS Customer, c.Cus_alamat AS Alamat"
    : `"" AS Customer, "" AS Alamat`;

  const params = [];
  let gdgStbj = "";
  if (gudang) {
    gdgStbj = "AND h.stbj_gdg_kode = ?";
    params.push(gudang);
  }

  const sql = `
    SELECT x.*, ${custCols}
    FROM (
      SELECT
        s.spk_nomor AS Kode,
        DATE_FORMAT(s.spk_tanggal, '%d-%m-%Y') AS Tanggal,
        s.spk_nama AS Nama,
        s.spk_ukuran AS Ukuran,
        s.spk_kain AS Kain,
        s.spk_finishing AS Finishing,
        IFNULL(s.spk_jumlah, 0) AS JmlOrder,
        i.jadi AS JmlJadi,
        IFNULL(o.kirim, 0) AS JmlKirim,
        i.jadi - IFNULL(f.masuk_fg, 0) - IFNULL(o.kirim_gdg, 0) AS Stok,
        DATE_FORMAT(o.last_kirim, '%d-%m-%Y') AS LastKirim,
        i.gudang AS Gudang,
        s.spk_cus_kode AS Kodecus
      FROM tspk s
      INNER JOIN (
        SELECT d.stbjd_spk_nomor AS spk,
               SUM(IFNULL(d.stbjd_jumlah, 0)) AS jadi,
               GROUP_CONCAT(DISTINCT g.gdg_nama ORDER BY g.gdg_nama SEPARATOR ', ') AS gudang
        FROM tstbj_dtl d
        INNER JOIN tstbj_hdr h ON h.stbj_nomor = d.stbjd_stbj_nomor
        INNER JOIN tspk sp ON sp.spk_nomor = d.stbjd_spk_nomor AND sp.spk_divisi IN (1, 5)
        LEFT JOIN tgudang g ON g.gdg_kode = h.stbj_gdg_kode
        WHERE 1 = 1 ${gdgStbj}
        GROUP BY d.stbjd_spk_nomor
      ) i ON i.spk = s.spk_nomor
      LEFT JOIN (
        SELECT d.sjd_spk_nomor AS spk,
               SUM(IFNULL(d.sjd_jumlah, 0)) AS kirim,
               SUM(CASE WHEN IFNULL(h.sj_gdg_kode, '') <> ? THEN IFNULL(d.sjd_jumlah, 0) ELSE 0 END) AS kirim_gdg,
               MAX(h.sj_tanggal) AS last_kirim
        FROM tsj_dtl d
        INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
        INNER JOIN tspk sp ON sp.spk_nomor = d.sjd_spk_nomor AND sp.spk_divisi IN (1, 5)
        WHERE h.sj_divisi IN (1, 5) AND h.sj_approve = 1
        GROUP BY d.sjd_spk_nomor
      ) o ON o.spk = s.spk_nomor
      LEFT JOIN (
        SELECT mst_brg_kode AS spk, SUM(mst_stok_in) AS masuk_fg
        FROM tmasterstok_jadi
        WHERE mst_gdg_kode = ? AND mst_noreferensi LIKE 'TFG%'
        GROUP BY mst_brg_kode
      ) f ON f.spk = s.spk_nomor
      WHERE s.spk_divisi IN (1, 5)
    ) x
    LEFT JOIN tcustomer c ON c.Cus_kode = x.Kodecus
    WHERE x.Stok <> 0
    ORDER BY x.Nama
  `;

  // urutan placeholder sesuai teks SQL: gudang STBJ (bila ada), GFG01 (SJ), GFG01 (ledger TFG)
  const [rows] = await db.query(sql, [...params, GUDANG_FG, GUDANG_FG]);
  return rows;
};

// Browse + export memakai satu sumber, supaya angka di layar dan di Excel sama.
// spanduk = false (default) menjaga pemanggil lain (dashboard) tetap seperti semula.
const getBrowse = async (
  gudang = "",
  canLihatCus = false,
  { spanduk = false } = {},
) => {
  if (!spanduk) return getBrowseGarmen(gudang, canLihatCus);
  const [garmen, sp] = await Promise.all([
    getBrowseGarmen(gudang, canLihatCus),
    getBrowseSpanduk(gudang, canLihatCus),
  ]);
  return [...garmen, ...sp].sort((a, b) =>
    String(a.Nama || "").localeCompare(String(b.Nama || "")),
  );
};

const getExportData = (gudang = "", canLihatCus = false, opsi = {}) =>
  getBrowse(gudang, canLihatCus, opsi);

module.exports = {
  getBrowse,
  getExportData,
};
