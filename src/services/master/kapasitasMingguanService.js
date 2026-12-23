const db = require("../../config/database");
const {
  getMpByBagian,
  SEWING_DEFAULT_HARI,
  SEWING_DEFAULT_JAM,
} = require("../ppic/planningSpkFormService");

// Sementara hanya P04, sama seperti SMV. Kolom kap_cab sudah disiapkan.
const CABANG = "P04";
const BAGIAN_OPERATOR = [
  "JAHIT A",
  "JAHIT B",
  "JAHIT C",
  "JAHIT G",
  "JAHIT K",
  "PREPARATION",
];

// Divisi 4 = Garmen (Corporate), 3 = Retail Kaosan. Kolom kap_divisi;
// baris lama otomatis divisi 4.
const DIVISI_VALID = [3, 4];
const DIVISI_DEFAULT = 4;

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

const buatSelect = (divisi) => `
  SELECT kap_id AS Id,
         DATE_FORMAT(kap_tgl1, '%Y-%m-%d') AS TglAwal,
         DATE_FORMAT(kap_tgl2, '%Y-%m-%d') AS TglAkhir,
         kap_hari AS Hari, kap_jam AS Jam, kap_operator AS Operator,
         ROUND(kap_hari * kap_jam * kap_operator * 60) AS KapasitasMenit,
         kap_line AS Line, kap_ket AS Keterangan,
         user_modified AS UserModified, date_modified AS DateModified,
         (SELECT GROUP_CONCAT(p.pjw_nomor ORDER BY p.pjw_tgl1 SEPARATOR ',')
            FROM tpenjadwalan_ppic_hdr p
           WHERE p.pjw_cab = '${CABANG}' AND p.pjw_divisi = ${divisi}
            AND p.pjw_tgl1 BETWEEN kap_tgl1 AND kap_tgl2) AS NomorKK
  FROM tkapasitas_mingguan`;

const getList = async ({ startDate, endDate, divisi: divisiParam } = {}) => {
  const divisi = normDivisi(divisiParam);
  let where = "WHERE kap_cab = ? AND kap_divisi = ?";
  const params = [CABANG, divisi];
  if (startDate && endDate) {
    where += " AND kap_tgl2 >= ? AND kap_tgl1 <= ?";
    params.push(startDate, endDate);
  }
  const [rows] = await db.query(
    `${buatSelect(divisi)} ${where} ORDER BY kap_tgl1 DESC`,
    params,
  );
  return rows;
};

const getOptions = async (divisiParam) => {
  const divisi = normDivisi(divisiParam);
  const [line] = await db.query(
    `SELECT kar_bagian AS Bagian, COUNT(*) AS Operator
     FROM hrd2.tkaryawan
     WHERE kar_status_aktif = 1 AND kar_pab_kode = ?
       AND kar_dep_kode = 'PRD2' AND kar_jab_kode = 'OPR'
       AND IFNULL(kar_bagian, '') <> ''
     GROUP BY kar_bagian ORDER BY kar_bagian`,
    [CABANG],
  );
  const [periode] = await db.query(
    `SELECT pjw_nomor AS Nomor,
            DATE_FORMAT(pjw_tgl1, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(pjw_tgl2, '%Y-%m-%d') AS TglAkhir
     FROM tpenjadwalan_ppic_hdr
     WHERE pjw_cab = ? AND pjw_divisi = ? AND pjw_close = 'N'
     ORDER BY pjw_tgl1`,
    [CABANG, divisi],
  );
  // Pilihan line awal hanya untuk Garmen; Kaosan dipilih manual.
  return {
    line,
    periode,
    lineDefault: divisi === 4 ? BAGIAN_OPERATOR : [],
  };
};

// Nilai awal dialog Tambah: jumlah operator aktif di HRD saat ini
const getDefault = async () => {
  const perBagian = await getMpByBagian(BAGIAN_OPERATOR);
  return {
    hari: SEWING_DEFAULT_HARI,
    jam: SEWING_DEFAULT_JAM,
    operator: Object.values(perBagian).reduce((s, n) => s + n, 0),
    perBagian,
  };
};

