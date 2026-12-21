const pool = require("../../../config/database");
const { format } = require("date-fns");

/**
 * Service: Get LHK by SPK Nomor (untuk fitur Lacak di FE)
 * Menggabungkan data dari semua kategori LHK:
 * - MMT (tlhk_cetakmmt)
 * - TEKSTIL (tlhk_tekstilmmt)
 * - SUBLIM (tlhk_sublim jenis 'S' + ACC)
 * - SUBLIM_RTR (tlhk_rtr)
 * - FINISHING (tlhk_finishingmmt)
 * - PAPERPRINT (tlhk_sublim jenis 'P')
 */
const getLhkBySpk = async (spkNomor) => {
  const spk = String(spkNomor).trim();
  if (!spk) throw new Error("spkNomor wajib diisi");

  // 1. Ambil info SPK (qty order, nama, panjang, lebar)
  const spkInfo = await getSpkInfo(spk);
  const orderQty = Number(spkInfo?.spk_jumlah || 0);

  // 2. Query semua kategori LHK secara parallel
  const [
    mmtRows,
    tekstilRows,
    sublimRows,
    rtrRows,
    finishingRows,
    paperprintRows,
  ] = await Promise.all([
    getMmtBySpk(spk),
    getTekstilBySpk(spk),
    getSublimBySpk(spk),
    getRtrBySpk(spk),
    getFinishingBySpk(spk),
    getPaperprintBySpk(spk),
  ]);

  // 3. Gabungkan semua detail dengan kategori
  const allDetails = [
    ...mmtRows.map((r) => ({ ...r, Kategori: "MMT" })),
    ...tekstilRows.map((r) => ({ ...r, Kategori: "TEKSTIL" })),
    ...sublimRows.map((r) => ({ ...r, Kategori: "SUBLIM" })),
    ...rtrRows.map((r) => ({ ...r, Kategori: "SUBLIM_RTR" })),
    ...finishingRows.map((r) => ({ ...r, Kategori: "FINISHING" })),
    ...paperprintRows.map((r) => ({ ...r, Kategori: "PAPERPRINT" })),
  ];

  // 4. Hitung total cetak
  const totalCetak = allDetails.reduce(
    (sum, r) => sum + Number(r.Qty_Cetak || 0),
    0
  );

  // 5. Urutkan: MMT, TEKSTIL, SUBLIM, SUBLIM_RTR, FINISHING, PAPERPRINT
  const kategoriOrder = {
    MMT: 1,
    TEKSTIL: 2,
    SUBLIM: 3,
    SUBLIM_RTR: 4,
    FINISHING: 5,
    PAPERPRINT: 6,
  };
  allDetails.sort((a, b) => {
    const oa = kategoriOrder[a.Kategori] || 99;
    const ob = kategoriOrder[b.Kategori] || 99;
    if (oa !== ob) return oa - ob;
    // Secondary sort by tanggal
    return new Date(a.Tanggal) - new Date(b.Tanggal);
  });

  return {
    spk,
    nama: spkInfo?.spk_nama || "-",
    orderQty,
    totalCetak,
    kurangCetak: Math.max(0, orderQty - totalCetak),
    details: allDetails,
  };
};

/**
 * Ambil info SPK dari tspk atau tmemospk
 */
const getSpkInfo = async (spkNomor) => {
  const sql = `
    SELECT spk_nomor, spk_nama, spk_jumlah, spk_panjang, spk_lebar
    FROM tspk WHERE spk_nomor = ?
    UNION ALL
    SELECT mspk_nomor, mspk_nama, mspk_jumlah, mspk_panjang, mspk_lebar
    FROM tmemospk WHERE mspk_nomor = ?
    LIMIT 1
  `;
  const [rows] = await pool.query(sql, [spkNomor, spkNomor]);
  return rows[0] || null;
};

/**
 * MMT Cetak (tlhk_cetakmmt)
 * Note: tlhk_cetakmmt_hdr tidak punya kolom status
 */
