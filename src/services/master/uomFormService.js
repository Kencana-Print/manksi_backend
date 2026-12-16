const db = require("../../config/database");
const { cariPemakai, pecahAlias } = require("./uomService");

// ============================================================
// UoM (menu 1332) — FORM SERVICE
//  - 1 satuan = pembilang / penyebut x satuan dasar dimensinya
//  - satuan pertama dalam satu dimensi OTOMATIS menjadi satuan dasar (1/1);
//    satuan dasar sesudahnya tidak bisa dibuat / diganti
//  - dimensi MANDIRI: satuan kemasan/hitungan yang isinya beda per barang
//    (CONES, PACK, BOTOL, ...). Tiap satuan = satuan dasar sendiri (1/1),
//    tanpa konversi otomatis; konversi diisi manual di transaksi.
//  - alias: nama lain satuan di data lama (mis. METER untuk MTR), dipisah koma
//  - kode & dimensi tidak bisa diubah setelah dibuat (kode dipakai sebagai
//    teks di tbahan, PO, dsb.)
//  - faktor satuan yang sudah dipakai tidak bisa diubah
// ============================================================

const DIMENSI = ["PANJANG", "BERAT", "VOLUME", "JUMLAH", "MANDIRI"];
const MANDIRI = "MANDIRI";
const MAKS_FAKTOR = 1000000000; // pembilang/penyebut dibatasi agar aman di JS

const galat = (pesan, status = 400) =>
  Object.assign(new Error(pesan), { status });

// tabel berkolasi latin1: karakter di luar latin1 diganti "?"
const bersih = (s, max) =>
  String(s || "")
    .replace(/[^\u0000-ÿ]/g, "?")
    .trim()
    .slice(0, max);

const parseBulat = (v, label, min, max) => {
  const teks = String(v ?? "").trim();
  if (!/^\d+$/.test(teks)) throw galat(`${label} harus berupa bilangan bulat.`);
  const n = Number(teks);
  if (n < min || n > max) {
    throw galat(`${label} harus antara ${min} dan ${max}.`);
  }
  return n;
};

const parseAktif = (v) => (v === false || v === 0 || v === "0" ? 0 : 1);

// Alias: daftar teks dipisah koma. Tidak boleh sama dengan kode satuan mana pun
// atau alias satuan lain.
const validasiAlias = async (conn, kodeSendiri, teks) => {
  const alias = [...new Set(pecahAlias(bersih(teks, 100)))];
  for (const a of alias) {
    if (!/^[A-Z0-9 /.\-]{1,30}$/.test(a)) {
      throw galat(
        `Alias "${a}" tidak valid (huruf/angka/spasi/garis miring, maks 30 karakter).`,
      );
    }
  }
  const [rows] = await conn.query(
    `SELECT sat_kode, sat_alias FROM tsatuan WHERE sat_kode <> ?`,
    [kodeSendiri],
  );
  for (const a of alias) {
    if (a === kodeSendiri) {
      throw galat(`Alias "${a}" sama dengan kode satuan ini.`);
    }
    for (const r of rows) {
      if (r.sat_kode.toUpperCase() === a) {
        throw galat(`Alias "${a}" sudah menjadi kode satuan lain.`);
      }
      if (pecahAlias(r.sat_alias).includes(a)) {
        throw galat(`Alias "${a}" sudah dipakai satuan ${r.sat_kode}.`);
      }
    }
  }
  const gabung = alias.join(",");
  if (gabung.length > 100) throw galat("Daftar alias terlalu panjang.");
  return gabung;
};

// ─────────────────────────────────────────────
// OPSI — dimensi + satuan dasar yang sudah ada (untuk form)
// ─────────────────────────────────────────────
const getOpsi = async () => {
  const [rows] = await db.query(
    `SELECT sat_dimensi AS Dimensi, sat_kode AS SatuanDasar
     FROM tsatuan WHERE sat_dasar = 1`,
  );
  const dasar = new Map(rows.map((r) => [r.Dimensi, r.SatuanDasar]));
  return DIMENSI.map((d) => ({
    Dimensi: d,
    SatuanDasar: d === MANDIRI ? null : dasar.get(d) || null,
  }));
};

