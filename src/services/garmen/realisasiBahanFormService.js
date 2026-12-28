const db = require("../../config/database");
const tutupBukuService = require("../../services/tutupBukuService");
const { hitungStatusMinta } = require("./realisasiBahanService");

// Permintaan cabang spanduk: gudang bahan tetap WH006, tanpa gudang produksi
const CABANG_SPANDUK = ["P02"];
const GUDANG_BAHAN_SPANDUK = "WH006";
const adalahSpanduk = (cab) =>
  CABANG_SPANDUK.includes(
    String(cab || "")
      .trim()
      .toUpperCase(),
  );

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const normCab = (cab) =>
  String(cab || "")
    .trim()
    .toUpperCase();
// Tata cara (Spanduk/Garmen) dan gudang bahan mengikuti "Minta Ke".
// Dokumen sebelum kolom min_mintake ada: Minta Ke = cabang peminta.
const mintaKeDari = (h) => normCab(h?.min_mintake) || normCab(h?.min_cab);

// Gudang produksi tujuan mengikuti cabang PEMINTA (bukan cabang gudang bahan).
// P02 dicari di master (tgudangproduksi.gdgp_cab); cabang lain di luar daftar
// tetap GP001 seperti sebelumnya.
const GUDANG_PRODUKSI_PEMINTA = { P01: "GP015", P04: "GP001", P05: "WH-16" };

const namaGudangProduksi = async (q, kode) => {
  const [[gp]] = await q.query(
    `SELECT gdgp_nama AS nama FROM tgudangproduksi WHERE gdgp_kode = ?`,
    [kode],
  );
  if (gp?.nama) return gp.nama;
  const [[g]] = await q.query(
    `SELECT TRIM(gdg_nama) AS nama FROM tgudang WHERE gdg_kode = ?`,
    [kode],
  );
  return g?.nama || "";
};

const ambilGudangProduksi = async (q, cabPeminta) => {
  const cab = normCab(cabPeminta);
  if (cab === "P02") return ambilGudangProduksiSpanduk(q, cab);
  const kode = GUDANG_PRODUKSI_PEMINTA[cab] || "GP001";
  return { kode, nama: await namaGudangProduksi(q, kode) };
};

/** Gudang produksi cabang spanduk (tgudangproduksi.gdgp_cab): harus tepat satu yang aktif. */
const ambilGudangProduksiSpanduk = async (q, cab) => {
  const [rows] = await q.query(
    `SELECT gdgp_kode AS kode, gdgp_nama AS nama
     FROM tgudangproduksi WHERE gdgp_cab = ? AND gdgp_aktif = 0`,
    [
      String(cab || "")
        .trim()
        .toUpperCase(),
    ],
  );
  if (rows.length !== 1) {
    throw new Error(
      rows.length === 0
        ? `Gudang produksi cabang ${cab} belum ada di master (tgudangproduksi).`
        : `Gudang produksi aktif cabang ${cab} lebih dari satu, tidak bisa dipilih otomatis.`,
    );
  }
  return rows[0];
};

// ── Realisasi Spanduk untuk peminta P05 (MMT): bahan masuk dulu ke gudang
// utama MMT (WH-16), bukan ke gudang produksi. Setelah itu roll dipakai
// lewat transaksi /mmt/ yang sudah ada (mutasi gudang, permintaan produksi).
const GUDANG_UTAMA_MMT = "WH-16";

const adalahPemintaMmt = (cab) => normCab(cab) === "P05";

/** Gudang tujuan format Spanduk baru: P05 -> WH-16, selain itu seperti biasa. */
const ambilGudangTujuanSpanduk = async (q, cabPeminta) => {
  if (adalahPemintaMmt(cabPeminta)) {
    return {
      kode: GUDANG_UTAMA_MMT,
      nama: await namaGudangProduksi(q, GUDANG_UTAMA_MMT),
    };
  }
  return ambilGudangProduksi(q, cabPeminta);
};

/** Hapus catatan stok masuk MMT milik realisasi ini (untuk edit dan hapus). */
const batalkanMasukMmt = async (conn, nomor) => {
  const [rows] = await conn.query(
    `SELECT m.mst_barcode, m.mst_gdg_kode
     FROM tmasterstok_mmt m
     WHERE m.mst_noreferensi = ? AND m.mst_stok_in > 0`,
    [nomor],
  );
  for (const r of rows) {
    // Roll yang sudah dipakai/dipindah transaksi MMT lain tidak boleh ditarik lagi
    const [[pakai]] = await conn.query(
      `SELECT COUNT(*) AS n FROM tmasterstok_mmt
       WHERE mst_barcode = ? AND mst_noreferensi <> ? AND mst_stok_out > 0`,
      [r.mst_barcode, nomor],
    );
    if (Number(pakai.n) > 0) {
      throw new Error(
        `Barcode ${r.mst_barcode} sudah dipakai transaksi MMT lain, realisasi tidak bisa diubah/dihapus.`,
      );
    }
  }
  await conn.query(`DELETE FROM tmasterstok_mmt WHERE mst_noreferensi = ?`, [
    nomor,
  ]);
};

const lebarKeMeter = (v) => {
  const n = Number(v) || 0;
  return n > 10 ? n / 100 : n;
};

/** Samakan master bahan spanduk (tbahan, kode SB) ke master MMT (tbarang_mmt). */
const sinkronMasterMmt = async (conn, kodeList) => {
  for (const kode of kodeList) {
    const [[b]] = await conn.query(
      `SELECT Bhn_Name AS nama, Bhn_satuan AS satuan,
              IFNULL(bhn_panjang, 0) AS panjang, IFNULL(bhn_lebar, 0) AS lebar
       FROM tbahan WHERE Bhn_kode = ?`,
      [kode],
    );
    if (!b) throw new Error(`Bahan ${kode} tidak ada di master bahan.`);
    await conn.query(
      `INSERT INTO tbarang_mmt (
         brg_kode, brg_nama, brg_satuan, brg_panjang, brg_lebar,
         brg_stok, brg_ktg_kode, brg_gdg_default, brg_sup_kode,
         brg_hrgjual, brg_hrgbeli, brg_isaktif, brg_isstok, brg_isexpired,
         date_create, user_create, brg_status, brg_jenis, brg_divisi
       ) VALUES (?, ?, ?, ?, ?, 0, '', ?, '', 0, 0, 1, 1, 0, NOW(), 'SYSTEM', 0, 0, 5)
       ON DUPLICATE KEY UPDATE brg_nama = VALUES(brg_nama)`,
      [
        kode,
        b.nama,
        b.satuan,
        b.panjang,
        lebarKeMeter(b.lebar),
        GUDANG_UTAMA_MMT,
      ],
    );
  }
};

/**
 * Catat tiap roll yang direalisasikan sebagai stok MASUK di WH-16.
 * 1 barcode = 1 roll (stok_in 1); panjang = jumlah realisasi (satuan spanduk),
 * lebar dari master MMT (sudah disinkron dari master spanduk).
 */
