const pool = require("../../../config/database");
const { getRiwayatSpk } = require("../lhk/lhkKoreksiService");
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
        0,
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
    SELECT spk_nomor, spk_nama, spk_jumlah, spk_panjang, spk_lebar,
           spk_finishing AS fin, spk_pjahit AS pjahit, spk_mjahit AS mjahit
    FROM tspk WHERE spk_nomor = ?
    UNION ALL
    SELECT mspk_nomor, mspk_nama, mspk_jumlah, mspk_panjang, mspk_lebar,
           Mspk_finishing, 'N', 'N'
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

// ─────────────────────────────────────────────────────────
// LACAK PER TAHAPAN (dipakai dialog Lacak di LMKP)
// Mengikuti rumus kolom "K-..." di Monitoring LMKP supaya angkanya cocok:
//   kurang = Order - jumlah LHK (dalam) - jumlah luar (PO External / BPB finishing luar)
// Tiap tahapan memuat daftar LHK-nya (nomor, tanggal, shift, operator, mesin, qty, status)
// beserta sisa berjalan, sehingga terlihat LHK mana yang sudah dibuat dan kurangnya di mana.
// ─────────────────────────────────────────────────────────
const SUBLIM_TO_POTONG_P04 = `
  h.mph_gdgtujuan = 'GP001'
  AND (
    h.mph_gdgasal IN ('GP031', 'GPM')
    OR h.mph_kelompok LIKE '%SUBLIM%'
    OR d.mpd_gdgp_asal IN ('GP031', 'GPM')
  )`;

const baris = (r) => ({
    Nomor: r.Nomor,
    Tanggal: r.Tanggal || "",
    Shift: r.Shift ?? "",
    Operator: r.Operator || "",
    Mesin: r.Mesin || "",
    Qty: Number(r.Qty) || 0,
    Status: r.Status || "",
});

const lhkCetak = async (spk, jenis) => {
    let sql;
    if (jenis === "1") {
        sql = `SELECT h.lth_nomor AS Nomor, DATE_FORMAT(h.lth_tanggal,'%Y-%m-%d') AS Tanggal,
                  COALESCE(d.ltd_shift, h.lth_shift) AS Shift, h.lth_user_create AS Operator,
                  d.ltd_jns_mesin AS Mesin, d.ltd_qty_cetak AS Qty, h.lth_status AS Status
           FROM tlhk_tekstilmmt_dtl d INNER JOIN tlhk_tekstilmmt_hdr h ON h.lth_nomor = d.ltd_lth_nomor
           WHERE d.ltd_spk_nomor = ? ORDER BY h.lth_tanggal, h.lth_nomor, d.ltd_no_urut`;
    } else if (jenis === "2") {
        sql = `SELECT h.lsb_nomor AS Nomor, DATE_FORMAT(h.lsb_tanggal,'%Y-%m-%d') AS Tanggal,
                  h.lsb_shift AS Shift, h.lsb_user_create AS Operator,
                  d.lsbd_lokasi AS Mesin, d.lsbd_jumlah AS Qty,
                  CONCAT_WS(' / ', h.lsb_status, h.lsb_acc) AS Status
           FROM tlhk_sublim_dtl d INNER JOIN tlhk_sublim_hdr h ON h.lsb_nomor = d.lsbd_lsb_nomor
           WHERE d.lsbd_spk_nomor = ? ORDER BY h.lsb_tanggal, h.lsb_nomor, d.lsbd_no_urut`;
    } else if (jenis === "3") {
        sql = `SELECT h.lr_nomor AS Nomor, DATE_FORMAT(h.lr_tanggal,'%Y-%m-%d') AS Tanggal,
                  '' AS Shift, h.lr_user_create AS Operator,
                  d.lrd_lokasi AS Mesin, d.lrd_jumlah AS Qty, '' AS Status
           FROM tlhk_rtr_dtl d INNER JOIN tlhk_rtr_hdr h ON h.lr_nomor = d.lrd_lr_nomor
           WHERE d.lrd_spk_nomor = ? ORDER BY h.lr_tanggal, h.lr_nomor, d.lrd_no_urut`;
    } else {
        // 0 (MT/LM) dan 4 (Maklon) sama-sama memakai LHK Cetak MMT
        sql = `SELECT h.lch_nomor AS Nomor, DATE_FORMAT(h.lch_tanggal,'%Y-%m-%d') AS Tanggal,
                  h.lch_shift AS Shift, h.lch_operator AS Operator,
                  d.lcd_jns_mesin AS Mesin, d.lcd_qty_cetak AS Qty, '' AS Status
           FROM tlhk_cetakmmt_dtl d INNER JOIN tlhk_cetakmmt_hdr h ON h.lch_nomor = d.lcd_lch_nomor
           WHERE d.lcd_spk_nomor = ? ORDER BY h.lch_tanggal, h.lch_nomor, d.lcd_no_urut`;
    }
    const [rows] = await pool.query(sql, [spk]);
    return rows.map(baris);
};

