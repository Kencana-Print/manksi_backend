const db = require("../../config/database");
const {
  BKK_P04_MULAI,
  SQL_NOMINAL_BARIS_PO,
  SQL_SUMBER_FEE,
  SQL_NOMINAL_INSENTIF,
  SQL_SISA_INSENTIF,
  SQL_PUM_PEGANG_ITEM,
} = require("./pengajuanUangMukaService");
const { refreshTahapDariPum } = require("../garmen/tahapMintaService");

// Qty permintaan yang sudah dipenuhi lewat PO (PO bisa memuat beberapa permintaan: pod_mb_nomor):
// PO belum CLOSE = qty PO, PO CLOSE = qty BPB yang dialokasikan FIFO ke baris-baris kode yang sama
const SQL_SEBELUM_PO = (r) => `
  IFNULL((SELECT SUM(x.pod_jumlah) FROM tgarmenpo_dtl x
           WHERE x.pod_nomor = ${r}.pod_nomor AND x.pod_brg_kode = ${r}.pod_brg_kode
             AND x.pod_nourut < ${r}.pod_nourut), 0)`;

// Qty permintaan yang sudah dipenuhi lewat PO (PO bisa memuat beberapa permintaan: pod_mb_nomor):
// PO belum CLOSE = qty PO, PO CLOSE = qty BPB yang dialokasikan FIFO ke baris-baris kode yang sama.
// Suku ketiga: BPB tanpa PO. BPB yang dibuat dari realisasi kasbon (tkasbonitem.bond_bpb_nomor)
// tidak dihitung lagi di sini karena qty-nya sudah masuk sebagai realisasi kasbon.
const SQL_QTY_PO_MB = (d) => `
  (IFNULL((
    SELECT SUM(po_d.pod_jumlah)
    FROM tgarmenpo_hdr po_h
    JOIN tgarmenpo_dtl po_d ON po_d.pod_nomor = po_h.po_nomor
    WHERE po_d.pod_mb_nomor = ${d}.mbd_nomor AND po_d.pod_brg_kode = ${d}.mbd_brg_kode
      AND po_h.po_status NOT LIKE '%CLOSE%'
  ), 0) + IFNULL((
    SELECT SUM(IF(
      po_d.pod_nourut = (SELECT MAX(l.pod_nourut) FROM tgarmenpo_dtl l
                          WHERE l.pod_nomor = po_d.pod_nomor
                            AND l.pod_brg_kode = po_d.pod_brg_kode),
      GREATEST(bp.jml - ${SQL_SEBELUM_PO("po_d")}, 0),
      LEAST(po_d.pod_jumlah, GREATEST(bp.jml - ${SQL_SEBELUM_PO("po_d")}, 0))))
    FROM tgarmenpo_hdr po_h
    JOIN tgarmenpo_dtl po_d ON po_d.pod_nomor = po_h.po_nomor
    JOIN (
      SELECT bp_h.bpb_po_nomor AS po, bp_i.bpbd_brg_kode AS kode,
             SUM(bp_i.bpbd_jumlah) AS jml
      FROM tgarmenbpb_hdr bp_h
      JOIN tgarmenbpb_dtl bp_i ON bp_i.bpbd_nomor = bp_h.bpb_nomor
      GROUP BY bp_h.bpb_po_nomor, bp_i.bpbd_brg_kode
    ) bp ON bp.po = po_d.pod_nomor AND bp.kode = po_d.pod_brg_kode
    WHERE po_d.pod_mb_nomor = ${d}.mbd_nomor AND po_d.pod_brg_kode = ${d}.mbd_brg_kode
      AND po_h.po_status LIKE '%CLOSE%'
  ), 0) + IFNULL((
    SELECT SUM(bl_i.bpbd_jumlah)
    FROM tgarmenbpb_hdr bl_h
    JOIN tgarmenbpb_dtl bl_i ON bl_i.bpbd_nomor = bl_h.bpb_nomor
    WHERE bl_h.bpb_mb_nomor = ${d}.mbd_nomor
      AND IFNULL(bl_h.bpb_po_nomor, '') = ''
      AND bl_i.bpbd_brg_kode = ${d}.mbd_brg_kode
      AND NOT EXISTS (
        SELECT 1 FROM finance.tkasbonitem kb
        WHERE kb.bond_bpb_nomor = bl_h.bpb_nomor
          AND kb.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN'
          AND kb.bond_ref_nomor = ${d}.mbd_nomor
          AND kb.bond_ref_nourut = ${d}.mbd_nourut
          AND kb.bond_verified <> 0)
  ), 0))`;

// PUM masih memegang sumber ini (sedang diajukan, atau direalisasi & di-ACC)
const sqlPumAktif = (sumber, kolomNomor, kolomItem = null) => `
  SELECT 1 FROM tpengajuan_uang_muka_dtl pd
  JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
  WHERE pd.pumd_sumber = '${sumber}' AND pd.pumd_nomor_sumber = ${kolomNomor}
    ${kolomItem ? `AND pd.pumd_item_nourut = ${kolomItem}` : ""}
    AND (ph.pum_status = 'DIAJUKAN'
         OR (ph.pum_status = 'REALISASI' AND pd.pumd_status_acc = 'ACC'))`;

// Item Pengajuan Dana yang sudah dibayar BBK atau BKK: Map "nomor|nourut" -> "nomor BBK/BKK".
// Satu query, tanpa subquery berkorelasi (jurd_ref belum berindeks).
const getRefPgjBbk = async (kecualiBbk = "") => {
  const [rows] = await db.query(
    `SELECT SUBSTRING(jurd_ref, 5) AS k,
            GROUP_CONCAT(DISTINCT jurd_jur_no ORDER BY jurd_jur_no SEPARATOR ', ') AS bbk
     FROM finance.tjurnalitem
     WHERE jurd_trs IN ('BBK', 'BKK') AND jurd_ref LIKE 'PGJ|%' AND jurd_jur_no <> ?
     GROUP BY jurd_ref`,
    [String(kecualiBbk || "")],
  );
  return new Map(rows.map((r) => [r.k, r.bbk]));
};

// Item Pengajuan Dana yang DITAHAN Pengajuan Transfer (baris tidak batal):
// Map "nomor|nourut" -> "nomor PJT". hanyaBelumRealisasi = true untuk status
// "diajukan transfer"; yang sudah direalisasi terbaca lewat getRefPgjBbk
// (jurnal BBK otomatis membawa jurd_ref 'PGJ|...').
const getRefPgjPjt = async (kecualiPjt = "", hanyaBelumRealisasi = false) => {
  const [rows] = await db.query(
    `SELECT ptd_pgj AS k,
            GROUP_CONCAT(DISTINCT ptd_nomor ORDER BY ptd_nomor SEPARATOR ', ') AS pjt
     FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_pgj <> '' AND ptd_batal = '' AND ptd_nomor <> ?
       ${hanyaBelumRealisasi ? "AND ptd_jur_no = ''" : ""}
     GROUP BY ptd_pgj`,
    [String(kecualiPjt || "")],
  );
  return new Map(rows.map((r) => [r.k, r.pjt]));
};

// Semua item yang sudah tidak bebas: dibayar BBK (termasuk realisasi PJT) atau ditahan PJT.
const getRefPgjTerpakai = async (kecualiBbk = "", kecualiPjt = "") => {
  const [bbk, pjt] = await Promise.all([
    getRefPgjBbk(kecualiBbk),
    getRefPgjPjt(kecualiPjt),
  ]);
  for (const [k, v] of pjt) if (!bbk.has(k)) bbk.set(k, v);
  return bbk;
};