const catatMasukMmt = async (conn, nomor, tanggal) => {
  const [rolls] = await conn.query(
    `SELECT promind2_barcode AS barcode, promind2_bhn_kode AS kode,
            promind2_jumlah AS panjang
     FROM tproduksiminta_dtl2 WHERE promind2_promin_nomor = ?`,
    [nomor],
  );
  await sinkronMasterMmt(conn, [...new Set(rolls.map((r) => r.kode))]);

  for (const r of rolls) {
    const [[m]] = await conn.query(
      `SELECT IFNULL(brg_lebar, 0) AS lebar, IFNULL(brg_satuan_harga, '') AS satuan_harga
       FROM tbarang_mmt WHERE brg_kode = ?`,
      [r.kode],
    );
    await conn.query(
      `INSERT INTO tmasterstok_mmt
        (mst_gdg_kode, mst_noreferensi, mst_brg_kode, mst_barcode, mst_tanggal,
         mst_stok_in, mst_stok_out, mst_panjang, mst_lebar, mst_spk_nomor,
         mst_hargabeli, mst_satuan_harga)
       VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, '', 0, ?)`,
      [
        GUDANG_UTAMA_MMT,
        nomor,
        r.kode,
        r.barcode,
        tanggal,
        r.panjang,
        m?.lebar || 0,
        m?.satuan_harga || "",
      ],
    );
  }
};

/**
 * Permintaan Spanduk FORMAT BARU: header = bahan (min_bhn_kode terisi),
 * detail = SPK/MAP (mind_spk_nomor). Satu Realisasi melayani banyak SPK;
 * jatah tiap SPK/MAP disimpan di tproduksiminta_dtl3.
 * kecualiRealisasi: realisasi yang diabaikan dari "sudah" (saat edit).
 * alokasiIni: Map spk -> jumlah milik realisasi yang sedang dibuka.
 */
const ambilPemenuhanBaru = async (
  q,
  nomorMinta,
  kecualiRealisasi = "",
  alokasiIni = new Map(),
) => {
  const [mintaRows] = await q.query(
    `SELECT d.mind_spk_nomor AS spk,
            SUM(d.mind_jumlah) AS minta,
            MAX(IFNULL(s.spk_nama, m.mspk_nama)) AS nama,
            MAX(IFNULL(s.spk_jumlah, m.mspk_jumlah)) AS jumlah_spk
     FROM tmintabahan_dtl d
     LEFT JOIN tspk s ON s.spk_nomor = d.mind_spk_nomor
     LEFT JOIN tmemospk m ON m.mspk_nomor = d.mind_spk_nomor
     WHERE d.mind_nomor = ? AND IFNULL(d.mind_spk_nomor, '') <> ''
     GROUP BY d.mind_spk_nomor
     ORDER BY d.mind_spk_nomor`,
    [nomorMinta],
  );
  const [sudahRows] = await q.query(
    `SELECT a.promind3_spk_nomor AS spk, SUM(a.promind3_jumlah) AS jml
     FROM tproduksiminta_dtl3 a
     INNER JOIN tproduksiminta_hdr h ON h.promin_nomor = a.promind3_promin_nomor
     WHERE h.promin_minta = ? AND h.promin_aktif = 'Y' AND h.promin_nomor <> ?
     GROUP BY a.promind3_spk_nomor`,
    [nomorMinta, kecualiRealisasi],
  );
  const sudahPerSpk = new Map(
    sudahRows.map((r) => [r.spk, Number(r.jml) || 0]),
  );
  return mintaRows.map((r) => {
    const minta = round2(r.minta);
    const sudah = round2(sudahPerSpk.get(r.spk) || 0);
    return {
      spk: r.spk,
      namaSpk: r.nama || "",
      jumlahSpk: Number(r.jumlah_spk) || 0,
      minta,
      sudah,
      sisa: round2(Math.max(minta - sudah, 0)),
      alokasi: round2(alokasiIni.get(r.spk) || 0),
    };
  });
};

/** Info bahan header Permintaan format baru (kode, nama, konstruksi, panjang, lebar, stok). */
const ambilBahanBaru = async (q, kode) => {
  const [[b]] = await q.query(
    `SELECT t.Bhn_kode AS kode, t.Bhn_Name AS nama, t.Bhn_satuan AS satuan,
            t.bhn_konstruksi AS konstruksi, t.bhn_panjang AS panjang, t.bhn_lebar AS lebar,
            IFNULL((SELECT SUM(mst_stok_in - mst_stok_out) FROM tmasterstok_bahan
                    WHERE mst_aktif = 'Y' AND mst_brg_kode = t.Bhn_kode), 0) AS stok
     FROM tbahan t WHERE t.Bhn_kode = ?`,
    [kode],
  );
  return b
    ? { ...b, stok: Number(b.stok) || 0 }
    : {
        kode,
        nama: "",
        satuan: "",
        konstruksi: "",
        panjang: null,
        lebar: null,
        stok: 0,
      };
};

/**
 * Validasi + susun payload Realisasi Permintaan format baru.
 * - satu bahan per dokumen: barcode bahan lain ditolak
 * - jatah per SPK/MAP tidak boleh melebihi sisa permintaannya
 * - total jatah harus sama dengan total barcode yang discan
 * Mengubah payload (spk/mkb kosong, detail 1 baris) dan mengembalikan daftar alokasi.
 */
const siapkanFormatBaru = async (conn, payload, kodeBahan, nomorSendiri) => {
  const kode = String(kodeBahan).trim();
  // Kunci Permintaan: dua Realisasi bersamaan tidak boleh sama-sama lolos cek sisa
  await conn.query(
    `SELECT min_nomor FROM tmintabahan_hdr WHERE min_nomor = ? FOR UPDATE`,
    [payload.noMinta],
  );

  const barcodes = (payload.barcodes || []).filter((b) => b.barcode && b.kode);
  if (barcodes.length === 0) throw new Error("Scan minimal satu barcode roll.");
  const sudahDiscan = new Set();
  let total = 0;
  for (const b of barcodes) {
    if (String(b.kode) !== kode) {
      throw new Error(
        `Barcode ${b.barcode} bukan bahan Permintaan (${kode}). Bahan lain diproses lewat Permintaan Bahan tambahan / ganti BS.`,
      );
    }
    if (sudahDiscan.has(b.barcode)) {
      throw new Error(`Barcode ${b.barcode} discan lebih dari satu kali.`);
    }
    sudahDiscan.add(b.barcode);
    b.jumlah = round2(b.jumlah);
    if (!(b.jumlah > 0)) {
      throw new Error(`Jumlah barcode ${b.barcode} harus lebih dari 0.`);
    }
    total += b.jumlah;
  }
  total = round2(total);

  const pemenuhan = await ambilPemenuhanBaru(
    conn,
    payload.noMinta,
    nomorSendiri,
  );
  const peta = new Map(pemenuhan.map((p) => [p.spk, p]));
  const perSpk = new Map();
  for (const a of payload.alokasi || []) {
    const jml = round2(a.jumlah);
    if (!(jml > 0)) continue;
    if (!peta.has(a.spk)) {
      throw new Error(`${a.spk} tidak ada di Permintaan ${payload.noMinta}.`);
    }
    perSpk.set(a.spk, round2((perSpk.get(a.spk) || 0) + jml));
  }
  let totalAlokasi = 0;
  const alokasi = [];
  for (const [spk, jumlah] of perSpk) {
    const p = peta.get(spk);
    if (jumlah > p.sisa) {
      throw new Error(
        `${spk}: jumlah ${jumlah} melebihi sisa permintaan ${p.sisa}. Kelebihan diproses lewat Permintaan Bahan tambahan / ganti BS.`,
      );
    }
    totalAlokasi += jumlah;
    alokasi.push({ spk, jumlah });
  }
  totalAlokasi = round2(totalAlokasi);
  if (Math.abs(totalAlokasi - total) > 0.01) {
    throw new Error(
      `Total pemenuhan SPK/MAP (${totalAlokasi}) harus sama dengan total barcode yang discan (${total}).`,
    );
  }

  const [[bhn]] = await conn.query(
    `SELECT Bhn_Name FROM tbahan WHERE Bhn_kode = ?`,
    [kode],
  );
  const awal = (payload.details || [])[0] || {};
  payload.spk = "";
  payload.mkb = "";
  payload.jumlah = total;
  payload.barcodes = barcodes;
  payload.details = [
    {
      kode,
      kodem: kode,
      nama: bhn?.Bhn_Name || kode,
      minta: 0,
      sudah: 0,
      netto: total,
      gross: total,
      kdsup: awal.kdsup || "",
      ket: awal.ket || "",
      relaxpic: awal.relaxpic || "",
      relaxtgl: awal.relaxtgl || null,
    },
  ];
  return alokasi;
};

