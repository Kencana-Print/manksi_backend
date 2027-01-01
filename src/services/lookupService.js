const db = require("../config/database");
const { sqlTanpaInduk } = require("./postingGuardService");
const { filterTipe } = require("./master/bahanService");
const {
  kondisiSpanduk,
  bolehLihatSemua,
} = require("./master/garmenBrgService");
const { bolehLihatRekening } = require("./master/supplierService");
const { divisiJenisOrder } = require("./master/jenisOrderService");

const searchSpk = async (
  keyword,
  page = 1,
  limit = 50,
  filterMode = "all",
  options = {},
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let baseQuery,
    whereSearch = "";

  const cusKode = options?.cusKode || "";
  const perushKode = options?.perushKode || "";
  const divisi = options?.divisi || "";

  if (filterMode === "spk-ppic") {
    baseQuery = `
      FROM tspk
      WHERE spk_aktif = 'Y'
        AND spk_cmo <> ''
        AND spk_jumlah <> spk_jumlah_kirim
    `;

    if (divisi) {
      baseQuery += ` AND FIND_IN_SET(spk_divisi, ?)`;
      params.push(String(divisi));
    }
    if (keyword) {
      whereSearch = ` AND (spk_nomor LIKE ? OR spk_nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "so") {
    baseQuery = `
      FROM (
        SELECT so_nomor AS Nomor, so_nama AS Nama, so_tanggal AS Tanggal,
               so_jumlah AS Jumlah, so_ukuran AS Ukuran, so_kain AS Kain,
               so_finishing AS Finishing, so_divisi AS Divisi,
               so_cmo AS CMO, so_aktif AS Aktif
        FROM tsalesorder
        UNION ALL
        SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_tanggal AS Tanggal,
               spk_jumlah AS Jumlah, spk_ukuran AS Ukuran, spk_kain AS Kain,
               spk_finishing AS Finishing, spk_divisi AS Divisi,
               spk_cmo AS CMO, spk_aktif AS Aktif
        FROM tspk
        WHERE spk_is_so = 1
        UNION ALL
        SELECT mspk_nomor, mspk_nama, mspk_tanggal,
               mspk_jumlah, mspk_ukuran, mspk_kain, mspk_finishing,
               mspk_divisi, mspk_cmo, 'Y'
        FROM tmemospk
      ) a
      WHERE Aktif = 'Y' AND CMO <> ''
    `;
    if (divisi) {
      baseQuery += ` AND FIND_IN_SET(Divisi, ?)`;
      params.push(String(divisi));
    }
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "so-map") {
    // Lookup SO/MAP untuk ACC PD Permintaan Desain (link di level LHK):
    // aktif saja (tanpa syarat CMO); satu SO/MAP boleh dipakai banyak LHK.
    baseQuery = `
      FROM (
        SELECT so_nomor AS Nomor, so_nama AS Nama, so_nama2 AS Nama2,
               so_tanggal AS Tanggal, so_jumlah AS Jumlah, so_ukuran AS Ukuran,
               so_divisi AS Divisi, so_aktif AS Aktif, so_cab AS Cab
        FROM tsalesorder
        UNION ALL
        SELECT spk_nomor, spk_nama, spk_nama2,
               spk_tanggal, spk_jumlah, spk_ukuran,
               spk_divisi, spk_aktif, spk_cab
        FROM tspk
        WHERE spk_is_so = 1
        UNION ALL
        SELECT mspk_nomor, mspk_nama, mspk_nama2,
               mspk_tanggal, mspk_jumlah, mspk_ukuran,
               mspk_divisi, mspk_aktif, mspk_cab
        FROM tmemospk
      ) a
      WHERE Aktif = 'Y'
    `;
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ? OR Nama2 LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "mutasi" || filterMode === "pralhk") {
    // STBJ Garmen: hanya SPK (tspk), bukan MAP/memo SPK. Aktif dan sudah
    // ber-CMO, selaras dengan F1 Delphi dan syarat getSpkDetail di
    // stbjFormService. Divisi dikirim dari form (3,4,6).
    baseQuery = `
    FROM (
      SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_tanggal AS Tanggal,
             spk_jumlah AS Jumlah, spk_ukuran AS Ukuran, spk_kain AS Kain,
             spk_finishing AS Finishing, spk_divisi AS Divisi,
             spk_cmo AS CMO, spk_aktif AS Aktif
      FROM tspk
      WHERE spk_aktif = 'Y'
    ) a
    WHERE Aktif = 'Y' AND CMO <> ''
  `;
    if (divisi) {
      baseQuery += ` AND FIND_IN_SET(Divisi, ?)`;
      params.push(String(divisi));
    }
    // Pra-LHK Sewing (mobile): P04 hanya SPK yang ada di Planning SPK PPIC
    // (belum close, divisi SEWING) dengan periode beririsan minggu berjalan
    // (Senin-Minggu). P01 tidak punya planning PPIC, jadi tidak difilter.
    if (filterMode === "pralhk" && options?.cab === "P04") {
      baseQuery += ` AND EXISTS (
        SELECT 1
        FROM tplan_ppic_dtl2 d
        INNER JOIN tplan_ppic_hdr h ON h.pl_nomor = d.plan_pl_nomor
        WHERE h.pl_close = 'N'
          AND h.pl_cab = ?
          AND d.plan_spk = a.Nomor
          AND d.plan_divisi = 'SEWING'
          AND d.plan_qty_jadwal <> 0
          AND h.pl_tgl1 <= DATE_ADD(DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY), INTERVAL 6 DAY)
          AND h.pl_tgl2 >= DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY)
      )`;
      params.push(options.cab);
    }
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "spk-bahan") {
    // Permintaan Bahan Spanduk: SPK divisi 1 yang memakai bahan terpilih
    // (tspk.spk_bhn_kode), ditambah MAP divisi 1. MAP tidak punya bahan,
    // jadi tidak bisa difilter dan tetap tampil (qty MAP diisi manual).
    // Filter bahan hanya dikirim frontend saat Keterangan = BARU
    // Divisi SPK mengikuti cabang peminta: 1 (Spanduk, default) atau 5 (MMT, peminta P05).
    // SPK MMT tidak punya bahan SPK, jadi filter bahan hanya berlaku untuk divisi 1.
    const divisiSpk = Number(divisi) === 5 ? 5 : 1;
    const bahanFilter =
      divisiSpk === 1 ? String(options?.bahan || "").trim() : "";
    baseQuery = `
      FROM (
        SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_nama2 AS Nama2,
               DATE_FORMAT(spk_tanggal, '%Y-%m-%d') AS Tanggal,
               spk_jumlah AS Jumlah, spk_ukuran AS Ukuran,
               'SPK' AS Jenis
        FROM tspk
        WHERE spk_aktif = 'Y' AND spk_cmo <> '' AND spk_divisi = ${divisiSpk}
          ${bahanFilter ? "AND spk_bhn_kode = ?" : ""}
        UNION ALL
        SELECT mspk_nomor, mspk_nama, mspk_nama2,
               DATE_FORMAT(mspk_tanggal, '%Y-%m-%d'),
               mspk_jumlah, mspk_ukuran,
               'MAP'
        FROM tmemospk
        WHERE mspk_aktif = 'Y' AND mspk_cmo <> '' AND mspk_divisi = ${divisiSpk}
      ) a
      WHERE 1=1
    `;
    if (bahanFilter) params.push(bahanFilter);
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ? OR Nama2 LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "stbj-spanduk") {
    // STBJ Spanduk P02: hanya SPK (bukan MAP/memo), divisi 1, aktif,
    // dan sudah ber-CMO (selaras dengan syarat getSpkDetail di stbjFormService)
    baseQuery = `
      FROM tspk
      WHERE spk_aktif = 'Y'
        AND spk_cmo <> ''
        AND spk_divisi = 1
    `;
    if (keyword) {
      whereSearch = ` AND (spk_nomor LIKE ? OR spk_nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "lhk-design") {
    // LHK Design (Proof): SPK dan MAP, divisi 1, aktif, sudah ber-CMO.
    // Jenis dikirim supaya SPK/MAP bisa dibedakan di modal.
    baseQuery = `
    FROM (
      SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_nama2 AS Nama2,
             DATE_FORMAT(spk_tanggal, '%Y-%m-%d') AS Tanggal,
             spk_jumlah AS Jumlah, spk_ukuran AS Ukuran,
             spk_divisi AS Divisi, spk_cmo AS CMO, spk_aktif AS Aktif,
             'SPK' AS Jenis
      FROM tspk
      UNION ALL
      SELECT mspk_nomor, mspk_nama, mspk_nama2,
             DATE_FORMAT(mspk_tanggal, '%Y-%m-%d'),
             mspk_jumlah, mspk_ukuran,
             mspk_divisi, mspk_cmo, 'Y',
             'MAP'
      FROM tmemospk
    ) a
    WHERE Aktif = 'Y' AND CMO <> '' AND Divisi = 1
  `;
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "lhk-hapus-plankan") {
    // LHK Hapus Plankan: semua SPK (termasuk turunan MAP) dan MAP yang sudah
    // di-LHK Design. SPK yang sudah di-repeat SPK aktif ber-CMO yang lebih
    // baru dan MAP yang sudah direvisi disembunyikan. Yang sudah ber-HP tetap
    // tampil (satu nomor boleh punya lebih dari satu LHK HP, revisi memo)
    // dengan Jml_Lhk = jumlah LHK HP yang memuat nomor itu.
    // Himpunan pengecualian dihitung sekali (derived table), bukan per baris.
    baseQuery = `
    FROM (
      SELECT s.spk_nomor AS Nomor, s.spk_nama AS Nama, s.spk_nama2 AS Nama2,
             DATE_FORMAT(s.spk_tanggal, '%Y-%m-%d') AS Tanggal,
             s.spk_jumlah AS Jumlah, s.spk_ukuran AS Ukuran,
             s.spk_divisi AS Divisi, s.spk_cmo AS CMO, s.spk_aktif AS Aktif,
             'SPK' AS Jenis, IFNULL(h.jml, 0) AS Jml_Lhk
      FROM tspk s
      LEFT JOIN (
        SELECT DISTINCT spk_repeat AS ref
        FROM tspk
        WHERE spk_aktif = 'Y' AND spk_cmo <> ''
          AND spk_repeat <> '' AND spk_repeat <> spk_nomor
          AND IFNULL(spk_so_ref, '') <> spk_repeat
      ) r1 ON r1.ref = s.spk_nomor
      LEFT JOIN (
        SELECT DISTINCT spk_repeat AS ref
        FROM tspk
        WHERE spk_aktif = 'Y' AND spk_cmo <> ''
          AND spk_repeat <> '' AND spk_repeat <> spk_nomor
          AND IFNULL(spk_so_ref, '') <> spk_repeat
      ) r2 ON r2.ref = s.spk_so_ref
      LEFT JOIN (
        SELECT lhpd_spk_nomor AS nomor,
               COUNT(DISTINCT lhpd_lhp_nomor) AS jml
        FROM tlhk_hapusplangkan_dtl
        GROUP BY lhpd_spk_nomor
      ) h ON h.nomor = s.spk_nomor
      WHERE s.spk_aktif = 'Y' AND s.spk_cmo <> '' AND s.spk_divisi = 1
        AND r1.ref IS NULL AND r2.ref IS NULL
      UNION ALL
      SELECT m.mspk_nomor, m.mspk_nama, m.mspk_nama2,
             DATE_FORMAT(m.mspk_tanggal, '%Y-%m-%d'),
             m.mspk_jumlah, m.mspk_ukuran,
             m.mspk_divisi, m.mspk_cmo, 'Y', 'MAP', IFNULL(h2.jml, 0)
      FROM tmemospk m
      LEFT JOIN (
        SELECT DISTINCT mspk_referensi AS ref
        FROM tmemospk
        WHERE mspk_cmo <> '' AND mspk_referensi <> ''
          AND mspk_referensi <> mspk_nomor
      ) rm ON rm.ref = m.mspk_nomor
      LEFT JOIN (
        SELECT lhpd_spk_nomor AS nomor,
               COUNT(DISTINCT lhpd_lhp_nomor) AS jml
        FROM tlhk_hapusplangkan_dtl
        GROUP BY lhpd_spk_nomor
      ) h2 ON h2.nomor = m.mspk_nomor
      WHERE m.mspk_cmo <> '' AND m.mspk_divisi = 1
        AND rm.ref IS NULL
        AND EXISTS (SELECT 1 FROM tlhkdesign d WHERE d.ld_spk = m.mspk_nomor)
    ) a
    WHERE Aktif = 'Y' AND CMO <> '' AND Divisi = 1
  `;
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "lhk-afdruk") {
    baseQuery = `
  FROM (
    SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_nama2 AS Nama2,
           DATE_FORMAT(spk_tanggal, '%Y-%m-%d') AS Tanggal,
           spk_jumlah AS Jumlah, spk_ukuran AS Ukuran,
           spk_divisi AS Divisi, spk_cmo AS CMO, spk_aktif AS Aktif, 'SPK' AS Jenis,
           IFNULL(af.jml, 0) AS Jml_Lhk
    FROM tspk
    LEFT JOIN (
      SELECT lad_spk_nomor AS nomor, COUNT(DISTINCT lad_lah_nomor) AS jml
      FROM tlhk_afdruk_dtl
      GROUP BY lad_spk_nomor
    ) af ON af.nomor = spk_nomor
    WHERE (IFNULL(spk_repeat, '') <> '' OR IFNULL(spk_memo, '') = '')
    UNION ALL
    SELECT mspk_nomor, mspk_nama, mspk_nama2, DATE_FORMAT(mspk_tanggal, '%Y-%m-%d'),
           mspk_jumlah, mspk_ukuran, mspk_divisi, mspk_cmo, 'Y', 'MAP',
           IFNULL(am.jml, 0)
    FROM tmemospk
    LEFT JOIN (
      SELECT lad_spk_nomor AS nomor, COUNT(DISTINCT lad_lah_nomor) AS jml
      FROM tlhk_afdruk_dtl
      GROUP BY lad_spk_nomor
    ) am ON am.nomor = mspk_nomor
    WHERE EXISTS (SELECT 1 FROM tlhkdesign d WHERE d.ld_spk = mspk_nomor)
  ) a
  WHERE Aktif = 'Y' AND CMO <> '' AND Divisi = 1
`;
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "spk-map") {
    baseQuery = `
    FROM (
      SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_tanggal AS Tanggal,
             spk_jumlah AS Jumlah, spk_ukuran AS Ukuran, spk_kain AS Kain,
             spk_finishing AS Finishing, spk_divisi AS Divisi,
             spk_cmo AS CMO, spk_aktif AS Aktif
      FROM tspk
      UNION ALL
      SELECT mspk_nomor, mspk_nama, mspk_tanggal,
             mspk_jumlah, mspk_ukuran, mspk_kain, mspk_finishing,
             mspk_divisi, mspk_cmo, 'Y'
      FROM tmemospk
    ) a
    WHERE Aktif = 'Y' AND CMO <> ''
  `;
    if (divisi) {
      baseQuery += ` AND FIND_IN_SET(Divisi, ?)`;
      params.push(String(divisi));
    }
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "po-external") {
    // Replika persis F1 edtNomorSPK di ufrmPOexternal.pas:
    // spk_cmo<>"" and spk_close=0 and spk_divisi in (3,4,6) and spk_aktif="Y"
    // ⚠️ ASUMSI kolom spk_close ada di tspk — tolong konfirmasi via
    // SHOW COLUMNS FROM tspk kalau beda.
    baseQuery = `
      FROM tspk
      WHERE spk_aktif = 'Y'
        AND spk_cmo <> ''
        AND spk_close = 0
        AND spk_divisi IN (3,4,6)
    `;
    if (keyword) {
      whereSearch = ` AND (spk_nomor LIKE ? OR spk_nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "sj") {
    baseQuery = `
    FROM (
      SELECT so_nomor AS spk_nomor, so_nama AS spk_nama, so_nama2 AS spk_nama2,
             so_tanggal AS spk_tanggal, so_jumlah AS spk_jumlah,
             so_ukuran AS spk_ukuran, so_kain AS spk_kain,
             so_finishing AS spk_finishing, so_divisi AS spk_divisi,
             so_cmo AS spk_cmo, so_aktif AS spk_aktif,
             so_cus_kode AS spk_cus_kode, so_perush_kode AS spk_perush_kode
      FROM tsalesorder
      UNION ALL
      SELECT spk_nomor, spk_nama, spk_nama2, spk_tanggal, spk_jumlah,
             spk_ukuran, spk_kain, spk_finishing, spk_divisi,
             spk_cmo, spk_aktif, spk_cus_kode, spk_perush_kode
      FROM tspk
      WHERE spk_is_so = 1
    ) spk
    WHERE spk_aktif = 'Y'
      AND spk_cmo <> ''
  `;
    if (cusKode) {
      baseQuery += ` AND spk_cus_kode = ?`;
      params.push(cusKode);
    }
    if (perushKode) {
      baseQuery += ` AND spk_perush_kode = ?`;
      params.push(perushKode);
    }
    if (divisi) {
      baseQuery += ` AND FIND_IN_SET(spk_divisi, ?)`;
      params.push(String(divisi));
    }
    if (keyword) {
      whereSearch = ` AND (spk_nomor LIKE ? OR spk_nama LIKE ? OR spk_nama2 LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }
  } else if (filterMode === "permintaan-driver") {
    baseQuery = `
      FROM (
        SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_nama2 AS Nama2,
               DATE_FORMAT(spk_tanggal, '%Y-%m-%d') AS Tanggal,
               spk_jumlah AS Jumlah, spk_ukuran AS Ukuran,
               spk_divisi AS Divisi, 'SPK' AS Tipe
        FROM tspk
        WHERE spk_aktif = 'Y' AND spk_close = 0
        UNION ALL
        SELECT mspk_nomor AS Nomor, mspk_nama AS Nama, mspk_nama2 AS Nama2,
               DATE_FORMAT(mspk_tanggal, '%Y-%m-%d') AS Tanggal,
               mspk_jumlah AS Jumlah, mspk_ukuran AS Ukuran,
               mspk_divisi AS Divisi, 'MEMO' AS Tipe
        FROM tmemospk
        WHERE mspk_aktif = 'Y' AND mspk_close = 'N'
        UNION ALL
        SELECT so_nomor AS Nomor, so_nama AS Nama, so_nama2 AS Nama2,
               DATE_FORMAT(so_tanggal, '%Y-%m-%d') AS Tanggal,
               so_jumlah AS Jumlah, so_ukuran AS Ukuran,
               so_divisi AS Divisi, 'SO' AS Tipe
        FROM tsalesorder
        WHERE so_aktif = 'Y' AND so_close = 0
      ) a
      WHERE 1=1
    `;
    if (divisi) {
      baseQuery += ` AND FIND_IN_SET(Divisi, ?)`;
      params.push(String(divisi));
    }
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ? OR Nama2 LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }
  } else {
    baseQuery = `
      FROM (
        SELECT so_nomor AS Nomor, so_nama AS Nama, so_tanggal AS Tanggal,
               so_jumlah AS Jumlah, so_ukuran AS Ukuran, so_kain AS Kain,
               so_finishing AS Finishing, so_divisi AS Divisi, so_cmo AS CMO, so_aktif AS Aktif
        FROM tsalesorder
        UNION ALL
        SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_tanggal AS Tanggal,
               spk_jumlah AS Jumlah, spk_ukuran AS Ukuran, spk_kain AS Kain,
               spk_finishing AS Finishing, spk_divisi AS Divisi, spk_cmo AS CMO, spk_aktif AS Aktif
        FROM tspk
        UNION ALL
        SELECT mspk_nomor, mspk_nama, mspk_tanggal,
               mspk_jumlah, mspk_ukuran, mspk_kain, mspk_finishing, mspk_divisi, mspk_cmo, 'Y'
        FROM tmemospk
      ) a
      WHERE Aktif = 'Y' AND CMO <> ''
    `;
    if (divisi) {
      baseQuery += ` AND FIND_IN_SET(Divisi, ?)`;
      params.push(String(divisi));
    }
    if (keyword) {
      whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total ${baseQuery} ${whereSearch}`,
    params,
  );
  const total = countResult[0].total;

  const kolomSpk = ["spk-ppic", "sj", "po-external", "stbj-spanduk"].includes(
    filterMode,
  );

  const selectClause = kolomSpk
    ? `SELECT spk_nomor AS Nomor, spk_nama AS Nama,
              spk_nama2 AS Nama2,
              DATE_FORMAT(spk_tanggal, '%Y-%m-%d') AS Tanggal,
              spk_jumlah AS Jumlah, spk_ukuran AS Ukuran,
              spk_kain AS Kain, spk_finishing AS Finishing,
              spk_divisi AS Divisi, spk_cmo AS CMO`
    : `SELECT *`;

  const orderByCol = kolomSpk ? "spk_tanggal" : "Tanggal";

  const dataQuery = `
    ${selectClause} ${baseQuery} ${whereSearch}
    ORDER BY ${orderByCol} DESC
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);

  const [rows] = await db.query(dataQuery, params);
  return { items: rows, total };
};

const searchSpkProduksi = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const pageNum = Number(page);
  const offset = (pageNum - 1) * limitNum;
  let params = [];

  const baseQuery = `
    FROM (
      SELECT 
        spk_nomor AS Nomor, spk_nama AS Nama,
        DATE_FORMAT(spk_tanggal, '%d-%m-%Y') AS Tanggal,
        spk_jumlah AS Jumlah, spk_ukuran AS Ukuran, spk_kain AS Kain,
        spk_finishing AS Finishing, spk_aktif AS Aktif
      FROM tspk
      UNION ALL
      SELECT 
        mspk_nomor AS Nomor, mspk_nama AS Nama,
        DATE_FORMAT(mspk_tanggal, '%d-%m-%Y') AS Tanggal,
        mspk_jumlah AS Jumlah, mspk_ukuran AS Ukuran, mspk_kain AS Kain,
        mspk_finishing AS Finishing, "Y" AS Aktif
      FROM tmemospk
    ) a
    WHERE Aktif = 'Y'
  `;

  let whereSearch = "";
  if (keyword && keyword.trim() !== "") {
    whereSearch = ` AND (Nomor LIKE ? OR Nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total ${baseQuery} ${whereSearch}`,
    params,
  );
  const total = countResult[0].total;

  const dataParams = [...params, limitNum, offset];
  const [rows] = await db.query(
    `SELECT * ${baseQuery} ${whereSearch} ORDER BY Nama ASC LIMIT ? OFFSET ?`,
    dataParams,
  );

  return { items: rows, total, page: pageNum, limit: limitNum };
};

