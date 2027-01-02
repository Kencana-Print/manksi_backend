const db = require("../../config/database");

// ============================================================
// Tarif Upah Borongan (menu 2002) — BROWSE SERVICE
//  - satu baris = satu versi tarif (divisi + tanggal berlaku)
//  - versi yang berlaku = versi terbaru dengan tanggal mulai <= hari ini
//  - transaksi upah menyimpan salinan tarif yang dipakai, jadi menghapus
//    atau mengubah versi tidak mengubah periode yang sudah Final
// ============================================================

const DIVISI = ["CETAK", "QUIRING", "JAHIT", "LIPAT"];

const galat = (pesan, status = 400) =>
  Object.assign(new Error(pesan), { status });

const normDivisi = (v) => {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const d = String(v).trim().toUpperCase();
  if (!DIVISI.includes(d)) throw galat("Divisi tidak valid.");
  return d;
};

const getList = async (divisi) => {
  const d = normDivisi(divisi);
  const [rows] = await db.query(
    `SELECT h.uth_id AS Id,
            h.uth_divisi AS Divisi,
            DATE_FORMAT(h.uth_berlaku_mulai, '%Y-%m-%d') AS BerlakuMulai,
            IFNULL(h.uth_keterangan, '') AS Keterangan,
            IF(h.uth_id = (
                 SELECT x.uth_id FROM tupah_tarif_hdr x
                 WHERE x.uth_divisi = h.uth_divisi
                   AND x.uth_berlaku_mulai <= CURDATE()
                 ORDER BY x.uth_berlaku_mulai DESC LIMIT 1
               ), 'Berlaku', '') AS Status,
            h.uth_target_m_periode AS TargetM,
            h.uth_lembur_per_jam AS LemburPerJam,
            h.uth_uang_makan AS UangMakan,
            h.uth_min_hadir_premi AS MinHadirPremi,
            (SELECT COUNT(*) FROM tupah_tarif_plangkan p
             WHERE p.utp_uth_id = h.uth_id) AS JumlahPlangkan,
            h.uth_user_create AS UserCreate,
            h.uth_date_create AS DateCreate,
            h.uth_user_modified AS UserModified,
            h.uth_date_modified AS DateModified
     FROM tupah_tarif_hdr h
     ${d ? "WHERE h.uth_divisi = ?" : ""}
     ORDER BY h.uth_divisi, h.uth_berlaku_mulai DESC`,
    d ? [d] : [],
  );
  return rows;
};

const remove = async (id) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [ada] = await conn.query(
      `SELECT uth_id FROM tupah_tarif_hdr WHERE uth_id = ? FOR UPDATE`,
      [id],
    );
    if (ada.length === 0) throw galat("Versi tarif tidak ditemukan.", 404);
    await conn.query(`DELETE FROM tupah_tarif_plangkan WHERE utp_uth_id = ?`, [
      id,
    ]);
    await conn.query(`DELETE FROM tupah_tarif_bonus WHERE utb_uth_id = ?`, [
      id,
    ]);
    await conn.query(`DELETE FROM tupah_tarif_status WHERE uts_uth_id = ?`, [
      id,
    ]);
    await conn.query(`DELETE FROM tupah_tarif_premi WHERE utm_uth_id = ?`, [
      id,
    ]);
    await conn.query(`DELETE FROM tupah_tarif_hasil WHERE uta_uth_id = ?`, [
      id,
    ]);
    await conn.query(`DELETE FROM tupah_tarif_jahit WHERE utj_uth_id = ?`, [
      id,
    ]);
    await conn.query(`DELETE FROM tupah_tarif_hdr WHERE uth_id = ?`, [id]);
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
