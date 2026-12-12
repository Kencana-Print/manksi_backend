const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");
const { format } = require("date-fns");

// --- QUERY BROWSE MKB ---
// ⚠️ Charset antar tabel TIDAK sama (sama seperti salesOrderService):
//   - latin1  : tabel legacy (modul MKB, tspk, tmemospk, tspk_pin5, tcustomer, tplanningspk)
//   - utf8mb4 : tabel baru   (tsalesorder)  [sudah dicek via information_schema]
// Kalau dua sisi JOIN beda charset, MySQL meng-convert kolom di sisi tabel
// yang di-lookup -> index tidak terpakai -> full scan per baris. Jurusnya:
// CONVERT() nilai dari sisi driving ke charset kolom yang di-lookup.
const CS_LEGACY = "latin1";
const CS_NEW = "utf8mb4";

const getBrowseMkb = async (startDate, endDate, canLihatCus = false) => {
  // ⚠️ Kolom customer cuma diikutkan kalau user punya flag lihatCus
  // (user_lihat_cus di tuser) — replikasi kondisi `if zcus=1` di
  // Delphi ufrmBrowseMKB.btnRefreshClick. zcus BUKAN konstanta global,
  // itu per-user permission flag dari hasil login.
  const custCols = canLihatCus
    ? `c.cus_nama AS Customer, c.cus_alamat AS Alamat,`
    : `NULL AS Customer, NULL AS Alamat,`;

  // Optimasi: sebelumnya tiap baris detail MKB menjalankan 5 correlated
  // subquery (+ 5 lagi per MKB untuk po1/po2/crs0/crs/item, + 2 untuk
  // Plan/Ngedit). Sekarang semuanya di-pre-agregasi SEKALI (hanya untuk MKB
  // dalam rentang tanggal) lalu di-JOIN. Hasil & rumus Keterangan identik.
  const query = `
    WITH rng AS (
      SELECT mkb_nomor, mkb_spk_nomor
      FROM tmkb_hdr
      WHERE mkb_tanggal >= ? AND mkb_tanggal <= ?
    )
    SELECT 
      h.mkb_nomor AS Nomor, 
      h.mkb_tanggal AS Tanggal, 
      (z.po1 + z.po2) AS PO,
      IFNULL(so.so_nomor, IFNULL(s.spk_nomor, m.mspk_nomor)) AS SPK, 
      IFNULL(so.so_tanggal, IFNULL(s.spk_tanggal, m.mspk_tanggal)) AS TglSPK, 
      IFNULL(so.so_dateline, IFNULL(s.spk_dateline, m.mspk_dateline)) AS Dateline, 
      IFNULL(so.so_nama, IFNULL(s.spk_nama, m.mspk_nama)) AS NamaSpk,
      IFNULL(so.so_jumlah, IFNULL(s.spk_jumlah, m.mspk_jumlah)) AS JumlahSPK, 
      IFNULL(so.so_kain, IFNULL(s.spk_kain, m.mspk_kain)) AS Kain, 
      IFNULL(so.so_finishing, IFNULL(s.spk_finishing, m.mspk_finishing)) AS Finishing,
      ${custCols}
      
      IF((z.readyterima) >= z.butuh, 'Stok ready',
        IF(z.crs = z.item AND z.ready >= z.butuh, 'Stok ready',
          IF(z.crs0 = z.item AND (z.po1 + z.po2) = 0 AND z.terima = 0, 'Belum ready',
            IF(z.crs0 = z.item AND (z.po1 + z.po2) <> 0 AND z.terima = 0, 'Belum ready dan sudah po',
              IF(z.ready < z.butuh AND z.ready <> 0 AND (z.po1 + z.po2) = 0 AND z.terima = 0, 'Ready sebagian dan belum po',
                IF(z.ready < z.butuh AND z.ready <> 0 AND (z.po1 + z.po2) <> 0 AND z.terima = 0, 'Ready sebagian dan sudah po',
                  IF(z.terima > 0 AND z.readyterima < z.butuh AND z.terima <> 0, 'Belum ready dan kedatangan partial', 
                  '')
                )
              )
            )
          )
        )
      ) AS Keterangan,
      
      IF(LEFT(h.mkb_spk_nomor, 3) = 'MAP', 1, IFNULL(pl.n, 0)) AS Plan,
      
      IFNULL(
        IF(pin.pin_acc = '' AND pin.pin_dipakai = '', 'WAIT',
          IF(pin.pin_acc = 'Y' AND pin.pin_dipakai = '', 'ACC',
            IF(pin.pin_acc = 'Y' AND pin.pin_dipakai = 'Y', '',
              IF(pin.pin_acc = 'N', 'TOLAK', '')
            )
          )
        ), '') AS Ngedit,
      
      h.user_create AS usr, 
      h.date_create AS Created
      
    FROM tmkb_hdr h
    LEFT JOIN tsalesorder so ON so.so_nomor = CONVERT(h.mkb_spk_nomor USING ${CS_NEW})
    LEFT JOIN tspk s ON s.spk_nomor = CONVERT(h.mkb_spk_nomor USING ${CS_LEGACY})
    LEFT JOIN tmemospk m ON m.mspk_nomor = CONVERT(h.mkb_spk_nomor USING ${CS_LEGACY})
    -- kode customer berasal dari campuran so (utf8mb4) & spk/memo (latin1):
    -- samakan ke charset tcustomer supaya index cus_kode terpakai
    LEFT JOIN tcustomer c
      ON c.cus_kode = CONVERT(IFNULL(so.so_cus_kode, IFNULL(s.spk_cus_kode, m.mspk_cus_kode)) USING ${CS_LEGACY})

    -- Plan: sebelumnya 1 correlated COUNT(*) per baris, sekarang 1 JOIN
    LEFT JOIN (
      SELECT plan_spk, COUNT(*) AS n
      FROM tplanningspk
      WHERE plan_spk IN (SELECT mkb_spk_nomor FROM rng)
      GROUP BY plan_spk
    ) pl ON pl.plan_spk = h.mkb_spk_nomor

    -- Ngedit: pin terakhir per MKB, sebelumnya 1 correlated subquery per baris
    LEFT JOIN (
      SELECT pin_nomor, pin_acc, pin_dipakai FROM (
        SELECT pin_nomor, pin_acc, pin_dipakai,
               ROW_NUMBER() OVER (PARTITION BY pin_nomor ORDER BY pin_urut DESC) AS rn
        FROM tspk_pin5
        WHERE pin_trs = 'MKB' AND pin_nomor IN (SELECT mkb_nomor FROM rng)
      ) t WHERE rn = 1
    ) pin ON pin.pin_nomor = h.mkb_nomor

    LEFT JOIN (
      SELECT g.*, IFNULL(p1.n, 0) AS po1, IFNULL(p2.n, 0) AS po2
      FROM (
        SELECT 
          x.Nomor, 
          SUM(x.Butuh) AS butuh, 
          SUM(x.ready) AS ready, 
          SUM(x.SudahPO1 + x.SudahPO2) AS sudahpo, 
          SUM(IF((x.terimapo + x.nonpo + x.linkpo) > x.butuh, x.butuh, (x.terimapo + x.nonpo + x.linkpo))) AS terima,
          SUM(IF((x.terimapo + x.nonpo + x.linkpo + x.ready) > x.butuh, x.butuh, (x.terimapo + x.nonpo + x.linkpo + x.ready))) AS readyterima,
          SUM(x.isRs0) AS crs0,
          SUM(x.isRs) AS crs,
          COUNT(x.Butuh) AS item
        FROM (
          SELECT 
            d.mkbd_mkb_nomor AS Nomor,
            d.mkbd_jumlah AS Butuh, 
            d.mkbd_jumlah_rs AS ready,
            IFNULL(a1.q, 0) AS SudahPO1,
            IFNULL(a2.q, 0) AS SudahPO2,
            IFNULL(a3.q, 0) AS Terimapo,
            IFNULL(a4.q, 0) AS linkpo,
            IFNULL(a5.q, 0) AS nonpo,
            IF(d.mkbd_jumlah IS NOT NULL AND d.mkbd_jumlah_rs = 0, 1, 0) AS isRs0,
            IF(d.mkbd_jumlah IS NOT NULL AND d.mkbd_jumlah_rs <> 0, 1, 0) AS isRs
          FROM tmkb_dtl d
          INNER JOIN rng ON rng.mkb_nomor = d.mkbd_mkb_nomor

          -- SudahPO1: PO langsung ke MKB, per (MKB, bahan)
          LEFT JOIN (
            SELECT p.pod_mkb_nomor AS mkb, p.pod_bhn_kode AS bhn, SUM(p.pod_jumlah) AS q
            FROM tpo_dtl p
            WHERE p.pod_mkb_nomor IN (SELECT mkb_nomor FROM rng)
            GROUP BY p.pod_mkb_nomor, p.pod_bhn_kode
          ) a1 ON a1.mkb = d.mkbd_mkb_nomor AND a1.bhn = d.mkbd_bhn_kode

          -- SudahPO2: PO yang di-link lewat tmkb_dtl2, per (MKB, no urut)
          LEFT JOIN (
            SELECT i.mkbd2_mkb_nomor AS mkb, i.mkbd2_nourut AS urut, SUM(i.mkbd2_qty) AS q
            FROM tmkb_dtl2 i
            WHERE i.mkbd2_mkb_nomor IN (SELECT mkb_nomor FROM rng)
            GROUP BY i.mkbd2_mkb_nomor, i.mkbd2_nourut
          ) a2 ON a2.mkb = d.mkbd_mkb_nomor AND a2.urut = d.mkbd_nourut

          -- Terimapo: penerimaan (BPB) atas PO langsung, per (MKB, bahan)
          LEFT JOIN (
            SELECT p.pod_mkb_nomor AS mkb, p.pod_bhn_kode AS bhn, IFNULL(SUM(i.bpbd2_jumlah), 0) AS q
            FROM tpo_dtl p
            LEFT JOIN tbpb_dtl2 i ON i.bpbd2_po_nomor = p.pod_po_nomor AND i.bpbd2_nourut = p.pod_nourut
            WHERE p.pod_mkb_nomor IN (SELECT mkb_nomor FROM rng)
            GROUP BY p.pod_mkb_nomor, p.pod_bhn_kode
          ) a3 ON a3.mkb = d.mkbd_mkb_nomor AND a3.bhn = d.mkbd_bhn_kode

          -- linkpo: penerimaan atas PO yang di-link, per (MKB, no urut)
          LEFT JOIN (
            SELECT k.mkbd2_mkb_nomor AS mkb, k.mkbd2_nourut AS urut,
                   IF(k.mkbd2_qty <= SUM(p.bpbd2_jumlah), k.mkbd2_qty, SUM(p.bpbd2_jumlah)) AS q
            FROM tbpb_dtl2 p
            INNER JOIN tmkb_dtl2 k ON k.mkbd2_po_nomor = p.bpbd2_po_nomor AND k.mkbd2_pourut = p.bpbd2_nourut
            WHERE k.mkbd2_mkb_nomor IN (SELECT mkb_nomor FROM rng)
            GROUP BY k.mkbd2_mkb_nomor, k.mkbd2_nourut
          ) a4 ON a4.mkb = d.mkbd_mkb_nomor AND a4.urut = d.mkbd_nourut

          -- nonpo: penerimaan tanpa PO (tbpb_dtl), per (MKB, bahan, no urut)
          LEFT JOIN (
            SELECT i.bpbd_mkb AS mkb, i.bpbd_bhn_kode AS bhn, i.bpbd_nourut AS urut, SUM(i.bpbd_jumlah) AS q
            FROM tbpb_dtl i
            WHERE i.bpbd_mkb IN (SELECT mkb_nomor FROM rng)
            GROUP BY i.bpbd_mkb, i.bpbd_bhn_kode, i.bpbd_nourut
          ) a5 ON a5.mkb = d.mkbd_mkb_nomor AND a5.bhn = d.mkbd_bhn_kode AND a5.urut = d.mkbd_nourut
        ) x
        GROUP BY x.Nomor
      ) g
      LEFT JOIN (
        SELECT pod_mkb_nomor AS nomor, COUNT(DISTINCT pod_po_nomor) AS n
        FROM tpo_dtl
        WHERE pod_mkb_nomor IN (SELECT mkb_nomor FROM rng)
        GROUP BY pod_mkb_nomor
      ) p1 ON p1.nomor = g.Nomor
      LEFT JOIN (
        SELECT mkbd2_mkb_nomor AS nomor, COUNT(DISTINCT mkbd2_po_nomor) AS n
        FROM tmkb_dtl2
        WHERE mkbd2_mkb_nomor IN (SELECT mkb_nomor FROM rng)
        GROUP BY mkbd2_mkb_nomor
      ) p2 ON p2.nomor = g.Nomor
    ) z ON z.Nomor = h.mkb_nomor
    WHERE h.mkb_tanggal >= ? AND h.mkb_tanggal <= ?
    ORDER BY h.mkb_nomor
  `;

  const [rows] = await db.query(query, [
    startDate,
    endDate,
    startDate,
    endDate,
  ]);
  return rows;
};

