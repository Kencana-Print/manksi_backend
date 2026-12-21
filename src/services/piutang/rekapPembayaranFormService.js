const db = require("../../config/database");
const voucherForm = require("./voucherPembayaranFormService");
const { kategoriDari, urutanKategori } = require("./rekapKategori");
const daftarHutang = require("../laporan/finance/daftarHutangService");
const { bolehLihatRekening } = require("../master/supplierService");
const { SQL_BPB_MILIK_PO } = require("./voucherPoBahanKonstanta");

const PREFIX_CABANG = "P01";
const NAMA_LOCK = "trekap_bayar_simpan";

const TIPE_VALID = [
  "BPB",
  "BPJ",
  "RET",
  "PJG",
  "POE",
  "MMT",
  "BPE",
  "BPG",
  "POL",
  "POB",
];
// RET dan PJG adalah pengurang (sama dengan Voucher)
const TIPE_MINUS = ["RET", "PJG"];
// searchNota Voucher memakai kode "RTG" untuk retur
const TIPE_KE_SEARCH = { RET: "RTG" };
// Kode tipe di Daftar Hutang → tipe rekap (POL/POB tidak ada di sana)
const TIPE_DARI_HUTANG = {
  PBG: "BPB",
  BJG: "BPJ",
  RTG: "RET",
  PJG: "PJG",
  POE: "POE",
  MMT: "MMT",
  BPE: "BPE",
  BPG: "BPG",
};

const SQL_SUPPLIER_NOTA = {
  BPB: "SELECT bpb_sup_kode AS sup FROM tbpb_hdr WHERE bpb_nomor = ?",
  BPJ: "SELECT bpj_sup_kode AS sup FROM tbpj_hdr WHERE bpj_nomor = ?",
  RET: "SELECT ret_sup_kode AS sup FROM tret_hdr WHERE ret_nomor = ?",
  PJG: "SELECT pojh_sup_kode AS sup FROM tpojasa_hdr WHERE pojh_nomor = ?",
  POE: "SELECT poe_sup AS sup FROM tpoexternal_hdr WHERE poe_nomor = ?",
  MMT: "SELECT rec_sup_kode AS sup FROM trec_mmt_hdr WHERE rec_nomor = ?",
  BPE: "SELECT bpe_sup AS sup FROM tbpbpoexternal_hdr WHERE bpe_nomor = ?",
  BPG: "SELECT bpb_sup_kode AS sup FROM tgarmenbpb_hdr WHERE bpb_nomor = ?",
};

const SQL_STATUS_PPN = {
  BPB: `SELECT p.po_status_ppn AS s
        FROM tbpb_hdr b
        INNER JOIN tpo_hdr p ON p.po_nomor = b.bpb_po_nomor
        WHERE b.bpb_nomor = ?`,
  BPJ: `SELECT p.pojh_status_ppn AS s
        FROM tbpj_hdr b
        INNER JOIN tpojasa_hdr p ON p.pojh_nomor = b.bpj_po_nomor
        WHERE b.bpj_nomor = ?`,
  RET: "SELECT ret_sts_ppn AS s FROM tret_hdr WHERE ret_nomor = ?",
  POL: "SELECT po_status_ppn AS s FROM tpo_hdr WHERE po_nomor = ?",
  POB: "SELECT po_status_ppn AS s FROM tpo_hdr WHERE po_nomor = ?",
};

// ── Helper ────────────────────────────────────────────────────────────
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const fmt = (n) => Number(n).toLocaleString("id-ID");

const isTanggal = (t) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(t || ""))) {
    return false;
  }
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
};

const isBulan = (b) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(b || ""));

// Baris Rekap yang langsung memilih voucher yang sudah ada (bukan nota).
// rkbd_nota dan rkbd_vou_nomor sama-sama berisi nomor voucher.
const TIPE_VOUCHER = "VOU";
// Baris Rekap yang memanggil Petty Cash Kaosan (retail.tpettycash_klaim_hdr).
// Tanpa supplier (rkbd_sup_kode = ''), rkbd_nota = nomor petty cash,
// rkbd_vou_nomor tetap ''. Nominal selalu pck_total dari server.
const TIPE_PCK = "PCK";
// Nominal bersih voucher: satu definisi bersama (lihat pengajuanTransferFormService)
const {
  SQL_NOMINAL_VOUCHER,
} = require("../pembelian/pengajuanTransferFormService");

// ── Rekening supplier (master tsupplieritem) ──────────────────────────
// Hanya untuk bagian berhak (BAGIAN_LIHAT_REKENING); selain itu peta kosong
// dan field rekening dikirim string kosong. Yang ditampilkan rekening
// pertama (urut bank); jumlahRekening > 1 ditandai supaya Finance memeriksa.
// Tidak disimpan di rekap: dibaca dari master saat ditampilkan.
const petaRekeningSupplier = async (kodeList, user) => {
  const peta = new Map();
  const kode = [
    ...new Set(kodeList.map((k) => String(k || "").trim()).filter(Boolean)),
  ];
  if (!kode.length || !bolehLihatRekening(user)) {
    return peta;
  }
  const [rows] = await db.query(
    `SELECT supd_kode AS kode, supd_bank AS bank, supd_rekening AS rekening,
            supd_atasnama AS atasnama
     FROM tsupplieritem
     WHERE supd_kode IN (?)
     ORDER BY supd_kode, supd_bank`,
    [kode],
  );
  for (const r of rows) {
    const arr = peta.get(r.kode) || [];
    arr.push({
      bank: r.bank || "",
      rekening: r.rekening || "",
      atasnama: r.atasnama || "",
    });
    peta.set(r.kode, arr);
  }
  return peta;
};

const infoRekening = (peta, supKode) => {
  const daftar = peta.get(String(supKode || "").trim()) || [];
  const p = daftar[0];
  return {
    bank: p?.bank || "",
    rekening: p?.rekening || "",
    atasnama: p?.atasnama || "",
    jumlahRekening: daftar.length,
  };
};

