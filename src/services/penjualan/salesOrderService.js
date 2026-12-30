const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");

// ============================================================
// HELPER: cari lokasi fisik SO — "new" (tsalesorder) atau
// "legacy" (tspk, data lama pre-migrasi). Dipakai oleh semua
// fungsi tulis (delete/close/pin/approve) supaya tau harus
// UPDATE/DELETE ke tabel yang mana.
// ============================================================
const resolveSoLocation = async (nomor) => {
  const [rows] = await db.query(
    `SELECT 'new' AS src FROM tsalesorder WHERE so_nomor = ?
     UNION ALL
     SELECT 'legacy' AS src FROM tspk WHERE spk_nomor = ? AND spk_is_so = 1
     LIMIT 1`,
    [nomor, nomor],
  );
  return rows[0]?.src || null;
};

// ============================================================
// LOCK SO KAOSAN SETELAH APPROVE CMO
// SO divisi 3 yang sudah di-approve CMO (so_cmo / spk_cmo terisi)
// hanya boleh diubah oleh CMO divisi 3 (isCmo3). Berlaku juga untuk
// SO lama di tspk. isCmo3 default false → gagal tertutup (diblok).
// ============================================================
const pastikanSoBolehDiubah = async (nomor, isCmo3 = false) => {
  if (isCmo3 === true) return;

  const loc = await resolveSoLocation(nomor);
  if (!loc) return; // "tidak ditemukan" ditangani caller

  const [rows] =
    loc === "new"
      ? await db.query(
          `SELECT so_divisi AS divisi, so_cmo AS cmo FROM tsalesorder WHERE so_nomor = ?`,
          [nomor],
        )
      : await db.query(
          `SELECT spk_divisi AS divisi, spk_cmo AS cmo FROM tspk WHERE spk_nomor = ?`,
          [nomor],
        );
  const r = rows[0];
  if (!r) return;

  if (
    String(r.divisi || "").charAt(0) === "3" &&
    String(r.cmo || "").trim() !== ""
  ) {
    throw new Error(
      "SO divisi Kaosan yang sudah di-approve CMO hanya bisa diubah oleh CMO.",
    );
  }
};

const isValidDateStr = (s) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s);
  if (isNaN(d.getTime())) return false;
  const year = Number(s.substring(0, 4));
  return year >= 2000 && year <= 2100; // sesuaikan batas wajar bisnis
};