const lhkFinishing = async (spk, kolom) => {
    // kolom: lfd_j_seaming | lfd_j_mataayam | lfd_j_coly (daftar putih, bukan input user)
    const [rows] = await pool.query(
        `SELECT h.lfh_nomor AS Nomor, DATE_FORMAT(h.lfh_tanggal,'%Y-%m-%d') AS Tanggal,
            h.lfh_shift AS Shift, h.lfh_user_create AS Operator, '' AS Mesin,
            d.${kolom} AS Qty, IFNULL(h.lfh_acc, '') AS Status
     FROM tlhk_finishingmmt_dtl d INNER JOIN tlhk_finishingmmt_hdr h ON h.lfh_nomor = d.lfd_lfh_nomor
     WHERE d.lfd_spk_nomor = ? AND IFNULL(d.${kolom}, 0) <> 0
     ORDER BY h.lfh_tanggal, h.lfh_nomor, d.lfd_no_urut`,
        [spk],
    );
    return rows.map(baris);
};

const lhkJahit = async (spk) => {
    const [rows] = await pool.query(
        `SELECT h.ljh_nomor AS Nomor, DATE_FORMAT(h.ljh_tanggal,'%Y-%m-%d') AS Tanggal,
            '' AS Shift, h.ljh_user_create AS Operator, IFNULL(h.ljh_team_id, '') AS Mesin,
            d.ljd_qty_jahit AS Qty, '' AS Status
     FROM tlhk_jahit_dtl d INNER JOIN tlhk_jahit_hdr h ON h.ljh_nomor = d.ljd_ljh_nomor
     WHERE d.ljd_spk_nomor = ? AND IFNULL(d.ljd_qty_jahit, 0) <> 0
     ORDER BY h.ljh_tanggal, h.ljh_nomor`,
        [spk],
    );
    return rows.map(baris);
};

const poLuarCetak = async (spk) => {
    const [rows] = await pool.query(
        `SELECT p.poe_nomor AS Nomor, DATE_FORMAT(p.poe_tanggal,'%Y-%m-%d') AS Tanggal,
            '' AS Shift, IFNULL(s.sup_nama, p.poe_sup) AS Operator, 'PO External' AS Mesin,
            p.poe_jumlah AS Qty, p.poe_status AS Status
     FROM tpoexternal_hdr p LEFT JOIN tsupplier s ON s.sup_kode = p.poe_sup
     WHERE p.poe_spk_nomor = ? ORDER BY p.poe_tanggal, p.poe_nomor`,
        [spk],
    );
    return rows.map(baris);
};

const bpbLuarFinishing = async (spk) => {
    const [rows] = await pool.query(
        `SELECT b.bpe_nomor AS Nomor, DATE_FORMAT(b.bpe_tanggal,'%Y-%m-%d') AS Tanggal,
            '' AS Shift, IFNULL(s.sup_nama, b.bpe_sup) AS Operator, 'BPB PO External' AS Mesin,
            b.bpe_finishing AS Qty, '' AS Status
     FROM tbpbpoexternal_hdr b
     LEFT JOIN tpoexternal_hdr p ON p.poe_nomor = b.bpe_po
     LEFT JOIN tsupplier s ON s.sup_kode = b.bpe_sup
     WHERE COALESCE(NULLIF(TRIM(b.bpe_spk_nomor), ''), p.poe_spk_nomor) = ?
       AND IFNULL(b.bpe_finishing, 0) <> 0
     ORDER BY b.bpe_tanggal, b.bpe_nomor`,
        [spk],
    );
    return rows.map(baris);
};

