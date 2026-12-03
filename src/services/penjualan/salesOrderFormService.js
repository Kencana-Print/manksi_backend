const db = require("../../config/database");
const sharp = require("sharp");
const fs = require("fs");
const path = require("path");
const tutupBukuService = require("../tutupBukuService");
const poBahanFormService = require("../pembelian/poBahanFormService");

// ============================================================
// HELPER MAPPING — spk_* (kontrak field frontend, TIDAK berubah)
// <-> so_* (kolom fisik tsalesorder). Translasi terjadi HANYA di
// boundary SQL; seluruh logic bisnis di tengah tetap pakai nama
// field spk_* seperti kode asli, supaya frontend nol perubahan.
// ============================================================
const mapSoHeaderRow = (row) => {
  if (!row) return row;
  const out = {};
  for (const [key, val] of Object.entries(row)) {
    out[key.startsWith("so_") ? "spk_" + key.slice(3) : key] = val;
  }
  return out;
};
const mapSpkHeaderToSo = (header) => {
  const out = {};
  for (const [key, val] of Object.entries(header)) {
    out[key.startsWith("spk_") ? "so_" + key.slice(4) : key] = val;
  }
  return out;
};

// Jenis order divisi 3 yang hanya pengerjaan (tanpa bahan, tanpa MKB) →
// otomatis Non Bahan. Jenis order lain default Bahan dan bisa di-set N manual.
const JO_NON_BAHAN_OTOMATIS = ["BR", "DP", "KS", "PL", "SB", "SD", "TG", "PM"];
const isJoNonBahanOtomatis = (divisi, joKode) =>
  String(divisi).charAt(0) === "3" &&
  JO_NON_BAHAN_OTOMATIS.includes(
    String(joKode || "")
      .toUpperCase()
      .trim(),
  );

// ============================================================
// HELPER BARU: cek SPK PPIC turunan + status Ngedit (Pengajuan
// Perubahan Data). Dipakai baik di getDetail (utk ditampilkan ke
// form) maupun di saveData (utk GATE keras server-side).
// ============================================================
const getPpicTurunanInfo = async (conn, nomor) => {
  const runner = conn || db;
  const [ppicRows] = await runner.query(
    `SELECT spk_nomor, spk_close FROM tspk WHERE spk_so_ref = ? AND spk_is_so = 0 LIMIT 1`,
    [nomor],
  );
  const ppic = ppicRows[0] || null;

  const [pin5Rows] = await runner.query(
    `SELECT p1.pin_acc, p1.pin_dipakai
    FROM tspk_pin5 p1
    INNER JOIN (
      SELECT pin_nomor, MAX(pin_urut) AS max_urut
      FROM tspk_pin5 WHERE pin_trs = "SO" GROUP BY pin_nomor
    ) p2 ON p2.pin_nomor = p1.pin_nomor AND p2.max_urut = p1.pin_urut
    WHERE p1.pin_trs = "SO" AND p1.pin_nomor = ?`,
    [nomor],
  );
  let ngedit = "";
  if (pin5Rows.length > 0) {
    const p = pin5Rows[0];
    if (p.pin_acc === "" && p.pin_dipakai === "") ngedit = "WAIT";
    else if (p.pin_acc === "Y" && p.pin_dipakai === "") ngedit = "ACC";
    else if (p.pin_acc === "N") ngedit = "TOLAK";
  }

  const [ubahPinRows] = await runner.query(
    `SELECT pin_urut FROM tspk_pin5
     WHERE pin_trs="SO" AND pin_jenis IN ("UBAH", "GANTI") AND pin_nomor=?
       AND pin_acc="Y" AND pin_dipakai=""
     ORDER BY pin_urut DESC LIMIT 1`,
    [nomor],
  );
  const approvedUbahUrut =
    ubahPinRows.length > 0 ? ubahPinRows[0].pin_urut : null;

  return {
    HasSpkPpic: ppic ? 1 : 0,
    SpkPpic: ppic ? ppic.spk_nomor : "",
    SpkPpicClose: ppic ? Number(ppic.spk_close) : 0,
    Ngedit: ngedit,
    HasApprovedUbah: approvedUbahUrut !== null, // ⬅ dipakai gate
    approvedUbahUrut, // ⬅ dipakai tandai pin_dipakai
  };
};

// ⬅ BARU: cek approval "TUTUPBUKU" terpisah dari "UBAH" — ini HANYA
// dipakai untuk bypass gate tutup buku, tidak menyentuh gate SPK PPIC
// sama sekali (dan sebaliknya).
const getApprovedTutupBukuPin = async (conn, nomor) => {
  const runner = conn || db;
  const [rows] = await runner.query(
    `SELECT pin_urut FROM tspk_pin5
     WHERE pin_trs="SO" AND pin_jenis="TUTUPBUKU" AND pin_nomor=?
       AND pin_acc="Y" AND pin_dipakai=""
     ORDER BY pin_urut DESC LIMIT 1`,
    [nomor],
  );
  return rows.length > 0 ? rows[0].pin_urut : null;
};

// Approval khusus kunci harga SO yang sudah diinvoice (pin_jenis="INVOICE").
// Independen dari "UBAH" (SPK PPIC) dan "TUTUPBUKU".
const getApprovedInvoicePin = async (conn, nomor) => {
  const runner = conn || db;
  const [rows] = await runner.query(
    `SELECT pin_urut FROM tspk_pin5
     WHERE pin_trs="SO" AND pin_jenis="INVOICE" AND pin_nomor=?
       AND pin_acc="Y" AND pin_dipakai=""
     ORDER BY pin_urut DESC LIMIT 1`,
    [nomor],
  );
  return rows.length > 0 ? rows[0].pin_urut : null;
};

// SO dianggap sudah diinvoice kalau ada baris invoice yang merujuk
// nomor SO atau nomor SPK PPIC turunannya.
const isSoInvoiced = async (conn, nomor, ppicNomor) => {
  const runner = conn || db;
  const [rows] = await runner.query(
    `SELECT 1 FROM tinv_dtl WHERE INVD_Spk_Nomor IN (?, ?) LIMIT 1`,
    [nomor, ppicNomor || nomor],
  );
  return rows.length > 0;
};

// Link ke Permintaan Desain/LHK — diisi tim Desain saat ACC PDM (read-only di SO).
// Sumber: view vlink_desain (link level LHK + cadangan PD lama tanpa LHK).
// Link langsung ke nomor SO diprioritaskan; kalau tidak ada, pakai link ke MAP-nya.
const getPdLink = async (nomor, memo = "", fallbackLhk = "") => {
  const [rows] = await db.query(
    `SELECT so_map_nomor, pd_nomor, lhk_nomor, path_desain
     FROM vlink_desain
     WHERE so_map_nomor IN (?, ?)
     ORDER BY pd_nomor, lhk_nomor`,
    [nomor, memo || ""],
  );
  const langsung = rows.filter((r) => r.so_map_nomor === nomor);
  const pakai = langsung.length > 0 ? langsung : rows;
  const lhkDetail = pakai
    .filter((r) => r.lhk_nomor)
    .map((r) => ({
      nomor: r.lhk_nomor,
      pd: r.pd_nomor,
      path: r.path_desain || "",
    }));
  const lhkList = lhkDetail.map((r) => r.nomor);
  return {
    PdNomor: pakai[0]?.pd_nomor || "",
    PdPath: pakai.find((r) => r.path_desain)?.path_desain || "",
    // data lama (sebelum alur PDM) tetap tampil sebagai cadangan
    LhkList: lhkList.length > 0 ? lhkList : fallbackLhk ? [fallbackLhk] : [],
    LhkDetail: lhkDetail,
  };
};

// --- 1. GENERATE NOMOR SO OTOMATIS — algoritma TIDAK diubah,
// hanya sumber tabel diarahkan ke tsalesorder (bukan tspk lagi) ---
const generateNomor = async (conn, perushKode, joKode) => {
  const prefix = `SO-${perushKode}-${joKode}-`;
  const [rows] = await conn.query(
    `SELECT IFNULL(MAX(CAST(SUBSTR(so_nomor, ?, 6) AS UNSIGNED)), 0) AS jumlah
     FROM tsalesorder
     WHERE so_perush_kode = ? AND so_jo_kode = ? AND so_nomor LIKE ?
     FOR UPDATE`,
    [prefix.length + 1, perushKode, joKode, `${prefix}%`],
  );
  const nextVal = Number(rows[0].jumlah) + 1;
  return `${prefix}${String(nextVal).padStart(6, "0")}`;
};

