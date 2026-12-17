const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");
const { assertBolehPosting, sqlTanpaInduk } = require("../postingGuardService");
const {
  assertBkkBelumDiklaim,
  assertTidakKeKasKlaim,
} = require("../piutang/klaimKasKecilGuardService");
const {
  getRekapPanggilOptions,
  getRekapPanggilRows,
  SQL_NOMINAL_VOUCHER,
  getVoucherNomor,
  getKlaimKasKecilOptions,
  ambilSupplierKlaim,
  pastikanNominalBkk,
  postingBiayaManual,
} = require("../pembelian/pengajuanTransferFormService");
const {
  kunciItemPengajuanDanaBbk,
  getItemPengajuanDanaBbk,
  PGJ_BBK_MULAI,
  getInsentifBbk,
  kunciInsentifBbk,
  getInsentifBbkTerpakai,
  lepasInsentif,
  lepasInsentifBbk,
  tandaiInsentifBbk,
} = require("../pembelian/uangMukaService");

// ── Account header BBK (A-112 atau rek_kol_id=12) ─────────────────────
const getAccountOptions = async (cabang) => {
  let where;
  const params = [];
  if (cabang === "P01" || cabang === "HO-") {
    where = `(LEFT(rek_kode,5)='A-112' OR rek_kol_id=12)`;
  } else {
    where = `rek_cabang = ?`;
    params.push(cabang);
  }

  const [rows] = await db.query(
    `SELECT rek_kode AS kode, rek_nama AS nama, rek_cabang AS cabang
     FROM finance.trekening WHERE ${where} ORDER BY rek_kode`,
    params,
  );
  return rows;
};

// ── Account detail (semua) ────────────────────────────────────────────
const getAccountAll = async () => {
  const [rows] = await db.query(
    `SELECT rek_kode AS kode, rek_nama AS nama, rek_cabang AS cabang
     FROM finance.trekening WHERE rek_isaktif = 0${sqlTanpaInduk()} ORDER BY rek_kode`,
  );
  return rows;
};

// ── Keterangan dari tjenisbayar ───────────────────────────────────────
const getKeteranganOptions = async () => {
  const [rows] = await db.query(
    `SELECT jenisbayar AS nama FROM finance.tjenisbayar ORDER BY jenisbayar`,
  );
  return rows;
};

// ── Cost center ───────────────────────────────────────────────────────
const getCostCenterOptions = async () => {
  const [rows] = await db.query(
    `SELECT cc_kode AS kode, cc_nama AS nama FROM finance.tcostcenter ORDER BY cc_nama`,
  );
  return rows;
};

// ── Detail CC ─────────────────────────────────────────────────────────
const getDcOptions = async (cckode) => {
  const [rows] = await db.query(
    `SELECT dc_kode AS kode, dc_nama AS nama
     FROM finance.tcostcenteritem WHERE dc_kode = ? ORDER BY dc_nama`,
    [cckode],
  );
  return rows;
};

// ── Supplier — kencanaprint adalah DB lokal MANKSI sendiri, jadi
// prefix eksplisit yang ada di referensi Finance dibuang (sama pola
// dengan bkkFormService.getSupplierOptions). Bedanya dari BKK: di sini
// bank/rekening/atasnama langsung dibawa satu query, tidak ada
// getSupplierDetail terpisah.
const getSupplierOptions = async (search = "") => {
  const [rows] = await db.query(
    `SELECT sup_kode AS kode, sup_nama AS nama,
            supd_bank AS bank, supd_rekening AS rekening,
            supd_atasnama AS atasnama
     FROM tsupplier
     LEFT JOIN tsupplieritem ON supd_kode = sup_kode
     WHERE sup_aktif = 'Y' AND (sup_nama LIKE ? OR sup_kode LIKE ?)
     ORDER BY sup_nama LIMIT 50`,
    [`%${search}%`, `%${search}%`],
  );
  return rows;
};

// ── Generate nomor otomatis BBK ───────────────────────────────────────
const getMaxNomor = async (cabang, conn) => {
  const prefix = `${cabang}-BBK.${new Date().getFullYear()}.`;
  const [[row]] = await (conn || db).query(
    `SELECT IFNULL(MAX(CAST(RIGHT(jur_no,5) AS UNSIGNED)),0) AS max_val
     FROM finance.tjurnal WHERE jur_no LIKE ?`,
    [`${prefix}%`],
  );
  return `${prefix}${String(Number(row.max_val) + 1).padStart(5, "0")}`;
};

// ── Nomor otomatis BKM/BBM — BBK pakai RIGHT(jur_no, CHAR_LENGTH(?))
// bukan MID(jur_no,3,18) seperti BKK, dipertahankan apa adanya sesuai
// referensi (logika matching-nya berbeda, bukan salah ketik).
const getNomorOtomatis = async (bbkNomor, localNn, conn) => {
  const [[row]] = await (conn || db).query(
    `SELECT IFNULL(MAX(CAST(LEFT(jur_no,2) AS UNSIGNED)),0) AS max_val
     FROM finance.tjurnal
     WHERE jur_otomatis=1
       AND RIGHT(jur_no, CHAR_LENGTH(?)) = ?`,
    [bbkNomor, bbkNomor],
  );
  return String(100 + localNn + Number(row.max_val)).slice(-2) + bbkNomor;
};

