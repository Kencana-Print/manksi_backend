const db = require("../../../config/database");

// Gudang Finished Goods (sama dengan konstanta di modul barcode koli dan approval SJ)
const GUDANG_FG = "GFG01";

// Satu query untuk browse dan export, supaya angkanya selalu sama.
// Stok = saldo ledger tmasterstok_jadi di GFG01 per SPK.
// Koli = jumlah koli berstatus DITERIMA_FG milik SPK tersebut.
// Baris kosong (stok 0 dan koli 0) disembunyikan kecuali tampilkanKosong.
const ambilData = async (query = {}, canLihatCus = false) => {
  const tampilkanKosong = String(query.tampilkanKosong) === "true";

  const custCols = canLihatCus
    ? "c.Cus_nama AS Customer, c.Cus_alamat AS Alamat"
    : `"" AS Customer, "" AS Alamat`;

  const filterKosong = tampilkanKosong
    ? ""
    : "WHERE x.Stok <> 0 OR x.Koli <> 0";

  // Ledger GFG01 adalah sumbernya (satu baris per SPK). tbarang, tspk, dan
  // tmemospk hanya pelengkap (LEFT JOIN): data master yang kurang tidak boleh
  // menyembunyikan stok.
  const sql = `
    SELECT x.*, ${custCols}
    FROM (
      SELECT
        m.vkode AS Kode,
        DATE_FORMAT(s.spk_Tanggal, '%d-%m-%Y') AS Tanggal,
        IFNULL(NULLIF(b.brg_name, ''), IFNULL(s.spk_nama, '')) AS Nama,
        IFNULL(NULLIF(b.brg_ukuran, ''),
               IFNULL(s.spk_ukuran, IFNULL(o.mspk_ukuran, ''))) AS Ukuran,
        IFNULL(NULLIF(b.brg_kain, ''), IFNULL(s.spk_kain, '')) AS Kain,
        IFNULL(NULLIF(b.brg_finishing, ''),
               IFNULL(s.spk_finishing, IFNULL(o.mspk_finishing, ''))) AS Finishing,
        m.vstok AS Stok,
        IFNULL(k.vkoli, 0) AS Koli,
        g.gdg_nama AS Gudang,
        IFNULL(s.spk_cus_kode, o.mspk_cus_kode) AS Kodecus
      FROM (
        SELECT mst_brg_kode AS vkode,
               SUM(mst_stok_in - mst_stok_out) AS vstok
        FROM tmasterstok_jadi
        WHERE mst_gdg_kode = ?
        GROUP BY mst_brg_kode
      ) m
      LEFT JOIN tbarang b ON b.brg_kode = m.vkode
      LEFT JOIN (
        SELECT koli_spk_nomor AS vspk, COUNT(*) AS vkoli
        FROM tkoli
        WHERE koli_status = 'DITERIMA_FG'
        GROUP BY koli_spk_nomor
      ) k ON k.vspk = m.vkode
      LEFT JOIN tspk s ON s.SPK_Nomor = m.vkode
      LEFT JOIN tgudang g ON g.gdg_kode = ?
      LEFT JOIN tmemospk o ON o.mSPK_Nomor = m.vkode
    ) x
    LEFT JOIN tcustomer c ON c.Cus_kode = x.Kodecus
    ${filterKosong}
    ORDER BY x.Nama, x.Kode
  `;

  const [rows] = await db.query(sql, [GUDANG_FG, GUDANG_FG]);
  return rows;
};

const getBrowse = (query, canLihatCus) => ambilData(query, canLihatCus);
const getExportData = (query, canLihatCus) => ambilData(query, canLihatCus);

module.exports = { getBrowse, getExportData };