// ── Rekening snapshot dari voucher (tvoucher_hdr) ─────────────────────
// Dibatasi bolehLihatRekening(user). Hanya voucher dengan vou_rekening
// terisi yang masuk peta; voucher lama kosong fallback ke master.
const petaRekeningVoucher = async (vouList, user) => {
  const peta = new Map();
  const nomors = [
    ...new Set(vouList.map((v) => String(v || "").trim()).filter(Boolean)),
  ];
  if (!nomors.length || !bolehLihatRekening(user)) {
    return peta;
  }
  const [rows] = await db.query(
    `SELECT vou_nomor AS nomor,
            TRIM(IFNULL(vou_bank, '')) AS bank,
            TRIM(IFNULL(vou_rekening, '')) AS rekening,
            TRIM(IFNULL(vou_atasnama, '')) AS atasnama
     FROM tvoucher_hdr
     WHERE vou_nomor IN (?) AND TRIM(IFNULL(vou_rekening, '')) <> ''`,
    [nomors],
  );
  for (const r of rows) {
    peta.set(
      String(r.nomor || "")
        .trim()
        .toUpperCase(),
      {
        bank: r.bank,
        rekening: r.rekening,
        atasnama: r.atasnama,
        jumlahRekening: 1,
      },
    );
  }
  return peta;
};

// ── Lookup ────────────────────────────────────────────────────────────
const searchSupplier = (search = "") => voucherForm.searchSupplier(search);

const getSupplier = async (kode, user) => {
  const s = await voucherForm.getSupplier(kode);
  const peta = await petaRekeningSupplier([s.kode], user);
  return { kode: s.kode, nama: s.nama, ...infoRekening(peta, s.kode) };
};

const searchNota = async (tipe, supKode, search = "") => {
  if (!TIPE_VALID.includes(tipe)) {
    throw new Error("Tipe nota tidak dikenali.");
  }
  if (!supKode) {
    throw new Error("Pilih supplier dahulu.");
  }
  return voucherForm.searchNota(TIPE_KE_SEARCH[tipe] || tipe, supKode, search);
};

// Nilai nota lewat getNotaDetail Voucher (sumber kebenaran saat simpan)
const ambilNota = async (tipe, nota, supKode) => {
  const nomor = String(nota || "").trim();
  if (!nomor) {
    throw new Error("Nomor nota wajib diisi.");
  }
  if (!TIPE_VALID.includes(tipe)) {
    throw new Error(`Tipe nota ${tipe} tidak dikenali.`);
  }

  let statusPpn = 0;
  if (SQL_STATUS_PPN[tipe]) {
    const [[row]] = await db.query(SQL_STATUS_PPN[tipe], [nomor]);
    if (!row) {
      throw new Error(`Nota ${nomor} tidak ditemukan sebagai ${tipe}.`);
    }
    statusPpn = Number(row.s) === 1 ? 1 : 0;
  }

  const info = await voucherForm.getNotaDetail(nomor, statusPpn, tipe, supKode);
  if (info.tipe !== tipe) {
    throw new Error(`Nota ${nomor} bukan bertipe ${tipe}.`);
  }

  if (SQL_SUPPLIER_NOTA[tipe]) {
    const [[row]] = await db.query(SQL_SUPPLIER_NOTA[tipe], [info.nomor]);
    if (!row || String(row.sup || "").trim() !== String(supKode).trim()) {
      throw new Error(`Nota ${info.nomor} bukan milik supplier ${supKode}.`);
    }
  }
  return info;
};

// Rencana pada rekap AKTIF lain untuk nota yang sama
const getRencanaLain = async (tipe, nota, excludeNomor) => {
  const [[row]] = await db.query(
    `SELECT IFNULL(SUM(ABS(d.rkbd_nominal)), 0) AS rencana
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr h ON h.rkb_nomor = d.rkbd_nomor
     WHERE d.rkbd_tipe = ? AND d.rkbd_nota = ?
        AND h.rkb_status = 'AKTIF' AND d.rkbd_vou_nomor = '' AND h.rkb_nomor <> ?`,
    [tipe, nota, excludeNomor || ""],
  );
  return Number(row.rencana);
};

// Sama, tapi sekali jalan untuk seluruh nota satu supplier
const getRencanaMap = async (supKode, excludeNomor) => {
  const [rows] = await db.query(
    `SELECT d.rkbd_tipe AS tipe, d.rkbd_nota AS nota,
            SUM(ABS(d.rkbd_nominal)) AS rencana
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr h ON h.rkb_nomor = d.rkbd_nomor
     WHERE d.rkbd_sup_kode = ? AND h.rkb_status = 'AKTIF' AND d.rkbd_vou_nomor = ''
       AND h.rkb_nomor <> ?
     GROUP BY d.rkbd_tipe, d.rkbd_nota`,
    [supKode, excludeNomor || ""],
  );
  return new Map(rows.map((r) => [`${r.tipe}|${r.nota}`, Number(r.rencana)]));
};

const getInfoNota = async (tipe, nota, supKode, excludeNomor = "") => {
  if (!supKode) {
    throw new Error("Pilih supplier dahulu.");
  }
  const info = await ambilNota(tipe, nota, supKode);
  const sisaNota = round2(info.nilai);
  const rencanaLain = round2(
    await getRencanaLain(tipe, info.nomor, excludeNomor),
  );
  return {
    tipe,
    kategori: kategoriDari(tipe),
    nomor: info.nomor,
    tanggal: info.tanggal,
    keterangan: info.keterangan,
    sisaNota,
    rencanaLain,
    tersedia: round2(sisaNota - rencanaLain),
    pengurang: TIPE_MINUS.includes(tipe),
  };
};

