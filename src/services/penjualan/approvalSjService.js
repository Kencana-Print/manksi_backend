const db = require("../../config/database");

const MENU_ID = "165";

// Mapping cabang → kode gudang, sesuai Delphi
const CABANG_GUDANG_MAP = {
  P01: "GJ002",
  P02: "WH002",
  P04: "GJ001",
  P05: "WH-010",
};

// Parameter gudang (pintu Spanduk) menggantikan pemetaan cabang
const resolveGudang = (cabang = "", gudang = "") =>
  gudang || CABANG_GUDANG_MAP[cabang] || "";

// ═══════════════════════════════════════════════════════════
// GUDANG FG — SCAN MUAT (menu 574)
// Hasil scan per SJ disimpan di tsj_scan (satu baris per koli, koli unik).
// Status koli menjadi DIMUAT hanya saat approve lewat scan berhasil.
// ═══════════════════════════════════════════════════════════
const GUDANG_FG = "GFG01";
const TOL_KOLI = 0.001;

// tkoli_log berkolasi latin1: karakter di luar latin1 diganti "?"
const bersihLog = (s, max) =>
  String(s || "")
    .replace(/[^\u0000-\u00FF]/g, "?")
    .trim()
    .slice(0, max);

const tulisLogKoli = (q, rows) =>
  q.query(
    `INSERT INTO tkoli_log
       (log_koli_id, log_aksi, log_hasil, log_alasan, log_user, log_perangkat)
     VALUES ?`,
    [rows],
  );

const barisLog = (koliId, aksi, hasil, alasan, user, perangkat) => [
  bersihLog(koliId, 50),
  aksi,
  hasil,
  bersihLog(alasan, 200),
  bersihLog(user, 30),
  bersihLog(perangkat, 100),
];

// Lepas seluruh hasil scan satu SJ: koli DIMUAT kembali DITERIMA_FG, baris scan dihapus.
// Dipanggil dari Pending, Batal, edit SJ, dan hapus SJ (dalam transaksi pemanggil).
const lepasScanSj = async (
  conn,
  nomor,
  { alasan = "", user = "SISTEM", perangkat = "" } = {},
) => {
  const [scan] = await conn.query(
    `SELECT ssc_koli_id AS id FROM tsj_scan WHERE ssc_sj_nomor = ? FOR UPDATE`,
    [nomor],
  );
  if (!scan.length) return 0;
  const ids = scan.map((r) => r.id);
  await conn.query(
    `UPDATE tkoli SET koli_status = 'DITERIMA_FG'
     WHERE koli_id IN (?) AND koli_status = 'DIMUAT'`,
    [ids],
  );
  await conn.query(`DELETE FROM tsj_scan WHERE ssc_sj_nomor = ?`, [nomor]);
  await tulisLogKoli(
    conn,
    ids.map((id) =>
      barisLog(
        id,
        "LEPAS_SCN",
        "OK",
        `SJ ${nomor}: ${alasan}`,
        user,
        perangkat,
      ),
    ),
  );
  return ids.length;
};

// Kunci header SJ untuk operasi scan. Mengembalikan baris yang dibutuhkan terapkanApprove.
const kunciSjScan = async (conn, nomor) => {
  const [[hdr]] = await conn.query(
    `SELECT sj_nomor, sj_approve, sj_gdg_kode, sj_prasj_released, sj_status_otomatis
     FROM tsj_hdr WHERE sj_nomor = ? FOR UPDATE`,
    [nomor],
  );
  if (!hdr) throw new Error("SJ tidak ditemukan.");
  if (hdr.sj_gdg_kode !== GUDANG_FG)
    throw new Error(`SJ ${nomor} bukan SJ Gudang FG.`);
  if (Number(hdr.sj_status_otomatis) !== 0)
    throw new Error(`SJ ${nomor} adalah SJ otomatis dan tidak di-scan.`);
  if (hdr.sj_approve === 1) throw new Error(`SJ ${nomor} sudah di-approve.`);
  if (hdr.sj_approve === 2) throw new Error(`SJ ${nomor} sudah batal.`);
  return hdr;
};

// Target koli per SPK dari detail SJ (jumlah SJD_Koli semua size)
const targetKoliSj = async (q, nomor) => {
  const [rows] = await q.query(
    `SELECT sjd_spk_nomor AS spk, SUM(sjd_koli) AS koli
     FROM tsj_dtl WHERE sjd_sj_nomor = ? GROUP BY sjd_spk_nomor`,
    [nomor],
  );
  return new Map(
    rows.map((r) => [String(r.spk).toUpperCase(), Number(r.koli) || 0]),
  );
};

const bulat = (x) => Math.abs(x - Math.round(x)) < TOL_KOLI;

// ═══════════════════════════════════════════════════════════
// BROWSE
// Sesuai Delphi btnRefreshClick — filter gudang berdasar cabang user
// ═══════════════════════════════════════════════════════════
const getBrowse = async (
  tglAwal,
  tglAkhir,
  cabang = "",
  canLihatCus = false,
  gudang = "",
) => {
  let gudangFilter = "";
  const params = [tglAwal, tglAkhir];

  const gdgKode = resolveGudang(cabang, gudang);
  if (gdgKode) {
    gudangFilter = ` AND (h.sj_gdg_kode = ? OR h.sj_gdg_kode = 'GFG01')`;
    params.push(gdgKode);
  }

  const custCols = canLihatCus
    ? `h.sj_cus_kode AS KodeCustomer,
       c.cus_nama AS Customer,
       h.sj_alamat_customer AS Alamat,
       h.sj_kota_customer AS Kota,`
    : `"" AS KodeCustomer,
       "" AS Customer,
       "" AS Alamat,
       "" AS Kota,`;

  const [rows] = await db.query(
    `SELECT
       IF(h.sj_approve=1,'Sudah', IF(h.sj_approve=2,'Batal','')) AS Approved,
       v.divisi                                  AS Divisi,
       h.sj_nomor                                AS Nomor,
       DATE_FORMAT(h.sj_tanggal,'%Y-%m-%d')      AS Tanggal,
       h.sj_gdg_kode                              AS KodeGdg,
       g.gdg_nama                                 AS Gudang,
       ${custCols}
       h.sj_keterangan                             AS Keterangan,
       h.sj_perush_kode                            AS ID
     FROM tsj_hdr h
     LEFT JOIN tgudang g ON g.gdg_kode = h.sj_gdg_kode
     LEFT JOIN tcustomer c ON c.cus_kode = h.sj_cus_kode
     LEFT JOIN tdivisi v ON v.kode = h.sj_divisi
     WHERE h.sj_status_otomatis = 0
       AND h.date_create >= '2020-08-24'
       AND h.sj_tanggal >= ?
       AND h.sj_tanggal <= ?
       ${gudangFilter}
     ORDER BY h.sj_approve, h.sj_nomor`,
    params,
  );
  return rows;
};