// --- 2. GET DETAIL UNTUK MODE UBAH ---
// ⬅ FIX: sebelumnya HANYA query tsalesorder — SPK lama (tspk,
// spk_is_so=0) yang ditampilkan di Browse SO (union legacy) TIDAK
// PERNAH ketemu di sini, selalu balik "Data SO tidak ditemukan."
// Sekarang: coba tsalesorder dulu (jalur normal/full-edit), kalau
// kosong FALLBACK ke tspk legacy — dikembalikan sebagai READ-ONLY
// (isLegacy:true), TIDAK bisa disimpan lewat form SO baru ini.
const getDetail = async (nomor) => {
  // A. Coba tsalesorder dulu (SO baru, full-edit)
  const [headerRows] = await db.query(
    `SELECT s.*, j.jo_nama, a.sal_nama, p.perush_nama, c.cus_nama, k.cus_nama AS cusk, c.cus_perfect,
      IFNULL((SELECT mkb_nomor FROM tmkb_hdr WHERE mkb_spk_nomor = s.so_nomor ORDER BY mkb_tanggal DESC LIMIT 1), "") AS mkb,
      IFNULL((SELECT DATE_FORMAT(mkb_tanggal,"%Y-%m-%d") FROM tmkb_hdr WHERE mkb_spk_nomor = s.so_nomor ORDER BY mkb_tanggal DESC LIMIT 1), "") AS dtmkb,
      IFNULL(m.mpb_jmlorder, 0) AS jmlmppb,
      IFNULL((
        SELECT SUM(d.invd_jumlah)
        FROM retail.tinv_hdr h
        INNER JOIN retail.tinv_dtl d ON d.invd_inv_nomor = h.inv_nomor
        WHERE h.inv_nomor = s.so_invdc AND LEFT(s.so_divisi, 1) <> '3'
      ), 0) AS jmlinvdc,
      map.mspk_acc_customer AS map_acc_customer,
      map.mspk_acc_tanggal AS map_acc_tanggal,
      DATE_FORMAT(s.so_tanggal, '%Y-%m-%d') AS so_tanggal,
      DATE_FORMAT(s.so_dateline, '%Y-%m-%d') AS so_dateline,
      DATE_FORMAT(s.so_tgl_po, '%Y-%m-%d') AS so_tgl_po,
      DATE_FORMAT(s.so_datelinepo, '%Y-%m-%d') AS so_datelinepo,
      DATE_FORMAT(s.so_acc_tanggal, '%Y-%m-%d') AS so_acc_tanggal
    FROM tsalesorder s
    LEFT JOIN tjenisorder j ON s.so_jo_kode = j.jo_kode
    LEFT JOIN tsales a ON s.so_sal_kode = a.sal_kode
    LEFT JOIN tperusahaan p ON s.so_perush_kode = p.perush_kode
    LEFT JOIN tcustomer c ON s.so_cus_kode = c.cus_kode
    LEFT JOIN retail.tcustomer k ON s.so_cus_kaosan = k.cus_kode
    LEFT JOIN tmpb m ON s.so_mppb = m.mpb_nomor
    LEFT JOIN tmemospk map ON map.mspk_nomor = s.so_memo
    WHERE s.so_nomor = ?`,
    [nomor],
  );

  if (headerRows.length > 0) {
    return getDetailFromNew(nomor, headerRows);
  }

  // B. Tidak ketemu di tsalesorder — fallback ke tspk (legacy, READ-ONLY)
  const [legacyRows] = await db.query(
    `SELECT s.*, j.jo_nama, a.sal_nama, p.perush_nama, c.cus_nama, c.cus_perfect,
      IFNULL((SELECT mkb_nomor FROM tmkb_hdr WHERE mkb_spk_nomor = s.spk_nomor ORDER BY mkb_tanggal DESC LIMIT 1), "") AS mkb,
      IFNULL((SELECT DATE_FORMAT(mkb_tanggal,"%Y-%m-%d") FROM tmkb_hdr WHERE mkb_spk_nomor = s.spk_nomor ORDER BY mkb_tanggal DESC LIMIT 1), "") AS dtmkb,
      IFNULL(m.mpb_jmlorder, 0) AS jmlmppb,
      IFNULL((
        SELECT SUM(d.invd_jumlah)
        FROM retail.tinv_hdr h
        INNER JOIN retail.tinv_dtl d ON d.invd_inv_nomor = h.inv_nomor
        WHERE h.inv_nomor = s.spk_invdc AND LEFT(s.spk_divisi, 1) <> '3'
      ), 0) AS jmlinvdc,
      map.mspk_acc_customer AS map_acc_customer,
      map.mspk_acc_tanggal AS map_acc_tanggal,
      
      DATE_FORMAT(s.spk_tanggal, '%Y-%m-%d') AS spk_tanggal,
      DATE_FORMAT(s.spk_dateline, '%Y-%m-%d') AS spk_dateline,
      DATE_FORMAT(s.spk_tgl_po, '%Y-%m-%d') AS spk_tgl_po,
      DATE_FORMAT(s.spk_datelinepo, '%Y-%m-%d') AS spk_datelinepo,
      NULL AS spk_acc_tanggal 
    FROM tspk s
    LEFT JOIN tjenisorder j ON s.spk_jo_kode = j.jo_kode
    LEFT JOIN tsales a ON s.spk_sal_kode = a.sal_kode
    LEFT JOIN tperusahaan p ON s.spk_perush_kode = p.perush_kode
    LEFT JOIN tcustomer c ON s.spk_cus_kode = c.cus_kode
    LEFT JOIN tmpb m ON s.spk_mppb = m.mpb_nomor
    LEFT JOIN tmemospk map ON map.mspk_nomor = s.spk_memo
    WHERE s.spk_nomor = ?`,
    [nomor],
  );
  if (legacyRows.length === 0) throw new Error("Data SO tidak ditemukan.");

  return getDetailLegacy(nomor, legacyRows);
};

// --- Helper: assembling detail untuk SO BARU (tsalesorder) ---
// Isinya PERSIS logic getDetail lama, dipindah ke fungsi terpisah
// supaya bisa dipanggil dari cabang A di atas tanpa duplikasi.
const getDetailFromNew = async (nomor, headerRows) => {
  const header = [mapSoHeaderRow(headerRows[0])];

  const [pinCus] = await db.query(
    `SELECT IF(cusp_acc="Y", "ACC", IF(cusp_acc="N", "TOLAK", "Y")) AS acc FROM tcustomer_pin WHERE cusp_nomor=?`,
    [nomor],
  );
  const pin_customer = pinCus.length > 0 ? pinCus[0].acc : "N";

  const [pinHarga] = await db.query(
    `SELECT IF(pin_acc="Y", "ACC", IF(pin_acc="N", "TOLAK", "MINTA ACC")) AS acc FROM tspk_pin WHERE pin_nomor=?`,
    [nomor],
  );
  const ketpo_acc = pinHarga.length > 0 ? pinHarga[0].acc : "";

  const [pinPrio] = await db.query(
    `SELECT IF(pin_acc="Y", "ACC", IF(pin_acc="N", "TOLAK", "MINTA ACC")) AS acc 
   FROM tspk_pin_prioritas WHERE pin_nomor=?`,
    [nomor],
  );
  let kepentingan_acc = pinPrio.length > 0 ? pinPrio[0].acc : "";

  const [pinNoPo] = await db.query(
    `SELECT IF(pin_acc="Y","ACC",IF(pin_acc="N","TOLAK","MINTA ACC")) AS acc
   FROM tspk_pin5
   WHERE pin_trs = "SO" AND pin_jenis = "NOPO" AND pin_nomor = ?
   ORDER BY pin_urut DESC LIMIT 1`,
    [nomor],
  );
  const nopo_acc = pinNoPo.length > 0 ? pinNoPo[0].acc : "";

  if (
    header[0].spk_statuskerja === "TOP URGENT" &&
    kepentingan_acc === "" &&
    String(header[0].spk_divisi).charAt(0) !== "3" &&
    header[0].spk_jo_kode !== "KS"
  ) {
    const berhak = await checkHakTopUrgent(
      header[0].spk_cus_kode,
      header[0].spk_divisi,
    );
    if (!berhak) {
      kepentingan_acc = "MINTA ACC";
    }
  }

  const pin_jo = header[0].spk_pinjo || "";
  let spk_aktif = header[0].spk_aktif;
  if (
    pin_customer === "TOLAK" ||
    ketpo_acc === "MINTA ACC" ||
    ketpo_acc === "TOLAK" ||
    kepentingan_acc === "MINTA ACC" ||
    kepentingan_acc === "TOLAK" ||
    pin_jo === "MINTA ACC" ||
    pin_jo === "TOLAK" ||
    nopo_acc === "MINTA ACC" ||
    nopo_acc === "TOLAK"
  ) {
    spk_aktif = "N";
  } else {
    spk_aktif = header[0].spk_aktif;
  }

  header[0].isSalesOrder = true;
  header[0].isLegacy = false;
  header[0].bahanOtomatis = isJoNonBahanOtomatis(
    header[0].spk_divisi,
    header[0].spk_jo_kode,
  )
    ? 1
    : 0;
  header[0].pin_customer = pin_customer;
  header[0].ketpo_acc = ketpo_acc;
  header[0].kepentingan_acc = kepentingan_acc;
  header[0].nopo_acc = nopo_acc;
  header[0].spk_aktif = spk_aktif;

  const ppicInfo = await getPpicTurunanInfo(null, nomor);
  header[0].HasSpkPpic = ppicInfo.HasSpkPpic;
  header[0].SpkPpic = ppicInfo.SpkPpic;
  header[0].SpkPpicClose = ppicInfo.SpkPpicClose;
  header[0].Ngedit = ppicInfo.Ngedit;
  header[0].HasApprovedUbah = ppicInfo.HasApprovedUbah;
  const invoiced = await isSoInvoiced(null, nomor, ppicInfo.SpkPpic);
  header[0].IsInvoiced = invoiced ? 1 : 0;
  header[0].HasApprovedInvoice = invoiced
    ? !!(await getApprovedInvoicePin(null, nomor))
    : false;
  Object.assign(
    header[0],
    await getPdLink(nomor, header[0].spk_memo, header[0].spk_lhk_nomor),
  );

  const [alokasi] = await db.query(
    `SELECT soa_urut AS urut, soa_alamat AS alamat, soa_toko AS toko, soa_kota AS kota,
            soa_person AS person, soa_hp AS hp, soa_jumlah AS jumlah
     FROM tsalesorder_alokasi WHERE soa_so_nomor = ? ORDER BY soa_urut`,
    [nomor],
  );

  const [dtlKaosan] = await db.query(
    `SELECT d.sok_kode AS kode,
            TRIM(CONCAT(a.brg_jeniskaos, " ", a.brg_tipe, " ", a.brg_lengan, " ", a.brg_jeniskain, " ", a.brg_warna)) AS nama,
            d.sok_ukuran AS ukuran, d.sok_qtyorder AS qtyorder
     FROM tsalesorder_kaosan d
     LEFT JOIN retail.tbarangdc a ON a.brg_kode = d.sok_kode
     WHERE d.sok_so_nomor = ?`,
    [nomor],
  );

  const [dtlSize] = await db.query(
    `SELECT sos_size AS size, sos_qty AS qty,
            sos_ld AS ld, sos_pb AS pb,
            sos_pl_pendek AS pl_pendek, sos_pl_panjang AS pl_panjang,
            sos_p_bahu AS p_bahu, sos_l_lengan AS l_lengan, sos_l_manset AS l_manset,
            sos_l_pinggang AS l_pinggang, sos_p_celana AS p_celana,
            sos_l_panggul AS l_panggul, sos_l_paha AS l_paha,
            sos_pesak AS pesak, sos_l_lutut AS l_lutut, sos_l_bawah AS l_bawah
     FROM tsalesorder_size WHERE sos_so_nomor = ? AND sos_qty > 0`,
    [nomor],
  );

  const [ketKomponen] = await db.query(
    `SELECT CAST(
     GROUP_CONCAT(
       CONCAT(b.skk_kode, '= ', a.nama, ': ', b.skk_ket)
       ORDER BY b.skk_kode
       SEPARATOR '\r\n'
     ) AS CHAR
   ) AS ketKomponen
   FROM tspk_ketkomponen b
   LEFT JOIN tketkomponen a ON a.kode = b.skk_kode
   WHERE b.skk_spk = ?`,
    [nomor],
  );

  const komponen = await getKetKomponenGrid(nomor);

  return {
    header: header[0],
    alokasi,
    dtlKaosan,
    dtlSize,
    komponen,
    ketKomponen: ketKomponen[0]?.ketKomponen || "",
  };
};