// ── Tarik Tagihan: semua nota outstanding satu supplier ───────────────
// Angka mengikuti layar Daftar Hutang (getBrowse) supaya sama persis.
// Hanya untuk dipilih user; saat simpan server tetap validasi ulang (ambilNota).
const getTagihan = async (supKode, startDate, endDate, excludeNomor = "") => {
  const sup = String(supKode || "").trim();
  if (!sup) {
    throw new Error("Pilih supplier dahulu.");
  }
  if (!isTanggal(startDate) || !isTanggal(endDate)) {
    throw new Error("Rentang tanggal nota tidak valid.");
  }
  if (startDate > endDate) {
    throw new Error("Tanggal awal tidak boleh melebihi tanggal akhir.");
  }
  await voucherForm.getSupplier(sup);

  const [hutang, [poLainRows], rencana] = await Promise.all([
    daftarHutang.getBrowse(startDate, endDate),
    db.query(
      `SELECT h.bpb_nomor AS nomor
       FROM tbpb_hdr h
       INNER JOIN tpo_hdr p ON p.po_nomor = h.bpb_po_nomor
       WHERE p.po_jenis = 4 AND h.bpb_sup_kode = ?
         AND h.bpb_tanggal >= ? AND h.bpb_tanggal <= ?`,
      [sup, startDate, endDate],
    ),
    getRencanaMap(sup, excludeNomor),
  ]);
  // BPB milik PO Lain-lain dibayar per PO (tipe POL), bukan per BPB
  const bpbPoLain = new Set(poLainRows.map((r) => r.nomor));

  const hasil = [];
  const tambah = (tipe, nota, tanggal, jatuhTempo, sisaNota) => {
    const lain = round2(rencana.get(`${tipe}|${nota}`) || 0);
    const tersedia = round2(sisaNota - lain);
    if (tersedia <= 0.005) {
      return;
    }
    hasil.push({
      tipe,
      kategori: kategoriDari(tipe),
      kategoriUrut: urutanKategori(tipe),
      nota,
      tanggal,
      jatuhTempo: jatuhTempo || null,
      sisaNota,
      rencanaLain: lain,
      tersedia,
    });
  };

  for (const r of hutang) {
    if (String(r.SupKode || "").trim() !== sup) {
      continue;
    }
    const tipe = TIPE_DARI_HUTANG[r.Tipe];
    // BPB milik PO Lain-lain dibayar per PO (POL); BPB milik PO yang sudah
    // divoucher POB tidak boleh dibayar per BPB lagi (ditolak saat simpan)
    if (
      !tipe ||
      (tipe === "BPB" &&
        (bpbPoLain.has(r.Nomor) || Number(r.TerkunciPob) === 1))
    ) {
      continue;
    }
    const sisa = round2(Number(r.Total) - Number(r.Voucher));
    if (sisa > 0.005) {
      tambah(tipe, r.Nomor, r.Tanggal, r.JatuhTempo, sisa);
    }
  }

  // PO Lain-lain (POL) dan PO Bahan/Greige/Celup (POB) dibayar di tingkat PO
  for (const tipe of ["POL", "POB"]) {
    const daftar = await voucherForm.searchNota(tipe, sup, "");
    for (const n of daftar) {
      try {
        const info = await ambilNota(tipe, n.Nomor, sup);
        if (info.tanggal >= startDate && info.tanggal <= endDate) {
          tambah(tipe, info.nomor, info.tanggal, null, round2(info.nilai));
        }
      } catch (e) {
        // PO yang tidak bisa dibayar lewat rekap dilewati
      }
    }
  }

  hasil.sort(
    (a, b) =>
      urutanKategori(a.tipe) - urutanKategori(b.tipe) ||
      String(a.tanggal).localeCompare(String(b.tanggal)) ||
      String(a.nota).localeCompare(String(b.nota)),
  );
  return hasil;
};

// ── Voucher untuk dipilih langsung ke Rekap ───────────────────────────
// Belum dibayar/diajukan (bayar_debet_detail) dan belum ada di baris Rekap
// AKTIF mana pun. Baris VOU milik rekap yang sedang diedit tidak dihitung
// sebagai terpakai (form sendiri yang mencegah duplikat di layar).
const getVoucherOptions = async (search = "", excludeNomor = "", user) => {
  const [terpakai] = await db.query(
    `SELECT DISTINCT d.rkbd_vou_nomor AS vou
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr h
       ON h.rkb_nomor = d.rkbd_nomor AND h.rkb_status = 'AKTIF'
     WHERE d.rkbd_vou_nomor <> ''
       AND NOT (d.rkbd_nomor = ? AND d.rkbd_tipe = ?)`,
    [excludeNomor || "", TIPE_VOUCHER],
  );
  const dikecualikan = new Set(terpakai.map((r) => r.vou));

  const kata = `%${String(search || "").trim()}%`;
  const [rows] = await db.query(
    `SELECT h.vou_nomor AS nomor,
            DATE_FORMAT(h.vou_tanggal, '%Y-%m-%d') AS tanggal,
            h.vou_sup_kode AS supKode,
            s.sup_nama AS supplier,
            IFNULL(h.vou_keterangan, '') AS keterangan,
            TRIM(IFNULL(h.vou_bank, '')) AS vouBank,
            TRIM(IFNULL(h.vou_rekening, '')) AS vouRekening,
            TRIM(IFNULL(h.vou_atasnama, '')) AS vouAtasnama,
            ${SQL_NOMINAL_VOUCHER} AS nominal
     FROM tvoucher_hdr h
     INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
     WHERE NOT EXISTS (
         SELECT 1 FROM bayar_debet_detail b WHERE b.vou_nomor = h.vou_nomor
       )
       AND (h.vou_nomor LIKE ? OR s.sup_nama LIKE ? OR h.vou_keterangan LIKE ?)
     ORDER BY h.vou_tanggal DESC, h.vou_nomor DESC
     LIMIT 500`,
    [kata, kata, kata],
  );

  const daftar = rows
    .filter((r) => !dikecualikan.has(r.nomor) && Number(r.nominal) > 0.005)
    .slice(0, 200)
    .map((r) => ({
      ...r,
      nominal: round2(r.nominal),
      kategori: kategoriDari(TIPE_VOUCHER),
      kategoriUrut: urutanKategori(TIPE_VOUCHER),
    }));
  const lihatRek = bolehLihatRekening(user);
  const petaRek = lihatRek
    ? await petaRekeningSupplier(
        daftar.filter((r) => !r.vouRekening).map((r) => r.supKode),
        user,
      )
    : new Map();
  return daftar.map(({ vouBank, vouRekening, vouAtasnama, ...r }) => {
    if (!lihatRek) {
      return {
        ...r,
        bank: "",
        rekening: "",
        atasnama: "",
        jumlahRekening: 0,
      };
    }
    if (vouRekening) {
      return {
        ...r,
        bank: vouBank,
        rekening: vouRekening,
        atasnama: vouAtasnama,
        jumlahRekening: 1,
      };
    }
    return { ...r, ...infoRekening(petaRek, r.supKode) };
  });
};

// Data voucher dari server (sumber kebenaran saat simpan): nomor kanonik,
// tanggal, supplier, nominal bersih. Kunci peta = nomor huruf besar.
const ambilVoucherBanyak = async (nomors) => {
  if (!nomors.length) return new Map();
  const [rows] = await db.query(
    `SELECT h.vou_nomor AS nomor,
            DATE_FORMAT(h.vou_tanggal, '%Y-%m-%d') AS tanggal,
            h.vou_sup_kode AS supKode,
            ${SQL_NOMINAL_VOUCHER} AS nominal
     FROM tvoucher_hdr h
     WHERE h.vou_nomor IN (?)`,
    [nomors],
  );
  return new Map(
    rows.map((r) => [
      r.nomor.toUpperCase(),
      {
        nomor: r.nomor,
        tanggal: r.tanggal || "",
        supKode: String(r.supKode || "").trim(),
        nominal: round2(r.nominal),
      },
    ]),
  );
};