const searchBahan = async (
  keyword,
  isBordir,
  mode,
  page = 1,
  limit = 50,
  cabang,
  tipe,
) => {
  const limitNum = Number(limit);
  const pageNum = Number(page);
  const offset = (pageNum - 1) * limitNum;
  const isBordirFlag =
    isBordir === true || isBordir === "true" || isBordir === "1";

  // tipe=SPANDUK dari form (PO Spanduk, Permintaan Pembelian Bahan Spanduk):
  // bahan SB selalu tampil, tidak dikunci cabang login (P04/P05 juga boleh).
  // Tanpa tipe, bahan tetap dibatasi sesuai cabang login.
  const batasCabang =
    tipe === "SPANDUK"
      ? " AND LEFT(b.bhn_kode, 2) = 'SB'"
      : filterTipe(cabang, "b.bhn_kode");

  let whereClause = `WHERE b.bhn_aktif = 0${batasCabang}`;
  const params = [];

  if (mode === "komponen") {
    whereClause += ` AND b.bhn_jb_kode = 'LL'`;
  }
  if (isBordirFlag) {
    whereClause += ` AND b.bhn_bordir <> 0`;
  }
  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (b.bhn_kode LIKE ? OR b.bhn_name LIKE ?)`;
    params.push(`%${keyword.trim()}%`, `%${keyword.trim()}%`);
  }

  const dataParams = [...params];
  let limitOffsetClause = "";
  if (limitNum > 0) {
    limitOffsetClause = ` LIMIT ? OFFSET ?`;
    dataParams.push(limitNum, offset);
  }

  // Halaman dipotong dulu (CTE), join label hanya untuk baris halaman.
  // Stok dihitung terpisah di bawah, sekali untuk semua baris halaman.
  const dataQuery = `
    WITH paged_bahan AS (
      SELECT 
        b.bhn_kode, b.bhn_name, b.bhn_satuan, b.bhn_hargabeli,
        b.bhn_konstruksi, b.bhn_panjang, b.bhn_lebar
      FROM tbahan b
      ${whereClause}
      ORDER BY b.bhn_name ASC
      ${limitOffsetClause}
    )
    SELECT 
      pb.bhn_kode AS Kode, 
      pb.bhn_name AS Nama, 
      pb.bhn_satuan AS Satuan,
      IFNULL(g.bg_nama, "") AS Gramasi,
      IFNULL(s.bs_nama, "") AS Setting,
      IFNULL(j.bj_nama, "") AS Jenis,
      IFNULL(pb.bhn_konstruksi, "") AS Konstruksi,
      pb.bhn_panjang AS Panjang,
      pb.bhn_lebar AS Lebar,
      pb.bhn_hargabeli AS Harga
    FROM paged_bahan pb
    LEFT JOIN tbahan_gramasi g ON g.bg_kode = MID(pb.bhn_kode, 6, 2) AND LEFT(pb.bhn_kode, 2) <> 'SB'
    LEFT JOIN tbahan_setting s ON s.bs_kode = SUBSTRING(pb.bhn_kode, 8, 2) AND LEFT(pb.bhn_kode, 2) <> 'SB'
    LEFT JOIN tbahan_jenis j ON j.bj_kode = LEFT(pb.bhn_kode, 2)
    ORDER BY pb.bhn_name ASC
  `;

  const [[countResult], [rows]] = await Promise.all([
    db.query(`SELECT COUNT(*) AS total FROM tbahan b ${whereClause}`, params),
    db.query(dataQuery, dataParams),
  ]);

  // --- STOK: satu query untuk semua baris halaman ---
  // Pola 'KODE_______' konstan per baris, jadi bisa jadi range index
  // (bukan LIKE dari kolom baris luar yang memaksa scan penuh 50x).
  if (rows.length > 0) {
    const semua = rows.length > 200; // limit <= 0: jangan buat ribuan OR
    const kondisi = semua
      ? ""
      : ` AND (${rows.map(() => "c.mst_brg_kode LIKE ?").join(" OR ")})`;
    const [stokRows] = await db.query(
      `SELECT LEFT(c.mst_brg_kode, CHAR_LENGTH(c.mst_brg_kode) - 7) AS kode,
              SUM(c.mst_stok_in - c.mst_stok_out) AS stok
       FROM tmasterstok_barcode c
       WHERE c.mst_aktif = 'Y'${kondisi}
       GROUP BY kode`,
      semua ? [] : rows.map((r) => `${r.Kode}_______`),
    );
    const peta = new Map(
      stokRows.map((r) => [String(r.kode).toUpperCase(), r.stok]),
    );
    rows.forEach((r) => {
      r.Stok = peta.get(String(r.Kode).toUpperCase()) ?? 0;
    });
  }

  return {
    items: rows,
    total: countResult[0].total,
    page: pageNum,
    limit: limitNum,
  };
};

// ── Sumber "transaksi terakhir" ──
// hdr: tabel header (kode, tanggal, nomor)
// dtl: tabel detail + ekspresi nominal per baris (di-SUM per nomor)
const SUMBER_CUSTOMER = [
  {
    table: "tinv_hdr",
    kode: "INV_cus_kode",
    tgl: "INV_tanggal",
    nomor: "INV_nomor",
    dtl: {
      table: "tinv_dtl",
      nomor: "INVD_inv_nomor",
      nominal: "INVD_Jumlah * INVD_Harga",
    },
  },
];

const SUMBER_SUPPLIER = [
  {
    table: "tpo_hdr",
    kode: "po_sup_kode",
    tgl: "po_tanggal",
    nomor: "po_nomor",
    dtl: {
      table: "tpo_dtl",
      nomor: "pod_po_Nomor",
      nominal: "pod_Jumlah * pod_hargabeli",
    },
  },
  {
    table: "tgarmenpo_hdr",
    kode: "po_sup_kode",
    tgl: "po_tanggal",
    nomor: "po_nomor",
    dtl: {
      table: "tgarmenpo_dtl",
      nomor: "pod_nomor",
      nominal: "pod_jumlah * pod_harga",
    },
  },
  {
    table: "tpojasa_hdr",
    kode: "pojh_sup_kode",
    tgl: "pojh_tanggal",
    nomor: "pojh_nomor",
    dtl: {
      table: "tpojasa_dtl",
      nomor: "pojd_pojh_nomor",
      nominal: "pojd_jumlah * pojd_harga",
    },
  },
  {
    table: "tpopaper_hdr",
    kode: "pjh_sup_kode",
    tgl: "pjh_tanggal",
    nomor: "pjh_nomor",
    dtl: {
      table: "tpopaper_dtl",
      nomor: "pjd_nomor",
      nominal: "pjd_qty * pjd_harga",
    },
  },
  {
    table: "tpo_mmt_hdr",
    kode: "po_sup_kode",
    tgl: "po_tanggal",
    nomor: "po_nomor",
    dtl: {
      table: "tpo_mmt_dtl",
      nomor: "pod_po_nomor",
      nominal: "pod_qty * pod_harga",
    },
  },
  {
    table: "tpodtf_hdr",
    kode: "pjh_sup_kode",
    tgl: "pjh_tanggal",
    nomor: "pjh_nomor",
    dtl: {
      table: "tpodtf_dtl",
      nomor: "pjd_nomor",
      nominal: "pjd_qty * pjd_harga",
    },
  },
];

// Transaksi terakhir per kode (hanya untuk kode di halaman ini),
// lalu nominal dijumlah dari detail HANYA untuk nomor terakhir itu
const ambilRiwayat = async (sumber, kodeList) => {
  const hasil = new Map();
  if (!kodeList.length) return hasil;

  const unions = sumber
    .map(
      (
        s,
        i,
      ) => `SELECT ${s.kode} AS Kode, DATE_FORMAT(${s.tgl}, '%Y-%m-%d') AS Tgl,
                        ${s.nomor} AS Nomor, ${i} AS Src
                   FROM ${s.table}
                  WHERE ${s.kode} IN (?)`,
    )
    .join(" UNION ALL ");

  const [rows] = await db.query(
    `SELECT * FROM (${unions}) x ORDER BY Kode, Tgl DESC, Nomor DESC`,
    sumber.map(() => kodeList),
  );
  for (const r of rows) {
    if (!hasil.has(r.Kode)) hasil.set(r.Kode, { ...r, Nominal: null }); // baris pertama = terbaru
  }

  // Kelompokkan nomor terakhir per sumber, satu query detail per sumber
  const perSumber = new Map();
  for (const r of hasil.values()) {
    if (!perSumber.has(r.Src)) perSumber.set(r.Src, []);
    perSumber.get(r.Src).push(r.Nomor);
  }

  await Promise.all(
    [...perSumber.entries()].map(async ([src, nomorList]) => {
      const d = sumber[src].dtl;
      const [det] = await db.query(
        `SELECT ${d.nomor} AS Nomor, SUM(${d.nominal}) AS Nominal
           FROM ${d.table}
          WHERE ${d.nomor} IN (?)
          GROUP BY ${d.nomor}`,
        [nomorList],
      );
      const m = new Map(det.map((x) => [x.Nomor, x.Nominal]));
      for (const r of hasil.values()) {
        if (r.Src === src) r.Nominal = m.has(r.Nomor) ? m.get(r.Nomor) : null;
      }
    }),
  );

  return hasil;
};

// Isi TglTrx/Nominal, lalu urutkan ulang HANYA di dalam kelompok nama yang sama
const terapkanRiwayat = (items, riwayat) => {
  const grup = (it) =>
    String(it.Nama || "")
      .trim()
      .toUpperCase();
  const tglFmt = (t) => (t ? t.split("-").reverse().join("/") : null);

  const diperkaya = items.map((it, idx) => {
    const r = riwayat.get(it.Kode);
    return {
      idx,
      tgl: r ? r.Tgl : "",
      it: {
        ...it,
        TglTrx: r ? tglFmt(r.Tgl) : null,
        Nominal: r ? r.Nominal : null,
      },
    };
  });

  diperkaya.sort((a, b) => {
    if (grup(a.it) !== grup(b.it)) return a.idx - b.idx; // beda nama: urutan SQL tetap
    if (a.tgl !== b.tgl) return a.tgl < b.tgl ? 1 : -1; // nama sama: transaksi terbaru dulu
    return a.idx - b.idx;
  });

  return diperkaya.map((x) => x.it);
};

const searchCustomer = async (
  keyword,
  page = 1,
  limit = 50,
  withRiwayat = false,
) => {
  const limitNum = Number(limit);
  const pakaiRiwayat = withRiwayat && !!(keyword && keyword.trim() !== "");
  const pageNum = Number(page);
  const offset = (pageNum - 1) * limitNum;

  let params = [];
  let whereClause = `WHERE cus_aktif = 0 AND cus_iscabang = 0`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (cus_kode LIKE ? OR cus_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tcustomer ${whereClause}`,
    params,
  );

  let query = `
    SELECT cus_kode AS Kode, cus_nama AS Nama, cus_alamat AS Alamat,
           cus_kota AS Kota, cus_cp AS CP, cus_perfect AS cus_perfect
      FROM tcustomer
      ${whereClause}
     ORDER BY cus_nama ASC, cus_kode ASC
  `;
  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);
  }

  let [rows] = await db.query(query, params);

  if (pakaiRiwayat && rows.length) {
    const kodeList = [...new Set(rows.map((r) => r.Kode))];
    rows = terapkanRiwayat(rows, await ambilRiwayat(SUMBER_CUSTOMER, kodeList));
  }

  return {
    items: rows,
    total: countResult[0].total,
    page: pageNum,
    limit: limitNum,
  };
};

