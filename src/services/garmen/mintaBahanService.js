const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");

// --- HELPER: CEK STATUS PIN 5 ---
const checkPinStatus = async (nomor, conn) => {
  const qPin = `SELECT pin_urut, pin_acc, pin_dipakai FROM tspk_pin5 WHERE pin_trs="MINTA BAHAN" AND pin_nomor=? ORDER BY pin_urut DESC LIMIT 1`;
  const [rows] = await conn.query(qPin, [nomor]);

  if (rows.length === 0) return { status: "", urut: 0, acc: "", dipakai: "" };

  const pin = rows[0];
  if (pin.pin_acc === "" && pin.pin_dipakai === "")
    return {
      status: "WAIT",
      urut: pin.pin_urut,
      acc: pin.pin_acc,
      dipakai: pin.pin_dipakai,
    };
  if (pin.pin_acc === "Y" && pin.pin_dipakai === "")
    return {
      status: "ACC",
      urut: pin.pin_urut,
      acc: pin.pin_acc,
      dipakai: pin.pin_dipakai,
    };
  if (pin.pin_acc === "N")
    return {
      status: "TOLAK",
      urut: pin.pin_urut,
      acc: pin.pin_acc,
      dipakai: pin.pin_dipakai,
    };

  return {
    status: "MINTA",
    urut: pin.pin_urut,
    acc: pin.pin_acc,
    dipakai: pin.pin_dipakai,
  };
};

/**
 * Mendapatkan data utama Browse Permintaan Bahan
 */
