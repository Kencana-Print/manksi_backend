const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");
const spkFormService = require("../ppic/spkFormService");
const { getGudangAsalPo } = require("../mmt/finance/poJasaMmtService");

// Cabang yang boleh membuat BPB Jasa
const CAB_BPB_JASA = ["P01", "P04", "P05"];

// ── PO Jasa MMT (tpojasa_mmt_hdr) sebagai sumber PO BPB Jasa ─────────────
// Nomor PO MMT: PJM/xxxxx/yyyy. Tarif per unit = total bersih PO / jumlah PO,
// jadi total semua BPB = total bersih PO. Tabel BPB tetap tbpj_hdr/tbpj_dtl.
const TARIF_MMT_SQL = `ROUND(m.poe_total_bersih / NULLIF(m.poe_jumlah, 0), 4)`;

// Cari PO di tabel garmen dulu, lalu PO Jasa MMT. null = tidak ada.
const cariPo = async (poNomor, conn = db) => {
  const [[g]] = await conn.query(
    `SELECT pojh_cab AS cab FROM tpojasa_hdr WHERE pojh_nomor = ?`,
    [poNomor],
  );
  if (g) {
    const [[sp]] = await conn.query(
      `SELECT 1 AS ada FROM tpojasa_spanduk_hdr WHERE sph_nomor = ?`,
      [poNomor],
    );
    return {
      isMmt: false,
      isSpanduk: !!sp,
      cab: String(g.cab || "")
        .trim()
        .toUpperCase(),
    };
  }
  const [[m]] = await conn.query(
    `SELECT poe_cab AS cab, poe_jumlah AS jumlah, poe_status AS status
     FROM tpojasa_mmt_hdr WHERE poe_nomor = ?`,
    [poNomor],
  );
  if (m)
    return {
      isMmt: true,
      cab: String(m.cab || "")
        .trim()
        .toUpperCase(),
      jumlah: Number(m.jumlah) || 0,
      status: m.status,
    };
  return null;
};

// Status PO Jasa MMT mengikuti total BPB: OPEN -> PROSES -> CLOSE
// (CLOSE juga bila user mencentang Close PO).
const syncStatusPoMmt = async (conn, poNomor, tutup = false) => {
  const [[po]] = await conn.query(
    `SELECT poe_jumlah AS jumlah FROM tpojasa_mmt_hdr WHERE poe_nomor = ? FOR UPDATE`,
    [poNomor],
  );
  if (!po) return;
  const [[t]] = await conn.query(
    `SELECT IFNULL(SUM(bpj_jumlah), 0) AS total FROM tbpj_hdr WHERE bpj_po_nomor = ?`,
    [poNomor],
  );
  const total = Number(t.total) || 0;
  const status =
    total > 0 && (tutup || total >= Number(po.jumlah))
      ? "CLOSE"
      : total > 0
        ? "PROSES"
        : "OPEN";
  await conn.query(
    `UPDATE tpojasa_mmt_hdr SET poe_status = ? WHERE poe_nomor = ?`,
    [status, poNomor],
  );
};

// ─────────────────────────────────────────────────────────
// GENERATE NOMOR
// Format: BJG/NNNNN/YYYY — global (no cab filter)
// Sesuai Delphi getmaxnomor
// ─────────────────────────────────────────────────────────
const generateNomor = async (tanggal, conn, kodeAwal = "BJG") => {
  const tahun = new Date(tanggal).getFullYear();
  const [[row]] = await conn.query(
    `SELECT IFNULL(MAX(CAST(MID(bpj_nomor, 5, 5) AS UNSIGNED)), 0) AS max_val
     FROM tbpj_hdr
     WHERE bpj_nomor LIKE ? AND RIGHT(bpj_nomor, 4) = ?
     FOR UPDATE`,
    [`${kodeAwal}/%`, String(tahun)],
  );
  const next = parseInt(row.max_val, 10) + 1;
  return `${kodeAwal}/${String(next).padStart(5, "0")}/${tahun}`;
};

// ─────────────────────────────────────────────────────────
// GET DATA PO JASA (untuk auto-fill form setelah pilih PO)
// Sesuai Delphi loaddatapo — query tpojasa_hdr + detail
// filter pojd_statuspotong <> 1
// ─────────────────────────────────────────────────────────
const getDataPO = async (poNomor) => {
  const [[hdr]] = await db.query(
    `SELECT
       h.pojh_nomor, h.pojh_cab,
       DATE_FORMAT(h.pojh_tanggal, '%Y-%m-%d') AS pojh_tanggal,
       h.pojh_keterangan, h.pojh_gdgp_kode,
       h.pojh_sup_kode, h.pojh_jasa_kode,
       h.pojh_spk_nomor, h.pojh_jumlah, h.pojh_tarif,
       h.pojh_status_ppn,
       j.jasa_nama,
       s.sup_nama, s.sup_alamat, s.sup_kota, s.sup_top,
       IFNULL(sk.spk_nama,  ms.mspk_nama)   AS spk_nama,
       IFNULL(sk.spk_jumlah, ms.mspk_jumlah) AS spk_jumlah,
       DATE_FORMAT(IFNULL(sk.spk_tanggal, ms.mspk_tanggal), '%Y-%m-%d') AS tgl_spk,
       IFNULL(sk.spk_sablon,  '-') AS xsablon,
       IFNULL(sk.spk_bordir,  '-') AS xbordir,
       o.jo_nama,
       g.gdgp_nama,
       sk.spk_ukuran,
       IFNULL((SELECT SUM(hh.bpj_jumlah)
               FROM tbpj_hdr hh
               WHERE hh.bpj_po_nomor = h.pojh_nomor), 0) AS sudah_terima
     FROM tpojasa_hdr h
     INNER JOIN tjasa      j  ON j.jasa_kode   = h.pojh_jasa_kode
     INNER JOIN tsupplier  s  ON s.sup_kode    = h.pojh_sup_kode
     LEFT  JOIN tspk       sk ON sk.spk_nomor  = h.pojh_spk_nomor
     LEFT  JOIN tmemospk   ms ON ms.mspk_nomor = h.pojh_spk_nomor
     LEFT  JOIN tjenisorder o ON o.jo_kode     = sk.spk_jo_kode
     LEFT  JOIN tgudangproduksi g ON g.gdgp_kode = h.pojh_gdgp_kode
     WHERE h.pojh_nomor = ?`,
    [poNomor],
  );
  if (!hdr) return getDataPoMmt(poNomor);

  // PO Jasa Spanduk: tanpa detail bahan, terima dicatat per jasa
  const spanduk = await getSpandukBpb(poNomor);
  if (spanduk)
    return { header: { ...hdr, is_spanduk: 1 }, detail: [], spanduk };

  // Detail bahan (filter statuspotong <> 1, sesuai Delphi)
  const [dtl] = await db.query(
    `SELECT
       d.pojd_bhn_kode AS kode,
       b.bhn_name      AS nama,
       d.pojd_bhn_satuan AS satuan,
       d.pojd_jumlah   AS jumlah,
       IFNULL((
         SELECT SUM(bd.bpjd_jumlah)
         FROM tbpj_hdr bh
         INNER JOIN tbpj_dtl bd ON bd.bpjd_bpj_nomor = bh.bpj_nomor
         WHERE bh.bpj_po_nomor = d.pojd_pojh_nomor
           AND bd.bpjd_bhn_kode = d.pojd_bhn_kode
       ), 0) AS sudah,
       d.pojd_jumlah - IFNULL((
         SELECT SUM(bd.bpjd_jumlah)
         FROM tbpj_hdr bh
         INNER JOIN tbpj_dtl bd ON bd.bpjd_bpj_nomor = bh.bpj_nomor
         WHERE bh.bpj_po_nomor = d.pojd_pojh_nomor
           AND bd.bpjd_bhn_kode = d.pojd_bhn_kode
       ), 0) AS kurang
     FROM tpojasa_dtl d
     LEFT JOIN tbahan b ON b.bhn_kode = d.pojd_bhn_kode
     WHERE d.pojd_pojh_nomor = ?
       AND (d.pojd_statuspotong IS NULL OR d.pojd_statuspotong <> 1)
     ORDER BY d.pojd_bhn_kode`,
    [poNomor],
  );

  return { header: hdr, detail: dtl };
};

