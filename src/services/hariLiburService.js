const db = require("../config/database");

// Sumber tunggal hari libur = data HRD (hrd2.tharilibur), hanya dibaca.
// KONDISI_LIBUR: hl_status = 1 berarti libur untuk karyawan (hl_status_security
// tidak dipakai). Minggu tidak diambil dari HRD: barisnya tidak lengkap dan
// Minggu sudah dikecualikan lewat kode di tiap modul.
const KONDISI_LIBUR = "hl_status = 1 AND DAYOFWEEK(hl_tanggal) <> 1";

// awal, akhir: "YYYY-MM-DD" (inklusif)
const getHariLibur = async (awal, akhir) => {
  const [rows] = await db.query(
    `SELECT DATE_FORMAT(hl_tanggal, '%Y-%m-%d') AS tgl,
            hl_keterangan AS ket
     FROM hrd2.tharilibur
     WHERE hl_tanggal BETWEEN ? AND ? AND ${KONDISI_LIBUR}
     ORDER BY hl_tanggal`,
    [awal, akhir],
  );
  return rows.map((r) => ({ tgl: r.tgl, ket: r.ket || "Libur" }));
};

// Sudah adakah data libur untuk tahun tsb (dasar peringatan di layar)
const adaKalender = async (tahun) => {
  const [[r]] = await db.query(
    `SELECT COUNT(*) AS n FROM hrd2.tharilibur
     WHERE hl_tanggal BETWEEN ? AND ? AND ${KONDISI_LIBUR}`,
    [`${tahun}-01-01`, `${tahun}-12-31`],
  );
  return Number(r.n) > 0;
};

module.exports = { getHariLibur, adaKalender };
