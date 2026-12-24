const db = require("../../../config/database");

const getBrowse = async (gudang = "", canLihatCus = false) => {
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

const getExportData = async (gudang = "", canLihatCus = false) => {
  const custCols = canLihatCus
    ? "c.Cus_nama AS Customer, c.Cus_alamat AS Alamat"
    : `"" AS Customer, "" AS Alamat`;

  const sql = `
    SELECT
      x.Gudang,
      x.Kode,
      x.Tanggal,
      x.Nama,
      x.Ukuran,
      x.Kain,
      x.Finishing,
      x.Stok,
      x.Kodecus,
      ${custCols}
    FROM (
      SELECT
        ? AS Gudang,
        b.brg_kode AS Kode,
        DATE_FORMAT(s.spk_Tanggal, '%d-%m-%Y') AS Tanggal,
        b.brg_name AS Nama,
        b.brg_ukuran AS Ukuran,
        b.brg_kain AS Kain,
        b.brg_finishing AS Finishing,
        SUM(m.vstok) AS Stok,
        IFNULL(s.spk_cus_kode, o.mspk_cus_kode) AS Kodecus
      FROM tbarang b
      INNER JOIN vmasterstok_jadi m ON m.vkode = b.brg_kode
      LEFT JOIN tspk s ON s.SPK_Nomor = b.Brg_kode
      LEFT JOIN tmemospk o ON o.mSPK_Nomor = b.Brg_kode
      WHERE m.vgdg LIKE ? ${gudang ? "" : "AND m.vgdg <> 'GFG01'"}
      GROUP BY b.brg_kode
    ) x
    LEFT JOIN tcustomer c ON c.Cus_kode = x.Kodecus
    ORDER BY x.Nama
  `;

  const gudangLabel = gudang ? gudang : "All";
  const [rows] = await db.query(sql, [gudangLabel, `%${gudang}%`]);
  return rows;
};

module.exports = {
  getBrowse,
  getExportData,
};
