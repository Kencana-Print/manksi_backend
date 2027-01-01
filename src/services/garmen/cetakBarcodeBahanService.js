const db = require("../../config/database");

// Browse Cetak Barcode Bahan (cetak ulang barcode bahan; ref Delphi
// uBrowseBcdBahan). Tabel: tbahan_bcd_hdr / tbahan_bcd_dtl.
// Filter cabang sama seperti Pembuatan Barcode Bahan: cabang kosong atau
// "HO-" lihat semua, selain itu hanya cabangnya sendiri.

const tanggalAwalBulan = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};

const tanggalHariIni = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const getBrowseList = async (query, userCabang) => {
  const startDate = query.startDate || tanggalAwalBulan();
  const endDate = query.endDate || tanggalHariIni();

  let sql = `
    SELECT
      h.bch_nomor AS nomor,
      DATE_FORMAT(h.bch_tanggal, '%Y-%m-%d') AS tanggal,
      h.bch_cab AS cab,
      h.bch_bar_nomor AS noBarcode,
      u.user_nama AS usr
    FROM tbahan_bcd_hdr h
    LEFT JOIN tuser u ON u.user_kode = h.user_create
    WHERE h.bch_tanggal BETWEEN ? AND ?
  `;
  const params = [startDate, endDate];

  const isHeadOffice = !userCabang || userCabang === "HO-";
  if (!isHeadOffice) {
    sql += ` AND h.bch_cab = ?`;
    params.push(userCabang);
  }

  sql += ` ORDER BY h.bch_tanggal, h.bch_nomor`;

  const [rows] = await db.query(sql, params);
  return rows;
};

// Detail dimuat saat baris di-expand
const getDetailByNomor = async (nomor) => {
  const [rows] = await db.query(
    `SELECT
       d.bcd_nomor AS nomor,
       d.bcd_kode AS kode,
       d.bcd_barcode AS barcode,
       b.bhn_name AS nama,
       b.bhn_satuan AS satuan,
       d.bcd_jumlah AS jumlah
     FROM tbahan_bcd_dtl d
     LEFT JOIN tbahan b ON b.bhn_kode = d.bcd_kode
     WHERE d.bcd_nomor = ?
     ORDER BY d.bcd_nourut`,
    [nomor],
  );
  return rows;
};

// Delphi hanya menghapus header; detail ikut dihapus di sini supaya tidak
// ada baris yatim bila tabel detail tidak punya ON DELETE CASCADE.
// Cetak ulang tidak mengubah stok, jadi tidak ada efek lain.
const deleteCetak = async (nomor) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(`DELETE FROM tbahan_bcd_dtl WHERE bcd_nomor = ?`, [nomor]);
    const [hasil] = await conn.query(
      `DELETE FROM tbahan_bcd_hdr WHERE bch_nomor = ?`,
      [nomor],
    );
    if (hasil.affectedRows === 0) {
      throw new Error("Data tidak ditemukan.");
    }
    await conn.commit();
    return { nomor };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

module.exports = { getBrowseList, getDetailByNomor, deleteCetak };
