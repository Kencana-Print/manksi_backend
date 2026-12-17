const db = require("../../config/database");

const galat = (pesan, status = 400) =>
  Object.assign(new Error(pesan), { status });

// "METER, btl" -> ["METER", "BTL"]
const pecahAlias = (teks) =>
  String(teks || "")
    .split(",")
    .map((a) => a.trim().toUpperCase())
    .filter((a) => a !== "");

// Tabel/kolom yang menyimpan kode satuan sebagai teks bebas.
// Dipakai untuk mencegah hapus/ubah satuan yang sudah dipakai.
const PEMAKAI_SATUAN = [
  { tabel: "tbahan", kolom: "bhn_satuan", label: "Master Bahan" },
  { tabel: "tgarmen_brg", kolom: "brg_satuan", label: "Master Barang Garmen" },
  { tabel: "tpo_dtl", kolom: "pod_bhn_satuan", label: "PO Bahan" },
  { tabel: "tgarmenpo_dtl", kolom: "pod_satuan_ext", label: "PO Non Bahan" },
];

// Mengembalikan label modul pertama yang memakai satuan (kode maupun aliasnya),
// atau null.
const cariPemakai = async (kode, conn = db) => {
  const [sat] = await conn.query(
    `SELECT sat_alias FROM tsatuan WHERE sat_kode = ?`,
    [kode],
  );
  const daftar = [kode, ...pecahAlias(sat[0]?.sat_alias)];
  for (const p of PEMAKAI_SATUAN) {
    const [cek] = await conn.query(
      `SELECT 1 FROM ${p.tabel} WHERE ${p.kolom} IN (?) LIMIT 1`,
      [daftar],
    );
    if (cek.length > 0) return p.label;
  }
  return null;
};

// Teks satuan dari data lama (mis. "METER") -> kode satuan resmi (mis. "MTR").
// Mengembalikan null bila tidak dikenal.
const resolveKode = async (teks, conn = db) => {
  const t = String(teks ?? "")
    .trim()
    .toUpperCase();
  if (!t) return null;
  const [rows] = await conn.query(`SELECT sat_kode, sat_alias FROM tsatuan`);
  for (const r of rows) {
    if (r.sat_kode.toUpperCase() === t) return r.sat_kode;
  }
  for (const r of rows) {
    if (pecahAlias(r.sat_alias).includes(t)) return r.sat_kode;
  }
  return null;
};

// Peta satuan (kode + alias) untuk transaksi: mengenali teks satuan data lama
// dan menghitung faktor konversi otomatis.
const muatPetaSatuan = async (conn = db) => {
  const [rows] = await conn.query(
    `SELECT sat_kode, sat_alias, sat_dimensi, sat_pembilang, sat_penyebut,
            sat_desimal, sat_aktif
     FROM tsatuan`,
  );
  const byKode = new Map();
  const byAlias = new Map();
  for (const r of rows) {
    byKode.set(String(r.sat_kode).toUpperCase(), r);
    for (const a of pecahAlias(r.sat_alias)) byAlias.set(a, r);
  }
  const cari = (teks) => {
    const t = String(teks ?? "")
      .trim()
      .toUpperCase();
    return byKode.get(t) || byAlias.get(t) || null;
  };
  return { cari };
};

// Faktor konversi: berapa "tujuan" dalam 1 "asal" (1 YARD -> 0,9144 MTR).
// null = tidak bisa otomatis (beda dimensi / satuan MANDIRI / tidak dikenal).
const faktorOtomatis = (asal, tujuan) => {
  if (!asal || !tujuan) return null;
  if (asal.sat_kode === tujuan.sat_kode) return 1;
  if (asal.sat_dimensi !== tujuan.sat_dimensi) return null;
  if (asal.sat_dimensi === "MANDIRI") return null;
  return (
    (Number(asal.sat_pembilang) * Number(tujuan.sat_penyebut)) /
    (Number(asal.sat_penyebut) * Number(tujuan.sat_pembilang))
  );
};

const getList = async () => {
  const [rows] = await db.query(
    `SELECT s.sat_kode AS Kode,
            s.sat_nama AS Nama,
            s.sat_dimensi AS Dimensi,
            s.sat_pembilang AS Pembilang,
            s.sat_penyebut AS Penyebut,
            ROUND(s.sat_pembilang / s.sat_penyebut, 6) AS Faktor,
            IFNULL(d.sat_kode, '') AS SatuanDasar,
            s.sat_alias AS Alias,
            s.sat_dasar AS Dasar,
            s.sat_desimal AS Desimal,
            s.sat_aktif AS Aktif,
            s.user_create AS UserCreate,
            s.date_create AS DateCreate,
            s.user_modified AS UserModified,
            s.date_modified AS DateModified
     FROM tsatuan s
     LEFT JOIN tsatuan d
            ON d.sat_dimensi = s.sat_dimensi AND d.sat_dasar = 1
           AND s.sat_dimensi <> 'MANDIRI'
     ORDER BY s.sat_dimensi, s.sat_dasar DESC, s.sat_kode`,
  );
  return rows;
};

const remove = async (kode) => {
  const [rows] = await db.query(
    `SELECT sat_kode, sat_dasar FROM tsatuan WHERE sat_kode = ?`,
    [kode],
  );
  if (rows.length === 0) throw galat("Satuan tidak ditemukan.", 404);
  if (Number(rows[0].sat_dasar) === 1) {
    throw galat(
      "Satuan dasar tidak boleh dihapus karena menjadi acuan konversi dimensinya.",
    );
  }

  const pemakai = await cariPemakai(kode);
  if (pemakai) {
    throw galat(
      `Satuan ${kode} sudah dipakai di ${pemakai}. Nonaktifkan saja, jangan dihapus.`,
    );
  }

  await db.query(`DELETE FROM tsatuan WHERE sat_kode = ?`, [kode]);
  return true;
};

module.exports = {
  getList,
  remove,
  cariPemakai,
  resolveKode,
  pecahAlias,
  muatPetaSatuan,
  faktorOtomatis,
};