const mutasiP04 = async (spk) => {
    const [rows] = await pool.query(
        `SELECT h.mph_nomor AS Nomor, DATE_FORMAT(h.mph_tanggal,'%Y-%m-%d') AS Tanggal,
            '' AS Shift, '' AS Operator, CONCAT(h.mph_gdgasal, ' > ', h.mph_gdgtujuan) AS Mesin,
            d.mpd_jumlah AS Qty, '' AS Status
     FROM tmutasiproduksi_dtl d INNER JOIN tmutasiproduksi_hdr h ON h.mph_nomor = d.mpd_mph_nomor
     WHERE d.mpd_spk = ? AND ${SUBLIM_TO_POTONG_P04}
     ORDER BY h.mph_tanggal, h.mph_nomor`,
        [spk],
    );
    return rows.map(baris);
};

const getLacakSpk = async (spkNomor, jenisRaw) => {
    const spk = String(spkNomor || "").trim();
    if (!spk) throw new Error("spkNomor wajib diisi");
    const jenis = ["0", "1", "2", "3", "4"].includes(String(jenisRaw))
        ? String(jenisRaw)
        : "0";

    let info = await getSpkInfo(spk);
    let order = Number(info?.spk_jumlah || 0);
    if (jenis === "4") {
        // Maklon: order = total estimasi qty jadi dokumen Maklon (sama dengan LMKP Maklon)
        const [[mk]] = await pool.query(
            `SELECT IFNULL(SUM(IFNULL(j.mkldj_estimasi_qty, 0)), 0) AS qty
       FROM tmaklon_dtl d LEFT JOIN tmaklon_dtl_jadi j ON j.mkldj_mkld_id = d.mkld_id
       WHERE d.mkld_mkl_nomor = ?`,
            [spk],
        );
        order = Number(mk?.qty) || 0;
        info = { spk_nama: `Maklon ${spk}` };
    }
    const [[k]] = await pool.query(
        `SELECT IFNULL(spk_jumlah_kirim, 0) AS kirim FROM tspk WHERE spk_nomor = ?`,
        [spk],
    );
    const kirim = Number(k?.kirim) || 0;

    const bangun = (kode, label, dalam, luar = "") => {
        // Sisa berjalan: mulai dari Order dikurangi yang dikerjakan di luar, lalu per LHK
        let sisa = Math.max(0, order - luar.reduce((s, r) => s + r.Qty, 0));
        const rows = dalam.map((r) => {
            sisa = sisa - r.Qty;
            return { ...r, Sisa: Math.max(0, Math.round(sisa * 100) / 100) };
        });
        const totalDalam = dalam.reduce((s, r) => s + r.Qty, 0);
        const totalLuar = luar.reduce((s, r) => s + r.Qty, 0);
        const kurang = Math.max(
            0,
            Math.round((order - totalDalam - totalLuar) * 100) / 100,
        );
        const lebih = Math.max(
            0,
            Math.round((totalDalam + totalLuar - order) * 100) / 100,
        );
        return {
            kode,
            label,
            target: order,
            dalam: totalDalam,
            luar: totalLuar,
            kurang,
            lebih,
            status: kurang > 0 ? "KURANG" : lebih > 0 ? "LEBIH" : "LENGKAP",
            rows,
            luarRows: luar,
        };
    };

    const tahapan = [];
    const [cetak, poLuar] = await Promise.all([
        lhkCetak(spk, jenis),
        poLuarCetak(spk),
    ]);
    tahapan.push(
        bangun(
            "CETAK",
            "Cetak",
            cetak,
            poLuar,
            poLuar.length
                ? "Cetak luar dihitung dari qty PO External (bukan qty yang sudah diterima)."
                : "",
        ),
    );

    if (jenis === "0" || jenis === "1") {
        const luarFin = await bpbLuarFinishing(spk);
        const catFin =
            "Finishing luar = jumlah finishing di BPB PO External, mengurangi semua tahap finishing.";
        if (jenis === "0") {
            tahapan.push(
                bangun(
                    "SEAMING",
                    "Seaming",
                    await lhkFinishing(spk, "lfd_j_seaming"),
                    luarFin,
                    catFin,
                ),
            );
            tahapan.push(
                bangun(
                    "MATAAYAM",
                    "Mata Ayam",
                    await lhkFinishing(spk, "lfd_j_mataayam"),
                    luarFin,
                    catFin,
                ),
            );
        } else {
            tahapan.push(
                bangun("JAHIT", "Jahit", await lhkJahit(spk), luarFin, catFin),
            );
        }
        tahapan.push(
            bangun(
                "COLY",
                "Coly",
                await lhkFinishing(spk, "lfd_j_coly"),
                luarFin,
                catFin,
            ),
        );
        const [sjRows] = await pool.query(
            `SELECT h.sj_nomor AS Nomor, DATE_FORMAT(h.sj_tanggal,'%Y-%m-%d') AS Tanggal,
                    IFNULL(c.cus_nama, h.sj_cus_kode) AS Operator,
                    IFNULL(g.gdg_nama, h.sj_gdg_kode) AS Gudang,
                    IFNULL(d.sjd_jumlah,0) AS Qty, h.sj_approve AS Appr
             FROM tsj_dtl d
             INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
             LEFT JOIN tcustomer c ON c.cus_kode = h.sj_cus_kode
             LEFT JOIN tgudang g ON g.gdg_kode = h.sj_gdg_kode
             WHERE d.sjd_spk_nomor = ? AND h.sj_status_otomatis = 0
             ORDER BY h.sj_tanggal, h.sj_nomor, d.sjd_nourut`,
            [spk],
        );
        const sjAll = sjRows.map((r) => ({
            Nomor: r.Nomor,
            Tanggal: r.Tanggal,
            Customer: r.Operator,
            Gudang: r.Gudang,
            Qty: Number(r.Qty) || 0,
            Status:
                r.Appr === 1
                    ? "Approved"
                    : r.Appr === 2
                      ? "Batal"
                      : "Belum Approve",
            ok: r.Appr === 1,
        }));
        const sjOk = sjAll.filter((r) => r.ok);
        const kirimSj = sjOk.reduce((t, r) => t + r.Qty, 0);
        let sisaKirim = order;
        const kirimRows = sjAll.map(({ ok, ...r }) => {
            if (ok) sisaKirim -= r.Qty;
            return {
                ...r,
                Sisa: Math.max(0, Math.round(sisaKirim * 100) / 100),
            };
        });
        const kirimDipakai = kirimSj || kirim;
        tahapan.push({
            kode: "KIRIM",
            label: "Kirim (Surat Jalan)",
            target: order,
            dalam: kirimDipakai,
            luar: 0,
            kurang: Math.max(0, order - kirimDipakai),
            lebih: Math.max(0, kirimDipakai - order),
            status:
                kirimDipakai < order
                    ? "KURANG"
                    : kirimDipakai > order
                      ? "LEBIH"
                      : "LENGKAP",
            rows: kirimRows,
            luarRows: [],
        });
    }
    if (jenis === "3") {
        tahapan.push(
            bangun("MUTASI", "Mutasi ke Potong P04", await mutasiP04(spk), []),
        );
    }

    // Finishing yang tidak dipakai SPK (LMKP menampilkan "-") bukan kekurangan.
    const {
        checkSeaming,
        checkMataAyam,
        checkJahit,
    } = require("./laporanLmkpService");
    const fin = info?.fin;
    for (const t of tahapan) {
        const ada = { SEAMING: checkSeaming, MATAAYAM: checkMataAyam }[t.kode];
        const pakai =
            t.kode === "JAHIT"
                ? checkJahit(fin, t.dalam, info?.pjahit, info?.mjahit)
                : ada
                  ? ada(fin, t.dalam)
                  : true;
        if (!pakai) {
            t.status = "TIDAK ADA";
            t.kurang = 0;
            t.lebih = 0;
        }
    }

    return {
        spk,
        nama: info?.spk_nama || "-",
        jenis,
        order,
        tahapan,
    };
};