/**
 * Info Permintaan Spanduk format baru untuk form Realisasi:
 * info bahan di header + tabel pemenuhan per SPK/MAP.
 */
const getPermintaanInfoBaru = async (nomorMinta, currentRealisasi = "") => {
  const [[h]] = await db.query(
    `SELECT min_nomor, min_tanggal, min_cab, IFNULL(min_divisi, '') AS min_divisi,
            IFNULL(min_ket, '') AS min_ket, min_apv, min_close, min_bhn_kode
     FROM tmintabahan_hdr WHERE min_nomor = ?`,
    [nomorMinta],
  );
  if (!h) throw new Error("No. Permintaan tidak ditemukan.");
  if (h.min_apv === "TOLAK")
    throw new Error("No. Permintaan tsb ditolak oleh Divisi Gudang.");
  if (Number(h.min_close) === 1 && !currentRealisasi) {
    throw new Error(
      "No. Permintaan tsb sudah CLOSE (realisasi sudah penuh). Tidak bisa direalisasikan lagi.",
    );
  }

  const bahan = await ambilBahanBaru(db, h.min_bhn_kode);
  const gdgProd = await ambilGudangTujuanSpanduk(db, h.min_cab);
  const [[gdg]] = await db.query(
    `SELECT gdg_nama FROM tgudang WHERE gdg_kode = ?`,
    [GUDANG_BAHAN_SPANDUK],
  );
  const pemenuhan = await ambilPemenuhanBaru(db, nomorMinta, currentRealisasi);
  const minta = round2(pemenuhan.reduce((s, r) => s + r.minta, 0));
  const sudah = round2(pemenuhan.reduce((s, r) => s + r.sudah, 0));

  return {
    header: {
      nomorMinta: h.min_nomor,
      tanggalMinta: h.min_tanggal,
      divisi: h.min_divisi,
      keteranganMinta: h.min_ket,
      spk: "",
      namaSpk: "",
      jumlahSpk: 0,
      gudangBahanKode: GUDANG_BAHAN_SPANDUK,
      gudangBahanNama: gdg?.gdg_nama || "",
      gudangProduksiKode: gdgProd.kode,
      gudangProduksiNama: gdgProd.nama,
      spanduk: true,
      formatBaru: true,
      bahan,
    },
    // Satu baris gabungan agar perhitungan netto di form tetap bisa dipakai
    details: [
      {
        kode: bahan.kode,
        kodem: bahan.kode,
        nama: bahan.nama,
        namam: bahan.nama,
        satuan: bahan.satuan,
        satuanm: bahan.satuan,
        setting: "",
        stk: bahan.stok,
        minta,
        sudah,
        kurang: round2(Math.max(minta - sudah, 0)),
        netto: 0,
        gross: 0,
        ket: "",
        kdsup: "",
        nmsup: "",
        relaxtgl: "",
        relaxpic: "",
        roll: 0,
      },
    ],
    pemenuhan,
  };
};

/**
 * Generate Nomor Otomatis (Format: PROG/00001/YYYY)
 */
const generateNomor = async (tahun, conn) => {
  const prefix = "PROG/";
  const suffix = `/${tahun}`;

  // Mencari nilai max dari 5 digit tengah
  const query = `
    SELECT IFNULL(MAX(CAST(SUBSTRING(promin_nomor, 6, 5) AS UNSIGNED)), 0) AS max_num 
    FROM tproduksiminta_hdr 
    WHERE LEFT(promin_nomor, 5) = ? AND RIGHT(promin_nomor, 4) = ?
  `;
  const [rows] = await conn.query(query, [prefix, tahun]);
  const nextNum = parseInt(rows[0].max_num, 10) + 1;

  return `${prefix}${String(nextNum).padStart(5, "0")}${suffix}`;
};

/**
 * Mengambil Akumulasi "Sudah Diminta" (meniru fungsi getsudah di Delphi)
 */
const getSudah = async (nomorMinta, kodeBahan, currentNomorRealisasi = "") => {
  const query = `
    SELECT IFNULL(SUM(d.promind_Jumlah), 0) AS jml
    FROM tproduksiminta_hdr h
    INNER JOIN tproduksiminta_dtl d ON d.promind_promin_nomor = h.promin_nomor
    WHERE h.promin_minta = ? AND d.promind_kodem = ? AND h.promin_nomor <> ?
  `;
  const [rows] = await db.query(query, [
    nomorMinta,
    kodeBahan,
    currentNomorRealisasi,
  ]);
  return rows[0].jml || 0;
};

/**
 * Load Data Permintaan saat User memilih No. Permintaan (Minta)
 */