// --- SO Divisi 3/4 yang belum dibuatkan MKB (prioritas tampil di atas, lepas dari filter tanggal) ---
const getSoBelumMkb = async () => {
  // NOT IN (SELECT ...) lintas charset (so_nomor utf8mb4 vs mkb_spk_nomor latin1)
  // tidak bisa pakai index -> diganti NOT EXISTS + CONVERT ke charset tmkb_hdr.
  // (filter mkb_spk_nomor <> '' tidak perlu lagi: so_nomor tidak pernah kosong)
  const query = `
    SELECT
      so.so_nomor AS Nomor,
      so.so_tanggal AS Tanggal,
      so.so_nomor AS SPK,
      so.so_tanggal AS TglSPK,
      so.so_dateline AS Dateline,
      so.so_nama AS NamaSpk,
      so.so_jumlah AS JumlahSPK,
      so.so_kain AS Kain,
      so.so_finishing AS Finishing,
      so.so_divisi AS Divisi
    FROM tsalesorder so
    WHERE so.so_aktif = 'Y' AND so.so_close = 0
      AND so.so_divisi IN ('3', '4')
      AND so.so_bahan = 'Y'
      AND so.so_cmo IS NOT NULL AND so.so_cmo <> ''
      AND NOT EXISTS (
        SELECT 1 FROM tmkb_hdr hx
        WHERE hx.mkb_spk_nomor = CONVERT(so.so_nomor USING ${CS_LEGACY})
      )
    ORDER BY so.so_dateline ASC
  `;
  const [rows] = await db.query(query);
  return rows;
};

