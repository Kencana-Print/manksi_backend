const db = require("../../config/database");

// ============================================================
// Master Nilai QC / Butir Penilaian (menu 2007) — BROWSE SERVICE
//  - tabel tqc_ms_nilai dipakai bersama MANKSI Delphi; tanpa DDL
//  - web hanya mengelola divisi 1 (SPANDUK, P02); baris divisi lain
//    (mis. 5 = MMT) tidak ditampilkan dan tidak disentuh
//  - transaksi QC (tqc_det) menyimpan salinan nomor + nama butir, bukan
//    kode master. Butir yang sudah muncul di tqc_det disebut "dipakai":
//    nomor dan nama dikunci dan butir tidak boleh dihapus
// ============================================================

const DIVISI_SPANDUK = 1;
const NAMA_DIVISI = "SPANDUK";

const galat = (pesan, status = 400) =>
  Object.assign(new Error(pesan), { status });

const bacaKode = (id) => {
  const teks = String(id ?? "").trim();
  if (!/^\d+$/.test(teks) || Number(teks) < 1) throw galat("Kode tidak valid.");
  return Number(teks);
};

const getList = async () => {
  const [rows] = await db.query(
    `SELECT m.kode AS Kode,
            m.\`no\` AS Nomor,
            m.nama AS Nama,
            m.target AS NilaiStandar,
            m.divisi AS Divisi,
            (SELECT COUNT(*) FROM tqc_det d
             WHERE d.td_no = m.\`no\` AND d.TD_NAMA = m.nama) AS JumlahPakai
     FROM tqc_ms_nilai m
     WHERE m.divisi = ?
     ORDER BY m.\`no\`, m.kode`,
    [DIVISI_SPANDUK],
  );
  return rows.map((r) => ({
    Kode: r.Kode,
    Nomor: Number(r.Nomor),
    Nama: r.Nama,
    NilaiStandar: Number(r.NilaiStandar),
    Divisi: r.Divisi,
    NamaDivisi: NAMA_DIVISI,
    JumlahPakai: Number(r.JumlahPakai),
  }));
};

const remove = async (id) => {
  const kode = bacaKode(id);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [ada] = await conn.query(
      `SELECT \`no\` AS Nomor, nama AS Nama
       FROM tqc_ms_nilai WHERE kode = ? AND divisi = ? FOR UPDATE`,
      [kode, DIVISI_SPANDUK],
    );
    if (ada.length === 0) throw galat("Butir penilaian tidak ditemukan.", 404);
    const [pakai] = await conn.query(
      `SELECT COUNT(*) AS n FROM tqc_det WHERE td_no = ? AND TD_NAMA = ?`,
      [ada[0].Nomor, ada[0].Nama],
    );
    if (Number(pakai[0].n) > 0) {
      throw galat(
        `Butir "${ada[0].Nama}" sudah dipakai di ${pakai[0].n} penilaian QC, tidak bisa dihapus.`,
        409,
      );
    }
    await conn.query(`DELETE FROM tqc_ms_nilai WHERE kode = ? AND divisi = ?`, [
      kode,
      DIVISI_SPANDUK,
    ]);
    await conn.commit();
    return true;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = { getList, remove };
