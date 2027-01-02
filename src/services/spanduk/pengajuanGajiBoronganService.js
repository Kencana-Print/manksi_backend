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
  let sql = "WHERE h.upg_tgl_awal <= ? AND h.upg_tgl_akhir >= ?";
  if (!bolehLihatSemuaCabang(user)) {
    sql += " AND UPPER(TRIM(h.upg_pab_kode)) = ?";
    params.push(cabangUser(user));
  }
  return { sql, params };
};

// Satu baris per pengajuan
const getList = async (tglAwal, tglAkhir, user) => {
  const w = kondisi(tglAwal, tglAkhir, user);
  const [rows] = await db.query(
    `SELECT h.upg_id AS Id, h.upg_nomor AS Nomor, h.upg_pab_kode AS Cabang,
            DATE_FORMAT(h.upg_tanggal, '%Y-%m-%d') AS Tanggal,
            DATE_FORMAT(h.upg_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(h.upg_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            h.upg_status AS Status,
            h.upg_total_jumlah * 1e0 AS TotalJumlah,
            h.upg_total_bpjs * 1e0 AS TotalBpjs,
            h.upg_total_pembulatan * 1e0 AS TotalPembulatan,
            h.upg_total_kas_bs * 1e0 AS TotalKasBs,
            h.upg_total_transfer * 1e0 AS TotalTransfer,
            h.upg_adm_nama AS AdmProduksi, h.upg_mgr_nama AS Manager,
            DATE_FORMAT(h.upg_mgr_date, '%Y-%m-%d %H:%i:%s') AS TglSetuju,
            DATE_FORMAT(h.upg_kirim_date, '%Y-%m-%d %H:%i:%s') AS TglKirim,
            h.upg_keterangan AS Keterangan,
            h.upg_user_create AS UserCreate,
            DATE_FORMAT(h.upg_date_create, '%Y-%m-%d %H:%i:%s') AS DateCreate
     FROM tupah_pengajuan h
     ${w.sql}
     ORDER BY h.upg_tgl_awal DESC, h.upg_id DESC`,
    w.params,
  );
  return rows;
};

// Satu baris per divisi per pengajuan (Export Detail)
const getDetail = async (tglAwal, tglAkhir, user) => {
  const w = kondisi(tglAwal, tglAkhir, user);
  const [rows] = await db.query(
    `SELECT h.upg_nomor AS Nomor, h.upg_status AS Status,
            DATE_FORMAT(h.upg_tanggal, '%Y-%m-%d') AS Tanggal,
            d.ugd_divisi AS Divisi, d.ugd_upr_nomor AS NomorPeriode,
            DATE_FORMAT(d.ugd_tgl_awal, '%Y-%m-%d') AS PeriodeAwal,
            DATE_FORMAT(d.ugd_tgl_akhir, '%Y-%m-%d') AS PeriodeAkhir,
            d.ugd_jumlah * 1e0 AS Jumlah, d.ugd_lain * 1e0 AS Lain,
            d.ugd_kantor * 1e0 AS Kantor, d.ugd_bpjs * 1e0 AS Bpjs,
            d.ugd_diterima * 1e0 AS Diterima,
            d.ugd_pembulatan * 1e0 AS Pembulatan,
            d.ugd_kas_bs * 1e0 AS KasBs, d.ugd_transfer * 1e0 AS Transfer,
            d.ugd_keterangan AS Keterangan
     FROM tupah_pengajuan h
     JOIN tupah_pengajuan_dtl d ON d.ugd_upg_id = h.upg_id
     ${w.sql}
     ORDER BY h.upg_tgl_awal DESC, h.upg_id DESC,
              FIELD(d.ugd_divisi, 'CETAK', 'JAHIT', 'LIPAT', 'QUIRING')`,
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
      `SELECT upg_nomor, upg_status, upg_pab_kode
       FROM tupah_pengajuan WHERE upg_id = ? FOR UPDATE`,
      [idNum],
    );
    if (!h) {
      throw galat("Pengajuan tidak ditemukan", 404);
    }
    if (!adalahSuperadmin(user) && norm(h.upg_pab_kode) !== cabangUser(user)) {
      throw galat("Data ini bukan milik cabang Anda", 403);
    }
    if (h.upg_status !== "DRAFT") {
      throw galat(
        `Pengajuan ${h.upg_nomor} berstatus ${h.upg_status}, hanya DRAFT yang bisa dihapus`,
        409,
      );
    }
    await conn.query("DELETE FROM tupah_pengajuan_dtl WHERE ugd_upg_id = ?", [
      idNum,
    ]);
    await conn.query("DELETE FROM tupah_pengajuan WHERE upg_id = ?", [idNum]);
    await conn.commit();
    return { Nomor: h.upg_nomor };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

module.exports = { getList, getDetail, remove };
