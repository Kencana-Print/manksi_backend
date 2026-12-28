// backend/src/services/mmt/finance/poJasaMmtService.js
const pool = require("../../../config/database");
const tutupBukuService = require("../../tutupBukuService");
const { bolehLihatRekening } = require("../../master/supplierService");

// Rekening / atas nama di laporan & cetak PO Jasa MMT: bagian yang sudah berwenang ditambah
// ADMIN, FINANCE, EDP. Hanya berlaku di PO Jasa MMT; Master Supplier dan lookup tidak berubah.
const BAGIAN_REKENING_PO_JASA = ["ADMIN", "FINANCE", "EDP"];
const bolehRekeningPoJasa = (user) =>
  bolehLihatRekening(user) ||
  BAGIAN_REKENING_PO_JASA.includes(String(user?.bagian || "").toUpperCase());

const PIN_TRS = "PO JASA MMT";

/**
 * Mendapatkan daftar PO Jasa MMT dari tabel mandiri: tpojasa_mmt_hdr
 */
const getPoJasaBrowse = async (startDate, endDate, userCab) => {
  const isDateStr = (v) =>
    typeof v === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    !Number.isNaN(Date.parse(v));
  const dateConds = [];
  const params = [];
  if (isDateStr(startDate)) {
    dateConds.push("h.poe_tanggal >= ?");
    params.push(startDate);
  }
  if (isDateStr(endDate)) {
    dateConds.push("h.poe_tanggal <= ?");
    params.push(endDate);
  }

  const sql = `
    SELECT x.*,
      IFNULL((
        SELECT 
          IF(pin_acc = '' AND pin_dipakai = '', 'WAIT',
          IF(pin_acc = 'Y' AND pin_dipakai = '', 'ACC',
          IF(pin_acc = 'Y' AND pin_dipakai = 'Y', '',
          IF(pin_acc = 'N', 'TOLAK', ''))))
        FROM tspk_pin5 
        WHERE pin_trs = "PO JASA MMT" AND pin_nomor = x.Nomor 
        ORDER BY pin_urut DESC LIMIT 1
      ), "") AS Ngedit,
      IFNULL((
        SELECT 'Y' FROM tspk_pin5
        WHERE pin_acc = '' AND pin_trs = 'PO JASA MMT HAPUS' AND pin_nomor = x.Nomor
        ORDER BY pin_urut DESC LIMIT 1
      ), '') AS hapus
    FROM (
      SELECT 
        h.poe_nomor AS Nomor, h.poe_tanggal AS Tanggal, h.poe_dateline AS DateLinePO,
        h.poe_cab AS Cab, h.poe_spk_nomor AS SPK, s.spk_nama AS NamaSPK,
        h.poe_sup AS KdSup, IFNULL(u.Sup_nama, h.poe_sup) AS Supplier, h.poe_jumlah AS QtyPO,
        ((SELECT IFNULL(SUM(hh.bpe_jumlah), 0) FROM tbpbpoexternal_hdr hh WHERE hh.bpe_po = h.poe_nomor) + (SELECT IFNULL(SUM(bj.bpj_jumlah), 0) FROM tbpj_hdr bj WHERE bj.bpj_po_nomor = h.poe_nomor)) AS QtyBPB,
        h.poe_bahansendiri AS BahanSendiri,
        IFNULL(h.poe_potongan_bahan, 0) AS PotonganBahan,
        IFNULL(h.poe_total_bersih, (h.poe_total - IFNULL(h.poe_potongan_bahan, 0))) AS TagihanBersih,
        (
          SELECT IFNULL(SUM(b.poeb_selisih), 0) 
          FROM tpojasa_mmt_dtl_bahan b 
          WHERE b.poeb_nomor = h.poe_nomor
        ) AS SelisihBahan,
        h.poe_total AS Nominal,
        (SELECT IFNULL(SUM(c.poed2_nominal), 0) FROM tpojasa_mmt_dtl2 c WHERE c.poed2_nomor = h.poe_nomor) AS DP,
        (SELECT IFNULL(SUM(v.voud_total), 0) FROM tvoucher_dtl v WHERE v.voud_nota = h.poe_nomor) AS Voucher,
        h.poe_status AS Status, h.user_create AS Usr, h.date_create AS Created
      FROM tpojasa_mmt_hdr h
      LEFT JOIN tspk s ON s.spk_nomor = h.poe_spk_nomor
      LEFT JOIN tsupplier u ON u.Sup_kode = h.poe_sup
      WHERE 1=1
      ${dateConds.length ? "AND " + dateConds.join(" AND ") : ""}
      AND h.poe_cab IN ('P02', 'P04', 'P05', 'MT1')
      ${userCab ? "AND h.poe_cab IN (?)" : ""}
    ) x
    ORDER BY x.Nomor DESC
  `;

  if (userCab) params.push(userCab);

  const [rows] = await pool.query(sql, params);
  return rows;
};

/**
 * Logika Hapus PO Jasa (tpojasa_mmt_*)
 */