const getBrowseDetail = async (
  tglAwal,
  tglAkhir,
  cabang = "",
  nomor = "",
  gudang = "",
) => {
  const params = [];
  let filter = "";

  if (nomor) {
    // Detail satu SJ: tanpa filter periode/gudang (mode Show All memuat SJ di luar periode)
    filter = ` AND d.sjd_sj_nomor = ?`;
    params.push(nomor);
  } else {
    filter = ` AND h.sj_tanggal >= ? AND h.sj_tanggal <= ?`;
    params.push(tglAwal, tglAkhir);
    const gdgKode = resolveGudang(cabang, gudang);
    if (gdgKode) {
      filter += ` AND (h.sj_gdg_kode = ? OR h.sj_gdg_kode = 'GFG01')`;
      params.push(gdgKode);
    }
  }

  const [rows] = await db.query(
    `SELECT
       d.sjd_sj_nomor   AS Nomor,
       d.sjd_spk_nomor  AS SpkNomor,
       s.spk_nama       AS Nama,
       d.sjd_ukuran     AS Ukuran,
       s.spk_panjang    AS Panjang,
       s.spk_lebar      AS Lebar,
       d.sjd_jumlah     AS Jumlah,
       d.sjd_keterangan AS Keterangan
     FROM tsj_hdr h
     INNER JOIN tsj_dtl d ON h.sj_nomor = d.sjd_sj_nomor
     LEFT JOIN tspk s ON s.spk_nomor = d.sjd_spk_nomor
     WHERE h.sj_status_otomatis = 0
       AND h.date_create >= '2020-08-24'
       ${filter}
     ORDER BY d.sjd_sj_nomor`,
    params,
  );
  return rows;
};

// ═══════════════════════════════════════════════════════════
// SHOW ALL NOT APPROVED
// Sesuai Delphi btnShowClick — tanpa filter gudang/cabang, tanpa filter tanggal
// ═══════════════════════════════════════════════════════════
const getAllNotApproved = async (canLihatCus = false, gudang = "") => {
  const custCols = canLihatCus
    ? `h.sj_cus_kode AS KodeCustomer,
       c.cus_nama AS Customer,
       h.sj_alamat_customer AS Alamat,
       h.sj_kota_customer AS Kota,`
    : `"" AS KodeCustomer,
       "" AS Customer,
       "" AS Alamat,
       "" AS Kota,`;

  const params = [];
  let gudangFilter = "";
  if (gudang) {
    gudangFilter = ` AND h.sj_gdg_kode = ?`;
    params.push(gudang);
  }

  const [rows] = await db.query(
    `SELECT
       IF(h.sj_approve=1,'Sudah', IF(h.sj_approve=2,'Batal','')) AS Approved,
       v.divisi                                  AS Divisi,
       h.sj_nomor                                AS Nomor,
       DATE_FORMAT(h.sj_tanggal,'%Y-%m-%d')      AS Tanggal,
       h.sj_gdg_kode                              AS KodeGdg,
       g.gdg_nama                                 AS Gudang,
       ${custCols}
       h.sj_keterangan                             AS Keterangan,
       h.sj_perush_kode                            AS ID
     FROM tsj_hdr h
     INNER JOIN tgudang g ON g.gdg_kode = h.sj_gdg_kode
     LEFT JOIN tcustomer c ON c.cus_kode = h.sj_cus_kode
     LEFT JOIN tdivisi v ON v.kode = h.sj_divisi
     WHERE h.sj_status_otomatis <> 1
       AND h.sj_approve = 0
       AND h.date_create >= '2020-08-24'
       ${gudangFilter}
     ORDER BY h.sj_nomor`,
    params,
  );
  return rows;
};

// Inti approve satu SJ. Dipakai approveSingle, approveBulk, dan invoiceFormService.
// Pemanggil yang memegang transaksi dan sudah mengecek status (hdr = baris tsj_hdr
// yang sudah di-SELECT ... FOR UPDATE, wajib memuat sj_gdg_kode dan sj_prasj_released).
const terapkanApprove = async (conn, nomor, hdr, opts = {}) => {
  // SJ Gudang FG hanya boleh di-approve lewat Scan Muat (menu 574)
  if (hdr.sj_gdg_kode === GUDANG_FG && !opts.dariScan) {
    throw new Error(
      `SJ ${nomor} berasal dari Gudang FG dan hanya bisa di-approve lewat menu Scan Muat oleh Gudang FG.`,
    );
  }
  // Kompensasi: qty SJ yang pernah di-release lewat Pending dikembalikan dulu ke
  // spk_prasj SEBELUM insert tsj_approve, supaya trigger tidak membuat prasj minus.
  if (hdr.sj_prasj_released === 1) {
    await conn.query(
      `UPDATE tspk s
       SET s.spk_prasj = s.spk_prasj + IFNULL((
         SELECT SUM(d.sjd_jumlah) FROM tsj_dtl d
         WHERE d.sjd_sj_nomor = ? AND d.sjd_spk_nomor = s.spk_nomor
       ), 0)
       WHERE s.spk_nomor IN (
         SELECT sjd_spk_nomor FROM tsj_dtl WHERE sjd_sj_nomor = ?
       )`,
      [nomor, nomor],
    );
  }

  await conn.query(
    `UPDATE tsj_hdr SET sj_approve = 1, sj_prasj_released = 0 WHERE sj_nomor = ?`,
    [nomor],
  );

  const [dtl] = await conn.query(
    `SELECT sjd_sj_nomor, sjd_spk_nomor, sjd_ukuran, sjd_jumlah
     FROM tsj_dtl WHERE sjd_sj_nomor = ?`,
    [nomor],
  );
  for (const d of dtl) {
    await conn.query(
      `INSERT INTO tsj_approve (sja_nomor, sja_spk_nomor, sja_size, sja_jumlah, sja_gdg_kode)
       VALUES (?, ?, ?, ?, ?)`,
      [
        d.sjd_sj_nomor,
        d.sjd_spk_nomor,
        d.sjd_ukuran,
        d.sjd_jumlah,
        hdr.sj_gdg_kode,
      ],
    );
  }
};

