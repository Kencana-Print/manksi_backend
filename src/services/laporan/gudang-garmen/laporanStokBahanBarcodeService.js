const db = require("../../../config/database");
const { tipeAkses } = require("../../master/bahanService");

// Data sebelum tanggal ini diabaikan (Permintaan Bahan dan PO)
const DATA_MULAI = "2026-01-01";

const galat = (pesan, status) => Object.assign(new Error(pesan), { status });

// Ekspresi jenis bahan; sama dengan kolom Tipe di browse Master Bahan
const JENIS_SQL = `COALESCE(NULLIF(b.bhn_divisi, ''), IF(LEFT(b.Bhn_kode, 2) = 'SB', 'SPANDUK', 'GARMEN'))`;

// Cakupan jenis bahan: bagian GUDANG melihat semua; selain itu mengikuti cabang
// seperti Master Bahan (P02 Spanduk, P01/P04 Garmen, lainnya termasuk HO semua).
const aksesJenis = (user) =>
  String(user?.bagian || "")
    .toUpperCase()
    .includes("GUDANG")
    ? "SEMUA"
    : tipeAkses(user?.cabang);

// Semua endpoint yang menerima kode bahan wajib lewat sini, bukan hanya browse.
const pastikanKodeBoleh = async (user, kodeList) => {
  const akses = aksesJenis(user);
  if (akses === "SEMUA") return;
  const kodes = [
    ...new Set(
      (kodeList || []).map((k) => String(k ?? "").trim()).filter(Boolean),
    ),
  ];
  if (kodes.length === 0) return;
  const [rows] = await db.query(
    `SELECT b.Bhn_kode AS kode, ${JENIS_SQL} AS jenis FROM tbahan b WHERE b.Bhn_kode IN (?)`,
    [kodes],
  );
  const jenisKode = new Map(rows.map((r) => [r.kode, r.jenis]));
  const dilarang = kodes.filter(
    (k) =>
      (jenisKode.get(k) ??
        (k.toUpperCase().startsWith("SB") ? "SPANDUK" : "GARMEN")) !== akses,
  );
  if (dilarang.length > 0) {
    throw galat("Bahan ini di luar cakupan cabang Anda.", 403);
  }
};

// Kekurangan realisasi per baris Permintaan Bahan. Meniru "kurang" di form
// Realisasi dan logika min_close: realisasi dihitung per bahan yang diminta
// (promind_kodem), baris yang sudah digantikan substitusi dihitung 0, dan
// kelebihan di satu baris tidak menutup kekurangan baris lain (GREATEST).
// Satu definisi untuk kolom browse dan panel detail. Parameter: DATA_MULAI,
// lalu daftar kode bahan bila perKode = true.
const sqlPermintaanKurang = (perKode = false) => `
  SELECT md.mind_bhn_kode AS Kode,
    mh.min_nomor AS NomorMinta,
    mh.min_tanggal AS Tanggal,
    IF(IFNULL(mh.min_bhn_kode, '') <> '', IFNULL(md.mind_spk_nomor, ''),
       mh.min_spk_nomor) AS Spk,
    md.mind_jumlah AS Minta,
    IF(IFNULL(mh.min_bhn_kode, '') <> '', IFNULL(r3.Realisasi, 0),
       IFNULL(r.Realisasi, 0)) AS Realisasi,
    IF(EXISTS (
      SELECT 1 FROM tmintabahan_dtl sub
      WHERE sub.mind_nomor = md.mind_nomor
        AND sub.mind_substitusi_untuk = md.mind_bhn_kode
    ), 0, GREATEST(md.mind_jumlah - IF(IFNULL(mh.min_bhn_kode, '') <> '',
         IFNULL(r3.Realisasi, 0), IFNULL(r.Realisasi, 0)), 0)) AS Kurang
  FROM tmintabahan_dtl md
  INNER JOIN tmintabahan_hdr mh ON mh.min_nomor = md.mind_nomor
  LEFT JOIN (
    SELECT ph.promin_minta AS Minta, pd.promind_kodem AS Kodem,
           SUM(pd.promind_jumlah) AS Realisasi
    FROM tproduksiminta_dtl pd
    INNER JOIN tproduksiminta_hdr ph ON ph.promin_nomor = pd.promind_promin_nomor
    GROUP BY ph.promin_minta, pd.promind_kodem
  ) r ON r.Minta = md.mind_nomor AND r.Kodem = md.mind_bhn_kode
  LEFT JOIN (
    SELECT ph3.promin_minta AS Minta, a3.promind3_spk_nomor AS Spk,
           SUM(a3.promind3_jumlah) AS Realisasi
    FROM tproduksiminta_dtl3 a3
    INNER JOIN tproduksiminta_hdr ph3 ON ph3.promin_nomor = a3.promind3_promin_nomor
    GROUP BY ph3.promin_minta, a3.promind3_spk_nomor
  ) r3 ON r3.Minta = md.mind_nomor AND r3.Spk = md.mind_spk_nomor
  WHERE mh.min_tanggal >= ?
    AND IFNULL(mh.min_apv, '') <> 'TOLAK'
    AND IFNULL(mh.min_close, 0) NOT IN (1, 9)
    ${perKode ? "AND md.mind_bhn_kode IN (?)" : ""}
`;