// --- Helper: assembling detail untuk SPK LEGACY (tspk) — READ-ONLY ---
// ⚠️ Kolom tspk sudah pakai prefix spk_* asli, TIDAK perlu translasi
// mapSoHeaderRow. Status approval (pin_customer/ketpo_acc/dst) tetap
// dihitung sama (tabel approval generic by nomor string), supaya
// banner status di form tetap akurat walau read-only.
// ⚠️ ASUMSI: Alokasi & Detail Kaosan tidak punya padanan tabel legacy
// yang saya yakini (fitur ini kemungkinan baru, eksklusif utk SO baru
// pasca migrasi) — dikembalikan array kosong. Kalau ternyata SPK lama
// JUGA punya data alokasi/kaosan tersimpan di tabel lain, kasih tau
// nama tabelnya, saya tambahkan.
const getDetailLegacy = async (nomor, legacyRows) => {
  const header = [{ ...legacyRows[0] }];

  const [pinCus] = await db.query(
    `SELECT IF(cusp_acc="Y", "ACC", IF(cusp_acc="N", "TOLAK", "Y")) AS acc FROM tcustomer_pin WHERE cusp_nomor=?`,
    [nomor],
  );
  const pin_customer = pinCus.length > 0 ? pinCus[0].acc : "N";

  const [pinHarga] = await db.query(
    `SELECT IF(pin_acc="Y", "ACC", IF(pin_acc="N", "TOLAK", "MINTA ACC")) AS acc FROM tspk_pin WHERE pin_nomor=?`,
    [nomor],
  );
  const ketpo_acc = pinHarga.length > 0 ? pinHarga[0].acc : "";

  const [pinPrio] = await db.query(
    `SELECT IF(pin_acc="Y", "ACC", IF(pin_acc="N", "TOLAK", "MINTA ACC")) AS acc 
   FROM tspk_pin_prioritas WHERE pin_nomor=?`,
    [nomor],
  );
  const kepentingan_acc = pinPrio.length > 0 ? pinPrio[0].acc : "";

  const [pinNoPo] = await db.query(
    `SELECT IF(pin_acc="Y","ACC",IF(pin_acc="N","TOLAK","MINTA ACC")) AS acc
   FROM tspk_pin5
   WHERE pin_trs = "SO" AND pin_jenis = "NOPO" AND pin_nomor = ?
   ORDER BY pin_urut DESC LIMIT 1`,
    [nomor],
  );
  const nopo_acc = pinNoPo.length > 0 ? pinNoPo[0].acc : "";

  header[0].isSalesOrder = true;
  header[0].isLegacy = true; // ⬅ flag utama yang dibaca frontend
  header[0].bahanOtomatis = isJoNonBahanOtomatis(
    header[0].spk_divisi,
    header[0].spk_jo_kode,
  )
    ? 1
    : 0;
  header[0].spk_bahan = header[0].bahanOtomatis ? "N" : "Y";
  header[0].pin_customer = pin_customer;
  header[0].ketpo_acc = ketpo_acc;
  header[0].kepentingan_acc = kepentingan_acc;
  header[0].nopo_acc = nopo_acc;

  // SPK legacy (spk_nomor = nomor itu sendiri, bukan referensi
  // via spk_so_ref) tidak mungkin punya "turunan PPIC" dalam arti yang
  // sama — tetap disertakan dengan nilai default supaya kontrak field
  // ke frontend konsisten (form tidak perlu null-check terpisah).
  header[0].HasSpkPpic = 0;
  header[0].SpkPpic = "";
  header[0].SpkPpicClose = 0;
  header[0].Ngedit = "";
  header[0].HasApprovedUbah = false;
  Object.assign(
    header[0],
    await getPdLink(nomor, header[0].spk_memo, header[0].spk_lhk_nomor),
  );

  // Size — tspk_size sudah dipakai konsisten di modul lain (mis.
  // mutasiProduksiFormService) sebagai tabel size utk SPK legacy.
  const [dtlSize] = await db.query(
    `SELECT spks_size AS size, spks_qty AS qty,
            spks_ld AS ld, spks_b AS pb,
            spks_pl_pendek AS pl_pendek, spks_pl_panjang AS pl_panjang,
            spks_p_bahu AS p_bahu, spks_l_lengan AS l_lengan, spks_l_manset AS l_manset,
            spks_l_pinggang AS l_pinggang, spks_p_celana AS p_celana,
            spks_l_panggul AS l_panggul, spks_l_paha AS l_paha,
            spks_pesak AS pesak, spks_l_lutut AS l_lutut, spks_l_bawah AS l_bawah
    FROM tspk_size WHERE spks_nomor = ? AND spks_qty > 0`,
    [nomor],
  );

  const [ketKomponen] = await db.query(
    `SELECT CAST(
     GROUP_CONCAT(
       CONCAT(b.skk_kode, '= ', a.nama, ': ', b.skk_ket)
       ORDER BY b.skk_kode
       SEPARATOR '\r\n'
     ) AS CHAR
   ) AS ketKomponen
   FROM tspk_ketkomponen b
   LEFT JOIN tketkomponen a ON a.kode = b.skk_kode
   WHERE b.skk_spk = ?`,
    [nomor],
  );

  const komponen = await getKetKomponenGrid(nomor);

  return {
    header: header[0],
    alokasi: [], // ⚠️ lihat catatan di atas fungsi
    dtlKaosan: [], // ⚠️ lihat catatan di atas fungsi
    dtlSize,
    komponen,
    ketKomponen: ketKomponen[0]?.ketKomponen || "",
  };
};

// --- HELPER: GET OMZET CUSTOMER — TIDAK BERUBAH ---
const getOmzet = async (cusKode, tahun, kurangTahun) => {
  const targetTahun = parseInt(tahun) - parseInt(kurangTahun);
  const [cus] = await db.query(
    `SELECT cus_kodei FROM tcustomer WHERE cus_kode = ?`,
    [cusKode],
  );
  let kodeCari = cusKode;
  if (cus.length > 0 && cus[0].cus_kodei) {
    kodeCari = cus[0].cus_kodei;
  }
  const [rows] = await db.query(
    `SELECT IFNULL(SUM(debet), 0) AS nominal 
     FROM piutang_debet 
     WHERE flag = 0 
       AND YEAR(tanggal) = ? 
       AND customer IN (SELECT cus_kode FROM tcustomer WHERE cus_kodei = ? OR cus_kode = ?)`,
    [targetTahun, kodeCari, kodeCari],
  );
  return rows[0].nominal;
};

// --- MENU_ID 268: Approve SO Tanpa Nomor PO ---
// ⚠️ FITUR BARU (tidak ada referensi Delphi) — desain mengikuti pola
// tspk_pin5 generik yang sudah dipakai utk Perubahan Data/Hapus Data.
const syncNoPoApproval = async (conn, nomor, header, user) => {
  const isKosong =
    !header.spk_nomor_po || String(header.spk_nomor_po).trim() === "";

  if (isKosong) {
    const [existingPin] = await conn.query(
      `SELECT pin_urut, pin_acc, pin_dipakai FROM tspk_pin5
       WHERE pin_trs = "SO" AND pin_jenis = "NOPO" AND pin_nomor = ?
       ORDER BY pin_urut DESC LIMIT 1`,
      [nomor],
    );

    // ⚠️ FIX: sama seperti bug MAP — kalau pengajuan NOPO sudah ACC
    // dan belum "dipakai", jangan reset ke pending lagi. SO tetap AKTIF.
    if (
      existingPin.length > 0 &&
      existingPin[0].pin_acc === "Y" &&
      existingPin[0].pin_dipakai === ""
    ) {
      return false;
    }

    let urut = 1;
    if (existingPin.length > 0) {
      urut = existingPin[0].pin_dipakai
        ? existingPin[0].pin_urut + 1
        : existingPin[0].pin_urut;
    }
    await conn.query(
      `INSERT INTO tspk_pin5
         (pin_trs, pin_jenis, pin_nomor, pin_urut, pin_tgl_trs, pin_ket, pin_tgl_minta, pin_user_minta)
       VALUES ("SO", "NOPO", ?, ?, ?, ?, NOW(), ?)
       ON DUPLICATE KEY UPDATE
         pin_tgl_trs = ?, pin_ket = ?, pin_acc = "", pin_tgl_minta = NOW(), pin_user_minta = ?`,
      [
        nomor,
        urut,
        header.spk_tanggal,
        "SO dibuat/diubah tanpa Nomor PO",
        user.kode,
        header.spk_tanggal,
        "SO dibuat/diubah tanpa Nomor PO",
        user.kode,
      ],
    );
    return true;
  }

  await conn.query(
    `DELETE FROM tspk_pin5
     WHERE pin_trs = "SO" AND pin_jenis = "NOPO" AND pin_nomor = ? AND pin_dipakai = ""`,
    [nomor],
  );
  return false;
};

const HEADER_EXTRA_FIELDS = [
  "kepentingan_acc",
  "ketpo_acc",
  "pin_customer",
  "Customer",
  "Sales",
  "JenisOrder",
  "NamaPerusahaan",
  "CustKaosanNama",
  "isCmoChecked",
  "jmlmppb",
  "jmlinvdc",
  "mkb",
  "dtmkb",
  "spk_iscetak",
  "spk_isupdate",
  "MainImageBlob",
  "MainImageName",
  "PdNomor",
  "PdPath",
  "LhkList",
  "LhkDetail",
  "spk_lhk_nomor",
  "isSalesOrder",
  "isSalesOrder",
  "spk_bhn_kode",
  "bahanOtomatis",
];
const cleanHeader = (h) => {
  const result = { ...h };
  HEADER_EXTRA_FIELDS.forEach((f) => delete result[f]);
  return result;
};