const getBrowse = async (startDate, endDate, cabang, divisi) => {
  // 1. Ambil batas tanggal tutup buku
  const zdtClose = await tutupBukuService.getTanggalTutupBuku();

  // 2. Format YYYY-MM-DD dengan aman
  const zYear = zdtClose.getFullYear();
  const zMonth = String(zdtClose.getMonth() + 1).padStart(2, "0");
  const zDay = String(zdtClose.getDate()).padStart(2, "0");
  const zdtCloseStr = `${zYear}-${zMonth}-${zDay}`;

  let query = `
    SELECT 
      x.Nomor, x.Tanggal, x.Jam, x.Cab, x.MintaKe, x.Divisi, IFNULL(x.DivisiDtl, v.Divisi) AS DivisiSpk,
      x.SPK, x.BahanKode, x.NamaSpk, x.JmlSpk, x.Keterangan,
      
      -- ⬅ FIX: Status transaksi asli TIDAK LAGI ditimpa oleh tutup buku.
      -- Realisasi/OPEN-CLOSE murni dari status transaksi sebenarnya.
      x.sts AS Status,

      -- ⬅ BARU: flag terpisah, murni penanda periode akuntansi sudah
      -- dikunci — TIDAK mencerminkan apakah realisasi sudah selesai.
      IF(x.Tanggal < '${zdtCloseStr}' AND x.sts = 'OPEN', 1, 0) AS IsPeriodLocked,
      IF(x.totr > 0, 1, 0) AS SudahRealisasi,   
      
      x.AlasanClose,
      IF(x.totr=0, "", IF(x.totr>x.tota, "N", "Y")) AS Approve,
      x.ApvGudang, x.AlasanTolak_ApvGudang,
      x.ApvManager, x.AlasanTolak_ApvManager, x.Usr,
      IFNULL((
        SELECT IFNULL(
          IF(pin_acc="" AND pin_dipakai="", "WAIT",
          IF(pin_acc="Y" AND pin_dipakai="", "ACC",
          IF(pin_acc="Y" AND pin_dipakai="Y", "",
          IF(pin_acc="N", "TOLAK", "")))), "")
        FROM tspk_pin5 
        WHERE pin_trs="MINTA BAHAN" AND pin_nomor=x.Nomor 
        ORDER BY pin_urut DESC LIMIT 1
      ), "") AS Ngedit
    FROM (
      SELECT 
        h.min_nomor AS Nomor, h.min_tanggal AS Tanggal, h.min_divisi AS Divisi,
        DATE_FORMAT(h.date_create, "%H:%i:%s") AS Jam, h.user_create AS Usr, 
        h.min_cab AS Cab,
        IF(IFNULL(h.min_mintake, '') <> '', h.min_mintake, h.min_cab) AS MintaKe,
        IF(IFNULL(h.min_bhn_kode, '') <> '',
           IFNULL((SELECT GROUP_CONCAT(d.mind_spk_nomor ORDER BY d.mind_spk_nomor SEPARATOR ', ')
                     FROM tmintabahan_dtl d WHERE d.mind_nomor = h.min_nomor), ''),
           h.min_spk_nomor) AS SPK,
        IFNULL(h.min_bhn_kode, '') AS BahanKode,
        IFNULL(s.spk_divisi, m.mspk_divisi) AS kddiv,
        IF(IFNULL(h.min_bhn_kode, '') <> '', sp.divisi, NULL) AS DivisiDtl,
        -- Penanda dokumen Spanduk: kode divisi SPK/MAP diawali '1' (sama dengan isDivisiSpanduk di spkFormService),
        -- atau format Spanduk (header = bahan) / Minta Ke P02 (mis. permintaan P05 ke gudang P02)
        (LEFT(IFNULL(IF(IFNULL(h.min_bhn_kode, '') <> '', sp.kdiv, IFNULL(s.spk_divisi, m.mspk_divisi)), ''), 1) = '1'
          OR IFNULL(h.min_bhn_kode, '') <> ''
          OR IF(IFNULL(h.min_mintake, '') <> '', h.min_mintake, h.min_cab) = 'P02') AS IsSpanduk,
        IF(IFNULL(h.min_bhn_kode, '') <> '', sp.nama, IFNULL(s.spk_nama, m.Mspk_nama)) AS NamaSpk,
        IF(IFNULL(h.min_bhn_kode, '') <> '', sp.jml, IFNULL(s.spk_jumlah, m.Mspk_jumlah)) AS JmlSpk,
        h.min_ket AS Keterangan,
        h.min_apv AS ApvGudang, h.min_apvalasan AS AlasanTolak_ApvGudang,
        h.min_apvmgr AS ApvManager, h.min_apvalasanmgr AS AlasanTolak_ApvManager,
        IF(h.min_close=0, "OPEN", 
           IF(h.min_close=1, "CLOSE", 
              IF(h.min_close=9, "DICLOSE", "ONPROSES"))) AS sts,
        h.min_alasanclose AS AlasanClose,
        IFNULL((SELECT COUNT(*) FROM tproduksiminta_hdr q WHERE q.promin_minta=h.min_nomor), 0) AS totr,
        IFNULL((SELECT COUNT(*) FROM tproduksiminta_hdr q WHERE q.promin_minta=h.min_nomor AND q.promin_apv IS NOT NULL), 0) AS tota
      FROM tmintabahan_hdr h
      LEFT JOIN tspk s ON s.spk_nomor = h.min_spk_nomor
      LEFT JOIN tmemospk m ON m.mspk_nomor = h.min_spk_nomor
      -- Format baru Spanduk (header = bahan): Div SPK, Nama SPK, Jml SPK dari detail SPK/MAP
      LEFT JOIN (
        SELECT t.nomor, MIN(t.kdiv) AS kdiv,
               GROUP_CONCAT(DISTINCT t.divisi ORDER BY t.divisi SEPARATOR ', ') AS divisi,
               GROUP_CONCAT(t.nama ORDER BY t.spk SEPARATOR ', ') AS nama,
               SUM(t.jml) AS jml
        FROM (
          SELECT d.mind_nomor AS nomor, d.mind_spk_nomor AS spk,
                 MAX(dv.Divisi) AS divisi,
                 MAX(IFNULL(s2.spk_divisi, m2.mspk_divisi)) AS kdiv,
                 MAX(IFNULL(s2.spk_nama, m2.Mspk_nama)) AS nama,
                 MAX(IFNULL(s2.spk_jumlah, m2.Mspk_jumlah)) AS jml
          FROM tmintabahan_hdr h2
          INNER JOIN tmintabahan_dtl d ON d.mind_nomor = h2.min_nomor
          LEFT JOIN tspk s2 ON s2.spk_nomor = d.mind_spk_nomor
          LEFT JOIN tmemospk m2 ON m2.mspk_nomor = d.mind_spk_nomor
          LEFT JOIN tdivisi dv ON dv.kode = IFNULL(s2.spk_divisi, m2.mspk_divisi)
          WHERE h2.min_tanggal >= ? AND h2.min_tanggal <= ?
            AND IFNULL(h2.min_bhn_kode, '') <> '' AND IFNULL(d.mind_spk_nomor, '') <> ''
          GROUP BY d.mind_nomor, d.mind_spk_nomor
        ) t
        GROUP BY t.nomor
      ) sp ON sp.nomor = h.min_nomor
      WHERE h.min_tanggal >= ? AND h.min_tanggal <= ?
  `;

  const params = [startDate, endDate, startDate, endDate];

  // Cabang peminta ATAU cabang tujuan (Minta Ke): gudang tujuan ikut melihat permintaan masuk
  if (cabang && cabang !== "ALL") {
    query += ` AND (h.min_cab = ? OR IF(IFNULL(h.min_mintake, '') <> '', h.min_mintake, h.min_cab) = ?)`;
    params.push(cabang, cabang);
  }

  query += ` ORDER BY h.min_nomor ) x LEFT JOIN tdivisi v ON v.kode = x.kddiv`;
  // Pilihan GARMEN: sembunyikan permintaan Spanduk. SPANDUK sudah dibatasi cabang P02 dari frontend.
  if (divisi === "GARMEN") query += ` WHERE x.IsSpanduk = 0`;

  const [rows] = await db.query(query, params);
  return rows.map((r) => ({
    ...r,
    IsPeriodLocked: Number(r.IsPeriodLocked) === 1,
    SudahRealisasi: Number(r.SudahRealisasi) === 1,
  }));
};