// Voucher yang mau dimasukkan belum boleh dibayar/diajukan atau ada di rekap
// aktif lain (termasuk baris transaksi yang menghasilkan voucher itu).
const cekVoucherBebas = async (nomors, nomorEdit) => {
  if (!nomors.length) return;
  const [bayar] = await db.query(
    `SELECT vou_nomor, vou_link FROM bayar_debet_detail
     WHERE vou_nomor IN (?) LIMIT 1`,
    [nomors],
  );
  if (bayar.length) {
    throw new Error(
      `Voucher ${bayar[0].vou_nomor} sudah dibayar/diajukan${bayar[0].vou_link ? ` (${bayar[0].vou_link})` : ""}.`,
    );
  }
  const [rekap] = await db.query(
    `SELECT d.rkbd_vou_nomor AS vou, d.rkbd_nomor AS rekap
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr h
       ON h.rkb_nomor = d.rkbd_nomor AND h.rkb_status = 'AKTIF'
     WHERE d.rkbd_vou_nomor IN (?)
       AND NOT (d.rkbd_nomor = ? AND d.rkbd_tipe = ?)
     LIMIT 1`,
    [nomors, nomorEdit || "", TIPE_VOUCHER],
  );
  if (rekap.length) {
    throw new Error(
      `Voucher ${rekap[0].vou} sudah ada di rekap ${rekap[0].rekap}.`,
    );
  }
};

// ── Petty Cash Kaosan (tipe PCK) ──────────────────────────────────────
// Syarat sama dengan F4 Pengajuan Transfer: APPROVED dan belum ada pck_pth_nomor.
const SQL_PCK_SIAP = `h.pck_status = 'APPROVED' AND IFNULL(h.pck_pth_nomor, '') = ''`;

// Data petty cash dari server (sumber kebenaran). Kunci peta = nomor huruf besar.
const ambilPettyCashBanyak = async (nomors) => {
  if (!nomors.length) return new Map();
  const [rows] = await db.query(
    `SELECT h.pck_nomor AS nomor,
            DATE_FORMAT(h.pck_tanggal, '%Y-%m-%d') AS tanggal,
            IFNULL(h.pck_cab, '') AS store,
            IFNULL(g.gdg_nama, '') AS namaStore,
            IFNULL(h.pck_keterangan, '') AS keterangan,
            h.pck_status AS status,
            IFNULL(h.pck_pth_nomor, '') AS pthNomor,
            IFNULL(h.pck_total, 0) AS nominal
     FROM retail.tpettycash_klaim_hdr h
     LEFT JOIN retail.tgudang g ON g.gdg_kode = h.pck_cab
     WHERE h.pck_nomor IN (?)`,
    [nomors],
  );
  return new Map(
    rows.map((r) => [
      r.nomor.toUpperCase(),
      { ...r, tanggal: r.tanggal || "", nominal: round2(r.nominal) },
    ]),
  );
};

// Petty cash yang sudah dipanggil Pengajuan Transfer (cara baca sama dengan F4:
// ptd_trs, tanpa kolom penghubung). Hasil: Map nomor petty cash -> nomor PJT.
const pckDiPjt = async (nomors) => {
  if (!nomors.length) return new Map();
  const [rows] = await db.query(
    `SELECT ptd_trs AS trs, MIN(ptd_nomor) AS pjt
     FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_trs IN (?)
     GROUP BY ptd_trs`,
    [nomors],
  );
  return new Map(rows.map((r) => [r.trs, r.pjt]));
};

// Petty cash yang mau dimasukkan belum boleh ada di PJT atau di rekap AKTIF lain.
const cekPettyCashBebas = async (nomors, nomorEdit) => {
  if (!nomors.length) return;
  const pjt = await pckDiPjt(nomors);
  if (pjt.size) {
    const [nomor, nomorPjt] = [...pjt][0];
    throw new Error(
      `Petty cash ${nomor} sudah diajukan di Pengajuan Transfer ${nomorPjt}.`,
    );
  }
  const [rekap] = await db.query(
    `SELECT d.rkbd_nota AS nota, d.rkbd_nomor AS rekap
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr h
       ON h.rkb_nomor = d.rkbd_nomor AND h.rkb_status = 'AKTIF'
     WHERE d.rkbd_tipe = ? AND d.rkbd_nota IN (?) AND d.rkbd_nomor <> ?
     LIMIT 1`,
    [TIPE_PCK, nomors, nomorEdit || ""],
  );
  if (rekap.length) {
    throw new Error(
      `Petty cash ${rekap[0].nota} sudah ada di rekap ${rekap[0].rekap}.`,
    );
  }
};

// Untuk dipilih di form. Petty cash milik rekap yang sedang diedit tidak dihitung
// terpakai (form sendiri yang mencegah duplikat di layar), sama seperti voucher.
const getPettyCashOptions = async (search = "", excludeNomor = "") => {
  const kata = `%${String(search || "").trim()}%`;
  const [rows] = await db.query(
    `SELECT h.pck_nomor AS nomor,
            DATE_FORMAT(h.pck_tanggal, '%Y-%m-%d') AS tanggal,
            IFNULL(h.pck_cab, '') AS store,
            IFNULL(g.gdg_nama, '') AS namaStore,
            IFNULL(h.pck_keterangan, '') AS keterangan,
            h.pck_total AS nominal
     FROM retail.tpettycash_klaim_hdr h
     LEFT JOIN retail.tgudang g ON g.gdg_kode = h.pck_cab
     WHERE ${SQL_PCK_SIAP}
       AND IFNULL(h.pck_total, 0) > 0
       AND (h.pck_nomor LIKE ? OR h.pck_cab LIKE ? OR g.gdg_nama LIKE ?)
     ORDER BY h.pck_tanggal DESC, h.pck_nomor DESC
     LIMIT 500`,
    [kata, kata, kata],
  );
  if (!rows.length) return [];

  const nomors = rows.map((r) => r.nomor);
  const [pjt, [rekap]] = await Promise.all([
    pckDiPjt(nomors),
    db.query(
      `SELECT DISTINCT d.rkbd_nota AS nota
       FROM trekap_bayar_dtl d
       INNER JOIN trekap_bayar_hdr h
         ON h.rkb_nomor = d.rkbd_nomor AND h.rkb_status = 'AKTIF'
       WHERE d.rkbd_tipe = ? AND d.rkbd_nota IN (?) AND d.rkbd_nomor <> ?`,
      [TIPE_PCK, nomors, excludeNomor || ""],
    ),
  ]);
  const dikecualikan = new Set(rekap.map((r) => r.nota));

  return rows
    .filter((r) => !pjt.has(r.nomor) && !dikecualikan.has(r.nomor))
    .slice(0, 200)
    .map((r) => ({
      ...r,
      nominal: round2(r.nominal),
      kategori: kategoriDari(TIPE_PCK),
      kategoriUrut: urutanKategori(TIPE_PCK),
    }));
};