// --- 3. SAVE DATA (INSERT & UPDATE) ---
const saveData = async (payload, user) => {
  const {
    header,
    alokasi,
    dtlKaosan,
    dtlSize,
    dtlKetKomponen,
    isEdit,
    xminta5,
    xurut5,
    isSalesOrder,
  } = payload;

  let approvedUbahPin = null; // khusus gate SPK PPIC (pin_jenis="UBAH")
  let approvedTutupBukuUrut = null; // khusus gate tutup buku (pin_jenis="TUTUPBUKU")
  let approvedInvoiceUrut = null;
  let penLama = { nomor: "", id: "" };
  let ppicInfo = null;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    let nomor = header.spk_nomor;
    const divisiStr = String(header.spk_divisi).charAt(0);

    if (isEdit) {
      ppicInfo = await getPpicTurunanInfo(conn, nomor);
      if (ppicInfo.HasApprovedUbah) {
        approvedUbahPin = { urut: ppicInfo.approvedUbahUrut };
      }
      approvedTutupBukuUrut = await getApprovedTutupBukuPin(conn, nomor);
    }

    // Divisi 3 dengan Jenis Order murni pengerjaan (SD/SB/TG/PM) — sama
    // definisinya dengan frontend, HARUS konsisten karena backend adalah
    // gate terakhir (bukan cuma UI). Ini array TERPISAH dari
    // ["BR","SB","SD","PL","DP","TG","PM"] yang dipakai di tempat lain
    // (untuk skip Detail Size divisi 4/6, dan penentuan kode item Kaosan) —
    // jangan disatukan, karena tujuan pengecualiannya berbeda.
    const JO_KAOSAN_OPSIONAL = ["SD", "SB", "TG", "PM"];
    const isJoKaosanOpsional = JO_KAOSAN_OPSIONAL.some((sub) =>
      String(header.spk_jo_kode || "")
        .toUpperCase()
        .includes(sub),
    );

    // ==========================================
    // 1. VALIDASI DATA — TIDAK BERUBAH
    // ==========================================
    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    // ⬅ Dikecualikan HANYA kalau ada approval khusus "TUTUPBUKU" —
    // approval "UBAH" (SPK PPIC) tidak bisa dipakai buat bypass ini.
    if (
      zdtClose &&
      new Date(header.spk_tanggal) < zdtClose &&
      !approvedTutupBukuUrut
    ) {
      throw new Error(
        "Anda tidak boleh input/ubah di tanggal periode yang sudah diclose.",
      );
    }
    if (!header.spk_perush_kode) throw new Error("Perusahaan belum diisi.");
    if (!header.spk_cus_kode) throw new Error("Customer belum diisi.");
    if (!header.spk_sal_kode) throw new Error("Sales belum diisi.");
    if (!header.spk_jo_kode) throw new Error("Jenis Order belum diisi.");
    if (!header.spk_nama) throw new Error("Nama SO belum diisi.");
    if (!header.spk_cab) throw new Error("Kode Workshop (Cabang) harus diisi.");

    if (!header.spk_nomor_po || String(header.spk_nomor_po).trim() === "") {
      header.spk_tgl_po = null;
      header.spk_datelinepo = null;
    } else if (
      header.spk_datelinepo &&
      header.spk_tgl_po &&
      new Date(header.spk_datelinepo) < new Date(header.spk_tgl_po)
    ) {
      throw new Error(
        "Tanggal Dateline PO harus lebih besar atau sama dengan Tanggal PO.",
      );
    }
    if (
      (divisiStr === "1" || divisiStr === "5") &&
      (!header.spk_panjang || !header.spk_lebar)
    ) {
      throw new Error(
        "Ukuran Panjang dan Lebar harus diisi untuk divisi MMT/Spanduk.",
      );
    }
    // Bahan dikelola di SPK PPIC, bukan di SO.
    delete header.spk_bhn_kode;
    if (
      Number(header.spk_harga) === 0 &&
      !header.spk_ketpo &&
      divisiStr !== "3"
    ) {
      throw new Error("Jika harga 0, Ket.PO wajib dipilih.");
    }
    const spkLamaClean = header.spk_lama ? String(header.spk_lama).trim() : "";
    header.spk_lama = spkLamaClean;
    const reqSpkLama = [
      "BARANG PENDUKUNG",
      "BARANG PER SET",
      "PRODUK PENGGANTI",
      "JASA TAMBAHAN",
    ];
    if (reqSpkLama.includes(header.spk_ketpo) && spkLamaClean === "") {
      throw new Error(
        `Untuk Ket.Po '${header.spk_ketpo}', SO Lama wajib diisi.`,
      );
    }
    // ⚠️ BARU: gate keras — MAP divisi Garmen (4) wajib sudah punya
    // Cetak BAST sebelum SO bisa disimpan. Ini penjaga terakhir kalau
    // ada jalur lain yang manggil endpoint save ini langsung, bukan
    // cuma lewat validasi frontend (loadDataMemo).
    if (divisiStr === "4" && header.spk_memo) {
      const [mapBastRows] = await conn.query(
        `SELECT mspk_bastnew FROM tmemospk WHERE mspk_nomor = ?`,
        [header.spk_memo],
      );
      if (
        mapBastRows.length === 0 ||
        Number(mapBastRows[0].mspk_bastnew) !== 1
      ) {
        throw new Error(
          "MAP yang digunakan belum dibuatkan Cetak BAST. Silakan buat BAST MAP terlebih dahulu sebelum SO ini bisa disimpan.",
        );
      }
    }
    const qtyPesan = Number(header.spk_jumlah);
    if (alokasi && alokasi.length > 0) {
      const sumAlokasi = alokasi.reduce(
        (acc, curr) => acc + Number(curr.jumlah || 0),
        0,
      );
      if (sumAlokasi > 0 && sumAlokasi !== qtyPesan) {
        throw new Error(
          "Jumlah SO vs Total Qty Alokasi beda. Silahkan cek dulu.",
        );
      }
    }
    if (divisiStr === "3" && !isJoKaosanOpsional) {
      if (!dtlKaosan || dtlKaosan.length === 0)
        throw new Error("Detail barang kaosan harus diisi.");
      const sumKaosan = dtlKaosan.reduce(
        (acc, curr) => acc + Number(curr.qtyorder || 0),
        0,
      );
      if (sumKaosan === 0)
        throw new Error("Detail barang kaosan Qty Order harus diisi.");
      if (sumKaosan !== qtyPesan)
        throw new Error(
          "Jumlah SO vs Total Qty Order di Detail Barang Kaosan harus sama.",
        );
    }
    header.spk_cabkaos = user.cabangKaos || "";

    header.spk_hargafee =
      Math.round(
        ((Number(header.spk_harga) || 0) -
          (Number(header.spk_hargariil) || 0)) *
          100,
      ) / 100;

    // Flag Bahan / Non Bahan (menentukan perlu-tidaknya MKB). Server yang
    // memutuskan: jenis order pengerjaan divisi 3 dipaksa Non Bahan.
    let flagBahan = String(header.spk_bahan || "").toUpperCase();
    if (!flagBahan && isEdit) {
      // Frontend belum mengirim field ini: pertahankan nilai tersimpan.
      const [cur] = await conn.query(
        `SELECT so_bahan FROM tsalesorder WHERE so_nomor = ?`,
        [nomor],
      );
      flagBahan = cur[0]?.so_bahan || "Y";
    }
    if (!["3", "4"].includes(divisiStr)) {
      flagBahan = "Y";
    } else if (isJoNonBahanOtomatis(header.spk_divisi, header.spk_jo_kode)) {
      flagBahan = "N";
    } else {
      flagBahan = flagBahan === "N" ? "N" : "Y";
    }
    if (flagBahan === "N" && isEdit) {
      const [adaMkb] = await conn.query(
        `SELECT mkb_nomor FROM tmkb_hdr WHERE mkb_spk_nomor = ? LIMIT 1`,
        [nomor],
      );
      if (adaMkb.length > 0) {
        throw new Error(
          `SO ini sudah dibuatkan MKB ${adaMkb[0].mkb_nomor}, tidak bisa dijadikan Non Bahan. Hapus MKB-nya terlebih dahulu.`,
        );
      }
    }
    header.spk_bahan = flagBahan;

    // ==========================================
    // 2. EKSEKUSI HEADER — target tsalesorder
    // ==========================================

    const currentYear = new Date().getFullYear();
    const piutang = isSalesOrder
      ? 0
      : await getOmzet(header.spk_cus_kode, currentYear, 0);

    if (!isEdit) {
      nomor = await generateNomor(
        conn,
        header.spk_perush_kode,
        header.spk_jo_kode,
      );
      header.spk_nomor = nomor;
      header.user_create = user.kode;
      header.date_create = new Date();
      header.spk_aktif = piutang > 100 ? "N" : "Y";
      if (header.spk_cmo) {
        header.spk_cmo_tanggal = new Date();
      }
      // Divisi 3 (Kaosan): Nomor PO opsional, TIDAK perlu approval
      // "SO Tanpa PO" — skip syncNoPoApproval sepenuhnya supaya SO
      // tetap AKTIF walau spk_nomor_po kosong.
      if (divisiStr !== "3") {
        const noPoPendingCreate = await syncNoPoApproval(
          conn,
          nomor,
          header,
          user,
        );
        if (noPoPendingCreate) header.spk_aktif = "N";
      }
      if (!header.spk_memo && divisiStr !== "3") {
        if (header.spk_acc_customer !== "Y") {
          throw new Error(
            "Customer belum menyetujui pesanan ini. SO tidak bisa disimpan.",
          );
        }
        if (!header.spk_acc_tanggal) {
          throw new Error("Tanggal persetujuan customer wajib diisi.");
        }
      }
      await conn.query(`INSERT INTO tsalesorder SET ?`, [
        mapSpkHeaderToSo(cleanHeader(header)),
      ]);
    } else {
      const [existingRows] = await conn.query(
        `SELECT so_divisi, so_acc_customer, so_cmo, so_harga, so_hargariil, so_hargafee,
                so_pen_nomor, so_pen_id
         FROM tsalesorder WHERE so_nomor = ?`,
        [nomor],
      );
      const existingData = existingRows[0] || {};

      // Kunci divisi 3 (Kaosan): SO yang sudah di-approve CMO hanya bisa diubah CMO
      const flagCmo3 = String(user?.flags?.cmo3 ?? "");
      const isCmo3 = flagCmo3 === "1" || flagCmo3.toUpperCase() === "Y";
      if (
        !isCmo3 &&
        String(existingData.so_divisi || "").charAt(0) === "3" &&
        String(existingData.so_cmo || "").trim() !== ""
      ) {
        throw new Error(
          "SO divisi Kaosan yang sudah di-approve CMO hanya bisa diubah oleh CMO.",
        );
      }

      // ← tempel di sini, tepat di bawah existingData
      penLama = {
        nomor: existingData.so_pen_nomor || "",
        id: existingData.so_pen_id || "",
      };

      // ==========================================
      // ⬅ GATE KERAS — SPK PPIC turunan masih Open.
      // Ini adalah satu-satunya sumber kebenaran; validasi di frontend
      // (validateSave) hanya UX, TIDAK boleh jadi satu-satunya lapisan
      // karena endpoint ini bisa dipanggil langsung.
      // Pengecualian: kalau save ini adalah eksekusi "Pengajuan
      // Perubahan Data" yang SUDAH di-ACC, boleh lanjut — inilah jalur
      // resmi utk edit SO yang turunannya sudah close tapi butuh
      // approval PIN5.
      // ==========================================
      const isApprovedChangeFlow = !!approvedUbahPin;

      // GATE 1: SPK PPIC masih Open → tolak TANPA pengecualian apa pun
      if (ppicInfo.HasSpkPpic && ppicInfo.SpkPpicClose !== 1) {
        throw new Error(
          `SO ini sudah memiliki SPK PPIC turunan (${ppicInfo.SpkPpic}) yang masih Open. ` +
            `Minta PPIC untuk meng-close SPK PPIC tersebut terlebih dahulu sebelum SO ini bisa diubah.`,
        );
      }

      // GATE 2: SPK PPIC sudah Close, tapi belum ada ACC Perubahan Data
      // ⬅ Pengecualian isApprovedChangeFlow HANYA berlaku di sini
      if (
        ppicInfo.HasSpkPpic &&
        ppicInfo.SpkPpicClose === 1 &&
        !isApprovedChangeFlow
      ) {
        throw new Error(
          `SPK PPIC turunan sudah di-close. Silakan ajukan "Pengajuan Perubahan Data" ` +
            `(menu Tindakan) dan tunggu ACC sebelum mengubah SO ini.`,
        );
      }
      // GATE 3: harga berubah pada SO yang sudah diinvoice → wajib ada
      // ACC "Pengajuan Perubahan Data" jenis INVOICE. Accounting
      // menyesuaikan invoicenya sendiri; ini hanya mengunci SO.
      const hargaBerubah =
        Number(existingData.so_harga || 0) !== Number(header.spk_harga || 0) ||
        Number(existingData.so_hargariil || 0) !==
          Number(header.spk_hargariil || 0);

      if (hargaBerubah && (await isSoInvoiced(conn, nomor, ppicInfo.SpkPpic))) {
        approvedInvoiceUrut = await getApprovedInvoicePin(conn, nomor);
        if (!approvedInvoiceUrut) {
          throw new Error(
            "SO ini sudah diinvoice, harga terkunci. Info ke Accounting, lalu ajukan " +
              '"Pengajuan Perubahan Data" (Revisi SO) dan tunggu ACC sebelum mengubah harga.',
          );
        }
      }
      // Divisi 3 (Kaosan) dikecualikan dari gate persetujuan customer
      if (!header.spk_memo && divisiStr !== "3") {
        const wasAlreadyApproved = existingData.so_acc_customer === "Y";
        if (
          !wasAlreadyApproved &&
          header.spk_acc_customer === "Y" &&
          !header.spk_acc_tanggal
        ) {
          throw new Error("Tanggal persetujuan customer wajib diisi.");
        }
      }
      if (header.spk_cmo && !existingData.so_cmo) {
        header.spk_cmo_tanggal = new Date();
      } else if (!header.spk_cmo) {
        header.spk_cmo_tanggal = null;
      }
      header.user_modified = user.kode;
      header.date_modified = new Date();
      // Kandidat pasif: ada approval yang masih pending/ditolak
      let pasif = false;

      if (piutang > 100) {
        const [cp] = await conn.query(
          `SELECT cusp_acc FROM tcustomer_pin WHERE cusp_nomor = ?`,
          [nomor],
        );
        if (!cp.length || cp[0].cusp_acc !== "Y") pasif = true;
      }
      if (["MINTA ACC", "TOLAK"].includes(header.kepentingan_acc)) pasif = true;
      if (["MINTA ACC", "TOLAK"].includes(header.ketpo_acc)) pasif = true;
      if (["MINTA ACC", "TOLAK"].includes(header.spk_pinjo)) pasif = true;
      if (divisiStr !== "3") {
        const noPoPendingEdit = await syncNoPoApproval(
          conn,
          nomor,
          header,
          user,
        );
        if (noPoPendingEdit) pasif = true;
      }

      header.spk_aktif = pasif ? "N" : "Y";
      // Divisi 3 (Kaosan): sama seperti mode create, Nomor PO opsional
      if (divisiStr !== "3") {
        const noPoPendingEdit = await syncNoPoApproval(
          conn,
          nomor,
          header,
          user,
        );
        if (noPoPendingEdit) header.spk_aktif = "N";
      }
      if (header.kepentingan_acc === "MINTA ACC") {
        await conn.query(
          `INSERT INTO tspk_pin_prioritas (pin_nomor, pin_tgl_minta, pin_user_minta)
            VALUES (?, NOW(), ?)
            ON DUPLICATE KEY UPDATE pin_tgl_minta=NOW(), pin_user_minta=?`,
          [nomor, user.kode, user.kode],
        );
      } else if (!header.kepentingan_acc) {
        await conn.query(`DELETE FROM tspk_pin_prioritas WHERE pin_nomor=?`, [
          nomor,
        ]);
      }
      await conn.query(`UPDATE tsalesorder SET ? WHERE so_nomor = ?`, [
        mapSpkHeaderToSo(cleanHeader(header)),
        nomor,
      ]);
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
    }

    const kodeCusUtama = String(header.spk_divisi).startsWith("3")
      ? header.spk_cus_kaosan
      : header.spk_cus_kode;
    if (piutang > 100) {
      await conn.query(
        `INSERT INTO tcustomer_pin (cusp_kode, cusp_nomor, cusp_tgl_minta, cusp_user_minta) 
          VALUES (?, ?, NOW(), ?) 
          ON DUPLICATE KEY UPDATE cusp_tgl_minta=NOW(), cusp_user_minta=?`,
        [kodeCusUtama, nomor, user.kode, user.kode],
      );
    } else {
      await conn.query(`DELETE FROM tcustomer_pin WHERE cusp_nomor = ?`, [
        nomor,
      ]);
    }

    // Sinkronisasi tbarang — tabel master eksternal, TIDAK BERUBAH
    await conn.query(`DELETE FROM tbarang WHERE brg_kode = ?`, [nomor]);
    await conn.query(
      `INSERT INTO tbarang (brg_kode, brg_name, brg_ukuran, brg_kain, brg_finishing, brg_harga, brg_divisi, user_create, date_create) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        nomor,
        header.spk_nama,
        header.spk_ukuran,
        header.spk_kain,
        header.spk_finishing,
        header.spk_harga,
        header.spk_divisi,
        user.kode,
      ],
    );

    // ==========================================
    // 3. DETAIL ALOKASI — target tsalesorder_alokasi
    // ==========================================
    if (alokasi && alokasi.length > 0) {
      for (let i = 0; i < alokasi.length; i++) {
        const item = alokasi[i];
        if (item.alamat || item.kota || item.toko) {
          await conn.query(
            `INSERT INTO tsalesorder_alokasi
               (soa_so_nomor, soa_urut, soa_alamat, soa_toko, soa_kota, soa_person, soa_hp, soa_jumlah)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              nomor,
              i + 1,
              item.alamat,
              item.toko || "",
              item.kota,
              item.person,
              item.hp,
              item.jumlah,
            ],
          );
        }
      }
    }

    // ==========================================
    // 4. DETAIL KAOSAN — target tsalesorder_kaosan
    // ==========================================
    if (divisiStr === "3" && dtlKaosan && dtlKaosan.length > 0) {
      for (const item of dtlKaosan) {
        if (item.ukuran) {
          const kodeItem = ["BR", "SB", "SD", "PL", "DP", "TG", "PM"].some(
            (sub) => header.spk_jo_kode.includes(sub),
          )
            ? nomor
            : item.kode;
          await conn.query(
            `INSERT INTO tsalesorder_kaosan (sok_so_nomor, sok_kode, sok_ukuran, sok_qtyorder) VALUES (?, ?, ?, ?)`,
            [nomor, kodeItem, item.ukuran, item.qtyorder],
          );
          await conn.query(
            `INSERT IGNORE INTO retail.tbarangdc_dtl (brgd_kode, brgd_ukuran, brgd_hrg1) VALUES (?, ?, 0)`,
            [nomor, item.ukuran],
          );
        }
      }
      if (
        ["BR", "SB", "SD", "PL", "DP", "TG", "PM"].some((sub) =>
          header.spk_jo_kode.includes(sub),
        )
      ) {
        await conn.query(`DELETE FROM retail.tbarangdc WHERE brg_kode = ?`, [
          nomor,
        ]);
        await conn.query(
          `INSERT INTO retail.tbarangdc (brg_kode, brg_warna, brg_otomatis, brg_cab, user_create, date_create) 
           VALUES (?, ?, 1, ?, ?, NOW())`,
          [
            nomor,
            header.spk_nama.substring(0, 50),
            user.cabangKaos || "",
            user.kode,
          ],
        );
      }
    }

    const JO_TANPA_WAJIB_SIZE = ["LL"];
    const isJoTanpaWajibSize = JO_TANPA_WAJIB_SIZE.includes(
      String(header.spk_jo_kode).toUpperCase().trim(),
    );
    if (
      ["4", "6"].includes(divisiStr) &&
      !["BR", "SB", "SD", "PL", "DP", "TG", "PM"].some((sub) =>
        header.spk_jo_kode.includes(sub),
      ) &&
      !isJoTanpaWajibSize
    ) {
      const totalSize = (dtlSize || []).reduce(
        (s, r) => s + Number(r.qty || 0),
        0,
      );
      if (totalSize === 0) {
        throw new Error("Divisi Garmen: Qty Order di Detail Size harus diisi.");
      }
      if (totalSize !== qtyPesan) {
        throw new Error(
          "Jumlah SO vs Total Qty Order di detail size harus sama.",
        );
      }
    }

    // ==========================================
    // 5. DETAIL SIZE — target tsalesorder_size
    // ==========================================
    if (
      ["3", "4", "6"].includes(divisiStr) &&
      !["BR", "SB", "SD", "PL", "DP", "TG", "PM"].some((sub) =>
        header.spk_jo_kode.includes(sub),
      )
    ) {
      const isBawahan = ["CL"].includes(
        String(header.spk_jo_kode).toUpperCase(),
      );

      if (dtlSize && dtlSize.length > 0) {
        for (const item of dtlSize) {
          if (Number(item.qty) > 0) {
            let barcode = "";
            if (divisiStr === "4" && header.spk_tipe === "Premium") {
              barcode = `99${nomor}`;
            }
            await conn.query(
              `INSERT INTO tsalesorder_size
                 (sos_so_nomor, sos_size, sos_qty, sos_barcode,
                  sos_ld, sos_pb, sos_pl_pendek, sos_pl_panjang, sos_p_bahu,
                  sos_l_lengan, sos_l_manset, sos_l_pinggang, sos_p_celana,
                  sos_l_panggul, sos_l_paha, sos_pesak, sos_l_lutut, sos_l_bawah)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                nomor,
                item.size,
                item.qty,
                barcode,
                isBawahan ? 0 : item.ld || 0,
                isBawahan ? 0 : item.pb || 0,
                item.pl_pendek || 0,
                item.pl_panjang || 0,
                item.p_bahu || 0,
                item.l_lengan || 0,
                item.l_manset || 0,
                item.l_pinggang || 0,
                item.p_celana || 0,
                item.l_panggul || 0,
                item.l_paha || 0,
                item.pesak || 0,
                item.l_lutut || 0,
                item.l_bawah || 0,
              ],
            );
          }
        }
      }
    }

    // ==========================================
    // 6. DETAIL KETERANGAN KOMPONEN — target tspk_ketkomponen
    // FIX: sebelumnya di-DELETE saat edit tapi TIDAK PERNAH di-INSERT
    // ulang, jadi data ini hilang tiap kali SO di-edit. Sekarang
    // delete + insert dijalankan sepasang, konsisten untuk create & edit.
    // ==========================================
    await conn.query(`DELETE FROM tspk_ketkomponen WHERE skk_spk = ?`, [nomor]);
    if (dtlKetKomponen && Array.isArray(dtlKetKomponen)) {
      for (const k of dtlKetKomponen) {
        if (k.pakai) {
          await conn.query(
            `INSERT INTO tspk_ketkomponen (skk_spk, skk_kode, skk_ket) VALUES (?,?,?)`,
            [nomor, k.kode, k.ket],
          );
        }
      }
    }

    // ==========================================
    // 7. UPDATE STATUS TRANSAKSI TERKAIT
    // ==========================================
    const penBaru = {
      nomor: header.spk_pen_nomor || "",
      id: header.spk_pen_id || "",
    };

    // Edit: penawaran diganti/dikosongkan → buka kembali yang lama
    if (
      isEdit &&
      penLama.nomor &&
      (penLama.nomor !== penBaru.nomor || penLama.id !== penBaru.id)
    ) {
      await conn.query(
        `UPDATE tpenawaran_dtl SET pend_status=""
         WHERE pend_pen_nomor=? AND pend_id=?`,
        [penLama.nomor, penLama.id],
      );
    }

    // Create maupun edit: close penawaran yang dipakai
    if (penBaru.nomor) {
      await conn.query(
        `UPDATE tpenawaran_dtl SET pend_status="CLOSE"
         WHERE pend_pen_nomor=? AND pend_id=?`,
        [penBaru.nomor, penBaru.id],
      );
    }

    if (!isEdit && header.spk_memo) {
      await conn.query(
        `UPDATE tmemospk SET mspk_close="Y" WHERE mspk_nomor=?`,
        [header.spk_memo],
      );
    }

    // ==========================================
    // 7. PATCH: SINKRONISASI PABRIK & CABANG KAOSAN
    // ⚠ CATATAN: log_tabel masih hardcode "tspk" di bawah — kalau ada
    // proses sync eksternal yang membaca tlog_sync.log_tabel untuk
    // menentukan tabel sumber re-sync, nilai ini PERLU dikonfirmasi
    // apakah harus diganti "tsalesorder". Belum diubah karena aku
    // tidak tahu detail proses konsumennya.
    // ==========================================
    if (!isEdit && header.spk_jo_kode && header.spk_jo_kode.includes("BR")) {
      const cabKaos = user.cabangKaos || "";
      const nomorPO = header.spk_nomor_po
        ? String(header.spk_nomor_po).trim()
        : "";
      if (cabKaos !== "" && cabKaos !== "KDC" && nomorPO !== "") {
        const prefixPO = nomorPO.substring(0, 3);
        await conn.query(
          `UPDATE retail.tsodtf_hdr SET sd_spk_nomor=? WHERE sd_nomor=?`,
          [nomor, nomorPO],
        );
        await conn.query(
          `INSERT INTO tlog_sync (log_tabel, log_nomor, log_cab, log_task, log_sync) 
           VALUES ("tspk", ?, ?, "INSERT", "Y") 
           ON DUPLICATE KEY UPDATE log_sync="Y"`,
          [nomor, prefixPO],
        );
      }
    }

    // ⬅ BARU: tandai approval TUTUPBUKU sudah dipakai — independen
    // dari approval UBAH (PPIC), tidak memicu sync-back ke SPK turunan
    // karena tutup buku tidak berkaitan dengan itu sama sekali.
    if (approvedTutupBukuUrut) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai="Y" WHERE pin_trs="SO" AND pin_jenis="TUTUPBUKU" AND pin_nomor=? AND pin_urut=?`,
        [nomor, approvedTutupBukuUrut],
      );
    }

    if (approvedInvoiceUrut) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai="Y" WHERE pin_trs="SO" AND pin_jenis="INVOICE" AND pin_nomor=? AND pin_urut=?`,
        [nomor, approvedInvoiceUrut],
      );
    }

    // ==========================================
    // 8 & 9. Kalau ada approval "Perubahan Data" (UBAH) yang sudah
    // ACC dan belum dipakai, tandai dipakai + sync-back & reopen SPK
    // PPIC turunan. Self-detected (approvedUbahPin), tidak lagi
    // menunggu xminta5/xurut5 dari payload.
    // ==========================================
    if (approvedUbahPin) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai="Y"
         WHERE pin_trs="SO" AND pin_jenis IN ("UBAH","GANTI")
          AND pin_nomor=? AND pin_urut=?`,
        [nomor, approvedUbahPin.urut],
      );

      const [turunanRows] = await conn.query(
        `SELECT spk_nomor, spk_close FROM tspk WHERE spk_so_ref = ? AND spk_is_so = 0`,
        [nomor],
      );
      if (turunanRows.length > 0) {
        const turunanNomor = turunanRows[0].spk_nomor;
        // ── Sync-back LENGKAP: semua field header deskriptif/
        // administratif yang bisa diubah lewat form SO — bukan cuma
        // 15 field produksi seperti sebelumnya. Field computed/
        // tracking production (prasj, jumlah_kirim, status_stbj,
        // pending, dtf, design workflow, dll) SENGAJA tidak disentuh
        // karena itu independen dari SO, dikelola sendiri di sisi
        // turunan.
        await conn.query(
          `UPDATE tspk SET
             spk_perush_kode = ?, spk_cus_kode = ?, spk_cus_kaosan = ?,
             spk_sal_kode = ?, spk_jo_kode = ?,
             spk_nama = ?, spk_nama2 = ?, spk_ukuran = ?, spk_jumlah = ?,
             spk_dateline = ?, spk_kain = ?, spk_finishing = ?, spk_gramasi = ?,
             spk_panjang = ?, spk_lebar = ?, spk_tipe = ?, spk_statuskerja = ?,
             spk_sablon = ?, spk_bordir = ?, spk_sublim = ?,
             spk_cab = ?, spk_workshop = ?,
             spk_nomor_po = ?, spk_tgl_po = ?, spk_datelinepo = ?, spk_ketpo = ?,
             spk_harga = ?, spk_lama = ?, spk_pinjo = ?, spk_cabkaos = ?,
             spk_keterangan = ?, spk_ket_gudang = ?, spk_ket_produksi = ?,
             spk_mppb = ?, spk_invdc = ?, spk_pen_nomor = ?, spk_pen_id = ?,
             spk_memo = ?,
             spk_close = 0, spk_close_alasan = '',
             user_modified = ?, date_modified = NOW()
           WHERE spk_nomor = ?`,
          [
            header.spk_perush_kode,
            header.spk_cus_kode,
            header.spk_cus_kaosan || "",
            header.spk_sal_kode,
            header.spk_jo_kode,
            header.spk_nama,
            header.spk_nama2,
            header.spk_ukuran,
            header.spk_jumlah,
            header.spk_dateline,
            header.spk_kain,
            header.spk_finishing,
            header.spk_gramasi,
            header.spk_panjang,
            header.spk_lebar,
            header.spk_tipe,
            header.spk_statuskerja,
            header.spk_sablon,
            header.spk_bordir,
            header.spk_sublim,
            header.spk_cab,
            header.spk_workshop,
            header.spk_nomor_po || "",
            header.spk_tgl_po || null,
            header.spk_datelinepo || null,
            header.spk_ketpo || "",
            header.spk_harga,
            header.spk_lama || "",
            header.spk_pinjo || "",
            header.spk_cabkaos || "",
            header.spk_keterangan || "",
            header.spk_ket_gudang || "",
            header.spk_ket_produksi || "",
            header.spk_mppb || "",
            header.spk_invdc || "",
            header.spk_pen_nomor || "",
            header.spk_pen_id || "",
            header.spk_memo || "",
            user.kode,
            turunanNomor,
          ],
        );

        // Sync ulang tspk_size dari dtlSize SO — TIDAK BERUBAH
        await conn.query(`DELETE FROM tspk_size WHERE spks_nomor = ?`, [
          turunanNomor,
        ]);
        const validSizes = (dtlSize || []).filter(
          (item) => Number(item.qty) > 0,
        );
        if (validSizes.length > 0) {
          const vals = validSizes.map((item) => [
            turunanNomor,
            item.size,
            item.qty,
            item.ld || 0,
            item.pb || 0,
            item.ld || 0,
            item.pl_pendek || 0,
            item.pl_panjang || 0,
            item.p_bahu || 0,
            item.l_lengan || 0,
            item.l_manset || 0,
            item.l_pinggang || 0,
            item.p_celana || 0,
            item.l_panggul || 0,
            item.l_paha || 0,
            item.pesak || 0,
            item.l_lutut || 0,
            item.l_bawah || 0,
          ]);
          await conn.query(
            `INSERT INTO tspk_size
               (spks_nomor, spks_size, spks_qty, spks_a, spks_b,
                spks_ld, spks_pl_pendek, spks_pl_panjang, spks_p_bahu,
                spks_l_lengan, spks_l_manset, spks_l_pinggang, spks_p_celana,
                spks_l_panggul, spks_l_paha, spks_pesak, spks_l_lutut, spks_l_bawah)
             VALUES ?`,
            [vals],
          );
        }
      }
    }

    // Isi kolom SPK baris PO Bahan yang ber-MPPB ini dengan nomor SO.
    // Satu transaksi dengan simpan SO: SO gagal disimpan → PO tidak berubah.
    if (header.spk_mppb && header.spk_aktif === "Y") {
      await poBahanFormService.isiSpkPoDariMppb(
        conn,
        header.spk_mppb,
        nomor,
        header.spk_memo || "",
      );
    }

    await conn.commit();

    // Auto-push ke Komitmen Kirim PPIC berdasarkan dateline (best-effort,
    // tidak menggagalkan penyimpanan SO).
    await require("../ppic/penjadwalanPpicFormService").pushSoToKomitmenKirim(
      nomor,
      user.kode,
    );

    return { nomor };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// --- VALIDASI FIELD FORM— UNION tspk + tsalesorder karena data
// historis (Delphi-created) tetap di tspk, data baru di tsalesorder.
// Duplikasi/keberadaan harus dicek di KEDUANYA. ---
const validateField = async (type, value, extraParam = "") => {
  if (!value) return { valid: true };

  if (type === "memo") {
    const [memo] = await db.query(
      `SELECT mspk_nomor FROM tmemospk WHERE mspk_nomor=?`,
      [value],
    );
    if (memo.length === 0) throw new Error("Map/Memo tsb tidak ada.");
    const [used] = await db.query(
      `SELECT Nomor FROM (
         SELECT spk_nomor AS Nomor FROM tspk WHERE spk_memo = ?
         UNION ALL
         SELECT so_nomor AS Nomor FROM tsalesorder WHERE so_memo = ?
       ) x LIMIT 1`,
      [value, value],
    );
    if (used.length > 0 && used[0].Nomor !== extraParam) {
      return {
        valid: false,
        warn: `MAP tsb sudah dipakai oleh ${used[0].Nomor}. Yakin akan dilanjutkan?`,
      };
    }
    return { valid: true };
  }

  if (type === "mppb") {
    const [mppb] = await db.query(
      `SELECT mpb_approve, mpb_jmlorder FROM tmpb WHERE mpb_nomor=?`,
      [value],
    );
    if (mppb.length === 0) throw new Error("No.MPPB tsb tidak ada.");
    if (mppb[0].mpb_approve === "N")
      throw new Error("MPPB tsb belum di approve oleh PPIC.");
    return { valid: true, data: { jumlah: mppb[0].mpb_jmlorder } };
  }

  if (type === "invdc") {
    const [inv] = await db.query(
      `SELECT SUM(d.invd_jumlah) AS jml FROM retail.tinv_hdr h INNER JOIN retail.tinv_dtl d ON d.invd_inv_nomor=h.inv_nomor WHERE h.inv_nomor=?`,
      [value],
    );
    if (!inv[0].jml)
      throw new Error("No.Invoice tsb tidak ada atau jumlah kosong.");
    const [used] = await db.query(
      `SELECT Nomor FROM (
         SELECT spk_nomor AS Nomor FROM tspk WHERE spk_invdc = ?
         UNION ALL
         SELECT so_nomor AS Nomor FROM tsalesorder WHERE so_invdc = ?
       ) x LIMIT 1`,
      [value, value],
    );
    if (used.length > 0 && used[0].Nomor !== extraParam) {
      throw new Error(
        `No.Invoice dari DC tsb sudah dibuatkan SO Nomor: ${used[0].Nomor}`,
      );
    }
    return { valid: true, data: { jumlah: inv[0].jml } };
  }

  if (type === "spklama") {
    const [found] = await db.query(
      `SELECT Nomor FROM (
         SELECT spk_nomor AS Nomor FROM tspk WHERE spk_aktif="Y" AND spk_nomor=?
         UNION ALL
         SELECT so_nomor AS Nomor FROM tsalesorder WHERE so_aktif="Y" AND so_nomor=?
       ) x LIMIT 1`,
      [value, value],
    );
    if (found.length === 0)
      throw new Error("SO Lama tsb tidak ada atau tidak aktif.");
    return { valid: true };
  }

  // Validasi Customer & Customer Kaosan — TIDAK BERUBAH (tidak
  // menyentuh tspk/tsalesorder sama sekali)
  if (type === "customer") {
    const [cus] = await db.query(
      `SELECT cus_aktif, cus_piutang FROM tcustomer WHERE cus_kode=?`,
      [value],
    );
    if (cus.length === 0) throw new Error("Kode customer ini belum ada.");
    if (cus[0].cus_aktif === 1) throw new Error("Status customer ini pasif.");
    if (cus[0].cus_piutang !== "N") {
      const [tunggakan] = await db.query(
        `
        SELECT COUNT(p.Nota) as jmlTunggakan
        FROM piutang_debet p
        WHERE p.flag=0 AND p.is_writeoff=0 AND (debet-kredit)>100 AND DATEDIFF(CURDATE(), p.tanggal)>90
          AND p.nota NOT IN (SELECT x.inv_nomor FROM tinv_hdr x WHERE x.INV_Keterangan LIKE "%INV YG DIKIRIM%")
          AND customer=?
      `,
        [value],
      );
      if (tunggakan[0].jmlTunggakan > 0) {
        return {
          valid: true,
          pin: "Y",
          warn: `Customer ini memiliki ${tunggakan[0].jmlTunggakan} Invoice Umum yang menunggak lebih dari 90 hari!`,
        };
      }
    }
    return { valid: true, pin: "N" };
  }

  if (type === "custKaosan") {
    const [cus] = await db.query(
      `SELECT cus_aktif, cus_piutang FROM retail.tcustomer WHERE cus_kode=?`,
      [value],
    );
    if (cus.length === 0)
      throw new Error("Kode customer kaosan ini belum ada.");
    if (cus[0].cus_aktif === 1)
      throw new Error("Status customer kaosan ini pasif.");
    if (cus[0].cus_piutang !== "N") {
      const [tunggakan] = await db.query(
        `
        SELECT COUNT(x.Invoice) as jmlTunggakan FROM (
          SELECT RIGHT(d.pd_ph_nomor,17) as Invoice, d.pd_tanggal, SUM(d.pd_debet) debet, SUM(d.pd_kredit) kredit
          FROM retail.tpiutang_dtl d
          WHERE LEFT(d.pd_ph_nomor,7)=?
          GROUP BY d.pd_ph_nomor
        ) X
        WHERE DATEDIFF(CURDATE(), x.pd_tanggal) > 30 AND (x.debet - x.kredit) > 100
      `,
        [value],
      );
      if (tunggakan[0].jmlTunggakan > 0) {
        return {
          valid: true,
          pin: "Y",
          warn: `Customer Kaosan ini memiliki ${tunggakan[0].jmlTunggakan} Invoice yang menunggak lebih dari 30 hari!`,
        };
      }
    }
    return { valid: true, pin: "N" };
  }

  return { valid: true };
};

const normalizeKeys = (obj) => {
  if (!obj) return obj;
  return Object.keys(obj).reduce((acc, key) => {
    acc[key.toLowerCase()] = obj[key];
    return acc;
  }, {});
};

const getMemoDetail = async (nomor) => {
  const [header] = await db.query(
    `SELECT m.*, e.sal_nama, j.jo_nama, c.cus_nama, c.cus_perfect, p.perush_nama, 
            p1.pab_nama AS workshop, p2.pab_nama AS workshop2 
     FROM tmemospk m 
     LEFT JOIN tsales e ON e.sal_kode = m.mspk_sal_kode 
     LEFT JOIN tjenisorder j ON j.jo_kode = m.mspk_jo_kode 
     LEFT JOIN tcustomer c ON c.cus_kode = m.mspk_cus_kode 
     LEFT JOIN tperusahaan p ON p.perush_kode = m.mspk_perush_kode
     LEFT JOIN tpabrik p1 ON p1.pab_kode = m.mspk_cab 
     LEFT JOIN tpabrik p2 ON p2.pab_kode = m.mspk_cab2 
     WHERE m.mspk_nomor = ?`,
    [nomor],
  );
  if (header.length === 0) throw new Error("Memo/MAP tidak ditemukan.");
  const [sizes] = await db.query(
    `SELECT mspks_size, mspks_qty, mspks_a, mspks_b 
     FROM tmemospk_size 
     WHERE mspks_nomor = ? AND mspks_qty > 0`,
    [nomor],
  );
  const normalizedHeader = normalizeKeys(header[0]);
  const normalizedSizes = sizes.map(normalizeKeys);
  const pd = await getPdLink(nomor, "", header[0].mspk_lhk_nomor);
  return { header: normalizedHeader, sizes: normalizedSizes, pd };
};

const processImage = async (tempFilePath, cabang, spkNomor, type = "MAIN") => {
  if (!fs.existsSync(tempFilePath))
    throw new Error("File sumber sementara tidak ditemukan.");
  const finalFileName =
    type === "ACC" ? `${spkNomor}-acc.jpg` : `${spkNomor}.jpg`;
  const branchFolderPath = path.join(process.cwd(), "public", "images", cabang);
  if (!fs.existsSync(branchFolderPath)) {
    fs.mkdirSync(branchFolderPath, { recursive: true });
  }
  const finalPath = path.join(branchFolderPath, finalFileName);
  try {
    await sharp(tempFilePath)
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .toFormat("jpeg")
      .jpeg({ quality: 80 })
      .toFile(finalPath);
    if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    return finalFileName;
  } catch (error) {
    if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    throw new Error(`Gagal memproses gambar ke format JPG.`);
  }
};

const getDatelineLimits = async (divisi, joKode, kepentingan, cabKaos) => {
  const divStr = String(divisi).charAt(0);
  const joStr = String(joKode).toUpperCase();
  const [rows] = await db.query(
    `SELECT * FROM tspk_kepentingan WHERE kepentingan = ?`,
    [kepentingan],
  );
  let minHari = 0;
  let maxHari = 0;
  let isKebal = false;
  if (rows.length > 0) {
    const rules = rows[0];
    if (divStr === "1") {
      minHari = Number(rules.spanduk1) || 0;
      maxHari = Number(rules.spanduk2) || 0;
    } else if (divStr === "5") {
      minHari = Number(rules.mmt1) || 0;
      maxHari = Number(rules.mmt2) || 0;
    } else if (divStr === "3") {
      const isPengerjaan = ["BR", "SB", "SD", "PL", "DP", "TG", "PM"].some(
        (sub) => joStr.includes(sub),
      );
      if (isPengerjaan) {
        minHari = Number(rules.kaosan1sb) || 0;
        maxHari = Number(rules.kaosan2sb) || 0;
        if (cabKaos && cabKaos !== "KDC") isKebal = true;
      } else {
        minHari = Number(rules.kaosan1) || 0;
        maxHari = Number(rules.kaosan2) || 0;
      }
    } else if (divStr === "4" || divStr === "6") {
      if (joStr === "KS") {
        minHari = 0;
        maxHari = 30;
      } else {
        minHari = Number(rules.garmen1) || 0;
        maxHari = Number(rules.garmen2) || 0;
      }
    }
  }
  return { minHari, maxHari, isKebal };
};

const checkHakTopUrgent = async (cusKode, divisi) => {
  const divStr = String(divisi).charAt(0);
  const currentYear = new Date().getFullYear();
  const omzetTahunIni = await getOmzet(cusKode, currentYear, 0);
  const omzetTahunLalu = await getOmzet(cusKode, currentYear, 1);
  if (omzetTahunIni > 250_000_000 || omzetTahunLalu > 100_000_000) {
    return true;
  }
  const [rows] = await db.query(
    `SELECT cus_prioritas, cus_spanduk, cus_garmen, cus_mmt 
     FROM tcustomer WHERE Cus_kode = ?`,
    [cusKode],
  );
  if (rows.length > 0) {
    const c = rows[0];
    if (c.cus_prioritas === "Y") {
      if (divStr === "1" && c.cus_spanduk === "Y") return true;
      if (divStr === "5" && c.cus_mmt === "Y") return true;
      if ((divStr === "4" || divStr === "6") && c.cus_garmen === "Y")
        return true;
    }
  }
  return false;
};

const getInitSizes = async () => {
  const [rows] = await db.query(
    `SELECT ukuran AS size FROM retail.tukuran WHERE kategori = "" ORDER BY kode`,
  );
  return rows.map((r) => ({
    size: r.size,
    qty: 0,
    ld: 0,
    pb: 0,
    pl_pendek: 0,
    pl_panjang: 0,
    p_bahu: 0,
    l_lengan: 0,
    l_manset: 0,
    l_pinggang: 0,
    p_celana: 0,
    l_panggul: 0,
    l_paha: 0,
    pesak: 0,
    l_lutut: 0,
    l_bawah: 0,
  }));
};

// ← BARU: gabungkan master tketkomponen + data existing tspk_ketkomponen
// jadi format checkbox — sama pola kayak mapFormService.getById().
const getKetKomponenGrid = async (nomor) => {
  const [master] = await db.query(
    `SELECT kode, nama FROM tketkomponen ORDER BY kode`,
  );
  const [existing] = await db.query(
    `SELECT skk_kode, skk_ket FROM tspk_ketkomponen WHERE skk_spk = ?`,
    [nomor],
  );
  return master.map((k) => {
    const found = existing.find((e) => e.skk_kode === k.kode);
    return {
      kode: String(k.kode),
      nama: k.nama,
      pakai: !!found,
      ket: found ? found.skk_ket : "",
    };
  });
};

// ← BARU: dipakai mode Create (belum ada nomor, jadi tidak ada existing data)
const getKomponenMaster = async () => {
  const [master] = await db.query(
    `SELECT kode, nama FROM tketkomponen ORDER BY kode`,
  );
  return master.map((k) => ({
    kode: String(k.kode),
    nama: k.nama,
    pakai: false,
    ket: "",
  }));
};

const JO_KATEGORI = {
  BB: "ATASAN",
  BU: "ATASAN",
  JK: "ATASAN",
  JS: "ATASAN",
  KK: "ATASAN",
  KO: "ATASAN",
  KS: "ATASAN",
  CL: "BAWAHAN",
  WP: "WEARPACK",
};
const getStandarUkuran = async (joKode, varian = "STANDAR") => {
  const jo = String(joKode || "").toUpperCase();

  const kategori = JO_KATEGORI[jo] || "ATASAN";
  const kategoriList =
    kategori === "WEARPACK" ? ["ATASAN", "BAWAHAN"] : [kategori];
  const [allSizes] = await db.query(
    `SELECT ukuran AS size FROM retail.tukuran WHERE kategori = "" ORDER BY kode`,
  );
  const placeholders = kategoriList.map(() => "?").join(",");
  const [standar] = await db.query(
    `SELECT * FROM retail.tukuran_standar 
     WHERE ts_kategori IN (${placeholders}) AND ts_varian = ?`,
    [...kategoriList, varian],
  );
  const standarMap = {};
  for (const row of standar) {
    if (!standarMap[row.ts_ukuran]) standarMap[row.ts_ukuran] = {};
    Object.assign(standarMap[row.ts_ukuran], row);
  }
  return allSizes.map((s) => {
    const d = standarMap[s.size] || {};
    const adaStandar = !!standarMap[s.size];
    return {
      size: s.size,
      adaStandar,
      qty: 0,
      ld: Number(d.ts_ld) || 0,
      pb: Number(d.ts_pb) || 0,
      pl_pendek: Number(d.ts_pl_pendek) || 0,
      pl_panjang: Number(d.ts_pl_panjang) || 0,
      p_bahu: Number(d.ts_p_bahu) || 0,
      l_lengan: Number(d.ts_l_lengan) || 0,
      l_manset: Number(d.ts_l_manset) || 0,
      l_pinggang: Number(d.ts_l_pinggang) || 0,
      p_celana: Number(d.ts_p_celana) || 0,
      l_panggul: Number(d.ts_l_panggul) || 0,
      l_paha: Number(d.ts_l_paha) || 0,
      pesak: Number(d.ts_pesak) || 0,
      l_lutut: Number(d.ts_l_lutut) || 0,
      l_bawah: Number(d.ts_l_bawah) || 0,
    };
  });
};

// --- Katalog SO (SalesOrderTabKatalog.vue) — target tsalesorder ---
const getKatalogCustomer = async (
  cusKode,
  divisi = "",
  keyword = "",
  page = 1,
  limit = 20,
) => {
  const offset = (page - 1) * limit;
  let whereBase = `WHERE s.so_cus_kode = ? AND s.so_aktif = 'Y'`;
  const baseParams = [cusKode];
  if (divisi && divisi !== "SEMUA") {
    whereBase += ` AND LEFT(s.so_divisi, 1) = ?`;
    baseParams.push(String(divisi).charAt(0));
  }
  if (keyword) {
    whereBase += ` AND (s.so_nama LIKE ? OR s.so_nomor LIKE ?)`;
    baseParams.push(`%${keyword}%`, `%${keyword}%`);
  }
  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM tsalesorder s ${whereBase}`,
    baseParams,
  );
  const [rows] = await db.query(
    `SELECT
       s.so_nomor        AS nomor,
       s.so_nama         AS nama,
       DATE_FORMAT(s.so_tanggal, '%d-%b-%Y') AS tanggal_pesanan,
       s.so_tanggal       AS spk_tanggal,
       s.so_jumlah        AS jumlah,
       s.so_memo          AS memo,
       s.so_harga         AS harga,
       s.so_kain          AS kain,
       s.so_ukuran        AS ukuran,
       s.so_finishing     AS finishing,
       s.so_keterangan    AS keterangan,
       s.so_cab           AS cab,
       s.so_divisi        AS divisi,
       s.so_statuskerja   AS statuskerja,
       j.jo_nama          AS jenis_order,
       p.perush_nama      AS perusahaan
     FROM tsalesorder s
     LEFT JOIN tjenisorder j ON j.jo_kode = s.so_jo_kode
     LEFT JOIN tperusahaan p ON p.perush_kode = s.so_perush_kode
     ${whereBase}
     ORDER BY s.so_tanggal DESC
     LIMIT ? OFFSET ?`,
    [...baseParams, Number(limit), Number(offset)],
  );
  return { items: rows, total };
};

// --- CROSS-REFERENCE SJ MEMO <-> MAP (untuk auto-fill & lock di SO Form) ---

// Ambil daftar MAP yang tercakup dalam 1 SJ Memo
const getSjMemoMapList = async (nomorSj) => {
  const [rows] = await db.query(
    `SELECT d.sjd_mspk_nomor AS kode, m.mspk_nama AS nama,
            d.sjd_jumlah AS jumlah, d.sjd_ukuran AS ukuran
     FROM tsj_dtl_memo d
     LEFT JOIN tmemospk m ON m.mspk_nomor = d.sjd_mspk_nomor
     WHERE d.sjd_sj_nomor = ?`,
    [nomorSj],
  );
  if (rows.length === 0) {
    throw new Error(
      "SJ Memo tersebut tidak ditemukan atau tidak memiliki detail MAP.",
    );
  }
  return rows;
};

// Reverse lookup: cari SJ Memo yang mereferensikan 1 nomor MAP tertentu
const findSjMemoByMap = async (nomorMap) => {
  const [rows] = await db.query(
    `SELECT DISTINCT d.sjd_sj_nomor AS nomor
     FROM tsj_dtl_memo d
     WHERE d.sjd_mspk_nomor = ?`,
    [nomorMap],
  );
  return rows;
};

// --- REPEAT DARI SO — ambil data produk/customer untuk auto-fill,
// TIDAK termasuk approval/status/gambar. Qty sengaja TIDAK dinolkan
// di sini — itu tanggung jawab frontend, biar service ini reusable.
const getRepeatDetail = async (nomor) => {
  const detail = await getDetail(nomor);
  return {
    header: detail.header,
    dtlKaosan: detail.dtlKaosan,
    dtlSize: detail.dtlSize,
    komponen: detail.komponen,
  };
};

module.exports = {
  getDetail,
  saveData,
  validateField,
  getMemoDetail,
  processImage,
  getDatelineLimits,
  checkHakTopUrgent,
  getInitSizes,
  getStandarUkuran,
  getKatalogCustomer,
  getKomponenMaster,
  getSjMemoMapList,
  findSjMemoByMap,
  getRepeatDetail,
};