// ── Load form edit ────────────────────────────────────────────────────
const getDetailForm = async (nomor) => {
  const [rows] = await db.query(
    `
    SELECT h.jur_no, DATE_FORMAT(h.jur_tanggal,'%Y-%m-%d') AS jur_tanggal,
      h.jur_rek_kode, h.jur_penerima, h.jur_nota, h.jur_cabang,
      h.jur_keterangan,
      (SELECT e.rek_nama FROM finance.trekening e WHERE e.rek_kode=h.jur_rek_kode) AS reknama,
      d.jurd_nourut, d.jurd_trs, d.jurd_rek_kode AS det_rek_kode,
      d.jurd_uraian, d.jurd_debet,
      r.rek_nama AS det_reknama,
      d.jurd_cc_kode, c.cc_nama,
      d.jurd_dcnama,
      d.jurd_sup_kode, d.jurd_sup_nama,
      d.jurd_bank, d.jurd_rekening, d.jurd_atasnama,
      d.jurd_satuan,d.jurd_qty,d.jurd_harga,d.jurd_mb,d.jurd_brg_kode,d.jurd_ref,
      m.mb_jenis,m.mb_cab
    FROM finance.tjurnal h
    LEFT JOIN finance.tjurnalitem d ON d.jurd_jur_no = h.jur_no
    LEFT JOIN finance.trekening r ON r.rek_kode = d.jurd_rek_kode
    LEFT JOIN finance.tcostcenter c ON c.cc_kode = d.jurd_cc_kode
    LEFT JOIN tgarmenmintabeli_hdr m ON m.mb_nomor=d.jurd_mb
    WHERE d.jurd_trs = 'BBK' AND h.jur_no = ?
    ORDER BY d.jurd_nourut
  `,
    [nomor],
  );

  if (rows.length === 0) throw new Error("Nomor BBK tersebut belum ada.");

  const h = rows[0];
  const detail = rows
    .filter((r) => r.jurd_uraian)
    .map((r) => ({
      no: r.jurd_nourut,
      uraian: r.jurd_uraian,
      total: Number(r.jurd_debet),
      rekkode: r.det_rek_kode || "",
      reknama: r.det_reknama || "",
      cckode: r.jurd_cc_kode || 0,
      ccnama: r.cc_nama || "",
      dcnama: r.jurd_dcnama || "",
      dckode: r.jurd_cc_kode || 0,
      mb: r.jurd_mb || "",
      kdbrg: r.jurd_brg_kode || "",
      vou: String(r.jurd_ref || "").startsWith("VOU|")
        ? String(r.jurd_ref).slice(4)
        : "",
      klaim: (r.jurd_ref || "").startsWith("KLM|") ? r.jurd_ref.slice(4) : "",
      pgj: String(r.jurd_ref || "").startsWith("PGJ|")
        ? String(r.jurd_ref).slice(4)
        : "",
      ins: String(r.jurd_ref || "").startsWith("INS|")
        ? String(r.jurd_ref).slice(4)
        : "",
      satuan: r.jurd_satuan || "",
      qty: Number(r.jurd_qty),
      harga: Number(r.jurd_harga),
      // ── Kolom supplier (BBK punya, BKK tidak) ──
      kdsup: r.jurd_sup_kode || "",
      supplier: r.jurd_sup_nama || "",
      bank: r.jurd_bank || "",
      rekening: r.jurd_rekening || "",
      atasnama: r.jurd_atasnama || "",
    }));

  return {
    nomor: h.jur_no,
    tanggal: h.jur_tanggal,
    rek_kode: h.jur_rek_kode,
    rek_nama: h.reknama || "",
    penerima: h.jur_penerima || "",
    nota: h.jur_nota || "",
    keterangan: h.jur_keterangan || "",
    cabang: h.jur_cabang,
    cabang_old: h.jur_cabang,
    detail,
  };
};

// SEMENTARA: pengecekan tutup buku BBK dimatikan sampai tanggal ini
// (inklusif, format YYYY-MM-DD). Lewat tanggal ini otomatis aktif lagi.
const BYPASS_TUTUP_BUKU_SAMPAI = "2026-11-30";

const bypassTutupBukuAktif = () => {
  const n = new Date();
  const hariIni = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  return hariIni <= BYPASS_TUTUP_BUKU_SAMPAI;
};

// Periode tertutup untuk satu tanggal (manual override menang).
const periodeTertutup = async (tgl, cid = "BBK") => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const limitDate = await tutupBukuService.getTanggalTutupBukuUntukTanggal(tgl);
  limitDate.setHours(0, 0, 0, 0);
  const zCloseManual = await tutupBukuService.getManualTutupBuku(cid);
  if (zCloseManual) {
    zCloseManual.setHours(0, 0, 0, 0);
    return new Date(tgl) < zCloseManual;
  }
  return limitDate < today;
};

// Label jenis voucher untuk uraian. Lengkapi sesuai hasil query voud_type;
// tipe yang belum terdaftar tampil apa adanya.
const LABEL_JENIS_VOUCHER = {
  BPB: "BPB Bahan",
  BPJ: "BPB Jasa",
  MMT: "BPB MMT",
  BPE: "BPB PO Ext MMT",
  POJ: "PO Jasa MMT",
  BPG: "BPB Non Bahan",
  POL: "Rekap Belanja",
  POB: "PO Bahan",
  PON: "PO Non Bahan",
  RES: "Resi Surat Jalan",
};