// Rincian PO Jasa MMT untuk ditampilkan di form BPB: baris kerja (biaya), komponen yang
// dikirim ke mitra, dan ringkasan nilai. Hanya baca.
const getRincianPoMmt = async (poNomor, conn = db) => {
  const [dtl] = await conn.query(
    `SELECT poeb_nama, poeb_satuan, poeb_est_pakai, poeb_qty_keluar,
            poeb_harga, poeb_potongan, poeb_ket
     FROM tpojasa_mmt_dtl_bahan WHERE poeb_nomor = ? ORDER BY poeb_nourut`,
    [poNomor],
  );
  const [[h]] = await conn.query(
    `SELECT m.poe_total, m.poe_total_bersih, IFNULL(m.poe_potongan_bahan, 0) AS potongan,
            IFNULL((SELECT SUM(poed2_nominal) FROM tpojasa_mmt_dtl2
                    WHERE poed2_nomor = m.poe_nomor), 0) AS dp,
            COALESCE(sk.spk_panjang, ms.mspk_panjang) AS panjang,
            COALESCE(sk.spk_lebar, ms.mspk_lebar) AS lebar
     FROM tpojasa_mmt_hdr m
     LEFT JOIN tspk sk ON sk.spk_nomor = m.poe_spk_nomor
     LEFT JOIN tmemospk ms ON ms.mspk_nomor = m.poe_spk_nomor
     WHERE m.poe_nomor = ?`,
    [poNomor],
  );
  const kerja = dtl
    .filter((d) => d.poeb_ket === "KERJA")
    .map((d) => ({
      jenis: d.poeb_nama,
      satuan: d.poeb_satuan,
      basis: Number(d.poeb_est_pakai) || 0,
      tarif: Number(d.poeb_harga) || 0,
      output: Number(d.poeb_qty_keluar) || 0,
      upah: Number(d.poeb_potongan) || 0,
    }));
  const komponen = dtl
    .filter((d) => d.poeb_ket === "KOMPONEN")
    .map((d) => ({
      nama: d.poeb_nama,
      satuan: d.poeb_satuan,
      qty: Number(d.poeb_qty_keluar) || 0,
    }));
  return {
    kerja,
    komponen,
    biaya: {
      totalUpah: Number(h?.poe_total) || 0,
      potongan: Number(h?.potongan) || 0,
      dp: Number(h?.dp) || 0,
      totalBersih: Number(h?.poe_total_bersih) || 0,
      panjang: Number(h?.panjang) || 0,
      lebar: Number(h?.lebar) || 0,
    },
  };
};

// Bentuk respons sama dengan PO garmen supaya form tidak perlu dua jalur.
const getDataPoMmt = async (poNomor) => {
  const [[m]] = await db.query(
    `SELECT
       m.poe_nomor AS pojh_nomor, m.poe_cab AS pojh_cab,
       DATE_FORMAT(m.poe_tanggal, '%Y-%m-%d') AS pojh_tanggal,
       m.poe_ket AS pojh_keterangan, g.gdgp_kode AS pojh_gdgp_kode,
       g.gdgp_kode AS gdgp_tujuan_kode, g.gdgp_nama AS gdgp_tujuan_nama,
       m.poe_sup AS pojh_sup_kode, '' AS pojh_jasa_kode,
       m.poe_spk_nomor AS pojh_spk_nomor, m.poe_jumlah AS pojh_jumlah,
       ${TARIF_MMT_SQL} AS pojh_tarif,
       0 AS pojh_status_ppn, m.poe_status,
       'JASA MMT' AS jasa_nama,
       s.sup_nama, s.sup_alamat, s.sup_kota, s.sup_top,
       IFNULL(sk.spk_nama, ms.mspk_nama) AS spk_nama,
       IFNULL(sk.spk_jumlah, ms.mspk_jumlah) AS spk_jumlah,
       DATE_FORMAT(IFNULL(sk.spk_tanggal, ms.mspk_tanggal), '%Y-%m-%d') AS tgl_spk,
       IFNULL(sk.spk_sablon, '-') AS xsablon,
       IFNULL(sk.spk_bordir, '-') AS xbordir,
       IFNULL(o.jo_nama, o2.jo_nama) AS jo_nama, g.gdgp_nama,
       IFNULL(sk.spk_ukuran, ms.mspk_ukuran) AS spk_ukuran,
       IFNULL(sk.spk_kain, ms.mspk_kain) AS spk_kain,
       IFNULL(sk.spk_finishing, ms.mspk_finishing) AS spk_finishing,
       DATE_FORMAT(IFNULL(sk.spk_dateline, ms.mspk_dateline), '%Y-%m-%d') AS spk_dateline,
       IFNULL(sk.spk_keterangan, ms.mspk_keterangan) AS spk_ket,
       IFNULL(sk.spk_cus_kode, ms.mspk_cus_kode) AS spk_cus_kode,
       IFNULL((SELECT SUM(hh.bpj_jumlah) FROM tbpj_hdr hh
               WHERE hh.bpj_po_nomor = m.poe_nomor), 0) AS sudah_terima
     FROM tpojasa_mmt_hdr m
     INNER JOIN tsupplier s ON s.sup_kode = m.poe_sup
     LEFT  JOIN tspk sk ON sk.spk_nomor = m.poe_spk_nomor
     LEFT  JOIN tmemospk ms ON ms.mspk_nomor = m.poe_spk_nomor
     LEFT  JOIN tjenisorder o ON o.jo_kode = sk.spk_jo_kode
     LEFT  JOIN tjenisorder o2 ON o2.jo_kode = ms.mspk_jo_kode
     LEFT  JOIN tgudangproduksi g ON g.gdgp_kode = 'MMT01' AND g.gdgp_aktif = 0
     WHERE m.poe_nomor = ?`,
    [poNomor],
  );
  if (!m) throw new Error("Nomor PO tidak ditemukan.");
  if (m.poe_status === "CLOSE")
    throw new Error("PO Jasa MMT sudah CLOSE. Tidak bisa dibuatkan BPB.");
  // PO MMT tidak punya detail bahan: BPB cukup mencatat Jml Terima di header.
  // Gudang asal dipilih di PO Jasa MMT; bila belum diisi, tetap default master
  const asal = await getGudangAsalPo(poNomor);
  if (asal) {
    m.pojh_gdgp_kode = asal.kode;
    m.gdgp_nama = asal.nama;
  }
  // Gdg Tujuan awal = gudang asal PO (bisa diganti user); kosong bila PO belum punya
  m.gdgp_tujuan_kode = asal?.kode || null;
  m.gdgp_tujuan_nama = asal?.nama || null;
  return {
    header: { ...m, is_mmt: 1 },
    detail: [],
    rincianMmt: await getRincianPoMmt(poNomor),
  };
};

// ─────────────────────────────────────────────────────────
// GET DATA REALISASI MINTA (No.Material)
// Sesuai Delphi edtNoMaterialExit + F1 modal
// ─────────────────────────────────────────────────────────
const getDataRealisasiMinta = async (noMaterial, bhnKode) => {
  const [[row]] = await db.query(
    `SELECT
       c.promin_nomor,
       DATE_FORMAT(c.promin_tanggal, '%Y-%m-%d') AS promin_tanggal,
       e.promind_bhn_kode AS bhn_kode,
       b.bhn_name         AS nama_kain,
       b.bhn_satuan       AS sat_kain,
       e.promind_jumlah   AS jml_kain,
       e.promind_sup_kode AS sup_kode_kain
     FROM tproduksiminta_hdr c
     INNER JOIN tproduksiminta_dtl e
       ON e.promind_promin_nomor = c.promin_nomor
       AND e.promind_bhn_kode = ?
     LEFT JOIN tbahan b ON b.bhn_kode = e.promind_bhn_kode
     WHERE c.promin_nomor = ?`,
    [bhnKode, noMaterial],
  );
  if (!row) throw new Error("No permintaan dengan kode kain tsb tidak ada.");

  // Hitung LHK (sudah terpakai dari mutasi + BPJ lain)
  // Sesuai Delphi edtNoMaterialExit
  const [[lhkRow]] = await db.query(
    `SELECT SUM(jml) AS sudah FROM (
       SELECT IFNULL(SUM(mph_qty_berat), 0) AS jml
       FROM tmutasiproduksi_hdr
       WHERE mph_nomaterial = ? AND mph_bhn_kode = ?
       UNION ALL
       SELECT IFNULL(SUM(h.bpj_qty_berat), 0) AS jml
       FROM tbpj_hdr h
       WHERE h.bpj_nomaterial = ? AND h.bpj_bhn_kode = ?
     ) x`,
    [noMaterial, bhnKode, noMaterial, bhnKode],
  );

  return {
    ...row,
    lhk: lhkRow?.sudah ?? 0,
    kurang: (row.jml_kain ?? 0) - (lhkRow?.sudah ?? 0),
  };
};

