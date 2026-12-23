const db = require("../../config/database");

// Sementara SMV hanya untuk P04. Kolom smv_cab sudah ada, jadi nanti
// cukup ganti ini dengan cabang user.
const CABANG_SMV = "P04";
// Divisi 4 = Garmen (Corporate), 3 = Retail Kaosan. Divisi tidak disimpan di
// tsmv_jenisorder: diturunkan dari tjenisorder.jo_divisi (kode jenis order
// tidak ada yang sama antar divisi 3 dan 4, dicek 23 Des 2026).
// Divisi 4 = Garmen (Corporate), 3 = Retail Kaosan. Divisi disimpan di
// tsmv_jenisorder.smv_divisi karena jenis order divisi 4 juga berlaku di
// Kaosan (SMV-nya bisa beda), kecuali kode di bawah ini.
const DIVISI_VALID = [3, 4];
const DIVISI_DEFAULT = 4;
const KODE_DIVISI4_BUKAN_KAOSAN = [
  "BB",
  "BU",
  "CL",
  "CM",
  "JS",
  "KS",
  "RP",
  "WP",
];

const galat = (pesan, status = 400) =>
  Object.assign(new Error(pesan), { status });

const normDivisi = (v) => {
  if (v === undefined || v === null || String(v).trim() === "") {
    return DIVISI_DEFAULT;
  }
  const n = Number(v);
  if (!DIVISI_VALID.includes(n)) throw galat("Divisi tidak valid.");
  return n;
};

// Jenis order yang boleh dipakai per divisi.
// Garmen: semua jenis order divisi 4. Kaosan: divisi 3 ditambah divisi 4
// kecuali KODE_DIVISI4_BUKAN_KAOSAN.
const kondisiJenisOrder = (divisi) =>
  divisi === 4
    ? { sql: "j.jo_divisi = 4", params: [] }
    : {
        sql: "(j.jo_divisi = 3 OR (j.jo_divisi = 4 AND j.jo_kode NOT IN (?)))",
        params: [KODE_DIVISI4_BUKAN_KAOSAN],
      };

const parseMenit = (v, label) => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n <= 0 || n > 9999.99) {
    throw galat(`${label} harus berupa angka lebih dari 0 (dalam menit).`);
  }
  return Math.round(n * 100) / 100;
};

const getList = async (divisi) => {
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
     LEFT JOIN tjenisorder j
       ON j.jo_kode = s.smv_jo_kode AND j.jo_divisi IN (3, 4)
     WHERE s.smv_cab = ? AND s.smv_divisi = ?
     ORDER BY s.smv_jo_kode`,
    [CABANG_SMV, normDivisi(divisi)],
  );
  return rows;
};

// Jenis order divisi terpilih yang belum punya baris SMV (pilihan di dialog Tambah).
const getJenisOrderOptions = async (divisi) => {
  const d = normDivisi(divisi);
  const k = kondisiJenisOrder(d);
  const [rows] = await db.query(
    `SELECT j.jo_kode AS Kode, j.jo_nama AS Nama
     FROM tjenisorder j
     WHERE ${k.sql}
       AND NOT EXISTS (
         SELECT 1 FROM tsmv_jenisorder s
         WHERE s.smv_cab = ? AND s.smv_divisi = ? AND s.smv_jo_kode = j.jo_kode
       )
     ORDER BY j.jo_kode`,
    [...k.params, CABANG_SMV, d],
  );
  return rows;
};

const create = async (payload, user, divisiParam) => {
  const divisi = normDivisi(divisiParam);
  const kode = String(payload?.kode || "").trim();
  if (!kode) throw galat("Jenis order wajib dipilih.");

  const k = kondisiJenisOrder(divisi);
  const [jo] = await db.query(
    `SELECT j.jo_kode FROM tjenisorder j WHERE j.jo_kode = ? AND ${k.sql}`,
    [kode, ...k.params],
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
         (smv_cab, smv_divisi, smv_jo_kode, smv_rata_menit, smv_menit, smv_ket, user_create, date_create)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [CABANG_SMV, divisi, kode, rata, menit, ket, user.kode],
    );
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") {
      throw galat("SMV untuk jenis order ini sudah ada.");
    }
    throw err;
  }
  return true;
};

const update = async (kode, payload, user, divisi) => {
  const rata = parseMenit(payload?.rataMenit, "Rata-rata SMV");
  const menit = parseMenit(payload?.menit, "SMV");
  const ket = String(payload?.keterangan || "")
    .trim()
    .slice(0, 100);

  const [res] = await db.query(
    `UPDATE tsmv_jenisorder
     SET smv_rata_menit = ?, smv_menit = ?, smv_ket = ?,
         user_modified = ?, date_modified = NOW()
     WHERE smv_cab = ? AND smv_divisi = ? AND smv_jo_kode = ?`,
    [rata, menit, ket, user.kode, CABANG_SMV, normDivisi(divisi), kode],
  );
  if (res.affectedRows === 0) throw galat("Data SMV tidak ditemukan.", 404);
  return true;
};

const remove = async (kode, divisi) => {
  const [res] = await db.query(
    `DELETE FROM tsmv_jenisorder
     WHERE smv_cab = ? AND smv_divisi = ? AND smv_jo_kode = ?`,
    [CABANG_SMV, normDivisi(divisi), kode],
  );
  if (res.affectedRows === 0) throw galat("Data SMV tidak ditemukan.", 404);
  return true;
};

module.exports = { getList, getJenisOrderOptions, create, update, remove };