/**
 * Mendapatkan Detail Barang untuk suatu Nomor Minta Bahan
 */
const getDetailBahan = async (nomor) => {
  // Spanduk format baru (header = bahan, detail = SPK/MAP): satu baris bahan total
  const [[fmt]] = await db.query(
    `SELECT IFNULL(min_bhn_kode, '') AS bhn FROM tmintabahan_hdr WHERE min_nomor = ?`,
    [nomor],
  );
  if (fmt && String(fmt.bhn).trim() !== "") {
    const [rowsBaru] = await db.query(
      `SELECT
         h.min_nomor AS Nomor, h.min_bhn_kode AS Kode, MAX(b.Bhn_Name) AS NamaBahan,
         '' AS Setting, IFNULL(MAX(b.bhn_konstruksi), '') AS Konstruksi,
         MAX(b.bhn_panjang) AS Panjang, MAX(b.bhn_lebar) AS Lebar,
         MAX(b.Bhn_satuan) AS Satuan, SUM(d.mind_babaran) AS Babaran,
         SUM(d.mind_pcs) AS Pcs, SUM(d.mind_jumlah) AS Jumlah,
         IFNULL((
           SELECT SUM(i.promind_Jumlah)
           FROM tproduksiminta_dtl i
           INNER JOIN tproduksiminta_hdr j ON j.promin_nomor = i.promind_promin_Nomor
           WHERE j.promin_minta = h.min_nomor AND i.promind_kodem = h.min_bhn_kode
         ), 0) AS Realisasi,
         '' AS Komponen, '' AS Keterangan
       FROM tmintabahan_hdr h
       INNER JOIN tmintabahan_dtl d ON d.mind_nomor = h.min_nomor
       LEFT JOIN tbahan b ON b.Bhn_kode = h.min_bhn_kode
       WHERE h.min_nomor = ?
       GROUP BY h.min_nomor, h.min_bhn_kode`,
      [nomor],
    );
    return rowsBaru;
  }

  const query = `
    SELECT 
      d.mind_nomor AS Nomor, d.mind_bhn_kode AS Kode, b.Bhn_Name AS NamaBahan, 
      IFNULL(st.bs_nama, '') AS Setting,
      IFNULL(b.bhn_konstruksi, '') AS Konstruksi, b.bhn_panjang AS Panjang, b.bhn_lebar AS Lebar,
      b.Bhn_satuan AS Satuan, d.mind_babaran AS Babaran, d.mind_pcs AS Pcs, d.mind_jumlah AS Jumlah,
      IFNULL((
        SELECT SUM(i.promind_Jumlah) 
        FROM tproduksiminta_dtl i 
        INNER JOIN tproduksiminta_hdr j ON j.promin_nomor = i.promind_promin_Nomor 
        WHERE j.promin_minta = h.min_nomor AND i.promind_kodem = d.mind_bhn_kode
      ), 0) AS Realisasi,
      d.mind_komponen AS Komponen, d.mind_ket AS Keterangan
    FROM tmintabahan_hdr h
    INNER JOIN tmintabahan_dtl d ON d.mind_nomor = h.min_nomor
    LEFT JOIN tbahan b ON b.Bhn_kode = d.mind_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.mind_bhn_kode, 8, 2) AND LEFT(d.mind_bhn_kode, 2) <> 'SB'
    WHERE h.min_nomor = ?
    ORDER BY d.mind_bhn_kode
  `;
  const [rows] = await db.query(query, [nomor]);
  return rows;
};