const getPermintaanInfo = async (nomorMinta, currentRealisasi = "", user) => {
  // Mode ditentukan cabang Permintaan (dari database), bukan cabang user
  const [[cabRow]] = await db.query(
    `SELECT min_cab, min_mintake, IFNULL(min_bhn_kode, '') AS min_bhn_kode
     FROM tmintabahan_hdr WHERE min_nomor = ?`,
    [nomorMinta],
  );
  if (!cabRow) throw new Error("No. Permintaan tidak ditemukan.");
  const spanduk = adalahSpanduk(mintaKeDari(cabRow));
  // Permintaan Spanduk format baru (header = bahan, detail = SPK/MAP)
  if (spanduk && String(cabRow.min_bhn_kode).trim() !== "") {
    return getPermintaanInfoBaru(nomorMinta, currentRealisasi);
  }

  // Gudang bahan: spanduk selalu WH006, selain itu dari session user (login)
  const kodeGudangBahanUser = spanduk
    ? GUDANG_BAHAN_SPANDUK
    : user.gudang.bahan.kode; // Contoh: 'GB001'

  // Gudang produksi tujuan mengikuti cabang peminta (spanduk lama: tanpa gudang produksi)
  const gdgProdMinta = spanduk
    ? { kode: "", nama: "" }
    : await ambilGudangProduksi(db, cabRow.min_cab);

  const query = `
    SELECT 
      h.min_nomor, h.min_tanggal, h.min_cab, h.min_spk_nomor, h.min_apv, h.min_close,
      -- 1. Gudang Bahan Baku (Sesuai parameter dari session user)
      ? AS kode_gdg_bahan, 
      (SELECT gdg_nama FROM tgudang WHERE gdg_kode = ?) AS nama_gdg_bahan,
      (SELECT mkb_nomor FROM tmkb_hdr WHERE mkb_spk_nomor = h.min_spk_nomor LIMIT 1) AS mkb_nomor,

      -- 2. Gudang Produksi mengikuti cabang peminta (dihitung di atas)
      ? AS kode_gdg_prod,
      ? AS nama_gdg_prod,

      IFNULL(s.spk_nama, m.mspk_nama) AS namaspk,
      IFNULL(s.spk_jumlah, m.mspk_jumlah) AS jumlahspk,
      d.mind_bhn_kode, d.mind_jumlah, b.Bhn_Name, b.Bhn_satuan,
      IFNULL(st.bs_nama, '') AS setting,
      IFNULL((SELECT SUM(mst_stok_in - mst_stok_out) FROM tmasterstok_bahan WHERE mst_aktif="Y" AND mst_brg_kode=b.Bhn_kode), 0) AS stok
    FROM tmintabahan_hdr h
    INNER JOIN tmintabahan_dtl d ON d.mind_nomor = h.min_nomor
    LEFT JOIN tbahan b ON b.Bhn_kode = d.mind_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.mind_bhn_kode, 8, 2) AND LEFT(d.mind_bhn_kode, 2) <> 'SB'
    LEFT JOIN tspk s ON s.spk_nomor = h.min_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.min_spk_nomor
    WHERE h.min_nomor = ?
  `;

  // Masukkan kodeGudangBahanUser ke dalam query parameter
  const [rows] = await db.query(query, [
    kodeGudangBahanUser,
    kodeGudangBahanUser,
    gdgProdMinta.kode,
    gdgProdMinta.nama,
    nomorMinta,
  ]);
  if (rows.length === 0) throw new Error("No. Permintaan tidak ditemukan.");

  const header = rows[0];

  // VALIDASI APPROVAL GUDANG
  const PERLU_APV_GUDANG = ["GANTI BS", "GANTI HILANG", "TAMBAHAN"];
  const perluApv = PERLU_APV_GUDANG.includes(
    String(header.min_ket || "")
      .trim()
      .toUpperCase(),
  );

  if (perluApv && header.min_apv === "N")
    throw new Error("No. Permintaan tsb belum di Approve oleh Divisi Gudang.");
  if (header.min_apv === "TOLAK")
    throw new Error("No. Permintaan tsb ditolak oleh Divisi Gudang.");
  // ⬅ BARU: cegah realisasi baru kalau permintaan sudah CLOSE (realisasi
  // penuh). min_close=2 (ONPROSES/sebagian) TETAP diizinkan lanjut —
  // itu justru alur normal realisasi bertahap.
  if (Number(header.min_close) === 1 && !currentRealisasi) {
    throw new Error(
      "No. Permintaan tsb sudah CLOSE (realisasi sudah penuh). Tidak bisa direalisasikan lagi.",
    );
  }

  const resultDetails = [];
  for (const row of rows) {
    const sudah = await getSudah(
      nomorMinta,
      row.mind_bhn_kode,
      currentRealisasi,
    );
    const minta = parseFloat(row.mind_jumlah) || 0;

    resultDetails.push({
      kode: row.mind_bhn_kode,
      kodem: row.mind_bhn_kode,
      nama: row.Bhn_Name,
      namam: row.Bhn_Name,
      satuan: row.Bhn_satuan,
      satuanm: row.Bhn_satuan,
      setting: row.setting,
      stk: parseFloat(row.stok) || 0,
      minta: minta,
      sudah: sudah,
      kurang: minta - sudah,
      netto: 0,
      gross: 0,
      ket: "",
      kdsup: "",
      nmsup: "",
      relaxtgl: "",
      relaxpic: "",
      roll: 0,
    });
  }

  return {
    header: {
      nomorMinta: header.min_nomor,
      tanggalMinta: header.min_tanggal,
      spk: header.min_spk_nomor,
      namaSpk: header.namaspk,
      jumlahSpk: header.jumlahspk,
      // Mapping Field yang sudah disesuaikan
      gudangBahanKode: header.kode_gdg_bahan,
      gudangBahanNama: header.nama_gdg_bahan,
      gudangProduksiKode: spanduk ? "" : header.kode_gdg_prod,
      gudangProduksiNama: spanduk ? "" : header.nama_gdg_prod,
      spanduk,
    },
    details: resultDetails,
  };
};

/**
 * Mendapatkan Info Barcode Bahan (Tabel 1) beserta info Supplier
 */
const getBarcodeInfo = async (barcode) => {
  const query = `
    SELECT 
      a.bard_barcode, a.bard_kode, b.Bhn_Name, b.Bhn_satuan,
      IFNULL(st.bs_nama, '') AS setting,
      IFNULL((SELECT SUM(m.mst_stok_in - m.mst_stok_out) FROM tmasterstok_barcode m WHERE m.mst_aktif="Y" AND m.mst_brg_kode=a.bard_barcode), 0) AS stok,
      -- LOGIKA GETSUPPLIER: Melacak Supplier dari BPB
      IFNULL(COALESCE(NULLIF(bpb.bpb_sup_kode, ''), NULLIF(h.bar_sup_kode, '')), "") AS kode_supplier,
      IFNULL(sup.sup_nama, "") AS nama_supplier
    FROM tbahan_barcode_dtl a
    INNER JOIN tbahan b ON b.Bhn_kode = a.bard_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(a.bard_kode, 8, 2) AND LEFT(a.bard_kode, 2) <> 'SB'
    LEFT JOIN tbahan_barcode_hdr h ON h.bar_nomor = a.bard_nomor
    LEFT JOIN tbpb_hdr bpb ON bpb.bpb_Nomor = h.bar_bpb
    LEFT JOIN tsupplier sup ON sup.sup_kode = COALESCE(NULLIF(bpb.bpb_sup_kode, ''), NULLIF(h.bar_sup_kode, ''))
    WHERE a.bard_barcode = ?
  `;
  const [rows] = await db.query(query, [barcode]);

  if (rows.length === 0)
    throw new Error("Barcode tidak terdaftar di master bahan.");

  return {
    barcode: rows[0].bard_barcode,
    kode: rows[0].bard_kode,
    nama: rows[0].Bhn_Name,
    satuan: rows[0].Bhn_satuan,
    setting: rows[0].setting,
    stok: parseFloat(rows[0].stok),
    jumlah: parseFloat(rows[0].stok), // Default jumlah = stok full
    // Tambahan dari getsupplier
    kdsup: rows[0].kode_supplier,
    nmsup: rows[0].nama_supplier,
  };
};

