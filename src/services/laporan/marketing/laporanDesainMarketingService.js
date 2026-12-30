const db = require("../../../config/database");

const MANUAL = `'PENDING','CANCEL','CANCEL_ALT'`;

// Filter header (desainer difilter di level baris, bukan header)
const buildWhere = ({
  startDate,
  endDate,
  customer = "",
  jenisPekerjaan = "",
  status = "",
}) => {
  if (!startDate || !endDate) {
    throw new Error("Rentang tanggal wajib diisi.");
  }
  let where = `WHERE h.pd_tanggal BETWEEN ? AND ?`;
  const params = [startDate, endDate];
  if (customer) {
    where += ` AND h.pd_customer = ?`;
    params.push(customer);
  }
  if (jenisPekerjaan) {
    where += ` AND h.pd_jenis_pekerjaan = ?`;
    params.push(jenisPekerjaan);
  }
  if (status) {
    where += ` AND (h.pd_status = ? OR h.pd_status_klien = ?)`;
    params.push(status, status);
  }
  return { where, params };
};

// Baris dasar per (PD, desainer). Tiga sumber digabung:
//  A. pengerjaan desainer (kerja)      -> Acc / Progress
//  B. sisa detail yang belum diambil   -> Belum
//  C. PD berstatus manual              -> Pending / Cancel / Cancel Alt
const linesSql = (where) => `
  SELECT h.pd_nomor, k.kerja_desainer AS dk,
         SUM(k.kerja_jml) AS jml,
         SUM(IF(k.kerja_status = 'CLOSE'
                AND IFNULL(h.pd_status_klien, 'ACC') = 'ACC', k.kerja_jml, 0)) AS acc,
         SUM(IF(k.kerja_status = 'PROGRESS', k.kerja_jml, 0)) AS progress,
          0 AS belum,
          SUM(IF(h.pd_status_klien = 'PENDING', k.kerja_jml, 0)) AS pending,
          SUM(IF(h.pd_status_klien = 'CANCEL', k.kerja_jml, 0)) AS cancel,
          SUM(IF(h.pd_status_klien = 'CANCEL_ALT', k.kerja_jml, 0)) AS cancel_alt,
          SUM(IF(h.pd_status_klien = 'CEK_SAJA', k.kerja_jml, 0)) AS cek_saja,
         GROUP_CONCAT(DISTINCT k.kerja_lhk_nomor ORDER BY k.kerja_lhk_nomor SEPARATOR ', ') AS lhk,
         MAX(k.kerja_tgl_close) AS tgl_selesai
  FROM tpermintaan_desain h
  JOIN tpermintaan_desain_kerja k ON k.kerja_pd_nomor = h.pd_nomor
  ${where} AND h.pd_status NOT IN (${MANUAL})
  GROUP BY h.pd_nomor, k.kerja_desainer

  UNION ALL

  SELECT h.pd_nomor, IFNULL(d.pd2_desainer, '') AS dk,
         SUM(GREATEST(d.pd2_pd_jml - IFNULL(kk.tot, 0), 0)) AS jml,
         0, 0,
         SUM(GREATEST(d.pd2_pd_jml - IFNULL(kk.tot, 0), 0)) AS belum,
         0, 0, 0, 0, NULL, NULL
  FROM tpermintaan_desain h
  JOIN tpermintaan_desain_detail d ON d.pd2_pd_nomor = h.pd_nomor
  LEFT JOIN (
    SELECT kerja_pd2_id, SUM(kerja_jml) AS tot
    FROM tpermintaan_desain_kerja GROUP BY kerja_pd2_id
  ) kk ON kk.kerja_pd2_id = d.pd2_id
  ${where} AND h.pd_status NOT IN (${MANUAL})
  GROUP BY h.pd_nomor, IFNULL(d.pd2_desainer, '')
  HAVING belum > 0

  UNION ALL

  SELECT h.pd_nomor, IFNULL(d.pd2_desainer, '') AS dk,
         SUM(d.pd2_pd_jml) AS jml, 0, 0, 0,
         SUM(IF(h.pd_status = 'PENDING', d.pd2_pd_jml, 0)),
         SUM(IF(h.pd_status = 'CANCEL', d.pd2_pd_jml, 0)),
         SUM(IF(h.pd_status = 'CANCEL_ALT', d.pd2_pd_jml, 0)),
         0, NULL, NULL
  FROM tpermintaan_desain h
  JOIN tpermintaan_desain_detail d ON d.pd2_pd_nomor = h.pd_nomor
  ${where} AND h.pd_status IN (${MANUAL})
  GROUP BY h.pd_nomor, IFNULL(d.pd2_desainer, '')

    UNION ALL

  -- Sisa ACC sebagian: pindahkan dari Acc ke Cancel
  SELECT h.pd_nomor, b.dk, 0, -SUM(b.batal), 0, 0, 0, SUM(b.batal), 0, 0, NULL, NULL
  FROM tpermintaan_desain h
  JOIN (
    SELECT l.lhk_pd_nomor, l.lhk_pd_userdesain AS dk,
           IF(COUNT(s.lsm_lhk_nomor) = 0,
              IF(MAX(p.pd_status) = 'CLOSE' AND MAX(p.pd_status_klien) = 'ACC',
                 l.lhk_pd_jml, 0),
              GREATEST(l.lhk_pd_jml - SUM(COALESCE(s.lsm_jml, l.lhk_pd_jml)), 0)) AS batal
    FROM tlhk_desain l
    JOIN tpermintaan_desain p ON p.pd_nomor = l.lhk_pd_nomor
    LEFT JOIN tlhk_desain_somap s ON s.lsm_lhk_nomor = l.lhk_nomor
    GROUP BY l.lhk_nomor, l.lhk_pd_nomor, l.lhk_pd_userdesain, l.lhk_pd_jml
  ) b ON b.lhk_pd_nomor = h.pd_nomor
  ${where} AND b.batal > 0
  GROUP BY h.pd_nomor, b.dk
`;