// --- 1. GET BROWSE HEADER (Master Stok Bahan) ---
const getBrowse = async (query, user) => {
  const { endDate, tampilkanKosong, jenis } = query;
  const dEnd = endDate || new Date().toISOString().substring(0, 10);
  const isTampilkanKosong = tampilkanKosong === "true";
  // User yang dibatasi dipaksa ke jenisnya; pilihan filter dari klien diabaikan
  const akses = aksesJenis(user);
  const jenisUpper = String(jenis || "").toUpperCase();
  const jenisBahan =
    akses !== "SEMUA"
      ? akses
      : ["GARMEN", "SPANDUK"].includes(jenisUpper)
        ? jenisUpper
        : "";

  let sql = `
    SELECT X.*,
      IFNULL(rl.JumlahRoll, 0) AS JumlahRoll,
      IFNULL(so.SoBelumRealisasi, 0) AS SoBelumRealisasi,
      IFNULL(po.PoBelumBpb, 0) AS PoBelumBpb
    FROM (
      SELECT 
        LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7) AS Kode,
        b.Bhn_Name AS Nama,
        b.Bhn_satuan AS Satuan,
        b.bhn_buffer AS Buffer,
        IF(LEFT(b.Bhn_kode, 2) = 'SB', IFNULL(b.bhn_warna, ""), IFNULL(w.bw_nama, "")) AS Warna,
        IFNULL(g.bg_nama, "") AS Gramasi,
        IFNULL(s.bs_nama, "") AS Setting,
        IFNULL(b.bhn_konstruksi, "") AS Konstruksi,
        b.bhn_panjang AS Panjang,
        b.bhn_lebar AS Lebar,
        SUM(c.mst_stok_in) AS Masuk_In,
        SUM(c.mst_stok_out) AS Keluar_Out,
        SUM(c.mst_stok_in - c.mst_stok_out) AS Stok
      FROM tmasterstok_barcode c
      LEFT JOIN tbahan b ON b.Bhn_kode = LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7)
      LEFT JOIN tbahan_warna w ON w.bw_kode = MID(b.Bhn_kode, 3, 3) AND LEFT(b.Bhn_kode, 2) <> 'SB'
      LEFT JOIN tbahan_gramasi g ON g.bg_kode = MID(b.Bhn_kode, 6, 2) AND LEFT(b.Bhn_kode, 2) <> 'SB'
      LEFT JOIN tbahan_setting s ON s.bs_kode = RIGHT(b.Bhn_kode, 2) AND LEFT(b.Bhn_kode, 2) <> 'SB'
      WHERE c.mst_aktif = 'Y' 
        AND c.mst_tanggal <= ?
        AND (? = '' OR ${JENIS_SQL} = ?)
      GROUP BY LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7)
    ) X
    LEFT JOIN (
      -- SO belum realisasi: sisa Permintaan Bahan yang belum direalisasi
      -- (lihat sqlPermintaanKurang), dijumlah per kode bahan.
      SELECT k.Kode AS KodeBahan, SUM(k.Kurang) AS SoBelumRealisasi
      FROM (${sqlPermintaanKurang()}) k
      GROUP BY k.Kode
    ) so ON so.KodeBahan = X.Kode
    LEFT JOIN (
      -- PO yang belum ada BPB (masih open), per kode bahan.
      -- Per baris tpo_dtl: sisa = Qty PO - total Qty BPB (tbpb_dtl2) atas
      -- PO+nourut itu. GREATEST(...,0) supaya over-receive satu baris tidak
      -- menutup sisa baris lain. PO DICLOSE (po_close=9, batal) dikeluarkan.
      -- Hanya PO bertanggal >= DATA_MULAI.
      SELECT po.pod_bhn_kode AS KodeBahan,
        SUM(GREATEST(po.pod_jumlah - IFNULL(bpb.TotalTerima, 0), 0)) AS PoBelumBpb
      FROM tpo_dtl po
      INNER JOIN tpo_hdr ph ON ph.po_nomor = po.pod_po_nomor
      LEFT JOIN (
        SELECT bpbd2_po_nomor, bpbd2_nourut, SUM(bpbd2_jumlah) AS TotalTerima
        FROM tbpb_dtl2
        GROUP BY bpbd2_po_nomor, bpbd2_nourut
      ) bpb ON bpb.bpbd2_po_nomor = po.pod_po_nomor AND bpb.bpbd2_nourut = po.pod_nourut
      WHERE ph.po_close <> 9
        AND ph.po_tanggal >= ?
      GROUP BY po.pod_bhn_kode
    ) po ON po.KodeBahan = X.Kode
    LEFT JOIN (
      -- Jumlah roll: banyaknya barcode yang stoknya tidak nol per tanggal laporan,
      -- per kode bahan (sama dengan baris di rincian barcode tanpa stok kosong).
      SELECT t.Kode AS KodeBahan, COUNT(*) AS JumlahRoll
      FROM (
        SELECT LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7) AS Kode
        FROM tmasterstok_barcode c
        WHERE c.mst_aktif = 'Y' AND c.mst_tanggal <= ?
        GROUP BY c.mst_brg_kode
        HAVING SUM(c.mst_stok_in - c.mst_stok_out) <> 0
      ) t
      GROUP BY t.Kode
    ) rl ON rl.KodeBahan = X.Kode
  `;
  if (!isTampilkanKosong) {
    sql += ` WHERE X.Stok > 0 OR X.Stok < -0.1 `;
  }
  sql += ` ORDER BY X.Nama ASC `;
  const [rows] = await db.query(sql, [
    dEnd,
    jenisBahan,
    jenisBahan,
    DATA_MULAI,
    DATA_MULAI,
    dEnd,
  ]);
  return rows;
};

