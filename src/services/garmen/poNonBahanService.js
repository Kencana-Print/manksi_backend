const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");
const {
  BAGIAN_PO_ASET_LIHAT,
  JENIS_TERBATAS,
} = require("./poNonBahanFormService");
const { refreshTahapDariPr } = require("./tahapMintaService");

// --- GET BROWSE MASTER DETAIL ---
const getBrowse = async (startDate, endDate, jenis, cabang, user) => {
  let whereClause = `WHERE h.po_tanggal >= ? AND h.po_tanggal <= ?`;
  const params = [startDate, endDate];

  const bagianUser = user.bagian ? user.bagian.toUpperCase() : "";
  const bolehAset = BAGIAN_PO_ASET_LIHAT.includes(bagianUser);

  // Filter Jenis & Bagian (Logic Delphi FormCreate)
  if (jenis) {
    if (JENIS_TERBATAS.includes(jenis) && !bolehAset) {
      throw new Error(
        `Bagian Anda tidak berhak melihat PO ${jenis === "ASET" ? "Aset" : "Pekerjaan"}.`,
      );
    }
    whereClause += ` AND h.po_jenis = ?`;
    params.push(jenis);

    if (jenis === "SPAREPART") {
      if (bagianUser === "TEKNISI" || bagianUser === "IT") {
        whereClause += ` AND h.po_bagian = ?`;
        params.push(bagianUser);
      }
    }
  } else if (!bolehAset) {
    whereClause += ` AND h.po_jenis NOT IN ('ASET', 'PEKERJAAN')`;
  }

  // Filter Cabang
  // PO Pekerjaan tidak punya cabang tujuan, jadi tidak ikut filter cabang
  if (cabang && cabang !== "ALL" && jenis !== "PEKERJAAN") {
    whereClause += ` AND h.po_kecab = ?`;
    params.push(cabang);
  }

  // --- MASTER QUERY ---
  let selectSup =
    Number(user.flags?.lihatSup) === 1
      ? `h.po_sup_kode AS KdSup, s.sup_nama AS Supplier,`
      : `"" AS KdSup, "" AS Supplier,`;

  const queryMaster = `
    SELECT 
      h.po_nomor AS Nomor, h.po_jenis AS Jenis, DATE_FORMAT(h.po_tanggal, '%Y-%m-%d') AS Tanggal, 
      IF(h.po_direksi = 1, 'DIREKSI',
        IFNULL((SELECT GROUP_CONCAT(DISTINCT x.pod_mb_nomor ORDER BY x.pod_mb_nomor SEPARATOR ', ')
                FROM tgarmenpo_dtl x
                WHERE x.pod_nomor = h.po_nomor AND x.pod_mb_nomor <> ''), h.po_mb_nomor)
      ) AS NoMinta,
      ${selectSup}
      h.po_ket AS Keterangan, h.po_status AS Status, h.po_cab AS Cab, h.po_kecab AS KeCab, 
      IFNULL(h.user_create, "") AS Usr, IFNULL(h.user_modified, "") AS Modified,
      IFNULL((
        SELECT IFNULL(
          IF(pin_acc="" AND pin_dipakai="", "WAIT", 
            IF(pin_acc="Y" AND pin_dipakai="", "ACC", 
              IF(pin_acc="Y" AND pin_dipakai="Y", "", 
                IF(pin_acc="N", "TOLAK", "")
              )
            )
          ), "")
        FROM tspk_pin5 WHERE pin_trs="PO GARMEN" AND pin_nomor=h.po_nomor ORDER BY pin_urut DESC LIMIT 1
      ), "") AS Ngedit
    FROM tgarmenpo_hdr h
    LEFT JOIN tsupplier s ON s.sup_kode = h.po_sup_kode
    ${whereClause}
    ORDER BY h.po_nomor DESC
  `;

  // --- DETAIL QUERY ---
  let selectSpesifikasi =
    jenis === "SPAREPART" ||
    jenis === "ATK/RTK" ||
    jenis === "ASET" ||
    jenis === "PEKERJAAN"
      ? `d.pod_ket AS Spesifikasi, d.pod_kegunaan AS Kegunaan,`
      : `"" AS Spesifikasi, "" AS Kegunaan,`;

  let selectBeli =
    Number(user.flags?.lihatBeli) === 1
      ? `, d.pod_harga AS Harga,
         IFNULL(d.pod_ppn, 0) AS Ppn,
         (d.pod_jumlah * d.pod_harga * (1 + IFNULL(d.pod_ppn, 0) / 100)) AS Total,
         d.pod_satuan_ext AS SatuanExt,
         d.pod_qty_ext AS QtyExt,
         d.pod_harga_ext AS HargaExt`
      : `, 0 AS Harga, 0 AS Ppn, 0 AS Total,
         "" AS SatuanExt, 0 AS QtyExt, 0 AS HargaExt`;

  const queryDetail = `
    SELECT 
      d.pod_nomor AS Nomor, IF(h.po_direksi = 1, 'DIREKSI', d.pod_mb_nomor) AS NoMinta, d.pod_brg_kode AS Kode,
      IF(h.po_jenis = 'PEKERJAAN', d.pod_namaext,
        IF(b.brg_note="", b.brg_nama, CONCAT(b.brg_nama, " - ", b.brg_note))) AS Nama,
      d.pod_namaext AS NamaExt,
      IF(h.po_jenis = 'PEKERJAAN', d.pod_satuan_ext, b.brg_satuan) AS Satuan,
      ${selectSpesifikasi}
      d.pod_jumlah AS Jumlah,
      IFNULL((
        SELECT IFNULL(SUM(i.bpbd_jumlah), 0)
        FROM tgarmenbpb_dtl i
        INNER JOIN tgarmenbpb_hdr j ON j.bpb_nomor = i.bpbd_nomor
        WHERE j.bpb_po_nomor = d.pod_nomor AND i.bpbd_brg_kode = d.pod_brg_kode
      ), 0) AS QtyBpb
      ${selectBeli}
    FROM tgarmenpo_dtl d
    LEFT JOIN tgarmenpo_hdr h ON h.po_nomor = d.pod_nomor
    LEFT JOIN tgarmen_brg b ON b.brg_kode = d.pod_brg_kode
    ${whereClause}
    ORDER BY d.pod_nomor, d.pod_nourut ASC
  `;

  const [master] = await db.query(queryMaster, params);
  const [detail] = await db.query(queryDetail, params);

  // QtyBpb dari query = total BPB per PO + kode. Kalau kode yang sama muncul di
  // beberapa baris PO (dari permintaan berbeda), bagi FIFO menurut urutan baris;
  // baris terakhir menampung sisa/kelebihan. (detail sudah urut pod_nomor, pod_nourut)
  const barisTerakhir = new Map();
  detail.forEach((d, i) => barisTerakhir.set(`${d.Nomor}|${d.Kode}`, i));
  const sisaBpb = new Map();
  detail.forEach((d, i) => {
    const k = `${d.Nomor}|${d.Kode}`;
    if (!sisaBpb.has(k)) sisaBpb.set(k, Number(d.QtyBpb) || 0);
    const sisa = sisaBpb.get(k);
    const alok =
      barisTerakhir.get(k) === i ? sisa : Math.min(Number(d.Jumlah) || 0, sisa);
    sisaBpb.set(k, sisa - alok);
    d.QtyBpb = alok;
  });

  // Qty BPB di header = jumlah QtyBpb semua baris PO (hasil alokasi di atas)
  const totalBpb = new Map();
  detail.forEach((d) =>
    totalBpb.set(d.Nomor, (totalBpb.get(d.Nomor) || 0) + d.QtyBpb),
  );
  master.forEach((m) => {
    m.QtyBpb = totalBpb.get(m.Nomor) || 0;
  });

  return { master, detail };
};