// ── Ambil satu (edit + print) ─────────────────────────────------
const getById = async (nomor, user) => {
  const [[h]] = await db.query(
    `SELECT h.rkb_nomor AS nomor,
            DATE_FORMAT(h.rkb_tanggal, '%Y-%m-%d') AS tanggal,
            h.rkb_keterangan AS keterangan,
            h.rkb_status AS status,
            h.rkb_alasan_batal AS alasanBatal,
            h.user_create AS userCreate
     FROM trekap_bayar_hdr h
     WHERE h.rkb_nomor = ?`,
    [nomor],
  );
  if (!h) {
    throw new Error("Rekap pembayaran tidak ditemukan.");
  }
  const [rows] = await db.query(
    `SELECT d.rkbd_nourut AS noUrut,
            d.rkbd_sup_kode AS supKode,
            IFNULL(s.sup_nama, '') AS supNama,
            d.rkbd_bulan_tagihan AS bulanTagihan,
            d.rkbd_tipe AS tipe,
            d.rkbd_nota AS nota,
            DATE_FORMAT(d.rkbd_tgl_nota, '%Y-%m-%d') AS tglNota,
            d.rkbd_nilai_nota AS nilaiNota,
            d.rkbd_nominal AS nominal,
            DATE_FORMAT(d.rkbd_tgl_rencana, '%Y-%m-%d') AS tglRencana,
            d.rkbd_faktur_pajak AS fakturPajak,
            d.rkbd_invoice AS invoice,
            d.rkbd_keterangan AS keterangan,
            d.rkbd_vou_nomor AS vouNomor
     FROM trekap_bayar_dtl d
     LEFT JOIN tsupplier s ON s.sup_kode = d.rkbd_sup_kode
     WHERE d.rkbd_nomor = ?
     ORDER BY d.rkbd_nourut`,
    [nomor],
  );
  // Voucher yang sudah masuk Pengajuan Transfer: nomor PJT-nya ("-" bila
  // tercatat tanpa link). Baris VOU dengan pjtNomor tidak bisa diubah/dihapus.
  const vouRows = [...new Set(rows.map((r) => r.vouNomor).filter(Boolean))];
  const petaPjt = new Map();
  if (vouRows.length) {
    const [pj] = await db.query(
      `SELECT vou_nomor, vou_link FROM bayar_debet_detail
       WHERE vou_nomor IN (?)`,
      [vouRows],
    );
    for (const p of pj) petaPjt.set(p.vou_nomor, p.vou_link || "-");
  }
  const pckNota = rows.filter((r) => r.tipe === TIPE_PCK).map((r) => r.nota);
  const [petaVouRek, petaPck, petaPckPjt] = await Promise.all([
    petaRekeningVoucher(vouRows, user),
    ambilPettyCashBanyak(pckNota),
    pckDiPjt(pckNota),
  ]);
  const petaRek = await petaRekeningSupplier(
    rows
      .filter((r) => {
        const vk = String(r.vouNomor || "")
          .trim()
          .toUpperCase();
        return !(vk && petaVouRek.has(vk));
      })
      .map((r) => r.supKode),
    user,
  );
  const detail = rows.map((r) => {
    const vk = String(r.vouNomor || "")
      .trim()
      .toUpperCase();
    const rek =
      vk && petaVouRek.has(vk)
        ? petaVouRek.get(vk)
        : infoRekening(petaRek, r.supKode);
    const pck =
      r.tipe === TIPE_PCK ? petaPck.get(String(r.nota).toUpperCase()) : null;
    return {
      ...r,
      // Baris PCK tidak punya supplier: yang ditampilkan nama store
      supNama: pck ? pck.namaStore || pck.store : r.supNama,
      supBank: rek.bank,
      supRekening: rek.rekening,
      supAtasnama: rek.atasnama,
      jumlahRekening: rek.jumlahRekening,
      nilaiNota: Number(r.nilaiNota),
      nominal: Number(r.nominal),
      kategori: kategoriDari(r.tipe),
      kategoriUrut: urutanKategori(r.tipe),
      pjtNomor: r.vouNomor
        ? petaPjt.get(r.vouNomor) || ""
        : pck
          ? petaPckPjt.get(r.nota) || ""
          : "",
    };
  });
  return {
    ...h,
    bisaUbah: h.status === "AKTIF",
    total: round2(detail.reduce((s, d) => s + d.nominal, 0)),
    jumlahSupplier: new Set(detail.map((d) => d.supKode).filter(Boolean)).size,
    detail,
  };
};

// ── Nomor: P01-RKP.{tahun}.{5 digit}, dipanggil di dalam lock ─────────
const generateNomor = async (conn, tahun) => {
  const prefix = `${PREFIX_CABANG}-RKP.${tahun}.`;
  const [[row]] = await conn.query(
    `SELECT IFNULL(MAX(CAST(SUBSTRING(rkb_nomor, ?) AS UNSIGNED)), 0) AS mx
     FROM trekap_bayar_hdr
     WHERE rkb_nomor LIKE ?`,
    [prefix.length + 1, `${prefix}%`],
  );
  return `${prefix}${String(Number(row.mx) + 1).padStart(5, "0")}`;
};