// --- 2. GET BROWSE DETAIL (Rincian Barcode per Bahan) ---
const ambilBarcodeDetail = async (kodeList, query) => {
  const { endDate, janganTampilkanKosongDetail } = query;
  const dEnd = endDate || new Date().toISOString().substring(0, 10);

  // Query string mengirim "true" (string), body JSON mengirim true (boolean)
  const isJanganTampilkanKosong =
    janganTampilkanKosongDetail === true ||
    janganTampilkanKosongDetail === "true";

  let sql = `
    SELECT 
      x.Kode,
      x.Barcode,
      IFNULL((
        SELECT DATE_FORMAT(a.mst_tanggal, "%d-%m-%Y") 
        FROM tmasterstok_barcode a 
        WHERE a.mst_aktif="Y" AND a.mst_brg_kode=x.Barcode AND a.mst_stok_in <> 0
        ORDER BY a.mst_tanggal ASC LIMIT 1
      ), "") AS Firts_In,
      
      x.masuk AS 'IN',
      
      IFNULL((
        SELECT DATE_FORMAT(a.mst_tanggal, "%d-%m-%Y") 
        FROM tmasterstok_barcode a 
        WHERE a.mst_aktif="Y" AND a.mst_brg_kode=x.Barcode AND a.mst_stok_out <> 0
        ORDER BY a.mst_tanggal DESC LIMIT 1
      ), "") AS Last_Out,
      
      x.keluar AS 'OUT',
      x.stk AS Stok,
      IF(x.stk < 3, 'REGULER', 'ECER') AS Kategori,
      
      IFNULL((
        SELECT IF(p.bpb_po_Nomor <> "", p.bpb_po_Nomor,
                  IF(h.bar_po_manual <> "", h.bar_po_manual,
                     DATE_FORMAT(COALESCE(h.bar_tgl_datang, p.bpb_tanggal), "%d-%m-%Y")))
        FROM tbahan_barcode_dtl d
        LEFT JOIN tbahan_barcode_hdr h ON h.bar_nomor = d.bard_nomor
        LEFT JOIN tbpb_hdr p ON p.bpb_Nomor = h.bar_bpb
        WHERE d.bard_barcode = x.Barcode LIMIT 1
      ), "") AS NomorPO,

      IFNULL((
        SELECT pm.promin_spk_nomor
        FROM tproduksiminta_dtl2 pd2
        INNER JOIN tproduksiminta_hdr pm ON pm.promin_nomor = pd2.promind2_promin_nomor
        WHERE pd2.promind2_barcode = x.Barcode AND pm.promin_spk_nomor <> ""
        ORDER BY pm.promin_tanggal DESC
        LIMIT 1
      ), "") AS NomorSpk,
      
      (SELECT d.bard_ket FROM tbahan_barcode_dtl d WHERE d.bard_barcode = x.Barcode LIMIT 1) AS Keterangan
      
    FROM (
      SELECT 
        LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7) AS Kode, 
        c.mst_brg_kode AS Barcode,
        SUM(c.mst_stok_in) AS masuk, 
        SUM(c.mst_stok_out) AS keluar, 
        SUM(c.mst_stok_in - c.mst_stok_out) AS stk
      FROM tmasterstok_barcode c
      WHERE c.mst_aktif = 'Y' 
        AND c.mst_tanggal <= ?
        AND LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7) IN (?)
      GROUP BY c.mst_brg_kode
    ) x
  `;

  if (isJanganTampilkanKosong) {
    sql += ` WHERE x.stk <> 0 `;
  }

  sql += ` ORDER BY x.Kode, x.Barcode ASC `;

  const [rows] = await db.query(sql, [dEnd, kodeList]);
  return rows;
};