const deletePoJasa = async (nomor, userCab) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [rows] = await connection.query(
      `SELECT poe_tanggal, poe_status, poe_cab,
        DATE_FORMAT(date_create, '%Y-%m-%d') AS tgl_create,
        ((SELECT IFNULL(SUM(bpe_jumlah), 0) FROM tbpbpoexternal_hdr WHERE bpe_po = poe_nomor) + (SELECT IFNULL(SUM(bpj_jumlah), 0) FROM tbpj_hdr WHERE bpj_po_nomor = poe_nomor)) as QtyBPB,
        (SELECT IFNULL(SUM(voud_total), 0) FROM tvoucher_dtl WHERE voud_nota = poe_nomor) as Voucher
       FROM tpojasa_mmt_hdr WHERE poe_nomor = ?`,
      [nomor],
    );

    if (rows.length === 0) throw new Error("Data PO Jasa tidak ditemukan");
    const data = rows[0];

    if (userCab && !userCab.includes(data.poe_cab)) {
      throw new Error("Bukan data cabang anda");
    }

    if (await tutupBukuService.isPeriodeTutup(data.poe_tanggal, PIN_TRS)) {
      throw new Error("Transaksi tsb sudah close periode. Tidak bisa dihapus.");
    }

    // Sama dengan PO Jasa garmen: hapus langsung hanya bila dibuat hari ini (WIB).
    const d = new Date(
      new Date().toLocaleString("en-US", { timeZone: "Asia/Jakarta" }),
    );
    const todayWIB = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (data.tgl_create !== todayWIB) {
      throw new Error("Perlu Pengajuan Hapus Data.");
    }

    if (data.poe_status !== "OPEN") {
      throw new Error("PO Jasa sudah diproses/close. Tidak bisa dihapus.");
    }
    if (Number(data.QtyBPB) > 0) {
      throw new Error("PO Jasa sudah ada Penerimaan (BPB). Tidak bisa dihapus.");
    }
    if (Number(data.Voucher) > 0) {
      throw new Error("PO Jasa sudah ada dibuatkan Voucher pembayaran. Tidak bisa dihapus.");
    }

    await connection.query("DELETE FROM tpojasa_mmt_dtl_alokasi WHERE poeda_nomor = ?", [nomor]);
    await connection.query("DELETE FROM tpojasa_mmt_dtl2 WHERE poed2_nomor = ?", [nomor]);
    await connection.query("DELETE FROM tpojasa_mmt_custom WHERE poed_nomor = ?", [nomor]);
    await connection.query("DELETE FROM tpojasa_mmt_dtl_bahan WHERE poeb_nomor = ?", [nomor]);
    await connection.query("DELETE FROM tpojasa_mmt_hdr WHERE poe_nomor = ?", [nomor]);

    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

/**
 * Pengajuan Penghapusan Data (PIN) — sama dengan PO Jasa garmen, pin_trs "PO JASA MMT HAPUS"
 */
const pengajuanHapus = async (nomor, tanggal, keterangan, alasan, userKode) => {
  const [[lastPin]] = await pool.query(
    `SELECT pin_urut FROM tspk_pin5
     WHERE pin_trs = 'PO JASA MMT HAPUS' AND pin_acc = '' AND pin_nomor = ?`,
    [nomor],
  );
  const urut = lastPin ? lastPin.pin_urut : 1;

  await pool.query(
    `INSERT INTO tspk_pin5
       (pin_trs, pin_nomor, pin_urut, pin_tgl_trs, pin_ket, pin_jenis,
        pin_tgl_minta, pin_user_minta, pin_alasan)
     VALUES ('PO JASA MMT HAPUS', ?, ?, ?, ?, 'HAPUS', NOW(), ?, ?)
     ON DUPLICATE KEY UPDATE
       pin_tgl_trs = ?, pin_ket = ?,
       pin_acc = '', pin_tgl_minta = NOW(),
       pin_user_minta = ?, pin_alasan = ?`,
    [nomor, urut, tanggal, keterangan || "", userKode, alasan,
     tanggal, keterangan || "", userKode, alasan],
  );
  return urut;
};

/**
 * Export detail: satu baris per item kerja per PO, dalam rentang tanggal
 */
const getExportDetail = async (startDate, endDate, userCab) => {
  const params = [startDate, endDate];
  const [rows] = await pool.query(
    `SELECT h.poe_nomor AS Nomor, h.poe_cab AS Cab,
            DATE_FORMAT(h.poe_tanggal, '%Y-%m-%d') AS Tanggal,
            h.poe_sup AS KdSup, IFNULL(u.Sup_nama, h.poe_sup) AS Supplier,
            h.poe_spk_nomor AS SPK, COALESCE(s.spk_nama, m.mspk_nama) AS NamaSPK,
            COALESCE(s.spk_panjang, m.mspk_panjang, 0) AS Panjang,
            COALESCE(s.spk_lebar, m.mspk_lebar, 0) AS Lebar,
            d.poeb_nama AS Item, d.poeb_satuan AS Satuan,
            d.poeb_est_pakai AS Basis, d.poeb_harga AS Tarif,
            d.poeb_qty_keluar AS Output, d.poeb_potongan AS Upah
     FROM tpojasa_mmt_hdr h
     JOIN tpojasa_mmt_dtl_bahan d ON d.poeb_nomor = h.poe_nomor AND d.poeb_ket = 'KERJA'
     LEFT JOIN tspk s ON s.spk_nomor = h.poe_spk_nomor
     LEFT JOIN tmemospk m ON m.mspk_nomor = h.poe_spk_nomor
     LEFT JOIN tsupplier u ON u.Sup_kode = h.poe_sup
     WHERE h.poe_tanggal >= ? AND h.poe_tanggal <= ?
       AND h.poe_cab IN ('P02', 'P04', 'P05', 'MT1')
       ${userCab ? "AND h.poe_cab IN (?)" : ""}
     ORDER BY h.poe_nomor, d.poeb_nourut`,
    userCab ? [...params, userCab] : params,
  );
  return rows;
};

// Rekening per mitra untuk laporan tarif; kosong bila bagian user tidak berwenang
const getRekeningMitra = async (kodeList, user) => {
  const rekening = {};
  if (!bolehRekeningPoJasa(user) || kodeList.length === 0) {
    return { rekening, rekeningTerkunci: !bolehRekeningPoJasa(user) };
  }
  const [rows] = await pool.query(
    `SELECT supd_kode AS Kode, supd_rekening AS Rekening, supd_atasnama AS AtasNama
     FROM tsupplieritem WHERE supd_kode IN (?) AND supd_rekening <> ''
     ORDER BY supd_kode, supd_rekening`,
    [kodeList],
  );
  for (const r of rows) rekening[r.Kode] ??= r;
  return { rekening, rekeningTerkunci: false };
};

/**
 * Pengajuan Perubahan Data (PIN)
 */