// ── Validasi + normalisasi isi rekap ──────────────────────────────────
const siapkanData = async (
  payload,
  nomorEdit,
  bolehKosong = false,
  kunciVou = new Set(),
  kunciPck = new Set(),
) => {
  const { tanggal, keterangan, detail } = payload;

  if (!isTanggal(tanggal)) {
    throw new Error("Tanggal rekap tidak valid.");
  }
  const ket = String(keterangan || "").trim();
  if (ket.length > 200) {
    throw new Error("Keterangan maksimal 200 karakter.");
  }
  if (!Array.isArray(detail)) {
    throw new Error("Detail transaksi tidak valid.");
  }

  const supValid = new Set();
  const infoCache = new Map();
  const baris = [];

  // Voucher yang dipilih langsung (tipe VOU): data diambil dari server
  const petaVou = await ambilVoucherBanyak([
    ...new Set(
      detail
        .filter((x) => String(x?.tipe || "").toUpperCase() === TIPE_VOUCHER)
        .map((x) => String(x.nota || "").trim())
        .filter(Boolean),
    ),
  ]);
  const vouDiForm = new Set();

  // Petty cash Kaosan (tipe PCK): data juga dari server
  const petaPck = await ambilPettyCashBanyak([
    ...new Set(
      detail
        .filter((x) => String(x?.tipe || "").toUpperCase() === TIPE_PCK)
        .map((x) => String(x.nota || "").trim())
        .filter(Boolean),
    ),
  ]);
  const pckDiForm = new Set();

  for (let i = 0; i < detail.length; i++) {
    const d = detail[i] || {};
    const no = i + 1;
    const supKode = String(d.supKode || "").trim();
    const tipe = String(d.tipe || "")
      .trim()
      .toUpperCase();
    const nota = String(d.nota || "").trim();
    if (!supKode && !tipe && !nota) {
      continue; // baris kosong dilewati
    }
    const adalahVoucher = tipe === TIPE_VOUCHER;
    const adalahPck = tipe === TIPE_PCK;
    const tanpaSupplier = adalahVoucher || adalahPck;
    if (!tipe || !nota || (!tanpaSupplier && !supKode)) {
      throw new Error(`Baris ${no}: supplier, tipe, dan nota harus diisi.`);
    }
    if (!tanpaSupplier && !supValid.has(supKode)) {
      try {
        await voucherForm.getSupplier(supKode);
      } catch (e) {
        throw new Error(`Baris ${no}: supplier ${supKode} tidak ditemukan.`);
      }
      supValid.add(supKode);
    }
    if (!tanpaSupplier && !isBulan(d.bulanTagihan)) {
      throw new Error(`Baris ${no}: bulan tagihan tidak valid (YYYY-MM).`);
    }

    const nominal = round2(Math.abs(Number(d.nominal)));
    if (!tanpaSupplier && !(nominal > 0)) {
      throw new Error(`Baris ${no}: nominal harus lebih dari 0.`);
    }
    const tglRencana = d.tglRencana ? String(d.tglRencana) : null;
    if (tglRencana && !isTanggal(tglRencana)) {
      throw new Error(`Baris ${no}: tanggal rencana pembayaran tidak valid.`);
    }
    const faktur = String(d.fakturPajak || "").trim();
    const invoice = String(d.invoice || "").trim();
    const ketBaris = String(d.keterangan || "").trim();
    if (faktur.length > 30) {
      throw new Error(`Baris ${no}: faktur pajak maksimal 30 karakter.`);
    }
    if (invoice.length > 50) {
      throw new Error(`Baris ${no}: invoice maksimal 50 karakter.`);
    }
    if (ketBaris.length > 200) {
      throw new Error(`Baris ${no}: keterangan maksimal 200 karakter.`);
    }

    if (adalahVoucher) {
      const v = petaVou.get(nota.toUpperCase());
      if (!v) {
        throw new Error(`Baris ${no}: voucher ${nota} tidak ditemukan.`);
      }
      if (kunciVou.has(v.nomor)) {
        continue; // sudah masuk Pengajuan Transfer: baris lama dipertahankan
      }
      if (vouDiForm.has(v.nomor)) {
        throw new Error(`Baris ${no}: voucher ${v.nomor} diinput dua kali.`);
      }
      vouDiForm.add(v.nomor);
      if (!(v.nominal > 0.005)) {
        throw new Error(`Baris ${no}: nominal voucher ${v.nomor} nol.`);
      }
      // Supplier dan nominal selalu dari voucher, bukan dari payload
      baris.push({
        supKode: v.supKode,
        bulanTagihan: isBulan(d.bulanTagihan)
          ? String(d.bulanTagihan)
          : v.tanggal.slice(0, 7),
        tipe,
        voucher: true,
        info: { nomor: v.nomor, tanggal: v.tanggal, sisaNota: v.nominal },
        nominal: v.nominal,
        tglRencana,
        faktur,
        invoice,
        ketBaris,
      });
      continue;
    }

    if (adalahPck) {
      const p = petaPck.get(nota.toUpperCase());
      if (!p) {
        throw new Error(`Baris ${no}: petty cash ${nota} tidak ditemukan.`);
      }
      if (kunciPck.has(p.nomor)) {
        continue; // sudah masuk Pengajuan Transfer: baris lama dipertahankan
      }
      if (pckDiForm.has(p.nomor)) {
        throw new Error(`Baris ${no}: petty cash ${p.nomor} diinput dua kali.`);
      }
      pckDiForm.add(p.nomor);
      if (p.status !== "APPROVED" || p.pthNomor) {
        throw new Error(
          `Baris ${no}: petty cash ${p.nomor} belum APPROVED atau sudah diproses.`,
        );
      }
      if (!(p.nominal > 0.005)) {
        throw new Error(`Baris ${no}: nominal petty cash ${p.nomor} nol.`);
      }
      // Tanpa supplier; nominal selalu pck_total, bukan dari payload
      baris.push({
        supKode: "",
        bulanTagihan: isBulan(d.bulanTagihan)
          ? String(d.bulanTagihan)
          : (p.tanggal || tanggal).slice(0, 7),
        tipe,
        pck: true,
        info: { nomor: p.nomor, tanggal: p.tanggal, sisaNota: p.nominal },
        nominal: p.nominal,
        tglRencana,
        faktur,
        invoice,
        ketBaris,
      });
      continue;
    }

    const cacheKey = `${tipe}|${nota.toUpperCase()}|${supKode}`;
    let info = infoCache.get(cacheKey);
    if (!info) {
      try {
        info = await getInfoNota(tipe, nota, supKode, nomorEdit || "");
      } catch (e) {
        throw new Error(`Baris ${no}: ${e.message}`);
      }
      infoCache.set(cacheKey, info);
    }

    baris.push({
      supKode,
      bulanTagihan: String(d.bulanTagihan),
      tipe,
      info,
      nominal,
      tglRencana,
      faktur,
      invoice,
      ketBaris,
    });
  }

  if (!baris.length && !bolehKosong) {
    throw new Error("Minimal satu transaksi harus diisi.");
  }

  // Total per nota (nota yang sama boleh muncul lebih dari sekali, mis. cicilan)
  const totalPerNota = new Map();
  for (const b of baris) {
    if (b.voucher || b.pck) {
      continue;
    }
    const key = `${b.tipe}|${b.info.nomor}`;
    const cur = totalPerNota.get(key) || { total: 0, info: b.info };
    cur.total += b.nominal;
    totalPerNota.set(key, cur);
  }
  for (const { total, info } of totalPerNota.values()) {
    if (info.tersedia <= 0.005) {
      throw new Error(
        `Nota ${info.nomor} sudah terbayar atau sudah direncanakan seluruhnya di rekap lain.`,
      );
    }
    if (round2(total) > info.tersedia + 0.005) {
      throw new Error(
        `Nota ${info.nomor}: total rencana ${fmt(round2(total))} melebihi sisa yang tersedia ${fmt(info.tersedia)}.`,
      );
    }
  }

  await cekBentrokPobBpb(baris, nomorEdit);
  await cekVoucherBebas(
    baris.filter((b) => b.voucher).map((b) => b.info.nomor),
    nomorEdit,
  );
  await cekPettyCashBebas(
    baris.filter((b) => b.pck).map((b) => b.info.nomor),
    nomorEdit,
  );

  return { ket, baris };
};