// Cetak luar untuk Monitoring Cetak: qty yang sudah DITERIMA (Penerimaan PO External).
const bpeCetakLuar = async (spk) => {
    const [rows] = await pool.query(
        `SELECT b.bpe_nomor AS Nomor, DATE_FORMAT(b.bpe_tanggal,'%Y-%m-%d') AS Tanggal,
            '' AS Shift, IFNULL(s.sup_nama, b.bpe_sup) AS Operator,
            CONCAT('Terima PO ', b.bpe_po) AS Mesin, b.bpe_jumlah AS Qty, '' AS Status
         FROM tbpbpoexternal_hdr b
         INNER JOIN tpoexternal_hdr p ON p.poe_nomor = b.bpe_po
         LEFT JOIN tsupplier s ON s.sup_kode = b.bpe_sup
         WHERE p.poe_cab = 'P05'
           AND COALESCE(NULLIF(TRIM(b.bpe_spk_nomor), ''), p.poe_spk_nomor) = ?
         ORDER BY b.bpe_tanggal, b.bpe_nomor`,
        [spk],
    );
    return rows.map(baris);
};

/**
 * Lacak untuk Monitoring Cetak MMT: sumbernya LHK Cetak (Mesin), sama dengan laporan itu.
 * Hanya LHK berstatus POSTED yang dihitung; LHK lain tetap ditampilkan dengan penanda
 * supaya terlihat kenapa angka monitoring berbeda. Kolom Approval = sudah dipakai
 * LHK Approval Cetak atau belum.
 */