const ajukanPerubahan = async (nomor, alasan, currentUser) => {
  const [rowsPin] = await pool.query(
    'SELECT pin_urut, pin_dipakai FROM tspk_pin5 WHERE pin_trs="PO JASA MMT" AND pin_nomor=? ORDER BY pin_urut DESC LIMIT 1',
    [nomor],
  );

  let urut = 1;
  if (rowsPin.length > 0) {
    const lastRecord = rowsPin[0];
    urut =
      lastRecord.pin_dipakai === ""
        ? lastRecord.pin_urut
        : lastRecord.pin_urut + 1;
  }

  const [rowsHeader] = await pool.query(
    "SELECT poe_tanggal, poe_spk_nomor FROM tpojasa_mmt_hdr WHERE poe_nomor=?",
    [nomor],
  );
  if (rowsHeader.length === 0) throw new Error("Header PO Jasa tidak ditemukan");

  const sql = `
    INSERT INTO tspk_pin5 
    (pin_trs, pin_nomor, pin_urut, pin_tgl_trs, pin_ket, pin_jenis, pin_tgl_minta, pin_user_minta, pin_alasan)
    VALUES ("PO JASA MMT", ?, ?, ?, ?, 'UBAH', NOW(), ?, ?)
    ON DUPLICATE KEY UPDATE
    pin_tgl_trs=VALUES(pin_tgl_trs), pin_ket=VALUES(pin_ket),
    pin_acc="", pin_tgl_minta=NOW(), pin_user_minta=VALUES(pin_user_minta), pin_alasan=VALUES(pin_alasan)
  `;

  await pool.query(sql, [
    nomor,
    urut,
    rowsHeader[0].poe_tanggal,
    rowsHeader[0].poe_spk_nomor,
    currentUser,
    alasan,
  ]);

  return { status: "WAIT", urut };
};

/**
 * Lookup PO Jasa untuk BPB
 */
const getLookupPoForBpb = async (keyword) => {
  try {
    let sql = `
      SELECT 
        h.poe_nomor AS Nomor, 
        h.poe_tanggal AS Tanggal, 
        h.poe_sup AS KodeSup, 
        u.Sup_nama AS Supplier,
        h.poe_spk_nomor AS SPK,
        h.poe_status AS Status,
        h.poe_jumlah AS TotalQtyPO,
        IFNULL(h.poe_potongan_bahan, 0) AS PotonganBahan,
        ((SELECT IFNULL(SUM(bpe_jumlah), 0) FROM tbpbpoexternal_hdr WHERE bpe_po = h.poe_nomor) + (SELECT IFNULL(SUM(bpj_jumlah), 0) FROM tbpj_hdr WHERE bpj_po_nomor = h.poe_nomor)) AS TotalQtyBPB
      FROM tpojasa_mmt_hdr h
      LEFT JOIN tsupplier u ON u.Sup_kode = h.poe_sup
      WHERE 1=1
    `;

    const params = [];
    if (keyword) {
      sql += ` AND (h.poe_nomor LIKE ? OR u.Sup_nama LIKE ? OR h.poe_spk_nomor LIKE ?)`;
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }

    sql += ` ORDER BY h.poe_nomor DESC LIMIT 100`;

    const [rows] = await pool.query(sql, params);
    return rows;
  } catch (error) {
    throw new Error("Gagal mengambil lookup PO Jasa: " + error.message);
  }
};

/**
 * Detail PO Jasa untuk BPB
 */
const getPoDetailForBpb = async (noPo) => {
  try {
    const sql = `
      SELECT h.*, 
        s.spk_nama, s.spk_kain, s.spk_ukuran, s.spk_jumlah, s.spk_jo_kode, 
        s.spk_divisi, s.spk_panjang, s.spk_lebar,
        v.divisi AS nama_divisi, 
        j.jo_nama,
        u.Sup_nama, u.Sup_alamat, u.Sup_kota,
        ((SELECT IFNULL(SUM(bh.bpe_jumlah), 0)
          FROM tbpbpoexternal_hdr bh
          WHERE bh.bpe_po = h.poe_nomor)
         + (SELECT IFNULL(SUM(bj.bpj_jumlah), 0)
            FROM tbpj_hdr bj WHERE bj.bpj_po_nomor = h.poe_nomor)) AS totalTerima,
        (SELECT IFNULL(SUM(bh.bpe_finishing), 0)
         FROM tbpbpoexternal_hdr bh 
         WHERE bh.bpe_po = h.poe_nomor) AS totalFinishing
      FROM tpojasa_mmt_hdr h
      LEFT JOIN tspk s ON s.spk_nomor = h.poe_spk_nomor
      LEFT JOIN tdivisi v ON v.kode = s.spk_divisi
      LEFT JOIN tjenisorder j ON j.jo_kode = s.spk_jo_kode
      LEFT JOIN tsupplier u ON u.Sup_kode = h.poe_sup
      WHERE h.poe_nomor = ?
    `;

    const [rows] = await pool.query(sql, [noPo]);
    if (rows.length === 0) return null;

    const header = rows[0];

    const [alokasi] = await pool.query(
      `SELECT poeda_nomor AS NomorPO, poeda_nourut AS NoUrut, 
              poeda_kota AS KodeBrg, poeda_kota AS NamaBrg, 
              poeda_jumlah AS QtyPO 
       FROM tpojasa_mmt_dtl_alokasi 
       WHERE poeda_nomor = ? ORDER BY poeda_nourut`,
      [noPo],
    );

    const [bahanList] = await pool.query(
      `SELECT * FROM tpojasa_mmt_dtl_bahan WHERE poeb_nomor = ? ORDER BY poeb_nourut`,
      [noPo],
    );

    return {
      ...header,
      alokasi,
      bahanList,
      details: alokasi,
    };
  } catch (error) {
    console.error("Database Error (getPoDetailForBpb):", error);
    throw error;
  }
};

/**
 * Total yang sudah diterima
 */
const getSudahTerima = async (noPo) => {
  const sql = `
    SELECT IFNULL(SUM(h.bpe_jumlah), 0) AS totalTerima
    FROM tbpbpoexternal_hdr h
    WHERE h.bpe_po = ?
  `;
  const [rows] = await pool.query(sql, [noPo]);
  return rows[0].totalTerima;
};