const validasi = async (p, divisi, id = 0) => {
  const tgl1 = String(p?.tglAwal || "");
  const tgl2 = String(p?.tglAkhir || "");
  const pola = /^\d{4}-\d{2}-\d{2}$/;
  if (!pola.test(tgl1) || !pola.test(tgl2))
    throw galat("Tanggal awal dan akhir wajib diisi.");
  const selisih = (Date.parse(tgl2) - Date.parse(tgl1)) / 86400000;
  if (!(selisih >= 0 && selisih <= 6))
    throw galat("Periode harus 1 sampai 7 hari.");

  const hari = Number(p.hari);
  const jam = Number(p.jam);
  const operator = Number(p.operator);
  if (!(hari > 0 && hari <= selisih + 1))
    throw galat("Hari kerja harus lebih dari 0 dan tidak melebihi periode.");
  if (!(jam > 0 && jam <= 24)) throw galat("Jam kerja tidak valid.");
  if (!Number.isInteger(operator) || operator <= 0)
    throw galat("Jumlah operator harus bilangan bulat lebih dari 0.");

  const [bentrok] = await db.query(
    `SELECT 1 FROM tkapasitas_mingguan
     WHERE kap_cab = ? AND kap_divisi = ? AND kap_id <> ?
       AND kap_tgl1 <= ? AND kap_tgl2 >= ?
     LIMIT 1`,
    [CABANG, divisi, id, tgl2, tgl1],
  );
  if (bentrok.length) throw galat("Periode bertabrakan dengan data lain.");

  const ket = String(p.keterangan || "")
    .trim()
    .slice(0, 100);
  const line = (Array.isArray(p.line) ? p.line : []).join(",");
  if (line.length > 255) throw galat("Pilihan line terlalu banyak.");
  return [tgl1, tgl2, hari, jam, operator, line, ket];
};

const create = async (payload, user, divisiParam) => {
  const divisi = normDivisi(divisiParam);
  const nilai = await validasi(payload, divisi);
  await db.query(
    `INSERT INTO tkapasitas_mingguan
       (kap_cab, kap_divisi, kap_tgl1, kap_tgl2, kap_hari, kap_jam, kap_operator,
        kap_line, kap_ket, user_create, date_create)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [CABANG, divisi, ...nilai, user.kode],
  );
  return true;
};

const update = async (id, payload, user, divisiParam) => {
  const divisi = normDivisi(divisiParam);
  const nilai = await validasi(payload, divisi, Number(id));
  const [res] = await db.query(
    `UPDATE tkapasitas_mingguan
     SET kap_tgl1 = ?, kap_tgl2 = ?, kap_hari = ?, kap_jam = ?,
         kap_operator = ?, kap_line = ?, kap_ket = ?, user_modified = ?, date_modified = NOW()
     WHERE kap_id = ? AND kap_cab = ? AND kap_divisi = ?`,
    [...nilai, user.kode, id, CABANG, divisi],
  );
  if (res.affectedRows === 0) throw galat("Data tidak ditemukan.", 404);
  return true;
};

const remove = async (id, divisiParam) => {
  const [res] = await db.query(
    `DELETE FROM tkapasitas_mingguan
     WHERE kap_id = ? AND kap_cab = ? AND kap_divisi = ?`,
    [id, CABANG, normDivisi(divisiParam)],
  );
  if (res.affectedRows === 0) throw galat("Data tidak ditemukan.", 404);
  return true;
};

// Dipakai Komitmen Kirim: baris master yang mencakup tanggal awal periode
const getPencariKapasitas = async (divisi = DIVISI_DEFAULT) => {
  const daftar = await getList({ divisi });
  const def = await getDefault();
  // Kapasitas standar dari HRD hanya untuk Garmen.
  const standar = divisi === DIVISI_DEFAULT &&
    def.operator > 0 && {
      Hari: def.hari,
      Jam: def.jam,
      Operator: def.operator,
      KapasitasMenit: def.hari * def.jam * def.operator * 60,
    };
  return (tanggal) =>
    daftar.find((k) => k.TglAwal <= tanggal && tanggal <= k.TglAkhir) ||
    standar ||
    null;
};

module.exports = {
  getList,
  getDefault,
  create,
  update,
  remove,
  getPencariKapasitas,
  getOptions,
};