// ─────────────────────────────────────────────────────────
// GET KOMPONEN LIST untuk dropdown
// Sesuai Delphi edtNomorSPKChange:
// Jika ada di tspk_babaran → pakai itu
// Jika tidak → fallback ke tkomponen
// ─────────────────────────────────────────────────────────
const getKomponenList = async (spkNomor) => {
  const [rows] = await db.query(
    `SELECT spkb_komponen AS komponen, spkb_babaran AS babaran_std
     FROM tspk_babaran WHERE spkb_nomor = ?`,
    [spkNomor],
  );
  if (rows.length > 0) return rows;

  // Fallback ke tkomponen
  const [fallback] = await db.query(
    `SELECT komponen, 0 AS babaran_std FROM tkomponen`,
  );
  return fallback;
};

// ─────────────────────────────────────────────────────────
// GET BABARAN STD per komponen
// Sesuai Delphi cbkomponenChange
// ⬅ DIUBAH: tspk_babaran cuma diisi untuk SPK legacy (P01/P02/P05).
// Untuk SPK premium (P04), babaran hidup di tmkb_dtl atau
// tproofgarmen_dtl (lihat spkFormService.getBabaran, prioritas MKB
// > Proof > manual). Sebelumnya fungsi ini cuma cek tspk_babaran
// langsung — selalu 0 untuk SPK premium karena tabel itu memang
// kosong buat mereka, bukan datanya hilang.
// ─────────────────────────────────────────────────────────
const getBabaranStd = async (spkNomor, komponen) => {
  // 1. Coba tspk_babaran dulu (sumber untuk SPK legacy)
  const [[row]] = await db.query(
    `SELECT spkb_babaran AS babaran_std
     FROM tspk_babaran
     WHERE spkb_nomor = ? AND spkb_komponen = ?`,
    [spkNomor, komponen],
  );
  if (row) return row.babaran_std;

  // 2. Fallback ke sumber babaran SPK premium (MKB / Proof Garmen),
  // dicocokkan berdasarkan nama komponen (case-insensitive, trim).
  try {
    const { rows } = await spkFormService.getBabaran(spkNomor);
    const match = rows.find(
      (r) =>
        (r.komponen || "").trim().toUpperCase() ===
        (komponen || "").trim().toUpperCase(),
    );
    if (match) return Number(match.babaran) || 0;
  } catch {
    // SPK tidak ditemukan atau memang belum ada babaran sama sekali
  }

  return 0;
};

// ─────────────────────────────────────────────────────────
// GET KELOMPOK TUJUAN (muncul jika gudang = GP003)
// Sesuai Delphi edtNamaGudangProdChange
// ─────────────────────────────────────────────────────────
const getKelompokTujuan = async (cab) => {
  const [rows] = await db.query(
    `SELECT Kelompok AS kelompok
     FROM tkelompok WHERE lini = 'JAHIT' AND cab = ?`,
    [cab],
  );
  return rows;
};

// ─────────────────────────────────────────────────────────
// VALIDASI CEK KOMPONEN (untuk J07 cutting/cetak/bordir)
// Sesuai Delphi cekkomponen() — diupdate sesuai struktur terbaru:
// POTONG → tspk_komponen_potong
// CETAK/BORDIR → tspk_komponen_cetak_bordir WHERE kcb_proses = lini
// ─────────────────────────────────────────────────────────
const cekKomponen = async (spkNomor, lini) => {
  if (!spkNomor || !lini) return false;

  if (lini === "POTONG") {
    const [[row]] = await db.query(
      `SELECT COUNT(sk_nomor) AS jml
       FROM tspk_komponen_potong
       WHERE sk_nomor = ?`,
      [spkNomor],
    );
    return (row?.jml ?? 0) > 0;
  }

  // CETAK atau BORDIR → tspk_komponen_cetak_bordir
  if (lini === "CETAK" || lini === "BORDIR") {
    const [[row]] = await db.query(
      `SELECT COUNT(kcb_nomor) AS jml
       FROM tspk_komponen_cetak_bordir
       WHERE kcb_nomor = ? AND kcb_proses = ?`,
      [spkNomor, lini],
    );
    return (row?.jml ?? 0) > 0;
  }

  return false;
};

// ─────────────────────────────────────────────────────────
// CEK STATUS INV (sudah ada voucher pembayaran?)
// Sesuai Delphi cekstatusinv
// ─────────────────────────────────────────────────────────
const cekStatusInv = async (nomor) => {
  const [[row]] = await db.query(
    `SELECT bpj_status_inv FROM tbpj_hdr WHERE bpj_nomor = ?`,
    [nomor],
  );
  return row?.bpj_status_inv !== 0 && row?.bpj_status_inv !== "0";
};

// ─────────────────────────────────────────────────────────
// GET BY NOMOR (untuk form edit)
// Sesuai Delphi loaddataall
// ─────────────────────────────────────────────────────────
// Status tutup buku & PIN5 untuk satu BPB Jasa (dipakai form edit garmen dan MMT)
const statusTutup = async (nomor, tanggal) => {
  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const zClose = await tutupBukuService.getManualTutupBuku("BPB JASA");
  const tglTrx = new Date(tanggal);
  const isClose = zClose ? tglTrx < zClose : tglTrx < zdtClose;

  let pin5Status = "";
  let pin5Urut = 0;
  if (isClose) {
    const [pinRows] = await db.query(
      `SELECT pin_acc, pin_dipakai, pin_urut
       FROM tspk_pin5
       WHERE pin_trs = 'BPB JASA' AND pin_nomor = ?
       ORDER BY pin_urut DESC LIMIT 1`,
      [nomor],
    );
    if (!pinRows.length) {
      pin5Status = "MINTA";
    } else {
      const p = pinRows[0];
      pin5Urut = p.pin_urut;
      if (p.pin_acc === "" && p.pin_dipakai === "") pin5Status = "WAIT";
      else if (p.pin_acc === "Y" && p.pin_dipakai === "") pin5Status = "ACC";
      else if (p.pin_acc === "N") pin5Status = "TOLAK";
      else pin5Status = "MINTA";
    }
  }

  return { isClose, pin5Status, pin5Urut };
};