/**
 * Detail SPK/MAP Permintaan Spanduk format baru (jatah per SPK dari dtl3).
 * Dokumen format lama mengembalikan array kosong.
 */
const getDetailSpk = async (nomor) => {
  const [rows] = await db.query(
    `SELECT
       d.mind_spk_nomor AS SpkNomor,
       IFNULL(MAX(s.spk_nama), MAX(m.Mspk_nama)) AS SpkNama,
       IFNULL(MAX(s.spk_jumlah), MAX(m.Mspk_jumlah)) AS JmlSpk,
       SUM(d.mind_pcs) AS Pcs,
       SUM(d.mind_jumlah) AS Minta,
       IFNULL(MAX(x.jml), 0) AS Realisasi,
       IFNULL(MAX(d.mind_ket), '') AS Keterangan
     FROM tmintabahan_hdr h
     INNER JOIN tmintabahan_dtl d ON d.mind_nomor = h.min_nomor
     LEFT JOIN tspk s ON s.spk_nomor = d.mind_spk_nomor
     LEFT JOIN tmemospk m ON m.mspk_nomor = d.mind_spk_nomor
     LEFT JOIN (
       SELECT a.promind3_spk_nomor AS spk, SUM(a.promind3_jumlah) AS jml
       FROM tproduksiminta_dtl3 a
       INNER JOIN tproduksiminta_hdr ph ON ph.promin_nomor = a.promind3_promin_nomor
       WHERE ph.promin_minta = ? AND ph.promin_aktif = 'Y'
       GROUP BY a.promind3_spk_nomor
     ) x ON x.spk = d.mind_spk_nomor
     WHERE h.min_nomor = ?
       AND IFNULL(h.min_bhn_kode, '') <> ''
       AND IFNULL(d.mind_spk_nomor, '') <> ''
     GROUP BY d.mind_spk_nomor
     ORDER BY d.mind_spk_nomor`,
    [nomor, nomor],
  );
  return rows;
};

/**
 * Mendapatkan Riwayat Realisasi untuk suatu Nomor Minta Bahan
 */
