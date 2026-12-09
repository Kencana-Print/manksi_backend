const db = require("../../config/database");

// Nama SPK: dari tspk, atau dari SPK gudang bila tidak ada
const NAMA_SPK = `
  COALESCE(
    (SELECT s.spk_nama FROM tspk s WHERE s.spk_nomor = d.plsd_spk_nomor LIMIT 1),
    (SELECT g.spgi_nama FROM tspk_gudangitem g
      WHERE g.spgi_spk = d.plsd_spk_nomor LIMIT 1),
    ''
  )
`;

const buildWhere = ({ tglAwal, tglAkhir, cab, status }) => {
  let where = `WHERE h.pls_tanggal BETWEEN ? AND ?`;
  const params = [tglAwal, tglAkhir];
  if (cab && cab !== "ALL") {
    where += ` AND h.pls_cab = ?`;
    params.push(cab);
  }
  if (status && status !== "ALL") {
    where += ` AND h.pls_status = ?`;
    params.push(status);
  }
  return { where, params };
};

const getBrowse = async (filter) => {
  const { where, params } = buildWhere(filter);
  const [rows] = await db.query(
    `SELECT
       h.pls_id                                        AS Id,
       DATE_FORMAT(h.pls_tanggal, '%Y-%m-%d')          AS Tanggal,
       h.pls_cab                                       AS Cab,
       h.pls_line                                      AS Line,
       h.pls_leader_nik                                AS NikLeader,
       h.pls_leader_nama                               AS Leader,
       h.pls_keterangan                                AS Keterangan,
       h.pls_status                                    AS Status,
       h.pls_alasan_tolak                              AS AlasanTolak,
       COUNT(DISTINCT d.plsd_spk_nomor)                AS JmlSpk,
       CAST(IFNULL(SUM(d.plsd_baik), 0) AS SIGNED)     AS Baik,
       CAST(IFNULL(SUM(d.plsd_bs), 0) AS SIGNED)       AS Bs,
       h.user_create                                   AS Usr,
       DATE_FORMAT(h.date_create, '%Y-%m-%d %H:%i:%s') AS Created,
       h.user_validasi                                 AS UserValidasi,
       DATE_FORMAT(h.date_validasi, '%Y-%m-%d %H:%i:%s') AS TglValidasi
     FROM tpralhk_sewing_hdr h
     LEFT JOIN tpralhk_sewing_dtl d ON d.plsd_pls_id = h.pls_id
     ${where}
     GROUP BY h.pls_id
     ORDER BY h.pls_tanggal DESC, h.pls_id DESC`,
    params,
  );
  return rows;
};

const SELECT_DETAIL = `
  d.plsd_pls_id          AS Id,
  d.plsd_spk_nomor       AS Spk,
  ${NAMA_SPK}            AS NamaSpk,
  d.plsd_bhn_kode        AS Kode,
  d.plsd_nama            AS Komponen,
  d.plsd_size            AS Size,
  d.plsd_baik            AS Baik,
  d.plsd_bs              AS Bs,
  d.plsd_mph_nomor       AS NomorMutasi
`;

// cabUser kosong = user pusat (boleh semua cabang)
const getDetail = async (id, cabUser) => {
  const [rows] = await db.query(
    `SELECT ${SELECT_DETAIL}
     FROM tpralhk_sewing_dtl d
     INNER JOIN tpralhk_sewing_hdr h ON h.pls_id = d.plsd_pls_id
     WHERE d.plsd_pls_id = ? AND (? = '' OR h.pls_cab = ?)
     ORDER BY d.plsd_id`,
    [id, cabUser, cabUser],
  );
  return rows;
};

const getDetailByFilter = async (filter) => {
  const { where, params } = buildWhere(filter);
  const [rows] = await db.query(
    `SELECT
       DATE_FORMAT(h.pls_tanggal, '%Y-%m-%d') AS Tanggal,
       h.pls_cab                              AS Cab,
       h.pls_line                             AS Line,
       h.pls_leader_nama                      AS Leader,
       h.pls_status                           AS Status,
       ${SELECT_DETAIL}
     FROM tpralhk_sewing_hdr h
     INNER JOIN tpralhk_sewing_dtl d ON d.plsd_pls_id = h.pls_id
     ${where}
     ORDER BY h.pls_tanggal DESC, h.pls_id DESC, d.plsd_id`,
    params,
  );
  return rows;
};

const tolak = async (id, alasan, userKode, cabUser) => {
  const teks = String(alasan || "").trim();
  if (!teks) throw new Error("Alasan tolak harus diisi.");
  if (teks.length > 200) throw new Error("Alasan tolak maksimal 200 karakter.");

  // Syarat di WHERE: aman bila dua admin memproses data yang sama.
  // Dokumen yang sebagian SPK-nya sudah jadi mutasi tidak boleh ditolak.
  const [result] = await db.query(
    `UPDATE tpralhk_sewing_hdr
     SET pls_status = 'DITOLAK', pls_alasan_tolak = ?,
         user_validasi = ?, date_validasi = NOW()
     WHERE pls_id = ? AND pls_status = 'MENUNGGU'
       AND (? = '' OR pls_cab = ?)
       AND NOT EXISTS (
         SELECT 1 FROM tpralhk_sewing_dtl
         WHERE plsd_pls_id = pls_id AND plsd_mph_nomor IS NOT NULL
       )`,
    [teks, userKode, id, cabUser, cabUser],
  );
  if (!result.affectedRows)
    throw new Error(
      "Data tidak ditemukan, sudah diproses, atau sebagian sudah divalidasi.",
    );
};

// Antrean validasi: satu baris per tanggal + cabang + line + SPK
const getMenunggu = async (cabUser) => {
  const [rows] = await db.query(
    `SELECT
       DATE_FORMAT(h.pls_tanggal, '%Y-%m-%d') AS tanggal,
       h.pls_cab                              AS cab,
       h.pls_line                             AS line,
       d.plsd_spk_nomor                       AS spk,
       ${NAMA_SPK}                            AS namaSpk,
       GROUP_CONCAT(DISTINCT h.pls_leader_nama SEPARATOR ', ') AS leader,
       COUNT(DISTINCT h.pls_id)               AS kiriman,
       CAST(SUM(d.plsd_baik) AS SIGNED)       AS baik,
       CAST(SUM(d.plsd_bs) AS SIGNED)         AS bs
     FROM tpralhk_sewing_hdr h
     INNER JOIN tpralhk_sewing_dtl d ON d.plsd_pls_id = h.pls_id
     WHERE h.pls_status = 'MENUNGGU' AND d.plsd_mph_nomor IS NULL
       AND (? = '' OR h.pls_cab = ?)
     GROUP BY h.pls_tanggal, h.pls_cab, h.pls_line, d.plsd_spk_nomor
     ORDER BY h.pls_tanggal, h.pls_line, d.plsd_spk_nomor`,
    [cabUser, cabUser],
  );
  return rows;
};

module.exports = {
  getBrowse,
  getDetail,
  getDetailByFilter,
  tolak,
  getMenunggu,
};