// BBK/BKK bertanggal sebelum ini disimpan dengan qty 1 (dipaksa sebelum 17 Des
// 2026) atau qty penuh; jurd_qty-nya tidak bisa dipercaya, jadi dianggap
// membayar seluruh item.
const PGJ_QTY_MULAI = "2026-12-17";

// Qty item Pengajuan Dana yang sudah terbayar lewat BBK/BKK (jurd_qty) dan
// yang diambil Pengajuan Transfer (ptd_pgj_qty). Map "nomor|nourut" ->
// { qty, bbk: [nomor], pjt: [nomor] }.
// - Baris PJT belum realisasi milik kecualiPjt tidak dihitung (milik sendiri).
// - Jurnal BBK hasil realisasi PJT tidak dihitung dari jurnal (qty-nya tidak
//   tercatat), tetapi dari ptd_pgj_qty barisnya.
// - Qty 0 (data lama: ptd_pgj_qty = 0, jurd_qty = 0) = seluruh item terambil.
const getQtyPgjTerbayar = async (
  conn,
  { kecualiBbk = "", kecualiPjt = "" } = {},
) => {
  const q = conn || db;
  const hasil = new Map();
  const ambil = (k) => {
    if (!hasil.has(k)) hasil.set(k, { qty: 0, bbk: [], pjt: [] });
    return hasil.get(k);
  };

  const [pjt] = await q.query(
    `SELECT ptd_pgj AS k, ptd_nomor AS nomor, ptd_jur_no AS jur, ptd_pgj_qty AS qty
     FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_pgj <> '' AND ptd_batal = ''`,
  );
  const jurnalPjt = new Set();
  for (const r of pjt) {
    if (r.jur) jurnalPjt.add(r.jur);
    if (r.nomor === String(kecualiPjt || "") && !r.jur) continue;
    const e = ambil(r.k);
    e.qty += Number(r.qty) > 0 ? Number(r.qty) : Infinity;
    if (!e.pjt.includes(r.nomor)) e.pjt.push(r.nomor);
  }

  const [jur] = await q.query(
    `SELECT SUBSTRING(i.jurd_ref, 5) AS k, i.jurd_jur_no AS jur,
            SUM(i.jurd_qty) AS qty, MAX(j.jur_tanggal < ?) AS lama
     FROM finance.tjurnalitem i
     JOIN finance.tjurnal j ON j.jur_no = i.jurd_jur_no
     WHERE i.jurd_trs IN ('BBK', 'BKK') AND i.jurd_ref LIKE 'PGJ|%'
       AND i.jurd_jur_no <> ?
     GROUP BY i.jurd_ref, i.jurd_jur_no`,
    [PGJ_QTY_MULAI, String(kecualiBbk || "")],
  );
  for (const r of jur) {
    if (jurnalPjt.has(r.jur)) continue;
    const e = ambil(r.k);
    e.qty +=
      Number(r.lama) === 1 || !(Number(r.qty) > 0) ? Infinity : Number(r.qty);
    if (!e.bbk.includes(r.jur)) e.bbk.push(r.jur);
  }
  return hasil;
};

// Kunci disaring regex sebelum di-inline, jadi aman dari injeksi.
const sqlBukanBbk = (peta, nomorExpr, nourutExpr) => {
  const daftar = [...peta.keys()].filter((k) =>
    /^[A-Za-z0-9._-]+\|\d+$/.test(k),
  );
  if (!daftar.length) return "";
  return `AND CONCAT(${nomorExpr}, '|', ${nourutExpr}) NOT IN (${daftar
    .map((k) => `'${k}'`)
    .join(",")})`;
};