const getMmtBySpk = async (spk) => {
  const sql = `
    SELECT 
      h.lch_nomor AS Nomor_LHK,
      DATE_FORMAT(h.lch_tanggal, '%Y-%m-%d') AS Tanggal,
      h.lch_shift AS Shift,
      h.lch_operator AS Operator,
      h.lch_gdg_prod AS Gudang,
      g.gdg_nama AS Nama_Gudang,
      d.lcd_jns_mesin AS Mesin,
      d.lcd_qty_cetak AS Qty_Cetak,
      IFNULL(s.spk_panjang, 0) AS Panjang,
      IFNULL(s.spk_lebar, 0) AS Lebar,
      ROUND(IFNULL(s.spk_panjang, 0) * IFNULL(s.spk_lebar, 0) * IFNULL(d.lcd_qty_cetak, 0), 2) AS Total_m2
    FROM tlhk_cetakmmt_hdr h
    INNER JOIN tlhk_cetakmmt_dtl d ON d.lcd_lch_nomor = h.lch_nomor
    LEFT JOIN (
      SELECT spk_nomor, spk_panjang, spk_lebar FROM tspk
      UNION ALL
      SELECT mspk_nomor, mspk_panjang, mspk_lebar FROM tmemospk
    ) s ON s.spk_nomor = d.lcd_spk_nomor
    LEFT JOIN tGUDANG g ON g.gdg_kode = h.lch_gdg_prod
    WHERE d.lcd_spk_nomor = ?
    ORDER BY h.lch_tanggal, h.lch_nomor, d.lcd_no_urut
  `;
  const [rows] = await pool.query(sql, [spk]);
  return rows;
};

/**
 * TEKSTIL (tlhk_tekstilmmt) - Approval/ACC
 * Uses header shift/operator, detail has ltd_shift for detail-level shift
 */
const getTekstilBySpk = async (spk) => {
  const sql = `
    SELECT 
      h.lth_nomor AS Nomor_LHK,
      DATE_FORMAT(h.lth_tanggal, '%Y-%m-%d') AS Tanggal,
      COALESCE(d.ltd_shift, h.lth_shift, '1') AS Shift,
      h.lth_user_create AS Operator,
      h.lth_gdg_prod AS Gudang,
      g.gdg_nama AS Nama_Gudang,
      d.ltd_jns_mesin AS Mesin,
      d.ltd_qty_cetak AS Qty_Cetak,
      IFNULL(s.spk_panjang, 0) AS Panjang,
      IFNULL(s.spk_lebar, 0) AS Lebar,
      ROUND(IFNULL(s.spk_panjang, 0) * IFNULL(s.spk_lebar, 0) * IFNULL(d.ltd_qty_cetak, 0), 2) AS Total_m2
    FROM tlhk_tekstilmmt_hdr h
    INNER JOIN tlhk_tekstilmmt_dtl d ON d.ltd_lth_nomor = h.lth_nomor
    LEFT JOIN (
      SELECT spk_nomor, spk_panjang, spk_lebar FROM tspk
      UNION ALL
      SELECT mspk_nomor, mspk_panjang, mspk_lebar FROM tmemospk
    ) s ON s.spk_nomor = d.ltd_spk_nomor
    LEFT JOIN tGUDANG g ON g.gdg_kode = h.lth_gdg_prod
    WHERE d.ltd_spk_nomor = ?
      AND h.lth_status = 'POSTED'
    ORDER BY h.lth_tanggal, h.lth_nomor, d.ltd_no_urut
  `;
  const [rows] = await pool.query(sql, [spk]);
  return rows;
};

/**
 * SUBLIM (tlhk_sublim) - Jenis 'S' (Sublim Approval/ACC)
 */
const getSublimBySpk = async (spk) => {
  const sql = `
    SELECT 
      h.lsb_nomor AS Nomor_LHK,
      DATE_FORMAT(h.lsb_tanggal, '%Y-%m-%d') AS Tanggal,
      h.lsb_shift AS Shift,
      h.lsb_user_create AS Operator,
      h.lsb_gdg_kode AS Gudang,
      g.gdg_nama AS Nama_Gudang,
      d.lsbd_lokasi AS Mesin,
      d.lsbd_jumlah AS Qty_Cetak,
      IFNULL(d.lsbd_panjang, 0) AS Panjang,
      IFNULL(d.lsbd_lebar, 0) AS Lebar,
      ROUND(IFNULL(d.lsbd_panjang, 0) * IFNULL(d.lsbd_lebar, 0) * IFNULL(d.lsbd_jumlah, 0), 2) AS Total_m2
    FROM tlhk_sublim_hdr h
    INNER JOIN tlhk_sublim_dtl d ON d.lsbd_lsb_nomor = h.lsb_nomor
    LEFT JOIN tGUDANG g ON g.gdg_kode = h.lsb_gdg_kode
    WHERE d.lsbd_spk_nomor = ?
      AND h.lsb_jenis = 'S'
      AND h.lsb_acc = 'ACC'
    ORDER BY h.lsb_tanggal, h.lsb_nomor, d.lsbd_no_urut
  `;
  const [rows] = await pool.query(sql, [spk]);
  return rows;
};

/**
 * SUBLIM RTR (tlhk_rtr) - Retur/RTR
 * Note: tlhk_rtr_hdr tidak punya kolom lr_shift dan lr_status
 */