const getCabangPabrik = async (type) => {
  // Ambil Kode, Nama, dan Alamat dari tpabrik
  let query = `SELECT pab_kode AS Kode, pab_nama AS Nama, pab_alamat AS Alamat FROM tpabrik`;

  // Jika parameter type dikirim sebagai 'po-internal', batasi hasilnya
  if (type === "po-internal") {
    query += ` WHERE pab_kode IN ('P01', 'P02', 'P03', 'P04', 'P05', 'HO-')`;
  } else if (type === "po-tujuan-turun") {
    // Tujuan Turun PO Non Bahan: HO, P01, P02, P04, dan toko Kaosan (K01, K02, ...)
    query += ` WHERE pab_kode IN ('HO-', 'P01', 'P02', 'P04') OR pab_kode REGEXP '^K[0-9]{2}$'`;
  }

  query += ` ORDER BY pab_kode`;

  const [rows] = await db.query(query);
  return rows;
};

const searchBagianProduksi = async (cabang) => {
  // Hanya divisi PRODUKSI dan 3 huruf depannya sesuai cabang (contoh 'HO-')
  const [rows] = await db.query(
    `
    SELECT kb_kode AS Kode, kb_nama AS Nama 
    FROM kpi.tbagian 
    WHERE kb_divisi = "PRODUKSI" AND LEFT(kb_kode, 3) = ? 
    ORDER BY kb_nama
  `,
    [cabang],
  );
  return rows;
};

const getSales = async () => {
  // Hanya ambil sales yang aktif
  const [rows] = await db.query(
    `SELECT sal_kode, sal_nama, sal_alamat FROM tsales WHERE sal_aktif = "Y" ORDER BY sal_kode`,
  );
  return rows;
};

const getJenisKainMintaHarga = async (kodeModel) => {
  // Sesuai query Delphi: SELECT distinct k.mhk_jeniskain Jeniskain, k.mhk_ktg Kategori ...
  const [rows] = await db.query(
    `
    SELECT DISTINCT mhk_jeniskain AS Jeniskain, mhk_ktg AS Kategori 
    FROM tmintaharga_kain 
    WHERE mhk_kode = ? 
    ORDER BY mhk_jeniskain
  `,
    [kodeModel],
  );
  return rows;
};

const getKomponenKain = async (model, jenisKain, warna, qty = null) => {
  // Query ini mereplika persis query di prosedur loadKomponen Delphi
  // Jika qty >=1000 pakai mhk_harga_partaibesar
  const isPartaiBesar = qty !== null && Number(qty) >= 1000;
  const hargaCol = isPartaiBesar
    ? "COALESCE(a.mhk_harga_partaibesar, a.mhk_harga)"
    : "a.mhk_harga";
  const query = `
    SELECT 
      k.mhk_lengan AS lengan, 
      k.mhk_komponen AS komponen, 
      k.mhk_babaran AS babaran,
      (
        SELECT ${hargaCol}
        FROM tmintaharga_kain a 
        WHERE a.mhk_warna = ? AND a.mhk_kode = k.mhk_kode AND a.mhk_jeniskain = k.mhk_jeniskain
        LIMIT 1
      ) AS harga
    FROM tmintaharga_kain k
    WHERE k.mhk_komponen <> "" AND k.mhk_kode = ? AND k.mhk_jeniskain = ?
  `;

  // Urutan parameter: [warna (untuk subquery), model, jenisKain]
  try {
    const [rows] = await db.query(query, [warna, model, jenisKain]);
    return rows;
  } catch (err) {
    if (
      err.code === "ER_BAD_FIELD_ERROR" &&
      String(err.sqlMessage).includes("mhk_harga_partaibesar")
    ) {
      const fallbackQuery = `
    SELECT 
      k.mhk_lengan AS lengan, 
      k.mhk_komponen AS komponen, 
      k.mhk_babaran AS babaran,
      (
        SELECT a.mhk_harga 
        FROM tmintaharga_kain a 
        WHERE a.mhk_warna = ? AND a.mhk_kode = k.mhk_kode AND a.mhk_jeniskain = k.mhk_jeniskain
        LIMIT 1
      ) AS harga
    FROM tmintaharga_kain k
    WHERE k.mhk_komponen <> "" AND k.mhk_kode = ? AND k.mhk_jeniskain = ?
  `;
      const [rows] = await db.query(fallbackQuery, [warna, model, jenisKain]);
      return rows;
    }
    throw err;
  }
};

const getCetakOptions = async (options = {}) => {
  const { jenisKain = "", kategori = "" } =
    typeof options === "object" ? options : {};

  let resolvedKtg = String(kategori || "")
    .toUpperCase()
    .trim();
  const normJenisKain = String(jenisKain || "").trim();

  if (!resolvedKtg && normJenisKain) {
    const [kainRows] = await db.query(
      `SELECT mhk_ktg FROM tmintaharga_kain 
       WHERE LOWER(TRIM(mhk_jeniskain)) = LOWER(TRIM(?)) 
       LIMIT 1`,
      [normJenisKain],
    );
    if (kainRows.length > 0 && kainRows[0].mhk_ktg) {
      resolvedKtg = kainRows[0].mhk_ktg.toUpperCase().trim();
    }
  }

  const jkUpper = normJenisKain.toUpperCase();
  const isLacost =
    resolvedKtg.includes("LACOST") ||
    jkUpper.includes("LACOST") ||
    jkUpper.includes("PIQUE");
  const isPe =
    resolvedKtg.includes("PE") ||
    resolvedKtg.includes("HYGIT") ||
    resolvedKtg.includes("DRYFIT") ||
    jkUpper.includes("PE ") ||
    jkUpper.includes("HYGIT") ||
    jkUpper.includes("DRYFIT");

  const targetKategori = isLacost ? "LACOST" : isPe ? "PE" : "COTTON";

  const query = `
    SELECT mhb_jenis, mhb_ket, mhb_biaya 
    FROM tmintaharga_biaya 
    WHERE mhb_biaya <> 0 AND mhb_jenis IN ('SABLON', 'SUBLIM', 'CETAK') 
    ORDER BY 
      CASE 
        WHEN mhb_jenis = 'SABLON' THEN 1
        WHEN mhb_jenis = 'SUBLIM' THEN 2
        ELSE 3
      END,
      mhb_ket
  `;
  const [rows] = await db.query(query);

  const filteredRows = rows.filter((r) => {
    const j = String(r.mhb_jenis || "").toUpperCase();
    if (j !== "SABLON") return true;

    const ketUpper = String(r.mhb_ket || "")
      .toUpperCase()
      .trim();
    const hasCotton =
      ketUpper.endsWith("COTTON") || ketUpper.includes(" COTTON");
    const hasPe = ketUpper.endsWith("PE") || ketUpper.includes(" PE");
    const hasLacost =
      ketUpper.endsWith("LACOST") ||
      ketUpper.includes(" LACOST") ||
      ketUpper.includes(" LACOSTE");

    if (targetKategori === "LACOST") {
      return hasLacost;
    } else if (targetKategori === "PE") {
      return hasPe;
    } else {
      if (hasCotton) return true;
      if (hasPe || hasLacost) return false;
      return !ketUpper.startsWith("RUBBER");
    }
  });

  return filteredRows;
};

const getTambahanOptions = async () => {
  const query = `
    SELECT mht_ket, mht_lacost, mht_cotton, mht_pe, mht_pe_partaibesar 
    FROM tmintaharga_tambahan 
    ORDER BY mht_ket
  `;
  const [rows] = await db.query(query);
  return rows;
};

const getPerusahaan = async () => {
  const query = `
    SELECT 
      p.perush_kode, p.perush_nama, p.perush_alamat,
      p.perush_kota, p.perush_telp, p.perush_fax,
      d.nama AS ttd_nama, d.jabatan AS ttd_jabatan
    FROM tperusahaan p
    LEFT JOIN tdigitalsign d ON d.kode = p.perush_kode
    ORDER BY p.perush_nama
  `;
  const [rows] = await db.query(query);
  return rows;
};

const getPerusahaanByKode = async (kode) => {
  const [rows] = await db.query(
    `SELECT perush_kode, perush_nama
     FROM tperusahaan WHERE perush_kode = ? LIMIT 1`,
    [kode],
  );
  if (rows.length === 0) throw new Error("Perusahaan tidak ditemukan.");
  return rows[0];
};

// Tambah fungsi baru
const getDigitalSign = async (kode) => {
  const [rows] = await db.query(
    "SELECT nama, jabatan FROM tdigitalsign WHERE kode = ?",
    [kode],
  );
  return rows.length > 0 ? rows[0] : null;
};

const getRekeningPerusahaan = async (perushKode) => {
  // Sesuai query Delphi (F1 pada edtAccount)
  // Memilih rekening yang berkaitan dengan perusahaan yang aktif
  const query = `
    SELECT 
      d.perushd_rekening AS Rekening, 
      d.perushd_bank AS Bank, 
      d.perushd_atasnama AS AtasNama, 
      d.perushd_cabang AS Cabang 
    FROM tperusahaan_dtl d
    INNER JOIN tperusahaan p ON p.perush_kode = d.perushd_perush_kode 
    WHERE d.perushd_perush_kode = ?
  `;
  const [rows] = await db.query(query, [perushKode]);
  return rows;
};

const getDivisi = async () => {
  // Ganti "nama" menjadi "divisi" sesuai struktur umum database Kencana Print
  const query = `SELECT kode, divisi AS nama FROM tdivisi WHERE kode <> 0 ORDER BY kode`;
  const [rows] = await db.query(query);
  return rows;
};

const searchMintaHarga = async (keyword, custKode, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const pageNum = Number(page);
  const offset = (pageNum - 1) * limitNum;

  let params = [];
  let whereClause = `WHERE m.mh_status <> "BELUM"`;

  if (custKode && custKode.trim() !== "") {
    whereClause += ` AND m.mh_cus_kode = ?`;
    params.push(custKode);
  }

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (m.mh_nomor LIKE ? OR m.mh_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const countQuery = `SELECT COUNT(*) AS total FROM tmintaharga m ${whereClause}`;
  const [countResult] = await db.query(countQuery, params);
  const total = countResult[0].total;

  let query = `
    SELECT 
      m.mh_nomor AS Nomor, 
      DATE_FORMAT(m.mh_tanggal, "%d-%m-%Y") AS Tanggal, 
      v.divisi AS Divisi, 
      s.sal_nama AS Sales,
      m.mh_nama AS Nama, 
      m.mh_jmlorder AS QtyOrder, 
      m.mh_harga_kalkulasi AS Harga
    FROM tmintaharga m
    LEFT JOIN tsales s ON s.sal_kode = m.mh_sal_kode
    LEFT JOIN tdivisi v ON v.kode = m.mh_divisi
    ${whereClause}
    ORDER BY m.mh_nomor DESC
  `;

  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);
  }

  const [rows] = await db.query(query, params);
  return { items: rows, total, page: pageNum, limit: limitNum };
};

const searchJenisOrder = async (divisi) => {
  let whereClause = "";
  let params = [];

  if (divisi) {
    whereClause = "WHERE jo_divisi IN (?)";
    params.push(divisiJenisOrder(divisi));
  }

  const [rows] = await db.query(
    `SELECT jo_kode, jo_nama
     FROM tjenisorder
     ${whereClause}
     ORDER BY jo_kode ASC`,
    params,
  );

  // Format dikembalikan dalam objek items agar seragam dengan standar modal
  return { items: rows };
};