// --- GET BROWSE LIST ---
// Sumber "s" adalah UNION ALL: SO lama (tspk, spk_is_so=1) + SO baru
// (tsalesorder), kolom di-alias supaya namanya identik dengan tspk
// asli — sehingga seluruh JOIN & SELECT di bawah TIDAK perlu diubah.
const getBrowseList = async (filters) => {
  const {
    startDate,
    endDate,
    workshop,
    customer,
    userCabang,
    userKode,
    userDivisi,
    userBagian,
    isCmo,
    isCmo3,
    canLihatCus,
    canLihatHarga,
  } = filters;

  if (!isValidDateStr(startDate) || !isValidDateStr(endDate)) {
    throw new Error("Rentang tanggal tidak valid.");
  }
  if (new Date(startDate) > new Date(endDate)) {
    throw new Error("Tanggal awal tidak boleh lebih besar dari tanggal akhir.");
  }

  // ⚡ OPTIMASI: startDate dipakai juga sebagai lower-bound filter untuk
  // subquery agregat sjChk/mp/bpj — supaya MySQL tidak scan SELURUH
  // histori tsj_dtl/tmutasiproduksi_dtl/tbpj_dtl, cukup baris yang
  // tanggalnya >= awal periode laporan. Aman selama aktivitas
  // produksi/pengiriman untuk sebuah SPK/SO selalu terjadi PADA ATAU
  // SETELAH tanggal SPK/SO itu sendiri (sudah >= startDate karena
  // SPK/SO-nya sendiri difilter begitu di UNION di bawah). ⚠️ Perlu
  // diverifikasi dulu terhadap data riil sebelum dianggap final — lihat
  // query pembanding di komentar service ini / dokumentasi terkait.
  let params = [
    startDate,
    endDate, // sumber tspk (legacy)
    startDate,
    endDate, // sumber tsalesorder
    startDate, // k: tlhkdesign_status.lds_tgl >= ?
    startDate, // l: tlhk_cetakmmt_hdr.lch_tanggal >= ?
    startDate, // ppic: SPK PPIC turunan tidak mungkin dibuat sebelum tanggal SO sumbernya
    startDate, // sjChk: tsj_hdr.sj_tanggal >= ?
    startDate, // stbjChk: tstbj_hdr.stbj_tanggal >= ?
  ];

  let whereClause = `WHERE 1=1`;

  if (workshop && workshop !== "ALL" && workshop !== "") {
    whereClause += ` AND y.spk_cab = ?`;
    params.push(workshop);
  }
  if (customer) {
    whereClause += ` AND y.spk_cus_kode = ?`;
    params.push(customer);
  }

  const SPECIAL_SUBLIM_USERS = ["EKAMMT", "ESTI", "FADLY"];
  const SEMUA_DIVISI_USERS = ["ADMIN"];

  const KAOSAN_ONLY_USERS = ["LUTFI", "ESTU"];
  const isCmoDivisi3 = KAOSAN_ONLY_USERS.includes(userKode) ? 1 : 0;
  const isCmoDivisi3Extra = isCmo3 === true ? 1 : 0;
  const isCabangPusat = !userCabang || userCabang === "HO-";

  if (userKode && SPECIAL_SUBLIM_USERS.includes(userKode)) {
    // Bisa lihat SO cabangnya sendiri, DITAMBAH SO workshop manapun
    // yang statusnya sublim (spk_sublim = 'Y'), lepas dari cabang.
    whereClause += ` AND (y.spk_cab = ? OR y.spk_sublim = 'Y')`;
    params.push(userCabang || "");
  } else if (isCmoDivisi3 && isCabangPusat) {
    whereClause += ` AND LEFT(y.spk_divisi, 1) = '3'`;
  } else if (
    userCabang &&
    userCabang !== "HO-" &&
    userCabang !== "ADMIN" &&
    userCabang !== "" &&
    userKode !== "DINDUN" &&
    userKode !== "ANTA"
  ) {
    const isGudang = (userBagian || "").toUpperCase() === "GUDANG";
    const isDonaExtraCab = userKode === "DONADONG" ? 1 : 0;
    const isDonaDivisi4 = userKode === "DONADONG" ? 1 : 0;
    const isMdiP01 = userKode === "MDI" ? 1 : 0;

    if (isGudang) {
      whereClause += ` AND (y.spk_cab = ? OR y.spk_cab = "" OR y.spk_cab IS NULL OR y.user_create = ? OR (LEFT(y.spk_divisi, 1) = '3' AND ? = 1) OR y.spk_cab IN ('P01','P04') OR (y.spk_cab = 'P05' AND ? = 1) OR (TRIM(y.spk_workshop) = 'P01' AND ? = 1) OR (LEFT(y.spk_divisi, 1) = '4' AND y.spk_cab IN ('P01','P04') AND ? = 1))`;
    } else {
      whereClause += ` AND (y.spk_cab = ? OR y.spk_cab = "" OR y.spk_cab IS NULL OR y.user_create = ? OR (LEFT(y.spk_divisi, 1) = '3' AND ? = 1) OR (y.spk_cab = 'P05' AND ? = 1) OR (TRIM(y.spk_workshop) = 'P01' AND ? = 1) OR (LEFT(y.spk_divisi, 1) = '4' AND y.spk_cab IN ('P01','P04') AND ? = 1))`;
    }
    params.push(
      userCabang,
      userKode || "",
      isCmoDivisi3Extra,
      isDonaExtraCab,
      isMdiP01,
      isDonaDivisi4,
    );
  }

  const custNameCol = canLihatCus
    ? "c.cus_nama AS Customer,"
    : "NULL AS Customer,";
  // Customer prioritas = aturan checkHakTopUrgent (omzet ATAU flag cus_* per divisi).
  // Omzet dihitung sekali per grup customer lewat JOIN omzetJoin di bawah,
  // bukan getOmzet() per baris. JOIN hanya dipasang kalau kolom Customer boleh dilihat.
  const custPrioCol = canLihatCus
    ? `IF(
         IFNULL(om.ini, 0) > 250000000 OR IFNULL(om.lalu, 0) > 100000000
         OR (c.cus_prioritas = 'Y' AND (
              (LEFT(y.spk_divisi, 1) = '1' AND c.cus_spanduk = 'Y')
           OR (LEFT(y.spk_divisi, 1) = '5' AND c.cus_mmt = 'Y')
           OR (LEFT(y.spk_divisi, 1) IN ('4', '6') AND c.cus_garmen = 'Y')
         )),
         1, 0) AS CusPrioritas,`
    : "0 AS CusPrioritas,";
  const omzetJoin = canLihatCus
    ? `LEFT JOIN (
        SELECT m.root,
               SUM(IF(pd.tanggal >= CONCAT(YEAR(CURDATE()), '-01-01'), pd.debet, 0)) AS ini,
               SUM(IF(pd.tanggal <  CONCAT(YEAR(CURDATE()), '-01-01'), pd.debet, 0)) AS lalu
        FROM (
          SELECT cus_kode, cus_kodei AS root FROM tcustomer WHERE IFNULL(cus_kodei, '') <> ''
          UNION
          SELECT cus_kode, cus_kode AS root FROM tcustomer
        ) m
        INNER JOIN piutang_debet pd ON pd.customer = m.cus_kode
        WHERE pd.flag = 0
          AND pd.tanggal >= CONCAT(YEAR(CURDATE()) - 1, '-01-01')
          AND pd.tanggal <  CONCAT(YEAR(CURDATE()) + 1, '-01-01')
        GROUP BY m.root
      ) om ON om.root = IFNULL(NULLIF(c.cus_kodei, ''), y.spk_cus_kode)`
    : "";
  const groupCusCol = canLihatCus
    ? 'IFNULL(c1.cus_nama, "") AS GroupCustomer,'
    : "NULL AS GroupCustomer,";
  const hargaCol = canLihatHarga ? "y.spk_harga AS Harga," : "NULL AS Harga,";

  const query = `
    SELECT x.*
    FROM (
      SELECT
        y.spk_nomor AS Nomor, y.user_create AS MO, y.spk_cmo AS CMO,
        y.spk_cmo_tanggal AS TglApproveCmo,
        y.spk_tanggal AS Tanggal, y.spk_dateline AS Dateline,
        y.spk_statuskerja AS Kepentingan, v.divisi AS Divisi,
        IF(LEFT(y.spk_divisi, 1) = '3' AND IFNULL(y.spk_cmo, '') <> '', 1, 0) AS KunciCmo,
        y.spk_cus_kode AS KodeCustomer, ${custNameCol} ${custPrioCol}
        y.spk_nama AS Nama, y.spk_ukuran AS Ukuran,
        y.spk_cab AS Cab, TRIM(y.spk_workshop) AS Workshop,
        y.spk_pending AS Pending, y.spk_ketpending AS KetPending,
        y.spk_tipe AS Tipe, y.spk_panjang AS Panjang,
        y.spk_lebar AS Lebar, y.spk_gramasi AS Gramasi,
        y.spk_kain AS Kain, y.spk_finishing AS Finishing,
        ${hargaCol}
        y.date_create AS Created, y.spk_jumlah AS Pesan,
        IF(ppic.spk_nomor IS NOT NULL, IFNULL(ppic.spk_jumlah_kirim, 0), y.spk_jumlah_kirim) AS Kirim,
        (y.spk_jumlah - IF(ppic.spk_nomor IS NOT NULL, IFNULL(ppic.spk_jumlah_kirim, 0), y.spk_jumlah_kirim)) AS Kurang,
        sl.sal_nama AS Sales, ${groupCusCol}
        y.spk_nomor_po AS PO, y.spk_ketpo AS KetPO,
        y.spk_tgl_po AS DatePO, y.spk_DatelinePO AS DatelinePO,
        IF(y.spk_close=1 OR IFNULL(ppic.spk_close, 0)=1, 
          IF(ppic.spk_nomor IS NOT NULL, "Closed (PPIC)", "Closed"), 
          "Open") AS Status,
        y.spk_close_alasan AS AlasanClose, y.spk_pen_nomor AS NoPenawaran,
        y.spk_memo AS MAP, y.spk_repeat AS 'Repeat', y.spk_aktif AS Aktif,
        y.spk_is_so AS is_so,
        IFNULL(ppic.spk_nomor, "") AS SpkPpic,
        DATE_FORMAT(ppic.spk_tanggal, '%Y-%m-%d') AS TglSpkPpic,
        IFNULL(ppic.spk_close, 0) AS SpkPpicClose, 
        IFNULL(pin5.pin_acc, "") AS pin_acc,
        IFNULL(pin5.pin_dipakai, "") AS pin_dipakai,
        IFNULL(IF(pin5.pin_acc="" AND pin5.pin_dipakai="","WAIT",IF(pin5.pin_acc="Y" AND pin5.pin_dipakai="","ACC",IF(pin5.pin_acc="N","TOLAK",""))), "") AS Ngedit,
        IF(y.spk_divisi=5 AND (LENGTH(y.spk_repeat)>5 OR LENGTH(y.spk_memo)>5), l.lch_tanggal, k.lds_tgl) AS Design_Tanggal,
        k.lds_user AS Design_User, k.lds_note AS Design_Note,
        y.spk_newdesign AS Design_Baru, y.spk_designdone AS Design_Done,
        y.spk_keterangan AS Keterangan, y.spk_invdc AS 'Pesanan/Invoice',
        y.spk_ketbatal AS StsPembatalan,
        IFNULL(pdSo.pd_nomor, IFNULL(pdMap.pd_nomor, "")) AS PdNomor,
        IF(ppic.spk_nomor IS NOT NULL, 1, 0) AS HasSpkPpic,
        IF(sjChk.sjd_spk_nomor IS NOT NULL OR stbjChk.stbjd_spk_nomor IS NOT NULL, 1, 0) AS HasSj,

        IFNULL(ppic.spk_jumlah_jadi, 0) AS Jadi,
        IFNULL(ppic.spk_cetak_count, 0) AS CetakCount,
        IFNULL(pinCetak.status, "") AS CetakApprovalStatus,

        CONCAT_WS(',',
          NULLIF(apv.jenis, ''),
          IF(y.spk_ketbatal = 'PENGAJUAN', 'BATAL', NULL)
        ) AS PerluApproval

      FROM (
        SELECT
          spk_nomor, user_create, spk_cmo, NULL AS spk_cmo_tanggal, spk_tanggal, spk_dateline, spk_statuskerja,
          spk_divisi, spk_cus_kode, spk_nama, spk_ukuran, spk_cab, spk_workshop,
          spk_pending, spk_ketpending, spk_tipe, spk_panjang, spk_lebar, spk_gramasi,
          spk_kain, spk_finishing, spk_harga, date_create, spk_jumlah, spk_jumlah_kirim,
          spk_jumlah_jadi, spk_cetak_count, spk_sal_kode,
          spk_nomor_po, spk_ketpo, spk_tgl_po, spk_DatelinePO, spk_close, spk_close_alasan,
          spk_pen_nomor, spk_memo, spk_repeat, spk_aktif, spk_pinjo, spk_accpending,
          spk_mppb, spk_newdesign, spk_designdone, spk_keterangan, spk_invdc, spk_is_so,
          spk_ketbatal, spk_sublim, NULL AS spk_lhk_nomor
        FROM tspk
        WHERE spk_tanggal >= CONCAT(?, ' 00:00:00') AND spk_tanggal <= CONCAT(?, ' 23:59:59')
          AND (
            (spk_is_so = 1 AND spk_nomor LIKE 'SO-%')
            OR (
              spk_is_so = 0
              AND spk_nomor NOT LIKE 'SO-%'
              AND (spk_so_ref IS NULL OR spk_so_ref = '')
            )
          )
        UNION ALL
        SELECT
          so_nomor AS spk_nomor, user_create, so_cmo AS spk_cmo, so_cmo_tanggal AS spk_cmo_tanggal,
          so_tanggal AS spk_tanggal,
          so_dateline AS spk_dateline, so_statuskerja AS spk_statuskerja,
          so_divisi AS spk_divisi, so_cus_kode AS spk_cus_kode, so_nama AS spk_nama,
          so_ukuran AS spk_ukuran, so_cab AS spk_cab, so_workshop AS spk_workshop,
          so_pending AS spk_pending, so_ketpending AS spk_ketpending, so_tipe AS spk_tipe,
          so_panjang AS spk_panjang, so_lebar AS spk_lebar, so_gramasi AS spk_gramasi,
          so_kain AS spk_kain, so_finishing AS spk_finishing, so_harga AS spk_harga,
          date_create, so_jumlah AS spk_jumlah, so_jumlah_kirim AS spk_jumlah_kirim,
          NULL AS spk_jumlah_jadi, NULL AS spk_cetak_count,
          so_sal_kode AS spk_sal_kode,
          so_nomor_po AS spk_nomor_po, so_ketpo AS spk_ketpo, so_tgl_po AS spk_tgl_po,
          so_datelinepo AS spk_DatelinePO, so_close AS spk_close, so_close_alasan AS spk_close_alasan,
          so_pen_nomor AS spk_pen_nomor, so_memo AS spk_memo, so_repeat AS spk_repeat,
          so_aktif AS spk_aktif, so_pinjo AS spk_pinjo, so_accpending AS spk_accpending,
          so_mppb AS spk_mppb, so_newdesign AS spk_newdesign, so_designdone AS spk_designdone,
          so_keterangan AS spk_keterangan, so_invdc AS spk_invdc, 1 AS spk_is_so,
          so_ketbatal AS spk_ketbatal, so_sublim AS spk_sublim, so_lhk_nomor AS spk_lhk_nomor
        FROM tsalesorder
        WHERE so_tanggal >= CONCAT(?, ' 00:00:00') AND so_tanggal <= CONCAT(?, ' 23:59:59')
      ) y
      LEFT JOIN tcustomer c ON y.spk_cus_kode = c.cus_kode
      LEFT JOIN tcustomer c1 ON c.cus_kodei = c1.cus_kode
      LEFT JOIN tsales sl ON y.spk_sal_kode = sl.sal_kode
      LEFT JOIN tdivisi v ON y.spk_divisi = v.kode
      LEFT JOIN (SELECT lds_spk, lds_user, MAX(lds_tgl) AS lds_tgl, lds_note FROM tlhkdesign_status WHERE UPPER(lds_status)="DONE" AND lds_tgl >= ? GROUP BY lds_spk) k ON k.lds_spk = y.spk_nomor
      LEFT JOIN (SELECT lcd_spk_nomor, SUM(IFNULL(lcd_qty_Cetak,0)) AS lcd_qty_Cetak, MIN(lch_tanggal) AS lch_tanggal FROM tlhk_cetakmmt_dtl INNER JOIN tlhk_cetakmmt_hdr ON (lch_nomor=lcd_lch_nomor) WHERE lch_tanggal >= ? GROUP BY 1) l ON l.lcd_spk_nomor = CONVERT(y.spk_nomor USING latin1)
      
      LEFT JOIN tspk ppic 
        ON ppic.spk_is_so = 0 
        AND ppic.spk_so_ref = CONVERT(y.spk_nomor USING latin1)
        AND ppic.spk_tanggal >= ?
      
      -- pin_acc/Ngedit — sebelumnya 2 correlated subquery per baris, sekarang 1 JOIN
      LEFT JOIN (
        SELECT pin_nomor, pin_acc, pin_dipakai FROM (
          SELECT pin_nomor, pin_acc, pin_dipakai,
                ROW_NUMBER() OVER (
                  PARTITION BY pin_nomor
                  ORDER BY pin_tgl_minta DESC, pin_urut DESC, pin_jenis
                ) AS rn
          FROM tspk_pin5 WHERE pin_trs = "SO"
        ) t WHERE rn = 1
      ) pin5 ON pin5.pin_nomor = CONVERT(y.spk_nomor USING latin1)

      -- status approval cetak ulang — dipakai untuk SPK PPIC turunan
      LEFT JOIN (
        SELECT p1.pin_nomor,
          IF(p1.pin_acc="Y" AND p1.pin_dipakai="", "ACC_READY",
            IF(p1.pin_acc="", "WAIT", IF(p1.pin_acc="N", "TOLAK", ""))) AS status
        FROM tspk_pin5 p1
        INNER JOIN (
          SELECT pin_nomor, MAX(pin_urut) AS max_urut
          FROM tspk_pin5 WHERE pin_trs = "SPK CETAK ULANG" GROUP BY pin_nomor
        ) p2 ON p2.pin_nomor = p1.pin_nomor AND p2.max_urut = p1.pin_urut
        WHERE p1.pin_trs = "SPK CETAK ULANG"
      ) pinCetak ON pinCetak.pin_nomor = ppic.spk_nomor

      -- cek sudah ada SJ — 1 row per spk kalau ada minimal 1 SJ
      LEFT JOIN (
        SELECT DISTINCT sjd_spk_nomor
        FROM tsj_dtl
        INNER JOIN tsj_hdr ON sj_nomor = sjd_sj_nomor
        WHERE sj_tanggal >= ?
      ) sjChk ON sjChk.sjd_spk_nomor = IFNULL(ppic.spk_nomor, CONVERT(y.spk_nomor USING latin1))

      LEFT JOIN (
        SELECT DISTINCT d.STBJD_SPK_Nomor AS stbjd_spk_nomor
        FROM tstbj_dtl d
        INNER JOIN tstbj_hdr h ON h.stbj_nomor = d.STBJD_STBJ_Nomor
        WHERE h.stbj_tanggal >= ?
      ) stbjChk ON stbjChk.stbjd_spk_nomor = IFNULL(ppic.spk_nomor, CONVERT(y.spk_nomor USING latin1))

      LEFT JOIN (
        SELECT so_map_nomor, MIN(pd_nomor) AS pd_nomor
        FROM vlink_desain GROUP BY so_map_nomor
      ) pdSo ON pdSo.so_map_nomor = CONVERT(y.spk_nomor USING utf8mb4)
      LEFT JOIN (
        SELECT so_map_nomor, MIN(pd_nomor) AS pd_nomor
        FROM vlink_desain GROUP BY so_map_nomor
      ) pdMap ON y.spk_memo IS NOT NULL AND y.spk_memo <> ''
        AND pdMap.so_map_nomor = CONVERT(y.spk_memo USING utf8mb4)
            -- SO yang masih menunggu approval (pending = acc kosong), 1 baris per SO.
      -- Definisi sama dengan approvalService.refreshSoAktif.
      LEFT JOIN (
        SELECT nomor, GROUP_CONCAT(DISTINCT jenis ORDER BY jenis SEPARATOR ',') AS jenis
        FROM (
          SELECT CONVERT(cusp_nomor USING utf8mb4) AS nomor, 'PIUTANG' AS jenis
          FROM (
            SELECT cusp_nomor, cusp_acc,
                   ROW_NUMBER() OVER (PARTITION BY cusp_nomor ORDER BY cusp_tgl_minta DESC) AS rn
            FROM tcustomer_pin
          ) t1 WHERE rn = 1 AND cusp_acc = ''
          UNION ALL
          SELECT CONVERT(pin_nomor USING utf8mb4), 'HARGA0'
          FROM tspk_pin WHERE pin_acc = ''
          UNION ALL
          SELECT CONVERT(pin_nomor USING utf8mb4), 'PRIORITAS'
          FROM tspk_pin_prioritas WHERE pin_acc = ''
          UNION ALL
          SELECT CONVERT(pin_nomor USING utf8mb4), 'NOPO'
          FROM (
            SELECT pin_nomor, pin_acc,
                   ROW_NUMBER() OVER (PARTITION BY pin_nomor ORDER BY pin_urut DESC) AS rn
            FROM tspk_pin5 WHERE pin_trs = 'SO' AND pin_jenis = 'NOPO'
          ) t2 WHERE rn = 1 AND pin_acc = ''
          UNION ALL
          SELECT CONVERT(pin_nomor USING utf8mb4), 'GANTI'
          FROM (
            SELECT pin_nomor, pin_acc, pin_dipakai,
                   ROW_NUMBER() OVER (PARTITION BY pin_nomor ORDER BY pin_urut DESC) AS rn
            FROM tspk_pin5 WHERE pin_trs = 'SO' AND pin_jenis = 'GANTI'
          ) t3 WHERE rn = 1 AND pin_acc = '' AND pin_dipakai = ''
        ) u
        GROUP BY nomor
      ) apv ON apv.nomor = CONVERT(y.spk_nomor USING utf8mb4)
      ${omzetJoin}
      ${whereClause}
    ) x
    ORDER BY x.Tanggal DESC, x.Nomor DESC
  `;
  const [rows] = await db.query(query, params);
  return rows;
};