// ── OUTSTANDING (browse) ──
const getOutstanding = async ({
  search = "",
  startDate,
  endDate,
  page = 1,
  limit = 25,
  cabang,
  semuaCabang = false,
  tanpaBkkP04 = false,
}) => {
  const searchParam = `%${search}%`;

  const pgjBbk = await getRefPgjTerpakai();
  const kecualiBbk = sqlBukanBbk(pgjBbk, "a.pjh_nomor", "d.pjd_nourut");

  // P01 dan HO- setara Head Office: lihat yang ditujukan ke HO- maupun P01,
  // plus sumber khusus HO (insentif, PO Lain-lain, BKK kas kecil P04).
  // semuaCabang: lihat seluruh cabang + semua sumber (termasuk sumber khusus HO)
  const isHO = semuaCabang || cabang === "HO-" || cabang === "P01";
  const buildCabangClause = (kolom, aliasHO = ["HO-", "P01"]) => {
    if (semuaCabang || !cabang) return "";
    if (isHO) {
      const daftar = aliasHO.map((a) => `'${a}'`).join(", ");
      return ` AND ${kolom} IN (${daftar})`;
    }
    return ` AND ${kolom} = ?`;
  };
  // Data lama menyimpan tujuan pusat sebagai 'HO' (tanpa strip) di mb_mintake
  const cabangClauseGA = buildCabangClause("a.pjh_ke");
  const cabangClauseMB = buildCabangClause("h.mb_mintake", [
    "HO-",
    "HO",
    "P01",
  ]);
  const cabangParams = cabang && !isHO ? [cabang] : [];
  const tglSql = (kolom) =>
    startDate && endDate
      ? `AND ${kolom} >= ? AND ${kolom} < DATE_ADD(?, INTERVAL 1 DAY)`
      : "";
  const sqlPengajuanDana = `
    (
      SELECT
        'PENGAJUAN_DANA' AS Sumber,
        a.pjh_nomor AS Nomor,
        a.pjh_tanggal AS Tanggal,
        a.pjh_keterangan AS Keterangan,
        c.nama AS Pemohon,
        c.bagian AS Bagian,
        c.lokasi AS Cabang,
        IFNULL((
          SELECT SUM(
            (d.pjd_qty - IFNULL((
              SELECT SUM(td.pmd_qty_buyed)
              FROM ga2.tpermintaan_dtl td
              JOIN ga2.tpermintaan_hdr th ON th.pmt_nomor = td.pmd_pmt_nomor
              WHERE th.pmt_pjh_nomor = a.pjh_nomor AND td.pmd_nourut = d.pjd_nourut
                AND td.pmd_verified_buyed <> 0
            ), 0)) * d.pjd_nilai
          )
          FROM ga2.tpengajuan2_dtl d
          WHERE d.pjd_pjh_nomor = a.pjh_nomor AND d.pjd_nama <> ''
            AND d.pjd_closed_manual = 0
            ${kecualiBbk}
            AND (d.pjd_qty - IFNULL((
              SELECT SUM(td.pmd_qty_buyed)
              FROM ga2.tpermintaan_dtl td
              JOIN ga2.tpermintaan_hdr th ON th.pmt_nomor = td.pmd_pmt_nomor
              WHERE th.pmt_pjh_nomor = a.pjh_nomor AND td.pmd_nourut = d.pjd_nourut
                AND td.pmd_verified_buyed <> 0
            ), 0)) > 0
            AND NOT EXISTS (
              SELECT 1 FROM tpengajuan_uang_muka_dtl pd
              JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
              WHERE pd.pumd_sumber = 'PENGAJUAN_DANA' AND pd.pumd_nomor_sumber = a.pjh_nomor
                AND pd.pumd_item_nourut = d.pjd_nourut AND ${SQL_PUM_PEGANG_ITEM}
            )
        ), 0) AS Nominal
      FROM ga2.tpengajuan2_hdr a
      LEFT JOIN ga2.peminta c ON c.nik = a.pjh_nik
      WHERE EXISTS (
        SELECT 1 FROM ga2.tpengajuan2_dtl d
        WHERE d.pjd_pjh_nomor = a.pjh_nomor AND d.pjd_nama <> ''
          AND d.pjd_closed_manual = 0
            ${kecualiBbk}
          AND (d.pjd_qty - IFNULL((
            SELECT SUM(td.pmd_qty_buyed)
            FROM ga2.tpermintaan_dtl td
            JOIN ga2.tpermintaan_hdr th ON th.pmt_nomor = td.pmd_pmt_nomor
            WHERE th.pmt_pjh_nomor = a.pjh_nomor AND td.pmd_nourut = d.pjd_nourut
              AND td.pmd_verified_buyed <> 0
          ), 0)) > 0
          AND NOT EXISTS (
            SELECT 1 FROM tpengajuan_uang_muka_dtl pd
            JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
            WHERE pd.pumd_sumber = 'PENGAJUAN_DANA' AND pd.pumd_nomor_sumber = a.pjh_nomor
              AND pd.pumd_item_nourut = d.pjd_nourut AND ${SQL_PUM_PEGANG_ITEM}
          )
      )
      ${startDate && endDate ? "AND a.pjh_tanggal BETWEEN ? AND ?" : ""}
      AND (a.pjh_nomor LIKE ? OR a.pjh_keterangan LIKE ?)
      ${cabangClauseGA}
    )
  `;

  const sqlPermintaanPembelian = `
    (
      SELECT
        'PERMINTAAN_PEMBELIAN' AS Sumber,
        h.mb_nomor AS Nomor,
        h.mb_tanggal AS Tanggal,
        h.mb_ket AS Keterangan,
        h.user_create AS Pemohon,
        h.mb_bagian AS Bagian,
        h.mb_cab AS Cabang,
        IFNULL((
          SELECT SUM(
            (d.mbd_jumlah - IFNULL((
              SELECT SUM(ki.bond_qty_realisasi)
              FROM finance.tkasbonitem ki
              WHERE ki.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN'
                AND ki.bond_ref_nomor = h.mb_nomor AND ki.bond_ref_nourut = d.mbd_nourut
                AND ki.bond_verified <> 0
            ), 0) - ${SQL_QTY_PO_MB("d")}) * d.mbd_harga
          )
          FROM tgarmenmintabeli_dtl d
          WHERE d.mbd_nomor = h.mb_nomor
            AND d.mbd_closed_manual = 0
            AND (d.mbd_jumlah - IFNULL((
              SELECT SUM(ki.bond_qty_realisasi)
              FROM finance.tkasbonitem ki
              WHERE ki.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN'
                AND ki.bond_ref_nomor = h.mb_nomor AND ki.bond_ref_nourut = d.mbd_nourut
                AND ki.bond_verified <> 0
            ), 0) - IFNULL((
              SELECT SUM(ki2.bond2_qty_realisasi)
              FROM finance.tkasbonitem2 ki2
              WHERE ki2.bond2_link = h.mb_nomor AND ki2.bond2_brg_kode = d.mbd_brg_kode
                AND ki2.bond2_verified <> 0
            ), 0) - ${SQL_QTY_PO_MB("d")}) > IFNULL((
              SELECT SUM(d2.mbd2_jumlah) FROM tgarmenmintabeli_dtl2 d2
              WHERE d2.mbd2_nomor = d.mbd_nomor AND d2.mbd2_brg_kode = d.mbd_brg_kode
            ), 0)
            AND NOT EXISTS (
              SELECT 1 FROM tpengajuan_uang_muka_dtl pd
              JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
              WHERE pd.pumd_sumber = 'PERMINTAAN_PEMBELIAN' AND pd.pumd_nomor_sumber = h.mb_nomor
                AND pd.pumd_item_nourut = d.mbd_nourut AND ${SQL_PUM_PEGANG_ITEM}
            )
        ), 0) AS Nominal
      FROM tgarmenmintabeli_hdr h
      WHERE EXISTS (
        SELECT 1 FROM tgarmenmintabeli_dtl d
        WHERE d.mbd_nomor = h.mb_nomor
          AND d.mbd_closed_manual = 0
          AND (d.mbd_jumlah - IFNULL((
            SELECT SUM(ki.bond_qty_realisasi)
            FROM finance.tkasbonitem ki
            WHERE ki.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN'
              AND ki.bond_ref_nomor = h.mb_nomor AND ki.bond_ref_nourut = d.mbd_nourut
              AND ki.bond_verified <> 0
          ), 0) - IFNULL((
            SELECT SUM(ki2.bond2_qty_realisasi)
            FROM finance.tkasbonitem2 ki2
            WHERE ki2.bond2_link = h.mb_nomor AND ki2.bond2_brg_kode = d.mbd_brg_kode
              AND ki2.bond2_verified <> 0
          ), 0) - ${SQL_QTY_PO_MB("d")}) > IFNULL((
            SELECT SUM(d2.mbd2_jumlah) FROM tgarmenmintabeli_dtl2 d2
            WHERE d2.mbd2_nomor = d.mbd_nomor AND d2.mbd2_brg_kode = d.mbd_brg_kode
          ), 0)
          AND NOT EXISTS (
            SELECT 1 FROM tpengajuan_uang_muka_dtl pd
            JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
            WHERE pd.pumd_sumber = 'PERMINTAAN_PEMBELIAN' AND pd.pumd_nomor_sumber = h.mb_nomor
              AND pd.pumd_item_nourut = d.mbd_nourut AND ${SQL_PUM_PEGANG_ITEM}
          )
      )
      ${startDate && endDate ? "AND h.mb_tanggal BETWEEN ? AND ?" : ""}
      AND (h.mb_nomor LIKE ? OR h.mb_ket LIKE ?)
      ${cabangClauseMB}
    )
  `;

  const sqlInsentif = `
    (
      SELECT
        'INSENTIF' AS Sumber,
        h.fee_nomor AS Nomor,
        h.fee_tanggal AS Tanggal,
        CONCAT('Insentif ', IFNULL(c.Cus_nama, '')) AS Keterangan,
        h.user_create AS Pemohon,
        '' AS Bagian,
        'HO-' AS Cabang,
        ${SQL_SISA_INSENTIF} AS Nominal
      FROM tpengajuan_fee h
      LEFT JOIN tcustomer c ON c.Cus_kode = h.fee_cus_kode
      WHERE h.fee_tgl_realisasi IS NULL
        AND ${SQL_SISA_INSENTIF} > 0.005
        ${tglSql("h.fee_tanggal")}
        AND (h.fee_nomor LIKE ? OR c.Cus_nama LIKE ?)
    )
  `;

  const sqlPoLain = `
    (
      SELECT
        'PO_LAIN_LAIN' AS Sumber,
        h.po_nomor AS Nomor,
        h.po_tanggal AS Tanggal,
        IFNULL(h.po_keterangan, '') AS Keterangan,
        IFNULL(h.user_create, '') AS Pemohon,
        '' AS Bagian,
        'HO-' AS Cabang,
        ROUND(SUM(${SQL_NOMINAL_BARIS_PO}), 2) AS Nominal
      FROM tpo_hdr h
      JOIN tpo_dtl d ON d.pod_po_Nomor = h.po_nomor
      WHERE h.po_jenis = 4
        AND d.pod_bhn_kode <> ''
        AND IFNULL(d.pod_sup_kode, '') <> ''
        AND NOT EXISTS (${sqlPumAktif("PO_LAIN_LAIN", "h.po_nomor", "d.pod_nourut")})
        AND NOT EXISTS (
          SELECT 1 FROM finance.tpengajuan_transfer_dtl t
          WHERE t.ptd_trs = h.po_nomor
            AND t.ptd_sup_kode = d.pod_sup_kode
            AND t.ptd_batal = ''
        )
        AND NOT EXISTS (
          SELECT 1 FROM tvoucher_dtl v
          INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
          WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'POL'
            AND vh.vou_sup_kode = d.pod_sup_kode
        )
        ${tglSql("h.po_tanggal")}
        AND (h.po_nomor LIKE ? OR h.po_keterangan LIKE ?)
      GROUP BY h.po_nomor, h.po_tanggal, h.po_keterangan, h.user_create
    )
  `;

  const sqlBkkP04 = `
    (
      SELECT
        'BKK_P04' AS Sumber,
        h.jur_no AS Nomor,
        h.jur_tanggal AS Tanggal,
        h.jur_keterangan AS Keterangan,
        h.jur_penerima AS Pemohon,
        '' AS Bagian,
        h.jur_cabang AS Cabang,
        IFNULL((
          SELECT SUM(i.jurd_debet) FROM finance.tjurnalitem i
          WHERE i.jurd_jur_no = h.jur_no AND i.jurd_trs = 'BKK'
        ), 0) AS Nominal
      FROM finance.tjurnal h
      WHERE h.jur_tipetransaksi = 'BKK'
        AND h.jur_cabang = 'P04'
        AND h.jur_otomatis = 0
        AND LEFT(h.jur_rek_kode, 5) = 'A-111'
        AND h.jur_tanggal >= '${BKK_P04_MULAI}'
        AND NOT EXISTS (
          SELECT 1 FROM finance.tkasbon k WHERE k.bon_jur_no = h.jur_no
        )
        AND NOT EXISTS (
          SELECT 1 FROM finance.tjurnalitem x
          JOIN finance.trekening r ON r.rek_kode = x.jurd_rek_kode
          WHERE x.jurd_jur_no = h.jur_no AND x.jurd_nourut <> 0
            AND r.rek_parent = h.jur_rek_kode
        )
        AND NOT EXISTS (${sqlPumAktif("BKK_P04", "h.jur_no")})
        ${tglSql("h.jur_tanggal")}
        AND (h.jur_no LIKE ? OR h.jur_keterangan LIKE ?)
    )
  `;

  const dateParams = startDate && endDate ? [startDate, endDate] : [];
  const paramsGaMb = [...dateParams, searchParam, searchParam, ...cabangParams];
  const paramsHeader = [...dateParams, searchParam, searchParam];

  const sumber = [
    { sql: sqlPengajuanDana, params: paramsGaMb },
    { sql: sqlPermintaanPembelian, params: paramsGaMb },
  ];
  if (isHO) {
    sumber.push(
      { sql: sqlInsentif, params: paramsHeader },
      { sql: sqlPoLain, params: paramsHeader },
    );
    // Petty Cash (973) tidak memakai BKK kas kecil P04
    if (!tanpaBkkP04) sumber.push({ sql: sqlBkkP04, params: paramsHeader });
  }
  const unionSql = sumber.map((s) => s.sql).join(" UNION ALL ");
  const baseParams = sumber.flatMap((s) => s.params);

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM (${unionSql}) x`,
    baseParams,
  );
  const offset = (Number(page) - 1) * Number(limit);
  const [rows] = await db.query(
    `SELECT * FROM (${unionSql}) x ORDER BY x.Tanggal DESC, x.Nomor DESC LIMIT ? OFFSET ?`,
    [...baseParams, Number(limit), offset],
  );
  return { items: rows, total: Number(total) };
};

// ── OUTSTANDING DETAIL (per sumber) ──
const getOutstandingDetail = async (sumber, nomorHeader) => {
  if (sumber === "PENGAJUAN_DANA") {
    const pgjBbk = await getRefPgjTerpakai();
    const [rows] = await db.query(
      `SELECT
         a.pjd_nourut AS ItemNourut,
         a.pjd_nama AS Nama,
         a.pjd_spesifikasi AS Spesifikasi,
         a.pjd_satuan AS Satuan,
         a.pjd_qty AS QtyPengajuan,
         a.QtyRealisasi AS QtyRealisasi,
         (a.pjd_qty * a.pjd_nilai) AS RpPengajuan,
         a.RpApproved AS RpApproved,
         a.Deadline AS Deadline,
         a.NameApproved AS NameApproved,
         a.Keterangan AS Keterangan
       FROM ga2.viewpengajuan a
       JOIN ga2.tpengajuan2_dtl pd2 ON pd2.pjd_pjh_nomor = a.pjh_nomor AND pd2.pjd_nourut = a.pjd_nourut
       WHERE a.pjh_nomor = ?
         AND pd2.pjd_closed_manual = 0
          ${sqlBukanBbk(pgjBbk, "a.pjh_nomor", "a.pjd_nourut")}
         AND (a.pjd_qty - IFNULL((
           SELECT SUM(td.pmd_qty_buyed)
           FROM ga2.tpermintaan_dtl td
           JOIN ga2.tpermintaan_hdr th ON th.pmt_nomor = td.pmd_pmt_nomor
           WHERE th.pmt_pjh_nomor = a.pjh_nomor AND td.pmd_nourut = a.pjd_nourut
             AND td.pmd_verified_buyed <> 0
         ), 0)) > 0
         AND NOT EXISTS (
           SELECT 1 FROM tpengajuan_uang_muka_dtl pd
           JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
           WHERE pd.pumd_sumber = 'PENGAJUAN_DANA' AND pd.pumd_nomor_sumber = ?
           AND pd.pumd_item_nourut = a.pjd_nourut AND ${SQL_PUM_PEGANG_ITEM}
         )
       ORDER BY a.pjd_nourut`,
      [nomorHeader, nomorHeader],
    );
    return rows;
  }

  if (sumber === "PERMINTAAN_PEMBELIAN") {
    const [rows] = await db.query(
      `SELECT d.mbd_nourut AS ItemNourut,
              d.mbd_brg_kode AS Kode,
              IF(b.brg_note="", b.brg_nama, CONCAT(b.brg_nama, " - ", b.brg_note)) AS Nama,
              b.brg_satuan AS Satuan, d.mbd_jumlah AS Qty, (d.mbd_jumlah * d.mbd_harga) AS Nominal,
              (IFNULL((
                SELECT SUM(ki.bond_qty_realisasi)
                FROM finance.tkasbonitem ki
                WHERE ki.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN'
                  AND ki.bond_ref_nomor = d.mbd_nomor AND ki.bond_ref_nourut = d.mbd_nourut
                  AND ki.bond_verified <> 0
              ), 0) + IFNULL((
                SELECT SUM(ki2.bond2_qty_realisasi)
                FROM finance.tkasbonitem2 ki2
                WHERE ki2.bond2_link = d.mbd_nomor AND ki2.bond2_brg_kode = d.mbd_brg_kode
                  AND ki2.bond2_verified <> 0
              ), 0) + ${SQL_QTY_PO_MB("d")}) AS QtyRealisasi,
              (IFNULL((
                SELECT SUM(ki.bond_qty_realisasi * ki.bond_nominal_realisasi)
                FROM finance.tkasbonitem ki
                WHERE ki.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN'
                  AND ki.bond_ref_nomor = d.mbd_nomor AND ki.bond_ref_nourut = d.mbd_nourut
                  AND ki.bond_verified <> 0
              ), 0) + IFNULL((
                SELECT SUM(ki2.bond2_nominal_realisasi)
                FROM finance.tkasbonitem2 ki2
                WHERE ki2.bond2_link = d.mbd_nomor AND ki2.bond2_brg_kode = d.mbd_brg_kode
                  AND ki2.bond2_verified <> 0
              ), 0)) AS NominalRealisasi
       FROM tgarmenmintabeli_dtl d
       LEFT JOIN tgarmen_brg b ON b.brg_kode = d.mbd_brg_kode
       WHERE d.mbd_nomor = ?
         AND d.mbd_closed_manual = 0
         AND (d.mbd_jumlah - IFNULL((
           SELECT SUM(ki.bond_qty_realisasi)
           FROM finance.tkasbonitem ki
           WHERE ki.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN'
             AND ki.bond_ref_nomor = d.mbd_nomor AND ki.bond_ref_nourut = d.mbd_nourut
             AND ki.bond_verified <> 0
         ), 0) - IFNULL((
           SELECT SUM(ki2.bond2_qty_realisasi)
           FROM finance.tkasbonitem2 ki2
           WHERE ki2.bond2_link = d.mbd_nomor AND ki2.bond2_brg_kode = d.mbd_brg_kode
             AND ki2.bond2_verified <> 0
         ), 0) - ${SQL_QTY_PO_MB("d")}) > IFNULL((
           SELECT SUM(d2.mbd2_jumlah) FROM tgarmenmintabeli_dtl2 d2
           WHERE d2.mbd2_nomor = d.mbd_nomor AND d2.mbd2_brg_kode = d.mbd_brg_kode
         ), 0)
         AND NOT EXISTS (
           SELECT 1 FROM tpengajuan_uang_muka_dtl pd
           JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
           WHERE pd.pumd_sumber = 'PERMINTAAN_PEMBELIAN' AND pd.pumd_nomor_sumber = ?
             AND pd.pumd_item_nourut = d.mbd_nourut AND ${SQL_PUM_PEGANG_ITEM}
         )
       ORDER BY d.mbd_nourut`,
      [nomorHeader, nomorHeader],
    );
    return rows;
  }

  if (sumber === "INSENTIF") {
    const [rows] = await db.query(
      `SELECT d.feed_inv_nomor AS Invoice, i.INVD_Spk_Nomor AS Kode,
              s.nama AS Nama, '' AS Satuan, i.INVD_Jumlah AS Qty,
              s.hargafee AS Fee, (i.INVD_Jumlah * s.hargafee) AS Nominal
       FROM tpengajuan_fee2 d
       JOIN tinv_dtl i ON i.INVD_inv_nomor = d.feed_inv_nomor
       JOIN ${SQL_SUMBER_FEE} s ON s.nomor = i.INVD_Spk_Nomor
       WHERE d.feed_nomor = ? AND s.hargafee <> 0
       ORDER BY d.feed_inv_nomor, i.INVD_Spk_Nomor`,
      [nomorHeader],
    );
    return rows.map((r, i) => ({ ...r, ItemNourut: i + 1 }));
  }

  if (sumber === "BKK_P04") {
    const [rows] = await db.query(
      `SELECT i.jurd_nourut AS ItemNourut, i.jurd_uraian AS Nama,
              '' AS Satuan, i.jurd_qty AS Qty, i.jurd_debet AS Nominal,
              i.jurd_rek_kode AS Account
       FROM finance.tjurnalitem i
       WHERE i.jurd_jur_no = ? AND i.jurd_trs = 'BKK' AND i.jurd_debet <> 0
       ORDER BY i.jurd_nourut`,
      [nomorHeader],
    );
    return rows;
  }

  if (sumber === "PO_LAIN_LAIN") {
    const [rows] = await db.query(
      `SELECT d.pod_nourut AS ItemNourut, d.pod_bhn_kode AS Kode,
              IF(IFNULL(d.pod_namaext, '') <> '', d.pod_namaext, d.pod_bhn_kode) AS Nama,
              d.pod_bhn_satuan AS Satuan, d.pod_Jumlah AS Qty,
              d.pod_sup_kode AS SupKode, IFNULL(s.sup_nama, '') AS Supplier,
              ROUND(${SQL_NOMINAL_BARIS_PO}, 2) AS Nominal
       FROM tpo_hdr h
       JOIN tpo_dtl d ON d.pod_po_Nomor = h.po_nomor
       LEFT JOIN tsupplier s ON s.sup_kode = d.pod_sup_kode
       WHERE h.po_nomor = ? AND h.po_jenis = 4
         AND d.pod_bhn_kode <> '' AND IFNULL(d.pod_sup_kode, '') <> ''
         AND NOT EXISTS (${sqlPumAktif("PO_LAIN_LAIN", "h.po_nomor", "d.pod_nourut")})
         AND NOT EXISTS (
           SELECT 1 FROM finance.tpengajuan_transfer_dtl t
           WHERE t.ptd_trs = h.po_nomor AND t.ptd_sup_kode = d.pod_sup_kode
             AND t.ptd_batal = ''
         )
         AND NOT EXISTS (
          SELECT 1 FROM tvoucher_dtl v
          INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
          WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'POL'
            AND vh.vou_sup_kode = d.pod_sup_kode
        )
       ORDER BY d.pod_nourut`,
      [nomorHeader],
    );
    return rows;
  }

  throw new Error("Sumber tidak dikenali.");
};

// ── HISTORY (browse) ──
const getHistory = async ({
  startDate,
  endDate,
  cabang,
  jenisPd = false,
  userKode = "",
  semua = true,
}) => {
  let sql = `
    SELECT
      b.bon_nomor        AS Nomor,
      (SELECT ph.pum_nomor FROM tpengajuan_uang_muka_hdr ph
        WHERE ph.pum_bon_nomor = b.bon_nomor LIMIT 1) AS PumNomor,
      DATE_FORMAT(b.bon_tanggal, '%Y-%m-%d') AS Tanggal,
      IF(b.bon_jenis=0,'KAS','BANK') AS Jenis,
      r.rek_nama         AS NamaAccount,
      b.bon_pjh_nomor    AS Pjh,
      b.bon_nota         AS Nota,
      b.bon_penerima     AS Penerima,
      b.bon_nominal      AS Nominal,
      b.bon_jur_no_atm   AS JurNoAtm,
      IF(b.bon_jur_no='', 0,
        IFNULL((SELECT SUM(d.jurd_kredit) FROM finance.tjurnalitem d WHERE d.jurd_jur_no = b.bon_jur_no), 0)
      ) AS Terpakai,
      (IFNULL((SELECT SUM(i.bond_atm_nominal) FROM finance.tkasbonitem i WHERE i.bond_nomor = b.bon_nomor), 0)
       + IFNULL((SELECT SUM(i2.bond2_atm_nominal) FROM finance.tkasbonitem2 i2 WHERE i2.bond2_nomor = b.bon_nomor), 0)
      ) AS TerpakaiAtm,
      (b.bon_nominal - IF(b.bon_jur_no='', 0,
        IFNULL((SELECT SUM(d.jurd_kredit) FROM finance.tjurnalitem d WHERE d.jurd_jur_no = b.bon_jur_no), 0)
      )) AS Sisa,
      b.bon_keterangan   AS Keterangan,
      IF(b.bon_selesai=0,'Belum','Sudah') AS Selesai,
      DATE_FORMAT(b.date_create, '%Y-%m-%d %H:%i:%s') AS TanggalDibuat,
      b.user_create      AS UserDibuat
    FROM finance.tkasbon b
    LEFT JOIN finance.trekening r ON r.rek_kode = b.bon_rek_kode
    WHERE 1=1
      AND ${jenisPd ? "" : "NOT "}EXISTS (
        SELECT 1 FROM tpengajuan_uang_muka_hdr ph
        WHERE ph.pum_bon_nomor = b.bon_nomor AND ph.pum_jenis = 'PD'
        ${jenisPd && !semua ? "AND ph.pum_user_create = ?" : ""})
  `;
  const params = jenisPd && !semua ? [userKode] : [];

  if (startDate && endDate) {
    sql += ` AND b.bon_tanggal BETWEEN ? AND ?`;
    params.push(startDate, endDate);
  }
  if (cabang) {
    sql += ` AND b.bon_cabang = ?`;
    params.push(cabang);
  }
  sql += ` ORDER BY b.bon_tanggal DESC, b.bon_nomor DESC`;

  const [rows] = await db.query(sql, params);

  // BKK sudah memuat seluruh belanja (bagian ATM dipindahkan ke laci lewat
  // BBK transfer), jadi BBK di bon_jur_no_atm tidak dijumlahkan lagi.
  for (const r of rows) {
    delete r.JurNoAtm;
    // Terpakai (BKK) memuat seluruh belanja; bagian ATM dikeluarkan dari item, sisanya Kas
    r.TerpakaiAtm = Number(r.TerpakaiAtm) || 0;
    r.TerpakaiKas =
      Math.round((Number(r.Terpakai) - r.TerpakaiAtm) * 100) / 100;
  }
  return rows;
};

// ── HISTORY DELETE ──
const deleteHistory = async (nomor) => {
  const [[bon]] = await db.query(
    `SELECT bon_selesai, bon_pjh_nomor, bon_transfer_jur_no, bon_konfirmasi_tgl
     FROM finance.tkasbon WHERE bon_nomor = ?`,
    [nomor],
  );
  if (!bon) throw new Error("Data tidak ditemukan.");
  // Penyerahan Dana Belanja (PD) tidak boleh dihapus dari menu Uang Muka;
  // pembatalannya lewat menu Petty Cash.
  const [[pd]] = await db.query(
    `SELECT pum_nomor FROM tpengajuan_uang_muka_hdr
     WHERE pum_bon_nomor = ? AND pum_jenis = 'PD' LIMIT 1`,
    [nomor],
  );
  if (pd)
    throw new Error(
      "Penyerahan Dana Belanja dibatalkan lewat menu Petty Cash.",
    );
  if (Number(bon.bon_selesai) !== 0)
    throw new Error("Sudah ada penyelesaian. Tidak bisa dihapus.");
  if (bon.bon_transfer_jur_no && bon.bon_konfirmasi_tgl)
    throw new Error(
      "Kasbon ini sudah dikonfirmasi diterima. Tidak bisa dihapus; koreksi lewat transfer balik oleh Finance.",
    );

  const conn = await db.getConnection();
  await conn.beginTransaction();
  try {
    if (bon.bon_pjh_nomor) {
      await conn.query(
        `UPDATE ga2.tpermintaan_hdr SET pmt_approval = 0 WHERE pmt_pjh_nomor = ?`,
        [bon.bon_pjh_nomor],
      );
      await conn.query(
        `UPDATE ga2.tpermintaan_dtl SET
           pmd_tanggal_approved = NULL, pmd_user_approved = '',
           pmd_bon = '', pmd_dana_approved = 0,
           pmd_user_reject = '', pmd_tanggal_reject = NULL,
           pmd_kode_reject = 0
         WHERE pmd_bon = ?`,
        [nomor],
      );
    }
    // PUM yang menghasilkan bon ini dibatalkan supaya sumbernya terlepas
    // (BKK P04, Insentif, baris PO Lain-lain muncul lagi di Outstanding)
    const [pumRows] = await conn.query(
      `SELECT pum_nomor FROM tpengajuan_uang_muka_hdr
       WHERE pum_bon_nomor = ? FOR UPDATE`,
      [nomor],
    );
    for (const p of pumRows) {
      await conn.query(
        `UPDATE tpengajuan_fee f
         JOIN tpengajuan_uang_muka_dtl d ON d.pumd_nomor_sumber = f.fee_nomor
         SET f.fee_tgl_realisasi = NULL
         WHERE d.pumd_pum_nomor = ? AND d.pumd_sumber = 'INSENTIF'
           AND d.pumd_status_acc = 'ACC'`,
        [p.pum_nomor],
      );
      await conn.query(
        `UPDATE tpengajuan_uang_muka_hdr SET pum_status = 'BATAL'
         WHERE pum_nomor = ?`,
        [p.pum_nomor],
      );
    }
    // Hapus jurnal transfer laci (BKK + BKM otomatisnya) bila ada.
    if (bon.bon_transfer_jur_no) {
      const t = bon.bon_transfer_jur_no;
      await conn.query(
        `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no IN (
           SELECT jur_no FROM finance.tjurnal
           WHERE jur_no = ? OR (jur_otomatis = 1 AND MID(jur_no,3,18) = ?))`,
        [t, t],
      );
      await conn.query(
        `DELETE FROM finance.tjurnal
         WHERE jur_no = ? OR (jur_otomatis = 1 AND MID(jur_no,3,18) = ?)`,
        [t, t],
      );
    }
    await conn.query(`DELETE FROM finance.tkasbonitem WHERE bond_nomor = ?`, [
      nomor,
    ]);
    await conn.query(`DELETE FROM finance.tkasbon WHERE bon_nomor = ?`, [
      nomor,
    ]);
    // Hitung ulang SETELAH kasbonitem terhapus, kalau tidak label tetap PC
    for (const p of pumRows) await refreshTahapDariPum(conn, p.pum_nomor);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

// Alias wajib: a = ga2.tpengajuan2_hdr, d = ga2.tpengajuan2_dtl.
const SQL_QTY_BUYED_ITEM = `IFNULL((
  SELECT SUM(td.pmd_qty_buyed)
  FROM ga2.tpermintaan_dtl td
  JOIN ga2.tpermintaan_hdr th ON th.pmt_nomor = td.pmd_pmt_nomor
  WHERE th.pmt_pjh_nomor = a.pjh_nomor AND td.pmd_nourut = d.pjd_nourut
    AND td.pmd_verified_buyed <> 0), 0)`;

const SQL_ITEM_BELUM_DIDANAI = `NOT EXISTS (
  SELECT 1 FROM ga2.tpermintaan_dtl td2
  JOIN ga2.tpermintaan_hdr th2 ON th2.pmt_nomor = td2.pmd_pmt_nomor
  WHERE th2.pmt_pjh_nomor = a.pjh_nomor AND td2.pmd_nourut = d.pjd_nourut
    AND (td2.pmd_tanggal_approved IS NOT NULL
         OR td2.pmd_dana_approved > 0
         OR IFNULL(td2.pmd_bon, '') <> ''))`;

// Batas awal tanggal Pengajuan Dana yang boleh dibayar (dipakai BBK dan Pengajuan Transfer).
const PGJ_BBK_MULAI = "2026-11-01";

const SQL_SYARAT_ITEM_BBK = `
      a.pjh_ke IN ('HO-', 'P01')
  AND d.pjd_nama <> '' AND d.pjd_closed_manual = 0
  AND IFNULL(d.pjd_status_finance, '') NOT IN ('CLOSE', 'CANCEL')
  AND ((d.pjd_qty - ${SQL_QTY_BUYED_ITEM}) > 0
       OR (d.pjd_qty = 0 AND ${SQL_QTY_BUYED_ITEM} = 0))
  AND NOT EXISTS (
    SELECT 1 FROM tpengajuan_uang_muka_dtl pd
    JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
    WHERE pd.pumd_sumber = 'PENGAJUAN_DANA' AND pd.pumd_nomor_sumber = a.pjh_nomor
      AND pd.pumd_item_nourut = d.pjd_nourut AND ${SQL_PUM_PEGANG_ITEM})
  AND ${SQL_ITEM_BELUM_DIDANAI}`;

const getItemPengajuanDanaBbk = async ({
  search = "",
  mulai,
  bbkNomor = "",
}) => {
  const kata = `%${String(search || "").trim()}%`;
  const [rows] = await db.query(
    `SELECT a.pjh_nomor AS pjhNomor,
            DATE_FORMAT(a.pjh_tanggal, '%Y-%m-%d') AS tanggal,
            IFNULL(c.nama, a.pjh_user_kode) AS pemohon,
            a.pjh_keterangan AS keterangan,
            d.pjd_nourut AS itemNourut, d.pjd_nama AS nama,
            d.pjd_spesifikasi AS spesifikasi,
            d.pjd_satuan AS satuan, d.pjd_nilai AS harga,
            d.pjd_cc_kode AS ccKode, d.pjd_cc_dcnama AS dcNama,
            (d.pjd_qty - ${SQL_QTY_BUYED_ITEM}) AS qtySisa
     FROM ga2.tpengajuan2_hdr a
     JOIN ga2.tpengajuan2_dtl d ON d.pjd_pjh_nomor = a.pjh_nomor
     LEFT JOIN ga2.peminta c ON c.nik = a.pjh_nik
     WHERE a.pjh_tanggal >= ? AND ${SQL_SYARAT_ITEM_BBK}
       AND (a.pjh_nomor LIKE ? OR d.pjd_nama LIKE ?)
     ORDER BY a.pjh_tanggal DESC, a.pjh_nomor DESC, d.pjd_nourut
     LIMIT 600`,
    [mulai, kata, kata],
  );
  if (!rows.length) return [];

  // Qty yang sudah terbayar BBK/BKK atau diambil PJT dikurangkan dari sisa
  // (nomor BBK sendiri dikecualikan, jadi saat edit item miliknya tetap tampil).
  // Item hilang dari daftar hanya bila sisanya habis.
  const terbayar = await getQtyPgjTerbayar(null, { kecualiBbk: bbkNomor });
  const sisa = [];
  for (const r of rows) {
    const t = terbayar.get(`${r.pjhNomor}|${r.itemNourut}`);
    if (t) {
      const bersih = (Number(r.qtySisa) || 0) - t.qty;
      // Item qty 0 (harga belum diketahui) cukup sekali dibayar.
      if (!(Number(r.qtySisa) > 0) || !(bersih > 0.000001)) continue;
      r.qtySisa = bersih;
    }
    sisa.push(r);
    if (sisa.length >= 200) break;
  }

  // Nama cost center dicari terpisah (hindari join lintas schema/collation).
  const kodeCc = [...new Set(sisa.map((r) => Number(r.ccKode) || 0))].filter(
    Boolean,
  );
  const petaCc = new Map();
  if (kodeCc.length) {
    const [cc] = await db.query(
      `SELECT cc_kode AS kode, cc_nama AS nama
       FROM finance.tcostcenter WHERE cc_kode IN (?)`,
      [kodeCc],
    );
    cc.forEach((x) => petaCc.set(Number(x.kode), x.nama));
  }

  return sisa.map((r) => {
    const qtySisa = Number(r.qtySisa) || 0;
    const harga = Number(r.harga) || 0;
    const ccKode = Number(r.ccKode) || 0;
    return {
      pgj: `${r.pjhNomor}|${r.itemNourut}`,
      pjhNomor: r.pjhNomor,
      tanggal: r.tanggal,
      pemohon: r.pemohon || "",
      keterangan: r.keterangan || "",
      itemNourut: Number(r.itemNourut),
      nama: r.nama,
      spesifikasi: r.spesifikasi || "",
      satuan: r.satuan || "",
      qtySisa,
      harga,
      nominal: Math.round(qtySisa * harga * 100) / 100,
      ccKode,
      ccNama: petaCc.get(ccKode) || "",
      dcNama: ccKode ? r.dcNama || "" : "",
    };
  });
};

const kunciItemPengajuanDanaBbk = async (
  conn,
  items,
  { mulai, bbkNomor = "", pjtNomor = "" },
) => {
  const hasil = new Map();
  const dasar = new Map();
  for (const it of items) {
    const nomor = String(it.nomor).trim();
    const nourut = Number(it.nourut);
    const label = `${nomor} item ${nourut}`;

    const [kunci] = await conn.query(
      `SELECT pjd_nama FROM ga2.tpengajuan2_dtl
       WHERE pjd_pjh_nomor = ? AND pjd_nourut = ? FOR UPDATE`,
      [nomor, nourut],
    );
    if (!kunci.length)
      throw new Error(`Item Pengajuan Dana ${label} tidak ditemukan.`);

    const [ok] = await conn.query(
      `SELECT d.pjd_nama AS nama, d.pjd_satuan AS satuan,
              (d.pjd_qty - ${SQL_QTY_BUYED_ITEM}) AS qtySisa
       FROM ga2.tpengajuan2_hdr a
       JOIN ga2.tpengajuan2_dtl d ON d.pjd_pjh_nomor = a.pjh_nomor
       WHERE a.pjh_nomor = ? AND d.pjd_nourut = ? AND a.pjh_tanggal >= ?
         AND ${SQL_SYARAT_ITEM_BBK}`,
      [nomor, nourut, mulai],
    );
    if (!ok.length)
      throw new Error(
        `Item ${label} tidak lagi memenuhi syarat (sudah dipanggil Petty Cash/Uang Muka, didanai, terpenuhi, ditutup, di luar batas tanggal, atau bukan tujuan pusat).`,
      );

    const [pum] = await conn.query(
      `SELECT 1 FROM tpengajuan_uang_muka_dtl pd
       JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
       WHERE pd.pumd_sumber = 'PENGAJUAN_DANA' AND pd.pumd_nomor_sumber = ?
         AND pd.pumd_item_nourut = ? AND ${SQL_PUM_PEGANG_ITEM}
       LIMIT 1 LOCK IN SHARE MODE`,
      [nomor, nourut],
    );
    if (pum.length)
      throw new Error(`Item ${label} sudah dipanggil ke Petty Cash/Uang Muka.`);

    dasar.set(`${nomor}|${nourut}`, {
      label,
      nama: String(ok[0].nama).trim(),
      satuan: String(ok[0].satuan || "").trim(),
      qtyAwal: Number(ok[0].qtySisa) || 0,
    });
  }

  // Dibaca setelah semua item terkunci supaya dua pembayaran serentak
  // tidak sama-sama lolos. Sisa = qty item - Petty Cash - BBK/BKK - PJT.
  const terbayar = await getQtyPgjTerbayar(conn, {
    kecualiBbk: bbkNomor,
    kecualiPjt: pjtNomor,
  });
  for (const [k, x] of dasar) {
    const t = terbayar.get(k);
    let qtySisa = x.qtyAwal;
    if (t) {
      qtySisa = x.qtyAwal - t.qty;
      // Item qty 0 cukup sekali dibayar; item ber-qty habis bila sisa <= 0.
      if (!(x.qtyAwal > 0) || !(qtySisa > 0.000001)) {
        if (t.bbk.length)
          throw new Error(
            `Item ${x.label} sudah dibayar lewat ${t.bbk.join(", ")}.`,
          );
        throw new Error(
          `Item ${x.label} sudah diajukan di Pengajuan Transfer ${t.pjt.join(", ")}.`,
        );
      }
    }
    hasil.set(k, { nama: x.nama, satuan: x.satuan, qtySisa });
  }
  return hasil;
};

// ── Insentif yang dibayar langsung lewat BBK ──────────────────────────
// Syarat sama dengan Outstanding: belum direalisasi dan tidak dipegang PUM aktif.
// Satu dokumen insentif = satu baris BBK (jurd_ref = 'INS|<fee_nomor>').
// Penanda terbayar = tpengajuan_fee.fee_tgl_realisasi (sama dengan jalur Uang Muka).

// Nomor insentif yang sudah tercatat di jurnal BBK tertentu.
const getInsentifBbkTerpakai = async (conn, nomorBbk) => {
  const [rows] = await conn.query(
    `SELECT SUBSTRING(jurd_ref, 5) AS nomor
     FROM finance.tjurnalitem
     WHERE jurd_jur_no = ? AND jurd_ref LIKE 'INS|%'`,
    [String(nomorBbk || "")],
  );
  return rows.map((r) => r.nomor);
};

const getInsentifBbk = async ({ search = "", bbkNomor = "" }) => {
  const kata = `%${String(search || "").trim()}%`;
  // Saat edit, insentif milik BBK ini sendiri tetap boleh dipilih lagi.
  const milikSendiri = bbkNomor
    ? await getInsentifBbkTerpakai(db, bbkNomor)
    : [];
  const [rows] = await db.query(
    `SELECT h.fee_nomor AS nomor,
            DATE_FORMAT(h.fee_tanggal, '%Y-%m-%d') AS tanggal,
            IFNULL(c.Cus_nama, '') AS customer,
            h.user_create AS pemohon,
            ${SQL_NOMINAL_INSENTIF} AS nominal
     FROM tpengajuan_fee h
     LEFT JOIN tcustomer c ON c.Cus_kode = h.fee_cus_kode
     WHERE ((h.fee_tgl_realisasi IS NULL
             AND NOT EXISTS (${sqlPumAktif("INSENTIF", "h.fee_nomor")}))
            OR h.fee_nomor IN (?))
       AND (h.fee_nomor LIKE ? OR c.Cus_nama LIKE ?)
     HAVING nominal > 0
     ORDER BY h.fee_tanggal DESC, h.fee_nomor DESC
     LIMIT 200`,
    [milikSendiri.concat(["-"]), kata, kata],
  );
  return rows.map((r) => ({ ...r, nominal: Number(r.nominal) }));
};

// Dipanggil di dalam transaksi BBK. Mengunci baris insentif, memvalidasi, lalu
// mengembalikan data dari server (nominal, nama customer, rekening); klien tidak dipercaya.
const kunciInsentifBbk = async (conn, nomorList, { bbkNomor = "" }) => {
  const milikSendiri = new Set(
    bbkNomor ? await getInsentifBbkTerpakai(conn, bbkNomor) : [],
  );
  const hasil = new Map();
  for (const asli of nomorList) {
    const nomor = String(asli).trim();
    const [[fee]] = await conn.query(
      `SELECT fee_tgl_realisasi FROM tpengajuan_fee WHERE fee_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!fee) throw new Error(`Pengajuan insentif ${nomor} tidak ditemukan.`);
    if (fee.fee_tgl_realisasi && !milikSendiri.has(nomor))
      throw new Error(
        `Insentif ${nomor} sudah direalisasi (Uang Muka atau BBK lain).`,
      );
    const [pum] = await conn.query(
      `SELECT 1 AS x FROM tpengajuan_fee h
       WHERE h.fee_nomor = ? AND EXISTS (${sqlPumAktif("INSENTIF", "h.fee_nomor")})`,
      [nomor],
    );
    if (pum.length)
      throw new Error(
        `Insentif ${nomor} sudah ada di pengajuan Petty Cash/Uang Muka.`,
      );
    const [[d]] = await conn.query(
      `SELECT ${SQL_NOMINAL_INSENTIF} AS nominal,
              IFNULL(c.Cus_nama, '') AS customer,
              IFNULL(h.fee_bank, '') AS bank,
              IFNULL(h.fee_rekening, '') AS rekening,
              IFNULL(h.fee_atasnama, '') AS atasnama
       FROM tpengajuan_fee h
       LEFT JOIN tcustomer c ON c.Cus_kode = h.fee_cus_kode
       WHERE h.fee_nomor = ?`,
      [nomor],
    );
    const nominal = Number(d.nominal) || 0;
    if (nominal <= 0)
      throw new Error(`Insentif ${nomor} tidak punya nominal fee.`);
    hasil.set(nomor, {
      nominal,
      customer: d.customer,
      bank: d.bank,
      rekening: d.rekening,
      atasnama: d.atasnama,
    });
  }
  return hasil;
};