const searchPenawaran = async (keyword, custKode, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const pageNum = Number(page);
  const offset = (pageNum - 1) * limitNum;

  let params = [];
  let whereClause = "WHERE 1=1";

  // Filter opsional jika custKode dikirim dari frontend
  if (custKode && custKode.trim() !== "") {
    whereClause += " AND h.pen_cus_kode = ?";
    params.push(custKode);
  }

  if (keyword && keyword.trim() !== "") {
    whereClause += " AND (h.pen_nomor LIKE ? OR c.cus_nama LIKE ?)";
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total 
     FROM tpenawaran_hdr h 
     LEFT JOIN tcustomer c ON h.pen_cus_kode = c.cus_kode 
     ${whereClause}`,
    params,
  );
  const total = countResult[0].total;

  let query = `
    SELECT 
      h.pen_nomor, 
      DATE_FORMAT(h.pen_tanggal, "%d-%m-%Y") AS pen_tanggal, 
      h.pen_cus_kode, 
      c.cus_nama 
    FROM tpenawaran_hdr h 
    LEFT JOIN tcustomer c ON h.pen_cus_kode = c.cus_kode 
    ${whereClause} 
    ORDER BY h.pen_tanggal DESC
  `;

  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);
  }

  const [rows] = await db.query(query, params);
  return { items: rows, total, page: pageNum, limit: limitNum };
};

const searchPenawaranDetail = async (penawaranNomor) => {
  const query = `
    SELECT pend_id AS id, pend_nama_barang AS Nama, pend_bahan AS Bahan, 
           pend_ukuran AS Ukuran, pend_satuan AS Satuan, pend_qty AS Qty, 
           pend_harga AS Harga, (pend_qty * pend_harga) AS Total,
           pend_minta AS Minta
    FROM tpenawaran_dtl
    WHERE pend_pen_nomor = ?
    ORDER BY pend_id
  `;
  const [rows] = await db.query(query, [penawaranNomor]);
  return { items: rows };
};

// --- FUNGSI UNTUK MODAL SEARCH MAP GARMEN ---
const searchMapGarmen = async (
  keyword,
  cusKode,
  perushKode,
  divisi,
  includeClosed = false,
) => {
  let params = [];

  const divisiList = divisi
    ? String(divisi)
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean)
    : [];

  // Sumber HANYA tmemospk — field ini murni "Pilih MAP Garmen",
  // bukan pengganti union SPK+SO+MAP.
  let whereClause = `WHERE mspk_cmo <> ""`;

  // Default: sembunyikan MAP yang sudah closed (mspk_close='Y') —
  // dipakai halaman-halaman yang butuh validasi MAP masih "aktif"
  // secara penjualan (misal bikin SO baru). Proof Garmen dan
  // kebutuhan sejenis (dokumentasi teknis produksi, bukan urusan
  // status penjualan) kirim includeClosed=true untuk skip filter ini.
  if (!includeClosed) {
    whereClause += ` AND mspk_close = 'N'`;
  }

  if (divisiList.length > 0) {
    whereClause += ` AND mspk_divisi IN (${divisiList.map(() => "?").join(",")})`;
    params.push(...divisiList);
  }
  if (cusKode) {
    whereClause += ` AND Mspk_cus_kode = ?`;
    params.push(cusKode);
  }
  if (perushKode) {
    whereClause += ` AND mspk_perush_kode = ?`;
    params.push(perushKode);
  }
  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (MSPK_Nomor LIKE ? OR Mspk_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const query = `
    SELECT 
      MSPK_Nomor AS Nomor, 
      Mspk_nama AS Nama, 
      DATE_FORMAT(Mspk_Tanggal, "%d-%m-%Y") AS Tanggal, 
      Mspk_jumlah AS Jumlah, 
      Mspk_ukuran AS Ukuran, 
      Mspk_kain AS Bahan,
      Mspk_jumlah_kirim AS JmlKirim, 
      (Mspk_jumlah - Mspk_jumlah_kirim) AS Kurang
    FROM tmemospk 
    ${whereClause} 
    ORDER BY Mspk_Tanggal DESC, MSPK_Nomor DESC
  `;
  const [rows] = await db.query(query, params);
  return { items: rows };
};

// --- FUNGSI UNTUK VALIDASI KETIK LANGSUNG (edtkodeExit) ---
const validateMapGarmen = async (nomor) => {
  const query = `
    SELECT mspk_nomor AS Nomor, mspk_nama AS Nama
    FROM tmemospk 
    WHERE mspk_divisi IN (3, 4, 6) AND mspk_nomor = ?
  `;
  const [rows] = await db.query(query, [nomor]);
  if (rows.length === 0) return null; // Tidak ketemu
  return rows[0]; // Ketemu
};

// --- GET PO INTERNAL UNTUK SURAT JALAN ---
const searchPoInternal = async (cabangTujuan) => {
  // Query Delphi: SELECT h.poi_nomor Nomor,h.poi_tanggal Tanggal,h.poi_cab AsalPO
  // WHERE h.poi_close="N" AND h.poi_cab=...
  const query = `
    SELECT h.poi_nomor AS Nomor, h.poi_tanggal AS Tanggal, h.poi_cab AS AsalPO
    FROM tpointernalmap_hdr h
    WHERE h.poi_close = "N" AND h.poi_cab = ?
    ORDER BY h.date_create DESC
  `;
  const [rows] = await db.query(query, [cabangTujuan]);
  return { items: rows };
};

// --- SEARCH PO INTERNAL SPK (beda dari searchPoInternal yang query
// tpointernalmap_hdr — ini query tpointernal_hdr, dipakai modal F1
// "Nomor PO" di form Surat Jalan PO Internal SPK) ---
const searchPoInternalSpk = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let whereClause = `WHERE h.poi_close = 'N'`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (
      h.poi_nomor LIKE ? OR h.poi_spk_nomor LIKE ?
      OR IFNULL(so.so_nama, IFNULL(s.spk_nama, m.mspk_nama)) LIKE ?
    )`;
    const k = `%${keyword}%`;
    params.push(k, k, k);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total
     FROM tpointernal_hdr h
     LEFT JOIN tsalesorder so ON so.so_nomor = h.poi_spk_nomor
     LEFT JOIN tspk s ON s.spk_nomor = h.poi_spk_nomor
     LEFT JOIN tmemospk m ON m.mspk_nomor = h.poi_spk_nomor
     ${whereClause}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT
       h.poi_nomor AS Nomor,
       DATE_FORMAT(h.poi_tanggal, '%d-%m-%Y') AS Tanggal,
       h.poi_spk_nomor AS SPK,
       IFNULL(so.so_nama, IFNULL(s.spk_nama, m.mspk_nama)) AS NamaSPK,
       j.jasa_nama AS Jasa,
       h.poi_cab AS Cab,
       c.pab_nama AS NamaCab,
       h.poi_sup AS Sup,
       u.pab_nama AS NamaSup,
       h.poi_ket AS Keterangan
     FROM tpointernal_hdr h
     LEFT JOIN tsalesorder so ON so.so_nomor = h.poi_spk_nomor
     LEFT JOIN tspk s ON s.spk_nomor = h.poi_spk_nomor
     LEFT JOIN tmemospk m ON m.mspk_nomor = h.poi_spk_nomor
     LEFT JOIN tjasa j ON j.jasa_kode = h.poi_jasa_kode
     LEFT JOIN tpabrik c ON c.pab_kode = h.poi_cab
     LEFT JOIN tpabrik u ON u.pab_kode = h.poi_sup
     ${whereClause}
     ORDER BY h.date_create DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );

  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- GET ACCESORIES (Dari tgarmen_brg) ---
const searchAccesories = async (
  keyword = "",
  limit = 50,
  size = "",
  cabang = "",
) => {
  const like = `%${keyword}%`;
  let whereExtra = "";
  const params = [cabang, like, like, like];

  if (size) {
    whereExtra = ` AND b.brg_nama LIKE '%LABEL%' AND b.brg_nama LIKE ?`;
    params.push(`%- ${size}%`);
  }

  const query = `
    SELECT 
      b.brg_kode AS Kode, 
      b.brg_nama AS Nama, 
      b.brg_satuan AS Satuan, 
      b.brg_note AS Note,
      IFNULL((
        SELECT SUM(m.mst_stok_in - m.mst_stok_out)
        FROM tmasterstok_acc m
        WHERE m.mst_aktif = 'Y' AND m.mst_brg_kode = b.brg_kode
          AND m.mst_cab = ?
      ), 0) AS Ready
    FROM tgarmen_brg b
    WHERE b.brg_jenis = 'ACCESORIES'
      AND b.brg_aktif = 'Y'
      AND (b.brg_kode LIKE ? OR b.brg_nama LIKE ? OR b.brg_note LIKE ?)
      ${whereExtra}
    ORDER BY b.brg_nama
    LIMIT ?
  `;
  params.push(Number(limit));
  const [rows] = await db.query(query, params);
  return { items: rows };
};

// --- GET KOMPONEN ---
const getKomponen = async () => {
  const [rows] = await db.query(`SELECT komponen FROM tkomponen ORDER BY no`);
  return rows.map((r) => r.komponen); // Return array of string
};

// --- TAMBAHKAN FUNGSI INI ---
const searchMintaBahan = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const pageNum = Number(page);
  const offset = (pageNum - 1) * limitNum;

  let params = [];
  // Hanya Permintaan yang benar-benar belum direalisasi sama sekali
  let whereClause = `WHERE min_close = 0`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (min_nomor LIKE ? OR min_spk_nomor LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const countQuery = `SELECT COUNT(*) AS total FROM tmintabahan_hdr ${whereClause}`;
  const [countResult] = await db.query(countQuery, params);
  const total = countResult[0].total;

  let query = `
    SELECT 
      h.min_nomor AS Nomor, 
      h.min_tanggal AS Tanggal, 
      h.min_spk_nomor AS SPK, 
      COALESCE(spk.spk_nama, map.mspk_nama, '') AS NamaSpk,
      h.min_ket AS Keterangan, 
      h.min_apv AS Approve
    FROM tmintabahan_hdr h
    LEFT JOIN tspk spk ON spk.spk_nomor = h.min_spk_nomor
    LEFT JOIN tmemospk map ON map.mspk_nomor = h.min_spk_nomor
    ${whereClause.replace(/\bmin_/g, "h.min_")} 
    ORDER BY h.min_tanggal DESC, h.min_nomor DESC
  `;

  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);
  }

  const [rows] = await db.query(query, params);
  return { items: rows, total, page: pageNum, limit: limitNum };
};

// --- SEARCH HEADER REALISASI MINTA (Untuk kolom No. Realisasi Minta) ---
const searchRealisasiMinta = async (
  keyword,
  page = 1,
  limit = 50,
  nomorSpk = "",
  excludeNomor = "",
  flat = false, // [BARU] paksa flat-mode meski nomorSpk kosong
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;

  // ── MODE FLAT: satu baris = satu bahan (Jumlah/Terpakai/Sudah/Sisa
  // langsung kelihatan, tanpa expand). Dipakai baik dengan nomorSpk
  // (Mutasi Produksi, scoped 1 SPK) MAUPUN tanpa nomorSpk (Retur
  // Bahan, lintas SPK dengan pencarian keyword).
  if (flat || nomorSpk) {
    let where = `WHERE 1=1`;
    const whereParams = [];
    if (nomorSpk) {
      where += ` AND h.promin_spk_nomor = ?`;
      whereParams.push(nomorSpk);
    }
    if (keyword && keyword.trim() !== "") {
      where += ` AND (h.promin_nomor LIKE ? OR h.promin_spk_nomor LIKE ? OR b.Bhn_Name LIKE ? OR IFNULL(s.spk_nama, m.mspk_nama) LIKE ?)`;
      const kw = `%${keyword}%`;
      whereParams.push(kw, kw, kw, kw);
    }

    const joinNama = `
      LEFT JOIN tspk s ON s.spk_nomor = h.promin_spk_nomor
      LEFT JOIN tmemospk m ON m.mspk_nomor = h.promin_spk_nomor
    `;

    const [countResult] = await db.query(
      `SELECT COUNT(*) AS total
       FROM tproduksiminta_hdr h
       INNER JOIN tproduksiminta_dtl d ON d.promind_promin_Nomor = h.promin_nomor
       LEFT JOIN tbahan b ON b.Bhn_kode = d.promind_bhn_kode
       ${joinNama}
       ${where}`,
      whereParams,
    );
    const total = countResult[0].total;

    const dataParams = [excludeNomor || "", ...whereParams, limitNum, offset];
    const [rows] = await db.query(
      `SELECT h.promin_nomor AS Nomor,
              DATE_FORMAT(h.promin_tanggal, '%d-%m-%Y') AS Tanggal,
              h.promin_spk_nomor AS SPK,
              IFNULL(s.spk_nama, m.mspk_nama) AS NamaSpk,
              d.promind_bhn_kode AS Kode,
              b.Bhn_Name AS JenisKain,
              b.Bhn_satuan AS Satuan,
              d.promind_Jumlah - IFNULL((
                SELECT SUM(r.proretd_Jumlah)
                FROM tproduksiretur_dtl r
                WHERE r.proretd_nominta = h.promin_nomor
                  AND r.proretd_bhn_kode = d.promind_bhn_kode
              ), 0) AS Jumlah,
              d.promind_sup_kode AS Kodesup,
              sup.sup_nama AS NamaSupplier,
              g.gdgp_cab AS Cab,
              (
                IFNULL((
                  SELECT SUM(mph_qty_berat)
                  FROM tmutasiproduksi_hdr
                  WHERE mph_nomaterial = h.promin_nomor
                    AND mph_bhn_kode = d.promind_bhn_kode
                    AND mph_nomor <> ?
                ), 0)
                +
                IFNULL((
                  SELECT SUM(bpj_qty_berat)
                  FROM tbpj_hdr
                  WHERE bpj_nomaterial = h.promin_nomor
                    AND bpj_bhn_kode = d.promind_bhn_kode
                ), 0)
              ) AS Terpakai,
              -- [BARU] "Sudah" — sama sumber dengan getDetailRealisasi
              -- lama (tproduksireturlog_dtl, jalur RETL), murni info
              IFNULL((
                SELECT SUM(u.proretd_Jumlah)
                FROM tproduksireturlog_dtl u
                WHERE u.proretd_nominta = h.promin_nomor
                  AND u.proretd_bhn_kode = d.promind_bhn_kode
              ), 0) AS Sudah
       FROM tproduksiminta_hdr h
       INNER JOIN tproduksiminta_dtl d ON d.promind_promin_Nomor = h.promin_nomor
       LEFT JOIN tbahan b ON b.Bhn_kode = d.promind_bhn_kode
       LEFT JOIN tsupplier sup ON sup.sup_kode = d.promind_sup_kode
       LEFT JOIN tgudangproduksi g ON g.gdgp_kode = h.promin_gdgp_kode
       ${joinNama}
       ${where}
       ORDER BY h.promin_nomor DESC
       LIMIT ? OFFSET ?`,
      dataParams,
    );

    const items = rows.map((r) => ({
      ...r,
      Sisa: Number(r.Jumlah) - Number(r.Terpakai),
    }));
    return { items, total };
  }

  // ── MODE DEFAULT (header + expand nested) — tetap dipertahankan
  // untuk kompatibilitas pemanggil lain yang mungkin masih pakai
  // mode ini di luar Retur Bahan/Mutasi Produksi.
  let whereClause = "WHERE 1=1";
  const params = [];
  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.promin_nomor LIKE ? OR h.promin_spk_nomor LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tproduksiminta_hdr h ${whereClause}`,
    params,
  );
  const total = countResult[0].total;
  const query = `
    SELECT 
      h.promin_nomor AS Nomor, 
      h.promin_tanggal AS Tanggal, 
      h.promin_spk_nomor AS SPK,
      IFNULL(s.spk_nama, m.mspk_nama) AS NamaSpk,
      h.promin_keterangan AS Keterangan
    FROM tproduksiminta_hdr h
    LEFT JOIN tspk s ON s.spk_nomor = h.promin_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.promin_spk_nomor
    ${whereClause}
    ORDER BY h.promin_tanggal DESC, h.promin_nomor DESC
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);
  const [rows] = await db.query(query, params);
  return { items: rows, total };
};

// --- SEARCH DETAIL REALISASI MINTA (Berdasarkan Header yang dipilih) ---
const searchRealisasiMintaDetail = async (nomorRealisasi, gdgProduksi) => {
  const query = `
    SELECT x.*, (x.Minta - x.LHK) AS Sisa FROM (
      SELECT 
        h.promin_nomor AS NoMinta, h.promin_spk_nomor AS SPK,
        d.promind_bhn_kode AS Kode, b.Bhn_Name AS Nama, b.Bhn_satuan AS Satuan, 
        d.promind_jumlah AS Minta,
        -- TAMBAHKAN FIELD INI:
        d.promind_sup_kode AS kdsup, 
        IFNULL(u.Sup_nama, "") AS nmsup,
        (SELECT IFNULL(SUM(u.proretd_Jumlah),0) FROM tproduksireturlog_dtl u 
         WHERE u.proretd_nominta = h.promin_nomor AND u.proretd_bhn_kode = d.promind_bhn_kode) AS Sudah,
        (SELECT IFNULL(SUM(k.mph_qty_berat),0) FROM tmutasiproduksi_hdr k
         WHERE k.mph_nomaterial = h.promin_nomor AND k.mph_spk_nomor = h.promin_spk_nomor 
         AND k.mph_bhn_kode = d.promind_bhn_kode AND k.mph_gdgasal = ?) AS LHK
      FROM tproduksiminta_hdr h
      INNER JOIN tproduksiminta_dtl d ON d.promind_promin_Nomor = h.promin_nomor
      LEFT JOIN tbahan b ON b.Bhn_kode = d.promind_bhn_kode
      LEFT JOIN tsupplier u ON u.Sup_kode = d.promind_sup_kode
      WHERE h.promin_nomor = ?
    ) x
  `;
  const [rows] = await db.query(query, [gdgProduksi, nomorRealisasi]);
  return { items: rows };
};