// --- GET DETAIL SIZE (Untuk Expand Baris) ---
// Cek tsalesorder_size dulu (SO baru); kalau kosong, fallback ke
// tspk_size (SO lama). Kolom Stbj/Kurang tetap generic by nomor
// string, tidak terpengaruh lokasi fisik header.
const getSizes = async (nomor) => {
  const [newRows] = await db.query(
    `SELECT 
       z.sos_so_nomor AS Nomor, 
       z.sos_size AS Size, 
       z.sos_qty AS Qty,
       IFNULL((SELECT SUM(d.stbjd_jumlah) FROM tstbj_dtl d WHERE d.stbjd_spk_nomor=z.sos_so_nomor AND d.stbjd_size=z.sos_size), 0) AS Stbj,
       (z.sos_qty - IFNULL((SELECT SUM(d.stbjd_jumlah) FROM tstbj_dtl d WHERE d.stbjd_spk_nomor=z.sos_so_nomor AND d.stbjd_size=z.sos_size), 0)) AS Kurang
     FROM tsalesorder_size z
     WHERE z.sos_so_nomor = ?
     ORDER BY z.sos_size`,
    [nomor],
  );
  if (newRows.length > 0) return newRows;

  // ⬅ BARU: fallback khusus Divisi Kaosan (jenis order PM dst) — size-nya
  // tidak pernah ditulis ke tsalesorder_size, melainkan diagregasi dari
  // tsalesorder_kaosan (per baris barang kaosan x ukuran), persis seperti
  // yang tampil di tab "Kaosan / Detail Size". Tanpa fallback ini, SO
  // kaosan selalu muncul "Data breakdown size tidak ditemukan" walau
  // datanya jelas ada (lihat total 95 di tab Kaosan/Detail Size).
  const [kaosanRows] = await db.query(
    `SELECT 
      z.sok_so_nomor AS Nomor,
      z.sok_ukuran AS Size,
      SUM(z.sok_qtyorder) AS Qty,
      IFNULL((SELECT SUM(d.stbjd_jumlah) FROM tstbj_dtl d WHERE d.stbjd_spk_nomor=z.sok_so_nomor AND d.stbjd_size=z.sok_ukuran), 0) AS Stbj,
      (SUM(z.sok_qtyorder) - IFNULL((SELECT SUM(d.stbjd_jumlah) FROM tstbj_dtl d WHERE d.stbjd_spk_nomor=z.sok_so_nomor AND d.stbjd_size=z.sok_ukuran), 0)) AS Kurang
    FROM tsalesorder_kaosan z
    WHERE z.sok_so_nomor = ?
    GROUP BY z.sok_ukuran
    ORDER BY z.sok_ukuran`,
    [nomor],
  );
  if (kaosanRows.length > 0) return kaosanRows;

  const [legacyRows] = await db.query(
    `SELECT 
       z.spks_nomor AS Nomor, 
       z.spks_size AS Size, 
       z.spks_qty AS Qty,
       IFNULL((SELECT SUM(d.stbjd_jumlah) FROM tstbj_dtl d WHERE d.stbjd_spk_nomor=z.spks_nomor AND d.stbjd_size=z.spks_size), 0) AS Stbj,
       (z.spks_qty - IFNULL((SELECT SUM(d.stbjd_jumlah) FROM tstbj_dtl d WHERE d.stbjd_spk_nomor=z.spks_nomor AND d.stbjd_size=z.spks_size), 0)) AS Kurang
     FROM tspk_size z
     WHERE z.spks_nomor = ?
     ORDER BY z.spks_size`,
    [nomor],
  );
  return legacyRows;
};