// ═══════════════════════════════════════════════════════════
// APPROVE single SJ
// Sesuai Delphi Approval1Click
// ═══════════════════════════════════════════════════════════
const approveSingle = async (nomor) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[hdr]] = await conn.query(
      `SELECT sj_nomor, sj_approve, sj_gdg_kode, sj_prasj_released FROM tsj_hdr WHERE sj_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) throw new Error("Data tidak ditemukan.");
    if (hdr.sj_approve === 1) throw new Error("Sudah di approve.");
    if (hdr.sj_approve === 2)
      throw new Error("Masukkan ke Pending dulu baru di Approve.");

    if (!hdr) throw new Error("Data tidak ditemukan.");
    if (hdr.sj_approve === 1) throw new Error("Sudah di approve.");
    if (hdr.sj_approve === 2)
      throw new Error("Masukkan ke Pending dulu baru di Approve.");

    await terapkanApprove(conn, nomor, hdr);

    await conn.commit();
    return { nomor };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ═══════════════════════════════════════════════════════════
// PENDING — batalkan approve (kembali ke pending)
// Sesuai Delphi Pending1Click
// ═══════════════════════════════════════════════════════════
const setPending = async (nomor, opts = {}) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[hdr]] = await conn.query(
      `SELECT sj_nomor, sj_approve, sj_gdg_kode, sj_inv_nomor
       FROM tsj_hdr WHERE sj_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) throw new Error("Data tidak ditemukan.");
    if (hdr.sj_approve === 0)
      throw new Error("Status belum di approve.\nTidak perlu dibatalkan.");
    if (hdr.sj_approve !== 1)
      throw new Error("Hanya SJ berstatus Sudah yang bisa di-pending.");

    const fg = hdr.sj_gdg_kode === GUDANG_FG;
    if (fg && !opts.dariScan)
      throw new Error("SJ Gudang FG di-pending lewat menu Scan Muat.");
    if (fg && hdr.sj_inv_nomor)
      throw new Error(
        `SJ ${nomor} sudah ditagihkan (${hdr.sj_inv_nomor}) dan tidak bisa di-pending.`,
      );

    const [dtl] = await conn.query(
      `SELECT COUNT(*) AS n FROM tsj_dtl WHERE sjd_sj_nomor = ?`,
      [nomor],
    );
    const [delResult] = await conn.query(
      `DELETE FROM tsj_approve WHERE sja_nomor = ?`,
      [nomor],
    );
    // Trigger tsj_approve_before_delete otomatis: spk_jumlah_kirim -= X,
    // spk_prasj += X, brg_stok += X

    if (delResult.affectedRows === 0 && dtl[0].n > 0) {
      throw new Error(
        `Data tsj_approve untuk SJ ${nomor} tidak ditemukan (data tidak konsisten). ` +
          `Stok TIDAK dikembalikan otomatis. Hubungi admin untuk cek manual.`,
      );
    }

    // FULL RELEASE: kurangi manual spk_prasj supaya qty ini benar-benar lepas
    await conn.query(
      `UPDATE tspk s
       SET s.spk_prasj = s.spk_prasj - IFNULL((
         SELECT SUM(d.sjd_jumlah) FROM tsj_dtl d
         WHERE d.sjd_sj_nomor = ? AND d.sjd_spk_nomor = s.spk_nomor
       ), 0)
       WHERE s.spk_nomor IN (
         SELECT sjd_spk_nomor FROM tsj_dtl WHERE sjd_sj_nomor = ?
       )`,
      [nomor, nomor],
    );

    await conn.query(
      `UPDATE tsj_hdr SET sj_approve = 0, sj_prasj_released = 1 WHERE sj_nomor = ?`,
      [nomor],
    );

    // Gudang FG: koli DIMUAT kembali DITERIMA_FG, hasil scan dihapus
    if (fg)
      await lepasScanSj(conn, nomor, {
        alasan: "Pending SJ",
        user: opts.user,
        perangkat: opts.perangkat,
      });

    await conn.commit();
    return { nomor, restoredRows: delResult.affectedRows };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ═══════════════════════════════════════════════════════════