const getDetailRealisasi = async (nomor) => {
  const query = `
    SELECT 
      h.promin_nomor AS NomorRealisasi, 
      DATE_FORMAT(h.promin_tanggal, "%d-%m-%Y") AS TglRealisasi,
      IFNULL(DATE_FORMAT(h.promin_apv, "%d-%m-%Y %H:%i:%s"), "") AS WaktuApprove,
      SUM(d.promind_Jumlah) AS TotalJumlah, 
      h.promin_keterangan AS Keterangan
    FROM tproduksiminta_hdr h
    INNER JOIN tproduksiminta_dtl d ON d.promind_promin_Nomor = h.promin_nomor
    WHERE h.promin_minta = ?
    GROUP BY h.promin_nomor
    ORDER BY h.promin_nomor
  `;
  const [rows] = await db.query(query, [nomor]);
  return rows;
};

/**
 * Mendapatkan rincian barang untuk Riwayat Realisasi
 */
const getDetailRealisasiDtl = async (nomor) => {
  const query = `
    SELECT 
      h.promin_nomor AS NomorRealisasi,
      d.promind_bhn_kode AS Kode,
      b.Bhn_Name AS Nama,
      IFNULL(st.bs_nama, '') AS Setting,
      IFNULL(b.bhn_konstruksi, '') AS Konstruksi, b.bhn_panjang AS Panjang, b.bhn_lebar AS Lebar,
      b.Bhn_satuan AS Satuan,
      d.promind_Jumlah AS Jumlah
    FROM tproduksiminta_hdr h
    INNER JOIN tproduksiminta_dtl d ON d.promind_promin_Nomor = h.promin_nomor
    LEFT JOIN tbahan b ON b.Bhn_kode = d.promind_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.promind_bhn_kode, 8, 2) AND LEFT(d.promind_bhn_kode, 2) <> 'SB'
    WHERE h.promin_minta = ?
  `;
  const [rows] = await db.query(query, [nomor]);
  return rows;
};

/**
 * Validasi sebelum insert: Cek apakah ada realisasi lama yang belum diapprove
 */
const checkPendingApproval = async (cabang) => {
  const cab = String(cabang || "")
    .trim()
    .toUpperCase();

  // P04/P01: perilaku garmen dipertahankan (filter gudang produksi).
  // Cabang lain (P02 dst): filter per cabang permintaan, karena tanpa gudang produksi.
  let cabFilter = "";
  const params = [];
  if (cab === "P04") cabFilter = 'AND h.promin_gdgp_kode="GP001"';
  else if (cab === "P01") cabFilter = 'AND h.promin_gdgp_kode="GP015"';
  else {
    cabFilter = "AND m.min_cab = ?";
    params.push(cab);
  }

  const query = `
    SELECT COUNT(DISTINCT h.promin_nomor) AS countPending
    FROM tproduksiminta_hdr h
    INNER JOIN tmintabahan_hdr m ON m.min_nomor = h.promin_minta
    WHERE h.promin_minta <> ""
      AND h.promin_apv IS NULL
      AND h.promin_tanggal < DATE_ADD(CURDATE(), INTERVAL -1 DAY)
      ${cabFilter}
  `;
  const [rows] = await db.query(query, params);
  return Number(rows[0].countPending) || 0;
};

/**
 * Hapus Transaksi (Minta Bahan)
 */
const deleteMintaBahan = async (nomor) => {
  const [result] = await db.query(
    `DELETE FROM tmintabahan_hdr WHERE min_nomor = ?`,
    [nomor],
  );
  return result;
};

/**
 * Update Status Close Manual (min_close=9)
 */
const setCloseManual = async (nomor, alasan) => {
  const [result] = await db.query(
    `UPDATE tmintabahan_hdr SET min_close = 9, min_alasanclose = ? WHERE min_nomor = ?`,
    [alasan, nomor],
  );
  return result;
};

/**
 * Menyimpan approval realisasi (update field promin_apv)
 * Sesuai dengan logika (Key =VK_F7) di Delphi
 */