// --- DELETE SALES ORDER ---
const deleteOrder = async (nomor, userDetails, isCmo3 = false) => {
  const loc = await resolveSoLocation(nomor);
  if (!loc) throw new Error("Data tidak ditemukan.");
  await pastikanSoBolehDiubah(nomor, isCmo3);

  const table = loc === "new" ? "tsalesorder" : "tspk";
  const prefix = loc === "new" ? "so_" : "spk_";
  const [rows] = await db.query(
    `SELECT ${prefix}tanggal AS tanggal, ${prefix}mppb AS mppb, ${prefix}jumlah_kirim AS jumlah_kirim,
            (SELECT IFNULL(SUM(spk_jumlah_kirim), 0) FROM tspk WHERE spk_so_ref = ? AND spk_is_so = 0) AS ppic_kirim
     FROM ${table} WHERE ${prefix}nomor = ?`,
    [nomor, nomor],
  );
  const data = rows[0];

  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  if (zdtClose && new Date(data.tanggal) < zdtClose) {
    throw new Error(
      "Transaksi tersebut sudah close (Tutup Buku). Tidak bisa dihapus.",
    );
  }
  if (Number(data.jumlah_kirim) > 0 || Number(data.ppic_kirim) > 0) {
    throw new Error("Sudah ada pengiriman pada SO ini. Tidak bisa dihapus.");
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(`DELETE FROM tbarang WHERE brg_kode = ?`, [nomor]);

    if (loc === "new") {
      await conn.query(
        `DELETE FROM tsalesorder_alokasi WHERE soa_so_nomor = ?`,
        [nomor],
      );
      await conn.query(
        `DELETE FROM tsalesorder_kaosan WHERE sok_so_nomor = ?`,
        [nomor],
      );
      await conn.query(`DELETE FROM tsalesorder_size WHERE sos_so_nomor = ?`, [
        nomor,
      ]);
      await conn.query(`DELETE FROM tsalesorder WHERE so_nomor = ?`, [nomor]);
    } else {
      await conn.query(`DELETE FROM tspk WHERE spk_nomor = ?`, [nomor]);
    }

    if (data.mppb) {
      await conn.query(
        `UPDATE tmkb_hdr SET mkb_spk_nomor="" WHERE mkb_mppb=? AND mkb_spk_nomor=?`,
        [data.mppb, nomor],
      );
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// --- TOGGLE CLOSE ---
const toggleStatus = async (nomor, alasan, isClose, isCmo3 = false) => {
  const loc = await resolveSoLocation(nomor);
  if (!loc) throw new Error("Data tidak ditemukan.");
  await pastikanSoBolehDiubah(nomor, isCmo3);
  const statusBit = isClose ? 1 : 0;

  if (loc === "new") {
    await db.query(
      `UPDATE tsalesorder SET so_close = ?, so_close_alasan = ? WHERE so_nomor = ?`,
      [statusBit, alasan || "", nomor],
    );
  } else {
    await db.query(
      `UPDATE tspk SET spk_close = ?, spk_close_alasan = ? WHERE spk_nomor = ?`,
      [statusBit, alasan || "", nomor],
    );
  }
};

// --- REQUEST PIN (EDIT DATA CLOSED) ---
// Tabel tspk_pin5 sendiri tidak ikut migrasi (generic by nomor
// string), hanya SELECT nama/tanggal SO-nya yang perlu branching.
// ⬅ BARU: pin_jenis dipisah berdasarkan ALASAN gate yang memblokir —
// "UBAH" khusus SPK PPIC turunan yang sudah close, "TUTUPBUKU" khusus
// SO yang tanggalnya sudah lewat periode tutup buku. Dua kondisi ini
// independen: SO bisa kena salah satu, atau dua-duanya sekaligus
// (maka diajukan sebagai 2 baris pin5 terpisah).
const requestPin = async (nomor, alasan, userKode) => {
  const loc = await resolveSoLocation(nomor);
  if (!loc) throw new Error("SO tidak ditemukan.");

  const [spk] =
    loc === "new"
      ? await db.query(
          `SELECT so_nama AS spk_nama, so_tanggal AS spk_tanggal FROM tsalesorder WHERE so_nomor=?`,
          [nomor],
        )
      : await db.query(
          `SELECT spk_nama, spk_tanggal FROM tspk WHERE spk_nomor=?`,
          [nomor],
        );
  if (!spk[0]) throw new Error("Data SPK/SO tidak ditemukan.");

  // Cek kondisi 1: SPK PPIC turunan sudah close
  const [[ppic]] = await db.query(
    `SELECT spk_nomor, spk_close FROM tspk WHERE spk_so_ref = ? AND spk_is_so = 0 LIMIT 1`,
    [nomor],
  );
  const needsPpicApproval = !!ppic && Number(ppic.spk_close) === 1;

  // Cek kondisi 2: tanggal SO sudah lewat tutup buku
  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const needsTutupBukuApproval = !!(
    zdtClose && new Date(spk[0].spk_tanggal) < zdtClose
  );
  // Kondisi 3: SO sudah diinvoice dan tidak punya SPK PPIC (kalau punya,
  // pengajuan harga lewat dialog Revisi SO)
  const needsInvoiceApproval = !ppic && (await isSoInvoiced(nomor, null));

  if (!needsPpicApproval && !needsTutupBukuApproval && !needsInvoiceApproval) {
    throw new Error(
      "SO ini tidak sedang terkena kondisi apa pun yang butuh Pengajuan Perubahan Data.",
    );
  }

  if (!needsPpicApproval && !needsTutupBukuApproval) {
    throw new Error(
      "SO ini tidak sedang terkena kondisi apa pun yang butuh Pengajuan Perubahan Data.",
    );
  }

  // ⬅ BARU: kalau jenis ini SUDAH punya approval yang di-ACC dan belum
  // dipakai, JANGAN diajukan ulang — itu bikin dia ke-reset balik
  // jadi pending padahal udah siap dipakai.
  const hasApprovedUnused = async (jenis) => {
    const [rows] = await db.query(
      `SELECT pin_urut FROM tspk_pin5
       WHERE pin_trs="SO" AND pin_jenis=? AND pin_nomor=?
         AND pin_acc="Y" AND pin_dipakai=""
       ORDER BY pin_urut DESC LIMIT 1`,
      [jenis, nomor],
    );
    return rows.length > 0;
  };

  const insertPinFor = async (jenis) => {
    const [lastPin] = await db.query(
      `SELECT pin_urut, pin_dipakai FROM tspk_pin5 WHERE pin_trs="SO" AND pin_jenis=? AND pin_nomor=? ORDER BY pin_urut DESC LIMIT 1`,
      [jenis, nomor],
    );
    let urut = 1;
    if (lastPin.length > 0) {
      urut =
        lastPin[0].pin_dipakai === ""
          ? lastPin[0].pin_urut
          : lastPin[0].pin_urut + 1;
    }
    await db.query(
      `INSERT INTO tspk_pin5 (pin_trs, pin_nomor, pin_urut, pin_jenis, pin_tgl_trs, pin_ket, pin_tgl_minta, pin_user_minta, pin_alasan)
       VALUES ("SO", ?, ?, ?, ?, ?, NOW(), ?, ?)
       ON DUPLICATE KEY UPDATE pin_acc="", pin_tgl_minta=NOW(), pin_user_minta=VALUES(pin_user_minta), pin_alasan=VALUES(pin_alasan)`,
      [
        nomor,
        urut,
        jenis,
        spk[0].spk_tanggal,
        spk[0].spk_nama,
        userKode,
        alasan,
      ],
    );
  };

  const jenisdiajukan = [];
  const jenisSudahSiap = [];

  if (needsPpicApproval) {
    if (await hasApprovedUnused("UBAH")) {
      jenisSudahSiap.push("UBAH");
    } else {
      await insertPinFor("UBAH");
      jenisdiajukan.push("UBAH");
    }
  }
  if (needsTutupBukuApproval) {
    if (await hasApprovedUnused("TUTUPBUKU")) {
      jenisSudahSiap.push("TUTUPBUKU");
    } else {
      await insertPinFor("TUTUPBUKU");
      jenisdiajukan.push("TUTUPBUKU");
    }
  }
  if (needsInvoiceApproval) {
    if (await hasApprovedUnused("INVOICE")) {
      jenisSudahSiap.push("INVOICE");
    } else {
      await insertPinFor("INVOICE");
      jenisdiajukan.push("INVOICE");
    }
  }

  return { jenisdiajukan, jenisSudahSiap };
};

// --- APPROVE CMO ---
const approveCmo = async (nomor, userKode) => {
  const loc = await resolveSoLocation(nomor);
  if (!loc) throw new Error("Data SO tidak ditemukan.");

  if (loc === "new") {
    // Hanya SO baru (tsalesorder) yang mencatat tanggal approve —
    // tspk legacy tidak punya kolom ini dan tidak di-ALTER, sesuai
    // keputusan: data lama memang tidak akan pernah akurat historinya.
    await db.query(
      `UPDATE tsalesorder SET so_cmo = ?, so_cmo_tanggal = NOW() WHERE so_nomor = ?`,
      [userKode, nomor],
    );
  } else {
    await db.query(`UPDATE tspk SET spk_cmo = ? WHERE spk_nomor = ?`, [
      userKode,
      nomor,
    ]);
  }
};

// --- PENDING DESIGN — UNION dua sumber, sama seperti browse list ---
const getPendingDesigns = async (startDate, endDate) => {
  const query = `
    SELECT Nomor, Nama, DesignDone FROM (
      SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_designdone AS DesignDone, spk_tanggal AS Tanggal
      FROM tspk
      WHERE spk_is_so = 1 AND spk_nomor LIKE 'SO-%'
        AND spk_newdesign = 'Y' AND spk_designdone = 'N'
        AND IFNULL(spk_cmo, '') <> ''
        AND DATE(spk_tanggal) >= ? AND DATE(spk_tanggal) <= ?
      UNION ALL
      SELECT so_nomor AS Nomor, so_nama AS Nama, so_designdone AS DesignDone, so_tanggal AS Tanggal
      FROM tsalesorder
      WHERE so_newdesign = 'Y' AND so_designdone = 'N'
        AND IFNULL(so_cmo, '') <> ''
        AND DATE(so_tanggal) >= ? AND DATE(so_tanggal) <= ?
    ) x
    ORDER BY x.Tanggal DESC, x.Nomor DESC
  `;
  const [rows] = await db.query(query, [
    startDate,
    endDate,
    startDate,
    endDate,
  ]);
  return rows;
};

// --- UPDATE DESIGN STATUS — massal, perlu branching per nomor
// karena satu batch checklist bisa berisi campuran SO lama & baru ---
const updateDesignStatus = async (nomorList) => {
  if (!nomorList || !Array.isArray(nomorList) || nomorList.length === 0) return;

  const [newRows] = await db.query(
    `SELECT so_nomor FROM tsalesorder WHERE so_nomor IN (?)`,
    [nomorList],
  );
  const newNomors = newRows.map((r) => r.so_nomor);
  const legacyNomors = nomorList.filter((n) => !newNomors.includes(n));

  if (newNomors.length > 0) {
    await db.query(
      `UPDATE tsalesorder SET so_designdone = 'Y' WHERE so_nomor IN (?)`,
      [newNomors],
    );
  }
  if (legacyNomors.length > 0) {
    await db.query(
      `UPDATE tspk SET spk_designdone = 'Y' WHERE spk_nomor IN (?)`,
      [legacyNomors],
    );
  }
};

// ─────────────────────────────────────────────────────────
// PEMBATALAN SPK/SO — sesuai Delphi ufrmPembatalanSpk.pas ✅
// Diakses dari klik-kanan browse SO → "Form Pembatalan SPK".
// ─────────────────────────────────────────────────────────

// LOAD DATA — dua mode:
//  - spkNomor diisi → mulai pengajuan baru (checkbox kosong semua)
//  - fbNomor diisi  → buka pengajuan yang sudah ada (mode approval/readonly)
const getPembatalanDetail = async (fbNomor, spkNomor) => {
  if (spkNomor) {
    const loc = await resolveSoLocation(spkNomor);
    if (!loc) throw new Error("Data SPK/SO tidak ditemukan.");

    const [rows] =
      loc === "new"
        ? await db.query(
            `SELECT so_nomor AS spk_nomor, so_tanggal AS spk_tanggal,
                    so_cus_kode AS spk_cus_kode, so_nama AS spk_nama,
                    so_jumlah AS spk_jumlah, c.cus_nama AS cus_nama
             FROM tsalesorder s
             LEFT JOIN tcustomer c ON c.Cus_kode = s.so_cus_kode
             WHERE s.so_nomor = ?`,
            [spkNomor],
          )
        : await db.query(
            `SELECT s.spk_nomor, s.spk_tanggal, s.spk_cus_kode, s.spk_nama,
                    s.spk_jumlah, c.cus_nama
             FROM tspk s
             LEFT JOIN tcustomer c ON c.Cus_kode = s.spk_cus_kode
             WHERE s.spk_nomor = ?`,
            [spkNomor],
          );
    if (!rows[0]) throw new Error("Data SPK/SO tidak ditemukan.");

    return {
      fb_nomor: "",
      ...rows[0],
      fb_abubah: "",
      fb_abmap: "",
      fb_abbahan: "",
      fb_abqty: "",
      fb_ablain: "",
      fb_ablain2: "",
      fb_abket: "",
      fb_spbelum: "",
      fb_spcuting: "",
      fb_spsewing: "",
      fb_spfinishing: "",
      fb_spsudah: "",
      fb_sbbeli: "",
      fb_sbdireksi: "",
      fb_sbsup: "",
      fb_sbsudah: "",
      fb_dampak: "",
      fb_rtbatal: "",
      fb_rtalih: "",
      fb_rtsisa: "",
      fb_rtlain: "",
      fb_rtlain2: "",
      fb_user_create: "",
      Created: "",
      fb_apv: "",
      fb_apv_user: "",
      Approved: "",
    };
  }

  const [fbRows] = await db.query(
    `SELECT * FROM tspk_formbatal WHERE fb_nomor = ?`,
    [fbNomor],
  );
  if (!fbRows[0]) throw new Error("Data pengajuan tidak ditemukan.");
  const fb = fbRows[0];

  const loc = await resolveSoLocation(fb.fb_spk);
  const [soRows] =
    loc === "new"
      ? await db.query(
          `SELECT so_nomor AS spk_nomor, so_tanggal AS spk_tanggal,
                  so_cus_kode AS spk_cus_kode, so_nama AS spk_nama,
                  so_jumlah AS spk_jumlah, c.cus_nama AS cus_nama
           FROM tsalesorder s
           LEFT JOIN tcustomer c ON c.Cus_kode = s.so_cus_kode
           WHERE s.so_nomor = ?`,
          [fb.fb_spk],
        )
      : await db.query(
          `SELECT s.spk_nomor, s.spk_tanggal, s.spk_cus_kode, s.spk_nama,
                  s.spk_jumlah, c.cus_nama
           FROM tspk s
           LEFT JOIN tcustomer c ON c.Cus_kode = s.spk_cus_kode
           WHERE s.spk_nomor = ?`,
          [fb.fb_spk],
        );

  return {
    ...fb,
    ...(soRows[0] || {}),
    Created: fb.fb_date_create,
    Approved: fb.fb_apv_tgl,
  };
};

// GENERATE NOMOR — sesuai Delphi getmaxnomor() ✅
// ⚠️ diperbaiki: prefix length dinamis (bukan hardcode 11 seperti source
// asli), karena panjang nomor SPK/SO sekarang variatif.
const getMaxNomorBatal = async (spkNomor, conn) => {
  const runner = conn || db;
  const prefixLen = spkNomor.length;
  const [[row]] = await runner.query(
    `SELECT IFNULL(MAX(RIGHT(fb_nomor, 2)), 0) AS jumlah
     FROM tspk_formbatal
     WHERE LEFT(fb_nomor, ?) = ?`,
    [prefixLen, spkNomor],
  );
  const next = 101 + Number(row.jumlah);
  return `${spkNomor}-${String(next).slice(-2)}`;
};

// AJUKAN PEMBATALAN — sesuai Delphi simpandata() cabang APV=false ✅
const ajukanPembatalan = async (payload, userKode, isCmo3 = false) => {
  const {
    spkNomor,
    tanggal,
    abUbah,
    abMap,
    abBahan,
    abQty,
    abLain,
    abLain2,
    abKet,
    spBelum,
    spCuting,
    spSewing,
    spFinishing,
    spSudah,
    sbBeli,
    sbDireksi,
    sbSup,
    sbSudah,
    dampak,
    rtBatal,
    rtAlih,
    rtSisa,
    rtLain,
    rtLain2,
  } = payload;

  if (!spkNomor) throw new Error("Nomor SPK/SO wajib diisi.");
  await pastikanSoBolehDiubah(spkNomor, isCmo3);
  const y = (v) => (v ? "Y" : "N");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const fbNomor = await getMaxNomorBatal(spkNomor, conn);

    await conn.query(
      `INSERT INTO tspk_formbatal
         (fb_nomor, fb_tanggal, fb_spk, fb_abubah, fb_abmap, fb_abbahan, fb_abqty,
          fb_ablain, fb_ablain2, fb_abket,
          fb_spbelum, fb_spcuting, fb_spsewing, fb_spfinishing, fb_spsudah,
          fb_sbbeli, fb_sbdireksi, fb_sbsup, fb_sbsudah, fb_dampak,
          fb_rtbatal, fb_rtalih, fb_rtsisa, fb_rtlain, fb_rtlain2,
          fb_user_create, fb_date_create)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         fb_abubah=VALUES(fb_abubah), fb_abmap=VALUES(fb_abmap), fb_abbahan=VALUES(fb_abbahan),
         fb_abqty=VALUES(fb_abqty), fb_ablain=VALUES(fb_ablain), fb_ablain2=VALUES(fb_ablain2),
         fb_abket=VALUES(fb_abket), fb_spbelum=VALUES(fb_spbelum), fb_spcuting=VALUES(fb_spcuting),
         fb_spsewing=VALUES(fb_spsewing), fb_spfinishing=VALUES(fb_spfinishing),
         fb_spsudah=VALUES(fb_spsudah), fb_sbbeli=VALUES(fb_sbbeli), fb_sbdireksi=VALUES(fb_sbdireksi),
         fb_sbsup=VALUES(fb_sbsup), fb_sbsudah=VALUES(fb_sbsudah), fb_dampak=VALUES(fb_dampak),
         fb_rtbatal=VALUES(fb_rtbatal), fb_rtalih=VALUES(fb_rtalih), fb_rtsisa=VALUES(fb_rtsisa),
         fb_rtlain=VALUES(fb_rtlain), fb_rtlain2=VALUES(fb_rtlain2),
         fb_user_create=VALUES(fb_user_create), fb_date_modified=NOW()`,
      [
        fbNomor,
        tanggal,
        spkNomor,
        y(abUbah),
        y(abMap),
        y(abBahan),
        y(abQty),
        y(abLain),
        abLain2 || "",
        abKet || "",
        y(spBelum),
        y(spCuting),
        y(spSewing),
        y(spFinishing),
        y(spSudah),
        y(sbBeli),
        y(sbDireksi),
        y(sbSup),
        y(sbSudah),
        dampak || "",
        y(rtBatal),
        y(rtAlih),
        y(rtSisa),
        y(rtLain),
        rtLain2 || "",
        userKode,
      ],
    );

    const loc = await resolveSoLocation(spkNomor);
    if (!loc) throw new Error("SPK/SO tidak ditemukan.");
    if (loc === "new") {
      await conn.query(
        `UPDATE tsalesorder SET so_aktif = "N", so_ketbatal = "PENGAJUAN" WHERE so_nomor = ?`,
        [spkNomor],
      );
    } else {
      await conn.query(
        `UPDATE tspk SET spk_aktif = "N", spk_ketbatal = "PENGAJUAN" WHERE spk_nomor = ?`,
        [spkNomor],
      );
    }

    await conn.commit();
    return { fbNomor };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// GET STATUS PENGAJUAN GANTI QTY/KAIN TERAKHIR — sesuai Delphi
// PengajuanGantiQtydanJenisKain1Click, dipakai frontend buat prefill
// form (kalau ada pengajuan pending, tampilkan urut & alasan lama)
const getGantiQtyKainStatus = async (nomor) => {
  const [[lastPin]] = await db.query(
    `SELECT pin_urut, pin_dipakai, pin_alasan
     FROM tspk_pin5
     WHERE pin_trs = "SO" AND pin_nomor = ? AND pin_jenis = "GANTI"
     ORDER BY pin_urut DESC LIMIT 1`,
    [nomor],
  );

  if (!lastPin) {
    return { urut: 1, alasan: "" };
  }
  if (lastPin.pin_dipakai === "") {
    // masih pending, belum di-approve → reuse urut yang sama, prefill alasan
    return { urut: lastPin.pin_urut, alasan: lastPin.pin_alasan || "" };
  }
  // sudah pernah dipakai → pengajuan baru, urut naik
  return { urut: lastPin.pin_urut + 1, alasan: "" };
};

// AJUKAN GANTI QTY/KAIN — sesuai Delphi btnSimpanClick cabang
// "Pengajuan Ganti Qty dan Jeni Kain" ✅
const ajukanGantiQtyKain = async (nomor, alasan, userKode, isCmo3 = false) => {
  if (!alasan?.trim()) throw new Error("Alasan harus diisi.");

  const loc = await resolveSoLocation(nomor);
  if (!loc) throw new Error("Data SPK/SO tidak ditemukan.");
  await pastikanSoBolehDiubah(nomor, isCmo3);

  const [header] =
    loc === "new"
      ? await db.query(
          `SELECT so_tanggal AS tanggal, so_nama AS nama FROM tsalesorder WHERE so_nomor = ?`,
          [nomor],
        )
      : await db.query(
          `SELECT spk_tanggal AS tanggal, spk_nama AS nama FROM tspk WHERE spk_nomor = ?`,
          [nomor],
        );
  if (!header[0]) throw new Error("Data SPK/SO tidak ditemukan.");

  const { urut } = await getGantiQtyKainStatus(nomor);

  await db.query(
    `INSERT INTO tspk_pin5
       (pin_trs, pin_nomor, pin_urut, pin_jenis, pin_tgl_trs, pin_ket,
        pin_tgl_minta, pin_user_minta, pin_alasan)
     VALUES ("SO", ?, ?, "GANTI", ?, ?, NOW(), ?, ?)
     ON DUPLICATE KEY UPDATE
       pin_tgl_trs = VALUES(pin_tgl_trs),
       pin_ket = VALUES(pin_ket),
       pin_acc = "",
       pin_tgl_minta = NOW(),
       pin_user_minta = VALUES(pin_user_minta),
       pin_alasan = VALUES(pin_alasan)`,
    [nomor, urut, header[0].tanggal, header[0].nama, userKode, alasan],
  );

  return { urut };
};

// Workshop tambahan yang boleh dilihat per cabang di lookup SO untuk SPK,
// di luar SO cabangnya sendiri. [KONFIRMASI] P02 memproduksi lewat MITRA LUAR.
const WORKSHOP_TAMBAHAN_SPK = {
  P02: ["MITRA LUAR"],
};

// --- SEARCH SO UNTUK PEMBUATAN SPK PPIC (dipakai SalesOrderSearchModal) ---
// Filter WAJIB: Aktif='Y', sudah di-approve CMO (CMO<>''), dan BELUM
// ada SPK PPIC turunannya (spk_is_so=0 yang spk_so_ref-nya = nomor SO
// ini). Sebelumnya filter ini dilakukan di frontend setelah fetch
// semua data lewat getBrowse — sekarang difilter di SQL supaya lebih
// ringan dan konsisten dengan sumber SO (UNION tsalesorder + tspk
// legacy) yang sama dipakai getBrowseList.
const searchAvailableForSpk = async (
  keyword,
  startDate,
  endDate,
  page = 1,
  limit = 50,
  canLihatCus = false,
  userCab = null,
) => {
  const limitNum = Number(limit);
  const offset = (Number(page) - 1) * limitNum;
  const like = `%${keyword || ""}%`;

  let source = `
    FROM tsalesorder s
    LEFT JOIN tcustomer c ON c.cus_kode = s.so_cus_kode
    LEFT JOIN tmemospk map ON map.mspk_nomor = s.so_memo
    LEFT JOIN tuser u ON u.user_kode = s.user_create
    WHERE s.so_aktif = 'Y'
      AND s.so_cmo <> ''
      AND (s.so_spk_ref IS NULL OR s.so_spk_ref = '')
      AND (
        (s.so_divisi LIKE '3%' OR s.so_divisi LIKE '4%' OR s.so_divisi LIKE '1%')
        OR EXISTS (
          SELECT 1
          FROM vlink_desain vd
          WHERE vd.so_map_nomor = CONVERT(s.so_nomor USING utf8mb4)
            OR (
              s.so_memo IS NOT NULL AND s.so_memo <> ''
              AND vd.so_map_nomor = CONVERT(s.so_memo USING utf8mb4)
            )
        )
      )
      AND DATE(s.so_tanggal) >= ? AND DATE(s.so_tanggal) <= ?
      AND (s.so_nomor LIKE ? OR s.so_nama LIKE ? OR c.cus_nama LIKE ?)
  `;

  const params = [startDate, endDate, like, like, like];

  if (userCab && userCab !== "HO-") {
    const workshopTambahan = WORKSHOP_TAMBAHAN_SPK[userCab] || [];
    if (workshopTambahan.length) {
      source += ` AND (s.so_cab = ? OR TRIM(s.so_workshop) IN (?))`;
      params.push(userCab, workshopTambahan);
    } else {
      source += ` AND s.so_cab = ?`;
      params.push(userCab);
    }
  }

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total ${source}`,
    params,
  );

  const custNameCol = canLihatCus ? "c.cus_nama" : "NULL";

  const [rows] = await db.query(
    `SELECT
       s.so_nomor AS Nomor, s.so_tanggal AS Tanggal, s.so_nama AS Nama, s.so_jumlah AS Pesan, s.so_workshop AS Workshop,
       s.so_cus_kode AS KodeCustomer,
       ${custNameCol} AS Customer,
       s.so_memo AS MAP,
       IFNULL(
         (SELECT vd2.pd_nomor FROM vlink_desain vd2
          WHERE vd2.so_map_nomor = CONVERT(s.so_nomor USING utf8mb4)
             OR (s.so_memo <> '' AND vd2.so_map_nomor = CONVERT(s.so_memo USING utf8mb4))
          ORDER BY (vd2.so_map_nomor = CONVERT(s.so_nomor USING utf8mb4)) DESC, vd2.pd_nomor
          LIMIT 1),
         ''
       ) AS PdNomor,
       IFNULL(u.user_nama, s.user_create) AS MO,
       CASE
         WHEN s.so_memo IS NULL OR s.so_memo = '' THEN 'TANPA_MAP'
         WHEN map.mspk_cmo IS NULL OR map.mspk_cmo = '' THEN 'MENUNGGU_APV'
         ELSE 'SUDAH_APPROVE'
       END AS StatusMap
     ${source}
     ORDER BY s.so_tanggal DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );

  return { items: rows, total: Number(total) };
};

// ============================================================
// REVISI SO — edit terbatas (PO, Tgl PO, Dateline PO, Harga Jual/
// Riil/Fee) untuk SO yang SUDAH punya SPK PPIC turunan, TANPA lewat
// gate "SPK PPIC harus di-close dulu + Pengajuan Perubahan Data" yang
// ada di salesOrderFormService.saveData(). Field ini dianggap tidak
// berkaitan dengan produksi, jadi boleh diubah kapan pun turunannya
// masih open ATAU sudah close — satu-satunya gate yang tetap berlaku
// di sini adalah TUTUP BUKU (pakai pin_jenis "TUTUPBUKU" yang sama
// dengan yang dipakai alur edit penuh, supaya approval yang sudah
// di-ACC di satu jalur juga otomatis berlaku di jalur lainnya).
// ============================================================

const getApprovedPinSO = async (nomor, jenis) => {
  const [rows] = await db.query(
    `SELECT pin_urut FROM tspk_pin5
     WHERE pin_trs="SO" AND pin_jenis=? AND pin_nomor=?
       AND pin_acc="Y" AND pin_dipakai=""
     ORDER BY pin_urut DESC LIMIT 1`,
    [jenis, nomor],
  );
  return rows.length > 0 ? rows[0].pin_urut : null;
};

const getApprovedTutupBukuPinSO = (nomor) =>
  getApprovedPinSO(nomor, "TUTUPBUKU");

// SO dianggap sudah diinvoice kalau ada baris invoice yang merujuk
// nomor SO-nya atau nomor SPK PPIC turunannya.
const isSoInvoiced = async (nomor, ppicNomor) => {
  const [rows] = await db.query(
    `SELECT 1 FROM tinv_dtl WHERE invd_spk_nomor IN (?, ?) LIMIT 1`,
    [nomor, ppicNomor || nomor],
  );
  return rows.length > 0;
};

// --- GET DETAIL UNTUK DIALOG REVISI ---
const getRevisiDetail = async (nomor) => {
  const loc = await resolveSoLocation(nomor);
  if (!loc) throw new Error("Data SO tidak ditemukan.");

  const [rows] =
    loc === "new"
      ? await db.query(
          `SELECT s.so_nomor_po AS nomorPo,
                  DATE_FORMAT(s.so_tgl_po,'%Y-%m-%d') AS tglPo,
                  DATE_FORMAT(s.so_datelinepo,'%Y-%m-%d') AS datelinePo,
                  s.so_harga AS hargaJual, s.so_hargariil AS hargaRiil, s.so_hargafee AS hargaFee,
                  s.so_cus_kode AS cusKode, c.cus_nama AS cusNama,
                  s.so_sal_kode AS salKode,
                  s.so_pen_nomor AS penawaranNomor,
                  s.so_invdc AS invoiceDc,
                  s.so_nama2 AS namaExternal,
                  s.so_tanggal AS tanggal
           FROM tsalesorder s
           LEFT JOIN tcustomer c ON c.cus_kode = s.so_cus_kode
           WHERE s.so_nomor = ?`,
          [nomor],
        )
      : await db.query(
          `SELECT s.spk_nomor_po AS nomorPo,
                  DATE_FORMAT(s.spk_tgl_po,'%Y-%m-%d') AS tglPo,
                  DATE_FORMAT(s.spk_datelinepo,'%Y-%m-%d') AS datelinePo,
                  s.spk_harga AS hargaJual, s.spk_hargariil AS hargaRiil, s.spk_hargafee AS hargaFee,
                  s.spk_cus_kode AS cusKode, c.cus_nama AS cusNama,
                  s.spk_sal_kode AS salKode,
                  s.spk_pen_nomor AS penawaranNomor,
                  s.spk_invdc AS invoiceDc,
                  s.spk_nama2 AS namaExternal,
                  s.spk_tanggal AS tanggal
           FROM tspk s
           LEFT JOIN tcustomer c ON c.cus_kode = s.spk_cus_kode
           WHERE s.spk_nomor = ?`,
          [nomor],
        );
  if (!rows[0]) throw new Error("Data SO tidak ditemukan.");

  let salNama = "";
  if (rows[0].salKode) {
    const [[sal]] = await db.query(
      `SELECT sal_nama FROM tsales WHERE sal_kode = ?`,
      [rows[0].salKode],
    );
    salNama = sal?.sal_nama || "";
  }

  const [[ppic]] = await db.query(
    `SELECT spk_nomor FROM tspk WHERE spk_so_ref = ? AND spk_is_so = 0 LIMIT 1`,
    [nomor],
  );
  if (!ppic) {
    throw new Error(
      "SO ini belum memiliki SPK PPIC turunan — gunakan form Ubah SO biasa.",
    );
  }

  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const isTutupBuku = !!(zdtClose && new Date(rows[0].tanggal) < zdtClose);
  const approvedUrut = isTutupBuku
    ? await getApprovedTutupBukuPinSO(nomor)
    : null;

  const isInvoiced = await isSoInvoiced(nomor, ppic.spk_nomor);
  const approvedInvoiceUrut = isInvoiced
    ? await getApprovedPinSO(nomor, "INVOICE")
    : null;

  return {
    nomorPo: rows[0].nomorPo || "",
    tglPo: rows[0].tglPo,
    datelinePo: rows[0].datelinePo,
    hargaJual: Number(rows[0].hargaJual) || 0,
    hargaRiil: Number(rows[0].hargaRiil) || 0,
    hargaFee: Number(rows[0].hargaFee) || 0,
    cusKode: rows[0].cusKode || "",
    cusNama: rows[0].cusNama || "",
    salKode: rows[0].salKode || "",
    salNama,
    penawaranNomor: rows[0].penawaranNomor || "",
    invoiceDc: rows[0].invoiceDc || "",
    namaExternal: rows[0].namaExternal || "",
    spkPpic: ppic.spk_nomor,
    isTutupBuku,
    canSaveNow: !isTutupBuku || !!approvedUrut,
    isInvoiced,
    canEditHarga: !isInvoiced || !!approvedInvoiceUrut,
  };
};

// --- AJUKAN PIN KHUSUS TUTUP BUKU UNTUK REVISI SO ---
// Beda dari requestPin() yang sudah ada — fungsi itu juga mengecek
// kondisi "SPK PPIC turunan closed" (pin_jenis "UBAH"), yang TIDAK
// relevan untuk alur Revisi ini (Revisi memang sengaja bypass itu).
// Fungsi ini HANYA peduli status tutup buku.
const requestRevisiPin = async (
  nomor,
  alasan,
  userKode,
  jenis = "TUTUPBUKU",
) => {
  if (!alasan || !alasan.trim()) throw new Error("Alasan wajib diisi.");
  if (!["TUTUPBUKU", "INVOICE"].includes(jenis)) {
    throw new Error("Jenis pengajuan tidak valid.");
  }

  const loc = await resolveSoLocation(nomor);
  if (!loc) throw new Error("SO tidak ditemukan.");

  const [spk] =
    loc === "new"
      ? await db.query(
          `SELECT so_nama AS nama, so_tanggal AS tanggal FROM tsalesorder WHERE so_nomor=?`,
          [nomor],
        )
      : await db.query(
          `SELECT spk_nama AS nama, spk_tanggal AS tanggal FROM tspk WHERE spk_nomor=?`,
          [nomor],
        );
  if (!spk[0]) throw new Error("Data SO tidak ditemukan.");

  if (jenis === "TUTUPBUKU") {
    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    if (!(zdtClose && new Date(spk[0].tanggal) < zdtClose)) {
      throw new Error(
        "SO ini tidak berada pada periode yang sudah ditutup buku. Revisi bisa langsung disimpan tanpa pengajuan.",
      );
    }
  } else {
    const [[ppic]] = await db.query(
      `SELECT spk_nomor FROM tspk WHERE spk_so_ref = ? AND spk_is_so = 0 LIMIT 1`,
      [nomor],
    );
    if (!(await isSoInvoiced(nomor, ppic?.spk_nomor))) {
      throw new Error("SO ini belum diinvoice. Harga bisa langsung direvisi.");
    }
  }

  if (await getApprovedPinSO(nomor, jenis)) {
    return { alreadyApproved: true };
  }

  const [lastPin] = await db.query(
    `SELECT pin_urut, pin_dipakai FROM tspk_pin5
     WHERE pin_trs="SO" AND pin_jenis=? AND pin_nomor=?
     ORDER BY pin_urut DESC LIMIT 1`,
    [jenis, nomor],
  );
  let urut = 1;
  if (lastPin.length > 0) {
    urut =
      lastPin[0].pin_dipakai === ""
        ? lastPin[0].pin_urut
        : lastPin[0].pin_urut + 1;
  }

  await db.query(
    `INSERT INTO tspk_pin5
       (pin_trs, pin_nomor, pin_urut, pin_jenis, pin_tgl_trs, pin_ket, pin_tgl_minta, pin_user_minta, pin_alasan)
     VALUES ("SO", ?, ?, ?, ?, ?, NOW(), ?, ?)
     ON DUPLICATE KEY UPDATE
       pin_acc="", pin_tgl_minta=NOW(),
       pin_user_minta=VALUES(pin_user_minta), pin_alasan=VALUES(pin_alasan)`,
    [nomor, urut, jenis, spk[0].tanggal, spk[0].nama, userKode, alasan],
  );

  return { alreadyApproved: false, urut };
};

// --- SIMPAN REVISI SO — update tsalesorder/tspk (mana yang jadi
// lokasi fisik SO ini) DAN sinkron ke SPK PPIC turunannya ---
const saveRevisi = async (nomor, payload, user, isCmo3 = false) => {
  const {
    nomorPo,
    tglPo,
    datelinePo,
    hargaJual,
    hargaRiil,
    hargaFee,
    cusKode,
    salKode,
    penawaranNomor,
    penawaranPendId,
    invoiceDc,
    namaExternal,
  } = payload;

  const loc = await resolveSoLocation(nomor);
  if (!loc) throw new Error("Data SO tidak ditemukan.");
  await pastikanSoBolehDiubah(nomor, isCmo3);

  const [[ppic]] = await db.query(
    `SELECT spk_nomor FROM tspk WHERE spk_so_ref = ? AND spk_is_so = 0 LIMIT 1`,
    [nomor],
  );
  if (!ppic) {
    throw new Error(
      "SO ini belum memiliki SPK PPIC turunan — gunakan form Ubah SO biasa.",
    );
  }

  const table = loc === "new" ? "tsalesorder" : "tspk";
  const prefix = loc === "new" ? "so_" : "spk_";
  const nomorCol = loc === "new" ? "so_nomor" : "spk_nomor";

  const [[hdr]] = await db.query(
    `SELECT ${prefix}tanggal AS tanggal, ${prefix}pen_nomor AS oldPenNomor, ${prefix}pen_id AS oldPenId,
            ${prefix}harga AS oldHarga, ${prefix}hargariil AS oldHargaRiil, ${prefix}hargafee AS oldHargaFee
     FROM ${table} WHERE ${nomorCol} = ?`,
    [nomor],
  );
  if (!hdr) throw new Error("Data SO tidak ditemukan.");

  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const isTutupBuku = !!(zdtClose && new Date(hdr.tanggal) < zdtClose);
  let approvedUrut = null;
  if (isTutupBuku) {
    approvedUrut = await getApprovedTutupBukuPinSO(nomor);
    if (!approvedUrut) {
      throw new Error(
        "Periode SO ini sudah ditutup buku. Ajukan Pengajuan Perubahan Data terlebih dahulu dan tunggu ACC sebelum menyimpan Revisi.",
      );
    }
  }

  const hargaBerubah =
    Number(hdr.oldHarga || 0) !== (Number(hargaJual) || 0) ||
    Number(hdr.oldHargaRiil || 0) !== (Number(hargaRiil) || 0) ||
    Number(hdr.oldHargaFee || 0) !== (Number(hargaFee) || 0);

  let approvedInvoiceUrut = null;
  if (hargaBerubah && (await isSoInvoiced(nomor, ppic.spk_nomor))) {
    approvedInvoiceUrut = await getApprovedPinSO(nomor, "INVOICE");
    if (!approvedInvoiceUrut) {
      throw new Error(
        "SO ini sudah diinvoice, harga terkunci. Info ke Accounting, lalu ajukan Pengajuan Perubahan Data dan tunggu ACC sebelum mengubah harga.",
      );
    }
  }

  const nomorPoClean =
    nomorPo && String(nomorPo).trim() !== "" ? String(nomorPo).trim() : "";
  const tglPoFinal = nomorPoClean ? tglPo || null : null;
  const datelinePoFinal = nomorPoClean ? datelinePo || null : null;
  if (
    datelinePoFinal &&
    tglPoFinal &&
    new Date(datelinePoFinal) < new Date(tglPoFinal)
  ) {
    throw new Error(
      "Tanggal Dateline PO harus lebih besar atau sama dengan Tanggal PO.",
    );
  }

  const cusKodeClean = cusKode ? String(cusKode).trim() : "";
  const salKodeClean = salKode ? String(salKode).trim() : "";
  const penawaranClean = penawaranNomor ? String(penawaranNomor).trim() : "";
  const penawaranPendIdClean = penawaranPendId
    ? String(penawaranPendId).trim()
    : "";
  const invoiceDcClean = invoiceDc ? String(invoiceDc).trim() : "";
  const namaExternalClean = namaExternal ? String(namaExternal).trim() : "";

  // ⬅ BARU: validasi, disamakan dengan validateField() di
  // salesOrderFormService.js — Customer wajib aktif, Invoice DC (kalau
  // diisi) harus benar-benar ada di retail dan belum dipakai SO lain.
  if (cusKodeClean) {
    const [[cus]] = await db.query(
      `SELECT cus_aktif FROM tcustomer WHERE cus_kode = ?`,
      [cusKodeClean],
    );
    if (!cus) throw new Error("Kode customer ini belum ada.");
    if (cus.cus_aktif === 1) throw new Error("Status customer ini pasif.");
  }

  if (invoiceDcClean) {
    const [[inv]] = await db.query(
      `SELECT SUM(d.invd_jumlah) AS jml
       FROM retail.tinv_hdr h
       INNER JOIN retail.tinv_dtl d ON d.invd_inv_nomor = h.inv_nomor
       WHERE h.inv_nomor = ?`,
      [invoiceDcClean],
    );
    if (!inv?.jml) {
      throw new Error("No.Invoice DC tersebut tidak ada atau jumlah kosong.");
    }
    const [used] = await db.query(
      `SELECT Nomor FROM (
         SELECT spk_nomor AS Nomor FROM tspk WHERE spk_invdc = ?
         UNION ALL
         SELECT so_nomor AS Nomor FROM tsalesorder WHERE so_invdc = ?
       ) x LIMIT 1`,
      [invoiceDcClean, invoiceDcClean],
    );
    if (used.length > 0 && used[0].Nomor !== nomor) {
      throw new Error(
        `No.Invoice DC tersebut sudah dibuatkan SO Nomor: ${used[0].Nomor}`,
      );
    }
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query(
      `UPDATE ${table} SET
         ${prefix}nomor_po = ?, ${prefix}tgl_po = ?, ${prefix}datelinepo = ?,
         ${prefix}harga = ?, ${prefix}hargariil = ?, ${prefix}hargafee = ?,
         ${prefix}cus_kode = ?,
         ${prefix}sal_kode = ?,
         ${prefix}pen_nomor = ?,
         ${prefix}pen_id = ?,
         ${prefix}invdc = ?,
         ${prefix}nama2 = ?,
         user_modified = ?, date_modified = NOW()
       WHERE ${nomorCol} = ?`,
      [
        nomorPoClean,
        tglPoFinal,
        datelinePoFinal,
        Number(hargaJual) || 0,
        Number(hargaRiil) || 0,
        Number(hargaFee) || 0,
        cusKodeClean,
        salKodeClean,
        penawaranClean,
        penawaranPendIdClean,
        invoiceDcClean,
        namaExternalClean,
        user.kode,
        nomor,
      ],
    );

    await conn.query(
      `UPDATE tspk SET
         spk_nomor_po = ?, spk_tgl_po = ?, spk_datelinepo = ?,
         spk_harga = ?, spk_hargariil = ?, spk_hargafee = ?,
         spk_cus_kode = ?,
         spk_sal_kode = ?,
         spk_pen_nomor = ?,
         spk_pen_id = ?,
         spk_invdc = ?,
         spk_nama2 = ?,
         user_modified = ?, date_modified = NOW()
       WHERE spk_nomor = ?`,
      [
        nomorPoClean,
        tglPoFinal,
        datelinePoFinal,
        Number(hargaJual) || 0,
        Number(hargaRiil) || 0,
        Number(hargaFee) || 0,
        cusKodeClean,
        salKodeClean,
        penawaranClean,
        penawaranPendIdClean,
        invoiceDcClean,
        namaExternalClean,
        user.kode,
        ppic.spk_nomor,
      ],
    );

    // Sinkron harga ke master barang — saat SO dibuat, tbarang digenerate
    // dengan brg_kode = nomor SO. UPDATE (bukan DELETE+INSERT) supaya kolom
    // lain di tbarang tidak ikut ter-reset. Nomor SPK PPIC ikut dicakup;
    // kalau tidak punya baris di tbarang, UPDATE-nya tidak berefek apa-apa.
    await conn.query(
      `UPDATE tbarang SET brg_harga = ? WHERE brg_kode IN (?, ?)`,
      [Number(hargaJual) || 0, nomor, ppic.spk_nomor],
    );

    // ⬅ BARU: sinkron status tpenawaran_dtl — sama seperti auto-close
    // di salesOrderFormService.saveData() saat SO dibuat, tapi di
    // Revisi ini penawaran lama bisa diganti dengan yang baru, jadi
    // yang lama harus dibuka kembali juga.
    const oldPenNomor = hdr.oldPenNomor || "";
    const oldPenId = hdr.oldPenId || "";
    const penawaranBerubah =
      oldPenNomor !== penawaranClean || oldPenId !== penawaranPendIdClean;

    if (penawaranBerubah) {
      if (oldPenNomor) {
        await conn.query(
          `UPDATE tpenawaran_dtl SET pend_status="" WHERE pend_pen_nomor=? AND pend_id=?`,
          [oldPenNomor, oldPenId],
        );
      }
      if (penawaranClean) {
        await conn.query(
          `UPDATE tpenawaran_dtl SET pend_status="CLOSE" WHERE pend_pen_nomor=? AND pend_id=?`,
          [penawaranClean, penawaranPendIdClean],
        );
      }
    }

    if (approvedUrut) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai="Y"
         WHERE pin_trs="SO" AND pin_jenis="TUTUPBUKU" AND pin_nomor=? AND pin_urut=?`,
        [nomor, approvedUrut],
      );
    }

    if (approvedInvoiceUrut) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai="Y"
         WHERE pin_trs="SO" AND pin_jenis="INVOICE" AND pin_nomor=? AND pin_urut=?`,
        [nomor, approvedInvoiceUrut],
      );
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = {
  getBrowseList,
  getSizes,
  deleteOrder,
  toggleStatus,
  requestPin,
  approveCmo,
  getPendingDesigns,
  updateDesignStatus,
  resolveSoLocation,
  pastikanSoBolehDiubah,
  getPembatalanDetail,
  ajukanPembatalan,
  getGantiQtyKainStatus,
  ajukanGantiQtyKain,
  searchAvailableForSpk,
  getRevisiDetail,
  saveRevisi,
  requestRevisiPin,
};