// --- DELETE DATA ---
const deleteData = async (nomor) => {
  const conn = await db.getConnection();
  try {
    const [rows] = await conn.query(
      "SELECT po_tanggal, po_status FROM tgarmenpo_hdr WHERE po_nomor = ?",
      [nomor],
    );
    if (rows.length === 0) throw new Error("Data tidak ditemukan.");

    const data = rows[0];

    // 1. Cek Tutup Buku
    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    const tglPO = new Date(data.po_tanggal);
    if (zdtClose && tglPO < zdtClose) {
      throw new Error("Transaksi tersebut sudah close. Tidak bisa dihapus.");
    }

    // 2. Cek Status (Sesuai Delphi: if Status <> '' then Tidak bisa dihapus)
    if (data.po_status && data.po_status.trim() !== "") {
      throw new Error(`Sudah ${data.po_status.trim()}. Tidak bisa dihapus.`);
    }

    // 3. PO yang sudah punya penerimaan BPB tidak boleh dihapus
    const [[bpb]] = await conn.query(
      "SELECT COUNT(*) AS n FROM tgarmenbpb_hdr WHERE bpb_po_nomor = ?",
      [nomor],
    );
    if (Number(bpb.n) > 0) {
      throw new Error("PO sudah ada penerimaan BPB. Tidak bisa dihapus.");
    }

    // Permintaan yang dipakai PO ini, dicatat dulu sebelum baris PO dihapus
    const [mbs] = await conn.query(
      `SELECT DISTINCT pod_mb_nomor FROM tgarmenpo_dtl
       WHERE pod_nomor = ? AND pod_mb_nomor <> ''`,
      [nomor],
    );

    await conn.beginTransaction();
    await conn.query("DELETE FROM tgarmenpo_hdr WHERE po_nomor = ?", [nomor]);
    await conn.query("DELETE FROM tgarmenpo_dtl WHERE pod_nomor = ?", [nomor]);

    // Permintaan yang tidak dipakai PO lain kembali ke status kosong
    // (aturan sama dengan saat baris/permintaan dilepas di form PO)
    for (const r of mbs) {
      await conn.query(
        `UPDATE tgarmenmintabeli_hdr SET mb_status = ""
         WHERE mb_nomor = ? AND mb_status = "PROSES"
           AND NOT EXISTS (SELECT 1 FROM tgarmenpo_dtl WHERE pod_mb_nomor = ?)`,
        [r.pod_mb_nomor, r.pod_mb_nomor],
      );
    }
    await refreshTahapDariPr(
      conn,
      mbs.map((r) => r.pod_mb_nomor),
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

// --- REQUEST PIN 5 (Pengajuan Edit) ---
// Boleh diajukan bila PO terkunci: periode tutup buku, sudah ada BPB, atau status
// PROSES/CLOSE. Ditolak bila PO sudah punya Voucher (PON langsung atau BPG milik BPB-nya).
const requestPin = async (payload, userKode) => {
  const { nomor, keterangan, alasan } = payload;
  if (!String(alasan || "").trim()) throw new Error("Alasan wajib diisi.");

  const [[po]] = await db.query(
    `SELECT DATE_FORMAT(po_tanggal, '%Y-%m-%d') AS tgl, po_status
     FROM tgarmenpo_hdr WHERE po_nomor = ?`,
    [nomor],
  );
  if (!po) throw new Error("Nomor tersebut belum ada.");

  const [[vou]] = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM tvoucher_dtl
         WHERE voud_nota = ? AND voud_type = 'PON')
     + (SELECT COUNT(*) FROM tvoucher_dtl v
         INNER JOIN tgarmenbpb_hdr b ON b.bpb_nomor = v.voud_nota
         WHERE v.voud_type = 'BPG' AND b.bpb_po_nomor = ?) AS total`,
    [nomor, nomor],
  );
  if (Number(vou.total) > 0) {
    throw new Error(
      "PO sudah punya Voucher Pembayaran. Batalkan voucher terlebih dahulu sebelum mengajukan perubahan.",
    );
  }

  const [[bpb]] = await db.query(
    `SELECT COUNT(*) AS total FROM tgarmenbpb_hdr WHERE bpb_po_nomor = ?`,
    [nomor],
  );
  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const periodeTutup = !!(zdtClose && new Date(po.tgl) < zdtClose);
  const terkunci =
    periodeTutup ||
    Number(bpb.total) > 0 ||
    String(po.po_status || "").trim() !== "";
  if (!terkunci) {
    throw new Error(
      "Tidak perlu pengajuan perubahan data. Transaksi masih open.",
    );
  }

  // Hitung counter urut PIN: PIN terakhir belum dipakai -> timpa; sudah dipakai -> +1
  const [rowsCek] = await db.query(
    `SELECT pin_urut, pin_dipakai FROM tspk_pin5
     WHERE pin_trs="PO GARMEN" AND pin_nomor=?
     ORDER BY pin_urut DESC LIMIT 1`,
    [nomor],
  );
  let urut = 1;
  if (rowsCek.length > 0) {
    if (rowsCek[0].pin_dipakai === "") urut = rowsCek[0].pin_urut;
    else urut = rowsCek[0].pin_urut + 1;
  }

  await db.query(
    `INSERT INTO tspk_pin5 (
       pin_trs, pin_nomor, pin_urut, pin_tgl_trs, pin_ket, pin_tgl_minta, pin_user_minta, pin_alasan
     ) VALUES ("PO GARMEN", ?, ?, ?, ?, NOW(), ?, ?)
     ON DUPLICATE KEY UPDATE
       pin_acc = "", pin_tgl_minta = NOW(), pin_user_minta = VALUES(pin_user_minta), pin_alasan = VALUES(pin_alasan)`,
    [nomor, urut, po.tgl, keterangan || "", userKode, String(alasan).trim()],
  );
  return true;
};

module.exports = {
  getBrowse,
  deleteData,
  requestPin,
};