const saveApproveRealisasi = async (nomorRealisasi) => {
  // ── RAKIT WAKTU (WIB) MANUAL DARI NODE.JS ──
  const getLocalTime = () => {
    const d = new Date();
    // Konversi ke zona waktu Indonesia (WIB)
    const wibDate = new Date(
      d.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }),
    );
    const pad = (n) => String(n).padStart(2, "0");

    // Format akhir: YYYY-MM-DD HH:mm:ss
    return `${wibDate.getFullYear()}-${pad(wibDate.getMonth() + 1)}-${pad(wibDate.getDate())} ${pad(wibDate.getHours())}:${pad(wibDate.getMinutes())}:${pad(wibDate.getSeconds())}`;
  };

  const exactTime = getLocalTime();

  const query = `
    UPDATE tproduksiminta_hdr 
    SET promin_apv = ? 
    WHERE promin_nomor = ?
  `;

  // Lempar exactTime hasil rakitan JS ke parameter kueri
  const [result] = await db.query(query, [exactTime, nomorRealisasi]);

  if (result.affectedRows === 0) {
    throw new Error("Data realisasi tidak ditemukan atau gagal diupdate.");
  }

  return result;
};

// Approve Gudang
const saveApproveGudang = async (nomor, capv, userKode, alasan) => {
  const query = `
    UPDATE tmintabahan_hdr 
    SET min_apv = ?, 
        min_apvusr = ?, 
        min_apvalasan = ? 
    WHERE min_nomor = ?
  `;
  const [result] = await db.query(query, [capv, userKode, alasan || "", nomor]);
  if (result.affectedRows === 0) {
    throw new Error("Data Permintaan Bahan tidak ditemukan.");
  }
  return result;
};

// Approve Manager
const saveApproveManager = async (nomor, capv, userKode, alasan) => {
  const query = `
    UPDATE tmintabahan_hdr 
    SET min_apvmgr = ?, 
        min_apvmgrusr = ?, 
        min_apvalasanmgr = ? 
    WHERE min_nomor = ?
  `;
  const [result] = await db.query(query, [capv, userKode, alasan || "", nomor]);
  if (result.affectedRows === 0) {
    throw new Error("Data Permintaan Bahan tidak ditemukan.");
  }
  return result;
};

// Ajukan Perubahan
const submitAjukanPerubahan = async (
  nomor,
  urut, // diabaikan, dihitung ulang di bawah
  tgl,
  spk,
  userKode,
  alasan,
) => {
  // 1. Cari nomor urut PIN terakhir untuk dokumen ini agar tidak bentrok
  const [urutRows] = await db.query(
    `SELECT IFNULL(MAX(pin_urut), 0) + 1 AS next_urut 
     FROM tspk_pin5 
     WHERE pin_trs="MINTA BAHAN" AND pin_nomor=? AND pin_jenis="UBAH"`,
    [nomor],
  );
  const nextUrut = urutRows[0].next_urut;

  // 2. Insert ke tabel standar pengajuan perubahan data (PIN 5)
  const query = `
    INSERT INTO tspk_pin5 (
      pin_trs, pin_nomor, pin_urut, pin_jenis, pin_program,
      pin_tgl_trs, pin_ket, pin_tgl_minta, pin_user_minta,
      pin_acc, pin_dipakai, pin_alasan
    ) VALUES (
      "MINTA BAHAN", ?, ?, "UBAH", "MANKSI",
      ?, ?, NOW(), ?,
      "", "", ?
    )
  `;

  return await db.query(query, [
    nomor,
    nextUrut,
    tgl ? new Date(tgl).toISOString().split("T")[0] : null,
    alasan, // pin_ket
    userKode,
    alasan, // pin_alasan
  ]);
};

/**
 * Mendapatkan semua data Header + Detail untuk keperluan Export Excel
 */