// --- DATA DETAIL MKB (Rincian Barang) ---
const getDetailData = async (nomor) => {
  const query = `
    SELECT 
      x.Nomor, x.Nopo, x.Komponen, x.Warna, x.Jenis, x.Babaran, x.Kode, 
      x.NamaBahan, x.Satuan, x.Gramasi, x.Butuh, x.Ready, x.Akan_PO, 
      (x.SudahPO1 + x.SudahPO2) AS SudahPO, 
      (x.Terimapo + x.nonpo + x.linkpo) AS Terima, 
      (x.Butuh - x.Ready - (x.Terimapo + x.nonpo + x.linkpo)) AS Kurang
    FROM (
      SELECT 
        d.mkbd_mkb_nomor AS Nomor,
        IFNULL((SELECT hh.po_nomor FROM tpo_hdr hh INNER JOIN tpo_dtl dd ON hh.po_nomor=dd.pod_po_nomor WHERE dd.pod_bhn_kode=d.mkbd_bhn_kode AND dd.pod_mkb_nomor=d.mkbd_mkb_nomor LIMIT 1), "") AS Nopo,
        d.mkbd_komponen AS Komponen, 
        d.mkbd_warna AS Warna, 
        d.mkbd_jenis AS Jenis, 
        d.mkbd_babaran AS Babaran,
        d.mkbd_bhn_kode AS Kode,
        b.bhn_name AS NamaBahan,
        d.mkbd_bhn_satuan AS Satuan,
        b.bhn_gramasi AS Gramasi,
        d.mkbd_jumlah AS Butuh,
        d.mkbd_jumlah_rs AS Ready,
        d.mkbd_jumlah_po AS Akan_PO,
        IFNULL((SELECT SUM(i.pod_jumlah) FROM tpo_dtl i WHERE i.pod_mkb_nomor = h.mkb_nomor AND i.pod_bhn_kode = d.mkbd_bhn_kode), 0) AS SudahPO1,
        IFNULL((SELECT SUM(i.mkbd2_qty) FROM tmkb_dtl2 i WHERE i.mkbd2_mkb_nomor = d.mkbd_mkb_nomor AND i.mkbd2_nourut = d.mkbd_nourut), 0) AS SudahPO2,
        IFNULL((SELECT IFNULL(SUM(i.bpbd2_jumlah), 0) FROM tpo_dtl p LEFT JOIN tbpb_dtl2 i ON i.bpbd2_po_nomor = p.pod_po_nomor AND i.bpbd2_nourut = p.pod_nourut WHERE p.pod_mkb_nomor = d.mkbd_mkb_nomor AND p.pod_bhn_kode = d.mkbd_bhn_kode GROUP BY p.pod_bhn_kode, p.pod_mkb_nomor), 0) AS Terimapo,
        IFNULL((SELECT IF(k.mkbd2_qty <= SUM(p.bpbd2_jumlah), k.mkbd2_qty, SUM(p.bpbd2_jumlah)) FROM tbpb_dtl2 p INNER JOIN tmkb_dtl2 k ON k.mkbd2_po_nomor = p.bpbd2_po_nomor AND k.mkbd2_pourut = p.bpbd2_nourut WHERE k.mkbd2_mkb_nomor = d.mkbd_mkb_nomor AND k.mkbd2_nourut = d.mkbd_nourut), 0) AS linkpo,
        IFNULL((SELECT SUM(i.bpbd_jumlah) FROM tbpb_dtl i WHERE i.bpbd_mkb = h.mkb_nomor AND i.bpbd_bhn_kode = d.mkbd_bhn_kode AND i.bpbd_nourut = d.mkbd_nourut), 0) AS nonpo
      FROM tmkb_dtl d
      LEFT JOIN tmkb_hdr h ON h.mkb_nomor = d.mkbd_mkb_nomor
      LEFT JOIN tbahan b ON b.bhn_kode = d.mkbd_bhn_kode
      WHERE d.mkbd_mkb_nomor = ?
      ORDER BY d.mkbd_mkb_nomor, d.mkbd_nourut
    ) x
  `;
  const [rows] = await db.query(query, [nomor]);
  return rows;
};