// Satuan dasar upah: M2 (panjang x lebar SPK), PCS (per lembar) atau TITIK (mata ayam).
const SATUAN_KERJA = ["M2", "PCS", "TITIK"];
// ── Gudang asal PO Jasa MMT ──
// Kolom poe_gdgp_kode dibuat lewat migrasi (scripts/sql/20261221_tpojasa_mmt_hdr_gudang_asal.sql).
// Sebelum migrasi dijalankan, fitur gudang asal diam (tidak error).
let _adaKolomGudang = null;
const adaKolomGudang = async () => {
  if (_adaKolomGudang) return true;
  const [r] = await pool.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'tpojasa_mmt_hdr'
       AND column_name = 'poe_gdgp_kode' LIMIT 1`,
  );
  _adaKolomGudang = r.length > 0;
  return _adaKolomGudang;
};

// Gudang asal PO Jasa MMT dari master gudang (tgudang), dibatasi GPM dan WH-16, yang aktif.
const SQL_GUDANG_MMT = `FROM tgudang
  WHERE gdg_status = 0 AND gdg_kode IN ('GPM', 'WH-16')`;

const getGudangAsalMmt = async () => {
  const [rows] = await pool.query(
    `SELECT gdg_kode AS Kode, TRIM(gdg_nama) AS Nama ${SQL_GUDANG_MMT} ORDER BY gdg_kode`,
  );
  return { aktif: await adaKolomGudang(), items: rows };
};

// Gudang asal tersimpan di PO (null bila kolom belum ada / belum diisi).
const getGudangAsalPo = async (nomorPo, conn = pool) => {
  if (!(await adaKolomGudang())) return null;
  const [[r]] = await conn.query(
    `SELECT h.poe_gdgp_kode AS kode, TRIM(g.gdg_nama) AS nama
     FROM tpojasa_mmt_hdr h
     LEFT JOIN tgudang g ON g.gdg_kode = h.poe_gdgp_kode AND g.gdg_status = 0
     WHERE h.poe_nomor = ?`,
    [nomorPo],
  );
  return r && r.kode && r.nama ? r : null;
};

const KET_KERJA = "KERJA"; // penanda baris kerja di tpojasa_mmt_dtl_bahan
const KET_KOMPONEN = "KOMPONEN"; // penanda baris komponen kwitansi
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const normSatuanKerja = (v) => {
  const s = String(v ?? "").trim().toUpperCase();
  return SATUAN_KERJA.includes(s) ? s : "";
};

// upah = output (lembar) x basis x tarif. Basis: M2 -> P x L, TITIK -> jumlah titik, PCS -> 1.
const hitungUpahKerja = ({ satuan, panjang, lebar, titik, tarif, output }) => {
  const s = normSatuanKerja(satuan);
  const basis =
    s === "M2"
      ? (Number(panjang) || 0) * (Number(lebar) || 0)
      : s === "TITIK"
        ? Number(titik) || 0
        : 1;
  return { basis, upah: round2((Number(output) || 0) * basis * (Number(tarif) || 0)) };
};

// Sama dengan ROUNDUP(total, -2) di Excel.
const bulatkanRatusan = (n) => Math.ceil(round2(n) / 100) * 100;

/**
 * Simpan / Ubah PO Jasa MMT. Satu PO satu SPK (poe_spk_nomor).
 * Baris kerja dan komponen disimpan di tpojasa_mmt_dtl_bahan, dibedakan lewat poeb_ket:
 *   KERJA    : poeb_nama=jenis, poeb_satuan=M2/PCS/TITIK, poeb_est_pakai=basis,
 *              poeb_qty_keluar=output (lembar), poeb_harga=tarif, poeb_potongan=upah
 *   KOMPONEN : poeb_nama=nama, poeb_satuan=satuan, poeb_qty_keluar=banyaknya
 * Total dihitung ulang di server.
 */
const savePoJasa = async (payload, currentUser) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const userAktif = currentUser || payload.currentUser || "SYSTEM";
    let nomorPo = payload.poe_nomor;
    const isNewMode =
      !payload.isEditMode || !nomorPo || nomorPo === "AUTO";
    let approvedPinUrut = 0;
    let existingPo = null;

    if (!String(payload.poe_sup || "").trim()) {
      throw new Error("Mitra / vendor wajib diisi.");
    }
    // Mitra wajib dari master supplier (kode tersimpan di poe_sup), bukan teks bebas,
    // supaya bisa dicocokkan ke BPB dan Voucher Pembayaran.
    {
      const [supRows] = await connection.query(
        "SELECT Sup_kode FROM tsupplier WHERE Sup_kode = ? LIMIT 1",
        [String(payload.poe_sup).trim()],
      );
      if (supRows.length === 0) {
        throw new Error(
          "Mitra harus dipilih dari master supplier (tombol cari), tidak boleh diketik bebas.",
        );
      }
    }
    const spkNomor = String(payload.poe_spk_nomor || "").trim();
    if (!spkNomor) throw new Error("Nomor SPK wajib diisi.");

    // Cabang PO Jasa MMT hanya P02/P04/P05/MT1 (bukan HO atau kosong)
    {
      const cabPo = String(payload.poe_cab || "").trim().toUpperCase();
      if (!["P02", "P04", "P05", "MT1"].includes(cabPo)) {
        throw new Error("Cabang PO Jasa MMT harus P02, P04, P05, atau MT1.");
      }
      payload.poe_cab = cabPo;
    }

    // Panjang x lebar selalu dari master SPK
    const [spkRows] = await connection.query(
      `SELECT spk_panjang, spk_lebar FROM tspk WHERE spk_nomor = ?
       UNION ALL
       SELECT mspk_panjang, mspk_lebar FROM tmemospk WHERE mspk_nomor = ?
       LIMIT 1`,
      [spkNomor, spkNomor],
    );
    if (spkRows.length === 0) throw new Error(`SPK ${spkNomor} tidak ditemukan.`);
    const panjang = Number(spkRows[0].spk_panjang) || 0;
    const lebar = Number(spkRows[0].spk_lebar) || 0;

    // 1. Cek voucher & tutup buku sisi server
    if (isNewMode) {
      if (await tutupBukuService.isPeriodeTutup(payload.poe_tanggal, PIN_TRS)) {
        throw new Error(
          "Anda tidak boleh input di tanggal periode yg sudah diclose.",
        );
      }
    } else {
      const [existingRows] = await connection.query(
        `SELECT poe_tanggal, poe_status, poe_sup, poe_spk_nomor, poe_jumlah, poe_total_bersih,
                (SELECT IFNULL(SUM(bpj_jumlah), 0) FROM tbpj_hdr WHERE bpj_po_nomor = poe_nomor)
                + (SELECT IFNULL(SUM(bpe_jumlah), 0) FROM tbpbpoexternal_hdr WHERE bpe_po = poe_nomor)
                  AS qty_bpb
         FROM tpojasa_mmt_hdr WHERE poe_nomor = ? LIMIT 1 FOR UPDATE`,
        [nomorPo],
      );
      if (existingRows.length === 0) {
        throw new Error("Data PO Jasa tidak ditemukan.");
      }
      // PO yang sudah CLOSE (selesai diterima/ditutup di BPB) tidak boleh diubah
      if (existingRows[0].poe_status === "CLOSE") {
        throw new Error(
          "PO Jasa sudah CLOSE. Tidak bisa diubah. Batalkan centang Close PO pada BPB terakhir bila perlu membuka kembali.",
        );
      }
      existingPo = existingRows[0];

      const [voucherCheck] = await connection.query(
        `SELECT 1 FROM tvoucher_dtl WHERE voud_nota = ? LIMIT 1`,
        [nomorPo],
      );
      if (voucherCheck.length > 0) {
        throw new Error(
          "PO Jasa tersebut sudah ada pembayaran. Transaksi tidak bisa disimpan / diubah.",
        );
      }

      const existingClosed = await tutupBukuService.isPeriodeTutup(
        existingRows[0].poe_tanggal,
        PIN_TRS,
      );
      const newClosed = await tutupBukuService.isPeriodeTutup(
        payload.poe_tanggal,
        PIN_TRS,
      );
      if (existingClosed || newClosed) {
        const [pinRows] = await connection.query(
          `SELECT pin_urut, pin_acc, pin_dipakai FROM tspk_pin5
           WHERE pin_trs = ? AND pin_nomor = ?
           ORDER BY pin_urut DESC LIMIT 1`,
          [PIN_TRS, nomorPo],
        );
        const latestPin = pinRows[0];
        if (
          !latestPin ||
          latestPin.pin_acc !== "Y" ||
          latestPin.pin_dipakai !== ""
        ) {
          throw new Error(
            "Transaksi tsb sudah diclose. Silahkan minta approve untuk bisa menyimpan perubahan data.",
          );
        }
        approvedPinUrut = Number(latestPin.pin_urut) || 0;
      }
    }

    // 2. Hitung ulang baris kerja di server
    let totalUpah = 0;
    let maxOutput = 0;
    const rows = [];
    let urut = 0;
    for (const k of Array.isArray(payload.kerja) ? payload.kerja : []) {
      const jenis = String(k.jenis || "").trim();
      if (!jenis) continue;
      const satuan = normSatuanKerja(k.satuan);
      if (!satuan) {
        throw new Error(`${jenis}: satuan harus M2, PCS, atau TITIK.`);
      }
      const output = Number(k.output) || 0;
      const tarif = Number(k.tarif) || 0;
      const { basis, upah } = hitungUpahKerja({
        satuan,
        panjang,
        lebar,
        titik: k.titik,
        tarif,
        output,
      });
      if (output > 0 && !(basis > 0)) {
        throw new Error(
          satuan === "M2"
            ? `${jenis}: panjang x lebar SPK belum diisi.`
            : `${jenis}: jumlah titik belum diisi.`,
        );
      }
      if (output > 0 && !(tarif > 0)) {
        throw new Error(`${jenis}: tarif belum diisi.`);
      }
      totalUpah += upah;
      maxOutput = Math.max(maxOutput, output);
      urut += 1;
      rows.push([urut, "", jenis, satuan, round2(basis), output, 0, 0, round2(tarif), upah, KET_KERJA]);
    }
    totalUpah = round2(totalUpah);
    if (!(totalUpah > 0)) {
      throw new Error("Total upah masih 0. Isi output (lembar) dan tarif.");
    }

    for (const c of Array.isArray(payload.komponen) ? payload.komponen : []) {
      const nama = String(c.nama || "").trim();
      const qty = Number(c.qty) || 0;
      if (!nama || !(qty > 0)) continue;
      urut += 1;
      rows.push([urut, "", nama, String(c.satuan || "").trim(), 0, qty, 0, 0, 0, 0, KET_KOMPONEN]);
    }

    // 3. Nomor otomatis PJM/<urut 5 digit>/<tahun>. Deret global (tanpa filter cabang)
    // karena PK hanya poe_nomor; 3 huruf pertama dipakai voucher untuk menentukan tipe nota.
    if (isNewMode) {
      const currentYear = new Date(payload.poe_tanggal).getFullYear();
      const isTrial = process.env.DATA_MODE === "trial";
      const prefix = isTrial ? "TRL.PJM/" : "PJM/";
      const suffix = `/${currentYear}`;

      const [maxRows] = await connection.query(
        `SELECT IFNULL(MAX(CAST(SUBSTRING(poe_nomor, ?, 5) AS UNSIGNED)), 0) AS max_urut
         FROM tpojasa_mmt_hdr
         WHERE LEFT(poe_nomor, ?) = ? AND RIGHT(poe_nomor, ?) = ? FOR UPDATE`,
        [prefix.length + 1, prefix.length, prefix, suffix.length, suffix],
      );

      const nextUrut = (Number(maxRows[0]?.max_urut) || 0) + 1;
      nomorPo = `${prefix}${String(nextUrut).padStart(5, "0")}${suffix}`;
    }

    // 4. Header. poe_total = total upah, poe_total_bersih = hasil pembulatan ratusan.
    const totalBulat = bulatkanRatusan(totalUpah);
    // Pengaman ekstra: PO yang sudah punya BPB, nilai-nilai yang dipakai BPB dikunci
    if (existingPo && Number(existingPo.qty_bpb) > 0) {
      const sama = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
      const alasan = [];
      if (String(existingPo.poe_sup).trim() !== String(payload.poe_sup).trim())
        alasan.push("mitra");
      if (String(existingPo.poe_spk_nomor).trim() !== spkNomor) alasan.push("SPK");
      if (!sama(existingPo.poe_jumlah, maxOutput)) alasan.push("output/jumlah");
      if (!sama(existingPo.poe_total_bersih, totalBulat)) alasan.push("total upah");
      if (alasan.length)
        throw new Error(
          `PO sudah punya BPB (diterima ${Number(existingPo.qty_bpb).toLocaleString("id-ID")}). ${alasan.join(", ")} tidak bisa diubah. Hanya keterangan, tanggal, dan komponen yang boleh diubah.`,
        );
    }
    const gdgAsal = String(payload.poe_gdgp_kode || "").trim();
    if (gdgAsal) {
      const [ok] = await connection.query(
        `SELECT 1 ${SQL_GUDANG_MMT} AND gdg_kode = ? LIMIT 1`,
        [gdgAsal],
      );
      if (!ok.length) throw new Error("Gudang asal tidak valid untuk MMT.");
    }
    await connection.query(
      `INSERT INTO tpojasa_mmt_hdr (
        poe_nomor, poe_tanggal, poe_dateline, poe_cab, poe_spk_nomor, poe_sup, poe_ket,
        poe_jumlah, poe_total, poe_total_bersih, poe_bahansendiri, poe_status, user_create, date_create
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'N', 'OPEN', ?, NOW())
      ON DUPLICATE KEY UPDATE
        poe_tanggal = VALUES(poe_tanggal),
        poe_dateline = VALUES(poe_dateline),
        poe_cab = VALUES(poe_cab),
        poe_spk_nomor = VALUES(poe_spk_nomor),
        poe_sup = VALUES(poe_sup),
        poe_ket = VALUES(poe_ket),
        poe_jumlah = VALUES(poe_jumlah),
        poe_total = VALUES(poe_total),
        poe_total_bersih = VALUES(poe_total_bersih),
        user_modified = ?,
        date_modified = NOW()`,
      [
        nomorPo,
        payload.poe_tanggal,
        payload.poe_dateline || payload.poe_tanggal,
        payload.poe_cab || "P05",
        spkNomor,
        String(payload.poe_sup).trim(),
        payload.poe_ket || "",
        maxOutput,
        totalUpah,
        totalBulat,
        userAktif,
        userAktif,
      ],
    );

    // 5. Detail: hapus lalu isi ulang
    await connection.query("DELETE FROM tpojasa_mmt_dtl_bahan WHERE poeb_nomor = ?", [nomorPo]);
    await connection.query(
      `INSERT INTO tpojasa_mmt_dtl_bahan
       (poeb_nomor, poeb_nourut, poeb_kode, poeb_nama, poeb_satuan, poeb_est_pakai,
        poeb_qty_keluar, poeb_qty_kembali, poeb_selisih, poeb_harga, poeb_potongan, poeb_ket)
       VALUES ?`,
      [rows.map((r) => [nomorPo, ...r])],
    );

    // 6. Tandai PIN approval sebagai terpakai
    const urutDipakai =
      approvedPinUrut ||
      (payload.xminta5 === "ACC" ? Number(payload.xurut5) || 0 : 0);
    if (urutDipakai > 0) {
      await connection.query(
        `UPDATE tspk_pin5 
         SET pin_dipakai = "Y" 
         WHERE pin_trs = ? AND pin_nomor = ? AND pin_urut = ?`,
        [PIN_TRS, nomorPo, urutDipakai],
      );
    }

    if (await adaKolomGudang()) {
      await connection.query(
        `UPDATE tpojasa_mmt_hdr SET poe_gdgp_kode = ? WHERE poe_nomor = ?`,
        [gdgAsal || null, nomorPo],
      );
    }

    await connection.commit();
    return { success: true, nomor: nomorPo, total: totalBulat };
  } catch (error) {
    await connection.rollback();
    console.error("Error pada savePoJasa Service:", error);
    throw error;
  } finally {
    connection.release();
  }
};

/**
 * Detail PO Jasa MMT berdasarkan nomor
 */
const getPoJasaById = async (nomorPo, user) => {
  try {
    const [headerRows] = await pool.query(
      `SELECT h.*,
        COALESCE(s.spk_nama, m.mspk_nama) AS spk_nama,
        COALESCE(s.spk_ukuran, m.mspk_ukuran) AS spk_ukuran,
        COALESCE(s.spk_jumlah, m.mspk_jumlah) AS spk_jumlah,
        COALESCE(s.spk_panjang, m.mspk_panjang) AS spk_panjang,
        COALESCE(s.spk_lebar, m.mspk_lebar) AS spk_lebar,
        COALESCE(s.spk_tanggal, m.mspk_tanggal) AS spk_tanggal,
        COALESCE(s.spk_finishing, m.mspk_finishing) AS spk_finishing,
        IFNULL(u.Sup_nama, h.poe_sup) AS Sup_nama, u.sup_alamat, u.sup_kota
       FROM tpojasa_mmt_hdr h
       LEFT JOIN tspk s ON s.spk_nomor = h.poe_spk_nomor
       LEFT JOIN tmemospk m ON m.mspk_nomor = h.poe_spk_nomor
       LEFT JOIN tsupplier u ON u.Sup_kode = h.poe_sup
       WHERE h.poe_nomor = ?`,
      [nomorPo],
    );
    if (headerRows.length === 0) return null;

    const [detail] = await pool.query(
      `SELECT poeb_nourut, poeb_nama, poeb_satuan, poeb_est_pakai, poeb_qty_keluar,
              poeb_harga, poeb_potongan, poeb_ket
       FROM tpojasa_mmt_dtl_bahan WHERE poeb_nomor = ? ORDER BY poeb_nourut`,
      [nomorPo],
    );

    const kerja = detail
      .filter((d) => d.poeb_ket === KET_KERJA)
      .map((d) => ({
        jenis: d.poeb_nama,
        satuan: d.poeb_satuan,
        basis: Number(d.poeb_est_pakai) || 0,
        output: Number(d.poeb_qty_keluar) || 0,
        tarif: Number(d.poeb_harga) || 0,
        upah: Number(d.poeb_potongan) || 0,
      }));
    const komponen = detail
      .filter((d) => d.poeb_ket === KET_KOMPONEN)
      .map((d) => ({
        nama: d.poeb_nama,
        satuan: d.poeb_satuan,
        qty: Number(d.poeb_qty_keluar) || 0,
      }));

    // Rekening mitra dari master (tsupplieritem), hanya untuk bagian yang berhak.
    let rekening = [];
    if (bolehRekeningPoJasa(user)) {
      const [rek] = await pool.query(
        `SELECT supd_bank AS Bank, supd_rekening AS Rekening, supd_atasnama AS AtasNama
         FROM tsupplieritem WHERE supd_kode = ? ORDER BY supd_rekening`,
        [headerRows[0].poe_sup],
      );
      rekening = rek;
    }

    // Sama dengan PO Jasa garmen: FE memakai isClose untuk menentukan perlu pengajuan ubah.
    const isClose = await tutupBukuService.isPeriodeTutup(
      headerRows[0].poe_tanggal,
      PIN_TRS,
    );
    return {
      header: headerRows[0],
      kerja,
      komponen,
      rekening,
      rekeningTerkunci: !bolehRekeningPoJasa(user),
      isClose,
    };
  } catch (error) {
    console.error("Database Error (getPoJasaById):", error);
    throw error;
  }
};

/**
 * Sinkronisasi Data SPK lengkap & otomatis match Kode Barang MMT
 */
const syncSpk = async (nomorSpk) => {
  const cleanNomor = String(nomorSpk || "").trim();
  if (!cleanNomor) throw new Error("Nomor SPK tidak boleh kosong.");

  // 1. Ambil Header Data SPK dari tspk / tmemospk
  const sqlSpk = `
    SELECT 
      t.spk_nomor AS SPK,
      t.spk_nama AS Nama,
      DATE_FORMAT(t.spk_tanggal, '%Y-%m-%d') AS Tanggal,
      DATE_FORMAT(t.spk_dateline, '%Y-%m-%d') AS Deadline,
      t.spk_divisi AS Divisi,
      t.spk_cab AS Cabang,
      t.spk_kain AS Bahan,
      t.spk_ukuran AS Ukuran,
      IFNULL(t.spk_panjang, 0) AS Panjang,
      IFNULL(t.spk_lebar, 0) AS Lebar,
      IFNULL(t.spk_jumlah, 0) AS Jumlah,
      t.spk_finishing AS Finishing,
      IFNULL(t.spk_statuskerja, '') AS Kepentingan,
      IFNULL(t.spk_desain, 'N') AS design_done,
      IFNULL(t.spk_newdesign, 'N') AS design_baru,
      IFNULL(t.spk_jo_kode, '') AS jo_kode
    FROM tspk t
    WHERE t.spk_nomor = ?
    UNION ALL
    SELECT 
      m.mspk_nomor AS SPK,
      m.mspk_nama AS Nama,
      DATE_FORMAT(m.mspk_tanggal, '%Y-%m-%d') AS Tanggal,
      DATE_FORMAT(m.mspk_dateline, '%Y-%m-%d') AS Deadline,
      m.mspk_divisi AS Divisi,
      m.mspk_cab AS Cabang,
      m.mspk_kain AS Bahan,
      m.mspk_ukuran AS Ukuran,
      IFNULL(m.mspk_panjang, 0) AS Panjang,
      IFNULL(m.mspk_lebar, 0) AS Lebar,
      IFNULL(m.mspk_jumlah, 0) AS Jumlah,
      m.mspk_finishing AS Finishing,
      'INTERNAL' AS Kepentingan,
      'Y' AS design_done,
      'N' AS design_baru,
      IFNULL(m.mspk_jo_kode, '') AS jo_kode
    FROM tmemospk m
    WHERE m.mspk_nomor = ?
    LIMIT 1
  `;
  const [rowsSpk] = await pool.query(sqlSpk, [cleanNomor, cleanNomor]);
  if (!rowsSpk.length) {
    throw new Error(`Data SPK '${cleanNomor}' tidak ditemukan.`);
  }
  const spk = rowsSpk[0];

  // 2. Ambil data alokasi kota dari talokasi / tspk_alokasi
  let alokasi = [];
  try {
    const [rowsAlokasi] = await pool.query(
      `SELECT IFNULL(kota, '') AS kota, IFNULL(jumlah, 0) AS jumlah
       FROM talokasi WHERE spk_nomor = ? ORDER BY urut ASC`,
      [cleanNomor],
    );
    if (rowsAlokasi.length > 0) {
      alokasi = rowsAlokasi;
    } else {
      const [rowsAlokasiFallback] = await pool.query(
        `SELECT IFNULL(spka_kota, '') AS kota, IFNULL(spka_jumlah, 0) AS jumlah
         FROM tspk_alokasi WHERE spka_spk_nomor = ? ORDER BY spka_urut ASC`,
        [cleanNomor],
      );
      alokasi = rowsAlokasiFallback;
    }
  } catch (_) {}

  // 3. Cari Kode Barang / Master Bahan Otomatis dari tbarang_mmt
  let matchedBahan = null;

  // Prioritas A: Cek riwayat transaksi bahan riil dari SPK ini
  try {
    const [rowsMinta] = await pool.query(
      `SELECT d.mntd_brg_kode AS kode, TRIM(b.brg_nama) AS nama, b.brg_satuan AS satuan,
              COALESCE(b.brg_satuan_harga, b.brg_hrgbeli, 0) AS harga
       FROM tminta_mmt_dtl d
       JOIN tbarang_mmt b ON b.brg_kode = d.mntd_brg_kode
       WHERE d.mntd_spk_nomor = ? AND d.mntd_brg_kode <> ''
       LIMIT 1`,
      [cleanNomor],
    );
    if (rowsMinta.length > 0) {
      matchedBahan = rowsMinta[0];
    }
  } catch (_) {}

  if (!matchedBahan) {
    try {
      const [rowsMintaBahan] = await pool.query(
        `SELECT d.mbd_brg_kode AS kode, TRIM(b.brg_nama) AS nama, b.brg_satuan AS satuan,
                COALESCE(b.brg_satuan_harga, b.brg_hrgbeli, 0) AS harga
         FROM tmintabahan_mmt_dtl d
         JOIN tbarang_mmt b ON b.brg_kode = d.mbd_brg_kode
         WHERE d.mbd_spk_nomor = ? AND d.mbd_brg_kode <> ''
         LIMIT 1`,
        [cleanNomor],
      );
      if (rowsMintaBahan.length > 0) {
        matchedBahan = rowsMintaBahan[0];
      }
    } catch (_) {}
  }

  if (!matchedBahan) {
    try {
      const [rowsMutasi] = await pool.query(
        `SELECT d.mutd_brg_kode AS kode, TRIM(b.brg_nama) AS nama, b.brg_satuan AS satuan,
                COALESCE(b.brg_satuan_harga, b.brg_hrgbeli, 0) AS harga
         FROM tmutasi_intern_dtl d
         JOIN tbarang_mmt b ON b.brg_kode = d.mutd_brg_kode
         WHERE d.mutd_spk_nomor = ? AND d.mutd_brg_kode <> ''
         LIMIT 1`,
        [cleanNomor],
      );
      if (rowsMutasi.length > 0) {
        matchedBahan = rowsMutasi[0];
      }
    } catch (_) {}
  }

  if (!matchedBahan) {
    try {
      const [rowsLhk] = await pool.query(
        `SELECT t1.lbahan AS kode, TRIM(b.brg_nama) AS nama, b.brg_satuan AS satuan,
                COALESCE(b.brg_satuan_harga, b.brg_hrgbeli, 0) AS harga
         FROM tlhk_mesin_hdr t1
         JOIN tbarang_mmt b ON b.brg_kode = t1.lbahan
         WHERE t1.lspk_nomor = ? AND t1.lbahan <> ''
         LIMIT 1`,
        [cleanNomor],
      );
      if (rowsLhk.length > 0) {
        matchedBahan = rowsLhk[0];
      }
    } catch (_) {}
  }

  if (!matchedBahan) {
    try {
      const [rowsKomp] = await pool.query(
        `SELECT k.sk_kode AS kode, TRIM(b.bhn_name) AS nama, b.bhn_satuan AS satuan,
                COALESCE(b.bhn_hargabeli, 0) AS harga
         FROM tspk_komponen_potong k
         JOIN tbahan b ON b.bhn_kode = k.sk_kode
         WHERE k.sk_nomorspk = ? AND k.sk_kode <> ''
         LIMIT 1`,
        [cleanNomor],
      );
      if (rowsKomp.length > 0) {
        matchedBahan = rowsKomp[0];
      }
    } catch (_) {}
  }

  // Prioritas B: Match teks spk.Bahan (spk_kain) ke tbarang_mmt
  const namaBahanSpk = String(spk.Bahan || "").trim();
  if (!matchedBahan && namaBahanSpk) {
    // B.1: Exact match kode atau nama
    const [rowsExact] = await pool.query(
      `SELECT brg_kode AS kode, TRIM(brg_nama) AS nama, brg_satuan AS satuan,
              COALESCE(b.brg_satuan_harga, b.brg_hrgbeli, 0) AS harga
       FROM tbarang_mmt b
       WHERE b.brg_kode = ? OR LOWER(TRIM(b.brg_nama)) = LOWER(?)
       LIMIT 1`,
      [namaBahanSpk, namaBahanSpk],
    );
    if (rowsExact.length > 0) {
      matchedBahan = rowsExact[0];
    } else {
      // B.2: LIKE match nama bahan
      const [rowsLike] = await pool.query(
        `SELECT brg_kode AS kode, TRIM(brg_nama) AS nama, brg_satuan AS satuan,
                COALESCE(b.brg_satuan_harga, b.brg_hrgbeli, 0) AS harga
         FROM tbarang_mmt b
         WHERE b.brg_nama LIKE ? OR b.brg_kode LIKE ?
         ORDER BY 
           CASE 
             WHEN b.brg_nama LIKE ? THEN 1 
             ELSE 2 
           END,
           LENGTH(b.brg_nama) ASC
         LIMIT 1`,
        [`%${namaBahanSpk}%`, `%${namaBahanSpk}%`, `${namaBahanSpk}%`],
      );
      if (rowsLike.length > 0) {
        matchedBahan = rowsLike[0];
      }
    }
  }

  // Prioritas C: Fallback match ke tbahan (jika bahan konveksi / kain umum)
  if (!matchedBahan && namaBahanSpk) {
    try {
      const [rowsBhn] = await pool.query(
        `SELECT bhn_kode AS kode, TRIM(bhn_name) AS nama, bhn_satuan AS satuan,
                COALESCE(bhn_hargabeli, 0) AS harga
         FROM tbahan
         WHERE bhn_kode = ? OR LOWER(TRIM(bhn_name)) = LOWER(?)
            OR bhn_name LIKE ?
         ORDER BY LENGTH(bhn_name) ASC
         LIMIT 1`,
        [namaBahanSpk, namaBahanSpk, `%${namaBahanSpk}%`],
      );
      if (rowsBhn.length > 0) {
        matchedBahan = rowsBhn[0];
      }
    } catch (_) {}
  }

  // 4. Kalkulasi estimasi pemakaian bahan
  const p = Number(spk.Panjang || 0);
  const l = Number(spk.Lebar || 0);
  const qty = Number(spk.Jumlah || 1);
  let estPakai = 0;
  if (p > 0 && l > 0) {
    estPakai = Number((p * l * qty).toFixed(2));
  } else if (p > 0) {
    estPakai = Number((p * qty).toFixed(2));
  } else {
    estPakai = qty;
  }

  return {
    spk,
    alokasi,
    bahan: {
      kode: matchedBahan?.kode || "",
      nama: matchedBahan?.nama || namaBahanSpk || "Bahan Utama SPK",
      satuan: matchedBahan?.satuan || "m²",
      hargaSatuan: Number(matchedBahan?.harga || 0),
      estPakai,
    },
  };
};

module.exports = {
  getPoJasaBrowse,
  deletePoJasa,
  pengajuanHapus,
  getExportDetail,
  getRekeningMitra,
  ajukanPerubahan,
  getLookupPoForBpb,
  getPoDetailForBpb,
  getSudahTerima,
  savePoJasa,
  getPoJasaById,
  syncSpk,
  hitungUpahKerja,
  bulatkanRatusan,
  getGudangAsalMmt,
  getGudangAsalPo,
};
