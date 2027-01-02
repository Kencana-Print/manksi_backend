const db = require("../../config/database");

// ============================================================
// Master Nilai QC / Butir Penilaian (menu 2007) — FORM SERVICE
//  - hanya divisi 1 (SPANDUK); divisi tidak bisa diubah dari form
//  - nomor unik per divisi dan nama unik per divisi
//  - butir "dipakai" (nomor + nama sudah ada di tqc_det): nomor dan nama
//    dikunci, hanya Nilai Standar yang boleh diubah
//  - Nilai Standar tidak disalin ke transaksi: mengubahnya mengubah
//    pembanding laporan, termasuk untuk periode lama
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

const angka = (v, label, min, max, desimal = 2) => {
  const teks = String(v ?? "")
    .trim()
    .replace(",", ".");
  if (teks === "") throw galat(`${label} wajib diisi.`);
  const n = Number(teks);
  if (!Number.isFinite(n)) throw galat(`${label} harus berupa angka.`);
  if (n < min || n > max)
    throw galat(`${label} harus antara ${min} dan ${max}.`);
  const f = 10 ** desimal;
  return Math.round(n * f) / f;
};

const bulat = (v, label, min, max) => {
  const teks = String(v ?? "").trim();
  if (!/^\d+$/.test(teks)) throw galat(`${label} harus berupa bilangan bulat.`);
  const n = Number(teks);
  if (n < min || n > max)
    throw galat(`${label} harus antara ${min} dan ${max}.`);
  return n;
};

// spasi ganda dan spasi ujung dirapikan agar tidak membuat butir "kembar"
const rapikan = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

// tabel berkolasi latin1: tolak karakter di luar latin1, jangan diganti "?"
const bacaNama = (v) => {
  const nama = rapikan(v);
  if (nama === "") throw galat("Nama butir wajib diisi.");
  if (/[^\u0000-\u00ff]/.test(nama)) {
    throw galat("Nama butir memuat karakter yang tidak didukung.");
  }
  if (nama.length > 40) throw galat("Nama butir maksimal 40 karakter.");
  return nama;
};

const bacaPayload = (p) => ({
  nomor: bulat(p?.nomor, "Nomor", 1, 99),
  nama: bacaNama(p?.nama),
  nilaiStandar: angka(p?.nilaiStandar, "Nilai standar", 0, 99.99),
});

const bentuk = (r) => {
  const pakai = Number(r.JumlahPakai);
  return {
    Kode: r.Kode,
    Nomor: Number(r.Nomor),
    Nama: r.Nama,
    NilaiStandar: Number(r.NilaiStandar),
    Divisi: DIVISI_SPANDUK,
    NamaDivisi: NAMA_DIVISI,
    JumlahPakai: pakai,
    Terkunci: pakai > 0,
  };
};

const muat = async (id) => {
  const kode = bacaKode(id);
  const [rows] = await db.query(
    `SELECT m.kode AS Kode,
            m.\`no\` AS Nomor,
            m.nama AS Nama,
            m.target AS NilaiStandar,
            (SELECT COUNT(*) FROM tqc_det d
             WHERE d.td_no = m.\`no\` AND d.TD_NAMA = m.nama) AS JumlahPakai
     FROM tqc_ms_nilai m
     WHERE m.kode = ? AND m.divisi = ?`,
    [kode, DIVISI_SPANDUK],
  );
  if (rows.length === 0) throw galat("Butir penilaian tidak ditemukan.", 404);
  return bentuk(rows[0]);
};

// Nilai awal form baru: nomor usulan = nomor terbesar + 1
const muatBaru = async () => {
  const [rows] = await db.query(
    `SELECT IFNULL(MAX(\`no\`), 0) + 1 AS Nomor
     FROM tqc_ms_nilai WHERE divisi = ?`,
    [DIVISI_SPANDUK],
  );
  return {
    Kode: null,
    Nomor: Number(rows[0].Nomor),
    Nama: "",
    NilaiStandar: null,
    Divisi: DIVISI_SPANDUK,
    NamaDivisi: NAMA_DIVISI,
    JumlahPakai: 0,
    Terkunci: false,
  };
};

// Nomor atau nama sudah dimiliki butir lain di divisi yang sama?
const cekKembar = async (conn, kodeSendiri, nomor, nama) => {
  const [rows] = await conn.query(
    `SELECT \`no\` AS Nomor, nama AS Nama
     FROM tqc_ms_nilai
     WHERE divisi = ? AND kode <> ? AND (\`no\` = ? OR nama = ?)
     FOR UPDATE`,
    [DIVISI_SPANDUK, kodeSendiri, nomor, nama],
  );
  const samaNomor = rows.find((r) => Number(r.Nomor) === nomor);
  if (samaNomor) {
    throw galat(`Nomor ${nomor} sudah dipakai butir "${samaNomor.Nama}".`, 409);
  }
  if (rows.length > 0) {
    throw galat(`Nama butir "${nama}" sudah ada.`, 409);
  }
};

const create = async (payload) => {
  const d = bacaPayload(payload);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await cekKembar(conn, 0, d.nomor, d.nama);
    const [hasil] = await conn.query(
      `INSERT INTO tqc_ms_nilai (\`no\`, nama, target, divisi)
       VALUES (?, ?, ?, ?)`,
      [d.nomor, d.nama, d.nilaiStandar, DIVISI_SPANDUK],
    );
    await conn.commit();
    return { Kode: hasil.insertId };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

const update = async (id, payload) => {
  const kode = bacaKode(id);
  const d = bacaPayload(payload);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [ada] = await conn.query(
      `SELECT \`no\` AS Nomor, nama AS Nama
       FROM tqc_ms_nilai WHERE kode = ? AND divisi = ? FOR UPDATE`,
      [kode, DIVISI_SPANDUK],
    );
    if (ada.length === 0) throw galat("Butir penilaian tidak ditemukan.", 404);
    const lama = ada[0];

    const [pakai] = await conn.query(
      `SELECT COUNT(*) AS n FROM tqc_det WHERE td_no = ? AND TD_NAMA = ?`,
      [lama.Nomor, lama.Nama],
    );
    const terkunci = Number(pakai[0].n) > 0;

    let nomor = d.nomor;
    let nama = d.nama;
    if (terkunci) {
      if (nomor !== Number(lama.Nomor) || nama !== rapikan(lama.Nama)) {
        throw galat(
          `Nomor dan nama butir tidak bisa diubah karena sudah dipakai di ${pakai[0].n} penilaian QC. Hanya Nilai Standar yang bisa diubah.`,
          409,
        );
      }
      // tulis ulang nilai aslinya, bukan versi yang sudah dirapikan
      nomor = Number(lama.Nomor);
      nama = lama.Nama;
    } else {
      await cekKembar(conn, kode, nomor, nama);
    }

    await conn.query(
      `UPDATE tqc_ms_nilai SET \`no\` = ?, nama = ?, target = ?
       WHERE kode = ? AND divisi = ?`,
      [nomor, nama, d.nilaiStandar, kode, DIVISI_SPANDUK],
    );
    await conn.commit();
    return { Kode: kode };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = { muat, muatBaru, create, update };