const getLacakCetakMesin = async (spkNomor) => {
    const spk = String(spkNomor || "").trim();
    if (!spk) throw new Error("spkNomor wajib diisi");
    const info = await getSpkInfo(spk);
    const order = Number(info?.spk_jumlah || 0);

    const [lhk] = await pool.query(
        `SELECT h.lnomor AS Nomor, DATE_FORMAT(h.ltanggal,'%Y-%m-%d') AS Tanggal,
            h.lshift AS Shift, h.loperator AS Operator, h.lmesin AS Mesin,
            d.ld_total_qtycetak AS Qty, IFNULL(NULLIF(h.lstatus,''),'DRAFT') AS StatusLhk,
            h.lstatus AS StatusRaw,
            (SELECT MAX(c.lcd_lch_nomor) FROM tlhk_cetakmmt_dtl c WHERE c.lcd_lnomor = h.lnomor) AS Approval,
            (SELECT SUM(c.lcd_qty_cetak) FROM tlhk_cetakmmt_dtl c
              WHERE c.lcd_lnomor = h.lnomor AND TRIM(c.lcd_spk_nomor) = ?) AS QtyApproval
         FROM tlhk_mesin_dtl d INNER JOIN tlhk_mesin_hdr h ON h.lnomor = d.ld_lnomor
         WHERE TRIM(d.ld_spk_nomor) = ?
         ORDER BY h.ltanggal, h.lnomor, d.ld_urut`,
        [spk, spk],
    );
    const riwayat = await getRiwayatSpk(spk);
    const luar = await bpeCetakLuar(spk);
    const totalLuar = luar.reduce((t, r) => t + r.Qty, 0);

    let sisa = Math.max(0, order - totalLuar);
    const rows = lhk.map((r) => {
        const dihitung = r.StatusRaw === "POSTED";
        const qty = Number(r.Qty) || 0;
        if (dihitung) sisa -= qty;
        return {
            Nomor: r.Nomor,
            Tanggal: r.Tanggal,
            Shift: r.Shift ?? "",
            Operator: r.Operator || "",
            Mesin: r.Mesin || "",
            Qty: qty,
            Status: dihitung
                ? r.StatusLhk
                : `${r.StatusLhk} (tidak dihitung)`,
            Dihitung: dihitung,
            Approval: r.Approval || "",
            QtyApproval: r.QtyApproval == null ? null : Number(r.QtyApproval),
            Koreksi: riwayat.filter((k) => k.lhkMesin === r.Nomor),
            Sisa: Math.round(Math.max(0, sisa) * 100) / 100,
        };
    });
    // LHK Mesin yang sudah dihapus tapi masih punya jejak koreksi
    const nomorAda = new Set(rows.map((r) => r.Nomor));
    const koreksiYatim = riwayat.filter((k) => !nomorAda.has(k.lhkMesin));
    const dalam = rows.filter((r) => r.Dihitung).reduce((t, r) => t + r.Qty, 0);
    const tdkDihitung = rows.filter((r) => !r.Dihitung).reduce((t, r) => t + r.Qty, 0);
    const selisih = Math.round((order - dalam - totalLuar) * 100) / 100;

    return {
        spk,
        nama: info?.spk_nama || "",
        order,
        dalam,
        luar: totalLuar,
        kurang: Math.max(0, selisih),
        lebih: Math.max(0, -selisih),
        tidakDihitung: tdkDihitung,
        belumApproval: rows.filter((r) => r.Dihitung && !r.Approval).reduce((t, r) => t + r.Qty, 0),
        status: selisih > 0 ? "KURANG" : selisih < 0 ? "LEBIH" : "LENGKAP",
        rows,
        luarRows: luar,
        koreksiYatim,
    };
};

module.exports = {
    getLhkBySpk,
    getLacakSpk,
    getLacakCetakMesin,
};