// BATAL SJ — batalkan total
// Sesuai Delphi BatalSJ1Click
// ═══════════════════════════════════════════════════════════
const batalSj = async (nomor, user = "SISTEM") => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[hdr]] = await conn.query(
      `SELECT sj_nomor, sj_approve, sj_prasj_released, sj_gdg_kode FROM tsj_hdr WHERE sj_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) throw new Error("Data tidak ditemukan.");
    if (hdr.sj_approve === 1) {
      throw new Error(
        "Sudah di approve.\nSilahkan di Pending utk membatalkan Approve, baru di batalkan.",
      );
    }
    if (hdr.sj_approve === 2) throw new Error("SJ ini sudah batal.");

    await conn.query(`UPDATE tsj_hdr SET sj_approve = 2 WHERE sj_nomor = ?`, [
      nomor,
    ]);

    // Kalau qty sudah pernah di-release lewat Pending (sj_prasj_released=1),
    // spk_prasj sudah bersih — jangan dikurangi lagi.
    if (hdr.sj_prasj_released !== 1) {
      await conn.query(
        `UPDATE tspk s
         SET s.spk_prasj = s.spk_prasj - IFNULL((
           SELECT SUM(d.sjd_jumlah) FROM tsj_dtl d
           WHERE d.sjd_sj_nomor = ? AND d.sjd_spk_nomor = s.spk_nomor
         ), 0)
         WHERE s.spk_nomor IN (
           SELECT sjd_spk_nomor FROM tsj_dtl WHERE sjd_sj_nomor = ?
         )`,
        [nomor, nomor],
      );
    }

    // Hasil scan (bila ada) dilepas; koli tetap DITERIMA_FG
    if (hdr.sj_gdg_kode === GUDANG_FG)
      await lepasScanSj(conn, nomor, { alasan: "Batal SJ", user });

    await conn.commit();
    return { nomor };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ═══════════════════════════════════════════════════════════
// BULK APPROVAL (dialog terpisah — ufrmSJapv2)
// ═══════════════════════════════════════════════════════════

const getBulkList = async (
  divisi = "",
  cabang = "",
  canLihatCus = false,
  gudang = "",
) => {
  // SJ Gudang FG tidak boleh approve massal (wajib scan muat, fase 2)
  let where = `h.sj_status_otomatis = 0 AND h.sj_approve = 0 AND h.date_create >= '2020-08-24' AND h.sj_gdg_kode <> 'GFG01'`;
  const params = [];

  if (divisi && divisi !== "0") {
    where += ` AND h.sj_divisi = ?`;
    params.push(divisi);
  }

  if (gudang) {
    // Pintu Spanduk: gudang dikunci
    where += ` AND h.sj_gdg_kode = ?`;
    params.push(gudang);
  } else if (divisi === "4") {
    // Filter gudang khusus divisi 4 (garmen) sesuai Delphi
    if (cabang === "P01") {
      where += ` AND h.sj_gdg_kode = 'GJ002'`;
    } else if (cabang === "P04") {
      where += ` AND h.sj_gdg_kode = 'GJ001'`;
    }
  }

  const custCols = canLihatCus
    ? `h.sj_cus_kode AS KdCus,
       c.cus_nama    AS Nama,
       c.cus_alamat  AS Alamat,
       c.cus_kota    AS Kota,`
    : `"" AS KdCus,
       "" AS Nama,
       "" AS Alamat,
       "" AS Kota,`;

  const [rows] = await db.query(
    `SELECT
       v.divisi                              AS Divisi,
       h.sj_nomor                            AS Nomor,
       DATE_FORMAT(h.sj_tanggal,'%Y-%m-%d')  AS Tanggal,
       g.gdg_nama                             AS Gudang,
       ${custCols}
       h.sj_gdg_kode                           AS KodeGdg
     FROM tsj_hdr h
     INNER JOIN tgudang g ON g.gdg_kode = h.sj_gdg_kode
     LEFT JOIN tcustomer c ON c.cus_kode = h.sj_cus_kode
     LEFT JOIN tdivisi v ON v.kode = h.sj_divisi
     WHERE ${where}
     ORDER BY h.sj_tanggal`,
    params,
  );
  return rows;
};

const approveBulk = async (nomorList) => {
  if (!Array.isArray(nomorList) || !nomorList.length) {
    throw new Error(
      "Tidak ada data yang akan di approval. Silahkan di refresh dulu.",
    );
  }

  const conn = await db.getConnection();
  const results = { success: [], failed: [] };

  try {
    await conn.beginTransaction();

    for (const nomor of nomorList) {
      await conn.query("SAVEPOINT sj_item");
      try {
        const [[hdr]] = await conn.query(
          `SELECT sj_nomor, sj_gdg_kode, sj_approve, sj_prasj_released
           FROM tsj_hdr WHERE sj_nomor = ? FOR UPDATE`,
          [nomor],
        );
        if (!hdr) {
          results.failed.push({ nomor, reason: "Tidak ditemukan" });
          continue;
        }
        if (hdr.sj_approve === 1) {
          results.failed.push({ nomor, reason: "Sudah di approve" });
          continue;
        }
        if (hdr.sj_gdg_kode === "GFG01") {
          results.failed.push({
            nomor,
            reason: "SJ Gudang FG tidak bisa di-approve massal.",
          });
          continue;
        }
        if (hdr.sj_approve === 2) {
          results.failed.push({ nomor, reason: "SJ ini sudah batal" });
          continue;
        }

        if (hdr.sj_approve === 2) {
          results.failed.push({ nomor, reason: "SJ ini sudah batal" });
          continue;
        }

        await terapkanApprove(conn, nomor, hdr);

        await conn.query("RELEASE SAVEPOINT sj_item");
        results.success.push(nomor);
      } catch (e) {
        // Batalkan semua tulisan SJ ini saja (UPDATE hdr + INSERT approve parsial)
        await conn.query("ROLLBACK TO SAVEPOINT sj_item");
        results.failed.push({ nomor, reason: e.message });
      }
    }

    await conn.commit();
    return results;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ═══════════════════════════════════════════════════════════
// SCAN MUAT — browse, muat satu SJ, scan, lepas, approve, pending
// ═══════════════════════════════════════════════════════════
const getBrowseScanMuat = async (tglAwal, tglAkhir) => {
  const [rows] = await db.query(
    `SELECT
       IF(h.sj_approve=1,'Sudah', IF(h.sj_approve=2,'Batal','')) AS Approved,
       h.sj_nomor                                AS Nomor,
       DATE_FORMAT(h.sj_tanggal,'%Y-%m-%d')      AS Tanggal,
       v.divisi                                  AS Divisi,
       c.cus_nama                                AS Customer,
       h.sj_kota_customer                        AS Kota,
       h.sj_alamat_customer                      AS Alamat,
       h.sj_keterangan                           AS Keterangan,
       (SELECT IFNULL(SUM(d.sjd_koli), 0) FROM tsj_dtl d
         WHERE d.sjd_sj_nomor = h.sj_nomor)      AS KoliSj,
       (SELECT COUNT(*) FROM tsj_scan s
         WHERE s.ssc_sj_nomor = h.sj_nomor)      AS KoliScan
     FROM tsj_hdr h
     LEFT JOIN tcustomer c ON c.cus_kode = h.sj_cus_kode
     LEFT JOIN tdivisi v ON v.kode = h.sj_divisi
     WHERE h.sj_gdg_kode = ?
       AND h.sj_status_otomatis = 0
       AND h.sj_tanggal >= ?
       AND h.sj_tanggal <= ?
     ORDER BY h.sj_approve, h.sj_nomor`,
    [GUDANG_FG, tglAwal, tglAkhir],
  );
  return rows;
};

const muatScanMuat = async (nomor) => {
  const [[hdr]] = await db.query(
    `SELECT h.sj_nomor, DATE_FORMAT(h.sj_tanggal,'%Y-%m-%d') AS tanggal,
            h.sj_approve, h.sj_gdg_kode, h.sj_status_otomatis, h.sj_keterangan,
            h.sj_cus_kode, c.cus_nama, h.sj_alamat_customer, h.sj_kota_customer,
            v.divisi
     FROM tsj_hdr h
     LEFT JOIN tcustomer c ON c.cus_kode = h.sj_cus_kode
     LEFT JOIN tdivisi v ON v.kode = h.sj_divisi
     WHERE h.sj_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw new Error("SJ tidak ditemukan.");
  if (hdr.sj_gdg_kode !== GUDANG_FG)
    throw new Error(`SJ ${nomor} bukan SJ Gudang FG.`);

  const [spk] = await db.query(
    `SELECT d.sjd_spk_nomor AS Spk, MAX(s.spk_nama) AS Nama,
            SUM(d.sjd_jumlah) AS Pcs, SUM(d.sjd_koli) AS KoliSj
     FROM tsj_dtl d
     LEFT JOIN tspk s ON s.spk_nomor = d.sjd_spk_nomor
     WHERE d.sjd_sj_nomor = ?
     GROUP BY d.sjd_spk_nomor
     ORDER BY MIN(d.sjd_nourut)`,
    [nomor],
  );
  const [baris] = await db.query(
    `SELECT sjd_spk_nomor AS Spk, sjd_ukuran AS Ukuran, sjd_jumlah AS Pcs, sjd_koli AS Koli
     FROM tsj_dtl WHERE sjd_sj_nomor = ? ORDER BY sjd_nourut`,
    [nomor],
  );
  const [scan] = await db.query(
    `SELECT s.ssc_koli_id AS KoliId, s.ssc_spk_nomor AS Spk,
            k.koli_urut AS Urut, k.koli_total AS Total, s.ssc_user AS User,
            DATE_FORMAT(s.ssc_waktu,'%d-%m-%Y %H:%i:%s') AS Waktu
     FROM tsj_scan s
     LEFT JOIN tkoli k ON k.koli_id = s.ssc_koli_id
     WHERE s.ssc_sj_nomor = ?
     ORDER BY s.ssc_id`,
    [nomor],
  );
  const perSpk = new Map();
  for (const r of scan) {
    const key = String(r.Spk).toUpperCase();
    perSpk.set(key, (perSpk.get(key) || 0) + 1);
  }
  return {
    nomor: hdr.sj_nomor,
    tanggal: hdr.tanggal,
    approve: hdr.sj_approve,
    divisi: hdr.divisi || "",
    kodeCustomer: hdr.sj_cus_kode || "",
    customer: hdr.cus_nama || "",
    alamat: hdr.sj_alamat_customer || "",
    kota: hdr.sj_kota_customer || "",
    keterangan: hdr.sj_keterangan || "",
    spk: spk.map((r) => ({
      spk: r.Spk,
      nama: r.Nama || "",
      pcs: Number(r.Pcs) || 0,
      koliSj: Number(r.KoliSj) || 0,
      koliScan: perSpk.get(String(r.Spk).toUpperCase()) || 0,
    })),
    baris: baris.map((r) => ({
      spk: r.Spk,
      ukuran: r.Ukuran || "",
      pcs: Number(r.Pcs) || 0,
      koli: Number(r.Koli) || 0,
    })),
    scan,
  };
};