/**
 * Load Data Edit Realisasi (loaddataall)
 */
const getDetailRealisasi = async (nomor) => {
  const qHdr = `
    SELECT h.*, 
      IFNULL(s.spk_nama, m.mspk_nama) AS namaspk,
      IFNULL(s.spk_jumlah, m.mspk_jumlah) AS jumlahspk,
      (SELECT pin_dipakai FROM tspk_pin5 WHERE pin_trs="REALISASI MINTA BAHAN" AND pin_nomor=h.promin_nomor ORDER BY pin_urut DESC LIMIT 1) AS pin_dipakai,
      (SELECT pin_acc FROM tspk_pin5 WHERE pin_trs="REALISASI MINTA BAHAN" AND pin_nomor=h.promin_nomor ORDER BY pin_urut DESC LIMIT 1) AS pin_acc
    FROM tproduksiminta_hdr h
    LEFT JOIN tspk s ON s.spk_nomor = h.promin_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.promin_spk_nomor
    WHERE h.promin_nomor = ?
  `;
  const [hdrRows] = await db.query(qHdr, [nomor]);
  if (hdrRows.length === 0) throw new Error("Nomor Realisasi tidak ditemukan");

  const qDtl = `
    SELECT d.*, b.Bhn_Name, b.Bhn_satuan, c.Bhn_Name AS namam, c.Bhn_satuan AS satuanm, p.sup_nama,
      IFNULL(st.bs_nama, '') AS setting,
      -- PERBAIKAN: Ditambah dengan promind_gross sesuai logika Delphi (Sisa stok dikembalikan seperti sebelum transaksi)
      (IFNULL((SELECT SUM(m.mst_stok_in - m.mst_stok_out) FROM tmasterstok_bahan m WHERE m.mst_aktif="Y" AND m.mst_brg_kode=b.bhn_kode), 0) + d.promind_gross) AS Stk,
      IFNULL((SELECT i.mind_jumlah FROM tmintabahan_hdr j INNER JOIN tmintabahan_dtl i ON i.mind_nomor=j.min_nomor WHERE j.min_nomor=h.promin_minta AND i.mind_bhn_kode=d.promind_kodem LIMIT 1), 0) AS minta
    FROM tproduksiminta_dtl d
    INNER JOIN tproduksiminta_hdr h ON h.promin_nomor = d.promind_promin_nomor
    LEFT JOIN tbahan b ON b.Bhn_kode = d.promind_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.promind_bhn_kode, 8, 2) AND LEFT(d.promind_bhn_kode, 2) <> 'SB'
    LEFT JOIN tbahan c ON c.Bhn_kode = d.promind_kodem
    LEFT JOIN tsupplier p ON p.sup_kode = d.promind_sup_kode
    WHERE d.promind_promin_nomor = ?
  `;
  const [dtlRows] = await db.query(qDtl, [nomor]);

  const qDtlBarcode = `
    SELECT d.*, b.Bhn_Name, b.Bhn_satuan,
      IFNULL(st.bs_nama, '') AS setting,
      IFNULL((SELECT SUM(m.mst_stok_in - m.mst_stok_out) FROM tmasterstok_barcode m WHERE m.mst_aktif="Y" AND m.mst_brg_kode=d.promind2_barcode AND m.mst_noreferensi <> d.promind2_promin_nomor), 0) AS stok
    FROM tproduksiminta_dtl2 d
    LEFT JOIN tbahan b ON b.Bhn_kode = d.promind2_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.promind2_bhn_kode, 8, 2) AND LEFT(d.promind2_bhn_kode, 2) <> 'SB'
    WHERE d.promind2_promin_nomor = ?
  `;
  const [barcodeRows] = await db.query(qDtlBarcode, [nomor]);

  const [[mintaHdr]] = await db.query(
    `SELECT min_cab, min_mintake, IFNULL(min_bhn_kode, '') AS min_bhn_kode,
            IFNULL(min_divisi, '') AS min_divisi
     FROM tmintabahan_hdr WHERE min_nomor = ?`,
    [hdrRows[0].promin_minta],
  );
  const [[gdgAsal]] = await db.query(
    `SELECT gdg_nama FROM tgudang WHERE gdg_kode = ?`,
    [hdrRows[0].promin_gdg_asal],
  );

  const spanduk = adalahSpanduk(mintaKeDari(mintaHdr));
  const kodeBahanBaru = String(mintaHdr?.min_bhn_kode || "").trim();
  if (spanduk && kodeBahanBaru !== "") {
    const [alokRows] = await db.query(
      `SELECT promind3_spk_nomor AS spk, promind3_jumlah AS jml
       FROM tproduksiminta_dtl3 WHERE promind3_promin_nomor = ?`,
      [nomor],
    );
    const alokasi = new Map(alokRows.map((r) => [r.spk, Number(r.jml) || 0]));
    const pemenuhan = await ambilPemenuhanBaru(
      db,
      hdrRows[0].promin_minta,
      nomor,
      alokasi,
    );
    const totalMinta = round2(pemenuhan.reduce((s, r) => s + r.minta, 0));
    const gdgpNama = await namaGudangProduksi(db, hdrRows[0].promin_gdgp_kode);
    return {
      header: {
        ...hdrRows[0],
        gdgp_nama: gdgpNama,
        gdg_asal_nama: gdgAsal?.gdg_nama || "",
        spanduk: true,
        formatBaru: true,
        divisi: mintaHdr.min_divisi,
        bahan: await ambilBahanBaru(db, kodeBahanBaru),
      },
      details: dtlRows.map((d) => ({ ...d, minta: totalMinta })),
      barcodes: barcodeRows,
      pemenuhan,
    };
  }

  return {
    header: {
      ...hdrRows[0],
      gdg_asal_nama: gdgAsal?.gdg_nama || "",
      spanduk,
    },
    details: dtlRows,
    barcodes: barcodeRows,
  };
};

/**
 * Menerapkan mutasi stok utk semua baris dtl & dtl2 milik 1 realisasi.
 * Dipanggil SEKALI saat realisasi pindah status pasif -> aktif (approval ACC=Y).
 * Meniru persis logic trigger after_insert (dtl) & dtl2_after_insert,
 * karena trigger itu cuma nyala saat event INSERT baris baru, bukan saat
 * header di-UPDATE belakangan.
 */
