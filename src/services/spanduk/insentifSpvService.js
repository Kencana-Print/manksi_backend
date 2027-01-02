const db = require("../../config/database");
const {
  adalahSuperadmin,
  bolehLihatSemuaCabang,
  cabangUser,
  norm,
} = require("./lhk/lhkCommon");

const REGEX_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

const galat = (pesan, status = 400) => {
  const e = new Error(pesan);
  e.statusCode = status;
  return e;
};

const kondisi = (tglAwal, tglAkhir, user) => {
  if (!REGEX_TANGGAL.test(String(tglAwal || ""))) {
    throw galat("Tanggal awal tidak valid (format YYYY-MM-DD)");
  }
  if (!REGEX_TANGGAL.test(String(tglAkhir || ""))) {
    throw galat("Tanggal akhir tidak valid (format YYYY-MM-DD)");
  }
  if (tglAwal > tglAkhir) {
    throw galat("Tanggal awal tidak boleh lebih besar dari tanggal akhir");
  }
  const params = [tglAkhir, tglAwal];
  let sql = "WHERE h.isp_tgl_awal <= ? AND h.isp_tgl_akhir >= ?";
  if (!bolehLihatSemuaCabang(user)) {
    sql += " AND UPPER(TRIM(h.isp_pab_kode)) = ?";
    params.push(cabangUser(user));
  }
  return { sql, params };
};

// Satu baris per periode insentif
const getList = async (tglAwal, tglAkhir, user) => {
  const w = kondisi(tglAwal, tglAkhir, user);
  const [rows] = await db.query(
    `SELECT h.isp_id AS Id, h.isp_nomor AS Nomor, h.isp_pab_kode AS Cabang,
            DATE_FORMAT(h.isp_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(h.isp_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            h.isp_nik AS Nik, h.isp_nama AS Nama, h.isp_status AS Status,
            h.isp_output_meter * 1e0 AS OutputMeter,
            h.isp_dasar_biaya * 1e0 AS DasarBiaya,
            h.isp_persen * 1e0 AS Persen,
            h.isp_pembulatan * 1e0 AS Insentif,
            h.isp_pot_koperasi * 1e0 AS PotKoperasi,
            h.isp_terima * 1e0 AS Terima,
            h.isp_adm_nama AS AdmProduksi,
            h.isp_keterangan AS Keterangan,
            h.isp_user_create AS UserCreate,
            DATE_FORMAT(h.isp_date_create, '%Y-%m-%d %H:%i:%s') AS DateCreate,
            DATE_FORMAT(h.isp_final_date, '%Y-%m-%d %H:%i:%s') AS FinalDate
     FROM tinsentif_spv h
     ${w.sql}
     ORDER BY h.isp_tgl_awal DESC, h.isp_id DESC`,
    w.params,
  );
  return rows;
};

// Satu baris per hari per periode (Export Detail)
const getDetail = async (tglAwal, tglAkhir, user) => {
  const w = kondisi(tglAwal, tglAkhir, user);
  const [rows] = await db.query(
    `SELECT h.isp_nomor AS Nomor, h.isp_nama AS Nama, h.isp_status AS Status,
            DATE_FORMAT(d.ish_tanggal, '%Y-%m-%d') AS Tanggal,
            d.ish_libur AS Libur, d.ish_hadir AS Hadir, d.ish_kurang AS Kurang,
            d.ish_meter * 1e0 AS Meter, d.ish_biaya * 1e0 AS Biaya
     FROM tinsentif_spv h
     JOIN tinsentif_spv_hari d ON d.ish_isp_id = h.isp_id
     ${w.sql}
     ORDER BY h.isp_tgl_awal DESC, h.isp_id DESC, d.ish_tanggal`,
    w.params,
  );
  return rows;
};

// Hanya DRAFT yang boleh dihapus
const remove = async (id, user) => {
  const idNum = Number(id);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    throw galat("Id tidak valid");
  }
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[h]] = await conn.query(
      `SELECT isp_nomor, isp_status, isp_pab_kode
       FROM tinsentif_spv WHERE isp_id = ? FOR UPDATE`,
      [idNum],
    );
    if (!h) {
      throw galat("Insentif SPV tidak ditemukan", 404);
    }
    if (!adalahSuperadmin(user) && norm(h.isp_pab_kode) !== cabangUser(user)) {
      throw galat("Data ini bukan milik cabang Anda", 403);
    }
    if (h.isp_status !== "DRAFT") {
      throw galat(
        `Periode ${h.isp_nomor} berstatus ${h.isp_status}, hanya DRAFT yang bisa dihapus`,
        409,
      );
    }
    await conn.query("DELETE FROM tinsentif_spv_hari WHERE ish_isp_id = ?", [
      idNum,
    ]);
    await conn.query("DELETE FROM tinsentif_spv WHERE isp_id = ?", [idNum]);
    await conn.commit();
    return { Nomor: h.isp_nomor };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

module.exports = { getList, getDetail, remove };
