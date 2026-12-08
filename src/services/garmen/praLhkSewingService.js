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

const getDetail = async (id) => {
  const [rows] = await db.query(
    `SELECT ${SELECT_DETAIL}
     FROM tpralhk_sewing_dtl d
     WHERE d.plsd_pls_id = ?
     ORDER BY d.plsd_id`,
    [id],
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

const tolak = async (id, alasan, userKode) => {
  const teks = String(alasan || "").trim();
  if (!teks) throw new Error("Alasan tolak harus diisi.");
  if (teks.length > 200) throw new Error("Alasan tolak maksimal 200 karakter.");

  // Syarat status di WHERE: aman bila dua admin memproses data yang sama
  const [result] = await db.query(
    `UPDATE tpralhk_sewing_hdr
     SET pls_status = 'DITOLAK', pls_alasan_tolak = ?,
         user_validasi = ?, date_validasi = NOW()
     WHERE pls_id = ? AND pls_status = 'MENUNGGU'`,
    [teks, userKode, id],
  );
  if (!result.affectedRows)
    throw new Error("Data tidak ditemukan atau sudah diproses.");
};

module.exports = { getBrowse, getDetail, getDetailByFilter, tolak };