const searchGudangProduksi = async (keyword, cabang, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let whereClause = "";

  // Logika Filter Sesuai Delphi
  if (cabang === "P03") {
    whereClause = `WHERE gdgp_kode = "K0001"`;
  } else if (cabang === "P05") {
    whereClause = `WHERE gdgp_kode = "MMT01"`;
  } else {
    whereClause = `WHERE gdgp_aktif = 0 AND gdgp_jasa <> "" AND gdgp_nama NOT LIKE "%QC%"`;
    if (cabang && cabang !== "ALL" && !cabang.startsWith("HO")) {
      whereClause += ` AND gdgp_cab = ?`;
      params.push(cabang);
    }
  }

  // Filter Keyword Pencarian
  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (gdgp_kode LIKE ? OR gdgp_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  // Hitung Total Data
  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tgudangproduksi ${whereClause}`,
    params,
  );
  const total = countResult[0].total;

  // Ambil Data
  let query = `
    SELECT gdgp_kode AS Kode, gdgp_nama AS Nama
    FROM tgudangproduksi
    ${whereClause}
    ORDER BY gdgp_nama ASC
  `;

  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);
  }

  const [rows] = await db.query(query, params);

  return {
    items: rows,
    total: total,
    page: Number(page),
    limit: limitNum,
  };
};

const searchBarangGarmen = async (
  keyword,
  jenis,
  cabang,
  bagian,
  page = 1,
  limit = 50,
  filterByCabang = false,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;

  // 1. Tentukan tabel stok berdasarkan jenis
  let stockTable = "tmasterstok_atk"; // Default ATK/RTK
  if (jenis === "ACCESORIES") stockTable = "tmasterstok_acc";
  else if (jenis === "OBAT") stockTable = "tmasterstok_obat";
  else if (jenis === "SPAREPART") stockTable = "tmasterstok_sparepart";
  else if (jenis === "ASET") stockTable = "tmasterstok_aset";

  const isHo = cabang === "HO" || cabang === "HO-";
  const cabCond = (alias) =>
    isHo
      ? `(${alias}.mst_cab = "HO" OR ${alias}.mst_cab = "HO-")`
      : `${alias}.mst_cab = ?`;
  const cabParams = isHo ? [] : [cabang];

  // P04 (semua jenis) dan P02 (SPAREPART, ATK/RTK) melihat semua barang,
  // tidak dibatasi baris stok di cabangnya sendiri.
  const lihatSemua = bolehLihatSemua(isHo ? "HO-" : cabang, jenis);
  const pakaiFilterCabang = filterByCabang && jenis !== "ASET" && !lihatSemua;

  const cabangJoin = pakaiFilterCabang
    ? `INNER JOIN (SELECT DISTINCT s.mst_brg_kode FROM ${stockTable} s WHERE s.mst_aktif = "Y" AND ${cabCond("s")}) fc ON fc.mst_brg_kode = b.brg_kode`
    : "";
  const joinParams = pakaiFilterCabang ? cabParams : [];

  // 2. Siapkan kondisi dasar
  let whereClause = `WHERE b.brg_aktif = "Y" AND b.brg_jenis = ?`;
  let whereParams = [jenis];
  // ASET terlihat di semua cabang; GUDANG juga bebas dari aturan SPANDUK
  const bypassSpanduk =
    jenis === "ASET" || String(bagian || "").toUpperCase() === "GUDANG";
  if (!bypassSpanduk) {
    whereClause += kondisiSpanduk(isHo ? "HO-" : cabang, "b", jenis);
  }

  // 3. Filter khusus Sparepart berdasarkan Bagian User
  // if (jenis === "SPAREPART") {
  //   if (bagian === "TEKNISI") whereClause += ` AND b.brg_ktg <> "IT"`;
  //   else if (bagian === "IT") whereClause += ` AND b.brg_ktg = "IT"`;
  // }

  // 4. Pencarian keyword
  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (b.brg_kode LIKE ? OR b.brg_nama LIKE ? OR b.brg_note LIKE ?)`;
    whereParams.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  // Hitung total data
  const [countRes] = await db.query(
    `SELECT COUNT(*) AS total FROM tgarmen_brg b ${cabangJoin} ${whereClause}`,
    [...joinParams, ...whereParams],
  );
  const total = countRes[0].total;

  // 5. Query utama (termasuk subquery stok sesuai cabang)
  const dataQuery = `
    SELECT 
      b.brg_kode AS Kode, 
      IF(b.brg_note="", b.brg_nama, CONCAT(b.brg_nama, " - ", b.brg_note)) AS Nama, 
      b.brg_satuan AS Satuan,
      IFNULL((
        SELECT SUM(m.mst_stok_in - m.mst_stok_out) 
        FROM ${stockTable} m 
        WHERE m.mst_aktif="Y" AND ${cabCond("m")} AND m.mst_brg_kode=b.brg_kode
      ), 0) AS Stok
    FROM tgarmen_brg b
    ${cabangJoin}
    ${whereClause}
    ORDER BY b.brg_nama ASC
    LIMIT ? OFFSET ?
  `;

  // Parameter: [...cabParams (utk stok), ...joinParams, ...whereParams, limit, offset]
  const dataParams = [
    ...cabParams,
    ...joinParams,
    ...whereParams,
    limitNum,
    offset,
  ];
  const [rows] = await db.query(dataQuery, dataParams);

  return { items: rows, total, page: Number(page), limit: limitNum };
};

// --- SEARCH PERMINTAAN BARANG GARMEN (Untuk Realisasi) ---
const searchPermintaanBarangGarmen = async (
  keyword,
  jenis,
  cabang,
  bagian,
  page = 1,
  limit = 50,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];

  // Sesuai Delphi (edtMintaExit & F1 lookup):
  // Filter status Buka(0) atau Proses(2), sesuai jenisnya
  let whereClause = `WHERE min_close IN (0, 2) AND min_jenis = ?`;
  params.push(jenis);

  // Jika jenis SPAREPART, batasi sesuai bagian user (TEKNISI / IT)
  // if (jenis === "SPAREPART" && (bagian === "TEKNISI" || bagian === "IT")) {
  //   whereClause += ` AND min_bagian = ?`;
  //   params.push(bagian);
  // }

  // Filter Keyword Pencarian
  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (min_nomor LIKE ? OR min_spk_nomor LIKE ? OR min_ket LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  // Hitung Total
  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tgarmenminta_hdr ${whereClause}`,
    params,
  );
  const total = countResult[0].total;

  // Ambil Data
  let query = `
    SELECT 
      min_nomor AS Nomor, 
      DATE_FORMAT(min_tanggal, "%d-%m-%Y") AS Tanggal, 
      min_cab AS CabMinta, 
      user_create AS Peminta,
      min_spk_nomor AS SPK,
      IF(LEFT(min_gp,1)="K", gdgp_nama, RIGHT(gdgp_nama, LENGTH(gdgp_nama)-6)) AS GudangProduksi,
      min_ket AS Keterangan
    FROM tgarmenminta_hdr
    LEFT JOIN tgudangproduksi ON gdgp_kode = min_gp
    ${whereClause}
    ORDER BY min_nomor DESC
  `;

  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);
  }

  const [rows] = await db.query(query, params);

  return {
    items: rows,
    total: total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- SEARCH PERMINTAAN BARANG GARMEN (Untuk BPB) ---
// Hanya yang sudah punya Permintaan Pembelian aktif (PR/Petty Cash/PO) dan belum CLOSE/DICLOSE
const searchPermintaanBarangBpb = async (
  keyword,
  jenis,
  page = 1,
  limit = 50,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  const params = [jenis];

  let whereClause = `WHERE h.min_jenis = ? AND h.min_close NOT IN (1, 9)
    AND EXISTS (SELECT 1 FROM tgarmenmintabeli_hdr m
                 WHERE m.mb_minta_nomor = h.min_nomor
                   AND m.mb_status NOT IN ('CLOSE','DICLOSE'))`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.min_nomor LIKE ? OR h.min_spk_nomor LIKE ? OR h.min_ket LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tgarmenminta_hdr h ${whereClause}`,
    params,
  );
  const total = countResult[0].total;

  let query = `
    SELECT h.min_nomor AS Nomor,
           DATE_FORMAT(h.min_tanggal, "%d-%m-%Y") AS Tanggal,
           h.min_cab AS CabMinta,
           h.user_create AS Peminta,
           h.min_spk_nomor AS SPK,
           IF(LEFT(h.min_gp,1)="K", g.gdgp_nama, RIGHT(g.gdgp_nama, LENGTH(g.gdgp_nama)-6)) AS GudangProduksi,
           h.min_ket AS Keterangan,
           h.min_tahap AS Tahap,
           (SELECT GROUP_CONCAT(m.mb_nomor ORDER BY m.mb_nomor SEPARATOR ', ')
              FROM tgarmenmintabeli_hdr m
             WHERE m.mb_minta_nomor = h.min_nomor
               AND m.mb_status NOT IN ('CLOSE','DICLOSE')) AS PermintaanPembelian
    FROM tgarmenminta_hdr h
    LEFT JOIN tgudangproduksi g ON g.gdgp_kode = h.min_gp
    ${whereClause}
    ORDER BY h.min_nomor DESC
  `;
  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);
  }

  const [rows] = await db.query(query, params);
  return { items: rows, total, page: Number(page), limit: limitNum };
};

const searchBarangInvProforma = async (
  perushKode,
  cusKode,
  keyword,
  page = 1,
  limit = 50,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;

  // ── Cabang 1: barang master reguler — SO check HANYA dari tsalesorder ──
  let paramsBarang = [];
  let whereBarang = `
    WHERE (so.so_nomor IS NULL 
       OR (so.so_perush_kode = ? AND so.so_cus_kode = ?))
  `;
  paramsBarang.push(perushKode, cusKode);

  if (keyword && keyword.trim() !== "") {
    whereBarang += ` AND (b.brg_kode LIKE ? OR b.brg_name LIKE ?)`;
    paramsBarang.push(`%${keyword}%`, `%${keyword}%`);
  }

  // ── Cabang 2: SPK turunan custom job — spk_is_so = 0 ──
  // Kode/nama item custom (banner, dsb) TIDAK ada di tbarang, cuma di tspk.
  let paramsSpk = [];
  let whereSpk = `
    WHERE s2.spk_is_so = 0
      AND s2.spk_perush_kode = ?
      AND s2.spk_cus_kode = ?
  `;
  paramsSpk.push(perushKode, cusKode);

  if (keyword && keyword.trim() !== "") {
    whereSpk += ` AND (s2.spk_nomor LIKE ? OR s2.spk_nama LIKE ?)`;
    paramsSpk.push(`%${keyword}%`, `%${keyword}%`);
  }

  // ── Count total gabungan kedua cabang ──
  const [countResult] = await db.query(
    `
    SELECT
      (SELECT COUNT(*) FROM tbarang b
        LEFT JOIN tsalesorder so ON b.brg_kode = so.so_nomor
        ${whereBarang})
      +
      (SELECT COUNT(*) FROM tspk s2
        ${whereSpk})
      AS total
    `,
    [...paramsBarang, ...paramsSpk],
  );
  const total = countResult[0].total;

  // ── Query gabungan (UNION ALL, karena kode barang & kode SPK gak akan
  // pernah tabrakan — beda ruang kode) ──
  let query = `
    SELECT
      b.brg_kode AS Kode,
      b.brg_name AS Nama,
      b.brg_ukuran AS Ukuran,
      b.brg_harga AS Harga
    FROM tbarang b
    LEFT JOIN tsalesorder so ON b.brg_kode = so.so_nomor
    ${whereBarang}

    UNION ALL

    SELECT
      s2.spk_nomor AS Kode,
      s2.spk_nama AS Nama,
      COALESCE(
        NULLIF(s2.spk_ukuran, ''),
        CONCAT(s2.spk_panjang, 'X', s2.spk_lebar)
      ) AS Ukuran,
      s2.spk_harga AS Harga
    FROM tspk s2
    ${whereSpk}

    ORDER BY Kode ASC
  `;

  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
  }

  const allParams = [...paramsBarang, ...paramsSpk];
  if (limitNum > 0) {
    allParams.push(limitNum, offset);
  }

  const [rows] = await db.query(query, allParams);
  return { items: rows, total, page: Number(page), limit: limitNum };
};

// lookupService.js — tambah fungsi baru
const searchBarangJadi = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  const like = `%${keyword || ""}%`;

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total
     FROM tbarang b
     WHERE b.brg_divisi IN (3,4,6)
       AND (b.brg_kode LIKE ? OR b.brg_name LIKE ?)`,
    [like, like],
  );

  const [rows] = await db.query(
    `SELECT
       b.brg_kode AS Kode,
       b.brg_name AS Nama,
       b.brg_ukuran AS Ukuran,
       b.brg_harga AS Harga
     FROM tbarang b
     WHERE b.brg_divisi IN (3,4,6)
       AND (b.brg_kode LIKE ? OR b.brg_name LIKE ?)
     ORDER BY b.brg_name
     LIMIT ? OFFSET ?`,
    [like, like, limitNum, offset],
  );

  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

const getWorkshops = async () => {
  // Sesuai logic FormCreate di Delphi: SELECT DISTINCT pab_kode FROM tpabrik
  const [rows] = await db.query(
    `SELECT DISTINCT pab_kode AS Workshop FROM tpabrik ORDER BY pab_kode`,
  );
  // Kembalikan dalam bentuk array string sederhana agar cocok dengan v-for di Vue
  return rows.map((r) => r.Workshop);
};

// Dapatkan daftar status kepentingan
const getKepentinganSpk = async () => {
  const [rows] = await db.query(
    `SELECT kepentingan FROM tspk_kepentingan ORDER BY kode`,
  );
  return rows.map((r) => r.kepentingan);
};

// Dapatkan daftar keterangan PO
const getKetPo = async () => {
  // Tambahkan 'acc' pada SELECT
  const [rows] = await db.query(`SELECT ket, acc FROM tspk_ketpo`);

  // Kembalikan sebagai array of objects. Tambahkan opsi kosong di awal agar default combobox tidak error
  return [{ ket: "", acc: "N" }, ...rows];
};

// Dapatkan keterangan komponen (untuk Tab Kaosan jika nanti butuh)
const getKetKomponen = async () => {
  const [rows] = await db.query(`SELECT * FROM tketkomponen ORDER BY kode`);
  // Transformasikan sedikit untuk Vue
  return rows.map((r) => ({
    kode: r.kode,
    nama: r.nama,
    pakai: false,
    ket: "",
  }));
};

// --- GET CUST KAOSAN (Dari db retail) ---
const searchCustKaosan = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let whereClause = `WHERE cus_aktif = 0`; // Sesuai Delphi

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (cus_kode LIKE ? OR cus_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM retail.tcustomer ${whereClause}`,
    params,
  );
  const total = countResult[0].total;

  let query = `
    SELECT cus_kode AS Kode, cus_nama AS Nama, cus_alamat AS Alamat 
    FROM retail.tcustomer 
    ${whereClause} 
    ORDER BY cus_nama ASC 
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);

  const [rows] = await db.query(query, params);
  return { items: rows, total, page: Number(page), limit: limitNum };
};

// --- GET SO KAOSAN (Sesuai F1 di edtpesanan Delphi) ---
const searchSoKaosan = async (
  keyword,
  cabKaos,
  page = 1,
  limit = 50,
  joKode = "",
) => {
  if (String(joKode).toUpperCase().includes("BR")) {
    return searchSoBordirKaosan(keyword, page, limit);
  }
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [cabKaos]; // Filter dari frmMenu.CABKAOS

  let whereClause = `WHERE LEFT(h.so_nomor, 3) = ?`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.so_nomor LIKE ? OR c.cus_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM retail.tso_hdr h LEFT JOIN retail.tcustomer c ON c.cus_kode = h.so_cus_kode ${whereClause}`,
    params,
  );
  const total = countResult[0].total;

  let query = `
    SELECT 
      h.so_nomor AS Nomor, 
      DATE_FORMAT(h.so_tanggal, "%d-%m-%Y") AS Tanggal, 
      h.so_cus_kode AS KdCus, 
      c.cus_nama AS Customer, 
      c.cus_alamat AS Alamat 
    FROM retail.tso_hdr h 
    LEFT JOIN retail.tcustomer c ON c.cus_kode = h.so_cus_kode 
    ${whereClause} 
    ORDER BY h.so_nomor DESC 
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);

  const [rows] = await db.query(query, params);
  return { items: rows, total, page: Number(page), limit: limitNum };
};

// --- GET INVOICE DC (Untuk Divisi selain 3) ---
const searchInvDc = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];

  // Sesuai SQL Delphi (F1 edtinvdc)
  let whereClause = `WHERE LEFT(h.inv_nomor, 3) = "KDC" AND h.inv_cus_kode = "K-00530"`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.inv_nomor LIKE ? OR h.inv_ket LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  // Hitung total dengan DISTINCT/GROUP BY logic
  const [countResult] = await db.query(
    `SELECT COUNT(DISTINCT h.inv_nomor) AS total 
     FROM retail.tinv_hdr h 
     LEFT JOIN retail.tinv_dtl d ON d.invd_inv_nomor = h.inv_nomor 
     ${whereClause}`,
    params,
  );
  const total = countResult[0].total;

  let query = `
    SELECT 
      h.inv_nomor AS Nomor, 
      DATE_FORMAT(h.inv_tanggal, "%d-%m-%Y") AS Tanggal, 
      SUM(d.invd_jumlah) AS Qty, 
      h.inv_ket AS Keterangan
    FROM retail.tinv_hdr h
    LEFT JOIN retail.tinv_dtl d ON d.invd_inv_nomor = h.inv_nomor
    ${whereClause}
    GROUP BY h.inv_nomor
    ORDER BY h.inv_nomor DESC
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);

  const [rows] = await db.query(query, params);
  return { items: rows, total, page: Number(page), limit: limitNum };
};