const desainerName = `IF(x.dk = '', '(Belum Ditugaskan)', IFNULL(ud.user_nama, x.dk))`;

// ─────────────────────────────────────────────────────────
// Laporan detail — 1 baris per (PD, desainer)
// ─────────────────────────────────────────────────────────
const getReport = async (filters) => {
  const { where, params } = buildWhere(filters);
  const desainer = filters.desainer || "";
  const allParams = [...params, ...params, ...params, ...params];
  if (desainer) allParams.push(desainer);

  const [rows] = await db.query(
    `SELECT
       h.pd_nomor AS Nomor,
       DATE_FORMAT(h.pd_tanggal, '%Y-%m-%d') AS Tanggal,
       h.pd_nama_project AS NamaProject,
       IFNULL(c.cus_nama, '') AS Customer,
       h.pd_jenis_pekerjaan AS JenisPekerjaan,
       x.dk AS DesainerKode,
       ${desainerName} AS Desainer,
       h.pd_nama_marketing AS MarketingKode,
       IFNULL(um.user_nama, h.pd_nama_marketing) AS Marketing,
       SUM(x.jml) AS Jml,
       SUM(x.acc) AS Acc,
       SUM(x.progress) AS Progress,
       SUM(x.belum) AS Belum,
       SUM(x.pending) AS Pending,
       SUM(x.cancel) AS Cancel,
       SUM(x.cancel_alt) AS CancelAlt,
       SUM(x.cek_saja) AS CekSaja,
       IFNULL(NULLIF(h.pd_status_klien, 'ACC'), h.pd_status) AS Status,  
       h.pd_keterangan AS Keterangan,
       IFNULL((SELECT GROUP_CONCAT(DISTINCT v.so_map_nomor ORDER BY v.so_map_nomor SEPARATOR ', ')
               FROM vlink_desain v WHERE v.pd_nomor = h.pd_nomor), '') AS SoMap,
       IFNULL((SELECT GROUP_CONCAT(DISTINCT v.path_desain ORDER BY v.path_desain SEPARATOR ' | ')
               FROM vlink_desain v
               WHERE v.pd_nomor = h.pd_nomor AND IFNULL(v.path_desain, '') <> ''), '') AS PathDesain,
       GROUP_CONCAT(DISTINCT x.lhk SEPARATOR ', ') AS LhkNomor,
       DATE_FORMAT(MAX(x.tgl_selesai), '%Y-%m-%d %H:%i') AS TglSelesai
     FROM (${linesSql(where)}) x
     JOIN tpermintaan_desain h ON h.pd_nomor = x.pd_nomor
     LEFT JOIN tcustomer c ON c.cus_kode = h.pd_customer
     LEFT JOIN tuser ud ON ud.user_kode = x.dk
     LEFT JOIN tuser um ON um.user_kode = h.pd_nama_marketing
     ${desainer ? "WHERE x.dk = ?" : ""}
     GROUP BY h.pd_nomor, x.dk
     ORDER BY h.pd_tanggal, h.pd_nomor, Desainer`,
    allParams,
  );
  return rows;
};

// ─────────────────────────────────────────────────────────
// Rekap pivot — Desainer x Marketing
// ─────────────────────────────────────────────────────────
const getSummaryByDesainer = async (filters) => {
  const { where, params } = buildWhere(filters);
  const desainer = filters.desainer || "";
  const allParams = [...params, ...params, ...params, ...params];
  if (desainer) allParams.push(desainer);

  const [rows] = await db.query(
    `SELECT
       x.dk AS DesainerKode,
       ${desainerName} AS Desainer,
       h.pd_nama_marketing AS MarketingKode,
       IFNULL(um.user_nama, h.pd_nama_marketing) AS Marketing,
       SUM(x.jml) AS JumlahTot,
       SUM(x.acc) AS Acc,
       SUM(x.progress) AS Progress,
       SUM(x.belum) AS Belum,
       SUM(x.pending) AS Pending,
       SUM(x.cancel) AS Cancel,
       SUM(x.cancel_alt) AS CancelAlt,
       SUM(x.cek_saja) AS CekSaja
     FROM (${linesSql(where)}) x
     JOIN tpermintaan_desain h ON h.pd_nomor = x.pd_nomor
     LEFT JOIN tuser ud ON ud.user_kode = x.dk
     LEFT JOIN tuser um ON um.user_kode = h.pd_nama_marketing
     ${desainer ? "WHERE x.dk = ?" : ""}
     GROUP BY x.dk, h.pd_nama_marketing
     ORDER BY Desainer, Marketing`,
    allParams,
  );
  return rows;
};

module.exports = { getReport, getSummaryByDesainer };