const applyStokKeluar = async (nomor, conn) => {
  const [[hdr]] = await conn.query(
    `SELECT promin_gdg_asal, promin_tanggal, promin_mkb, promin_spk_nomor, promin_minta
     FROM tproduksiminta_hdr WHERE promin_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw new Error("Header realisasi tidak ditemukan.");

  const [[minta]] = await conn.query(
    `SELECT min_cab, min_divisi FROM tmintabahan_hdr WHERE min_nomor = ?`,
    [hdr.promin_minta],
  );
  const acab = minta?.min_cab || "";
  const adiv = minta?.min_divisi || "";

  let atglmkb = null;
  if (hdr.promin_mkb) {
    const [[mkb]] = await conn.query(
      `SELECT MKB_TANGGAL AS tgl FROM tmkb_hdr WHERE MKB_NOMOR = ?`,
      [hdr.promin_mkb],
    );
    atglmkb = mkb?.tgl ? new Date(mkb.tgl) : null;
  }
  const batasMkb = new Date("2022-05-01");
  const batasCuting = new Date("2026-04-23");
  const tglRealisasi = new Date(hdr.promin_tanggal);

  // --- Mirror after_insert (dtl) utk tiap baris bahan yg sudah tersimpan ---
  const [dtlRows] = await conn.query(
    `SELECT promind_bhn_kode, promind_gross, promind_rs FROM tproduksiminta_dtl WHERE promind_promin_nomor = ?`,
    [nomor],
  );
  for (const d of dtlRows) {
    await conn.query(
      `INSERT INTO tmasterstok_bahan (mst_gdg_kode, mst_brg_kode, mst_stok_out, mst_noreferensi, mst_tanggal)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE mst_stok_out = mst_stok_out + VALUES(mst_stok_out)`,
      [
        hdr.promin_gdg_asal,
        d.promind_bhn_kode,
        d.promind_gross,
        nomor,
        hdr.promin_tanggal,
      ],
    );

    if (hdr.promin_mkb && atglmkb && atglmkb >= batasMkb) {
      await conn.query(
        `INSERT INTO tmasterstok_keepstok (mst_tanggal, mst_noreferensi, mst_spk, mst_brg_kode, mst_stok_out)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE mst_stok_out = mst_stok_out + VALUES(mst_stok_out)`,
        [
          hdr.promin_tanggal,
          nomor,
          hdr.promin_spk_nomor,
          d.promind_bhn_kode,
          d.promind_gross,
        ],
      );

      if (d.promind_rs && Number(d.promind_rs) !== 0) {
        await conn.query(
          `UPDATE tmasterstok_keepstok SET mst_minta = mst_minta + ?
           WHERE mst_noreferensi = ? AND mst_spk = ? AND mst_brg_kode = ?`,
          [
            d.promind_gross,
            hdr.promin_mkb,
            hdr.promin_spk_nomor,
            d.promind_bhn_kode,
          ],
        );
      }
    }

    if (adiv === "CUTING" && tglRealisasi >= batasCuting) {
      await conn.query(
        `INSERT INTO tmasterstok_cuting (mst_cab, mst_brg_kode, mst_stok_in, mst_noreferensi, mst_tanggal)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE mst_stok_in = mst_stok_in + VALUES(mst_stok_in)`,
        [acab, d.promind_bhn_kode, d.promind_gross, nomor, hdr.promin_tanggal],
      );
    }
  }

  // --- Mirror dtl2_after_insert utk tiap baris barcode yg sudah tersimpan ---
  const [dtl2Rows] = await conn.query(
    `SELECT promind2_barcode, promind2_jumlah FROM tproduksiminta_dtl2 WHERE promind2_promin_nomor = ?`,
    [nomor],
  );
  for (const b of dtl2Rows) {
    await conn.query(
      `INSERT INTO tmasterstok_barcode (mst_brg_kode, mst_stok_out, mst_noreferensi, mst_tanggal)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE mst_stok_out = VALUES(mst_stok_out)`,
      [b.promind2_barcode, b.promind2_jumlah, nomor, hdr.promin_tanggal],
    );
  }
};

/**
 * Simpan Data Realisasi (Create/Edit)
 */
const saveData = async (payload, user, isEdit = false) => {
  const conn = await db.getConnection();
  await conn.beginTransaction();

  try {
    let nomor = payload.nomor;
    const now = new Date();
    const dateModified =
      now.getFullYear() +
      "-" +
      String(now.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(now.getDate()).padStart(2, "0") +
      " " +
      String(now.getHours()).padStart(2, "0") +
      ":" +
      String(now.getMinutes()).padStart(2, "0") +
      ":" +
      String(now.getSeconds()).padStart(2, "0");

    // 1. VALIDASI TUTUP BUKU
    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    const tglTrs = new Date(payload.tanggal);
    if (tglTrs <= zdtClose && payload.pin_acc !== "Y") {
      throw new Error(
        "Anda tidak boleh input di tanggal periode yg sudah diclose.",
      );
    }

    // Cabang Permintaan menentukan mode spanduk atau garmen (dari database)
    const [[mintaRow]] = await conn.query(
      `SELECT min_cab, min_mintake, min_close, IFNULL(min_bhn_kode, '') AS min_bhn_kode
       FROM tmintabahan_hdr WHERE min_nomor = ?`,
      [payload.noMinta],
    );
    if (!mintaRow) throw new Error("No. Permintaan tidak ditemukan.");
    if (!isEdit && Number(mintaRow.min_close) === 1) {
      throw new Error(
        "No. Permintaan tsb sudah CLOSE (realisasi sudah penuh). Tidak bisa direalisasikan lagi.",
      );
    }

    const spanduk = adalahSpanduk(mintaKeDari(mintaRow));
    if (spanduk) {
      payload.gudangAsal = GUDANG_BAHAN_SPANDUK;
      payload.gudangProduksi = "";
    } else {
      // Garmen: gudang produksi mengikuti cabang peminta, dikunci di server
      payload.gudangProduksi = (
        await ambilGudangProduksi(conn, mintaRow.min_cab)
      ).kode;
    }
    // Format baru: satu bahan per dokumen, jatah per SPK/MAP disimpan di dtl3
    const formatBaru = spanduk && String(mintaRow.min_bhn_kode).trim() !== "";
    if (formatBaru) {
      payload.gudangProduksi = (
        await ambilGudangTujuanSpanduk(conn, mintaRow.min_cab)
      ).kode;
    }
    const masukMmt = formatBaru && adalahPemintaMmt(mintaRow.min_cab);
    let alokasiBaru = [];
    if (formatBaru) {
      alokasiBaru = await siapkanFormatBaru(
        conn,
        payload,
        mintaRow.min_bhn_kode,
        isEdit ? nomor : "",
      );
    }
    const kodeDipakai = [
      ...(payload.details || []).map((d) => d.kode),
      ...(payload.barcodes || []).map((b) => b.kode),
    ].filter(Boolean);
    if (kodeDipakai.some((k) => String(k).startsWith("SB") !== spanduk)) {
      throw new Error(
        spanduk
          ? "Permintaan Spanduk hanya boleh merealisasikan bahan spanduk (kode SB)."
          : "Permintaan Garmen tidak boleh merealisasikan bahan spanduk (kode SB).",
      );
    }

    // ── DETEKSI BEDA BAHAN ── (kode = discan, kodem = yang diminta
    // aslinya; baris "_extra" dari frontend selalu kodem="")
    const bedaBahanRows = (payload.details || []).filter(
      (d) =>
        d.kode && (d._extra || (d.kodem && String(d.kode) !== String(d.kodem))),
    );
    const adaBedaBahan = bedaBahanRows.length > 0;

    if (adaBedaBahan && !String(payload.alasanBedaBahan || "").trim()) {
      throw new Error(
        "Alasan wajib diisi kalau ada bahan yang berbeda dari permintaan.",
      );
    }

    // Semua realisasi sekarang langsung AKTIF — tidak ada lagi status
    // PASIF/menunggu approval untuk kasus beda bahan.
    const isNomorAktif = "Y";

    if (isEdit) {
      await batalkanMasukMmt(conn, nomor);
      await conn.query(
        `DELETE FROM tproduksiminta_dtl2 WHERE promind2_promin_nomor=?`,
        [nomor],
      );
      await conn.query(
        `DELETE FROM tproduksiminta_dtl3 WHERE promind3_promin_nomor=?`,
        [nomor],
      );
      await conn.query(
        `DELETE FROM tproduksiminta_dtl WHERE promind_promin_nomor=?`,
        [nomor],
      );

      await conn.query(
        `
          UPDATE tproduksiminta_hdr SET 
            promin_tanggal=?, promin_minta=?, promin_keterangan=?, promin_alasan_beda=?, promin_gdg_asal=?, 
            promin_spk_nomor=?, promin_gdgp_kode=?, promin_jumlah=?, isstatus=?, 
            promin_aktif=?, date_modified=?, user_modified=? 
          WHERE promin_nomor=?
        `,
        [
          payload.tanggal,
          payload.noMinta,
          payload.keterangan,
          payload.alasanBedaBahan || null, // ⬅ baru
          payload.gudangAsal,
          payload.spk,
          payload.gudangProduksi,
          payload.jumlah,
          payload.isUtama,
          isNomorAktif,
          dateModified,
          user.kode,
          nomor,
        ],
      );

      if (payload.pin_acc === "Y" && !payload.pin_dipakai) {
        await conn.query(
          `UPDATE tspk_pin5 SET pin_dipakai="Y" WHERE pin_trs="REALISASI MINTA BAHAN" AND pin_nomor=? AND pin_dipakai=""`,
          [nomor],
        );
      }
    } else {
      const tahun = payload.tanggal.substring(0, 4);
      nomor = await generateNomor(tahun, conn);

      await conn.query(
        `
          INSERT INTO tproduksiminta_hdr 
          (promin_nomor, promin_tanggal, promin_minta, promin_keterangan, promin_alasan_beda, promin_spk_nomor, promin_mkb, promin_gdg_asal, promin_gdgp_kode, promin_jumlah, isstatus, promin_aktif, date_create, user_create)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          nomor,
          payload.tanggal,
          payload.noMinta,
          payload.keterangan,
          payload.alasanBedaBahan || null, // ⬅ baru
          payload.spk,
          payload.mkb,
          payload.gudangAsal,
          payload.gudangProduksi,
          payload.jumlah,
          payload.isUtama,
          isNomorAktif,
          dateModified,
          user.kode,
        ],
      );
    }

    // 2. INSERT DETAILS BARCODE (dtl2)
    for (const b of payload.barcodes) {
      if (b.barcode && b.kode) {
        await conn.query(
          `
          INSERT INTO tproduksiminta_dtl2 (promind2_promin_nomor, promind2_barcode, promind2_bhn_kode, promind2_jumlah)
          VALUES (?, ?, ?, ?)
        `,
          [nomor, b.barcode, b.kode, b.jumlah],
        );
      }
    }

    // 2a. Peminta P05 (MMT): roll masuk ke WH-16
    if (masukMmt) {
      await catatMasukMmt(conn, nomor, payload.tanggal);
    }

    // 2b. Jatah per SPK/MAP (format baru)
    for (const a of alokasiBaru) {
      await conn.query(
        `INSERT INTO tproduksiminta_dtl3 (promind3_promin_nomor, promind3_spk_nomor, promind3_jumlah)
         VALUES (?, ?, ?)`,
        [nomor, a.spk, a.jumlah],
      );
    }

    // ── KALAU ADA BEDA BAHAN: tambah baris ke Permintaan Bahan &
    // MKB existing (SEBELUM insert detail realisasi, karena
    // getSudah() nanti butuh baris Permintaan Bahan-nya sudah ada) ──
    if (adaBedaBahan) {
      for (const d of bedaBahanRows) {
        const kodePengganti = d.kode;
        const qtyPengganti = Number(d.netto) || 0;
        // Tangkap kode ASLI yang digantikan SEBELUM di-overwrite di bawah.
        // Baris "_extra" (murni tambahan, bukan substitusi) selalu kodem=""
        // jadi originalKodem-nya null — nggak nge-waive baris apapun.
        const originalKodem = d.kodem || null;

        // a. Tambah baris ke tmintabahan_dtl (Permintaan Bahan existing)
        //    — kalau kode ini SUDAH ada di permintaan (dari substitusi
        //    sebelumnya), jumlahkan; kalau belum, insert baris baru.
        const [[existingMintaDtl]] = await conn.query(
          `SELECT mind_jumlah FROM tmintabahan_dtl WHERE mind_nomor = ? AND mind_bhn_kode = ?`,
          [payload.noMinta, kodePengganti],
        );
        if (existingMintaDtl) {
          await conn.query(
            `UPDATE tmintabahan_dtl
             SET mind_jumlah = mind_jumlah + ?,
                 mind_substitusi_untuk = IFNULL(mind_substitusi_untuk, ?)
             WHERE mind_nomor = ? AND mind_bhn_kode = ?`,
            [qtyPengganti, originalKodem, payload.noMinta, kodePengganti],
          );
        } else {
          // Salin komponen/babaran dari baris ASLI yang digantikan
          // (baris pertama non-extra di payload.details sebagai acuan)
          const baseRow = payload.details.find((r) => !r._extra) || {};
          await conn.query(
            `INSERT INTO tmintabahan_dtl (mind_nomor, mind_bhn_kode, mind_jumlah, mind_pcs, mind_babaran, mind_komponen, mind_ket, mind_substitusi_untuk)
             VALUES (?, ?, ROUND(?, 2), ?, ?, ?, ?, ?)`,
            [
              payload.noMinta,
              kodePengganti,
              qtyPengganti,
              baseRow.pcs || 0,
              baseRow.babaran || 0,
              baseRow.komponen || "",
              `Substitusi — ${payload.alasanBedaBahan}`,
              originalKodem,
            ],
          );
        }

        // c. Tambah baris ke tmkb_dtl (MKB existing), kalau MKB-nya ada
        if (payload.mkb) {
          const [[existingMkbDtl]] = await conn.query(
            `SELECT mkbd_jumlah FROM tmkb_dtl WHERE mkbd_mkb_nomor = ? AND mkbd_bhn_kode = ?`,
            [payload.mkb, kodePengganti],
          );
          if (!existingMkbDtl) {
            const [[baseMkbRow]] = await conn.query(
              `SELECT mkbd_komponen, mkbd_ketk, mkbd_warna, mkbd_jenis, mkbd_bhn_satuan, mkbd_babaran
               FROM tmkb_dtl
               WHERE mkbd_mkb_nomor = ?
               ORDER BY mkbd_nourut LIMIT 1`,
              [payload.mkb],
            );
            const [[maxUrut]] = await conn.query(
              `SELECT IFNULL(MAX(mkbd_nourut), 0) + 1 AS next_urut FROM tmkb_dtl WHERE mkbd_mkb_nomor = ?`,
              [payload.mkb],
            );
            await conn.query(
              `INSERT INTO tmkb_dtl (
                mkbd_mkb_nomor, mkbd_komponen, mkbd_ketk, mkbd_warna, mkbd_jenis,
                mkbd_bhn_kode, mkbd_bhn_satuan, mkbd_jumlah, mkbd_jumlah_rs,
                mkbd_jumlah_po, mkbd_nourut, mkbd_babaran, mkbd_keterangan
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ROUND(?, 2), 0, 0, ?, ?, ?)`,
              [
                payload.mkb,
                baseMkbRow?.mkbd_komponen || "",
                baseMkbRow?.mkbd_ketk || "",
                baseMkbRow?.mkbd_warna || "",
                baseMkbRow?.mkbd_jenis || "",
                kodePengganti,
                baseMkbRow?.mkbd_bhn_satuan || "",
                qtyPengganti,
                maxUrut.next_urut,
                baseMkbRow?.mkbd_babaran || 0,
                `Substitusi — ${payload.alasanBedaBahan}`,
              ],
            );
          }
        }

        // d. Set kodem realisasi = kode pengganti itu sendiri — sekarang
        // dia "match" ke baris Permintaan Bahan yang baru ditambahkan,
        // jadi getSudah() bisa ngitung benar.
        d.kodem = kodePengganti;
      }
    }

    // 3. INSERT DETAILS MINTA (dtl) & KALKULASI TOTAL
    let tpo = 0;
    let tjumlah = 0;
    let tsudah = 0;

    for (const d of payload.details) {
      if (d.kode && d.nama) {
        const minta = parseFloat(d.minta) || 0;
        const netto = parseFloat(d.netto) || 0;
        const sudah = parseFloat(d.sudah) || 0;

        tpo += minta;
        tjumlah += netto <= minta ? netto : minta;
        tsudah += sudah <= minta ? sudah : minta;

        await conn.query(
          `
          INSERT INTO tproduksiminta_dtl 
          (promind_promin_nomor, promind_bhn_kode, promind_jumlah, promind_gross, promind_sup_kode, promind_keterangan, promind_kodem, promind_relaxpic, promind_relaxtgl)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
          [
            nomor,
            d.kode,
            netto,
            d.gross || netto,
            d.kdsup || "",
            d.ket || "",
            d.kodem || "",
            d.relaxpic || "",
            d.relaxtgl || null,
          ],
        );
      }
    }

    // 4. UPDATE STATUS tmintabahan_hdr.min_close — dihitung dari agregat
    // SEMUA baris tmintabahan_dtl milik Permintaan ini (bukan cuma bahan
    // yang ikut disubmit di realisasi kali ini — kalau dihitung dari
    // payload.details saja, bahan yang TIDAK disentuh di realisasi ini
    // ikut tidak terhitung sama sekali di tpo, sehingga status bisa
    // salah ke-CLOSE walau bahan itu belum direalisasi sedikit pun).
    // Per bahan: realized dibatasi maksimal sejumlah yang diminta
    // (capped), supaya kelebihan realisasi di satu bahan tidak menutupi
    // kekurangan di bahan lain.
    const minCloseStatus = await hitungStatusMinta(conn, payload.noMinta);
    await conn.query(
      `UPDATE tmintabahan_hdr SET min_close=? WHERE min_nomor=?`,
      [minCloseStatus, payload.noMinta],
    );

    // ── Approval "REALISASI BEDA BAHAN" (tspk_pin5) TIDAK DIPAKAI LAGI
    // untuk alur baru ini — dihapus dari saveData. Kode approval-nya
    // (submitRealisasiBedaBahanOtorisasi dkk) dibiarkan ada untuk data
    // lama yang masih PASIF, tapi tidak dipanggil dari sini lagi.

    await conn.commit();
    return { nomor, aktif: isNomorAktif, adaBedaBahan };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

const getPrintData = async (nomor) => {
  const queryHdr = `
    SELECT 
      h.promin_nomor, DATE_FORMAT(h.promin_tanggal, '%d %b %Y') AS tgl_realisasi,
      h.promin_minta, DATE_FORMAT(t.min_tanggal, '%d-%m-%Y') AS tgl_minta,
      h.promin_spk_nomor, IFNULL(s.spk_nama, m.mspk_nama) AS spk_nama,
      h.promin_keterangan,
      COALESCE(g.gdgp_nama, TRIM(gt.gdg_nama)) AS tujuan,
      t.min_cab, t.min_mintake
    FROM tproduksiminta_hdr h
    LEFT JOIN tmintabahan_hdr t ON t.min_nomor = h.promin_minta
    LEFT JOIN tgudangproduksi g ON g.gdgp_kode = h.promin_gdgp_kode
    LEFT JOIN tgudang gt ON gt.gdg_kode = h.promin_gdgp_kode
    LEFT JOIN tspk s ON s.spk_nomor = h.promin_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.promin_spk_nomor
    WHERE h.promin_nomor = ?
  `;
  const [hdr] = await db.query(queryHdr, [nomor]);
  if (hdr.length === 0) throw new Error("Data Realisasi tidak ditemukan.");

  const queryDtl = `
    SELECT 
      b.Bhn_kode AS kode, 
      b.Bhn_Name AS nama, 
      IFNULL(st.bs_nama, '') AS setting,
      b.Bhn_satuan AS satuan,
      d.promind_jumlah AS jumlah
    FROM tproduksiminta_dtl d
    LEFT JOIN tbahan b ON b.Bhn_kode = d.promind_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.promind_bhn_kode, 8, 2) AND LEFT(d.promind_bhn_kode, 2) <> 'SB'
    WHERE d.promind_promin_nomor = ?
    ORDER BY b.Bhn_Name ASC
  `;
  const [details] = await db.query(queryDtl, [nomor]);

  const queryBar = `
    SELECT promind2_barcode AS barcode, promind2_jumlah AS qty
    FROM tproduksiminta_dtl2
    WHERE promind2_promin_nomor = ?
  `;
  const [barcodes] = await db.query(queryBar, [nomor]);
  const totalBarcode = barcodes.reduce(
    (sum, b) => sum + (parseFloat(b.qty) || 0),
    0,
  );

  return {
    header: { ...hdr[0], spanduk: adalahSpanduk(mintaKeDari(hdr[0])) },
    details,
    barcodes,
    totalBarcode,
  };
};

module.exports = {
  getPermintaanInfo,
  getBarcodeInfo,
  getDetailRealisasi,
  saveData,
  applyStokKeluar,
  getPrintData,
  batalkanMasukMmt,
};