// SO Bordir Kaosan (SO DTF, format KPR.BR.xxxx) — khusus Jenis Order BR
const searchSoBordirKaosan = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  const params = [];

  // Nomor .BR. yang belum dipakai SO manapun
  let whereClause = `WHERE h.sd_nomor LIKE '%.BR.%' AND IFNULL(h.sd_spk_nomor, '') = ''`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.sd_nomor LIKE ? OR h.sd_customer LIKE ? OR c.cus_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total
     FROM retail.tsodtf_hdr h
     LEFT JOIN retail.tcustomer c ON c.cus_kode = h.sd_cus_kode
     ${whereClause}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT
       h.sd_nomor AS Nomor,
       DATE_FORMAT(h.sd_tanggal, "%d-%m-%Y") AS Tanggal,
       h.sd_cus_kode AS KdCus,
       IFNULL(NULLIF(c.cus_nama, ''), h.sd_customer) AS Customer,
       IFNULL(c.cus_alamat, '') AS Alamat
     FROM retail.tsodtf_hdr h
     LEFT JOIN retail.tcustomer c ON c.cus_kode = h.sd_cus_kode
     ${whereClause}
     ORDER BY h.sd_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );

  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- GET SJ MEMO ---
const searchSjMemo = async (keyword, page = 1, limit = 50) => {
  const offset = (Number(page) - 1) * Number(limit);
  let params = [];
  let where = "WHERE 1=1";
  if (keyword) {
    where += " AND (sj_nomor LIKE ? OR c.cus_nama LIKE ?)";
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  const query = `
    SELECT sj_nomor AS Nomor, DATE_FORMAT(sj_tanggal, "%d-%m-%Y") AS Tanggal, 
           sj_cus_kode AS KdCus, c.cus_nama AS Customer 
    FROM tsj_hdr_memo h LEFT JOIN tcustomer c ON h.sj_cus_kode = c.cus_kode 
    ${where} ORDER BY h.sj_tanggal DESC LIMIT ? OFFSET ?`;
  params.push(Number(limit), offset);
  const [rows] = await db.query(query, params);
  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM tsj_hdr_memo h LEFT JOIN tcustomer c ON h.sj_cus_kode = c.cus_kode ${where}`,
    params.slice(0, -2),
  );
  return { items: rows, total };
};

// --- GET MEMO (MAP) ---
const searchMemo = async (keyword, page = 1, limit = 50) => {
  const offset = (Number(page) - 1) * Number(limit);
  let params = [];
  let where = "WHERE mspk_aktif='Y'";
  if (keyword) {
    where +=
      " AND (mspk_nomor LIKE ? OR c.cus_nama LIKE ? OR mspk_nama LIKE ?)";
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }
  const query = `
    SELECT mspk_nomor AS Nomor, v.divisi AS Divisi, c.cus_nama AS Customer, 
           mspk_nama AS Nama, mspk_ukuran AS Ukuran, mspk_kain AS Kain, mspk_finishing AS Finishing 
    FROM tmemospk m LEFT JOIN tcustomer c ON m.mspk_cus_kode = c.cus_kode LEFT JOIN tdivisi v ON v.kode = m.mspk_divisi 
    ${where} ORDER BY m.mspk_nomor DESC LIMIT ? OFFSET ?`;
  params.push(Number(limit), offset);
  const [rows] = await db.query(query, params);
  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM tmemospk m LEFT JOIN tcustomer c ON m.mspk_cus_kode = c.cus_kode ${where}`,
    params.slice(0, -2),
  );
  return { items: rows, total };
};

const searchSpg = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];

  let whereClause = "WHERE 1=1";
  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (i.spgi_spk LIKE ? OR i.spgi_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(DISTINCT i.spgi_spk) AS total
     FROM tspk_gudangitem i
     LEFT JOIN tspk_gudang j ON j.spg_nomor = i.spgi_nomor
     ${whereClause}`,
    params,
  );
  const total = countResult[0].total;

  const dataParams = [...params, limitNum, offset];
  const [rows] = await db.query(
    `SELECT DISTINCT i.spgi_spk AS Nomor,
            DATE_FORMAT(j.spg_tanggal, '%d-%m-%Y') AS Tanggal,
            i.spgi_nama AS Nama,
            i.spgi_kodek AS Kodek
     FROM tspk_gudangitem i
     LEFT JOIN tspk_gudang j ON j.spg_nomor = i.spgi_nomor
     ${whereClause}
     ORDER BY j.date_create DESC
     LIMIT ? OFFSET ?`,
    dataParams,
  );
  return { items: rows, total };
};

// --- GET MPPB ---
const searchMppb = async (keyword, page = 1, limit = 50) => {
  const offset = (Number(page) - 1) * Number(limit);
  let params = [];
  let where = `WHERE mpb_approve="Y" AND mpb_nomor NOT IN (SELECT spk_mppb FROM tspk WHERE spk_mppb<>"")`;
  if (keyword) {
    where += " AND (mpb_nomor LIKE ? OR mpb_nama LIKE ?)";
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  const query = `
  SELECT mpb_nomor AS Nomor, DATE_FORMAT(mpb_tanggal, "%d-%m-%Y") AS Tanggal, 
         mpb_nama AS NamaProduk, mpb_jmlorder AS Jumlah, mpb_ket AS Keterangan 
  FROM tmpb ${where} ORDER BY mpb_nomor DESC LIMIT ? OFFSET ?`;
  params.push(Number(limit), offset);
  const [rows] = await db.query(query, params);
  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM tmpb ${where}`,
    params.slice(0, -2),
  );
  return { items: rows, total };
};

// --- GET HISTORY ALOKASI BY CUSTOMER ---
const getHistoryAlokasi = async (cusKode, page = 1, limit = 20) => {
  if (!cusKode) return { items: [], total: 0 };
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;

  // ⬅ DIUBAH: COUNT(DISTINCT a.alamat, a.kota) itu sebenarnya bug lama
  // (MySQL DISTINCT dengan banyak kolom di dalam COUNT() menghitung
  // kombinasi unik dari alamat DAN kota bersama — tapi biar konsisten
  // dengan SELECT DISTINCT Alamat, Kota, Toko di bawah, hitungannya
  // saya samakan lewat subquery supaya total selalu match jumlah baris
  // yang benar-benar dikembalikan.
  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM (
       SELECT DISTINCT a.alamat, a.kota, a.toko
       FROM talokasi a
       INNER JOIN tspk s ON s.spk_nomor = a.spk_nomor
       INNER JOIN tcustomer c ON c.cus_kode = s.spk_cus_kode
       WHERE a.alamat <> '' AND c.cus_kode = ?
     ) x`,
    [cusKode],
  );

  const [rows] = await db.query(
    `SELECT DISTINCT a.Alamat AS Alamat, a.toko AS Toko, a.kota AS Kota
     FROM talokasi a
     INNER JOIN tspk s ON s.spk_nomor = a.spk_nomor
     INNER JOIN tcustomer c ON c.cus_kode = s.spk_cus_kode
     WHERE a.alamat <> '' AND c.cus_kode = ?
     ORDER BY a.alamat
     LIMIT ? OFFSET ?`,
    [cusKode, limitNum, offset],
  );
  return { items: rows, total };
};

// --- GET BARANG KAOSAN (DC) ---
const searchBarangKaosan = async (keyword, page = 1, limit = 50) => {
  const offset = (Number(page) - 1) * Number(limit);
  let params = [];

  // Filter sesuai Delphi: aktif=0, logstok="Y", kelompok=""
  let where = 'WHERE a.brg_aktif=0 AND a.brg_logstok="Y" AND a.brg_kelompok=""';

  if (keyword) {
    where += ` AND (b.brgd_barcode LIKE ? OR a.brg_kode LIKE ? OR CONCAT(a.brg_jeniskaos, " ", a.brg_tipe, " ", a.brg_lengan, " ", a.brg_jeniskain, " ", a.brg_warna) LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM retail.tbarangdc a INNER JOIN retail.tbarangdc_dtl b ON b.brgd_kode=a.brg_kode ${where}`,
    params,
  );

  // Menggunakan TRIM(CONCAT(...)) sesuai SI agar nama produk utuh
  const query = `
    SELECT b.brgd_barcode AS Barcode, a.brg_kode AS Kode,
           TRIM(CONCAT(a.brg_jeniskaos, " ", a.brg_tipe, " ", a.brg_lengan, " ", a.brg_jeniskain, " ", a.brg_warna)) AS Nama,
           b.brgd_ukuran AS Ukuran
    FROM retail.tbarangdc a
    INNER JOIN retail.tbarangdc_dtl b ON b.brgd_kode=a.brg_kode
    ${where}
    ORDER BY Nama, Barcode
    LIMIT ? OFFSET ?
  `;
  params.push(Number(limit), offset);

  const [rows] = await db.query(query, params);
  return { items: rows, total: countResult[0].total };
};

// --- GET SUPPLIER ---
const searchSupplier = async (
  keyword,
  jenis,
  page = 1,
  limit = 50,
  withRiwayat = false,
  user = null,
) => {
  const limitNum = Number(limit);
  const pakaiRiwayat = withRiwayat && !!(keyword && keyword.trim() !== "");
  const offset = (Number(page) - 1) * limitNum;
  const lihatRek = bolehLihatRekening(user);
  const lihatSup = Number(user?.flags?.lihatSup) === 1;
  let params = [];

  let whereClause = `WHERE sup_aktif = "Y"`;
  if (jenis === "ACCESORIES") whereClause += ` AND sup_accesories = "Y"`;
  else if (jenis === "OBAT") whereClause += ` AND sup_obat = "Y"`;
  else if (jenis === "SPAREPART") whereClause += ` AND sup_sparepart = "Y"`;
  else if (jenis === "ATK/RTK") whereClause += ` AND sup_atk = "Y"`;

  if (keyword && keyword.trim() !== "") {
    // Tanpa hak lihat supplier: cari lewat kode/kota saja, supaya nama
    // tidak bisa ditebak lewat hasil pencarian.
    const kolomCari = lihatSup ? "sup_nama" : "sup_kota";
    whereClause += ` AND (sup_kode LIKE ? OR ${kolomCari} LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const urutDalam = lihatSup ? "sup_nama ASC, sup_kode ASC" : "sup_kode ASC";
  const urutLuar = lihatSup
    ? "s.sup_nama ASC, s.sup_kode ASC"
    : "s.sup_kode ASC";

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tsupplier ${whereClause}`,
    params,
  );

  // Rekening hanya untuk bagian yang berhak (sama dengan Master Supplier).
  // User lain: tanpa JOIN, satu baris per supplier, kolom rekening dikirim kosong
  // supaya bentuk payload ke form pemanggil tidak berubah.
  const kolomRek = lihatRek
    ? `IFNULL(i.supd_bank, '') AS Bank,
       IFNULL(i.supd_rekening, '') AS Rekening,
       IFNULL(i.supd_atasnama, '') AS AtasNama`
    : `'' AS Bank, '' AS Rekening, '' AS AtasNama`;
  const joinRek = lihatRek
    ? `LEFT JOIN tsupplieritem i ON i.supd_kode = s.sup_kode`
    : "";
  const urutRek = lihatRek ? `, i.supd_rekening ASC` : "";

  // Paging per SUPPLIER (bukan per baris rekening): ambil halaman supplier dulu,
  // baru JOIN rekening. Supplier dengan N rekening = N baris, tidak terpotong antar halaman.
  const query = `
    SELECT s.sup_kode AS Kode, s.sup_nama AS Nama, s.sup_alamat AS Alamat, s.sup_kota AS Kota,
           ${kolomRek}
      FROM (
        SELECT sup_kode, sup_nama, sup_alamat, sup_kota
          FROM tsupplier
          ${whereClause}
         ORDER BY ${urutDalam}
         LIMIT ? OFFSET ?
      ) s
      ${joinRek}
     ORDER BY ${urutLuar} ${urutRek}
  `;
  params.push(limitNum, offset);

  let [rows] = await db.query(query, params);

  if (pakaiRiwayat && rows.length) {
    const kodeList = [...new Set(rows.map((r) => r.Kode))];
    rows = terapkanRiwayat(rows, await ambilRiwayat(SUMBER_SUPPLIER, kodeList));
  }

  // Tanpa hak lihat supplier: nama dan alamat dikosongkan (key tetap ada
  // supaya bentuk payload ke form pemanggil tidak berubah).
  if (!lihatSup) {
    rows = rows.map((r) => ({ ...r, Nama: "", Alamat: "" }));
  }

  return {
    // Penanda untuk form: rekening dikosongkan karena user tidak berwenang, bukan karena supplier tak punya rekening
    items: rows.map((r) => ({ ...r, RekeningTerkunci: !lihatRek })),
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- GET PO GREIGE ---
const searchPoGreige = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];

  let whereClause = `WHERE po_jenis = 1`; // 1 = PO Greige

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (po_nomor LIKE ? OR po_keterangan LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tpo_hdr ${whereClause}`,
    params,
  );

  let query = `
    SELECT po_nomor AS Nomor, DATE_FORMAT(po_tanggal, "%d-%m-%Y") AS Tanggal, po_keterangan AS Keterangan 
    FROM tpo_hdr 
    ${whereClause} 
    ORDER BY date_create DESC 
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);

  const [rows] = await db.query(query, params);
  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- GET MKB (MEMO KEBUTUHAN BAHAN) ---
const searchMkb = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let whereClause = `WHERE 1=1`;
  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.mkb_nomor LIKE ? OR h.mkb_spk_nomor LIKE ? OR so.so_nama LIKE ? OR s.spk_nama LIKE ? OR m.mspk_nama LIKE ?)`;
    params.push(
      `%${keyword}%`,
      `%${keyword}%`,
      `%${keyword}%`,
      `%${keyword}%`,
      `%${keyword}%`,
    );
  }
  const [countResult] = await db.query(
    `
    SELECT COUNT(*) AS total 
    FROM tmkb_hdr h
    LEFT JOIN tsalesorder so ON so.so_nomor = h.mkb_spk_nomor
    LEFT JOIN tspk s ON s.spk_nomor = h.mkb_spk_nomor AND s.spk_aktif = "Y"
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.mkb_spk_nomor
    ${whereClause}
  `,
    params,
  );
  let query = `
    SELECT 
      h.mkb_nomor AS Nomor, 
      DATE_FORMAT(h.mkb_tanggal, "%d-%m-%Y") AS Tanggal, 
      h.mkb_spk_nomor AS SPK_Nomor, 
      IFNULL(so.so_nama, IFNULL(s.spk_nama, m.mspk_nama)) AS Nama
    FROM tmkb_hdr h
    LEFT JOIN tsalesorder so ON so.so_nomor = h.mkb_spk_nomor
    LEFT JOIN tspk s ON s.spk_nomor = h.mkb_spk_nomor AND s.spk_aktif = "Y"
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.mkb_spk_nomor
    ${whereClause} 
    ORDER BY h.date_create DESC 
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);
  const [rows] = await db.query(query, params);
  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

const getMkbDetail = async (nomor) => {
  // 1. Validasi Pertama (Cek tmkb_dtl2)
  const [cek1] = await db.query(
    `SELECT mkbd2_po_nomor FROM tmkb_dtl2 WHERE mkbd2_mkb_nomor = ? LIMIT 1`,
    [nomor],
  );

  // 2. Validasi Kedua (Cek tpo_dtl)
  const [cek2] = await db.query(
    `SELECT pod_po_nomor FROM tpo_dtl WHERE pod_mkb_nomor = ? LIMIT 1`,
    [nomor],
  );

  let warning = null;
  if (cek1.length > 0) {
    warning = `MKB tsb sudah di link di MKB dengan No.PO: ${cek1[0].mkbd2_po_nomor}\nYakin akan dilanjutkan?`;
  } else if (cek2.length > 0) {
    warning = `MKB tsb sudah tambah No.PO: ${cek2[0].pod_po_nomor}\nYakin akan dilanjutkan?`;
  }

  // 3. Kueri Utama Detail MKB (1:1 dengan Delphi)
  const query = `
    SELECT 
      d.mkbd_bhn_kode AS Kode,
      b.bhn_name AS Nama,
      b.bhn_name AS NamaExt,
      d.mkbd_bhn_satuan AS Satuan,
      IFNULL(j.bj_nama, "") AS Jenis,
      b.bhn_hargabeli AS Harga,
      IFNULL(g.bg_nama, "") AS Gramasi,
      IFNULL(s.bs_nama, "") AS Seting,
      SUM(d.mkbd_jumlah_po) AS Jumlah,
      h.mkb_spk_nomor AS Spk,
      IFNULL(spk.spk_nama, m.mspk_nama) AS NamaSpk,
      ? AS Mkb
    FROM tmkb_dtl d
    INNER JOIN tmkb_hdr h ON h.mkb_nomor = d.mkbd_mkb_nomor
    LEFT JOIN tbahan b ON b.bhn_kode = d.mkbd_bhn_kode
    LEFT JOIN tbahan_jenis j ON j.bj_kode = LEFT(d.mkbd_bhn_kode, 2)
    LEFT JOIN tbahan_gramasi g ON g.bg_kode = MID(d.mkbd_bhn_kode, 6, 2)
    LEFT JOIN tbahan_setting s ON s.bs_kode = RIGHT(d.mkbd_bhn_kode, 2)
    LEFT JOIN tspk spk ON spk.spk_nomor = h.mkb_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.mkb_spk_nomor
    WHERE h.mkb_nomor = ?
    GROUP BY d.mkbd_bhn_kode
  `;

  // Parameter diisi dua kali karena ada "? AS Mkb" di select dan "? di WHERE"
  const [rows] = await db.query(query, [nomor, nomor]);

  // Tambahkan kalkulasi Total secara on-the-fly untuk mempermudah frontend
  const items = rows.map((r) => ({
    ...r,
    Diskon: 0,
    Total: Number(r.Jumlah || 0) * Number(r.Harga || 0),
  }));

  // Kembalikan items beserta warning (jika ada) agar bisa di-handle konfirmasinya oleh Frontend Vue
  return { items, warning };
};

// --- GET GUDANG BAHAN (gdg_bahan = 4) ---
const searchGudangBahan = async (keyword, page = 1, limit = 50, mode = "") => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];

  // mode "all" = semua gudang (sesuai Delphi col 8 AdvColumnGrid1 PO Jasa)
  // default (tanpa mode) = filter gdg_bahan = 4
  let whereClause = mode === "all" ? "" : `WHERE gdg_bahan = 4`;

  if (keyword && keyword.trim() !== "") {
    whereClause += whereClause
      ? ` AND (gdg_kode LIKE ? OR gdg_nama LIKE ?)`
      : `WHERE (gdg_kode LIKE ? OR gdg_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tgudang ${whereClause}`,
    params,
  );

  let query = `SELECT gdg_kode AS Kode, gdg_nama AS Nama 
               FROM tgudang ${whereClause} 
               ORDER BY gdg_nama LIMIT ? OFFSET ?`;
  params.push(limitNum, offset);

  const [rows] = await db.query(query, params);
  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- GET PO BAHAN BUKA (PO_CLOSE NOT IN 1,9 AND BUKAN GREIGE) ---
const searchPoBahanBuka = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];

  let whereClause = `WHERE po_close NOT IN (1, 9) AND po_jenis <> 1`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (po_nomor LIKE ? OR po_keterangan LIKE ? OR s.sup_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tpo_hdr LEFT JOIN tsupplier s ON po_sup_kode = s.sup_kode ${whereClause}`,
    params,
  );

  let query = `
    SELECT 
      po_nomor AS Nomor, 
      DATE_FORMAT(po_tanggal, "%d-%m-%Y") AS Tanggal, 
      po_keterangan AS Keterangan, 
      IFNULL(s.sup_nama, "") AS Supplier
    FROM tpo_hdr 
    LEFT JOIN tsupplier s ON po_sup_kode = s.sup_kode
    ${whereClause} 
    ORDER BY tpo_hdr.date_create DESC 
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);

  const [rows] = await db.query(query, params);
  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

const searchPermintaanBeliGarmen = async (keyword, jenis) => {
  let params = [];
  let whereClause = `WHERE h.mb_status NOT IN ("CLOSE", "DICLOSE")`;

  if (jenis && jenis !== "ALL") {
    whereClause += ` AND h.mb_jenis = ?`;
    params.push(jenis);
  }

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.mb_nomor LIKE ? OR h.mb_ket LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const query = `
    SELECT h.mb_nomor AS Nomor, DATE_FORMAT(h.mb_tanggal, "%Y-%m-%d") AS Tanggal, 
           h.mb_jenis AS Jenis, h.mb_ket AS Keterangan, h.mb_cab AS Cab
    FROM tgarmenmintabeli_hdr h
    ${whereClause}
    ORDER BY h.mb_nomor DESC
  `;
  const [rows] = await db.query(query, params);
  return { items: rows };
};

// --- GET PO GARMEN (NON-BAHAN) BUKA ---
const searchPoGarmenBuka = async (keyword, jenis, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [jenis];

  // Logic Delphi: h.po_status<>"CLOSE" and h.po_status<>"DICLOSE" and po_jenis=...
  let whereClause = `WHERE po_status <> "CLOSE" AND po_status <> "DICLOSE" AND po_jenis = ?`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (po_nomor LIKE ? OR po_ket LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tgarmenpo_hdr ${whereClause}`,
    params,
  );

  let query = `
    SELECT 
      po_nomor AS Nomor, 
      DATE_FORMAT(po_tanggal, "%d-%m-%Y") AS Tanggal, 
      po_mb_nomor AS NoMinta,
      po_ket AS Keterangan
    FROM tgarmenpo_hdr 
    ${whereClause} 
    ORDER BY po_nomor DESC 
    LIMIT ? OFFSET ?
  `;
  params.push(limitNum, offset);

  const [rows] = await db.query(query, params);
  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