// Kosongkan penanda realisasi untuk daftar nomor insentif.
const lepasInsentif = async (conn, nomorList) => {
  if (!nomorList.length) return;
  await conn.query(
    `UPDATE tpengajuan_fee SET fee_tgl_realisasi = NULL WHERE fee_nomor IN (?)`,
    [nomorList],
  );
};

// Untuk hapus BBK: panggil SEBELUM jurnal itu dihapus (daftar dibaca dari jurd_ref).
const lepasInsentifBbk = async (conn, nomorBbk) => {
  if (!nomorBbk) return;
  await lepasInsentif(conn, await getInsentifBbkTerpakai(conn, nomorBbk));
};

const tandaiInsentifBbk = async (conn, nomorList, tanggal) => {
  for (const nomor of nomorList) {
    const [upd] = await conn.query(
      `UPDATE tpengajuan_fee SET fee_tgl_realisasi = ?
       WHERE fee_nomor = ? AND fee_tgl_realisasi IS NULL`,
      [tanggal, nomor],
    );
    if (upd.affectedRows === 0)
      throw new Error(`Insentif ${nomor} sudah direalisasi pengguna lain.`);
  }
};

module.exports = {
  getOutstanding,
  getOutstandingDetail,
  getHistory,
  deleteHistory,
  getItemPengajuanDanaBbk,
  getInsentifBbk,
  kunciInsentifBbk,
  getInsentifBbkTerpakai,
  lepasInsentif,
  lepasInsentifBbk,
  tandaiInsentifBbk,
  kunciItemPengajuanDanaBbk,
  SQL_SYARAT_ITEM_BBK,
  PGJ_BBK_MULAI,
  getRefPgjBbk,
  getRefPgjPjt,
  getRefPgjTerpakai,
};