// BPB dan POB milik PO yang sama tidak boleh sama-sama direncanakan, di rekap
// ini maupun rekap AKTIF lain: saat divoucher salah satunya pasti ditolak dan
// total rencana jadi dobel.
const cekBentrokPobBpb = async (baris, nomorEdit) => {
  const pob = [
    ...new Set(baris.filter((b) => b.tipe === "POB").map((b) => b.info.nomor)),
  ];
  const bpb = [
    ...new Set(baris.filter((b) => b.tipe === "BPB").map((b) => b.info.nomor)),
  ];
  const pesan = (po, nota) =>
    `PO ${po} dan BPB ${nota} (milik PO itu) tidak boleh direncanakan bersamaan.`;

  if (pob.length && bpb.length) {
    const [rows] = await db.query(
      `SELECT p.po_nomor AS po, b.bpb_nomor AS bpb
       FROM tpo_hdr p
       INNER JOIN tbpb_hdr b ON ${SQL_BPB_MILIK_PO("b", "p")}
       WHERE p.po_nomor IN (?) AND b.bpb_nomor IN (?)
       LIMIT 1`,
      [pob, bpb],
    );
    if (rows.length) {
      throw new Error(pesan(rows[0].po, rows[0].bpb));
    }
  }

  if (pob.length) {
    const [rows] = await db.query(
      `SELECT p.po_nomor AS po, b.bpb_nomor AS bpb, h.rkb_nomor AS rekap
       FROM tpo_hdr p
       INNER JOIN tbpb_hdr b ON ${SQL_BPB_MILIK_PO("b", "p")}
       INNER JOIN trekap_bayar_dtl d
         ON d.rkbd_tipe = 'BPB' AND d.rkbd_nota = b.bpb_nomor
        AND d.rkbd_vou_nomor = ''
       INNER JOIN trekap_bayar_hdr h
         ON h.rkb_nomor = d.rkbd_nomor AND h.rkb_status = 'AKTIF'
        AND h.rkb_nomor <> ?
       WHERE p.po_nomor IN (?)
       LIMIT 1`,
      [nomorEdit || "", pob],
    );
    if (rows.length) {
      throw new Error(
        `${pesan(rows[0].po, rows[0].bpb)} BPB itu sudah direncanakan di ${rows[0].rekap}.`,
      );
    }
  }

  if (bpb.length) {
    const [rows] = await db.query(
      `SELECT p.po_nomor AS po, b.bpb_nomor AS bpb, h.rkb_nomor AS rekap
       FROM tbpb_hdr b
       INNER JOIN tpo_hdr p ON ${SQL_BPB_MILIK_PO("b", "p")}
       INNER JOIN trekap_bayar_dtl d
         ON d.rkbd_tipe = 'POB' AND d.rkbd_nota = p.po_nomor
        AND d.rkbd_vou_nomor = ''
       INNER JOIN trekap_bayar_hdr h
         ON h.rkb_nomor = d.rkbd_nomor AND h.rkb_status = 'AKTIF'
        AND h.rkb_nomor <> ?
       WHERE b.bpb_nomor IN (?)
       LIMIT 1`,
      [nomorEdit || "", bpb],
    );
    if (rows.length) {
      throw new Error(
        `${pesan(rows[0].po, rows[0].bpb)} PO itu sudah direncanakan di ${rows[0].rekap}.`,
      );
    }
  }
};

// Peringatan (tidak menolak simpan): faktur yang sama dipakai supplier berbeda
const cariPeringatan = async (baris, nomorEdit) => {
  const peringatan = [];

  // Dalam rekap ini sendiri
  const perFaktur = new Map();
  for (const b of baris) {
    if (!b.faktur) {
      continue;
    }
    const set = perFaktur.get(b.faktur) || new Set();
    set.add(b.supKode);
    perFaktur.set(b.faktur, set);
  }
  for (const [f, sups] of perFaktur) {
    if (sups.size > 1) {
      peringatan.push(
        `Faktur pajak ${f} dipakai lebih dari satu supplier di rekap ini.`,
      );
    }
  }

  // Terhadap rekap AKTIF lain
  const pasang = [
    ...new Set(
      baris.filter((b) => b.faktur).map((b) => `${b.faktur}|${b.supKode}`),
    ),
  ];
  for (const p of pasang) {
    const [f, sup] = p.split("|");
    const [rows] = await db.query(
      `SELECT DISTINCT h.rkb_nomor AS nomor
       FROM trekap_bayar_dtl d
       INNER JOIN trekap_bayar_hdr h ON h.rkb_nomor = d.rkbd_nomor
       WHERE d.rkbd_faktur_pajak = ? AND h.rkb_status = 'AKTIF'
         AND d.rkbd_sup_kode <> ? AND h.rkb_nomor <> ?`,
      [f, sup, nomorEdit || ""],
    );
    if (rows.length) {
      peringatan.push(
        `Faktur pajak ${f} juga dipakai supplier lain di ${rows.map((r) => r.nomor).join(", ")}.`,
      );
    }
  }
  return peringatan;
};

