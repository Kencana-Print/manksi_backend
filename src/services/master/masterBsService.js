const db = require("../../config/database");

const galat = (pesan, status = 400) =>
  Object.assign(new Error(pesan), { status });

const parseAngka = (v, label, { min = 0, max = 99999999.99 } = {}) => {
  const n = Number(String(v ?? "").replace(",", "."));
  if (!Number.isFinite(n) || n < min || n > max) {
    throw galat(`${label} harus berupa angka (minimal ${min}).`);
  }
  return Math.round(n * 100) / 100;
};

const bersihkan = (payload) => {
  const nama = String(payload?.nama || "").trim().slice(0, 100);
  if (!nama) throw galat("Nama wajib diisi.");
  const lebar = parseAngka(payload?.lebar, "Lebar", { min: 0.01, max: 99.99 });
  const harga = parseAngka(payload?.harga, "Harga", { min: 0 });
  return { nama, lebar, harga };
};

const getList = async () => {
  const [rows] = await db.query(
    `SELECT hb_kode AS Kode, hb_nama AS Nama, hb_lebar AS Lebar,
            hb_harga AS Harga, user_modified AS UserModified,
            date_modified AS DateModified
     FROM t_harga_bs
     ORDER BY hb_lebar, hb_nama, hb_kode`,
  );
  return rows;
};

const create = async (payload, user) => {
  const kode = String(payload?.kode || "").trim().toUpperCase().slice(0, 20);
  if (!kode) throw galat("Kode wajib diisi.");
  const { nama, lebar, harga } = bersihkan(payload);

  try {
    await db.query(
      `INSERT INTO t_harga_bs
         (hb_kode, hb_nama, hb_lebar, hb_harga, user_create, date_create)
       VALUES (?, ?, ?, ?, ?, NOW())`,
      [kode, nama, lebar, harga, user.kode],
    );
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") throw galat("Kode sudah ada.");
    throw err;
  }
  return true;
};

// Kode tidak boleh diubah (dipakai sebagai referensi).
const update = async (kode, payload, user) => {
  const { nama, lebar, harga } = bersihkan(payload);
  const [res] = await db.query(
    `UPDATE t_harga_bs
     SET hb_nama = ?, hb_lebar = ?, hb_harga = ?,
         user_modified = ?, date_modified = NOW()
     WHERE hb_kode = ?`,
    [nama, lebar, harga, user.kode, kode],
  );
  if (res.affectedRows === 0) throw galat("Data BS tidak ditemukan.", 404);
  return true;
};

// TODO guard: tolak hapus bila kode sudah dipakai transaksi BS
// (tabelnya menunggu hasil query nomor 4 di DDL).
const remove = async (kode) => {
  const [res] = await db.query(`DELETE FROM t_harga_bs WHERE hb_kode = ?`, [kode]);
  if (res.affectedRows === 0) throw galat("Data BS tidak ditemukan.", 404);
  return true;
};

module.exports = { getList, create, update, remove };