const uraianVoucher = (info, nomor) => {
  const jenis = [
    ...new Set(
      String(info?.jenis || "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => LABEL_JENIS_VOUCHER[t] || t),
    ),
  ].join(" / ");
  const label = jenis || "Pembayaran voucher";
  return info?.supplier ? `${label} (${info.supplier})` : `${label} ${nomor}`;
};

const ambilInfoUraianVoucher = async (conn, nomors) => {
  const daftar = [
    ...new Set(nomors.map((n) => String(n).trim()).filter(Boolean)),
  ];
  if (!daftar.length) return new Map();
  const [rows] = await conn.query(
    `SELECT h.vou_nomor AS nomor, IFNULL(s.sup_nama, '') AS supplier,
            (SELECT GROUP_CONCAT(DISTINCT v.voud_type)
             FROM tvoucher_dtl v WHERE v.voud_vou_nomor = h.vou_nomor) AS jenis
     FROM tvoucher_hdr h
     LEFT JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
     WHERE h.vou_nomor IN (?)`,
    [daftar],
  );
  return new Map(rows.map((r) => [r.nomor, r]));
};

const getRekapPanggilRowsBbk = async (rekapNomor) => {
  const rows = await getRekapPanggilRows(rekapNomor);
  const info = await ambilInfoUraianVoucher(
    db,
    rows.filter((r) => r.jenis === "VOU").map((r) => r.trs),
  );
  return rows.map((r) =>
    r.jenis === "VOU"
      ? { ...r, uraian: uraianVoucher(info.get(r.trs), r.trs) }
      : r,
  );
};

// ── Baris dari Rekap Pembayaran (voucher) ─────────────────────────────
// Server memastikan: voucher ada, supplier sama, belum dipakai dokumen
// lain (PJT/BBK lain), sisa > 0. Nominal diambil dari sisa voucher di
// server, bukan dari klien. Link milik BBK ini sendiri tidak dihitung.
const validasiVoucherRekap = async (conn, baris, nomorSendiri) => {
  if (!baris.length) return [];
  const daftar = baris.map((d) => String(d.vou).trim());
  if (new Set(daftar).size !== daftar.length)
    throw new Error("Ada voucher yang diinput lebih dari satu kali.");

  const [vou] = await conn.query(
    `SELECT h.vou_nomor AS nomor, h.vou_sup_kode AS sup,
            ${SQL_NOMINAL_VOUCHER} AS nominal
     FROM tvoucher_hdr h
     WHERE h.vou_nomor IN (?)
     FOR UPDATE`,
    [daftar],
  );
  const peta = new Map(vou.map((v) => [v.nomor, v]));

  const sqlPakai = nomorSendiri
    ? `SELECT vou_nomor, vou_link FROM bayar_debet_detail
       WHERE vou_nomor IN (?) AND NOT (vou_link <=> ?)`
    : `SELECT vou_nomor, vou_link FROM bayar_debet_detail
       WHERE vou_nomor IN (?)`;
  const [lain] = await conn.query(
    sqlPakai,
    nomorSendiri ? [daftar, nomorSendiri] : [daftar],
  );
  const dipakai = new Map(lain.map((r) => [r.vou_nomor, r.vou_link]));

  const hasil = [];
  for (const d of baris) {
    const v = peta.get(String(d.vou).trim());
    if (!v) throw new Error(`Voucher ${d.vou} tidak ditemukan.`);
    if (dipakai.has(v.nomor)) {
      const link = dipakai.get(v.nomor);
      throw new Error(
        `Voucher ${v.nomor} sudah dibayar/diajukan${link ? ` di ${link}` : ""}.`,
      );
    }
    if (
      String(d.kdsup ?? d.supkode ?? "").trim() !== String(v.sup || "").trim()
    )
      throw new Error(
        `Supplier baris ${v.nomor} tidak sama dengan supplier voucher (${v.sup}).`,
      );
    const nilai = Number(v.nominal) || 0;
    if (!(nilai > 0.005))
      throw new Error(`Voucher ${v.nomor} tidak punya sisa untuk dibayar.`);

    // Nominal dikunci ke sisa voucher; jurd_mb harus kosong (trigger stok).
    d.vou = v.nomor;
    d.qty = 1;
    d.harga = nilai;
    d.total = nilai;
    d.mb = "";
    d.kdbrg = "";
    d.pck = "";
    hasil.push({ nomor: v.nomor, nilai });
  }
  return hasil;
};

// Lepas semua tautan voucher milik satu BBK (edit, hapus).
const lepasTautanVoucher = async (conn, nomorBbk) => {
  const [byr] = await conn.query(
    `SELECT DISTINCT nomor FROM bayar_debet_detail WHERE vou_link = ?`,
    [nomorBbk],
  );
  if (!byr.length) return;
  await conn.query(`DELETE FROM bayar_debet_detail WHERE vou_link = ?`, [
    nomorBbk,
  ]);
  await conn.query(
    `DELETE FROM bayar_debet
     WHERE kode = 'BT' AND nomor IN (?)
       AND nomor NOT IN (SELECT nomor FROM bayar_debet_detail)`,
    [byr.map((r) => r.nomor)],
  );
};

// Tandai voucher "sudah dibayar" (dipakai BBK dan BKK).
const pasangTautanVoucher = async (
  conn,
  { dataVou, tanggal, rekKode, user, nomorDok, label },
) => {
  if (!dataVou.length) return;
  const byr = await getVoucherNomor(tanggal, conn);
  const nilaiTotal = dataVou.reduce((s, v) => s + v.nilai, 0);
  await conn.query(
    `INSERT INTO bayar_debet
       (nomor, kode, tanggal, tanggal_tempo, account, notes, kodeuser, total)
     VALUES (?, 'BT', ?, ?, ?, ?, ?, ?)`,
    [
      byr,
      tanggal,
      tanggal,
      rekKode,
      `${label} ${nomorDok}`,
      user.kode,
      nilaiTotal,
    ],
  );
  for (const v of dataVou) {
    await conn.query(
      `INSERT INTO bayar_debet_detail (nomor, vou_nomor, vou_link, nilai)
       VALUES (?, ?, ?, ?)`,
      [byr, v.nomor, nomorDok, v.nilai],
    );
  }
};

// ── Klaim Kas Kecil dipanggil ke BBK ──────────────────────────────────
const getKlaimBbkOptions = (search = "", bbkNomor = "") =>
  getKlaimKasKecilOptions(search, "", bbkNomor, "BBK");

// Definisi "belum dibayar" sama dengan F2 Pengajuan Transfer: belum ada di
// bayar_debet_detail. Voucher yang tautannya milik BBK yang sedang diedit
// tetap muncul. Rekap dicari terpisah (hindari collation mismatch lintas tabel).
const getVoucherBbkOptions = async (search = "", bbkNomor = "") => {
  const kata = `%${String(search || "").trim()}%`;
  const sendiri = String(bbkNomor || "");
  const [rows] = await db.query(
    `SELECT h.vou_nomor AS nomor,
            DATE_FORMAT(h.vou_tanggal,'%Y-%m-%d') AS tanggal,
            h.vou_sup_kode AS supKode,
            IFNULL(s.sup_nama,'') AS supplier,
            ${SQL_NOMINAL_VOUCHER} AS nominal,
            h.vou_status_realisasi AS statusReal
     FROM tvoucher_hdr h
     INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
     WHERE NOT EXISTS (
         SELECT 1 FROM bayar_debet_detail b
         WHERE b.vou_nomor = h.vou_nomor
           AND (? = '' OR IFNULL(b.vou_link, '') <> ?)
       )
       AND (h.vou_nomor LIKE ? OR s.sup_nama LIKE ? OR h.vou_sup_kode LIKE ?)
     HAVING nominal > 0.005
     ORDER BY h.vou_tanggal DESC, h.vou_nomor DESC
     LIMIT 200`,
    [sendiri, sendiri, kata, kata, kata],
  );
  if (!rows.length) return [];

  const [rekap] = await db.query(
    `SELECT d.rkbd_vou_nomor AS vou,
            GROUP_CONCAT(DISTINCT d.rkbd_nomor ORDER BY d.rkbd_nomor
                         SEPARATOR ', ') AS rekapNomor
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr rh
       ON rh.rkb_nomor = d.rkbd_nomor AND rh.rkb_status = 'AKTIF'
     WHERE d.rkbd_vou_nomor IN (?)
     GROUP BY d.rkbd_vou_nomor`,
    [rows.map((r) => r.nomor)],
  );
  const petaRekap = new Map(rekap.map((r) => [r.vou, r.rekapNomor]));

  const [bank] = await db.query(
    `SELECT supd_kode AS kode, supd_bank AS bank, supd_rekening AS rekening,
            supd_atasnama AS atasnama
     FROM tsupplieritem
     WHERE supd_kode IN (?)
     ORDER BY supd_kode, supd_bank`,
    [[...new Set(rows.map((r) => r.supKode))].concat(["-"])],
  );
  const petaBank = new Map();
  for (const b of bank) {
    const arr = petaBank.get(b.kode) || [];
    arr.push(b);
    petaBank.set(b.kode, arr);
  }

  const infoUraian = await ambilInfoUraianVoucher(
    db,
    rows.map((r) => r.nomor),
  );

  return rows.map((r) => {
    const daftar = petaBank.get(r.supKode) || [];
    const b = daftar[0];
    return {
      trs: r.nomor,
      uraian: uraianVoucher(infoUraian.get(r.nomor), r.nomor),
      tanggal: r.tanggal,
      kode: r.supKode,
      nama: r.supplier,
      bank: b?.bank || "",
      rekening: b?.rekening || "",
      atasnama: b?.atasnama || "",
      nominal: Number(r.nominal),
      rekapNomor: petaRekap.get(r.nomor) || "",
      sudahRealisasi:
        r.statusReal !== null &&
        r.statusReal !== "0" &&
        Number(r.statusReal) !== 0,
      cekRekening:
        daftar.length === 0 ? "KOSONG" : daftar.length > 1 ? "BANYAK" : "",
    };
  });
};

// Dipanggil SEBELUM penulisan apa pun ke tabel Finance (MyISAM, tanpa rollback).
// Mengunci baris klaim (InnoDB) sampai commit/rollback, memvalidasi, lalu
// menormalkan baris dari data server (akun, nominal, supplier tidak dipercaya
// dari klien).
const validasiKlaimBbk = async (
  conn,
  baris,
  { rekHeader, cabang, nomorSendiri },
) => {
  if (cabang !== "P01")
    throw new Error("Klaim Kas Kecil hanya bisa dibayar dari BBK cabang P01.");

  const sudah = new Set();
  for (const d of baris) {
    const nomorKlaim = String(d.klaim || "").trim();
    if (!nomorKlaim) throw new Error("Nomor klaim pada baris tidak valid.");
    if (d.vou || d.mb)
      throw new Error(
        `Baris klaim ${nomorKlaim} tidak boleh digabung dengan voucher/Minta Beli.`,
      );
    if (sudah.has(nomorKlaim))
      throw new Error(`Klaim ${nomorKlaim} diinput lebih dari satu kali.`);
    sudah.add(nomorKlaim);

    const [[k]] = await conn.query(
      `SELECT kkh_nomor, kkh_status, kkh_total, kkh_rek_tujuan, kkh_bbk_nomor
       FROM tklaim_kaskecil_hdr WHERE kkh_nomor = ? FOR UPDATE`,
      [nomorKlaim],
    );
    if (!k) throw new Error(`Klaim ${nomorKlaim} tidak ditemukan.`);
    if (k.kkh_status !== "AKTIF")
      throw new Error(`Klaim ${k.kkh_nomor} sudah dibatalkan.`);
    if (k.kkh_bbk_nomor && k.kkh_bbk_nomor !== nomorSendiri)
      throw new Error(
        `Klaim ${k.kkh_nomor} sudah dibayar lewat BBK ${k.kkh_bbk_nomor}.`,
      );
    if (rekHeader === k.kkh_rek_tujuan)
      throw new Error(
        `Account header BBK tidak boleh sama dengan kas kecil tujuan (${k.kkh_rek_tujuan}).`,
      );

    const [[pjt]] = await conn.query(
      `SELECT ptd_nomor FROM finance.tpengajuan_transfer_dtl
       WHERE ptd_trs = ? AND ptd_batal = '' LIMIT 1`,
      [k.kkh_nomor],
    );
    if (pjt)
      throw new Error(
        `Klaim ${k.kkh_nomor} sudah dipanggil di Pengajuan Transfer ${pjt.ptd_nomor}.`,
      );

    await pastikanNominalBkk(conn, k);

    // Cek dini tanggal baris MANUAL (klaim ATM) supaya postingBiayaManual
    // tidak gagal di tengah jalan setelah tabel Finance terlanjur ditulis.
    const [manual] = await conn.query(
      `SELECT DATE_FORMAT(kkd_tanggal,'%Y-%m-%d') AS tanggal, kkd_akun_biaya AS akun
       FROM tklaim_kaskecil_dtl
       WHERE kkd_kkh_nomor = ? AND kkd_tipe = 'MANUAL'`,
      [k.kkh_nomor],
    );
    for (const m of manual)
      await assertBolehPosting([m.akun, k.kkh_rek_tujuan], m.tanggal, conn);

    const sup = await ambilSupplierKlaim(conn, k.kkh_rek_tujuan);
    const nominal = Number(k.kkh_total);

    d.klaim = k.kkh_nomor;
    d.klaimRek = k.kkh_rek_tujuan;
    d.uraian = d.uraian || `Klaim Kas Kecil ${k.kkh_nomor}`;
    d.rekkode = k.kkh_rek_tujuan;
    d.qty = 1;
    d.harga = nominal;
    d.total = nominal;
    d.satuan = "";
    d.cckode = Number(d.cckode) || 0;
    d.dcnama = d.cckode ? String(d.dcnama || "") : "";
    d.mb = "";
    d.kdbrg = "";
    d.kdsup = sup.kode;
    d.supplier = sup.nama;
    d.bank = sup.bank;
    d.rekening = sup.rekening;
    d.atasnama = sup.atasnama;
  }
};

const CABANG_PGJ_BBK = ["P01"];

const validasiPengajuanDanaBbk = async (
  conn,
  baris,
  { cabang, nomorSendiri, label = "BBK" },
) => {
  if (!baris.length) return;
  if (!CABANG_PGJ_BBK.includes(cabang))
    throw new Error(
      `Pengajuan Dana hanya bisa dibayar dari ${label} cabang P01.`,
    );

  const sudah = new Set();
  const daftar = [];
  for (const d of baris) {
    const [nomor, nourut, ...lebih] = String(d.pgj || "").split("|");
    if (!nomor || !/^\d+$/.test(nourut || "") || lebih.length)
      throw new Error("Referensi Pengajuan Dana pada baris tidak valid.");
    if (d.vou || d.klaim || d.mb || d.pck)
      throw new Error(
        `Baris Pengajuan Dana ${nomor} tidak boleh digabung dengan voucher/klaim/Minta Beli.`,
      );
    const kunci = `${nomor}|${Number(nourut)}`;
    if (sudah.has(kunci))
      throw new Error(
        `Item ${nomor} no. ${Number(nourut)} diinput lebih dari satu kali.`,
      );
    sudah.add(kunci);
    daftar.push({ nomor, nourut: Number(nourut), kunci, baris: d });
  }

  const dataPgj = await kunciItemPengajuanDanaBbk(
    conn,
    daftar.map((x) => ({ nomor: x.nomor, nourut: x.nourut })),
    { mulai: PGJ_BBK_MULAI, bbkNomor: nomorSendiri },
  );

  // Nominal dan Qty boleh diubah (keputusan user 17 Des 2026): Qty tidak boleh
  // melebihi sisa item; sisanya tetap bisa dibayar lagi. Satuan dari server;
  // harga satuan = total / qty. Item ber-qty 0 tetap dibayar sekali (qty 1).
  // jurd_mb harus kosong (trigger stok).
  for (const x of daftar) {
    const d = x.baris;
    const info = dataPgj.get(x.kunci);
    const sisa = info ? info.qtySisa : 0;
    let qty = 1;
    if (sisa > 0) {
      qty = Number(d.qty);
      if (!(qty > 0))
        throw new Error(
          `Qty item ${x.nomor} no. ${x.nourut} harus lebih dari 0.`,
        );
      if (qty - sisa > 0.000001)
        throw new Error(
          `Qty item ${x.nomor} no. ${x.nourut} (${qty}) melebihi sisa ${sisa}.`,
        );
    }
    const total = Number(d.total) || 0;
    d.pgj = x.kunci;
    d.qty = qty;
    d.harga = Math.round((total / qty) * 1e6) / 1e6;
    d.satuan = info ? info.satuan : "";
    d.mb = "";
    d.kdbrg = "";
    d.cckode = Number(d.cckode) || 0;
    d.dcnama = d.cckode ? String(d.dcnama || "") : "";
  }
};

const getPengajuanDanaBbkOptions = (search, nomor) =>
  getItemPengajuanDanaBbk({
    search,
    mulai: PGJ_BBK_MULAI,
    bbkNomor: nomor,
  });

const getInsentifBbkOptions = (search, nomor) =>
  getInsentifBbk({ search, bbkNomor: nomor });

const validasiInsentifBbk = async (conn, baris, { cabang, nomorSendiri }) => {
  if (!baris.length) return;
  if (cabang !== "P01")
    throw new Error("Insentif hanya bisa dibayar dari BBK cabang P01.");

  const sudah = new Set();
  for (const d of baris) {
    const nomor = String(d.ins || "").trim();
    if (!nomor) throw new Error("Referensi Insentif pada baris tidak valid.");
    if (d.vou || d.klaim || d.pgj || d.mb || d.pck)
      throw new Error(
        `Baris Insentif ${nomor} tidak boleh digabung dengan voucher/klaim/Pengajuan Dana/Minta Beli.`,
      );
    if (sudah.has(nomor))
      throw new Error(`Insentif ${nomor} diinput lebih dari satu kali.`);
    sudah.add(nomor);
  }

  const data = await kunciInsentifBbk(conn, [...sudah], {
    bbkNomor: nomorSendiri,
  });

  // Nominal, penerima, dan rekening dikunci dari server. jurd_mb harus kosong (trigger stok).
  for (const d of baris) {
    const nomor = String(d.ins).trim();
    const x = data.get(nomor);
    d.ins = nomor;
    d.qty = 1;
    d.harga = x.nominal;
    d.total = x.nominal;
    d.satuan = "";
    d.mb = "";
    d.kdbrg = "";
    d.cckode = Number(d.cckode) || 0;
    d.dcnama = d.cckode ? String(d.dcnama || "") : "";
    d.kdsup = "";
    d.supplier = x.customer;
    d.bank = x.bank;
    d.rekening = x.rekening;
    d.atasnama = x.atasnama;
  }
};

const lepasKlaimBbk = async (conn, nomorBbk) => {
  if (!nomorBbk) return;
  await conn.query(
    `UPDATE tklaim_kaskecil_hdr SET kkh_bbk_nomor = '' WHERE kkh_bbk_nomor = ?`,
    [nomorBbk],
  );
};

// ── Simpan ────────────────────────────────────────────────────────────
const saveData = async (payload, user) => {
  const {
    isEdit,
    nomor,
    tanggal,
    rek_kode,
    penerima,
    nota,
    keterangan,
    cabang,
    cabang_old,
    detail,
  } = payload;

  // BBK yang sudah diklaim (Klaim Kas Kecil / ATM) tidak boleh diubah
  if (isEdit) {
    await assertBkkBelumDiklaim(nomor);
  }

  // Cek tutup buku. Saat edit, tanggal TERSIMPAN juga dicek, supaya BBK di
  // periode tertutup tidak bisa "dikeluarkan" dengan memindah tanggalnya.
  let isTutupBuku = await periodeTertutup(tanggal);
  if (!isTutupBuku && isEdit) {
    const [[lama]] = await db.query(
      `SELECT jur_tanggal FROM finance.tjurnal WHERE jur_no = ?`,
      [nomor],
    );
    if (lama) isTutupBuku = await periodeTertutup(lama.jur_tanggal);
  }

  if (isTutupBuku) {
    if (!bypassTutupBukuAktif()) {
      throw new Error("Periode sudah ditutup. Tidak bisa disimpan.");
    }
    console.warn(
      `[BBK] Bypass tutup buku sementara: user=${user.kode} tanggal=${tanggal} nomor=${nomor || "(baru)"}`,
    );
  }

  const conn = await db.getConnection();
  await conn.beginTransaction();
  let localNn = 0;

  try {
    const vouKosong = detail
      .filter((d) => d.vou && !d.uraian)
      .map((d) => d.vou);
    const infoVou = await ambilInfoUraianVoucher(conn, vouKosong);
    for (const d of detail) {
      if (d.vou && !d.uraian)
        d.uraian = uraianVoucher(infoVou.get(String(d.vou).trim()), d.vou);
      if (d.pgj && !d.uraian)
        d.uraian = `Pembayaran Pengajuan Dana ${String(d.pgj).split("|")[0]}`;
      if (d.ins && !d.uraian) d.uraian = `Pembayaran Insentif ${d.ins}`;
    }
    const barisAktif = detail.filter((d) => d.uraian);
    const barisVou = barisAktif.filter((d) => d.vou);
    if (barisVou.length && cabang !== "P01")
      throw new Error(
        "Baris dari Rekap Pembayaran hanya boleh untuk BBK cabang P01.",
      );
    if (barisVou.some((d) => d.mb))
      throw new Error("Baris Rekap Pembayaran tidak boleh terkait Minta Beli.");
    const dataVou = await validasiVoucherRekap(
      conn,
      barisVou,
      isEdit ? nomor : "",
    );
    for (const d of barisAktif) {
      if (!d.rekkode)
        throw new Error(`Account baris "${d.uraian}" wajib diisi.`);
      if (!(Number(d.total) > 0))
        throw new Error(`Total baris "${d.uraian}" harus lebih dari 0.`);
    }

    // Baris klaim: kunci + validasi + normalisasi dari DB (sebelum tulis Finance)
    const barisKlaim = detail.filter((d) => d.klaim);
    if (barisKlaim.length) {
      await validasiKlaimBbk(conn, barisKlaim, {
        rekHeader: rek_kode,
        cabang,
        nomorSendiri: isEdit ? nomor : "",
      });
    }

    const barisPgj = detail.filter((d) => d.uraian && d.pgj);
    if (barisPgj.length) {
      await validasiPengajuanDanaBbk(conn, barisPgj, {
        cabang,
        nomorSendiri: isEdit ? nomor : "",
      });
    }

    const barisIns = detail.filter((d) => d.uraian && d.ins);
    if (barisIns.length) {
      await validasiInsentifBbk(conn, barisIns, {
        cabang,
        nomorSendiri: isEdit ? nomor : "",
      });
    }
    // Insentif lama BBK ini dibaca SEBELUM jurnalnya ditulis ulang di bawah.
    const insentifLama = isEdit
      ? await getInsentifBbkTerpakai(conn, nomor)
      : [];

    // Pagar induk kas: tolak posting ke akun induk mulai tanggal cut-off.
    await assertBolehPosting(
      [
        rek_kode,
        ...detail.filter((d) => d.uraian).map((d) => d.rekkode),
      ].filter(Boolean),
      tanggal,
      conn,
    );

    // Isi saldo kas klaim hanya lewat Klaim, bukan BBK manual ke akunnya
    await assertTidakKeKasKlaim(
      detail
        .filter((d) => d.uraian && !d.klaim)
        .map((d) => d.rekkode)
        .filter(Boolean),
      tanggal,
    );

    // Edit: tautan voucher lama dilepas dulu, lalu dipasang ulang di bawah
    // (nomor BBK bisa berubah kalau cabang berubah).
    if (isEdit) await lepasTautanVoucher(conn, nomor);

    await lepasKlaimBbk(conn, nomor);

    let actualNomor = nomor;
    let flagEdit = isEdit;

    // Delphi: jika edit dan cabang berubah → delete lalu insert baru
    if (isEdit && cabang !== cabang_old) {
      await conn.query(`DELETE FROM finance.tjurnal WHERE jur_no = ?`, [nomor]);
      flagEdit = false;
    }

    if (flagEdit) {
      await conn.query(
        `
        UPDATE finance.tjurnal SET
          jur_rek_kode   = ?,
          jur_penerima   = ?,
          jur_nota       = ?,
          jur_keterangan = ?,
          jur_tanggal    = ?,
          date_modified  = NOW(),
          user_modified  = ?
        WHERE jur_no = ?
      `,
        [
          rek_kode,
          penerima || "",
          nota || "",
          keterangan || "",
          tanggal,
          user.kode,
          nomor,
        ],
      );
    } else {
      actualNomor = await getMaxNomor(cabang, conn);
      await conn.query(
        `
        INSERT INTO finance.tjurnal
          (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
           jur_nota, jur_penerima, jur_keterangan, jur_rek_kode,
           date_create, user_create)
        VALUES (?, ?, 'BBK', ?, ?, ?, ?, ?, NOW(), ?)
      `,
        [
          actualNomor,
          tanggal,
          cabang,
          nota || "",
          penerima || "",
          keterangan || "",
          rek_kode,
          user.kode,
        ],
      );
    }

    // Delete jurnal otomatis
    await conn.query(
      `DELETE FROM finance.tjurnal
       WHERE jur_otomatis=1
        AND RIGHT(jur_no, CHAR_LENGTH(?)) = ?`,
      [actualNomor, actualNomor],
    );
    // Delete tjurnalitem
    await conn.query(`DELETE FROM finance.tjurnalitem WHERE jurd_jur_no=?`, [
      actualNomor,
    ]);

    // Kredit header = jumlah baris yang benar-benar dibuatkan debet.
    const total = detail
      .filter((d) => d.uraian)
      .reduce((s, d) => s + (Number(d.total) || 0), 0);

    // Insert kredit header
    await conn.query(
      `
      INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_kredit, jurd_uraian)
      VALUES (?, ?, ?, ?)
    `,
      [actualNomor, rek_kode, total, keterangan || ""],
    );

    // Insert debet per baris — BBK include supplier
    let i = 1;
    for (const d of detail) {
      if (!d.uraian) {
        i++;
        continue;
      }

      await conn.query(
        `
        INSERT INTO finance.tjurnalitem
          (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian,
          jurd_satuan,jurd_qty,jurd_harga,jurd_mb,jurd_brg_kode,jurd_ref,
           jurd_debet, jurd_rek_kode, jurd_cc_kode, jurd_dcnama,
           jurd_sup_kode, jurd_sup_nama, jurd_bank, jurd_rekening, jurd_atasnama)
        VALUES (?, 'BBK', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          actualNomor,
          i,
          d.uraian,
          d.satuan,
          Number(d.qty),
          Number(d.harga),
          d.mb,
          d.kdbrg,
          d.vou
            ? `VOU|${d.vou}`
            : d.klaim
              ? `KLM|${d.klaim}`
              : d.pgj
                ? `PGJ|${d.pgj}`
                : d.ins
                  ? `INS|${d.ins}`
                  : "",
          Number(d.total),
          d.rekkode || "",
          d.cckode || 0,
          d.dcnama || "",
          d.kdsup || "",
          d.supplier || "",
          d.bank || "",
          d.rekening || "",
          d.atasnama || "",
        ],
      );

      // BKM otomatis jika account A-111
      if ((d.rekkode || "").startsWith("A-111")) {
        localNn++;
        const noBkm = await getNomorOtomatis(actualNomor, localNn, conn);
        await conn.query(
          `
          INSERT INTO finance.tjurnal
            (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
             jur_penerima, jur_keterangan, jur_rek_kode,
             jur_otomatis, date_create, user_create)
          VALUES (?, ?, 'BKM', ?, ?, ?, ?, 1, NOW(), ?)
        `,
          [
            noBkm,
            tanggal,
            cabang,
            penerima || "",
            `BKM OTOMATIS: ${d.uraian}`,
            d.rekkode,
            user.kode,
          ],
        );
        await conn.query(
          `INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian)
           VALUES (?, ?, ?, ?)`,
          [noBkm, d.rekkode, d.total, d.uraian],
        );
        await conn.query(
          `INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian, jurd_kredit, jurd_rek_kode)
           VALUES (?, 'BKM', 1, ?, ?, ?)`,
          [noBkm, keterangan || "", d.total, rek_kode],
        );
      }

      // BBM otomatis jika account A-112 atau B-211
      if (
        (d.rekkode || "").startsWith("A-112") ||
        (d.rekkode || "").startsWith("B-211")
      ) {
        localNn++;
        const noBbm = await getNomorOtomatis(actualNomor, localNn, conn);
        await conn.query(
          `
          INSERT INTO finance.tjurnal
            (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
             jur_penerima, jur_keterangan, jur_rek_kode,
             jur_otomatis, date_create, user_create)
          VALUES (?, ?, 'BBM', ?, ?, ?, ?, 1, NOW(), ?)
        `,
          [
            noBbm,
            tanggal,
            cabang,
            penerima || "",
            `BBM OTOMATIS: ${d.uraian}`,
            d.rekkode,
            user.kode,
          ],
        );
        await conn.query(
          `INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian)
           VALUES (?, ?, ?, ?)`,
          [noBbm, d.rekkode, d.total, d.uraian],
        );
        await conn.query(
          `INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian, jurd_kredit, jurd_rek_kode)
           VALUES (?, 'BBM', 1, ?, ?, ?)`,
          [noBbm, keterangan || "", d.total, rek_kode],
        );
      }

      i++;
    }

    // Tandai voucher "sudah dibayar" dengan penanda yang sama dengan PJT,
    // supaya PJT, Rekap, F2, dan Daftar Hutang ikut membacanya.
    await pasangTautanVoucher(conn, {
      dataVou,
      tanggal,
      rekKode: rek_kode,
      user,
      nomorDok: actualNomor,
      label: "BBK",
    });

    for (const d of detail.filter((x) => x.uraian && x.klaim)) {
      const [upd] = await conn.query(
        `UPDATE tklaim_kaskecil_hdr
            SET kkh_bbk_nomor = ?, user_modified = ?, date_modified = NOW()
          WHERE kkh_nomor = ? AND kkh_status = 'AKTIF' AND kkh_bbk_nomor = ''`,
        [actualNomor, user.kode, d.klaim],
      );
      if (upd.affectedRows === 0)
        throw new Error(
          `Klaim ${d.klaim} sudah dipakai atau dibatalkan pengguna lain.`,
        );
      await postingBiayaManual(conn, actualNomor, d.klaim, d.klaimRek, user);
    }

    // Penanda realisasi insentif: lepas yang lama, tandai yang sekarang.
    await lepasInsentif(conn, insentifLama);
    await tandaiInsentifBbk(
      conn,
      barisIns.map((d) => d.ins),
      tanggal,
    );

    await conn.commit();
    return { nomor: actualNomor };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

// ── Print data ────────────────────────────────────────────────────────
const getPrintData = async (nomor) => {
  // ⬅ join ke tuser MANKSI (bukan finance.tuser) — konsisten dengan
  // keputusan BKM/BKK/BBM.
  const [[h]] = await db.query(
    `
    SELECT h.jur_no AS nomor, h.jur_penerima AS pic,
      DATE_FORMAT(h.jur_tanggal,'%Y-%m-%d') AS tanggal,
      DATE_FORMAT(h.jur_tanggal,'%d %b %Y') AS tanggal_fmt,
      h.jur_keterangan AS keterangan, h.jur_cabang AS cabang,
      u.user_nama AS kasir
    FROM finance.tjurnal h
    LEFT JOIN tuser u ON u.user_kode = h.user_create
    WHERE h.jur_no = ?
  `,
    [nomor],
  );
  if (!h) throw new Error("Data tidak ditemukan.");

  const [detail] = await db.query(
    `
    SELECT jurd_nourut AS no, jurd_uraian AS uraian, jurd_debet AS nominal
    FROM finance.tjurnalitem
    WHERE jurd_debet<>0 and jurd_jur_no = ? AND jurd_trs = 'BBK'
    ORDER BY jurd_nourut
  `,
    [nomor],
  );

  const total = detail.reduce((s, d) => s + Number(d.nominal), 0);
  return { ...h, total, detail };
};

// ── Minta Beli — HANYA outstanding (belum kesedot BBK lain). Sama
// pola dengan bkkFormService, exclusion source jurd_trs='BBK'.
const getUsedMbBrgSet = async () => {
  const [rows] = await db.query(
    `SELECT DISTINCT jurd_mb AS mb, jurd_brg_kode AS brgKode
     FROM finance.tjurnalitem
     WHERE jurd_trs = 'BBK' AND jurd_mb IS NOT NULL AND jurd_mb <> ''`,
  );
  const set = new Set();
  rows.forEach((r) => set.add(`${r.mb}::${r.brgKode}`));
  return set;
};

const getOutstandingMintaBeli = async ({
  keyword = "",
  jenis = "ALL",
  page = 1,
  limit = 50,
}) => {
  const usedSet = await getUsedMbBrgSet();

  let where = `WHERE h.mb_status NOT IN ("CLOSE", "DICLOSE")`;
  const params = [];

  if (jenis && jenis !== "ALL") {
    where += ` AND h.mb_jenis = ?`;
    params.push(jenis);
  }
  if (keyword && keyword.trim() !== "") {
    where += ` AND (h.mb_nomor LIKE ? OR h.mb_ket LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const [headers] = await db.query(
    `SELECT h.mb_nomor AS Nomor, DATE_FORMAT(h.mb_tanggal,"%Y-%m-%d") AS Tanggal,
            h.mb_jenis AS Jenis, h.mb_ket AS Keterangan, h.mb_cab AS Cab
     FROM tgarmenmintabeli_hdr h
     ${where}
     ORDER BY h.mb_nomor DESC`,
    params,
  );
  if (headers.length === 0) return { items: [], total: 0 };

  const nomorList = headers.map((h) => h.Nomor);
  const [details] = await db.query(
    `SELECT mbd_nomor AS Nomor, mbd_brg_kode AS BrgKode
     FROM tgarmenmintabeli_dtl
     WHERE mbd_nomor IN (?)`,
    [nomorList],
  );
  const outstandingNomorSet = new Set();
  details.forEach((d) => {
    if (!usedSet.has(`${d.Nomor}::${d.BrgKode}`)) {
      outstandingNomorSet.add(d.Nomor);
    }
  });

  const filtered = headers.filter((h) => outstandingNomorSet.has(h.Nomor));
  const total = filtered.length;
  const offset = (Number(page) - 1) * Number(limit);
  const items = filtered.slice(offset, offset + Number(limit));

  return { items, total };
};

const getOutstandingMintaBeliDetail = async (nomor) => {
  const usedSet = await getUsedMbBrgSet();

  const [rows] = await db.query(
    `SELECT d.mbd_nourut AS Nourut, d.mbd_brg_kode AS KodeBrg,
            IF(b.brg_note="", b.brg_nama, CONCAT(b.brg_nama, " - ", b.brg_note)) AS Nama,
            b.brg_satuan AS Satuan, d.mbd_jumlah AS Qty, d.mbd_harga AS Harga
     FROM tgarmenmintabeli_dtl d
     LEFT JOIN tgarmen_brg b ON b.brg_kode = d.mbd_brg_kode
     WHERE d.mbd_nomor = ?
     ORDER BY d.mbd_nourut`,
    [nomor],
  );

  const outstanding = rows.filter(
    (r) => !usedSet.has(`${nomor}::${r.KodeBrg}`),
  );

  if (outstanding.length === 0) {
    throw new Error(
      "Minta Beli ini sudah tidak ada item outstanding (semua sudah dibayarkan lewat BBK lain).",
    );
  }
  return outstanding;
};

module.exports = {
  getAccountOptions,
  getAccountAll,
  getKeteranganOptions,
  getCostCenterOptions,
  getDcOptions,
  getSupplierOptions,
  getDetailForm,
  saveData,
  getPrintData,
  getOutstandingMintaBeli,
  getOutstandingMintaBeliDetail,
  getRekapPanggilOptions,
  getRekapPanggilRows: getRekapPanggilRowsBbk,
  lepasTautanVoucher,
  validasiVoucherRekap,
  pasangTautanVoucher,
  periodeTertutup,
  getKlaimBbkOptions,
  getVoucherBbkOptions,
  getPengajuanDanaBbkOptions,
  validasiPengajuanDanaBbk,
  getInsentifBbkOptions,
  validasiInsentifBbk,
  lepasInsentifBbk,
  lepasKlaimBbk,
  ambilInfoUraianVoucher,
  uraianVoucher,
};