// ── Simpan (baru bila nomorEdit kosong) ───────────────────────────────
// Satu named lock untuk baru + ubah: mencegah dua pengguna sama-sama lolos
// batas sisa nota dan mencegah nomor kembar.
const save = async (payload, userKode, nomorEdit = "") => {
  const conn = await db.getConnection();
  let lockDiambil = false;
  let transaksiMulai = false;
  try {
    const [[lk]] = await conn.query(`SELECT GET_LOCK(?, 10) AS ok`, [
      NAMA_LOCK,
    ]);
    if (Number(lk.ok) !== 1) {
      throw new Error("Sedang ada penyimpanan rekap lain, coba lagi sebentar.");
    }
    lockDiambil = true;

    let adaTerkunci = false;
    let kunciVou = new Set();
    let kunciPck = new Set();

    if (nomorEdit) {
      const [[cur]] = await conn.query(
        `SELECT rkb_status FROM trekap_bayar_hdr WHERE rkb_nomor = ?`,
        [nomorEdit],
      );
      if (!cur) {
        throw new Error("Rekap pembayaran tidak ditemukan.");
      }
      if (cur.rkb_status !== "AKTIF") {
        throw new Error("Rekap yang sudah dibatalkan tidak dapat diubah.");
      }
      // Baris transaksi yang sudah divoucher selalu terkunci. Baris VOU hanya
      // terkunci bila vouchernya sudah masuk Pengajuan Transfer.
      const [terkait] = await conn.query(
        `SELECT rkbd_vou_nomor AS vou, rkbd_tipe AS tipe FROM trekap_bayar_dtl
         WHERE rkbd_nomor = ? AND rkbd_vou_nomor <> ''`,
        [nomorEdit],
      );
      let terpakaiVou = new Set();
      if (terkait.length) {
        const [pj] = await conn.query(
          `SELECT DISTINCT vou_nomor FROM bayar_debet_detail
           WHERE vou_nomor IN (?)`,
          [terkait.map((r) => r.vou)],
        );
        terpakaiVou = new Set(pj.map((r) => r.vou_nomor));
      }
      kunciVou = new Set(
        terkait
          .filter((r) => r.tipe === TIPE_VOUCHER && terpakaiVou.has(r.vou))
          .map((r) => r.vou),
      );
      // Petty cash yang sudah diambil Pengajuan Transfer terkunci
      const [pckRows] = await conn.query(
        `SELECT rkbd_nota AS nota FROM trekap_bayar_dtl
         WHERE rkbd_nomor = ? AND rkbd_tipe = ?`,
        [nomorEdit, TIPE_PCK],
      );
      kunciPck = new Set([
        ...(await pckDiPjt(pckRows.map((r) => r.nota))).keys(),
      ]);
      adaTerkunci =
        terkait.some((r) => r.tipe !== TIPE_VOUCHER) ||
        kunciVou.size > 0 ||
        kunciPck.size > 0;
    }

    const { ket, baris } = await siapkanData(
      payload,
      nomorEdit,
      adaTerkunci,
      kunciVou,
      kunciPck,
    );
    const peringatan = await cariPeringatan(baris, nomorEdit);

    await conn.beginTransaction();
    transaksiMulai = true;

    let nomor = nomorEdit;
    if (nomorEdit) {
      await conn.query(
        `UPDATE trekap_bayar_hdr
         SET rkb_tanggal = ?, rkb_keterangan = ?,
             user_modified = ?, date_modified = NOW()
         WHERE rkb_nomor = ?`,
        [payload.tanggal, ket, userKode, nomorEdit],
      );
      await conn.query(
        `DELETE FROM trekap_bayar_dtl
         WHERE rkbd_nomor = ? AND rkbd_vou_nomor = ''${kunciPck.size ? " AND NOT (rkbd_tipe = ? AND rkbd_nota IN (?))" : ""}`,
        kunciPck.size ? [nomorEdit, TIPE_PCK, [...kunciPck]] : [nomorEdit],
      );
      // Baris VOU yang belum dipakai ikut diganti isi form; yang sudah dipakai
      // Pengajuan Transfer tetap.
      await conn.query(
        `DELETE FROM trekap_bayar_dtl
         WHERE rkbd_nomor = ? AND rkbd_tipe = ?${kunciVou.size ? " AND rkbd_vou_nomor NOT IN (?)" : ""}`,
        kunciVou.size
          ? [nomorEdit, TIPE_VOUCHER, [...kunciVou]]
          : [nomorEdit, TIPE_VOUCHER],
      );
    } else {
      nomor = await generateNomor(conn, payload.tanggal.substring(0, 4));
      await conn.query(
        `INSERT INTO trekap_bayar_hdr
           (rkb_nomor, rkb_tanggal, rkb_keterangan, rkb_status,
            user_create, date_create)
         VALUES (?, ?, ?, 'AKTIF', ?, NOW())`,
        [nomor, payload.tanggal, ket, userKode],
      );
    }

    let urut = 0;
    if (nomorEdit) {
      const [[mx]] = await conn.query(
        `SELECT IFNULL(MAX(rkbd_nourut), 0) AS mx
         FROM trekap_bayar_dtl WHERE rkbd_nomor = ?`,
        [nomorEdit],
      );
      urut = Number(mx.mx);
    }
    for (const b of baris) {
      urut++;
      await conn.query(
        `INSERT INTO trekap_bayar_dtl
           (rkbd_nomor, rkbd_nourut, rkbd_sup_kode, rkbd_bulan_tagihan,
            rkbd_tipe, rkbd_nota, rkbd_tgl_nota, rkbd_nilai_nota,
            rkbd_nominal, rkbd_tgl_rencana, rkbd_faktur_pajak,
            rkbd_invoice, rkbd_keterangan, rkbd_vou_nomor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nomor,
          urut,
          b.supKode,
          b.bulanTagihan,
          b.tipe,
          b.info.nomor,
          b.info.tanggal || null,
          b.info.sisaNota,
          TIPE_MINUS.includes(b.tipe) ? -b.nominal : b.nominal,
          b.tglRencana,
          b.faktur,
          b.invoice,
          b.ketBaris,
          b.voucher ? b.info.nomor : "",
        ],
      );
    }

    await conn.commit();
    return { nomor, peringatan };
  } catch (e) {
    if (transaksiMulai) {
      await conn.rollback();
    }
    throw e;
  } finally {
    if (lockDiambil) {
      try {
        await conn.query(`SELECT RELEASE_LOCK(?)`, [NAMA_LOCK]);
      } catch (err) {
        // lock otomatis lepas saat koneksi ditutup
      }
    }
    conn.release();
  }
};

module.exports = {
  searchSupplier,
  getSupplier,
  searchNota,
  getInfoNota,
  getTagihan,
  getVoucherOptions,
  getPettyCashOptions,
  getById,
  save,
  petaRekeningSupplier,
  petaRekeningVoucher,
  infoRekening,
  ambilPettyCashBanyak,
  pckDiPjt,
  TIPE_PCK,
};