// Scan satu koli ke SJ. Penolakan dicatat di tkoli_log dan dikembalikan
// sebagai { ok:false, pesan }; scan yang lolos langsung tersimpan di tsj_scan.
const scanKoli = async ({ sjNomor, koliId }, user, perangkat = "") => {
  const nomor = String(sjNomor || "").trim();
  const id = String(koliId || "").trim();
  if (!nomor) throw new Error("SJ belum dipilih.");
  if (!id) throw new Error("ID koli kosong.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await kunciSjScan(conn, nomor);

    const tolak = async (pesan) => {
      await tulisLogKoli(conn, [
        barisLog(
          id,
          "SCAN_MUAT",
          "TOLAK",
          `SJ ${nomor}: ${pesan}`,
          user.kode,
          perangkat,
        ),
      ]);
      await conn.commit();
      return { ok: false, pesan };
    };

    const target = await targetKoliSj(conn, nomor);
    if (!target.size) throw new Error(`SJ ${nomor} tidak punya detail.`);

    const [[k]] = await conn.query(
      `SELECT koli_id, koli_spk_nomor, koli_status, koli_urut, koli_total
       FROM tkoli WHERE koli_id = ? FOR UPDATE`,
      [id],
    );
    if (!k) return await tolak(`ID koli ${id} tidak dikenal.`);
    if (k.koli_status === "VOID")
      return await tolak(`Koli ${id} sudah di-VOID.`);
    if (["HILANG", "RUSAK"].includes(k.koli_status))
      return await tolak(
        `Koli ${id} berstatus ${k.koli_status} (koreksi Gudang FG).`,
      );

    const [[ada]] = await conn.query(
      `SELECT ssc_sj_nomor FROM tsj_scan WHERE ssc_koli_id = ?`,
      [id],
    );
    if (ada) {
      return await tolak(
        ada.ssc_sj_nomor === nomor
          ? `Koli ${id} sudah ter-scan di SJ ini.`
          : `Koli ${id} sudah ter-scan di SJ ${ada.ssc_sj_nomor}.`,
      );
    }
    if (k.koli_status === "DIMUAT")
      return await tolak(`Koli ${id} sudah dimuat.`);
    if (k.koli_status !== "DITERIMA_FG")
      return await tolak(
        `Koli ${id} berstatus ${k.koli_status}, belum diterima Gudang FG.`,
      );

    const spkKey = String(k.koli_spk_nomor).toUpperCase();
    if (!target.has(spkKey))
      return await tolak(
        `Koli ${id} milik SPK ${k.koli_spk_nomor}, bukan SPK di SJ ini.`,
      );
    const tgt = target.get(spkKey);
    if (!bulat(tgt))
      return await tolak(
        `Jumlah koli SJ untuk SPK ${k.koli_spk_nomor} bukan bilangan bulat (${tgt}). Perbaiki SJ dulu.`,
      );
    const tujuan = Math.round(tgt);

    const [[sudah]] = await conn.query(
      `SELECT COUNT(*) AS n FROM tsj_scan
       WHERE ssc_sj_nomor = ? AND ssc_spk_nomor = ?`,
      [nomor, k.koli_spk_nomor],
    );
    if (Number(sudah.n) >= tujuan)
      return await tolak(
        `Koli SPK ${k.koli_spk_nomor} sudah lengkap (${sudah.n} dari ${tujuan}).`,
      );

    await conn.query(
      `INSERT INTO tsj_scan
         (ssc_sj_nomor, ssc_spk_nomor, ssc_koli_id, ssc_user, ssc_perangkat)
       VALUES (?, ?, ?, ?, ?)`,
      [
        nomor,
        k.koli_spk_nomor,
        id,
        bersihLog(user.kode, 30),
        bersihLog(perangkat, 100),
      ],
    );
    await tulisLogKoli(conn, [
      barisLog(id, "SCAN_MUAT", "OK", `SJ ${nomor}`, user.kode, perangkat),
    ]);
    await conn.commit();
    return {
      ok: true,
      koli: {
        koliId: id,
        spk: k.koli_spk_nomor,
        urut: k.koli_urut,
        total: k.koli_total,
      },
      progres: {
        spk: k.koli_spk_nomor,
        scan: Number(sudah.n) + 1,
        target: tujuan,
      },
    };
  } catch (err) {
    await conn.rollback();
    if (err.code === "ER_DUP_ENTRY")
      throw new Error(`Koli ${id} sudah ter-scan di SJ lain.`);
    throw err;
  } finally {
    conn.release();
  }
};

