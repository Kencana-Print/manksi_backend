const db = require("../../../config/database");
const { T } = require("./hargaObatService");
const { KODE_OBAT_PROOF, RESEP_TANPA_MASTER } = require("../lhk/lhkProofResep");

// Obat berharga: 16 obat master tgarmen_brg + AIR (tanpa master, harga per liter)
const KODE_HARGA = [...KODE_OBAT_PROOF, "AIR"];
const MAKS_HARGA = 999999999999.99; // decimal(14,2)

const galat = (pesan, notFound = false) => {
  const e = new Error(pesan);
  if (notFound) e.notFound = true;
  return e;
};

const periodeValid = (v) => {
  const p = String(v ?? "").trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p))
    throw galat("Periode tidak valid (format YYYY-MM).");
  return p;
};

const parseHarga = (v, kode) => {
  const teks = String(v ?? "").trim();
  const n = teks === "" ? 0 : Number(teks.replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > MAKS_HARGA)
    throw galat(`Harga ${kode} tidak valid.`);
  return Math.round(n * 100) / 100;
};

// Payload -> Map kode -> harga; semua kode harus dikenal dan tidak ganda.
const siapkanBaris = (baris) => {
  if (!Array.isArray(baris) || baris.length === 0)
    throw galat("Harga obat wajib diisi.");
  const hasil = new Map();
  for (const b of baris) {
    const kode = String(b?.Kode ?? "")
      .trim()
      .toUpperCase();
    if (!KODE_HARGA.includes(kode))
      throw galat(`Kode obat ${kode || "(kosong)"} tidak dikenal.`);
    if (hasil.has(kode)) throw galat(`Kode obat ${kode} ganda.`);
    hasil.set(kode, parseHarga(b.Harga, kode));
  }
  if (![...hasil.values()].some((h) => h > 0))
    throw galat("Minimal satu harga obat harus lebih dari 0.");
  return hasil;
};

const ambilNamaObat = async () => {
  const [rows] = await db.query(
    `SELECT brg_kode, brg_nama, brg_satuan FROM tgarmen_brg WHERE brg_kode IN (?)`,
    [KODE_OBAT_PROOF],
  );
  const peta = new Map(
    rows.map((r) => [String(r.brg_kode).trim().toUpperCase(), r]),
  );
  return (kode) => {
    const m = peta.get(kode);
    const tanpaMaster = RESEP_TANPA_MASTER[kode];
    return {
      Nama: tanpaMaster?.nama ?? String(m?.brg_nama ?? kode).trim(),
      Satuan:
        tanpaMaster?.satuan ?? (String(m?.brg_satuan ?? "").trim() || "KG"),
    };
  };
};

// ── DETAIL ── periode yang belum ada dikembalikan kosong (Ada: false) beserta
// harga periode sebelumnya untuk tombol "Salin dari bulan sebelumnya".
const getHargaObatByPeriode = async (periodeMentah) => {
  const periode = periodeValid(periodeMentah);
  const [rows] = await db.query(
    `SELECT hos_brg_kode AS kode, hos_harga AS harga
     FROM ${T.harga} WHERE hos_periode = ?`,
    [periode],
  );
  const tersimpan = new Map(
    rows.map((r) => [String(r.kode).trim().toUpperCase(), Number(r.harga)]),
  );
  const info = await ambilNamaObat();

  const [[sebelum]] = await db.query(
    `SELECT MAX(hos_periode) AS periode FROM ${T.harga} WHERE hos_periode < ?`,
    [periode],
  );
  let Sebelumnya = null;
  if (sebelum?.periode) {
    const [prev] = await db.query(
      `SELECT hos_brg_kode AS kode, hos_harga AS harga
       FROM ${T.harga} WHERE hos_periode = ?`,
      [sebelum.periode],
    );
    Sebelumnya = {
      Periode: sebelum.periode,
      Harga: Object.fromEntries(
        prev.map((r) => [String(r.kode).trim().toUpperCase(), Number(r.harga)]),
      ),
    };
  }

  return {
    Periode: periode,
    Ada: rows.length > 0,
    Baris: KODE_HARGA.map((kode) => ({
      Kode: kode,
      ...info(kode),
      Harga: tersimpan.get(kode) ?? 0,
    })),
    Sebelumnya,
  };
};

const simpanBaris = async (conn, periode, harga, user) => {
  await conn.query(`DELETE FROM ${T.harga} WHERE hos_periode = ?`, [periode]);
  const nilai = KODE_HARGA.map((kode) => [
    periode,
    kode,
    harga.get(kode) ?? 0,
    String(user ?? "").trim() || null,
  ]);
  await conn.query(
    `INSERT INTO ${T.harga} (hos_periode, hos_brg_kode, hos_harga, hos_user, hos_tgl_update)
     VALUES ${nilai.map(() => "(?, ?, ?, ?, NOW())").join(", ")}`,
    nilai.flat(),
  );
};

const denganTransaksi = async (kerja) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hasil = await kerja(conn);
    await conn.commit();
    return hasil;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
};

// ── CREATE ──
const createHargaObat = async (data, user) => {
  const periode = periodeValid(data?.Periode);
  const harga = siapkanBaris(data?.Baris);
  return denganTransaksi(async (conn) => {
    const [ada] = await conn.query(
      `SELECT 1 FROM ${T.harga} WHERE hos_periode = ? LIMIT 1 FOR UPDATE`,
      [periode],
    );
    if (ada.length) throw galat(`Harga periode ${periode} sudah ada.`);
    await simpanBaris(conn, periode, harga, user);
    return periode;
  });
};

// ── UPDATE ──
const updateHargaObat = async (periodeMentah, data, user) => {
  const periode = periodeValid(periodeMentah);
  const harga = siapkanBaris(data?.Baris);
  return denganTransaksi(async (conn) => {
    const [ada] = await conn.query(
      `SELECT 1 FROM ${T.harga} WHERE hos_periode = ? LIMIT 1 FOR UPDATE`,
      [periode],
    );
    if (!ada.length) throw galat("Data tidak ditemukan.", true);
    await simpanBaris(conn, periode, harga, user);
  });
};

// ── DELETE ── biaya bulan itu kembali memakai harga periode sebelumnya
const deleteHargaObat = async (periodeMentah) => {
  const periode = periodeValid(periodeMentah);
  const [res] = await db.query(`DELETE FROM ${T.harga} WHERE hos_periode = ?`, [
    periode,
  ]);
  if (res.affectedRows === 0) throw galat("Data tidak ditemukan.", true);
};

module.exports = {
  getHargaObatByPeriode,
  createHargaObat,
  updateHargaObat,
  deleteHargaObat,
};