const getAllDetail = async (startDate, endDate, cabang) => {
  let query = `
    SELECT
      h.min_nomor AS Nomor, h.min_tanggal AS Tanggal, DATE_FORMAT(h.date_create, "%H:%i:%s") AS Jam,
      h.min_cab AS Cab, v.Divisi AS Divisi,
      IF(IFNULL(h.min_bhn_kode, '') <> '', d.mind_spk_nomor, h.min_spk_nomor) AS SPK,
      IFNULL(s.spk_nama, m.Mspk_nama) AS NamaSpk,
      IF(h.min_close=0, "OPEN", IF(h.min_close=1, "CLOSE", IF(h.min_close=9, "DICLOSE", "ONPROSES"))) AS Status,
      d.mind_bhn_kode AS KodeBahan, b.Bhn_Name AS NamaBahan,
      IFNULL(st.bs_nama, '') AS Setting,
      IFNULL(b.bhn_konstruksi, '') AS Konstruksi, b.bhn_panjang AS Panjang, b.bhn_lebar AS Lebar,
      b.Bhn_satuan AS Satuan,
      d.mind_babaran AS Babaran, d.mind_pcs AS Pcs, d.mind_jumlah AS Jumlah,
      IF(IFNULL(h.min_bhn_kode, '') <> '',
        IFNULL((
          SELECT SUM(a.promind3_jumlah)
          FROM tproduksiminta_dtl3 a
          INNER JOIN tproduksiminta_hdr ph ON ph.promin_nomor = a.promind3_promin_nomor
          WHERE ph.promin_minta = h.min_nomor AND ph.promin_aktif = 'Y'
            AND a.promind3_spk_nomor = d.mind_spk_nomor
        ), 0),
        IFNULL((
          SELECT SUM(i.promind_Jumlah)
          FROM tproduksiminta_dtl i
          INNER JOIN tproduksiminta_hdr j ON j.promin_nomor = i.promind_promin_Nomor
          WHERE j.promin_minta = h.min_nomor AND i.promind_kodem = d.mind_bhn_kode
        ), 0)
      ) AS Realisasi,
      d.mind_komponen AS Komponen, d.mind_ket AS Keterangan
    FROM tmintabahan_hdr h
    INNER JOIN tmintabahan_dtl d ON d.mind_nomor = h.min_nomor
    LEFT JOIN tbahan b ON b.Bhn_kode = d.mind_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.mind_bhn_kode, 8, 2) AND LEFT(d.mind_bhn_kode, 2) <> 'SB'
    LEFT JOIN tspk s ON s.spk_nomor = IF(IFNULL(h.min_bhn_kode, '') <> '', d.mind_spk_nomor, h.min_spk_nomor)
    LEFT JOIN tmemospk m ON m.mspk_nomor = IF(IFNULL(h.min_bhn_kode, '') <> '', d.mind_spk_nomor, h.min_spk_nomor)
    LEFT JOIN tdivisi v ON v.kode = IFNULL(s.spk_divisi, m.mspk_divisi)
    WHERE h.min_tanggal >= ? AND h.min_tanggal <= ?
  `;

  const params = [startDate, endDate];

  if (cabang && cabang !== "ALL") {
    query += ` AND (h.min_cab = ? OR IF(IFNULL(h.min_mintake, '') <> '', h.min_mintake, h.min_cab) = ?)`;
    params.push(cabang, cabang);
  }

  query += ` ORDER BY h.min_tanggal DESC, h.min_nomor DESC, d.mind_bhn_kode ASC, d.mind_spk_nomor ASC`;

  const [rows] = await db.query(query, params);
  return rows;
};

module.exports = {
  getBrowse,
  getDetailBahan,
  getDetailSpk,
  getDetailRealisasi,
  getDetailRealisasiDtl,
  checkPendingApproval,
  deleteMintaBahan,
  setCloseManual,
  saveApproveRealisasi,
  saveApproveGudang,
  saveApproveManager,
  submitAjukanPerubahan,
  getAllDetail,
};