const getBrowseDetail = async (kode, query, user) => {
  await pastikanKodeBoleh(user, [kode]);
  return ambilBarcodeDetail([kode], query);
};

// --- 3. GET LIST BARCODE UNTUK UPDATE KETERANGAN (Stok <> 0) ---
const getKeteranganList = async (kode, user) => {
  await pastikanKodeBoleh(user, [kode]);
  const sql = `
    SELECT x.Barcode, x.Stok, IFNULL(d.bard_ket, "") AS Keterangan
    FROM (
      SELECT c.mst_brg_kode AS Barcode, SUM(c.mst_stok_in - c.mst_stok_out) AS Stok
      FROM tmasterstok_barcode c
      WHERE c.mst_aktif = "Y" 
        AND LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7) = ?
      GROUP BY c.mst_brg_kode
    ) x
    LEFT JOIN tbahan_barcode_dtl d ON d.bard_barcode = x.Barcode
    WHERE x.Stok <> 0
  `;
  const [rows] = await db.query(sql, [kode]);
  return rows;
};

// --- 4. BATCH UPDATE KETERANGAN BARCODE ---
const updateKeteranganList = async (items, user) => {
  // Kode bahan = barcode tanpa 7 karakter terakhir
  await pastikanKodeBoleh(
    user,
    (Array.isArray(items) ? items : []).map((i) =>
      String(i?.Barcode || "").slice(0, -7),
    ),
  );
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    for (const item of items) {
      if (item.Barcode) {
        await conn.query(
          `UPDATE tbahan_barcode_dtl SET bard_ket = ? WHERE bard_barcode = ?`,
          [item.Keterangan || "", item.Barcode],
        );
      }
    }
    await conn.commit();
    return true;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// --- 5. DETAIL SO BELUM REALISASI PER BAHAN ---
// SO diambil dari SPK Permintaan Bahan (tspk.spk_so_ref). Permintaan yang SPK-nya
// tidak punya SO (memo/MAP) tetap ikut dengan NomorSo kosong.
const ambilSoDetail = async (kodeList) => {
  const sql = `
    SELECT k.Kode, k.NomorMinta,
      DATE_FORMAT(k.Tanggal, '%d-%m-%Y') AS TglMinta,
      k.Spk,
      IFNULL(sp.spk_so_ref, '') AS NomorSo,
      IFNULL(sp.spk_nama, mm.mspk_nama) AS NamaSpk,
      k.Minta, k.Realisasi, k.Kurang
    FROM (${sqlPermintaanKurang(true)}) k
    LEFT JOIN tspk sp ON sp.spk_nomor = k.Spk
    LEFT JOIN tmemospk mm ON mm.mspk_nomor = k.Spk
    WHERE k.Kurang > 0
    ORDER BY k.Kode, k.Tanggal, k.NomorMinta
  `;
  const [rows] = await db.query(sql, [DATA_MULAI, kodeList]);
  return rows;
};

// Nama export dipertahankan supaya controller, route, dan service frontend tidak berubah
const getMkbBelumRealisasiDetail = async (kode, user) => {
  await pastikanKodeBoleh(user, [kode]);
  return ambilSoDetail([kode]);
};

// --- 6. EXPORT DETAIL: rincian barcode + MKB untuk banyak bahan sekaligus ---
const CHUNK_KODE = 200;

const getExportDetail = async (kodeList, query, user) => {
  const kodes = [
    ...new Set(
      (Array.isArray(kodeList) ? kodeList : [])
        .map((k) => String(k ?? "").trim())
        .filter(Boolean),
    ),
  ];
  await pastikanKodeBoleh(user, kodes);
  let barcode = [];
  let so = [];
  for (let i = 0; i < kodes.length; i += CHUNK_KODE) {
    const bagian = kodes.slice(i, i + CHUNK_KODE);
    barcode = barcode.concat(await ambilBarcodeDetail(bagian, query));
    so = so.concat(await ambilSoDetail(bagian));
  }
  return { barcode, so };
};

module.exports = {
  getBrowse,
  getBrowseDetail,
  getKeteranganList,
  updateKeteranganList,
  getMkbBelumRealisasiDetail,
  getExportDetail,
};