const getById = async (nomor) => {
  const [[cek]] = await db.query(
    `SELECT 1 AS mmt FROM tbpj_hdr h
     INNER JOIN tpojasa_mmt_hdr m ON m.poe_nomor = h.bpj_po_nomor
     WHERE h.bpj_nomor = ?`,
    [nomor],
  );
  if (cek) return getByIdMmt(nomor);

  const [[hdr]] = await db.query(
    `SELECT
       h.bpj_nomor,
       DATE_FORMAT(h.bpj_tanggal,    '%Y-%m-%d') AS bpj_tanggal,
       h.bpj_po_nomor, h.bpj_sup_kode,
       DATE_FORMAT(h.bpj_jatuhtempo, '%Y-%m-%d') AS bpj_jatuhtempo,
       h.bpj_jumlah, h.bpj_gdgp_kode, h.bpj_cab,
       h.bpj_supplier, h.bpj_nomaterial, h.bpj_bhn_kode,
       h.bpj_qty_berat, h.bpj_sat_berat,
       h.bpj_komponen, h.bpj_kelompok_tujuan, h.bpj_alasan,
       h.bpj_status_inv, h.bpj_bayar_realisasi,
       h.user_create, h.user_modified,
       DATE_FORMAT(h.date_create, '%Y-%m-%d %H:%i') AS date_create,
       ph.pojh_cab, ph.pojh_gdgp_kode AS gdgp_asal_kode,
       ph.pojh_keterangan, ph.pojh_jasa_kode, ph.pojh_spk_nomor,
       ph.pojh_jumlah AS pojh_jumlah, ph.pojh_tarif,
       ph.pojh_status_ppn, ph.pojh_status,
       j.jasa_nama,
       s.sup_nama, s.sup_alamat, s.sup_kota, s.sup_top,
       IFNULL(sk.spk_nama,  ms.mspk_nama)   AS spk_nama,
       IFNULL(sk.spk_jumlah, ms.mspk_jumlah) AS spk_jumlah,
       DATE_FORMAT(IFNULL(sk.spk_tanggal, ms.mspk_tanggal), '%Y-%m-%d') AS tgl_spk,
       IFNULL(sk.spk_sablon, '-') AS xsablon,
       IFNULL(sk.spk_bordir, '-') AS xbordir,
       o.jo_nama,
       ga.gdgp_nama AS gdgp_asal_nama,
       gt.gdgp_nama AS gdgp_tujuan_nama,
       IFNULL((SELECT SUM(hh.bpj_jumlah)
               FROM tbpj_hdr hh
               WHERE hh.bpj_po_nomor = ph.pojh_nomor), 0)
         - h.bpj_jumlah AS sudah_terima
     FROM tbpj_hdr h
     INNER JOIN tpojasa_hdr  ph ON ph.pojh_nomor  = h.bpj_po_nomor
     INNER JOIN tjasa         j  ON j.jasa_kode    = ph.pojh_jasa_kode
     INNER JOIN tsupplier     s  ON s.sup_kode     = ph.pojh_sup_kode
     LEFT  JOIN tspk          sk ON sk.spk_nomor   = ph.pojh_spk_nomor
     LEFT  JOIN tmemospk      ms ON ms.mspk_nomor  = ph.pojh_spk_nomor
     LEFT  JOIN tjenisorder   o  ON o.jo_kode      = sk.spk_jo_kode
     LEFT  JOIN tgudangproduksi ga ON ga.gdgp_kode = ph.pojh_gdgp_kode
     LEFT  JOIN tgudangproduksi gt ON gt.gdgp_kode = h.bpj_gdgp_kode
     WHERE h.bpj_nomor = ?`,
    [nomor],
  );
  if (!hdr) return null;

  // PO Jasa Spanduk: tanpa detail bahan dan tanpa realisasi minta
  const spandukBpb = await getSpandukBpb(hdr.bpj_po_nomor, nomor);
  if (spandukBpb) {
    hdr.is_spanduk = 1;
    hdr.tgl_minta = "";
    hdr.nama_kain = "";
    hdr.sat_kain = "";
    hdr.jml_kain = 0;
    hdr.sudah_kain = 0;
    hdr.kurang_kain = 0;
    hdr.sup_kode_kain = "";
    const st = await statusTutup(nomor, hdr.bpj_tanggal);
    return {
      header: hdr,
      detail: [],
      spanduk: spandukBpb,
      pin5Status: st.pin5Status,
      pin5Urut: st.pin5Urut,
      isClose: st.isClose,
      babaranStd: 0,
    };
  }

  // ⬅ BARU: panel "No. Realisasi Minta (Kain)" kosong saat edit karena
  // getById tidak pernah query ulang info Realisasi Minta — sebelumnya
  // itu cuma di-fetch sekali via getDataRealisasiMinta waktu user
  // search No. Realisasi lewat F1 saat CREATE, tidak pernah dipanggil
  // lagi saat form dibuka ulang untuk EDIT. Panggil ulang di sini,
  // pakai bpj_nomaterial/bpj_bhn_kode yang sudah tersimpan.
  let realisasiInfo = null;
  if (hdr.bpj_nomaterial && hdr.bpj_bhn_kode) {
    try {
      realisasiInfo = await getDataRealisasiMinta(
        hdr.bpj_nomaterial,
        hdr.bpj_bhn_kode,
      );
    } catch {
      realisasiInfo = null; // Data realisasi minta sudah tidak ada/berubah — biarkan kosong, bukan error fatal
    }
  }
  hdr.tgl_minta = realisasiInfo?.promin_tanggal || "";
  hdr.nama_kain = realisasiInfo?.nama_kain || "";
  hdr.sat_kain = realisasiInfo?.sat_kain || "";
  hdr.jml_kain = realisasiInfo?.jml_kain ?? 0;
  hdr.sudah_kain = realisasiInfo?.lhk ?? 0;
  hdr.kurang_kain = realisasiInfo?.kurang ?? 0;
  hdr.sup_kode_kain = realisasiInfo?.sup_kode_kain || "";

  // Detail bahan
  const [dtl] = await db.query(
    `SELECT
       pd.pojd_bhn_kode AS kode,
       n.bhn_name       AS nama,
       pd.pojd_bhn_satuan AS satuan,
       pd.pojd_jumlah   AS pojd_jumlah,
       d.bpjd_jumlah    AS jumlah,
       d.bpjd_status,
       d.bpjd_bs_mitra, d.bpjd_bs, d.bpjd_bs_kain, d.bpjd_size,
       IFNULL((
         SELECT SUM(d1.bpjd_jumlah)
         FROM tbpj_hdr h1
         INNER JOIN tbpj_dtl d1 ON d1.bpjd_bpj_nomor = h1.bpj_nomor
         WHERE h1.bpj_po_nomor = pd.pojd_pojh_nomor
           AND d1.bpjd_bhn_kode = pd.pojd_bhn_kode
       ), 0) - IFNULL(d.bpjd_jumlah, 0) AS sudah,
       pd.pojd_jumlah - (
         IFNULL((
           SELECT SUM(d1.bpjd_jumlah)
           FROM tbpj_hdr h1
           INNER JOIN tbpj_dtl d1 ON d1.bpjd_bpj_nomor = h1.bpj_nomor
           WHERE h1.bpj_po_nomor = pd.pojd_pojh_nomor
             AND d1.bpjd_bhn_kode = pd.pojd_bhn_kode
         ), 0)
       ) + IFNULL(d.bpjd_jumlah, 0) AS kurang
     FROM tpojasa_dtl pd
     LEFT JOIN tbpj_dtl d
       ON d.bpjd_bpj_nomor = ? AND d.bpjd_bhn_kode = pd.pojd_bhn_kode
     LEFT JOIN tbahan n ON n.bhn_kode = pd.pojd_bhn_kode
     WHERE pd.pojd_pojh_nomor = ?
       AND (pd.pojd_statuspotong IS NULL OR pd.pojd_statuspotong <> 1)
     ORDER BY pd.pojd_bhn_kode`,
    [nomor, hdr.bpj_po_nomor],
  );

  // Cek tutup buku & PIN5 — sesuai Delphi loaddataall cekClose
  const { isClose, pin5Status, pin5Urut } = await statusTutup(
    nomor,
    hdr.bpj_tanggal,
  );

  // Info babaran std untuk komponen aktif
  let babaranStd = 0;
  if (hdr.bpj_komponen && hdr.pojh_spk_nomor) {
    babaranStd = await getBabaranStd(hdr.pojh_spk_nomor, hdr.bpj_komponen);
  }

  return {
    header: hdr,
    detail: dtl,
    pin5Status,
    pin5Urut,
    isClose,
    babaranStd,
  };
};