const searchKaryawan = async (
  keyword,
  page = 1,
  limit = 20,
  { jabatan, pabrik, bagian } = {},
) => {
  const offset = (Number(page) - 1) * Number(limit);
  let where = `WHERE kar_status_aktif = 1`;
  const params = [];

  if (keyword) {
    where += ` AND (kar_Nik LIKE ? OR kar_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  if (jabatan) {
    where += ` AND kar_jab_kode = ?`;
    params.push(jabatan);
  }
  if (pabrik) {
    where += ` AND kar_pab_kode = ?`;
    params.push(pabrik);
  }
  if (bagian) {
    // Awalan: "JAHIT" cocok dengan "JAHIT A", tidak dengan "QC JAHIT"
    where += ` AND kar_bagian LIKE ?`;
    params.push(`${bagian}%`);
  }

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM hrd2.tkaryawan ${where}`,
    params,
  );

  params.push(Number(limit), offset);
  const [rows] = await db.query(
    `SELECT kar_Nik AS Nik, kar_nama AS Nama, kar_bagian AS Bagian
     FROM hrd2.tkaryawan ${where} 
     ORDER BY kar_nama ASC 
     LIMIT ? OFFSET ?`,
    params,
  );

  return { items: rows, total, page: Number(page), limit: Number(limit) };
};