// Koreksi scan salah: lepas satu koli dari SJ (hanya sebelum approve).
const lepasKoli = async ({ sjNomor, koliId }, user, perangkat = "") => {
  const nomor = String(sjNomor || "").trim();
  const id = String(koliId || "").trim();
  if (!nomor || !id) throw new Error("SJ dan koli wajib diisi.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await kunciSjScan(conn, nomor);
    const [del] = await conn.query(
      `DELETE FROM tsj_scan WHERE ssc_sj_nomor = ? AND ssc_koli_id = ?`,
      [nomor, id],
    );
    if (!del.affectedRows)
      throw new Error(`Koli ${id} tidak ada di hasil scan SJ ini.`);
    await tulisLogKoli(conn, [
      barisLog(
        id,
        "LEPAS_SCN",
        "OK",
        `SJ ${nomor}: dilepas manual`,
        user.kode,
        perangkat,
      ),
    ]);
    await conn.commit();
    return { nomor, koliId: id };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// Approve SJ Gudang FG: scan per SPK harus sama dengan koli SJ.
const approveScanMuat = async (nomor, user, perangkat = "") => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hdr = await kunciSjScan(conn, nomor);

    const target = await targetKoliSj(conn, nomor);
    if (!target.size) throw new Error(`SJ ${nomor} tidak punya detail.`);
    const [scanSpk] = await conn.query(
      `SELECT ssc_spk_nomor AS spk, COUNT(*) AS n
       FROM tsj_scan WHERE ssc_sj_nomor = ? GROUP BY ssc_spk_nomor`,
      [nomor],
    );
    const hasil = new Map(
      scanSpk.map((r) => [String(r.spk).toUpperCase(), Number(r.n)]),
    );

    const selisih = [];
    for (const [spk, t] of target) {
      if (!bulat(t))
        throw new Error(
          `Jumlah koli SJ untuk SPK ${spk} bukan bilangan bulat (${t}). Perbaiki SJ dulu.`,
        );
      const n = hasil.get(spk) || 0;
      if (n !== Math.round(t))
        selisih.push(`${spk}: scan ${n} dari ${Math.round(t)} koli`);
    }
    for (const spk of hasil.keys()) {
      if (!target.has(spk))
        selisih.push(`${spk}: ada hasil scan tetapi tidak ada di SJ`);
    }
    if (selisih.length)
      throw new Error(`Scan belum sama dengan SJ:\n${selisih.join("\n")}`);

    const [scan] = await conn.query(
      `SELECT ssc_koli_id AS id FROM tsj_scan WHERE ssc_sj_nomor = ? FOR UPDATE`,
      [nomor],
    );
    const ids = scan.map((r) => r.id);
    const [status] = await conn.query(
      `SELECT koli_id, koli_status FROM tkoli WHERE koli_id IN (?) FOR UPDATE`,
      [ids],
    );
    const salah = status.filter((r) => r.koli_status !== "DITERIMA_FG");
    if (status.length !== ids.length || salah.length)
      throw new Error(
        `Status koli berubah sejak di-scan${
          salah.length
            ? `: ${salah.map((r) => `${r.koli_id} (${r.koli_status})`).join(", ")}`
            : ""
        }. Scan ulang SJ ini.`,
      );

    const [upd] = await conn.query(
      `UPDATE tkoli SET koli_status = 'DIMUAT'
       WHERE koli_id IN (?) AND koli_status = 'DITERIMA_FG'`,
      [ids],
    );
    if (upd.affectedRows !== ids.length)
      throw new Error("Status koli berubah saat approve. Ulangi approve.");

    await terapkanApprove(conn, nomor, hdr, { dariScan: true });

    await tulisLogKoli(
      conn,
      ids.map((id) =>
        barisLog(
          id,
          "MUAT",
          "OK",
          `SJ ${nomor}: approve`,
          user.kode,
          perangkat,
        ),
      ),
    );
    await conn.commit();
    return { nomor, koli: ids.length };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ═══════════════════════════════════════════════════════════
// REVISI SJ DARI LAYAR SCAN (2b)
// Gudang menyesuaikan SJ dengan hasil scan: hanya MENGURANGI, alasan wajib.
// Koli per SPK otomatis = jumlah koli ter-scan; pcs baru diisi operator per
// SPK + size. SPK tanpa koli ter-scan dikeluarkan dari SJ. Scan tidak dihapus.
// ═══════════════════════════════════════════════════════════
const TOL_PCS = 0.001;

const revisiScanMuat = async (
  { sjNomor, alasan, detail },
  user,
  perangkat = "",
) => {
  const nomor = String(sjNomor || "").trim();
  const sebab = bersihLog(alasan, 200);
  if (!nomor) throw new Error("SJ belum dipilih.");
  if (sebab.length < 5)
    throw new Error("Alasan revisi wajib diisi (minimal 5 karakter).");
  if (!Array.isArray(detail)) throw new Error("Data pcs baru tidak valid.");

  const kunci = (spk, ukuran) =>
    `${String(spk || "")
      .trim()
      .toUpperCase()}|${String(ukuran || "")
      .trim()
      .toUpperCase()}`;
  const diminta = new Map(
    detail.map((x) => [kunci(x.spk, x.ukuran), Number(x.jumlah)]),
  );

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hdr = await kunciSjScan(conn, nomor);

    const [[inv]] = await conn.query(
      `SELECT sj_inv_nomor FROM tsj_hdr WHERE sj_nomor = ?`,
      [nomor],
    );
    if (inv && inv.sj_inv_nomor)
      throw new Error(
        `SJ ${nomor} sudah ditagihkan (${inv.sj_inv_nomor}) dan tidak bisa direvisi.`,
      );

    const [rows] = await conn.query(
      `SELECT sjd_spk_nomor, sjd_ukuran, sjd_jumlah, sjd_harga, sjd_koli,
              sjd_keterangan, sjd_nourut, sjd_nokirim, sjd_idkirim
       FROM tsj_dtl WHERE sjd_sj_nomor = ? ORDER BY sjd_nourut FOR UPDATE`,
      [nomor],
    );
    if (!rows.length) throw new Error(`SJ ${nomor} tidak punya detail.`);

    const [scanSpk] = await conn.query(
      `SELECT ssc_spk_nomor AS spk, COUNT(*) AS n
       FROM tsj_scan WHERE ssc_sj_nomor = ? GROUP BY ssc_spk_nomor`,
      [nomor],
    );
    const koliScan = new Map(
      scanSpk.map((r) => [String(r.spk).toUpperCase(), Number(r.n)]),
    );
    const totalScan = [...koliScan.values()].reduce((a, b) => a + b, 0);
    if (!totalScan)
      throw new Error(
        "Belum ada koli yang di-scan. Untuk membatalkan seluruh SJ gunakan Batal SJ.",
      );

    const spkRows = new Map();
    for (const r of rows) {
      const k = String(r.sjd_spk_nomor).toUpperCase();
      if (!spkRows.has(k)) spkRows.set(k, []);
      spkRows.get(k).push(r);
    }
    for (const k of koliScan.keys())
      if (!spkRows.has(k))
        throw new Error(`Ada hasil scan untuk SPK ${k} yang tidak ada di SJ.`);

    const baru = [];
    let ada = false;
    for (const [spk, list] of spkRows) {
      const koliLama = list.reduce((a, r) => a + (Number(r.sjd_koli) || 0), 0);
      if (!bulat(koliLama))
        throw new Error(
          `Jumlah koli SJ untuk SPK ${spk} bukan bilangan bulat (${koliLama}). Perbaiki SJ di menu Surat Jalan.`,
        );
      const koliBaru = koliScan.get(spk) || 0;
      if (koliBaru > Math.round(koliLama))
        throw new Error(`Koli ter-scan SPK ${spk} melebihi koli SJ.`);

      let pcsLamaSpk = 0;
      let pcsBaruSpk = 0;
      const item = list.map((r) => {
        const lama = Number(r.sjd_jumlah) || 0;
        let nilai = 0;
        if (koliBaru > 0) {
          const v = diminta.get(kunci(r.sjd_spk_nomor, r.sjd_ukuran));
          if (v === undefined || !Number.isFinite(v))
            throw new Error(
              `Pcs baru untuk ${r.sjd_spk_nomor} ${r.sjd_ukuran || ""} belum diisi.`,
            );
          if (v < 0)
            throw new Error(
              `Pcs ${r.sjd_spk_nomor} ${r.sjd_ukuran || ""} tidak boleh minus.`,
            );
          if (v > lama + TOL_PCS)
            throw new Error(
              `Pcs ${r.sjd_spk_nomor} ${r.sjd_ukuran || ""} (${v}) melebihi pcs SJ (${lama}). Revisi hanya boleh mengurangi.`,
            );
          nilai = v;
        }
        pcsLamaSpk += lama;
        pcsBaruSpk += nilai;
        return { r, lama, baru: nilai };
      });

      if (koliBaru > 0 && pcsBaruSpk <= 0)
        throw new Error(
          `SPK ${spk} punya koli ter-scan tetapi pcs barunya 0. Lepas koli atau isi pcs.`,
        );
      if (koliBaru < Math.round(koliLama) && pcsBaruSpk >= pcsLamaSpk - TOL_PCS)
        throw new Error(
          `SPK ${spk}: koli berkurang (${Math.round(koliLama)} jadi ${koliBaru}) tetapi pcs tidak berkurang.`,
        );
      if (koliBaru < Math.round(koliLama) || pcsBaruSpk < pcsLamaSpk - TOL_PCS)
        ada = true;

      // Koli baru dibagi ke baris yang tetap ada: pertahankan koli lama per baris
      // dari atas sampai jumlah tercapai; sisa ditaruh di baris pertama.
      let sisa = koliBaru;
      const tetap = item.filter((x) => x.baru > TOL_PCS);
      for (const x of tetap) {
        const k = Math.min(Number(x.r.sjd_koli) || 0, sisa);
        x.koliBaru = k;
        sisa -= k;
      }
      if (sisa > 0 && tetap.length) tetap[0].koliBaru += sisa;
      for (const x of item) baru.push({ spk, ...x, koliBaru: x.koliBaru || 0 });
    }
    if (!ada)
      throw new Error("Tidak ada yang direvisi: koli dan pcs sama dengan SJ.");

    // Reservasi SJ yang sedang di-release (Pending) dikembalikan dulu supaya
    // trigger hapus/insert tsj_dtl tidak membuat spk_prasj minus.
    if (hdr.sj_prasj_released === 1) {
      await conn.query(
        `UPDATE tspk s
         SET s.spk_prasj = s.spk_prasj + IFNULL((
           SELECT SUM(d.sjd_jumlah) FROM tsj_dtl d
           WHERE d.sjd_sj_nomor = ? AND d.sjd_spk_nomor = s.spk_nomor
         ), 0)
         WHERE s.spk_nomor IN (
           SELECT sjd_spk_nomor FROM tsj_dtl WHERE sjd_sj_nomor = ?
         )`,
        [nomor, nomor],
      );
    }

    const [[mx]] = await conn.query(
      `SELECT IFNULL(MAX(srv_revisi), 0) AS n FROM tsj_revisi WHERE srv_sj_nomor = ?`,
      [nomor],
    );
    const revisiKe = Number(mx.n) + 1;
    await conn.query(
      `INSERT INTO tsj_revisi
         (srv_sj_nomor, srv_revisi, srv_spk_nomor, srv_ukuran, srv_koli_lama,
          srv_koli_baru, srv_pcs_lama, srv_pcs_baru, srv_koli_scan, srv_alasan,
          srv_user, srv_perangkat)
       VALUES ?`,
      [
        baru.map((x) => [
          nomor,
          revisiKe,
          x.r.sjd_spk_nomor,
          x.r.sjd_ukuran || "",
          Number(x.r.sjd_koli) || 0,
          x.koliBaru,
          x.lama,
          x.baru,
          koliScan.get(x.spk) || 0,
          sebab,
          bersihLog(user.kode, 30),
          bersihLog(perangkat, 100),
        ]),
      ],
    );

    await conn.query(`DELETE FROM tsj_dtl WHERE sjd_sj_nomor = ?`, [nomor]);
    let urut = 1;
    for (const x of baru) {
      if (x.baru <= TOL_PCS) continue;
      await conn.query(
        `INSERT INTO tsj_dtl
           (sjd_sj_nomor, sjd_spk_nomor, sjd_jumlah, sjd_harga,
            sjd_koli, sjd_ukuran, sjd_keterangan, sjd_nourut,
            sjd_nokirim, sjd_idkirim)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [
          nomor,
          x.r.sjd_spk_nomor,
          x.baru,
          Number(x.r.sjd_harga) || 0,
          x.koliBaru,
          x.r.sjd_ukuran || "",
          x.r.sjd_keterangan || "",
          urut++,
          x.r.sjd_nokirim || "",
          Number(x.r.sjd_idkirim) || 0,
        ],
      );
    }
    if (hdr.sj_prasj_released === 1)
      await conn.query(
        `UPDATE tsj_hdr SET sj_prasj_released = 0 WHERE sj_nomor = ?`,
        [nomor],
      );

    await tulisLogKoli(conn, [
      barisLog(
        nomor,
        "REVISI_SJ",
        "OK",
        `Revisi ke-${revisiKe}: ${sebab}`,
        user.kode,
        perangkat,
      ),
    ]);
    await conn.commit();
    return { nomor, revisi: revisiKe };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// Pending SJ Gudang FG (hanya dari menu Scan Muat)
const pendingScanMuat = (nomor, user, perangkat = "") =>
  setPending(nomor, { dariScan: true, user: user.kode, perangkat });

// ═══════════════════════════════════════════════════════════
// EXPORT
// ═══════════════════════════════════════════════════════════
const getExportData = async (
  tglAwal,
  tglAkhir,
  cabang = "",
  canLihatCus = false,
  gudang = "",
) => getBrowse(tglAwal, tglAkhir, cabang, canLihatCus, gudang);
// ═══════════════════════════════════════════════════════════
// EXPORT DETAIL — flat per baris detail, TAPI ikut sertakan semua
// kolom header (sama seperti getBrowse) supaya FE bisa kelompokkan
// per Nomor SJ dan render header cuma sekali per grup.
// ═══════════════════════════════════════════════════════════
const getExportDetail = async (
  tglAwal,
  tglAkhir,
  cabang = "",
  canLihatCus = false,
  gudang = "",
) => {
  let gudangFilter = "";
  const params = [tglAwal, tglAkhir];

  const gdgKode = resolveGudang(cabang, gudang);
  if (gdgKode) {
    gudangFilter = ` AND h.sj_gdg_kode = ?`;
    params.push(gdgKode);
  }

  const custCols = canLihatCus
    ? `h.sj_cus_kode AS KodeCustomer,
       c.cus_nama AS Customer,
       h.sj_alamat_customer AS Alamat,
       h.sj_kota_customer AS Kota,`
    : `"" AS KodeCustomer,
       "" AS Customer,
       "" AS Alamat,
       "" AS Kota,`;

  const [rows] = await db.query(
    `SELECT
       IF(h.sj_approve=1,'Sudah', IF(h.sj_approve=2,'Batal','')) AS Approved,
       v.divisi                                  AS Divisi,
       h.sj_nomor                                AS Nomor,
       DATE_FORMAT(h.sj_tanggal,'%Y-%m-%d')      AS Tanggal,
       h.sj_gdg_kode                              AS KodeGdg,
       g.gdg_nama                                 AS Gudang,
       ${custCols}
       h.sj_keterangan                             AS Keterangan,
       d.sjd_spk_nomor  AS SpkNomor,
       s.spk_nama       AS NamaBarang,
       d.sjd_ukuran     AS Ukuran,
       s.spk_panjang    AS Panjang,
       s.spk_lebar      AS Lebar,
       d.sjd_jumlah     AS Jumlah,
       d.sjd_keterangan AS KetDetail
     FROM tsj_hdr h
     INNER JOIN tsj_dtl d ON h.sj_nomor = d.sjd_sj_nomor
     LEFT JOIN tspk s ON s.spk_nomor = d.sjd_spk_nomor
     LEFT JOIN tgudang g ON g.gdg_kode = h.sj_gdg_kode
     LEFT JOIN tcustomer c ON c.cus_kode = h.sj_cus_kode
     LEFT JOIN tdivisi v ON v.kode = h.sj_divisi
     WHERE h.sj_status_otomatis = 0
       AND h.date_create >= '2020-08-24'
       AND h.sj_tanggal >= ? AND h.sj_tanggal <= ?
       ${gudangFilter}
     ORDER BY h.sj_nomor`,
    params,
  );
  return rows;
};

// ═══════════════════════════════════════════════════════════
// DIVISI LIST untuk bulk dialog (filter dropdown)
// ═══════════════════════════════════════════════════════════
const getDivisiList = async () => {
  const [rows] = await db.query(
    `SELECT kode, divisi AS nama FROM tdivisi ORDER BY kode`,
  );
  return rows;
};

module.exports = {
  getBrowse,
  getBrowseDetail,
  getAllNotApproved,
  approveSingle,
  setPending,
  batalSj,
  getBulkList,
  approveBulk,
  terapkanApprove,
  lepasScanSj,
  getBrowseScanMuat,
  muatScanMuat,
  scanKoli,
  lepasKoli,
  approveScanMuat,
  revisiScanMuat,
  pendingScanMuat,
  getExportData,
  getExportDetail,
  getDivisiList,
};