// BPB Jasa dari PO Jasa MMT: header saja (tanpa detail bahan).
const getByIdMmt = async (nomor) => {
  const [[hdr]] = await db.query(
    `SELECT
       h.bpj_nomor,
       DATE_FORMAT(h.bpj_tanggal,    '%Y-%m-%d') AS bpj_tanggal,
       h.bpj_po_nomor, h.bpj_sup_kode,
       DATE_FORMAT(h.bpj_jatuhtempo, '%Y-%m-%d') AS bpj_jatuhtempo,
       h.bpj_jumlah, h.bpj_gdgp_kode, h.bpj_cab,
       h.bpj_supplier, h.bpj_nomaterial, h.bpj_bhn_kode,
       h.bpj_qty_berat, h.bpj_sat_berat,
       h.bpj_komponen, h.bpj_kelompok_tujuan, h.bpj_alasan,
       h.bpj_status_inv, h.bpj_bayar_realisasi,
       h.bpj_status_ppn, h.bpj_ppn,
       h.user_create, h.user_modified,
       DATE_FORMAT(h.date_create, '%Y-%m-%d %H:%i') AS date_create,
       m.poe_cab AS pojh_cab, ga.gdgp_kode AS gdgp_asal_kode,
       m.poe_ket AS pojh_keterangan, '' AS pojh_jasa_kode,
       m.poe_spk_nomor AS pojh_spk_nomor,
       m.poe_jumlah AS pojh_jumlah, ${TARIF_MMT_SQL} AS pojh_tarif,
       0 AS pojh_status_ppn,
       IF(m.poe_status = 'CLOSE', 1, 0) AS pojh_status,
       'JASA MMT' AS jasa_nama, 1 AS is_mmt,
       s.sup_nama, s.sup_alamat, s.sup_kota, s.sup_top,
       IFNULL(sk.spk_nama, ms.mspk_nama) AS spk_nama,
       IFNULL(sk.spk_jumlah, ms.mspk_jumlah) AS spk_jumlah,
       DATE_FORMAT(IFNULL(sk.spk_tanggal, ms.mspk_tanggal), '%Y-%m-%d') AS tgl_spk,
       IFNULL(sk.spk_sablon, '-') AS xsablon,
       IFNULL(sk.spk_bordir, '-') AS xbordir,
       IFNULL(o.jo_nama, o2.jo_nama) AS jo_nama,
       IFNULL(sk.spk_ukuran, ms.mspk_ukuran) AS spk_ukuran,
       IFNULL(sk.spk_kain, ms.mspk_kain) AS spk_kain,
       IFNULL(sk.spk_finishing, ms.mspk_finishing) AS spk_finishing,
       DATE_FORMAT(IFNULL(sk.spk_dateline, ms.mspk_dateline), '%Y-%m-%d') AS spk_dateline,
       IFNULL(sk.spk_keterangan, ms.mspk_keterangan) AS spk_ket,
       IFNULL(sk.spk_cus_kode, ms.mspk_cus_kode) AS spk_cus_kode,
       ga.gdgp_nama AS gdgp_asal_nama,
       gt.gdgp_nama AS gdgp_tujuan_nama,
       IFNULL((SELECT SUM(hh.bpj_jumlah) FROM tbpj_hdr hh
               WHERE hh.bpj_po_nomor = m.poe_nomor), 0) - h.bpj_jumlah AS sudah_terima
     FROM tbpj_hdr h
     INNER JOIN tpojasa_mmt_hdr m ON m.poe_nomor = h.bpj_po_nomor
     INNER JOIN tsupplier s ON s.sup_kode = m.poe_sup
     LEFT  JOIN tspk sk ON sk.spk_nomor = m.poe_spk_nomor
     LEFT  JOIN tmemospk ms ON ms.mspk_nomor = m.poe_spk_nomor
     LEFT  JOIN tjenisorder o ON o.jo_kode = sk.spk_jo_kode
     LEFT  JOIN tjenisorder o2 ON o2.jo_kode = ms.mspk_jo_kode
     LEFT  JOIN tgudangproduksi ga ON ga.gdgp_kode = 'MMT01' AND ga.gdgp_aktif = 0
     LEFT  JOIN tgudangproduksi gt ON gt.gdgp_kode = h.bpj_gdgp_kode
     WHERE h.bpj_nomor = ?`,
    [nomor],
  );
  if (!hdr) return null;
  const asal = await getGudangAsalPo(hdr.bpj_po_nomor);
  if (asal) {
    hdr.gdgp_asal_kode = asal.kode;
    hdr.gdgp_asal_nama = asal.nama;
  }
  // Gudang tujuan MMT berasal dari master tgudang (GPM/WH-16), bukan tgudangproduksi
  if (!hdr.gdgp_tujuan_nama && hdr.bpj_gdgp_kode) {
    const [[gt]] = await db.query(
      `SELECT TRIM(gdg_nama) AS nama FROM tgudang WHERE gdg_kode = ?`,
      [hdr.bpj_gdgp_kode],
    );
    if (gt) hdr.gdgp_tujuan_nama = gt.nama;
  }
  hdr.tgl_minta = "";
  hdr.nama_kain = "";
  hdr.sat_kain = "";
  hdr.jml_kain = 0;
  hdr.sudah_kain = 0;
  hdr.kurang_kain = 0;
  hdr.sup_kode_kain = "";
  const { isClose, pin5Status, pin5Urut } = await statusTutup(
    nomor,
    hdr.bpj_tanggal,
  );
  return {
    header: hdr,
    detail: [],
    rincianMmt: await getRincianPoMmt(hdr.bpj_po_nomor),
    pin5Status,
    pin5Urut,
    isClose,
    babaranStd: 0,
  };
};