// --- GET ALL ACCOUNTS (T-REKENING) ---
const searchAccount = async (
  keyword,
  page = 1,
  limit = 50,
  filterMode,
  jenis,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  const params = [];
  let whereClause = `WHERE 1=1`;

  if (filterMode === "pajak") {
    // Akun potongan voucher: kelompok UM PAJAK / HUTANG PAJAK. Tidak pakai
    // rek_rekening/rek_jp: akun pajak umumnya tanpa nomor rekening dan rek_jp
    // tidak konsisten. Aturan sama dengan validasi server di voucher save.
    whereClause += ` AND rek_isaktif = 0
      AND rek_kol_id IN (
        SELECT kol_id FROM finance.tkelompok
        WHERE kol_nama IN ('UM PAJAK', 'HUTANG PAJAK')
      )`;
  } else if (jenis === "KAS") {
    whereClause += ` AND LEFT(rek_kode,5) = 'A-111'${sqlTanpaInduk()}`;
  } else if (jenis === "BANK") {
    whereClause += ` AND (LEFT(rek_kode,5) = 'A-112' OR LEFT(rek_kode,5) = 'B-211')`;
  } else if (jenis === "ALL") {
    whereClause += sqlTanpaInduk();
  } else {
    whereClause += ` AND rek_rekening <> ""`;
  }

  if (filterMode === "potongan") {
    whereClause += ` AND rek_jp = 1`;
  }

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (rek_kode LIKE ? OR rek_nama LIKE ? OR rek_rekening LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM finance.trekening ${whereClause}`,
    params,
  );

  const query = `
    SELECT
      rek_nama AS Nama,
      rek_kode AS Kode,
      rek_rekening AS Rekening
    FROM finance.trekening
    ${whereClause}
    ORDER BY ${filterMode === "pajak" ? "rek_kode" : "rek_rekening"} ASC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(query, [...params, limitNum, offset]);

  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- LOOKUP SETORAN PEMBAYARAN (GIRO/CASH/TRANSFER/POTONGAN) UNTUK SO ---
const getSetoranPembayaranLookup = async (
  cus_kode,
  tipe,
  q,
  page = 1,
  limit = 50,
) => {
  if (!cus_kode) throw new Error("Customer harus dipilih terlebih dahulu.");

  const offset = (page - 1) * limit;
  let queryParams = [cus_kode];
  let sqlCondition = "WHERE REPLACE(customer, ';', '') = ? ";

  if (tipe && tipe !== "ALL") {
    sqlCondition += " AND kode LIKE ? ";
    queryParams.push(`%${tipe}%`);
  } else {
    sqlCondition +=
      " AND (kode LIKE '%BG%' OR kode LIKE '%CS%' OR kode LIKE '%BT%' OR kode LIKE '%PT%') ";
  }

  if (q) {
    sqlCondition += " AND (nomor LIKE ? OR notes LIKE ?) ";
    queryParams.push(`%${q}%`, `%${q}%`);
  }

  const sqlCount = `SELECT COUNT(*) AS total FROM terima_bayar_debet ${sqlCondition}`;
  const [[{ total }]] = await db.query(sqlCount, queryParams);

  const sql = `
  SELECT 
    nomor                    AS Nomor, 
    kode                     AS KodeBayar,
    tanggal                  AS Tanggal, 
    debet                    AS Nominal, 
    notes                    AS Notes
  FROM terima_bayar_debet
  ${sqlCondition}
  ORDER BY tanggal DESC
  LIMIT ? OFFSET ?
`;

  const [rows] = await db.query(sql, [...queryParams, limit, offset]);
  return { rows, total };
};

const getInvoicePiutang = async (cabang, search = "") => {
  let whereExtra = "";
  let params = [cabang];

  if (search && search.trim() !== "") {
    whereExtra = ` AND (a.inv_nomor LIKE ? OR c.cus_nama LIKE ? OR a.inv_keterangan LIKE ?)`;
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }

  const query = `
    SELECT
      a.inv_nomor                                  AS Nomor,
      DATE_FORMAT(a.inv_tanggal, '%d-%m-%Y')       AS Tanggal,
      c.cus_nama                                    AS Customer,
      a.inv_keterangan                              AS Keterangan
    FROM tinv_hdr a
    INNER JOIN tcustomer c ON c.cus_kode = a.inv_cus_kode
    WHERE a.inv_perush_kode = ?
      AND a.inv_status_otomatis <> 1
      ${whereExtra}
    ORDER BY a.inv_tanggal DESC
    LIMIT 300
  `;

  const [rows] = await db.query(query, params);
  return rows;
};

const getKodeBayar = async () => {
  const [rows] = await db.query(
    `SELECT tt_kode AS kode, tt_nama AS nama FROM tkode_tt ORDER BY tt_kode`,
  );
  return rows;
};

const searchBuktiBayar = async (cabang, kode = "", search = "") => {
  if (!cabang) throw new Error("Cabang wajib diisi.");

  const kodeTrim = (kode || "").trim().toUpperCase();
  let rows = [];

  const fetchRetur = async () => {
    let whereClause = `WHERE a.retj_perush_kode = ?`;
    let params = [cabang];

    if (search && search.trim() !== "") {
      whereClause += ` AND (a.retj_nomor LIKE ? OR a.retj_keterangan LIKE ? OR b.cus_nama LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const query = `
      SELECT
        a.retj_nomor                            AS Nomor,
        DATE_FORMAT(a.retj_tanggal, '%d-%m-%Y') AS Tanggal,
        "RT"                                     AS Kode,
        a.retj_cus_kode                          AS KodeCustomer,
        b.cus_nama                               AS Customer,
        (
          SELECT SUM(retjd_harga * retjd_jumlah *
            IF(a.retj_sts_ppn = 1, ((100 + a.retj_ppn) / 100), 1))
          FROM tretj_dtl
          WHERE retjd_retj_nomor = a.retj_nomor
        )                                        AS Debet,
        a.retj_keterangan                        AS Keterangan
      FROM tretj_hdr a
      INNER JOIN tcustomer b ON a.retj_cus_kode = b.cus_kode
      ${whereClause}
      ORDER BY a.retj_tanggal DESC
      LIMIT 200
    `;
    const [r] = await db.query(query, params);
    return r;
  };

  const fetchNonRetur = async () => {
    let whereClause = `WHERE a.cabang = ?`;
    let params = [cabang];

    if (kodeTrim) {
      whereClause += ` AND a.kode = ?`;
      params.push(kodeTrim);
    }

    if (search && search.trim() !== "") {
      whereClause += ` AND (a.nomor LIKE ? OR a.notes LIKE ? OR b.cus_nama LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const query = `
      SELECT
        a.nomor                            AS Nomor,
        DATE_FORMAT(a.tanggal, '%d-%m-%Y') AS Tanggal,
        a.kode                             AS Kode,
        a.customer                         AS KodeCustomer,
        IFNULL(b.cus_nama, a.customer)     AS Customer,
        a.debet                            AS Debet,
        a.notes                            AS Keterangan
      FROM terima_bayar_debet a
      LEFT JOIN tcustomer b
        ON b.cus_kode = SUBSTRING_INDEX(a.customer, ';', 1)
      ${whereClause}
      ORDER BY a.tanggal DESC
      LIMIT 200
    `;
    const [r] = await db.query(query, params);
    return r;
  };

  if (kodeTrim === "RT") {
    rows = await fetchRetur();
  } else if (kodeTrim) {
    rows = await fetchNonRetur();
  } else {
    const [retur, nonRetur] = await Promise.all([
      fetchRetur(),
      fetchNonRetur(),
    ]);
    rows = [...nonRetur, ...retur].sort(
      (a, b) =>
        new Date(b.Tanggal.split("-").reverse().join("-")) -
        new Date(a.Tanggal.split("-").reverse().join("-")),
    );
    rows = rows.slice(0, 200);
  }

  return rows;
};

const searchHistoryPakaiMaterial = async (
  noMaterial,
  kodeBahan,
  excludeNomor = "",
  keyword = "",
  page = 1,
  limit = 25,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;

  let whereSearch = "";
  const params = [
    noMaterial,
    excludeNomor,
    kodeBahan,
    noMaterial,
    excludeNomor,
    kodeBahan,
  ];

  if (keyword) {
    whereSearch = `AND (x.Nomor LIKE ? OR x.Keterangan LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const baseQuery = `
    FROM (
      SELECT h.mph_nomor        AS Nomor,
             DATE_FORMAT(h.mph_tanggal, '%d-%m-%Y') AS Tgl,
             h.mph_qty_berat    AS Berat,
             h.user_create      AS UserCreate,
             h.user_modified    AS UserModified,
             h.mph_keterangan   AS Keterangan
      FROM tmutasiproduksi_hdr h
      WHERE h.mph_nomaterial = ? AND h.mph_nomor <> ? AND h.mph_bhn_kode = ?
      UNION ALL
      SELECT j.bpj_Nomor,
             DATE_FORMAT(j.bpj_Tanggal, '%d-%m-%Y'),
             j.bpj_qty_berat,
             j.user_create,
             j.user_modified,
             j.bpj_Keterangan
      FROM tbpj_hdr j
      WHERE j.bpj_nomaterial = ? AND j.bpj_nomaterial <> ? AND j.bpj_bhn_kode = ?
    ) x
  `;

  const [[countRow]] = await db.query(
    `SELECT COUNT(*) AS total ${baseQuery} ${whereSearch}`,
    params,
  );
  const total = countRow.total;

  const dataParams = [...params];
  if (keyword) dataParams.push(`%${keyword}%`, `%${keyword}%`);
  dataParams.push(limitNum, offset);

  const [rows] = await db.query(
    `SELECT * ${baseQuery} ${whereSearch} ORDER BY Tgl DESC LIMIT ? OFFSET ?`,
    dataParams,
  );

  return { items: rows, total };
};

// --- SEARCH PO JASA (Untuk modal pilih PO di form BPB Jasa) ---
const searchPoJasa = async (keyword, cab, page = 1, limit = 20) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let whereClause = "WHERE 1=1";
  // PO Jasa MMT (tpojasa_mmt_hdr): hanya yang belum CLOSE
  let mmtWhere = "WHERE m.poe_status <> 'CLOSE'";
  const mmtParams = [];

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.pojh_nomor LIKE ? OR h.pojh_keterangan LIKE ? OR s.sup_nama LIKE ?)`;
    const k = `%${keyword}%`;
    params.push(k, k, k);
    mmtWhere += ` AND (m.poe_nomor LIKE ? OR m.poe_ket LIKE ? OR u.sup_nama LIKE ?)`;
    mmtParams.push(k, k, k);
  }
  if (Array.isArray(cab)) {
    whereClause += ` AND h.pojh_cab IN (?)`;
    params.push(cab);
    mmtWhere += ` AND m.poe_cab IN (?)`;
    mmtParams.push(cab);
  } else if (cab && cab !== "ALL") {
    whereClause += ` AND h.pojh_cab = ?`;
    params.push(cab);
    mmtWhere += ` AND m.poe_cab = ?`;
    mmtParams.push(cab);
  }

  const [countResult] = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM tpojasa_hdr h
          INNER JOIN tsupplier s ON s.sup_kode = h.pojh_sup_kode
          ${whereClause})
       +
       (SELECT COUNT(*) FROM tpojasa_mmt_hdr m
          INNER JOIN tsupplier u ON u.sup_kode = m.poe_sup
          ${mmtWhere}) AS total`,
    [...params, ...mmtParams],
  );
  const total = Number(countResult[0].total);

  const [rows] = await db.query(
    `SELECT Nomor, Tanggal, Keterangan, Supplier, Cab, Jenis FROM (
       SELECT
         h.pojh_nomor     AS Nomor,
         DATE_FORMAT(h.pojh_tanggal, '%Y-%m-%d') AS Tanggal,
         h.pojh_keterangan AS Keterangan,
         s.sup_nama        AS Supplier,
         h.pojh_cab        AS Cab,
         'GARMEN'          AS Jenis,
         h.date_create     AS Dibuat
       FROM tpojasa_hdr h
       INNER JOIN tsupplier s ON s.sup_kode = h.pojh_sup_kode
       ${whereClause}
       UNION ALL
       SELECT
         m.poe_nomor       AS Nomor,
         DATE_FORMAT(m.poe_tanggal, '%Y-%m-%d') AS Tanggal,
         m.poe_ket         AS Keterangan,
         u.sup_nama        AS Supplier,
         m.poe_cab         AS Cab,
         'MMT'             AS Jenis,
         m.date_create     AS Dibuat
       FROM tpojasa_mmt_hdr m
       INNER JOIN tsupplier u ON u.sup_kode = m.poe_sup
       ${mmtWhere}
     ) x
     ORDER BY Dibuat DESC
     LIMIT ? OFFSET ?`,
    [...params, ...mmtParams, limitNum, offset],
  );

  return { items: rows, total, page: Number(page), limit: limitNum };
};

// --- SEARCH REALISASI MINTA PER SPK (Untuk modal No.Material di form BPB Jasa) ---
// Berbeda dengan searchRealisasiMinta yang ada (search global header saja)
// Ini filter per spkNomor + return detail bahan sekaligus
const searchRealisasiMintaBySpk = async (
  spkNomor,
  keyword,
  page = 1,
  limit = 20,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [spkNomor];
  let whereSearch = "";

  if (keyword && keyword.trim() !== "") {
    whereSearch = ` AND (b.bhn_name LIKE ? OR g.gdgp_cab LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total
     FROM tproduksiminta_hdr h
     INNER JOIN tproduksiminta_dtl e ON e.promind_promin_nomor = h.promin_nomor
     LEFT JOIN tbahan b ON b.bhn_kode = e.promind_bhn_kode
     LEFT JOIN tsupplier s ON s.sup_kode = e.promind_sup_kode
     LEFT JOIN tgudangproduksi g ON g.gdgp_kode = h.promin_gdgp_kode
     WHERE h.promin_spk_nomor = ? ${whereSearch}`,
    params,
  );
  const total = countResult[0].total;

  const [rows] = await db.query(
    `SELECT
       h.promin_nomor    AS Nomor,
       DATE_FORMAT(h.promin_tanggal, '%d-%m-%Y') AS Tanggal,
       e.promind_bhn_kode AS kode,
       b.bhn_name        AS JenisKain,
       b.bhn_satuan      AS Satuan,
       e.promind_jumlah - IFNULL((
         SELECT SUM(r.proretd_jumlah)
         FROM tproduksiretur_dtl r
         WHERE r.proretd_nominta = h.promin_nomor
           AND r.proretd_bhn_kode = e.promind_bhn_kode
       ), 0) AS Jumlah,
       e.promind_sup_kode AS Kodesup,
       s.sup_nama         AS NamaSupplier,
       g.gdgp_cab         AS Cab
     FROM tproduksiminta_hdr h
     INNER JOIN tproduksiminta_dtl e ON e.promind_promin_nomor = h.promin_nomor
     LEFT JOIN tbahan b ON b.bhn_kode = e.promind_bhn_kode
     LEFT JOIN tsupplier s ON s.sup_kode = e.promind_sup_kode
     LEFT JOIN tgudangproduksi g ON g.gdgp_kode = h.promin_gdgp_kode
     WHERE h.promin_spk_nomor = ? ${whereSearch}
     ORDER BY h.promin_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );

  return { items: rows, total, page: Number(page), limit: limitNum };
};

// --- GET GUDANG BARANG JADI (untuk STBJ) ---
const getGudangJadi = async (q = "", divisi = 0) => {
  let where = "gdg_jadi <> 0";
  if (divisi === 1 || divisi === 5) where = "gdg_jadi = 1";
  if (divisi === 4) where = "gdg_jadi = 4";

  const params = [];
  if (q) {
    where += ` AND (gdg_kode LIKE ? OR gdg_nama LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }

  const [rows] = await db.query(
    `SELECT gdg_kode AS Kode, gdg_nama AS Nama
     FROM tgudang WHERE ${where} ORDER BY gdg_nama`,
    params,
  );
  return rows;
};

// --- GET GUDANG PRODUKSI KOLI (untuk STBJ, filter KOLI) ---
const getGudangProduksiKoli = async (q = "", cab = "", divisi = 0) => {
  let where = `gdgp_aktif = 0 AND gdgp_nama LIKE '%KOLI%'`;
  if (divisi === 1 || divisi === 5) where += ` AND gdgp_kode = 'GP-001'`;
  else if (cab === "P01") where += ` AND gdgp_cab = 'P01'`;
  else if (cab === "P04") where += ` AND gdgp_cab = 'P04'`;

  const params = [];
  if (q) {
    where += ` AND (gdgp_kode LIKE ? OR gdgp_nama LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }

  const [rows] = await db.query(
    `SELECT gdgp_kode AS Kode, gdgp_nama AS Nama
     FROM tgudangproduksi WHERE ${where} ORDER BY gdgp_nama`,
    params,
  );
  return rows;
};

// --- GET PACKING TERSEDIA (belum ada STBJ, untuk lookup di form) ---
const getPackingTersedia = async (q = "", page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  const params = [];

  let where = `WHERE p.pack_nostbj IS NULL`;
  if (q) {
    where += ` AND (p.pack_nomor LIKE ? OR p.pack_spk_nomor LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM retail.tpacking p ${where}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT p.pack_nomor AS Nomor,
            DATE_FORMAT(p.pack_tanggal, '%d-%m-%Y') AS TglPacking,
            p.pack_spk_nomor AS SPK
     FROM retail.tpacking p
     ${where}
     ORDER BY p.pack_nomor
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );

  return { items: rows, total, page: Number(page), limit: limitNum };
};

const searchInvProforma = async (
  cusKode = "",
  keyword = "",
  page = 1,
  limit = 50,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];

  let where = `WHERE inv_sts_pro = 1`;
  if (cusKode) {
    where += ` AND inv_cus_kode = ?`;
    params.push(cusKode);
  }
  if (keyword) {
    where += ` AND (inv_nomor LIKE ? OR c.cus_nama LIKE ? OR inv_keterangan LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total
     FROM tinv_hdr
     INNER JOIN tcustomer c ON c.cus_kode = inv_cus_kode
     ${where}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT inv_nomor AS Nomor,
            c.cus_nama AS Customer,
            DATE_FORMAT(inv_tanggal, '%d-%m-%Y') AS Tanggal,
            inv_keterangan AS Keterangan
     FROM tinv_hdr
     INNER JOIN tcustomer c ON c.cus_kode = inv_cus_kode
     ${where}
     ORDER BY inv_tanggal DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );
  return { items: rows, total, page: Number(page), limit: limitNum };
};

// --- SEARCH BPB (khusus dari PO) — untuk modal Retur Pembelian Bahan ---
const searchBpbPo = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  // ✅ Replikasi filter Delphi: WHERE bpb_po_nomor<>"" — cuma BPB
  // yang asalnya dari PO yang boleh dipakai buat Retur Pembelian.
  let whereClause = `WHERE h.bpb_po_nomor <> ""`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.bpb_nomor LIKE ? OR s.sup_nama LIKE ? OR h.bpb_keterangan LIKE ?)`;
    const k = `%${keyword}%`;
    params.push(k, k, k);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total
     FROM tbpb_hdr h
     INNER JOIN tsupplier s ON s.sup_kode = h.bpb_sup_kode
     ${whereClause}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT h.bpb_nomor AS Nomor,
            DATE_FORMAT(h.bpb_tanggal, '%d-%m-%Y') AS Tanggal,
            h.bpb_sup_kode AS KdSup,
            s.sup_nama AS Supplier,
            h.bpb_keterangan AS Keterangan
     FROM tbpb_hdr h
     INNER JOIN tsupplier s ON s.sup_kode = h.bpb_sup_kode
     ${whereClause}
     ORDER BY h.bpb_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );

  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- SEARCH BPB (TANPA batasan PO) — buat Pembuatan Barcode Bahan ---
const searchBpb = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let whereClause = `WHERE 1=1`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.bpb_nomor LIKE ? OR s.sup_nama LIKE ? OR h.bpb_keterangan LIKE ?)`;
    const k = `%${keyword}%`;
    params.push(k, k, k);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total
     FROM tbpb_hdr h
     LEFT JOIN tsupplier s ON s.sup_kode = h.bpb_sup_kode
     ${whereClause}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT h.bpb_nomor AS Nomor,
            DATE_FORMAT(h.bpb_tanggal, '%d-%m-%Y') AS Tanggal,
            s.sup_nama AS Supplier,
            h.bpb_keterangan AS Keterangan
     FROM tbpb_hdr h
     LEFT JOIN tsupplier s ON s.sup_kode = h.bpb_sup_kode
     ${whereClause}
     ORDER BY h.bpb_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );

  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- SEARCH RETUR PRODUKSI — buat Pembuatan Barcode Bahan ---
// ⚠️ Belum ketemu filter status pasti dari source Delphi F2-nya,
// jadi sementara tanpa filter tambahan — konfirmasi kalau perlu.
const searchProduksiRetur = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let whereClause = `WHERE 1=1`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (h.proret_nomor LIKE ? OR h.proret_keterangan LIKE ?)`;
    const k = `%${keyword}%`;
    params.push(k, k);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tproduksiretur_hdr h ${whereClause}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT h.proret_nomor AS Nomor,
            DATE_FORMAT(h.proret_tanggal, '%d-%m-%Y') AS Tanggal,
            h.proret_keterangan AS Keterangan
     FROM tproduksiretur_hdr h
     ${whereClause}
     ORDER BY h.proret_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );

  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

// --- SEARCH JASA (internal) ---
// Sesuai Delphi F1 edtjasa (ufrmPOinternal.pas): WHERE jasa_internal="Y"
const searchJasa = async (keyword, page = 1, limit = 50) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  let params = [];
  let whereClause = `WHERE jasa_internal = "Y"`;

  if (keyword && keyword.trim() !== "") {
    whereClause += ` AND (jasa_kode LIKE ? OR jasa_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [countResult] = await db.query(
    `SELECT COUNT(*) AS total FROM tjasa ${whereClause}`,
    params,
  );

  let query = `
    SELECT jasa_kode AS Kode, jasa_nama AS Nama
    FROM tjasa
    ${whereClause}
    ORDER BY jasa_kode ASC
  `;
  if (limitNum > 0) {
    query += ` LIMIT ? OFFSET ?`;
    params.push(limitNum, offset);
  }

  const [rows] = await db.query(query, params);
  return {
    items: rows,
    total: countResult[0].total,
    page: Number(page),
    limit: limitNum,
  };
};

module.exports = {
  searchSpk,
  searchSpkProduksi,
  searchBahan,
  searchCustomer,
  getCabangPabrik,
  searchBagianProduksi,
  getSales,
  getJenisKainMintaHarga,
  getKomponenKain,
  getCetakOptions,
  getTambahanOptions,
  getPerusahaan,
  getPerusahaanByKode,
  getDigitalSign,
  getRekeningPerusahaan,
  getDivisi,
  searchMintaHarga,
  searchJenisOrder,
  searchPenawaran,
  searchPenawaranDetail,
  searchMapGarmen,
  validateMapGarmen,
  searchPoInternal,
  searchPoInternalSpk,
  searchAccesories,
  getKomponen,
  searchMintaBahan,
  searchRealisasiMinta,
  searchRealisasiMintaDetail,
  searchGudangProduksi,
  searchBarangGarmen,
  searchPermintaanBarangGarmen,
  searchPermintaanBarangBpb,
  searchBarangInvProforma,
  searchBarangJadi,
  getWorkshops,
  getKepentinganSpk,
  getKetPo,
  getKetKomponen,
  searchCustKaosan,
  searchSoKaosan,
  searchInvDc,
  searchSoBordirKaosan,
  searchSjMemo,
  searchMemo,
  searchSpg,
  searchMppb,
  getHistoryAlokasi,
  searchBarangKaosan,
  searchSupplier,
  searchPoGreige,
  searchMkb,
  getMkbDetail,
  searchGudangBahan,
  searchPoBahanBuka,
  searchBpbPo,
  searchPermintaanBeliGarmen,
  searchPoGarmenBuka,
  searchKaryawan,
  searchAccount,
  getSetoranPembayaranLookup,
  getInvoicePiutang,
  getKodeBayar,
  searchBuktiBayar,
  searchHistoryPakaiMaterial,
  searchPoJasa,
  searchRealisasiMintaBySpk,
  getGudangJadi,
  getGudangProduksiKoli,
  getPackingTersedia,
  searchInvProforma,
  searchBpb,
  searchProduksiRetur,
  searchJasa,
};
