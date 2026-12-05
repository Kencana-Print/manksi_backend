const db = require("../../config/database");

// Sementara SMV hanya untuk P04. Kolom smv_cab sudah ada, jadi nanti
// cukup ganti ini dengan cabang user.
const CABANG_SMV = "P04";
const DIVISI_SMV = 4;

const galat = (pesan, status = 400) =>
  Object.assign(new Error(pesan), { status });

const parseMenit = (v, label) => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n <= 0 || n > 9999.99) {
    throw galat(`${label} harus berupa angka lebih dari 0 (dalam menit).`);
  }
  return Math.round(n * 100) / 100;
};

const getList = async () => {
  const [rows] = await db.query(
    `SELECT s.smv_jo_kode AS Kode,
            IFNULL(j.jo_nama, '') AS Nama,
            s.smv_rata_menit AS RataMenit,
            s.smv_menit AS Menit,
            ROUND(s.smv_menit / 60, 4) AS Jam,
            s.smv_ket AS Keterangan,
            s.user_modified AS UserModified,
            s.date_modified AS DateModified
     FROM tsmv_jenisorder s
     LEFT JOIN tjenisorder j ON j.jo_kode = s.smv_jo_kode
     WHERE s.smv_cab = ?
     ORDER BY s.smv_jo_kode`,
    [CABANG_SMV],
  );
  return rows;
};

// Jenis order divisi 4 yang belum punya baris SMV (pilihan di dialog Tambah).
const getJenisOrderOptions = async () => {
  const [rows] = await db.query(
    `SELECT j.jo_kode AS Kode, j.jo_nama AS Nama
     FROM tjenisorder j
     WHERE j.jo_divisi = ?
       AND NOT EXISTS (
         SELECT 1 FROM tsmv_jenisorder s
         WHERE s.smv_cab = ? AND s.smv_jo_kode = j.jo_kode
       )
     ORDER BY j.jo_kode`,
    [DIVISI_SMV, CABANG_SMV],
  );
  return rows;
};

const create = async (payload, user) => {
  const kode = String(payload?.kode || "").trim();
  if (!kode) throw galat("Jenis order wajib dipilih.");

  const [jo] = await db.query(
    `SELECT jo_kode FROM tjenisorder WHERE jo_kode = ? AND jo_divisi = ?`,
    [kode, DIVISI_SMV],
  );
  if (jo.length === 0) throw galat("Jenis order tidak ditemukan.");

  const rata = parseMenit(payload.rataMenit, "Rata-rata SMV");
  const menit = parseMenit(payload.menit, "SMV");
  const ket = String(payload.keterangan || "")
    .trim()
    .slice(0, 100);

  try {
    await db.query(
      `INSERT INTO tsmv_jenisorder
         (smv_cab, smv_jo_kode, smv_rata_menit, smv_menit, smv_ket, user_create, date_create)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [CABANG_SMV, kode, rata, menit, ket, user.kode],
    );
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") {
      throw galat("SMV untuk jenis order ini sudah ada.");
    }
    throw err;
  }
  return true;
};

const update = async (kode, payload, user) => {
  const rata = parseMenit(payload?.rataMenit, "Rata-rata SMV");
  const menit = parseMenit(payload?.menit, "SMV");
  const ket = String(payload?.keterangan || "")
    .trim()
    .slice(0, 100);

  const [res] = await db.query(
    `UPDATE tsmv_jenisorder
     SET smv_rata_menit = ?, smv_menit = ?, smv_ket = ?,
         user_modified = ?, date_modified = NOW()
     WHERE smv_cab = ? AND smv_jo_kode = ?`,
    [rata, menit, ket, user.kode, CABANG_SMV, kode],
  );
  if (res.affectedRows === 0) throw galat("Data SMV tidak ditemukan.", 404);
  return true;
};

const remove = async (kode) => {
  const [res] = await db.query(
    `DELETE FROM tsmv_jenisorder WHERE smv_cab = ? AND smv_jo_kode = ?`,
    [CABANG_SMV, kode],
  );
  if (res.affectedRows === 0) throw galat("Data SMV tidak ditemukan.", 404);
  return true;
};

module.exports = { getList, getJenisOrderOptions, create, update, remove };