// ─────────────────────────────────────────────
// MUAT
// ─────────────────────────────────────────────
const muat = async (kode) => {
  const [rows] = await db.query(
    `SELECT s.sat_kode AS Kode, s.sat_nama AS Nama, s.sat_dimensi AS Dimensi,
            s.sat_pembilang AS Pembilang, s.sat_penyebut AS Penyebut,
            s.sat_dasar AS Dasar, s.sat_desimal AS Desimal, s.sat_aktif AS Aktif,
            s.sat_alias AS Alias, IFNULL(d.sat_kode, '') AS SatuanDasar,
            s.user_create AS UserCreate, s.date_create AS DateCreate,
            s.user_modified AS UserModified, s.date_modified AS DateModified
     FROM tsatuan s
     LEFT JOIN tsatuan d ON d.sat_dimensi = s.sat_dimensi AND d.sat_dasar = 1
            AND s.sat_dimensi <> 'MANDIRI'
     WHERE s.sat_kode = ?`,
    [kode],
  );
  if (rows.length === 0) throw galat("Satuan tidak ditemukan.", 404);
  const pemakai = await cariPemakai(kode);
  return { ...rows[0], Dipakai: pemakai !== null, DipakaiDi: pemakai };
};

// ─────────────────────────────────────────────
// SIMPAN BARU
// ─────────────────────────────────────────────
const create = async (payload, user) => {
  const kode = String(payload?.kode || "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9]{1,10}$/.test(kode)) {
    throw galat("Kode satuan harus 1–10 karakter huruf/angka tanpa spasi.");
  }
  const nama = bersih(payload?.nama, 50);
  if (!nama) throw galat("Nama satuan wajib diisi.");

  const dimensi = String(payload?.dimensi || "")
    .trim()
    .toUpperCase();
  if (!DIMENSI.includes(dimensi)) {
    throw galat(`Dimensi harus salah satu dari: ${DIMENSI.join(", ")}.`);
  }
  const desimal = parseBulat(payload?.desimal ?? 2, "Desimal", 0, 6);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [ada] = await conn.query(
      `SELECT sat_kode, sat_dasar FROM tsatuan WHERE sat_dimensi = ? FOR UPDATE`,
      [dimensi],
    );
    // MANDIRI: tiap satuan jadi dasar sendiri, tidak pernah butuh faktor
    const adaDasar =
      dimensi !== MANDIRI && ada.some((r) => Number(r.sat_dasar) === 1);

    const alias = await validasiAlias(conn, kode, payload?.alias);

    // Satuan pertama dalam dimensi = satuan dasar (1/1); selanjutnya wajib pecahan.
    let dasar = 0;
    let pembilang = 1;
    let penyebut = 1;
    if (!adaDasar) {
      dasar = 1;
    } else {
      pembilang = parseBulat(payload?.pembilang, "Pembilang", 1, MAKS_FAKTOR);
      penyebut = parseBulat(payload?.penyebut, "Penyebut", 1, MAKS_FAKTOR);
    }

    const [akhir] = await conn.query(`SELECT sat_kode, sat_alias FROM tsatuan`);
    for (const r of akhir) {
      if (pecahAlias(r.sat_alias).includes(kode)) {
        throw galat(
          `Kode ${kode} sudah dipakai sebagai alias satuan ${r.sat_kode}.`,
        );
      }
    }

    try {
      await conn.query(
        `INSERT INTO tsatuan
           (sat_kode, sat_nama, sat_dimensi, sat_pembilang, sat_penyebut,
            sat_alias, sat_dasar, sat_desimal, sat_aktif, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NOW())`,
        [
          kode,
          nama,
          dimensi,
          pembilang,
          penyebut,
          alias,
          dasar,
          desimal,
          user.kode,
        ],
      );
    } catch (err) {
      if (err.code === "ER_DUP_ENTRY") {
        throw galat(`Kode satuan ${kode} sudah ada.`);
      }
      throw err;
    }

    await conn.commit();
    return { Kode: kode, Dasar: dasar };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────
// UBAH
// ─────────────────────────────────────────────
const update = async (kode, payload, user) => {
  const nama = bersih(payload?.nama, 50);
  if (!nama) throw galat("Nama satuan wajib diisi.");
  const desimal = parseBulat(payload?.desimal ?? 2, "Desimal", 0, 6);
  const aktif = parseAktif(payload?.aktif);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT sat_kode, sat_dimensi, sat_pembilang, sat_penyebut, sat_dasar
       FROM tsatuan WHERE sat_kode = ? FOR UPDATE`,
      [kode],
    );
    if (rows.length === 0) throw galat("Satuan tidak ditemukan.", 404);
    const lama = rows[0];
    const isDasar = Number(lama.sat_dasar) === 1;
    const mandiri = lama.sat_dimensi === MANDIRI;
    const alias = await validasiAlias(conn, kode, payload?.alias);

    if (
      payload?.dimensi &&
      String(payload.dimensi).trim().toUpperCase() !== lama.sat_dimensi
    ) {
      throw galat("Dimensi tidak bisa diubah setelah satuan dibuat.");
    }

    // Faktor: satuan dasar selalu 1/1; satuan lain boleh diubah selama belum dipakai.
    let pembilang = Number(lama.sat_pembilang);
    let penyebut = Number(lama.sat_penyebut);
    if (!isDasar) {
      pembilang = parseBulat(payload?.pembilang, "Pembilang", 1, MAKS_FAKTOR);
      penyebut = parseBulat(payload?.penyebut, "Penyebut", 1, MAKS_FAKTOR);
      const berubah =
        pembilang !== Number(lama.sat_pembilang) ||
        penyebut !== Number(lama.sat_penyebut);
      if (berubah) {
        const pemakai = await cariPemakai(kode, conn);
        if (pemakai) {
          throw galat(
            `Faktor satuan ${kode} tidak bisa diubah karena sudah dipakai di ${pemakai}.`,
          );
        }
      }
    }

    // Menjaga konsistensi dimensi: dasar tidak boleh nonaktif sendirian,
    // dan satuan lain tidak boleh aktif tanpa dasar aktif.
    const [lain] = await conn.query(
      `SELECT sat_kode, sat_dasar, sat_aktif FROM tsatuan
       WHERE sat_dimensi = ? AND sat_kode <> ?`,
      [lama.sat_dimensi, kode],
    );
    if (
      !mandiri &&
      isDasar &&
      aktif === 0 &&
      lain.some((r) => Number(r.sat_aktif) === 1)
    ) {
      throw galat(
        `Satuan dasar ${kode} tidak bisa dinonaktifkan selama masih ada satuan aktif lain di dimensi ${lama.sat_dimensi}.`,
      );
    }
    if (!mandiri && !isDasar && aktif === 1) {
      const dasarAktif = lain.some(
        (r) => Number(r.sat_dasar) === 1 && Number(r.sat_aktif) === 1,
      );
      if (!dasarAktif) {
        throw galat("Aktifkan satuan dasar dimensi ini lebih dulu.");
      }
    }

    await conn.query(
      `UPDATE tsatuan
       SET sat_nama = ?, sat_pembilang = ?, sat_penyebut = ?, sat_desimal = ?,
           sat_alias = ?, sat_aktif = ?, user_modified = ?, date_modified = NOW()
       WHERE sat_kode = ?`,
      [nama, pembilang, penyebut, desimal, alias, aktif, user.kode, kode],
    );

    await conn.commit();
    return true;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = { getOpsi, muat, create, update };