// --- DATA PO TERKAIT (Sub-table) ---
const getLinkedPo = async (nomor) => {
  const query = `
    SELECT DISTINCT h.po_nomor AS nomor, DATE_FORMAT(h.po_tanggal, '%d-%m-%Y') AS tanggal, 'N' AS link
    FROM tpo_hdr h
    INNER JOIN tpo_dtl d ON d.pod_po_nomor = h.po_nomor
    WHERE d.pod_mkb_nomor = ?
    UNION ALL
    SELECT DISTINCT i.mkbd2_po_nomor, DATE_FORMAT(j.po_tanggal, '%d-%m-%Y'), 'Y' AS link
    FROM tmkb_dtl2 i
    LEFT JOIN tpo_hdr j ON j.po_nomor = i.mkbd2_po_nomor
    WHERE i.mkbd2_mkb_nomor = ?
  `;
  const [rows] = await db.query(query, [nomor, nomor]);
  return rows;
};

// --- HAPUS MKB ---
const deleteMkb = async (nomor, tglTransaksi) => {
  const conn = await db.getConnection();
  await conn.beginTransaction();
  try {
    // Validasi Tutup Buku
    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    if (zdtClose && new Date(tglTransaksi) <= zdtClose) {
      throw new Error("Transaksi tsb sudah close. Tidak bisa dihapus.");
    }

    // Eksekusi Hapus (Sesuai Delphi)
    await conn.query(`DELETE FROM tmkb_hdr WHERE mkb_nomor = ?`, [nomor]);
    await conn.query(
      `UPDATE tmkb_hdr SET mkb_spk_nomor = "" WHERE mkb_spk_nomor = ?`,
      [nomor],
    );

    await conn.commit();
    return true;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// --- PENGAJUAN PIN (PERUBAHAN DATA) ---
const requestPin = async (payload, user) => {
  const { nomor, tanggal, spk, alasan } = payload;

  if (!alasan?.trim()) throw new Error("Alasan harus diisi.");

  // Normalisasi ke 'YYYY-MM-DD' — payload.tanggal bisa berupa ISO string
  // lengkap (dari JS Date di frontend) yang ditolak MySQL untuk kolom DATE
  const tglTrs = format(new Date(tanggal), "yyyy-MM-dd");

  const conn = await db.getConnection();
  try {
    const [existing] = await conn.query(
      `SELECT pin_urut, pin_dipakai FROM tspk_pin5 WHERE pin_trs="MKB" AND pin_nomor=? ORDER BY pin_urut DESC LIMIT 1`,
      [nomor],
    );

    let urut = 1;
    if (existing.length > 0) {
      urut =
        existing[0].pin_dipakai === ""
          ? existing[0].pin_urut
          : existing[0].pin_urut + 1;
    }

    const queryInsert = `
      INSERT INTO tspk_pin5 (
        pin_trs, pin_nomor, pin_urut, pin_tgl_trs, pin_ket, 
        pin_tgl_minta, pin_user_minta, pin_alasan
      ) VALUES ('MKB', ?, ?, ?, ?, NOW(), ?, ?)
      ON DUPLICATE KEY UPDATE 
        pin_tgl_trs = ?, 
        pin_ket = ?, 
        pin_acc = "", 
        pin_tgl_minta = NOW(), 
        pin_user_minta = ?, 
        pin_alasan = ?
    `;

    await conn.query(queryInsert, [
      nomor,
      urut,
      tglTrs,
      spk,
      user.kode,
      alasan,
      tglTrs,
      spk,
      user.kode,
      alasan,
    ]);

    return { urut, status: "WAIT" };
  } finally {
    conn.release();
  }
};

// --- ALL DETAIL MKB (Untuk Export) ---
const getAllDetailData = async (startDate, endDate, canLihatCus = false) => {
  const custCols = canLihatCus
    ? `c.cus_nama AS Customer, c.cus_alamat AS Alamat,`
    : `NULL AS Customer, NULL AS Alamat,`;

  const query = `
    SELECT 
      x.Nomor, x.Tanggal, x.SPK, x.TglSPK, x.Dateline, x.NamaSpk, x.JumlahSPK, 
      x.Customer, x.Alamat,
      x.Komponen, x.Warna, x.Jenis, x.Babaran, x.Kode, 
      x.NamaBahan, x.Satuan, x.Gramasi, x.Butuh, x.Ready, x.Akan_PO, 
      (x.SudahPO1 + x.SudahPO2) AS SudahPO, 
      (x.Terimapo + x.nonpo + x.linkpo) AS Terima, 
      (x.Butuh - x.Ready - (x.Terimapo + x.nonpo + x.linkpo)) AS Kurang
    FROM (
      SELECT 
        d.mkbd_mkb_nomor AS Nomor,
        h.mkb_tanggal AS Tanggal,
        IFNULL(so.so_nomor, IFNULL(s.spk_nomor, m.mspk_nomor)) AS SPK, 
        IFNULL(so.so_tanggal, IFNULL(s.spk_tanggal, m.mspk_tanggal)) AS TglSPK, 
        IFNULL(so.so_dateline, IFNULL(s.spk_dateline, m.mspk_dateline)) AS Dateline, 
        IFNULL(so.so_nama, IFNULL(s.spk_nama, m.mspk_nama)) AS NamaSpk,
        IFNULL(so.so_jumlah, IFNULL(s.spk_jumlah, m.mspk_jumlah)) AS JumlahSPK, 
        ${custCols}
        d.mkbd_komponen AS Komponen, 
        d.mkbd_warna AS Warna, 
        d.mkbd_jenis AS Jenis, 
        d.mkbd_babaran AS Babaran,
        d.mkbd_bhn_kode AS Kode,
        b.bhn_name AS NamaBahan,
        d.mkbd_bhn_satuan AS Satuan,
        b.bhn_gramasi AS Gramasi,
        d.mkbd_jumlah AS Butuh,
        d.mkbd_jumlah_rs AS Ready,
        d.mkbd_jumlah_po AS Akan_PO,
        IFNULL((SELECT SUM(i.pod_jumlah) FROM tpo_dtl i WHERE i.pod_mkb_nomor = h.mkb_nomor AND i.pod_bhn_kode = d.mkbd_bhn_kode), 0) AS SudahPO1,
        IFNULL((SELECT SUM(i.mkbd2_qty) FROM tmkb_dtl2 i WHERE i.mkbd2_mkb_nomor = d.mkbd_mkb_nomor AND i.mkbd2_nourut = d.mkbd_nourut), 0) AS SudahPO2,
        IFNULL((SELECT IFNULL(SUM(i.bpbd2_jumlah), 0) FROM tpo_dtl p LEFT JOIN tbpb_dtl2 i ON i.bpbd2_po_nomor = p.pod_po_nomor AND i.bpbd2_nourut = p.pod_nourut WHERE p.pod_mkb_nomor = d.mkbd_mkb_nomor AND p.pod_bhn_kode = d.mkbd_bhn_kode GROUP BY p.pod_bhn_kode, p.pod_mkb_nomor), 0) AS Terimapo,
        IFNULL((SELECT IF(k.mkbd2_qty <= SUM(p.bpbd2_jumlah), k.mkbd2_qty, SUM(p.bpbd2_jumlah)) FROM tbpb_dtl2 p INNER JOIN tmkb_dtl2 k ON k.mkbd2_po_nomor = p.bpbd2_po_nomor AND k.mkbd2_pourut = p.bpbd2_nourut WHERE k.mkbd2_mkb_nomor = d.mkbd_mkb_nomor AND k.mkbd2_nourut = d.mkbd_nourut), 0) AS linkpo,
        IFNULL((SELECT SUM(i.bpbd_jumlah) FROM tbpb_dtl i WHERE i.bpbd_mkb = h.mkb_nomor AND i.bpbd_bhn_kode = d.mkbd_bhn_kode AND i.bpbd_nourut = d.mkbd_nourut), 0) AS nonpo
      FROM tmkb_dtl d
      LEFT JOIN tmkb_hdr h ON h.mkb_nomor = d.mkbd_mkb_nomor
      LEFT JOIN tbahan b ON b.bhn_kode = d.mkbd_bhn_kode
      LEFT JOIN tsalesorder so ON so.so_nomor = h.mkb_spk_nomor
      LEFT JOIN tspk s ON s.spk_nomor = h.mkb_spk_nomor
      LEFT JOIN tmemospk m ON m.mspk_nomor = h.mkb_spk_nomor
      LEFT JOIN tcustomer c ON c.cus_kode = IFNULL(so.so_cus_kode, IFNULL(s.spk_cus_kode, m.mspk_cus_kode))
      WHERE h.mkb_tanggal >= ? AND h.mkb_tanggal <= ?
    ) x
    ORDER BY x.Tanggal DESC, x.Nomor DESC
  `;
  const [rows] = await db.query(query, [startDate, endDate]);
  return rows;
};

module.exports = {
  getBrowseMkb,
  getSoBelumMkb,
  getDetailData,
  getLinkedPo,
  deleteMkb,
  requestPin,
  getAllDetailData,
};
