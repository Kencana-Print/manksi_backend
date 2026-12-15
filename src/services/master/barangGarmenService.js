const db = require("../../config/database");

const browseCache = new Map(); // key: filterDivisi, value: { at, rows }
const BROWSE_TTL_MS = 60 * 1000;

const getBrowse = async (divisiId) => {
  // Filter berdasarkan hak akses Divisi User
  let filterDivisi = "";
  if (divisiId === 1 || divisiId === 5) {
    filterDivisi = " WHERE (brg_divisi = 1 OR brg_divisi = 5) ";
  } else if (divisiId === 4) {
    filterDivisi = " WHERE (brg_divisi = 3 OR brg_divisi = 4) ";
  }

  const hit = browseCache.get(filterDivisi);
  if (hit && Date.now() - hit.at < BROWSE_TTL_MS) return hit.rows;

  const query = `
    SELECT 
      b.brg_Kode AS Kode, 
      v.Divisi AS DivisiNama, 
      b.brg_divisi AS DivisiId,
      b.brg_Name AS Nama, 
      b.brg_ukuran AS Ukuran, 
      b.brg_kain AS Kain,
      IFNULL(st.Stok, 0) AS Stok
    FROM tbarang b
    LEFT JOIN tdivisi v ON v.kode = b.brg_divisi
    LEFT JOIN (
      SELECT mst_brg_kode AS Kode, SUM(mst_stok_in - mst_stok_out) AS Stok
      FROM tmasterstok_jadi
      GROUP BY mst_brg_kode
    ) st ON st.Kode = b.brg_kode
    ${filterDivisi}
    ORDER BY b.brg_Name ASC
  `;
  const [rows] = await db.query(query);
  browseCache.set(filterDivisi, { at: Date.now(), rows });
  return rows;
};

const getById = async (kode) => {
  const query = `
    SELECT 
      brg_kode AS Kode, 
      brg_name AS Nama, 
      brg_ukuran AS Ukuran, 
      brg_kain AS Kain, 
      brg_finishing AS Finishing,
      brg_stok AS StokAkhir,
      brg_hpp AS HargaHPP,
      brg_harga AS HargaJual,
      brg_divisi AS Divisi
    FROM tbarang 
    WHERE brg_kode = ?
  `;
  const [rows] = await db.query(query, [kode]);
  return rows.length > 0 ? rows[0] : null;
};

const create = async (data, user) => {
  // Cek apakah kode sudah dipakai (karena diinput manual)
  const [existing] = await db.query(
    "SELECT brg_kode FROM tbarang WHERE brg_kode = ?",
    [data.Kode],
  );
  if (existing.length > 0) throw new Error("Kode Barang sudah digunakan!");

  const query = `
    INSERT INTO tbarang (
      brg_kode, brg_name, brg_ukuran, brg_kain, brg_finishing, 
      brg_harga, brg_divisi, user_create, date_create
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
  `;

  await db.query(query, [
    data.Kode,
    data.Nama,
    data.Ukuran || "",
    data.Kain || "",
    data.Finishing || "",
    Number(data.HargaJual) || 0,
    Number(data.Divisi), // 1 untuk Spanduk, 4 untuk Garmen
    user,
  ]);
};

const update = async (kode, data, user) => {
  const query = `
    UPDATE tbarang SET 
      brg_name = ?, 
      brg_ukuran = ?, 
      brg_kain = ?, 
      brg_finishing = ?, 
      brg_harga = ?, 
      user_modified = ?, 
      date_modified = NOW()
    WHERE brg_kode = ?
  `;

  await db.query(query, [
    data.Nama,
    data.Ukuran || "",
    data.Kain || "",
    data.Finishing || "",
    Number(data.HargaJual) || 0,
    user,
    kode,
  ]);
};

module.exports = { getBrowse, getById, create, update };