// ─────────────────────────────────────────────────────────
// SAVE (INSERT / UPDATE)
// Sesuai Delphi simpandata + FormKeyDown F10
// ─────────────────────────────────────────────────────────
const save = async (data, userKode, isNew) => {
  const {
    Tanggal,
    PoNomor,
    SupKode,
    Jatuhtempo,
    JumlahTerima,
    GdgpKode,
    GdgpAsalKode,
    Supplier = "",
    NoMaterial = "",
    BhnKode = "",
    QtyBerat = 0,
    SatBerat = "",
    Komponen = "",
    KelompokTujuan = "",
    Alasan = "",
    StatusPpn = 0,
    Detail = [],
    pin5Status = "",
    pin5Urut = null,
    // Flags validasi dari Delphi
    isCetak = false,
    isBordir = false,
    cabs = null, // diisi controller dari login, bukan dari klien
  } = data;

  // ── Validasi sebelum transaksi ────────────────────────
  if (!PoNomor) throw new Error("Nomor PO tidak boleh kosong.");

  // Cabang BPB mengikuti cabang PO (bukan kiriman klien). Hanya P01/P04/P05,
  // dan harus dalam izin cabang user.
  const po = await cariPo(PoNomor);
  if (!po) throw new Error(`PO ${PoNomor} tidak ditemukan.`);
  const isMmt = po.isMmt;
  const Cab = String(po.cab || data.Cab || "")
    .trim()
    .toUpperCase();
  // PO Jasa MMT boleh cabang MMT mana pun (P05/P02/MT1...), selama dalam izin user
  if (Cab && !isMmt && !po.isSpanduk && !CAB_BPB_JASA.includes(Cab))
    throw new Error(`Cabang ${Cab} tidak bisa membuat BPB Jasa.`);
  if (Cab && cabs && !cabs.includes(Cab))
    throw new Error("PO tsb bukan cabang anda.");
  if (po.isSpanduk) return saveSpanduk(data, userKode, isNew, { Cab });
  if (!SupKode) throw new Error("PO tidak valid.");
  if (!JumlahTerima || Number(JumlahTerima) <= 0)
    throw new Error("Jumlah Terima masih kosong.");
  if (!GdgpKode) throw new Error("Nama Gudang produksi harus diisi.");

  // PO Jasa MMT: jumlah terima tidak boleh melebihi sisa PO, PPN opsional
  let ppnAktif = 0;
  let ppnPersen = 0;
  if (isMmt) {
    ppnAktif = Number(data.StatusPpn) ? 1 : 0;
    ppnPersen = ppnAktif ? Number(data.PpnPersen) || 0 : 0;
    if (ppnAktif && !(ppnPersen > 0 && ppnPersen <= 100))
      throw new Error("Persen PPN tidak valid.");
  }

  // Validasi komponen (sesuai Delphi, pakai tgl cutoff 01-12-2024)
  const CUTOFF_DATE = new Date("2024-12-01");
  const tglSpk = data.TglSpk ? new Date(data.TglSpk) : null;
  const spkNomor = data.SpkNomor || "";

  if (!isMmt && tglSpk && tglSpk >= CUTOFF_DATE) {
    if (GdgpAsalKode === "GP001") {
      const ok = await cekKomponen(spkNomor, "POTONG");
      if (!ok)
        throw new Error("Komponen cutting belum di identifikasi pada SPK tsb.");
    }
    if (isCetak && GdgpAsalKode === "GP002") {
      const ok = await cekKomponen(spkNomor, "CETAK");
      if (!ok)
        throw new Error("Komponen cetak belum di identifikasi pada SPK tsb.");
    }
    if (isBordir && GdgpAsalKode === "GP014") {
      const ok = await cekKomponen(spkNomor, "BORDIR");
      if (!ok)
        throw new Error("Komponen bordir belum di identifikasi pada SPK tsb.");
    }
  }

  // Validasi J07 (CUTTING)
  const jasaKode = data.JasaKode || "";
  if (!isMmt && jasaKode === "J07") {
    if (!QtyBerat || Number(QtyBerat) === 0)
      throw new Error("Babaran tidak boleh kosong. Cek jumlah dan berat kain!");
    if (!Komponen) throw new Error("Komponen belum dipilih.");
    // Hitung selisih babaran
    const berat = Number(QtyBerat);
    const jml = Number(JumlahTerima);
    const std = Number(data.BabaranStd || 0);
    let babaran = 0;
    if (berat > 0 && jml > 0) {
      babaran = SatBerat === "KG" ? jml / berat : berat / jml;
    }
    const selisih = SatBerat === "KG" ? babaran - std : std - babaran;
    if (selisih < 0 && !Alasan?.trim())
      throw new Error("Babaran < Babaran standar. Alasan harus diisi.");
  }

  // Kalau sudah ada voucher: hanya boleh ubah data berat/babaran.
  // Jumlah terima & detail harus identik dengan yang tersimpan.
  let hanyaUbahBerat = false;
  if (!isNew && data.Nomor && (await cekStatusInv(data.Nomor))) {
    const [[lama]] = await db.query(
      `SELECT bpj_jumlah, bpj_po_nomor, bpj_sup_kode
       FROM tbpj_hdr WHERE bpj_nomor = ?`,
      [data.Nomor],
    );
    if (
      !lama ||
      Number(lama.bpj_jumlah) !== Number(JumlahTerima) ||
      lama.bpj_po_nomor !== PoNomor ||
      lama.bpj_sup_kode !== SupKode
    ) {
      throw new Error(
        "Sudah dibuat Voucher Pembayaran. Jumlah terima, PO, dan supplier tidak bisa diubah.",
      );
    }

    const [dtlLama] = await db.query(
      `SELECT bpjd_bhn_kode AS kode, bpjd_jumlah AS jumlah
       FROM tbpj_dtl WHERE bpjd_bpj_nomor = ?`,
      [data.Nomor],
    );
    const mapLama = new Map(dtlLama.map((r) => [r.kode, Number(r.jumlah)]));
    const mapBaru = new Map(
      Detail.filter((r) => r.kode && Number(r.jumlah) > 0).map((r) => [
        r.kode,
        Number(r.jumlah),
      ]),
    );
    const sama =
      mapLama.size === mapBaru.size &&
      [...mapLama].every(([k, v]) => mapBaru.get(k) === v);
    if (!sama) {
      throw new Error(
        "Sudah dibuat Voucher Pembayaran. Jumlah terima per komponen tidak bisa diubah.",
      );
    }
    if (isMmt) {
      const [[pl]] = await db.query(
        `SELECT bpj_status_ppn, bpj_ppn FROM tbpj_hdr WHERE bpj_nomor = ?`,
        [data.Nomor],
      );
      if (
        Number(pl.bpj_status_ppn) !== ppnAktif ||
        Number(pl.bpj_ppn) !== ppnPersen
      )
        throw new Error(
          "Sudah dibuat Voucher Pembayaran. PPN tidak bisa diubah.",
        );
    }
    hanyaUbahBerat = true;
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    // PO Jasa MMT: kunci baris PO lalu cek ulang sisa di dalam transaksi, supaya dua BPB
    // yang disimpan bersamaan tidak sama-sama lolos. BPB baru atas PO CLOSE ditolak.
    if (isMmt) {
      const [[kunci]] = await conn.query(
        `SELECT poe_jumlah AS jumlah, poe_status AS status
         FROM tpojasa_mmt_hdr WHERE poe_nomor = ? FOR UPDATE`,
        [PoNomor],
      );
      if (!kunci) throw new Error(`PO ${PoNomor} tidak ditemukan.`);
      if (isNew && kunci.status === "CLOSE")
        throw new Error(
          `PO ${PoNomor} sudah CLOSE. BPB baru tidak bisa dibuat. Buka kembali PO (batalkan centang Close PO pada BPB terakhir) bila masih ada yang diterima.`,
        );
      const [[sdh]] = await conn.query(
        `SELECT IFNULL(SUM(bpj_jumlah), 0) AS total FROM tbpj_hdr
         WHERE bpj_po_nomor = ? AND bpj_nomor <> ?`,
        [PoNomor, isNew ? "" : data.Nomor || ""],
      );
      const sisa = Number(kunci.jumlah) - Number(sdh.total);
      if (Number(JumlahTerima) > sisa + 0.0001)
        throw new Error(
          `Jumlah terima ${Number(JumlahTerima).toLocaleString("id-ID")} melebihi sisa PO (${sisa.toLocaleString("id-ID")}). Kurangi jumlah terima.`,
        );
    }

    let nomor = isNew ? await generateNomor(Tanggal, conn) : data.Nomor;

    if (hanyaUbahBerat) {
      await conn.query(
        `UPDATE tbpj_hdr SET
           bpj_nomaterial = ?, bpj_bhn_kode = ?,
           bpj_qty_berat  = ?, bpj_sat_berat = ?,
           bpj_komponen   = ?, bpj_alasan    = ?,
           date_modified  = NOW(), user_modified = ?
         WHERE bpj_nomor = ?`,
        [
          NoMaterial,
          BhnKode,
          Number(QtyBerat),
          SatBerat,
          Komponen,
          Alasan,
          userKode,
          nomor,
        ],
      );

      if (pin5Status === "ACC" && pin5Urut) {
        await conn.query(
          `UPDATE tspk_pin5 SET pin_dipakai = 'Y'
           WHERE pin_trs = 'BPB JASA' AND pin_nomor = ? AND pin_urut = ?`,
          [nomor, pin5Urut],
        );
      }

      await conn.commit();
      return nomor;
    }

    if (isNew) {
      await conn.query(
        `INSERT INTO tbpj_hdr
           (bpj_nomor, bpj_tanggal, bpj_po_nomor, bpj_sup_kode,
            bpj_jatuhtempo, bpj_jumlah, bpj_gdgp_kode, bpj_cab,
            bpj_supplier, bpj_nomaterial, bpj_bhn_kode,
            bpj_qty_berat, bpj_sat_berat,
            bpj_komponen, bpj_kelompok_tujuan, bpj_alasan,
            date_create, user_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [
          nomor,
          Tanggal,
          PoNomor,
          SupKode,
          Jatuhtempo,
          Number(JumlahTerima),
          GdgpKode,
          Cab,
          Supplier,
          NoMaterial,
          BhnKode,
          Number(QtyBerat),
          SatBerat,
          Komponen,
          KelompokTujuan,
          Alasan,
          userKode,
        ],
      );
    } else {
      await conn.query(
        `UPDATE tbpj_hdr SET
           bpj_tanggal    = ?, bpj_po_nomor   = ?, bpj_sup_kode   = ?,
           bpj_jatuhtempo = ?, bpj_jumlah     = ?, bpj_gdgp_kode  = ?,
           bpj_supplier   = ?, bpj_nomaterial  = ?, bpj_bhn_kode   = ?,
           bpj_qty_berat  = ?, bpj_sat_berat   = ?,
           bpj_komponen   = ?, bpj_kelompok_tujuan = ?, bpj_alasan = ?,
           date_modified  = NOW(), user_modified = ?
         WHERE bpj_nomor = ?`,
        [
          Tanggal,
          PoNomor,
          SupKode,
          Jatuhtempo,
          Number(JumlahTerima),
          GdgpKode,
          Supplier,
          NoMaterial,
          BhnKode,
          Number(QtyBerat),
          SatBerat,
          Komponen,
          KelompokTujuan,
          Alasan,
          userKode,
          nomor,
        ],
      );
    }

    // PPN BPB Jasa MMT (kolom bpj_status_ppn / bpj_ppn hanya dipakai PO MMT)
    if (isMmt) {
      await conn.query(
        `UPDATE tbpj_hdr SET bpj_status_ppn = ?, bpj_ppn = ? WHERE bpj_nomor = ?`,
        [ppnAktif, ppnPersen, nomor],
      );
    }

    // Delete + insert detail
    await conn.query(`DELETE FROM tbpj_dtl WHERE bpjd_bpj_nomor = ?`, [nomor]);

    // PO Jasa MMT tidak punya detail bahan: hanya header
    for (const row of isMmt ? [] : Detail) {
      if (!row.kode || Number(row.jumlah) <= 0) continue;
      // Status: Delay=0, True=1, Cancel=2
      const status =
        row.status === "True" ? 1 : row.status === "Cancel" ? 2 : 0;
      await conn.query(
        `INSERT INTO tbpj_dtl
           (bpjd_bpj_nomor, bpjd_bhn_kode, bpjd_jumlah, bpjd_bhn_satuan,
            bpjd_status, bpjd_bs_mitra, bpjd_bs, bpjd_bs_kain,
            bpjd_size, bpjd_spk, bpjd_gdgp_asal)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nomor,
          row.kode,
          Number(row.jumlah),
          row.satuan || "",
          status,
          Number(row.bs_mitra) || 0,
          Number(row.bs) || 0,
          Number(row.bs_kain) || 0,
          row.size || "",
          spkNomor,
          GdgpAsalKode || "",
        ],
      );
    }

    // Update status PO jika chkStatus
    // Sesuai Delphi: simpandata update pojh_status
    if (isMmt) {
      await syncStatusPoMmt(conn, PoNomor, !!data.StatusPo);
    } else if (data.StatusPo !== undefined) {
      await conn.query(
        `UPDATE tpojasa_hdr SET pojh_status = ? WHERE pojh_nomor = ?`,
        [data.StatusPo ? 1 : 0, PoNomor],
      );
    }

    // Tandai PIN5 ACC sudah dipakai
    if (pin5Status === "ACC" && pin5Urut) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai = 'Y'
         WHERE pin_trs = 'BPB JASA' AND pin_nomor = ? AND pin_urut = ?`,
        [nomor, pin5Urut],
      );
    }

    await conn.commit();
    return nomor;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── BPB Jasa Spanduk ──────────────────────────────────────────────────
// PO spanduk: tpojasa_spanduk_hdr/jasa/lain. Terima dicatat per jasa di
// tpojasa_spanduk_terima; bpj_jumlah = total pcs (jahit + lipat), bpj_nilai =
// nilai tagihan sebelum PPN (dibaca Voucher dan Daftar Hutang).
const KODE_DTL_SPANDUK = { JAHIT: "JASA-JAHIT", LIPAT: "JASA-LIPAT" };
const angkaBpb = (v) => Number(v) || 0;
const bulat2Bpb = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

// Nilai BPB = pcs terima per jasa x (nilai jasa PO / pcs jasa PO), ditambah
// biaya lain-lain PO secara proporsional terhadap nilai jasa yang diterima.
const hitungNilaiBpbSpanduk = (sp, terima) => {
  let pcs = 0;
  let nilaiJasa = 0;
  for (const j of sp.jasa) {
    const t = angkaBpb(terima[j.jasa]);
    pcs += t;
    if (j.pcs > 0) nilaiJasa += (t * j.nilai) / j.pcs;
  }
  const nilaiLain =
    sp.totalJasa > 0 ? (sp.totalLain * nilaiJasa) / sp.totalJasa : 0;
  return {
    pcs: bulat2Bpb(pcs),
    nilaiJasa: bulat2Bpb(nilaiJasa),
    nilaiLain: bulat2Bpb(nilaiLain),
    nilai: bulat2Bpb(nilaiJasa + nilaiLain),
  };
};

// null bila PO bukan PO Jasa Spanduk. nomorBpb = BPB yang sedang diedit ("" = baru):
// terimanya tidak dihitung sebagai "sudah".
const getSpandukBpb = async (poNomor, nomorBpb = "", conn = db) => {
  const [[sph]] = await conn.query(
    `SELECT sph_spk_panjang AS panjang, sph_total_jasa AS totalJasa,
            sph_total_lain AS totalLain, sph_total AS total
     FROM tpojasa_spanduk_hdr WHERE sph_nomor = ?`,
    [poNomor],
  );
  if (!sph) return null;
  const [jasa] = await conn.query(
    `SELECT j.spj_jasa AS jasa, j.spj_pcs AS pcs, j.spj_nilai AS nilai,
       j.spj_tarif_dasar AS tarif_dasar, j.spj_tarif_listrik AS tarif_listrik,
       j.spj_pjg_tambah AS pjg_tambah, j.spj_pcs_tambah AS pcs_tambah,
       j.spj_tarif_tambah AS tarif_tambah, j.spj_pcs_tali AS pcs_tali,
       j.spj_tarif_tali AS tarif_tali, j.spj_jml_plong AS jml_plong,
       j.spj_pcs_plong AS pcs_plong, j.spj_tarif_plong AS tarif_plong,
       IFNULL((SELECT SUM(t.spt_jumlah) FROM tpojasa_spanduk_terima t
               INNER JOIN tbpj_hdr b ON b.bpj_nomor = t.spt_bpj_nomor
               WHERE b.bpj_po_nomor = ? AND t.spt_jasa = j.spj_jasa
                 AND b.bpj_nomor <> ?), 0) AS sudah,
       IFNULL((SELECT SUM(t.spt_jumlah) FROM tpojasa_spanduk_terima t
               WHERE t.spt_bpj_nomor = ? AND t.spt_jasa = j.spj_jasa), 0) AS terima
     FROM tpojasa_spanduk_jasa j
     WHERE j.spj_nomor = ? ORDER BY j.spj_jasa`,
    [poNomor, nomorBpb, nomorBpb, poNomor],
  );
  const [lain] = await conn.query(
    `SELECT spl_nourut AS nourut, spl_nama AS nama, spl_jumlah AS jumlah,
            spl_nominal AS nominal
     FROM tpojasa_spanduk_lain WHERE spl_nomor = ? ORDER BY spl_nourut`,
    [poNomor],
  );
  const out = {
    panjang: angkaBpb(sph.panjang),
    totalJasa: angkaBpb(sph.totalJasa),
    totalLain: angkaBpb(sph.totalLain),
    total: angkaBpb(sph.total),
    jasa: jasa.map((j) => {
      const pcs = angkaBpb(j.pcs);
      const nilai = angkaBpb(j.nilai);
      const sudah = angkaBpb(j.sudah);
      return {
        jasa: j.jasa,
        pcs,
        nilai,
        tarif: pcs > 0 ? Math.round((nilai / pcs) * 10000) / 10000 : 0,
        sudah,
        terima: angkaBpb(j.terima),
        sisa: Math.max(pcs - sudah, 0),
      };
    }),
    lain: lain.map((l) => ({
      nourut: Number(l.nourut),
      nama: l.nama,
      jumlah: angkaBpb(l.jumlah),
      nominal: angkaBpb(l.nominal),
    })),
  };
  const terimaJasa = Object.fromEntries(
    out.jasa.map((j) => [j.jasa, j.terima]),
  );
  out.nilaiBpb = hitungNilaiBpbSpanduk(out, terimaJasa);

  // Rincian upah per komponen (sama dengan cetak PO). Nilai BPB = nilai PO x
  // (pcs terima / pcs jasa); biaya lain ikut rasio nilai jasa yang diterima.
  const rincian = [];
  const tambahRincian = (kode, uraian, qty, tarif, pcsJasa) => {
    const q = angkaBpb(qty);
    const t = angkaBpb(tarif);
    if (q <= 0) return;
    rincian.push({
      jasa: kode,
      uraian,
      qty: q,
      tarif: t,
      nilaiPo: q * t,
      perPcs: pcsJasa > 0 ? (q * t) / pcsJasa : 0,
    });
  };
  for (const j of jasa) {
    const pcs = angkaBpb(j.pcs);
    if (j.jasa === "JAHIT") {
      tambahRincian("JAHIT", "Upah jahit", pcs, j.tarif_dasar, pcs);
      tambahRincian("JAHIT", "Upah listrik (jahit)", pcs, j.tarif_listrik, pcs);
      tambahRincian(
        "JAHIT",
        `Jahit tambahan (panjang tambah ${angkaBpb(j.pjg_tambah)})`,
        j.pcs_tambah,
        j.tarif_tambah,
        pcs,
      );
      tambahRincian("JAHIT", "Tambah tali", j.pcs_tali, j.tarif_tali, pcs);
    } else {
      tambahRincian("LIPAT", "Upah lipat", pcs, j.tarif_dasar, pcs);
      tambahRincian("LIPAT", "Upah listrik (lipat)", pcs, j.tarif_listrik, pcs);
      tambahRincian(
        "LIPAT",
        `Plong / kemplong (${Number(j.jml_plong) || 0} plong)`,
        j.pcs_plong,
        j.tarif_plong,
        pcs,
      );
    }
  }
  for (const l of lain) tambahRincian("LAIN", l.nama, l.jumlah, l.nominal, 0);

  const rasioLain =
    out.totalJasa > 0 ? out.nilaiBpb.nilaiJasa / out.totalJasa : 0;
  out.rincian = rincian.map((r) => {
    const pcsJasa = out.jasa.find((j) => j.jasa === r.jasa)?.pcs || 0;
    const rasio =
      r.jasa === "LAIN"
        ? rasioLain
        : pcsJasa > 0
          ? (terimaJasa[r.jasa] || 0) / pcsJasa
          : 0;
    return { ...r, qtyBpb: r.qty * rasio, nilai: bulat2Bpb(r.nilaiPo * rasio) };
  });
  return out;
};

// Samakan pojd_jumlah_terima / pojd_status baris pelacak di tpojasa_dtl dengan
// terima BPB. kecualiBpj = BPB yang sedang dihapus.
const syncDtlTerimaSpanduk = async (conn, poNomor, kecualiBpj = "") => {
  const [jasa] = await conn.query(
    `SELECT spj_jasa AS jasa, spj_pcs AS pcs
     FROM tpojasa_spanduk_jasa WHERE spj_nomor = ?`,
    [poNomor],
  );
  if (!jasa.length) return;
  const [rows] = await conn.query(
    `SELECT t.spt_jasa AS jasa, SUM(t.spt_jumlah) AS terima
     FROM tpojasa_spanduk_terima t
     INNER JOIN tbpj_hdr b ON b.bpj_nomor = t.spt_bpj_nomor
     WHERE b.bpj_po_nomor = ? AND b.bpj_nomor <> ?
     GROUP BY t.spt_jasa`,
    [poNomor, kecualiBpj],
  );
  const peta = new Map(rows.map((r) => [r.jasa, angkaBpb(r.terima)]));
  for (const j of jasa) {
    const terima = peta.get(j.jasa) || 0;
    await conn.query(
      `UPDATE tpojasa_dtl SET pojd_jumlah_terima = ?, pojd_status = ?
       WHERE pojd_pojh_nomor = ? AND pojd_bhn_kode = ?`,
      [
        terima,
        terima >= angkaBpb(j.pcs) ? 1 : 0,
        poNomor,
        KODE_DTL_SPANDUK[j.jasa],
      ],
    );
  }
};

// Dipanggil sebelum DELETE tbpj_hdr (tidak ada FK ke tpojasa_spanduk_terima).
// Aman untuk BPB non-spanduk (tidak ada baris yang terhapus).
const hapusTerimaSpanduk = async (conn, nomor) => {
  const [[b]] = await conn.query(
    `SELECT bpj_po_nomor AS po FROM tbpj_hdr WHERE bpj_nomor = ?`,
    [nomor],
  );
  await conn.query(
    `DELETE FROM tpojasa_spanduk_terima WHERE spt_bpj_nomor = ?`,
    [nomor],
  );
  if (b?.po) await syncDtlTerimaSpanduk(conn, b.po, nomor);
};

const saveSpanduk = async (data, userKode, isNew, { Cab }) => {
  const {
    Tanggal,
    PoNomor,
    Jatuhtempo,
    TerimaRows = [],
    pin5Status = "",
    pin5Urut = null,
  } = data;
  if (!Tanggal) throw new Error("Tanggal wajib diisi.");
  if (!isNew && !data.Nomor) throw new Error("Nomor BPB wajib.");
  if (!isNew && (await cekStatusInv(data.Nomor)))
    throw new Error(
      "Sudah dibuat Voucher Pembayaran. BPB Jasa Spanduk tidak bisa diubah.",
    );

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    // Kunci PO supaya dua BPB yang disimpan bersamaan tidak sama-sama lolos
    const [[po]] = await conn.query(
      `SELECT pojh_status AS status, pojh_sup_kode AS sup,
              pojh_gdgp_kode AS gdgp
       FROM tpojasa_hdr WHERE pojh_nomor = ? FOR UPDATE`,
      [PoNomor],
    );
    if (!po) throw new Error(`PO ${PoNomor} tidak ditemukan.`);
    // Spanduk: gudang tujuan = gudang PO (GP036), tidak diinput user
    const GdgpKode = po.gdgp;
    if (!GdgpKode)
      throw new Error(`PO ${PoNomor} tidak punya gudang produksi.`);
    if (isNew && Number(po.status) === 1)
      throw new Error(`PO ${PoNomor} sudah CLOSE. BPB baru tidak bisa dibuat.`);

    if (!isNew) {
      const [[lama]] = await conn.query(
        `SELECT bpj_po_nomor AS po FROM tbpj_hdr WHERE bpj_nomor = ? FOR UPDATE`,
        [data.Nomor],
      );
      if (!lama) throw new Error("BPB tidak ditemukan.");
      if (lama.po !== PoNomor)
        throw new Error("PO pada BPB tidak bisa diubah.");
    }

    const sp = await getSpandukBpb(PoNomor, isNew ? "" : data.Nomor, conn);
    if (!sp) throw new Error(`PO ${PoNomor} bukan PO Jasa Spanduk.`);

    const terima = Object.fromEntries(sp.jasa.map((j) => [j.jasa, 0]));
    for (const r of TerimaRows) {
      const kode = String(r.jasa || "").toUpperCase();
      if (!(kode in terima))
        throw new Error(`Jasa ${kode || "-"} tidak ada di PO ini.`);
      const n = bulat2Bpb(r.jumlah);
      if (n < 0) throw new Error(`Jumlah terima ${kode} tidak valid.`);
      terima[kode] += n;
    }
    for (const j of sp.jasa) {
      if (terima[j.jasa] > j.sisa + 0.0001)
        throw new Error(
          `Terima ${j.jasa} ${terima[j.jasa].toLocaleString("id-ID")} melebihi sisa PO (${j.sisa.toLocaleString("id-ID")}).`,
        );
    }
    const h = hitungNilaiBpbSpanduk(sp, terima);
    if (!(h.pcs > 0)) throw new Error("Jumlah Terima masih kosong.");

    let nomor = isNew ? await generateNomor(Tanggal, conn, "BJS") : data.Nomor;
    if (isNew) {
      await conn.query(
        `INSERT INTO tbpj_hdr
           (bpj_nomor, bpj_tanggal, bpj_po_nomor, bpj_sup_kode,
            bpj_jatuhtempo, bpj_jumlah, bpj_nilai, bpj_gdgp_kode, bpj_cab,
            bpj_supplier, bpj_nomaterial, bpj_bhn_kode,
            bpj_qty_berat, bpj_sat_berat,
            bpj_komponen, bpj_kelompok_tujuan, bpj_alasan,
            date_create, user_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', 0, '', '', '', '', NOW(), ?)`,
        [
          nomor,
          Tanggal,
          PoNomor,
          po.sup,
          Jatuhtempo || Tanggal,
          h.pcs,
          h.nilai,
          GdgpKode,
          Cab,
          userKode,
        ],
      );
    } else {
      await conn.query(
        `UPDATE tbpj_hdr SET
           bpj_tanggal = ?, bpj_jatuhtempo = ?, bpj_jumlah = ?, bpj_nilai = ?,
           bpj_gdgp_kode = ?, date_modified = NOW(), user_modified = ?
         WHERE bpj_nomor = ?`,
        [
          Tanggal,
          Jatuhtempo || Tanggal,
          h.pcs,
          h.nilai,
          GdgpKode,
          userKode,
          nomor,
        ],
      );
    }

    await conn.query(
      `DELETE FROM tpojasa_spanduk_terima WHERE spt_bpj_nomor = ?`,
      [nomor],
    );
    for (const j of sp.jasa) {
      if (!(terima[j.jasa] > 0)) continue;
      await conn.query(
        `INSERT INTO tpojasa_spanduk_terima (spt_bpj_nomor, spt_jasa, spt_jumlah)
         VALUES (?, ?, ?)`,
        [nomor, j.jasa, terima[j.jasa]],
      );
    }
    await syncDtlTerimaSpanduk(conn, PoNomor);

    if (data.StatusPo !== undefined) {
      await conn.query(
        `UPDATE tpojasa_hdr SET pojh_status = ? WHERE pojh_nomor = ?`,
        [data.StatusPo ? 1 : 0, PoNomor],
      );
    }

    if (pin5Status === "ACC" && pin5Urut) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai = 'Y'
         WHERE pin_trs = 'BPB JASA' AND pin_nomor = ? AND pin_urut = ?`,
        [nomor, pin5Urut],
      );
    }

    await conn.commit();
    return nomor;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = {
  hapusTerimaSpanduk,
  getSpandukBpb,
  generateNomor,
  getDataPO,
  getDataRealisasiMinta,
  getKomponenList,
  getBabaranStd,
  getKelompokTujuan,
  cekKomponen,
  cekStatusInv,
  getById,
  save,
  syncStatusPoMmt,
};