const getRtrBySpk = async (spk) => {
  const sql = `
    SELECT 
      h.lr_nomor AS Nomor_LHK,
      DATE_FORMAT(h.lr_tanggal, '%Y-%m-%d') AS Tanggal,
      '1' AS Shift,
      h.lr_user_create AS Operator,
      h.lr_gdg_kode AS Gudang,
      g.gdg_nama AS Nama_Gudang,
      d.lrd_lokasi AS Mesin,
      d.lrd_jumlah AS Qty_Cetak,
      IFNULL(d.lrd_panjang, 0) AS Panjang,
      IFNULL(d.lrd_lebar, 0) AS Lebar,
      ROUND(IFNULL(d.lrd_panjang, 0) * IFNULL(d.lrd_lebar, 0) * IFNULL(d.lrd_jumlah, 0), 2) AS Total_m2
    FROM tlhk_rtr_hdr h
    INNER JOIN tlhk_rtr_dtl d ON d.lrd_lr_nomor = h.lr_nomor
    LEFT JOIN tGUDANG g ON g.gdg_kode = h.lr_gdg_kode
    WHERE d.lrd_spk_nomor = ?
    ORDER BY h.lr_tanggal, h.lr_nomor, d.lrd_no_urut
  `;
  const [rows] = await pool.query(sql, [spk]);
  return rows;
};

/**
 * FINISHING (tlhk_finishingmmt)
 * Menggunakan J_Potong sebagai Qty_Cetak utama
 * Note: tlhk_finishingmmt_hdr tidak punya kolom status
 */
const getFinishingBySpk = async (spk) => {
  const sql = `
    SELECT 
      h.lfh_nomor AS Nomor_LHK,
      DATE_FORMAT(h.lfh_tanggal, '%Y-%m-%d') AS Tanggal,
      h.lfh_shift AS Shift,
      h.lfh_user_create AS Operator,
      h.lfh_gdg_prod AS Gudang,
      g.gdg_nama AS Nama_Gudang,
      '-' AS Mesin,
      d.lfd_j_potong AS Qty_Cetak,
      IFNULL(s.spk_panjang, 0) AS Panjang,
      IFNULL(s.spk_lebar, 0) AS Lebar,
      ROUND(IFNULL(s.spk_panjang, 0) * IFNULL(s.spk_lebar, 0) * IFNULL(d.lfd_j_potong, 0), 2) AS Total_m2
    FROM tlhk_finishingmmt_hdr h
    INNER JOIN tlhk_finishingmmt_dtl d ON d.lfd_lfh_nomor = h.lfh_nomor
    LEFT JOIN (
      SELECT spk_nomor, spk_panjang, spk_lebar FROM tspk
      UNION ALL
      SELECT mspk_nomor, mspk_panjang, mspk_lebar FROM tmemospk
    ) s ON s.spk_nomor = d.lfd_spk_nomor
    LEFT JOIN tGUDANG g ON g.gdg_kode = h.lfh_gdg_prod
    WHERE d.lfd_spk_nomor = ?
    ORDER BY h.lfh_tanggal, h.lfh_nomor, d.lfd_no_urut
  `;
  const [rows] = await pool.query(sql, [spk]);
  return rows;
};

/**
 * PAPERPRINT (tlhk_sublim) - Jenis 'P' (Paperprint/Operator Input Mesin)
 */
const getPaperprintBySpk = async (spk) => {
  const sql = `
    SELECT 
      h.lsb_nomor AS Nomor_LHK,
      DATE_FORMAT(h.lsb_tanggal, '%Y-%m-%d') AS Tanggal,
      h.lsb_shift AS Shift,
      h.lsb_user_create AS Operator,
      h.lsb_gdg_kode AS Gudang,
      g.gdg_nama AS Nama_Gudang,
      d.lsbd_mesin AS Mesin,
      d.lsbd_jumlah AS Qty_Cetak,
      IFNULL(d.lsbd_panjang, 0) AS Panjang,
      IFNULL(d.lsbd_lebar, 0) AS Lebar,
      ROUND(IFNULL(d.lsbd_panjang, 0) * IFNULL(d.lsbd_lebar, 0) * IFNULL(d.lsbd_jumlah, 0), 2) AS Total_m2
    FROM tlhk_sublim_hdr h
    INNER JOIN tlhk_sublim_dtl d ON d.lsbd_lsb_nomor = h.lsb_nomor
    LEFT JOIN tGUDANG g ON g.gdg_kode = h.lsb_gdg_kode
    WHERE d.lsbd_spk_nomor = ?
      AND h.lsb_jenis = 'P'
      AND h.lsb_status = 'POSTED'
    ORDER BY h.lsb_tanggal, h.lsb_nomor, d.lsbd_no_urut
  `;
  const [rows] = await pool.query(sql, [spk]);
  return rows;
};

module.exports = {
  getLhkBySpk,
};