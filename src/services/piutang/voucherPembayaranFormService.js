const db = require("../../config/database");
const { getRekap } = require("../laporan/marketing/rekapPenawaranService");
const tutupBukuService = require("../tutupBukuService");
const { assertVoucherTidakDiRekap } = require("./rekapVoucherGuardService");
const {
  JENIS_PO_BAHAN,
  LABEL_JENIS_PO,
  TANGGAL_MULAI_PO_BAHAN,
  SQL_BPB_MILIK_PO,
  perluBreakdownCelup,
} = require("./voucherPoBahanKonstanta");
const {
  sqlNominalVoucher,
} = require("../pembelian/pengajuanTransferFormService");

// ── PO Lain-lain (tipe nota POL) ──────────────────────────────────────
// PPN per baris (tpo_dtl.pod_ppn), bukan header: beda supplier beda ketentuan.
// Rumus total sama persis dengan SQL_TOTAL_PO_LAIN di pengajuanTransferFormService.js
const SQL_TOTAL_PO_LAIN = `
  ROUND(
    SUM(d.pod_Jumlah * d.pod_hargabeli * (100 - d.pod_disc) / 100
        * (100 + d.pod_ppn) / 100),
  2)`;

// PO Bahan/Greige/Celup (tipe nota POB): PPN tetap di header PO
const SQL_TOTAL_PO_BAHAN = `
  ROUND(
    SUM(d.pod_Jumlah * d.pod_hargabeli * (100 - d.pod_disc) / 100)
    * IF(h.po_status_ppn = 1, (100 + h.po_ppn) / 100, 1),
  2)`;

// Nominal yang sudah diserahkan lewat Penyerahan Dana Belanja / Uang Muka atas satu
// (PO, supplier). Dikurangkan dari sisa PO. Syarat status sama dengan Pengajuan Transfer.
const SQL_NOMINAL_UANG_MUKA = `
  SELECT IFNULL(SUM(pd.pumd_nominal_ajuan), 0)
  FROM tpengajuan_uang_muka_dtl pd
  JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
  JOIN tpo_dtl x ON x.pod_po_Nomor = pd.pumd_nomor_sumber
                AND x.pod_nourut = pd.pumd_item_nourut
  WHERE pd.pumd_sumber = 'PO_LAIN_LAIN'
    AND pd.pumd_nomor_sumber = ?
    AND x.pod_sup_kode = ?
    AND (ph.pum_status = 'DIAJUKAN'
         OR (ph.pum_status = 'REALISASI' AND pd.pumd_status_acc = 'ACC'))`;

// Info satu (PO, supplier): total, yang sudah terpakai (voucher POL lain +
// Pengajuan Transfer langsung), dan status Uang Muka.
// excludeVou = nomor voucher yang sedang diedit; statusPpn null = tanpa filter.
const getInfoPoLain = async (po, sup, excludeVou = "", statusPpn = null) => {
  const [[tot]] = await db.query(
    `SELECT h.po_nomor AS nomor,
            DATE_FORMAT(h.po_tanggal,'%Y-%m-%d') AS tanggal,
            ${SQL_TOTAL_PO_LAIN} AS total
     FROM tpo_hdr h
     INNER JOIN tpo_dtl d
       ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
     WHERE h.po_nomor = ? AND h.po_jenis = 4 AND d.pod_sup_kode = ?
     GROUP BY h.po_nomor, h.po_tanggal
     ${statusPpn === null ? "" : "HAVING (MAX(d.pod_ppn) > 0) = ?"}`,
    statusPpn === null ? [po, sup] : [po, sup, statusPpn],
  );
  if (!tot) return null;

  const [[vou]] = await db.query(
    `SELECT IFNULL(SUM(v.voud_total), 0) AS sudah
     FROM tvoucher_dtl v
     INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
     WHERE v.voud_nota = ? AND v.voud_type = 'POL'
       AND vh.vou_sup_kode = ? AND v.voud_vou_nomor <> ?`,
    [tot.nomor, sup, excludeVou],
  );
  const [[pt]] = await db.query(
    `SELECT IFNULL(SUM(ptd_nominal), 0) AS sudah
     FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_trs = ? AND ptd_sup_kode = ? AND ptd_batal = ''`,
    [tot.nomor, sup],
  );
  const [[um]] = await db.query(
    `SELECT (${SQL_NOMINAL_UANG_MUKA}) AS nominal`,
    [tot.nomor, sup],
  );

  return {
    nomor: tot.nomor,
    tanggal: tot.tanggal,
    total: Number(tot.total),
    uangMuka: Number(um.nominal),
    // DP/Penyerahan Dana ikut dihitung sebagai yang sudah terpakai
    sudah: Number(vou.sudah) + Number(pt.sudah) + Number(um.nominal),
  };
};

// ── PO Non Bahan (tipe nota PON) ──────────────────────────────────────
// tgarmenpo_hdr/dtl (prefix POA/POO/POS/POK/POI). PPN di header (po_ppn, persen).
const SQL_TOTAL_PON = `
  ROUND((SUM(d.pod_jumlah * d.pod_harga)
    - IF(h.po_disc_tipe = 'P',
         ROUND(SUM(d.pod_jumlah * d.pod_harga) * h.po_disc_nilai / 100, 2),
         h.po_disc_nilai)) * (100 + h.po_ppn) / 100, 2)`;

// BPB Non Bahan (BPG) milik PO ini sudah masuk voucher → PO tidak boleh divoucher
const SQL_BPB_PON_SUDAH_VOUCHER = `
  EXISTS (
    SELECT 1 FROM tgarmenbpb_hdr b
    INNER JOIN tvoucher_dtl bv
      ON bv.voud_nota = b.bpb_nomor AND bv.voud_type = 'BPG'
    WHERE b.bpb_po_nomor = h.po_nomor
  )`;

// Nilai baris voucher PON yang dianggap sudah terpakai. Dasarnya Pengajuan
// Transfer aktif atas voucher itu (ptd_trs = nomor voucher, ptd_batal = ''),
// dibagi proporsional terhadap net voucher. Voucher yang belum punya baris
// pengajuan aktif dihitung penuh supaya PO tidak bisa divoucherkan dobel.
const sqlPonTerpakai = (v = "v") => `
  IF(EXISTS (SELECT 1 FROM finance.tpengajuan_transfer_dtl t
             WHERE t.ptd_trs = ${v}.voud_vou_nomor AND t.ptd_batal = ''),
     LEAST(${v}.voud_total,
       IFNULL(ROUND(${v}.voud_total * (
         SELECT SUM(t.ptd_nominal) FROM finance.tpengajuan_transfer_dtl t
         WHERE t.ptd_trs = ${v}.voud_vou_nomor AND t.ptd_batal = ''
       ) / NULLIF((
         SELECT ${sqlNominalVoucher("vh")} FROM tvoucher_hdr vh
         WHERE vh.vou_nomor = ${v}.voud_vou_nomor
       ), 0), 2), ${v}.voud_total)),
     ${v}.voud_total)`;

const getInfoPoNonBahan = async (
  po,
  sup,
  { excludeVou = "", statusPpn = null } = {},
) => {
  const params = [po, sup];
  let filterPpn = "";
  if (statusPpn !== null) {
    filterPpn = " AND (h.po_ppn > 0) = ?";
    params.push(statusPpn);
  }
  const [[tot]] = await db.query(
    `SELECT h.po_nomor AS nomor, h.po_jenis AS jenis,
            DATE_FORMAT(h.po_tanggal,'%Y-%m-%d') AS tanggal,
            ${SQL_TOTAL_PON} AS total
     FROM tgarmenpo_hdr h
     INNER JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
     WHERE h.po_nomor = ? AND h.po_sup_kode = ?${filterPpn}
     GROUP BY h.po_nomor, h.po_jenis, h.po_tanggal, h.po_ppn, h.po_disc_tipe, h.po_disc_nilai`,
    params,
  );
  if (!tot) return null;

  const [[vou]] = await db.query(
    `SELECT IFNULL(SUM(${sqlPonTerpakai("v")}), 0) AS sudah
     FROM tvoucher_dtl v
     WHERE v.voud_nota = ? AND v.voud_type = 'PON' AND v.voud_vou_nomor <> ?`,
    [tot.nomor, excludeVou],
  );
  const [[bv]] = await db.query(
    `SELECT IFNULL(SUM(v.voud_total), 0) AS dibayar
     FROM tgarmenbpb_hdr b
     INNER JOIN tvoucher_dtl v
       ON v.voud_nota = b.bpb_nomor AND v.voud_type = 'BPG'
     WHERE b.bpb_po_nomor = ? AND v.voud_vou_nomor <> ?`,
    [tot.nomor, excludeVou],
  );

  return {
    nomor: tot.nomor,
    jenis: tot.jenis,
    tanggal: tot.tanggal,
    total: Number(tot.total),
    sudah: Number(vou.sudah) + Number(bv.dibayar),
  };
};

// ── PO Bahan (tipe nota POB) — jenis 0/3 Bahan, 1 Greige, 2 Celup ─────
// Dasar nilai: tpo_dtl.pod_Jumlah, rumus sama dengan POL (SQL_TOTAL_PO_LAIN).
// pod_sup_kode di tpo_dtl kosong untuk jenis 0-3 → supplier dari tpo_hdr.po_sup_kode.
// Kepemilikan BPB oleh PO: lihat SQL_BPB_MILIK_PO (PO Greige tidak punya BPB sendiri).
// cekTanggal=false dipakai saat edit voucher yang sudah memuat PO itu.
const getInfoPoBahan = async (
  po,
  sup,
  { excludeVou = "", statusPpn = null, cekTanggal = true } = {},
) => {
  const params = [po, JENIS_PO_BAHAN, sup];
  let filter = "";
  if (cekTanggal) {
    filter += " AND h.po_tanggal >= ?";
    params.push(TANGGAL_MULAI_PO_BAHAN);
  }
  if (statusPpn !== null) {
    filter += " AND h.po_status_ppn = ?";
    params.push(statusPpn);
  }
  const [[tot]] = await db.query(
    `SELECT h.po_nomor AS nomor, h.po_jenis AS jenis,
            DATE_FORMAT(h.po_tanggal,'%Y-%m-%d') AS tanggal,
            ${SQL_TOTAL_PO_BAHAN} AS total
     FROM tpo_hdr h
     INNER JOIN tpo_dtl d
       ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
     WHERE h.po_nomor = ? AND h.po_jenis IN (?) AND h.po_sup_kode = ?${filter}
     GROUP BY h.po_nomor, h.po_jenis, h.po_tanggal, h.po_status_ppn, h.po_ppn`,
    params,
  );
  if (!tot) return null;

  const [[vou]] = await db.query(
    `SELECT IFNULL(SUM(v.voud_total), 0) AS sudah
     FROM tvoucher_dtl v
     INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
     WHERE v.voud_nota = ? AND v.voud_type = 'POB'
       AND vh.vou_sup_kode = ? AND v.voud_vou_nomor <> ?`,
    [tot.nomor, sup, excludeVou],
  );

  // BPB milik PO ini yang sudah divoucher (voucher lain): dihitung sebagai "sudah dibayar"
  const [[bv]] = await db.query(
    `SELECT IFNULL(SUM(v.voud_total), 0) AS dibayar
     FROM tpo_hdr p
     CROSS JOIN tbpb_hdr b
     INNER JOIN tvoucher_dtl v ON v.voud_nota = b.bpb_nomor
     WHERE p.po_nomor = ? AND v.voud_vou_nomor <> ?
       AND ${SQL_BPB_MILIK_PO("b", "p")}`,
    [tot.nomor, excludeVou],
  );

  return {
    nomor: tot.nomor,
    jenis: Number(tot.jenis),
    tanggal: tot.tanggal,
    total: Number(tot.total),
    sudah: Number(vou.sudah) + Number(bv.dibayar),
    dibayarBpb: Number(bv.dibayar),
  };
};

// Alasan spesifik saat getInfoPoBahan mengembalikan null (dipakai getNotaDetail dan save)
const alasanPoBahanTidakValid = async (po, sup, statusPpn) => {
  const [[p]] = await db.query(
    `SELECT po_jenis, po_sup_kode, po_status_ppn,
            DATE_FORMAT(po_tanggal,'%Y-%m-%d') AS tanggal
     FROM tpo_hdr WHERE po_nomor = ?`,
    [po],
  );
  if (!p) return `PO ${po} tidak ditemukan.`;
  if (!JENIS_PO_BAHAN.includes(Number(p.po_jenis))) {
    return `PO ${po} bukan PO Bahan, Greige, atau Celup.`;
  }
  if (String(p.po_sup_kode || "").trim() !== String(sup).trim()) {
    return `PO ${po} milik supplier ${p.po_sup_kode}, bukan ${sup}.`;
  }
  if (Number(p.po_status_ppn) !== Number(statusPpn)) {
    return `Status PPN PO (${Number(p.po_status_ppn) ? "PPN" : "Non PPN"}) tidak sama dengan voucher (${Number(statusPpn) ? "PPN" : "Non PPN"}).`;
  }
  if (p.tanggal < TANGGAL_MULAI_PO_BAHAN) {
    return `PO ${po} bertanggal sebelum ${TANGGAL_MULAI_PO_BAHAN} dan tidak bisa dibayar lewat tipe PO Bahan.`;
  }
  return `PO ${po} tidak memiliki baris bahan.`;
};

// Cabang efektif untuk nota BPB Jasa: irisan izin user (cabs; null = semua) dengan
// cabang yang dipilih (mis. "P05" untuk BPB Jasa MMT). null = tanpa filter cabang.
const cabEfektif = (cabs, pilih) => {
  const p = String(pilih || "")
    .trim()
    .toUpperCase();
  if (!p) return cabs;
  if (cabs && !cabs.includes(p)) return [];
  return [p];
};

// ── PO External MMT (POE) dan PO Jasa MMT (POJ) ──────────────────────
// Diperlakukan seperti PO Bahan: supplier harus cocok, voucher yang sedang diedit tidak
// dihitung "sudah dibayar", dan voucher atas BPB milik PO (khusus POE: tbpbpoexternal_hdr)
// ikut mengurangi sisa supaya PO dan BPB-nya tidak terbayar dobel.
// Total = nominal PO - DP (tabel dtl2), tidak pernah negatif.
const KONFIG_PO_MMT = {
  POE: {
    hdr: "tpoexternal_hdr",
    dtl2: "tpoexternal_dtl2",
    total: "h.poe_total",
    label: "PO External MMT",
  },
  POJ: {
    hdr: "tpojasa_mmt_hdr",
    dtl2: "tpojasa_mmt_dtl2",
    total: "IFNULL(h.poe_total_bersih, h.poe_total)",
    label: "PO Jasa MMT",
  },
};

const getInfoPoMmt = async (
  tipe,
  po,
  sup,
  { excludeVou = "", cabs = null } = {},
) => {
  const k = KONFIG_PO_MMT[tipe];
  const [[tot]] = await db.query(
    `SELECT h.poe_nomor AS nomor, h.poe_sup AS sup, h.poe_cab AS cab,
            DATE_FORMAT(h.poe_tanggal,'%Y-%m-%d') AS tanggal,
            GREATEST(0, IFNULL(${k.total}, 0) - IFNULL((
              SELECT SUM(c.poed2_nominal) FROM ${k.dtl2} c
              WHERE c.poed2_nomor = h.poe_nomor
            ), 0)) AS total
     FROM ${k.hdr} h
     WHERE h.poe_nomor = ?`,
    [po],
  );
  if (!tot) return { error: `${k.label} ${po} tidak ditemukan.` };
  if (
    cabs &&
    !cabs.includes(
      String(tot.cab || "")
        .trim()
        .toUpperCase(),
    )
  ) {
    return { error: `${k.label} ${po} bukan cabang anda.` };
  }
  if (String(tot.sup || "").trim() !== String(sup).trim()) {
    return {
      error: `${k.label} ${po} milik supplier ${tot.sup}, bukan ${sup}.`,
    };
  }

  const [[vou]] = await db.query(
    `SELECT IFNULL(SUM(v.voud_total), 0) AS sudah
     FROM tvoucher_dtl v
     WHERE v.voud_nota = ? AND v.voud_vou_nomor <> ?`,
    [tot.nomor, excludeVou],
  );
  let dibayarBpb = 0;
  if (tipe === "POE") {
    const [[bv]] = await db.query(
      `SELECT IFNULL(SUM(v.voud_total), 0) AS dibayar
       FROM tbpbpoexternal_hdr b
       INNER JOIN tvoucher_dtl v ON v.voud_nota = b.bpe_nomor
       WHERE b.bpe_po = ? AND v.voud_vou_nomor <> ?`,
      [tot.nomor, excludeVou],
    );
    dibayarBpb = Number(bv.dibayar);
  } else {
    // PO Jasa MMT: voucher atas BPB Jasa (tbpj_hdr) milik PO ikut mengurangi sisa
    const [[bv]] = await db.query(
      `SELECT IFNULL(SUM(v.voud_total), 0) AS dibayar
       FROM tbpj_hdr b
       INNER JOIN tvoucher_dtl v ON v.voud_nota = b.bpj_nomor
       WHERE b.bpj_po_nomor = ? AND v.voud_vou_nomor <> ?`,
      [tot.nomor, excludeVou],
    );
    dibayarBpb = Number(bv.dibayar);
  }
  return {
    nomor: tot.nomor,
    tanggal: tot.tanggal,
    label: k.label,
    total: Number(tot.total),
    sudah: Number(vou.sudah) + dibayarBpb,
  };
};

// BPB PO External tidak boleh divoucher bila PO-nya sudah divoucher langsung (POE).
const cekBpeVsPoe = async (bpe, excludeVou = "", cabs = null) => {
  const [[r]] = await db.query(
    `SELECT b.bpe_po AS po, b.bpe_cab AS cab,
            (SELECT COUNT(*) FROM tvoucher_dtl v
             WHERE v.voud_nota = b.bpe_po AND v.voud_vou_nomor <> ?) AS n
     FROM tbpbpoexternal_hdr b WHERE b.bpe_nomor = ?`,
    [excludeVou, bpe],
  );
  if (
    r &&
    cabs &&
    !cabs.includes(
      String(r.cab || "")
        .trim()
        .toUpperCase(),
    )
  ) {
    throw new Error(`BPB ${bpe} bukan cabang anda.`);
  }
  if (r && Number(r.n) > 0) {
    throw new Error(
      `PO ${r.po} sudah divoucher langsung (PO External). BPB ${bpe} tidak bisa divoucher lagi.`,
    );
  }
};

// BPB Jasa dari PO Jasa MMT tidak boleh divoucher bila PO-nya sudah divoucher langsung (POJ).
const cekBpjVsPoj = async (bpj, excludeVou = "") => {
  const [[r]] = await db.query(
    `SELECT b.bpj_po_nomor AS po,
            (SELECT COUNT(*) FROM tvoucher_dtl v
             WHERE v.voud_nota = b.bpj_po_nomor AND v.voud_vou_nomor <> ?) AS n
     FROM tbpj_hdr b
     INNER JOIN tpojasa_mmt_hdr m ON m.poe_nomor = b.bpj_po_nomor
     WHERE b.bpj_nomor = ?`,
    [excludeVou, bpj],
  );
  if (r && Number(r.n) > 0) {
    throw new Error(
      `PO ${r.po} sudah divoucher langsung (PO Jasa MMT). BPB ${bpj} tidak bisa divoucher lagi.`,
    );
  }
};

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// ── Total BPB Non Bahan (BPG) ──
// Total = jumlah x harga + PPN header PO Non Bahan induk (tgarmenpo_hdr.po_ppn,
// lewat bpb_po_nomor), sama dengan perlakuan PON. BPB tanpa PO atau PO tanpa PPN
// = tanpa PPN. BPB yang sudah punya voucher BPG bertanggal sebelum
// TANGGAL_MULAI_PPN_BPG tetap pra-PPN (data lama, supaya sisa PPN tidak muncul
// sebagai belum dibayar). b = alias tabel tgarmenbpb_hdr.
const TANGGAL_MULAI_PPN_BPG = "2026-12-16";
const sqlTotalBpg = (b) => `
  IFNULL((
    SELECT ROUND(SUM(x.bpbd_jumlah * x.bpbd_harga) * IF(
      EXISTS (SELECT 1 FROM tvoucher_dtl lv
              INNER JOIN tvoucher_hdr lh ON lh.vou_nomor = lv.voud_vou_nomor
              WHERE lv.voud_nota = ${b}.bpb_nomor AND lv.voud_type = 'BPG'
                AND lh.vou_tanggal < '${TANGGAL_MULAI_PPN_BPG}'),
      1,
      1 + IFNULL((SELECT po.po_ppn FROM tgarmenpo_hdr po
                  WHERE po.po_nomor = ${b}.bpb_po_nomor), 0) / 100
    ), 2)
    FROM tgarmenbpb_dtl x
    WHERE x.bpbd_nomor = ${b}.bpb_nomor
  ), 0)`;

// ── DP lewat voucher PO (POB/PON) yang dialokasikan ke BPB milik PO tsb ──
// DP = total semua voucher tipe PO atas PO itu. Dialokasikan berurutan ke BPB
// (tanggal, nomor) sampai habis. Deterministik, tidak bergantung status voucher BPB.
const alokasiFifo = (dp, daftar, nomor) => {
  let sisa = Number(dp) || 0;
  for (const b of daftar) {
    const kapasitas = Math.max(0, Number(b.total) - Number(b.terbayar || 0));
    const a = Math.min(kapasitas, Math.max(0, sisa));
    sisa -= a;
    if (b.nomor === nomor)
      return { total: Number(b.total), alokasi: round2(a) };
  }
  return { total: 0, alokasi: 0 };
};

// BPB Bahan (tbpb_hdr) milik PO yang sudah ada voucher POB
const getAlokasiDpBpb = async (bpbNomor) => {
  const [[po]] = await db.query(
    `SELECT c.po_nomor AS po
     FROM tbpb_hdr b
     CROSS JOIN tpo_hdr c
     WHERE b.bpb_nomor = ? AND ${SQL_BPB_MILIK_PO("b", "c")}
       AND EXISTS (SELECT 1 FROM tvoucher_dtl v
                   WHERE v.voud_nota = c.po_nomor AND v.voud_type = 'POB')
     LIMIT 1`,
    [bpbNomor],
  );
  if (!po) return { po: "", total: 0, alokasi: 0 };
  const [[dp]] = await db.query(
    `SELECT IFNULL(SUM(voud_total), 0) AS dp FROM tvoucher_dtl
     WHERE voud_nota = ? AND voud_type = 'POB'`,
    [po.po],
  );
  const [daftar] = await db.query(
    `SELECT b.bpb_nomor AS nomor,
            IFNULL((
              SELECT SUM((d.bpbD_HARGA*(100-d.bpbd_disc)/100)*d.bpbD_jumlah*
                         IF(p.po_status_ppn=1,((100+p.po_ppn)/100),1))
              FROM tbpb_dtl d
              INNER JOIN tpo_hdr p ON p.po_nomor = b.bpb_po_nomor
              WHERE d.bpbd_bpb_nomor = b.bpb_nomor
            ), 0) AS total, 
            IFNULL((SELECT SUM(v.voud_total) FROM tvoucher_dtl v
              WHERE v.voud_nota = b.bpb_nomor), 0) AS terbayar
     FROM tbpb_hdr b
     CROSS JOIN tpo_hdr c
     WHERE c.po_nomor = ? AND ${SQL_BPB_MILIK_PO("b", "c")}
     ORDER BY b.bpb_tanggal, b.bpb_nomor`,
    [po.po],
  );
  return { po: po.po, ...alokasiFifo(dp.dp, daftar, bpbNomor) };
};

// BPB Non Bahan (tgarmenbpb_hdr) milik PO Non Bahan yang sudah ada voucher PON
const getAlokasiDpBpg = async (bpbNomor) => {
  const [[h]] = await db.query(
    `SELECT bpb_po_nomor AS po FROM tgarmenbpb_hdr WHERE bpb_nomor = ?`,
    [bpbNomor],
  );
  if (!h || !h.po) return { po: "", total: 0, alokasi: 0 };
  const [[dp]] = await db.query(
    `SELECT IFNULL(SUM(${sqlPonTerpakai("v")}), 0) AS dp
     FROM tvoucher_dtl v
     WHERE v.voud_nota = ? AND v.voud_type = 'PON'`,
    [h.po],
  );
  if (!(Number(dp.dp) > 0)) return { po: h.po, total: 0, alokasi: 0 };
  const [daftar] = await db.query(
    `SELECT b.bpb_nomor AS nomor,
            ${sqlTotalBpg("b")} AS total,
            IFNULL((SELECT SUM(v.voud_total) FROM tvoucher_dtl v
                    WHERE v.voud_nota = b.bpb_nomor AND v.voud_type = 'BPG'), 0) AS terbayar
     FROM tgarmenbpb_hdr b
     WHERE b.bpb_po_nomor = ?
     ORDER BY b.bpb_tanggal, b.bpb_nomor`,
    [h.po],
  );
  return { po: h.po, ...alokasiFifo(dp.dp, daftar, bpbNomor) };
};

// Toleransi pembulatan jumlah (qty bisa desimal)
const EPS_JML = 0.0001;
const round4 = (n) => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;

// Nilai satu bahan untuk jumlah yang dibayar. Bila melunasi seluruh sisa, nilainya
// = sisa nilai bahan (bukan hitung ulang) supaya selisih pembulatan tidak menumpuk.
const nilaiBayarItem = (it, jumlahBayar) =>
  jumlahBayar >= it.jumlahSisa - EPS_JML
    ? it.nilaiSisa
    : round2(((jumlahBayar * it.harga * (100 - it.disc)) / 100) * it.faktor);

// Rincian bahan PO. Nilai penuh per bahan = jumlah × harga × (100−disc)/100 × faktor PPN
// header, dibulatkan 2 desimal; selisih pembulatan ditaruh di bahan terakhir supaya
// jumlah semua bahan = total PO.
// Sisa per bahan = jumlah PO − jumlah yang sudah dibayar di voucher LAIN.
// vouIni = voucher yang sedang diedit (pembayarannya dianggap milik sendiri).
const getItemsCelup = async (po, vouIni = "") => {
  const [rows] = await db.query(
    `SELECT d.pod_nourut AS nourut, d.pod_bhn_kode AS kode,
            IFNULL(b.Bhn_Name, '') AS nama, IFNULL(b.Bhn_satuan, '') AS satuan,
            d.pod_Jumlah AS jumlah, d.pod_hargabeli AS harga, d.pod_disc AS disc,
            d.pod_Jumlah * d.pod_hargabeli * (100 - d.pod_disc) / 100 AS dasar,
            IF(h.po_status_ppn = 1, (100 + h.po_ppn) / 100, 1) AS faktor,
            IFNULL((SELECT SUM(x.vdi_jumlah) FROM tvoucher_dtl_item x
                    WHERE x.vdi_nota = h.po_nomor AND x.vdi_pod_nourut = d.pod_nourut
                      AND x.vdi_vou_nomor <> ?), 0) AS jmlLain,
            IFNULL((SELECT SUM(x.vdi_nilai) FROM tvoucher_dtl_item x
                    WHERE x.vdi_nota = h.po_nomor AND x.vdi_pod_nourut = d.pod_nourut
                      AND x.vdi_vou_nomor <> ?), 0) AS nilaiLain,
            IFNULL((SELECT GROUP_CONCAT(x.vdi_vou_nomor ORDER BY x.vdi_vou_nomor SEPARATOR ', ')
                    FROM tvoucher_dtl_item x
                    WHERE x.vdi_nota = h.po_nomor AND x.vdi_pod_nourut = d.pod_nourut
                      AND x.vdi_vou_nomor <> ?), '') AS vouLain,
            IFNULL((SELECT SUM(x.vdi_jumlah) FROM tvoucher_dtl_item x
                    WHERE x.vdi_nota = h.po_nomor AND x.vdi_pod_nourut = d.pod_nourut
                      AND x.vdi_vou_nomor = ?), 0) AS jmlIni
     FROM tpo_hdr h
     INNER JOIN tpo_dtl d
       ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
     LEFT JOIN tbahan b ON b.Bhn_kode = d.pod_bhn_kode
     WHERE h.po_nomor = ?
     ORDER BY d.pod_nourut`,
    [vouIni, vouIni, vouIni, vouIni, po],
  );
  if (!rows.length) return [];
  const faktor = Number(rows[0].faktor);
  const total = round2(rows.reduce((s, r) => s + Number(r.dasar), 0) * faktor);
  const nilaiPenuh = rows.map((r) => round2(Number(r.dasar) * faktor));
  const selisih = round2(total - nilaiPenuh.reduce((s, n) => s + n, 0));
  nilaiPenuh[nilaiPenuh.length - 1] = round2(
    nilaiPenuh[nilaiPenuh.length - 1] + selisih,
  );

  return rows.map((r, idx) => {
    const jumlahLain = Number(r.jmlLain);
    const it = {
      nourut: Number(r.nourut),
      kode: r.kode,
      nama: r.nama,
      satuan: r.satuan,
      jumlah: Number(r.jumlah),
      harga: Number(r.harga),
      disc: Number(r.disc),
      faktor,
      jumlahLain,
      jumlahSisa: Math.max(0, round4(Number(r.jumlah) - jumlahLain)),
      nilaiSisa: Math.max(0, round2(nilaiPenuh[idx] - Number(r.nilaiLain))),
      vouLain: r.vouLain,
      milikIni: Number(r.jmlIni) > 0,
    };
    // default = bayar seluruh sisa; saat edit = jumlah yang tersimpan di voucher ini
    const jumlahBayar = it.milikIni
      ? Math.min(round4(r.jmlIni), it.jumlahSisa)
      : it.jumlahSisa;
    return { ...it, jumlahBayar, nilai: nilaiBayarItem(it, jumlahBayar) };
  });
};

// Voucher POB lama untuk PO ini yang TIDAK punya rincian bahan (dibayar utuh).
// utuhLain → PO tidak boleh dibreakdown. utuhIni → baris lama di voucher yang sedang diedit.
const cekModeCelup = async (po, vouIni = "") => {
  const [rows] = await db.query(
    `SELECT v.voud_vou_nomor AS vou, (i.vdi_nota IS NOT NULL) AS punyaItem
     FROM tvoucher_dtl v
     LEFT JOIN (SELECT DISTINCT vdi_vou_nomor, vdi_nota FROM tvoucher_dtl_item) i
            ON i.vdi_vou_nomor = v.voud_vou_nomor AND i.vdi_nota = v.voud_nota
     WHERE v.voud_nota = ? AND v.voud_type = 'POB'`,
    [po],
  );
  return {
    utuhLain: rows.some((r) => !r.punyaItem && r.vou !== vouIni),
    utuhIni: rows.some((r) => !r.punyaItem && r.vou === vouIni),
  };
};

// ── Resi Surat Jalan (tipe nota RES) ──────────────────────────────────
// Satu nota = satu nomor resi di tsj_hdr. Nilai = jumlah biaya_kirim semua SJ
// ber-resi itu. Resi yang tercatat di lebih dari satu ekspedisi ditolak (gagal
// aman) sampai nama ekspedisinya disamakan di Update Status SJ.
// excludeVou = voucher yang sedang diedit.
const getInfoResiSj = async (resi, excludeVou = "") => {
  const nomorResi = String(resi || "").trim();
  if (!nomorResi) return null;

  const [grup] = await db.query(
    `SELECT IFNULL(h.expedisi, '') AS expedisi,
            COUNT(*) AS jmlSj,
            ROUND(SUM(IFNULL(h.biaya_kirim, 0)), 2) AS total,
            IFNULL(DATE_FORMAT(MIN(h.tanggal_kirim), '%Y-%m-%d'),
                   DATE_FORMAT(CURDATE(), '%Y-%m-%d')) AS tanggal
     FROM tsj_hdr h
     WHERE h.nomor_resi = ? AND h.sj_status_otomatis <> 1
     GROUP BY IFNULL(h.expedisi, '')`,
    [nomorResi],
  );
  if (!grup.length) return null;
  if (grup.length > 1) {
    throw new Error(
      `Resi ${nomorResi} tercatat di lebih dari satu ekspedisi (${grup
        .map((g) => g.expedisi || "kosong")
        .join(", ")}). Samakan nama ekspedisinya di Update Status SJ dahulu.`,
    );
  }
  const g = grup[0];
  if (!(Number(g.total) > 0)) {
    throw new Error(`Biaya kirim resi ${nomorResi} masih 0.`);
  }

  const [[v]] = await db.query(
    `SELECT COUNT(*) AS n, IFNULL(MAX(voud_vou_nomor), '') AS vou
     FROM tvoucher_dtl
     WHERE voud_nota = ? AND voud_type = 'RES' AND voud_vou_nomor <> ?`,
    [nomorResi, excludeVou],
  );

  return {
    nomor: nomorResi,
    expedisi: g.expedisi,
    jmlSj: Number(g.jmlSj),
    total: Number(g.total),
    tanggal: g.tanggal,
    vouLain: Number(v.n) > 0 ? v.vou : "",
  };
};

// ── Cek tutup buku — sama pola dengan voucherPembayaranService.js ────
const cekIsTutupBuku = async (tanggal) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const limitDate =
    await tutupBukuService.getTanggalTutupBukuUntukTanggal(tanggal);
  limitDate.setHours(0, 0, 0, 0);

  const zCloseManual = await tutupBukuService.getManualTutupBuku("VOU");
  const tgl = new Date(tanggal);

  if (zCloseManual) {
    zCloseManual.setHours(0, 0, 0, 0);
    return tgl < zCloseManual;
  }
  return limitDate < today;
};

// ── Generate nomor: VOU/XXXXX/YYYY ───────────────────────────────────
// Delphi getmaxnomor: max(substr(vou_nomor,5,5)) + 100001, ambil 5 digit kanan
const getMaxNomor = async (tahun) => {
  const [[row]] = await db.query(
    `SELECT IFNULL(MAX(CAST(SUBSTR(vou_nomor, 5, 5) AS UNSIGNED)), 0) AS jumlah
     FROM tvoucher_hdr
     WHERE LEFT(vou_nomor, 3) = 'VOU'
       AND RIGHT(vou_nomor, 4) = ?`,
    [tahun],
  );
  const jumlah = 100001 + Number(row.jumlah);
  const seq = String(jumlah).slice(-5);
  return `VOU/${seq}/${tahun}`;
};

// ── Supplier ──────────────────────────────────────────────────────────
// Delphi edtSupKodeExit: SELECT sup_kode,sup_nama,sup_rekening,sup_bank,sup_cabang,sup_atasnama
const getSupplier = async (kode) => {
  const [[row]] = await db.query(
    `SELECT sup_kode AS kode, sup_nama AS nama, sup_rekening AS rekening,
            sup_bank AS bank, sup_cabang AS cabang, sup_atasnama AS atasnama
     FROM tsupplier
     WHERE sup_kode = ?`,
    [kode],
  );
  if (!row) throw new Error("Kode supplier tidak ditemukan.");
  return row;
};

// ── Search supplier ───────────────────────────────────────────────────
const searchSupplier = async (search = "") => {
  const [rows] = await db.query(
    `SELECT sup_kode AS kode, sup_nama AS nama
     FROM tsupplier
     WHERE sup_aktif = 'Y'
       AND (sup_kode LIKE ? OR sup_nama LIKE ?)
     ORDER BY sup_nama
     `,
    [`%${search}%`, `%${search}%`],
  );
  return rows;
};

// ── getBS untuk BPJ ───────────────────────────────────────────────────
// Delphi getbs: SELECT SUM(bpjd_bs_mitra) FROM tbpj_dtl WHERE bpjd_bpj_nomor=?
const getBs = async (nomor) => {
  const [[row]] = await db.query(
    `SELECT IFNULL(SUM(bpjd_bs_mitra), 0) AS bs
     FROM tbpj_dtl
     WHERE bpjd_bpj_nomor = ?`,
    [nomor],
  );
  return Number(row?.bs || 0);
};

// ── Load detail nota berdasarkan prefix ───────────────────────────────
// Delphi loaddatadetail: prefix determines query
// statusPpn: 0 atau 1
const getNotaDetail = async (
  kode,
  statusPpn = 0,
  type = null,
  supKode = "",
  cabs = null,
  cabPilih = "",
) => {
  const prefix = kode.substring(0, 3).toUpperCase();

  // "BPB Bahan" juga memuat Penerimaan Bahan MMT (MMT.REC.*) -> dihitung sbg tipe MMT.
  const resolvedType = type === "BPB" && prefix === "MMT" ? "MMT" : type || prefix;

  if (type === "RES") {
    const info = await getInfoResiSj(kode);
    if (!info) {
      throw new Error(`Resi ${kode} tidak ditemukan di Update Status SJ.`);
    }
    if (info.vouLain) {
      throw new Error(
        `Resi ${info.nomor} sudah ada di voucher ${info.vouLain}.`,
      );
    }
    return {
      tipe: "RES",
      nomor: info.nomor,
      tanggal: info.tanggal,
      keterangan: `${info.expedisi || "-"} | ${info.jmlSj} SJ`,
      jenis: "",
      nilai: info.total,
      nilaiMax: info.total,
      bs: 0,
      tarif: 0,
      potongan: 0,
      total: info.total,
    };
  }

  if (prefix === "PBG") {
    const [[lain]] = await db.query(
      `SELECT 1 AS x
       FROM tbpb_hdr b
       INNER JOIN tpo_hdr p ON p.po_nomor = b.bpb_po_nomor
       WHERE b.bpb_nomor = ? AND p.po_jenis = 4`,
      [kode],
    );
    if (lain) {
      throw new Error(
        "BPB dari PO Lain-lain dibayar lewat Pengajuan Transfer atau Uang Muka. Tidak bisa dibuat Voucher.",
      );
    }
  }

  if (type === "PON") {
    if (!supKode) throw new Error("Pilih supplier dahulu.");
    const info = await getInfoPoNonBahan(kode, supKode, {
      statusPpn: Number(statusPpn),
    });
    if (!info) {
      throw new Error(
        "PO Non Bahan tidak ditemukan untuk supplier ini (atau status PPN tidak sama dengan voucher).",
      );
    }
    const nilai = Math.round((info.total - info.sudah) * 100) / 100;
    if (nilai <= 0.005) {
      throw new Error(`PO ${info.nomor} sudah terbayar seluruhnya.`);
    }
    return {
      tipe: "PON",
      nomor: info.nomor,
      tanggal: info.tanggal,
      keterangan: `PO Non Bahan ${info.jenis}`,
      jenis: "",
      nilai,
      nilaiMax: nilai,
      bs: 0,
      tarif: 0,
      potongan: 0,
      total: nilai,
    };
  }

  if (type === "POL") {
    if (!supKode) throw new Error("Pilih supplier dahulu.");
    const info = await getInfoPoLain(kode, supKode, "", Number(statusPpn));
    if (!info) {
      throw new Error(
        "PO Lain-lain tidak ditemukan untuk supplier ini (atau status PPN tidak sama dengan voucher).",
      );
    }

    const nilai = Math.round((info.total - info.sudah) * 100) / 100;
    if (nilai <= 0.005) {
      throw new Error(`PO ${info.nomor} sudah terbayar / diajukan seluruhnya.`);
    }
    return {
      tipe: "POL",
      nomor: info.nomor,
      tanggal: info.tanggal,
      keterangan:
        info.uangMuka > 0
          ? `PO Lain-lain | sudah dikurangi dana belanja ${info.uangMuka.toLocaleString("id-ID")}`
          : "PO Lain-lain",
      jenis: "",
      nilai,
      nilaiMax: nilai,
      bs: 0,
      tarif: 0,
      potongan: 0,
      total: nilai,
    };
  }

  if (resolvedType === "POE" || resolvedType === "POJ" || prefix === "PJM") {
    if (!supKode) throw new Error("Pilih supplier dahulu.");
    const tipe = resolvedType === "POE" ? "POE" : "POJ";
    const info = await getInfoPoMmt(tipe, kode, supKode, { cabs });
    if (info.error) throw new Error(info.error);
    const nilai = Math.round((info.total - info.sudah) * 100) / 100;
    if (nilai <= 0.005) {
      throw new Error(`PO ${info.nomor} sudah terbayar seluruhnya.`);
    }
    return {
      tipe,
      nomor: info.nomor,
      tanggal: info.tanggal,
      keterangan: info.label,
      jenis: "",
      nilai,
      nilaiMax: nilai,
      bs: 0,
      tarif: 0,
      potongan: 0,
      total: nilai,
    };
  }

  if (type === "POB") {
    if (!supKode) throw new Error("Pilih supplier dahulu.");
    const info = await getInfoPoBahan(kode, supKode, {
      statusPpn: Number(statusPpn),
    });
    if (!info) {
      throw new Error(await alasanPoBahanTidakValid(kode, supKode, statusPpn));
    }

    // Per bahan (ceklis) hanya bila belum ada BPB milik PO ini yang divoucher
    // dan belum ada voucher nilai bebas atas PO ini. Selain itu langsung nilai bebas.
    if (perluBreakdownCelup(info.jenis, supKode) && info.dibayarBpb <= 0) {
      const mode = await cekModeCelup(info.nomor);
      if (!mode.utuhLain) {
        const items = await getItemsCelup(info.nomor);
        const tersedia = items.filter((i) => i.jumlahSisa > EPS_JML);
        if (!tersedia.length) {
          throw new Error(`Semua bahan PO ${info.nomor} sudah dibayar.`);
        }
        return {
          tipe: "POB",
          nomor: info.nomor,
          tanggal: info.tanggal,
          keterangan: LABEL_JENIS_PO[info.jenis] || "PO Bahan",
          jenis: "",
          breakdown: true,
          items: items.map((i) => ({ ...i, checked: false })),
          nilai: 0,
          nilaiMax: round2(tersedia.reduce((s, i) => s + i.nilaiSisa, 0)),
          // mode nilai bebas (DP / bayar sebagian), batas = sisa PO
          bisaBebas: true,
          nilaiMaxBebas: Math.max(0, round2(info.total - info.sudah)),
          bs: 0,
          tarif: 0,
          potongan: 0,
          total: 0,
        };
      }
    }

    const nilai = Math.round((info.total - info.sudah) * 100) / 100;
    if (nilai <= 0.005) {
      throw new Error(`PO ${info.nomor} sudah terbayar seluruhnya.`);
    }
    return {
      tipe: "POB",
      nomor: info.nomor,
      tanggal: info.tanggal,
      keterangan: LABEL_JENIS_PO[info.jenis] || "PO Bahan",
      jenis: "",
      nilai,
      nilaiMax: nilai,
      bs: 0,
      tarif: 0,
      potongan: 0,
      total: nilai,
    };
  }

  let sql = "";
  let params = [kode];

  // BPB Jasa: batasi cabang (izin user + pilihan "BPB Jasa MMT" = P05)
  const bpjCab = cabEfektif(cabs, cabPilih);
  if (
    bpjCab &&
    bpjCab.length === 0 &&
    (["BJG", "BJS"].includes(prefix) || type === "BPJ")
  )
    throw new Error("BPB Jasa bukan cabang anda.");

  if (prefix === "RTG") {
    sql = `
      SELECT 'RET' AS Tipe, ret_nomor AS Nomor,
             DATE_FORMAT(ret_tanggal, '%Y-%m-%d') AS Tanggal,
             ret_keterangan AS Keterangan,
             SUM(RETD_HARGA * RETD_jumlah *
               IF(ret_sts_ppn=1,((100+ret_ppn)/100),1)) AS Total,
             IFNULL((
               SELECT SUM(voud_total) FROM tvoucher_dtl
               WHERE voud_nota = ret_nomor
             ), 0) AS SudahDibayar
      FROM tret_hdr
      INNER JOIN tret_dtl ON ret_nomor = retd_ret_nomor
      WHERE ret_nomor = ? AND ret_sts_ppn = ${statusPpn}`;
  } else if (prefix === "PBG") {
    sql = `
      SELECT 'BPB' AS Tipe, bpb_nomor AS Nomor,
             DATE_FORMAT(bpb_tanggal, '%Y-%m-%d') AS Tanggal,
             bpb_keterangan AS Keterangan,
             SUM((bpbD_HARGA*(100-bpbd_disc)/100)*bpbD_jumlah*
               IF(po_status_ppn=1,((100+po_ppn)/100),1)) AS Total,
             IFNULL((
               SELECT SUM(voud_total) FROM tvoucher_dtl
               WHERE voud_nota = bpb_nomor
             ), 0) AS SudahDibayar
      FROM tbpb_hdr
      INNER JOIN tbpb_dtl ON bpb_nomor = bpbd_bpb_nomor
      INNER JOIN tpo_hdr ON bpb_po_nomor = po_nomor
      WHERE bpb_nomor = ? AND po_status_ppn = ${statusPpn}`;
  } else if (["BJG", "BJS"].includes(prefix)) {
    sql = `
      SELECT 'BPJ' AS Tipe, bpj_nomor AS Nomor,
             DATE_FORMAT(bpj_tanggal, '%Y-%m-%d') AS Tanggal,
             bpj_keterangan AS Keterangan,
             COALESCE(bpj_nilai, COALESCE(pojh_tarif, ROUND(poe_total_bersih / NULLIF(poe_jumlah, 0), 4)) * BPJ_JUMLAH) *
               IF(COALESCE(pojh_status_ppn, bpj_status_ppn)=1,((100+COALESCE(pojh_ppn, bpj_ppn))/100),1) AS Total,
             IFNULL((
               SELECT SUM(voud_total) FROM tvoucher_dtl
               WHERE voud_nota = bpj_nomor
             ), 0) AS SudahDibayar
      FROM tbpj_hdr
      LEFT JOIN tpojasa_hdr ON bpj_po_nomor = pojh_nomor
      LEFT JOIN tpojasa_mmt_hdr ON bpj_po_nomor = poe_nomor
      WHERE bpj_nomor = ?
        AND COALESCE(pojh_status_ppn, bpj_status_ppn) = ${statusPpn}
        ${bpjCab ? "AND bpj_cab IN (?)" : ""}`;
    if (bpjCab) params.push(bpjCab);
  } else if (prefix === "PJG") {
    // PJG tidak pakai filter statusPpn
    sql = `
      SELECT 'PJG' AS Tipe, pojh_nomor AS Nomor,
             DATE_FORMAT(pojh_tanggal, '%Y-%m-%d') AS Tanggal,
             'Potongan bahan' AS Keterangan,
             SUM(pojd_harga * pojd_jumlah) AS Total,
             IFNULL((
               SELECT SUM(voud_total) FROM tvoucher_dtl
               WHERE voud_nota = pojh_nomor
             ), 0) AS SudahDibayar
      FROM tpojasa_hdr
      INNER JOIN tpojasa_dtl ON pojh_nomor = pojd_pojh_nomor
      WHERE pojh_nomor = ?`;
  } else if (prefix === "POE") {
    sql = `
      SELECT 'POE' AS Tipe, h.poe_nomor AS Nomor,
             DATE_FORMAT(h.poe_tanggal, '%Y-%m-%d') AS Tanggal,
             'PO External' AS Keterangan,
             (h.poe_total - IFNULL((
               SELECT SUM(c.poed2_nominal) FROM tpoexternal_dtl2 c
               WHERE c.poed2_nomor = h.poe_nomor
             ), 0)) AS Total,
             IFNULL((
               SELECT SUM(v.voud_total) FROM tvoucher_dtl v
               WHERE v.voud_nota = h.poe_nomor
             ), 0) AS SudahDibayar
      FROM tpoexternal_hdr h
      WHERE h.poe_nomor = ?`;
  } else if (prefix === "PJM" || resolvedType === "POJ") {
    sql = `
      SELECT 'POJ' AS Tipe, h.poe_nomor AS Nomor,
             DATE_FORMAT(h.poe_tanggal, '%Y-%m-%d') AS Tanggal,
             'PO Jasa MMT' AS Keterangan,
             (IFNULL(h.poe_total_bersih, h.poe_total) - IFNULL((
               SELECT SUM(c.poed2_nominal) FROM tpojasa_mmt_dtl2 c
               WHERE c.poed2_nomor = h.poe_nomor
             ), 0)) AS Total,
             IFNULL((
               SELECT SUM(v.voud_total) FROM tvoucher_dtl v
               WHERE v.voud_nota = h.poe_nomor
             ), 0) AS SudahDibayar
      FROM tpojasa_mmt_hdr h
      WHERE h.poe_nomor = ?`;
  } else if (resolvedType === "MMT") {
    sql = `
    SELECT 'MMT' AS Tipe, h.rec_nomor AS Nomor,
           DATE_FORMAT(h.rec_tanggal, '%Y-%m-%d') AS Tanggal,
           IFNULL(h.rec_keterangan, IFNULL(h.rec_memo, '')) AS Keterangan,
           -- PPN mengikuti PO MMT asal penerimaan (rec_memo = nomor PO): po_istax=1
           -- memakai tarif po_taxamount (default 11, sama dengan calculatePoTotals).
           ROUND(IFNULL((
             SELECT SUM(
               IF(d.recd_harga < 200000,
                 d.recd_harga * d.recd_qty_terima
                   -- harga per m2: qty roll x luas roll (panjang x lebar master)
                   * IF(UPPER(TRIM(IFNULL(b.brg_satuan_harga, ''))) = 'M2',
                        COALESCE(NULLIF(b.brg_panjang * b.brg_lebar, 0), 1), 1),
                 d.recd_harga
               )
             )
             FROM trec_mmt_dtl d
             LEFT JOIN tbarang_mmt b ON b.brg_kode = d.recd_brg_kode
             WHERE d.recd_rec_nomor = h.rec_nomor
           ), 0) * IFNULL(
           (SELECT IF(p.po_istax = 1,
                 1 + IF(p.po_taxamount > 0 AND p.po_taxamount <= 100, p.po_taxamount, 11) / 100,
                 1)
          FROM tpo_mmt_hdr p
          WHERE UPPER(TRIM(p.po_nomor)) = UPPER(TRIM(h.rec_memo))
          LIMIT 1), 1), 2) AS Total,
           IFNULL((
             SELECT SUM(voud_total) FROM tvoucher_dtl
             WHERE voud_nota = h.rec_nomor
           ), 0) AS SudahDibayar
    FROM trec_mmt_hdr h
    WHERE h.rec_nomor = ?`;
  } else if (resolvedType === "BPE") {
    sql = `
    SELECT 'BPE' AS Tipe, h.bpe_nomor AS Nomor,
           DATE_FORMAT(h.bpe_tanggal, '%Y-%m-%d') AS Tanggal,
           IFNULL(h.bpe_spk_nomor, IFNULL(h.bpe_ket, '')) AS Keterangan,
           -- proporsi qty BPB terhadap qty PO (satu PO bisa punya beberapa BPB)
           IFNULL(LEAST(poe.poe_total,
             ROUND(poe.poe_total * h.bpe_jumlah / NULLIF(poe.poe_jumlah, 0), 2)),
             IFNULL(poe.poe_total, 0)) AS Total,
           IFNULL((
             SELECT SUM(voud_total) FROM tvoucher_dtl
             WHERE voud_nota = h.bpe_nomor
           ), 0) AS SudahDibayar
    FROM tbpbpoexternal_hdr h
    LEFT JOIN tpoexternal_hdr poe ON poe.poe_nomor = h.bpe_po
    WHERE h.bpe_nomor = ?`;
  } else if (resolvedType === "BPG") {
    sql = `
    SELECT 'BPG' AS Tipe, h.bpb_nomor AS Nomor,
           DATE_FORMAT(h.bpb_tanggal, '%Y-%m-%d') AS Tanggal,
           IFNULL(h.bpb_ket, '') AS Keterangan,
           h.bpb_jenis AS Jenis,
           ${sqlTotalBpg("h")} AS Total,
           IFNULL((
             SELECT SUM(voud_total) FROM tvoucher_dtl
             WHERE voud_nota = h.bpb_nomor
           ), 0) AS SudahDibayar
    FROM tgarmenbpb_hdr h
    WHERE h.bpb_nomor = ?`;
  } else {
    throw new Error("Tipe nota tidak dikenali.");
  }

  const [[row]] = await db.query(sql, params);
  // Query agregat (SUM tanpa GROUP BY) selalu mengembalikan 1 baris berisi NULL
  // kalau tidak ada yang cocok, jadi yang dicek harus Nomor, bukan hanya row.
  if (!row || !row.Nomor) {
    if (["BJG", "BJS"].includes(prefix)) {
      // Bedakan: nota tidak ada, di luar cabang, atau status PPN tidak sama dengan voucher
      const [[bj]] = await db.query(
        `SELECT bpj_cab AS cab,
                COALESCE(pojh_status_ppn, bpj_status_ppn) AS ppn,
                COALESCE(pojh_ppn, bpj_ppn) AS persen
         FROM tbpj_hdr
         LEFT JOIN tpojasa_hdr ON bpj_po_nomor = pojh_nomor
         WHERE bpj_nomor = ?`,
        [kode],
      );
      if (!bj) throw new Error(`Nota ${kode} tidak ditemukan.`);
      if (
        bpjCab &&
        !bpjCab.includes(
          String(bj.cab || "")
            .trim()
            .toUpperCase(),
        )
      )
        throw new Error(`Nota ${kode} bukan cabang anda.`);
      const notaPpn = Number(bj.ppn) === 1;
      const vouPpn = Number(statusPpn) === 1;
      if (notaPpn !== vouPpn) {
        throw new Error(
          notaPpn
            ? `Nota ${kode} memakai PPN (${Number(bj.persen) || 0}%), tapi voucher ini Non PPN. Centang PPN pada voucher, atau pilih nota lain.`
            : `Nota ${kode} tidak memakai PPN, tapi voucher ini memakai PPN. Hilangkan centang PPN pada voucher, atau pilih nota lain.`,
        );
      }
      throw new Error(`Nota ${kode} tidak bisa dipanggil.`);
    }
    if (["RTG", "PBG"].includes(prefix)) {
      throw new Error(
        `Nota ${kode} tidak ditemukan, atau status PPN nota tidak sama dengan voucher (voucher: ${Number(statusPpn) === 1 ? "PPN" : "Non PPN"}). Samakan centang PPN voucher dengan nota.`,
      );
    }
    throw new Error("Nota tidak ditemukan.");
  }

  if (resolvedType === "BPE") await cekBpeVsPoe(row.Nomor, "", cabs);
  if (resolvedType === "BPJ") await cekBpjVsPoj(row.Nomor);

  let nilai = round2(Number(row.Total) - Number(row.SudahDibayar));
  let keterangan = row.Keterangan;

  // DP lewat voucher PO (POB/PON) dipotongkan ke BPB milik PO tsb
  let dpAlok = null;
  if (prefix === "PBG") dpAlok = await getAlokasiDpBpb(row.Nomor);
  else if (resolvedType === "BPG" && Number(row.Total) > 0)
    dpAlok = await getAlokasiDpBpg(row.Nomor);
  if (dpAlok && dpAlok.alokasi > 0) {
    nilai = round2(nilai - dpAlok.alokasi);
    if (nilai <= 0.005) {
      throw new Error(
        `Nota ${row.Nomor} sudah tertutup oleh DP PO ${dpAlok.po}.`,
      );
    }
    keterangan = `${keterangan || ""} | DP PO ${dpAlok.po} dipotong ${dpAlok.alokasi.toLocaleString("id-ID")}`;
  }
  const nilaiMax = nilai;

  let bs = 0;
  if (["BJG", "BJS"].includes(prefix)) bs = await getBs(kode);

  return {
    tipe: row.Tipe,
    nomor: row.Nomor,
    tanggal: row.Tanggal,
    keterangan,
    jenis: row.Jenis || "",
    nilai,
    nilaiMax,
    bs,
    tarif: 0,
    potongan: 0,
    total: nilai,
  };
};

// ── Search nota untuk modal bantuan ──────────────────────────────────
// Delphi F1/F2/F3/F4/F5 pada GridDetail col2
const searchNota = async (
  type,
  supKode,
  search = "",
  cabs = null,
  cabPilih = "",
  statusPpn = null, // 0/1 = saring nota BPJ sesuai status PPN voucher; null = semua
) => {
  let sql = "";
  const params = [];
  const like = `%${search}%`;

  if (type === "RTG") {
    sql = `SELECT ret_nomor AS Nomor, DATE_FORMAT(ret_tanggal,'%Y-%m-%d') AS Tanggal,
            ret_keterangan AS Keterangan, sup_nama AS Supplier
           FROM tret_hdr
           INNER JOIN tsupplier ON sup_kode = ret_sup_kode
           WHERE sup_kode = ?
             ${search ? "AND (ret_nomor LIKE ? OR sup_nama LIKE ?)" : ""}
           ORDER BY ret_tanggal DESC LIMIT 100`;
    params.push(supKode);
    if (search) params.push(like, like);
  } else if (type === "BPB") {
    // Gabung BPB Bahan (tbpb_hdr) + Penerimaan Bahan MMT (trec_mmt_hdr, belum closed).
    sql = `(SELECT bpb_nomor AS Nomor, DATE_FORMAT(bpb_tanggal,'%Y-%m-%d') AS Tanggal,
            bpb_keterangan AS Keterangan, sup_nama AS Supplier, 'GARMEN' AS Divisi
           FROM tbpb_hdr
           INNER JOIN tsupplier ON sup_kode = bpb_sup_kode
           WHERE sup_kode = ?
             AND NOT EXISTS (
               SELECT 1 FROM tpo_hdr px
               WHERE px.po_nomor = bpb_po_nomor AND px.po_jenis = 4
             )
             ${search ? "AND (bpb_nomor LIKE ? OR sup_nama LIKE ?)" : ""})
           UNION ALL
           (SELECT h.rec_nomor, DATE_FORMAT(h.rec_tanggal,'%Y-%m-%d'),
            IFNULL(h.rec_keterangan, IFNULL(h.rec_memo, '')), s.sup_nama, 'MMT'
           FROM trec_mmt_hdr h
           INNER JOIN tsupplier s ON s.sup_kode = h.rec_sup_kode
           WHERE h.rec_sup_kode = ? AND h.rec_isclosed = 0
             ${search ? "AND (h.rec_nomor LIKE ? OR s.sup_nama LIKE ?)" : ""})
           ORDER BY Tanggal DESC LIMIT 100`;
    params.push(supKode);
    if (search) params.push(like, like);
    params.push(supKode);
    if (search) params.push(like, like);
  } else if (type === "BPJ") {
    const cabBpj = cabEfektif(cabs, cabPilih);
    if (cabBpj && cabBpj.length === 0) return [];
    sql = `SELECT bpj_nomor AS Nomor, 
                  bpj_cab AS Cab,
                  DATE_FORMAT(bpj_tanggal,'%Y-%m-%d') AS Tanggal,
                  bpj_keterangan AS Keterangan, 
                  sup_nama AS Supplier,
                  (COALESCE(bpj_nilai, COALESCE(pojh_tarif, ROUND(poe_total_bersih / NULLIF(poe_jumlah, 0), 4)) * BPJ_JUMLAH) * IF(COALESCE(pojh_status_ppn, bpj_status_ppn)=1,((100+COALESCE(pojh_ppn, bpj_ppn))/100),1)) AS Total,
                  IFNULL((
                    SELECT SUM(voud_total) FROM tvoucher_dtl
                    WHERE voud_nota = bpj_nomor
                  ), 0) AS SudahDibayar
           FROM tbpj_hdr
           LEFT JOIN tpojasa_hdr ON bpj_po_nomor = pojh_nomor
           LEFT JOIN tpojasa_mmt_hdr ON bpj_po_nomor = poe_nomor
           INNER JOIN tsupplier ON sup_kode = bpj_sup_kode
           WHERE sup_kode = ?
             ${cabBpj ? "AND bpj_cab IN (?)" : ""}
             ${statusPpn === null ? "" : "AND COALESCE(pojh_status_ppn, bpj_status_ppn) = ?"}
             ${search ? "AND (bpj_nomor LIKE ? OR sup_nama LIKE ?)" : ""}
           HAVING (Total - SudahDibayar) > 0.005
           ORDER BY bpj_tanggal DESC LIMIT 100`;
    params.push(supKode);
    if (cabBpj) params.push(cabBpj);
    if (statusPpn !== null) params.push(statusPpn);
    if (search) params.push(like, like);
  } else if (type === "PJG") {
    // Delphi F5: pojd_statuspotong=1
    sql = `SELECT DISTINCT pojh_nomor AS Nomor, DATE_FORMAT(pojh_tanggal,'%Y-%m-%d') AS Tanggal,
            pojh_keterangan AS Keterangan, sup_nama AS Supplier
           FROM tpojasa_hdr
           INNER JOIN tpojasa_dtl ON pojd_pojh_nomor = pojh_nomor
           INNER JOIN tsupplier ON sup_kode = pojh_sup_kode
           WHERE sup_kode = ? AND pojd_statuspotong = 1
             ${search ? "AND (pojh_nomor LIKE ? OR sup_nama LIKE ?)" : ""}
           ORDER BY pojh_tanggal DESC LIMIT 100`;
    params.push(supKode);
    if (search) params.push(like, like);
  } else if (type === "POE" || type === "POJ") {
    // Hanya PO yang masih punya sisa (sama seperti PO Bahan); semua status boleh
    const k = KONFIG_PO_MMT[type];
    sql = `SELECT x.Nomor, x.Tanggal, x.Supplier, x.Spk, x.NamaSpk, x.Sisa
           FROM (
             SELECT h.poe_nomor AS Nomor,
                    DATE_FORMAT(h.poe_tanggal,'%Y-%m-%d') AS Tanggal,
                    sup_nama AS Supplier, h.poe_spk_nomor AS Spk,
                    IFNULL(spk_nama,'') AS NamaSpk,
                    GREATEST(0, IFNULL(${k.total}, 0) - IFNULL((
                      SELECT SUM(c.poed2_nominal) FROM ${k.dtl2} c
                      WHERE c.poed2_nomor = h.poe_nomor
                    ), 0))
                    - IFNULL((SELECT SUM(v.voud_total) FROM tvoucher_dtl v
                              WHERE v.voud_nota = h.poe_nomor), 0)
                    ${
                      type === "POE"
                        ? `- IFNULL((SELECT SUM(bv.voud_total)
                                    FROM tbpbpoexternal_hdr b
                                    INNER JOIN tvoucher_dtl bv ON bv.voud_nota = b.bpe_nomor
                                    WHERE b.bpe_po = h.poe_nomor), 0)`
                        : `- IFNULL((SELECT SUM(bv.voud_total)
                                    FROM tbpj_hdr b
                                    INNER JOIN tvoucher_dtl bv ON bv.voud_nota = b.bpj_nomor
                                    WHERE b.bpj_po_nomor = h.poe_nomor), 0)`
                    } AS Sisa
             FROM ${k.hdr} h
             INNER JOIN tsupplier ON sup_kode = h.poe_sup AND h.poe_sup = ?
             LEFT JOIN tspk ON spk_nomor = h.poe_spk_nomor
             WHERE 1=1
               ${cabs ? "AND h.poe_cab IN (?)" : ""}
               ${search ? "AND (h.poe_nomor LIKE ? OR sup_nama LIKE ?)" : ""}
           ) x
           WHERE x.Sisa > 0.005
           ORDER BY x.Tanggal DESC, x.Nomor DESC LIMIT 100`;
    params.push(supKode);
    if (cabs) params.push(cabs);
    if (search) params.push(like, like);
  } else if (type === "MMT") {
    // Hanya yang belum closed
    sql = `SELECT h.rec_nomor AS Nomor,
          DATE_FORMAT(h.rec_tanggal, '%Y-%m-%d') AS Tanggal,
          IFNULL(h.rec_keterangan, IFNULL(h.rec_memo, '')) AS Keterangan,
          s.sup_nama AS Supplier
         FROM trec_mmt_hdr h
         INNER JOIN tsupplier s ON s.sup_kode = h.rec_sup_kode
         WHERE h.rec_sup_kode = ?
           AND h.rec_isclosed = 0
           ${search ? "AND (h.rec_nomor LIKE ? OR h.rec_keterangan LIKE ? OR s.sup_nama LIKE ?)" : ""}
         ORDER BY h.rec_tanggal DESC LIMIT 100`;
    params.push(supKode);
    if (search) params.push(like, like, like);
  } else if (type === "BPE") {
    // Nominal BPB proporsional terhadap qty PO; hanya BPB yang masih punya sisa
    sql = `SELECT x.Nomor, x.Tanggal, x.Keterangan, x.Supplier, x.Spk, x.Sisa
           FROM (
             SELECT h.bpe_nomor AS Nomor,
                    DATE_FORMAT(h.bpe_tanggal, '%Y-%m-%d') AS Tanggal,
                    IFNULL(h.bpe_ket, '') AS Keterangan,
                    IFNULL(s.sup_nama, '') AS Supplier,
                    IFNULL(h.bpe_spk_nomor, '') AS Spk,
                    IFNULL(LEAST(poe.poe_total,
                      ROUND(poe.poe_total * h.bpe_jumlah / NULLIF(poe.poe_jumlah, 0), 2)),
                      IFNULL(poe.poe_total, 0))
                    - IFNULL((SELECT SUM(v.voud_total) FROM tvoucher_dtl v
                              WHERE v.voud_nota = h.bpe_nomor), 0) AS Sisa,
                    (SELECT COUNT(*) FROM tvoucher_dtl pv
                     WHERE pv.voud_nota = h.bpe_po) AS VouPo
             FROM tbpbpoexternal_hdr h
             INNER JOIN tsupplier s ON s.sup_kode = h.bpe_sup
             LEFT JOIN tpoexternal_hdr poe ON poe.poe_nomor = h.bpe_po
             WHERE h.bpe_sup = ?
               ${cabs ? "AND h.bpe_cab IN (?)" : ""}
               ${search ? "AND (h.bpe_nomor LIKE ? OR h.bpe_ket LIKE ? OR s.sup_nama LIKE ?)" : ""}
           ) x
           WHERE x.Sisa > 0.005 AND x.VouPo = 0
           ORDER BY x.Tanggal DESC, x.Nomor DESC LIMIT 100`;
    params.push(supKode);
    if (cabs) params.push(cabs);
    if (search) params.push(like, like, like);
  } else if (type === "POL") {
    sql = `SELECT x.Nomor, x.Tanggal, x.Supplier,
                  CONCAT(x.StatusPpn, ' | Sisa: ', FORMAT(x.Total - x.Sudah, 0)) AS Keterangan
           FROM (
             SELECT h.po_nomor AS Nomor,
                    DATE_FORMAT(h.po_tanggal,'%Y-%m-%d') AS Tanggal,
                    IFNULL(s.sup_nama,'') AS Supplier,
                    IF(MAX(d.pod_ppn) > 0, 'PPN', 'Non PPN') AS StatusPpn,
                    ${SQL_TOTAL_PO_LAIN} AS Total,
                    IFNULL((
                      SELECT SUM(v.voud_total)
                      FROM tvoucher_dtl v
                      INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
                      WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'POL'
                        AND vh.vou_sup_kode = d.pod_sup_kode
                    ), 0)
                    + IFNULL((
                      SELECT SUM(t.ptd_nominal)
                      FROM finance.tpengajuan_transfer_dtl t
                      WHERE t.ptd_trs = h.po_nomor
                        AND t.ptd_sup_kode = d.pod_sup_kode
                        AND t.ptd_batal = ''
                    ), 0)
                    + IFNULL((
                      SELECT SUM(pd.pumd_nominal_ajuan)
                      FROM tpengajuan_uang_muka_dtl pd
                      JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
                      JOIN tpo_dtl x2 ON x2.pod_po_Nomor = pd.pumd_nomor_sumber
                                     AND x2.pod_nourut = pd.pumd_item_nourut
                      WHERE pd.pumd_sumber = 'PO_LAIN_LAIN'
                        AND pd.pumd_nomor_sumber = h.po_nomor
                        AND x2.pod_sup_kode = d.pod_sup_kode
                        AND (ph.pum_status = 'DIAJUKAN'
                             OR (ph.pum_status = 'REALISASI' AND pd.pumd_status_acc = 'ACC'))
                    ), 0) AS Sudah
             FROM tpo_hdr h
             INNER JOIN tpo_dtl d
               ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
             LEFT JOIN tsupplier s ON s.sup_kode = d.pod_sup_kode
             WHERE h.po_jenis = 4 AND d.pod_sup_kode = ?
               ${search ? "AND h.po_nomor LIKE ?" : ""}
             GROUP BY h.po_nomor, h.po_tanggal, h.po_status_ppn, h.po_ppn,
                      d.pod_sup_kode, s.sup_nama
           ) x
           WHERE (x.Total - x.Sudah) > 0.005
           ORDER BY x.Nomor DESC LIMIT 100`;
    params.push(supKode);
    if (search) params.push(like);
  } else if (type === "POB") {
    sql = `SELECT x.Nomor, x.Tanggal, x.Supplier, x.JenisPo,
                  CONCAT(CASE x.JenisPo WHEN 1 THEN 'Greige' WHEN 2 THEN 'Celup' ELSE 'Bahan' END,
                         ' | Sisa: ', FORMAT(x.Total - x.Sudah, 0)) AS Keterangan
           FROM (
             SELECT h.po_nomor AS Nomor,
                    DATE_FORMAT(h.po_tanggal,'%Y-%m-%d') AS Tanggal,
                    IFNULL(s.sup_nama,'') AS Supplier,
                    h.po_jenis AS JenisPo,
                    ${SQL_TOTAL_PO_BAHAN} AS Total,
                    IFNULL((
                      SELECT SUM(v.voud_total)
                      FROM tvoucher_dtl v
                      INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
                      WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'POB'
                        AND vh.vou_sup_kode = h.po_sup_kode
                    ), 0)
                    + IFNULL((
                      SELECT SUM(bv.voud_total)
                      FROM tbpb_hdr b
                      INNER JOIN tvoucher_dtl bv ON bv.voud_nota = b.bpb_nomor
                      WHERE ${SQL_BPB_MILIK_PO("b", "h")}
                    ), 0) AS Sudah
             FROM tpo_hdr h
             INNER JOIN tpo_dtl d
               ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
             LEFT JOIN tsupplier s ON s.sup_kode = h.po_sup_kode
             WHERE h.po_jenis IN (?) AND h.po_sup_kode = ?
               AND h.po_tanggal >= ?
               ${search ? "AND h.po_nomor LIKE ?" : ""}
             GROUP BY h.po_nomor, h.po_tanggal, h.po_jenis, h.po_status_ppn,
                      h.po_ppn, h.po_sup_kode, s.sup_nama
           ) x
           WHERE (x.Total - x.Sudah) > 0.005
           ORDER BY x.Tanggal DESC, x.Nomor DESC LIMIT 100`;
    params.push(JENIS_PO_BAHAN, supKode, TANGGAL_MULAI_PO_BAHAN);
    if (search) params.push(like);
  } else if (type === "BPG") {
    // BPB Non Bahan: umumnya tanpa supplier & tanpa harga → filter supplier dilepas.
    // Total = 0 hanya boleh masuk SATU voucher (kecuali voucher yang sedang diedit).
    sql = `
    SELECT h.bpb_nomor AS Nomor,
           DATE_FORMAT(h.bpb_tanggal, '%Y-%m-%d') AS Tanggal,
           IFNULL(h.bpb_ket, '') AS Keterangan,
           IFNULL(s.sup_nama, '') AS Supplier,
           IFNULL(h.bpb_sup_kode, '') AS SupKode,
           h.bpb_jenis AS Jenis,
           ${sqlTotalBpg("h")} AS Total,
           IFNULL((
             SELECT SUM(voud_total) FROM tvoucher_dtl
             WHERE voud_nota = h.bpb_nomor AND voud_type = 'BPG'
           ), 0) AS SudahDibayar,
           (
             SELECT COUNT(*) FROM tvoucher_dtl
             WHERE voud_nota = h.bpb_nomor AND voud_type = 'BPG'
           ) AS JumlahVoucher
    FROM tgarmenbpb_hdr h
    LEFT JOIN tsupplier s ON s.sup_kode = h.bpb_sup_kode
    WHERE 1=1
      ${search ? "AND (h.bpb_nomor LIKE ? OR h.bpb_ket LIKE ? OR s.sup_nama LIKE ?)" : ""}
    HAVING (Total > 0 AND Total > SudahDibayar)
        OR (Total = 0 AND JumlahVoucher = 0)
    ORDER BY h.bpb_tanggal DESC LIMIT 100`;
    if (search) params.push(like, like, like);
  } else if (type === "PON") {
    sql = `SELECT x.Nomor, x.Tanggal, x.Supplier,
                  CONCAT(x.Info, ' | Sisa: ', FORMAT(x.Total - x.Sudah, 0)) AS Keterangan
           FROM (
             SELECT h.po_nomor AS Nomor,
                    DATE_FORMAT(h.po_tanggal,'%Y-%m-%d') AS Tanggal,
                    IFNULL(s.sup_nama,'') AS Supplier,
                    CONCAT(CONVERT(h.po_jenis USING utf8mb4) COLLATE utf8mb4_general_ci, ' | ', IF(h.po_ppn > 0, 'PPN', 'Non PPN')) AS Info,
                    ${SQL_TOTAL_PON} AS Total,
                    IFNULL((
                      SELECT SUM(${sqlPonTerpakai("v")}) FROM tvoucher_dtl v
                      WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'PON'
                    ), 0)
                    + IFNULL((
                      SELECT SUM(bv.voud_total)
                      FROM tgarmenbpb_hdr b
                      INNER JOIN tvoucher_dtl bv
                        ON bv.voud_nota = b.bpb_nomor AND bv.voud_type = 'BPG'
                      WHERE b.bpb_po_nomor = h.po_nomor
                    ), 0) AS Sudah
             FROM tgarmenpo_hdr h
             INNER JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
             LEFT JOIN tsupplier s ON s.sup_kode = h.po_sup_kode
             WHERE h.po_sup_kode = ?
               ${search ? "AND h.po_nomor LIKE ?" : ""}
             GROUP BY h.po_nomor, h.po_jenis, h.po_tanggal, h.po_ppn, h.po_disc_tipe, h.po_disc_nilai, s.sup_nama
           ) x
           WHERE (x.Total - x.Sudah) > 0.005
           ORDER BY x.Nomor DESC LIMIT 100`;
    params.push(supKode);
    if (search) params.push(like);
  } else if (type === "RES") {
    // Tanpa filter supplier. Hanya resi satu ekspedisi, biaya > 0, belum di voucher.
    sql = `SELECT h.nomor_resi AS Nomor,
                  IFNULL(DATE_FORMAT(MIN(h.tanggal_kirim), '%Y-%m-%d'), '') AS Tanggal,
                  CONVERT(CONCAT(COUNT(*), ' SJ | ', FORMAT(SUM(IFNULL(h.biaya_kirim, 0)), 0)) USING utf8mb4) COLLATE utf8mb4_general_ci AS Keterangan,
                  IFNULL(MAX(h.expedisi), '') AS Supplier
           FROM tsj_hdr h
           WHERE IFNULL(h.nomor_resi, '') <> ''
             AND h.sj_status_otomatis <> 1
             ${search ? "AND (h.nomor_resi LIKE ? OR h.expedisi LIKE ?)" : ""}
             AND NOT EXISTS (
               SELECT 1 FROM tvoucher_dtl v
               WHERE v.voud_type = 'RES' AND v.voud_nota = h.nomor_resi
             )
           GROUP BY h.nomor_resi
           HAVING SUM(IFNULL(h.biaya_kirim, 0)) > 0
              AND COUNT(DISTINCT h.expedisi) <= 1
           ORDER BY MIN(h.tanggal_kirim) DESC LIMIT 100`;
    if (search) params.push(like, like);
  } else {
    throw new Error("Tipe tidak dikenali.");
  }

  const [rows] = await db.query(sql, params);
  return rows;
};

const getNilaiSisa = async (nota, tipe = "") => {
  if (tipe === "PON") {
    const [[po]] = await db.query(
      `SELECT ${SQL_TOTAL_PON} AS total,
              IFNULL((SELECT SUM(${sqlPonTerpakai("v")}) FROM tvoucher_dtl v
                      WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'PON'), 0)
              + IFNULL((SELECT SUM(bv.voud_total)
                        FROM tgarmenbpb_hdr b
                        INNER JOIN tvoucher_dtl bv
                          ON bv.voud_nota = b.bpb_nomor AND bv.voud_type = 'BPG'
                        WHERE b.bpb_po_nomor = h.po_nomor), 0) AS sudah
       FROM tgarmenpo_hdr h
       INNER JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
       WHERE h.po_nomor = ?
       GROUP BY h.po_nomor, h.po_ppn, h.po_disc_tipe, h.po_disc_nilai`,
      [nota],
    );
    if (!po) return 0;
    return Math.max(0, Number(po.total) - Number(po.sudah));
  }
  if (tipe === "POB") {
    const [[pc]] = await db.query(
      `SELECT ${SQL_TOTAL_PO_BAHAN} AS total,
              IFNULL((SELECT SUM(v.voud_total) FROM tvoucher_dtl v
                      WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'POB'), 0)
              + IFNULL((SELECT SUM(bv.voud_total)
                        FROM tbpb_hdr b
                        INNER JOIN tvoucher_dtl bv ON bv.voud_nota = b.bpb_nomor
                        WHERE ${SQL_BPB_MILIK_PO("b", "h")}), 0) AS sudah
       FROM tpo_hdr h
       INNER JOIN tpo_dtl d
         ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
       WHERE h.po_nomor = ? AND h.po_jenis IN (?)
       GROUP BY h.po_nomor, h.po_status_ppn, h.po_ppn`,
      [nota, JENIS_PO_BAHAN],
    );
    if (!pc) return 0;
    return Math.max(0, Number(pc.total) - Number(pc.sudah));
  }
  if (!nota.startsWith("PBG")) return 0;
  const [[row]] = await db.query(
    `SELECT
       SUM((bpbD_HARGA*(100-bpbd_disc)/100)*bpbD_jumlah*
         IF(po_status_ppn=1,((100+po_ppn)/100),1)) AS Total,
       bpb_nilai_voucher
     FROM tbpb_hdr
     INNER JOIN tbpb_dtl ON bpb_nomor = bpbd_bpb_nomor
     INNER JOIN tpo_hdr ON bpb_po_nomor = po_nomor
     WHERE bpb_nomor = ?`,
    [nota],
  );
  if (!row) return 0;
  const dp = await getAlokasiDpBpb(nota);
  return (
    Number(row.Total || 0) - Number(row.bpb_nilai_voucher || 0) - dp.alokasi
  );
};

// ── Load data existing voucher (edit) ─────────────────────────────────
// Delphi loaddataall + cekClose
const getDetailForm = async (nomor) => {
  const [rows] = await db.query(
    `SELECT h.vou_nomor, DATE_FORMAT(h.vou_tanggal,'%Y-%m-%d') AS vou_tanggal,
            h.vou_sup_kode, h.vou_rekening, h.vou_bank, h.vou_cabang,
            h.vou_atasnama, h.vou_disc, h.vou_total, h.vou_keterangan,
            h.vou_nomor_pajak, h.vou_nomor_invoice, h.vou_sts_ppn, h.vou_ppn,
            d.voud_nota, DATE_FORMAT(d.voud_tgl_nota,'%Y-%m-%d') AS voud_tgl_nota,
            d.voud_type, d.voud_total AS voud_nilai,
            d.voud_bs, d.voud_tarifbs,
            s.sup_nama
     FROM tvoucher_hdr h
     INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
     LEFT JOIN tvoucher_dtl d ON d.voud_vou_nomor = h.vou_nomor
     WHERE h.vou_nomor = ?`,
    [nomor],
  );
  if (!rows.length) throw new Error("Nomor tidak ditemukan.");

  const hdr = rows[0];

  const detail = await Promise.all(
    rows
      .filter((r) => r.voud_nota)
      .map(async (r) => {
        const sisa = await getNilaiSisa(r.voud_nota, r.voud_type);
        const potongan = Number(r.voud_bs) * Number(r.voud_tarifbs);
        const baris = {
          tipe: r.voud_type,
          nomor: r.voud_nota,
          tanggal: r.voud_tgl_nota,
          keterangan: "-",
          nilai: Number(r.voud_nilai),
          nilaiMax: Number(r.voud_nilai) + sisa, // ← fix
          bs: Number(r.voud_bs),
          tarif: Number(r.voud_tarifbs),
          potongan,
          total: Number(r.voud_nilai) - potongan,
        };
        if (r.voud_type === "BPG") {
          const [[g]] = await db.query(
            `SELECT ${sqlTotalBpg("h")} AS total,
                    IFNULL((SELECT SUM(v.voud_total) FROM tvoucher_dtl v
                            WHERE v.voud_nota = h.bpb_nomor AND v.voud_type = 'BPG'
                              AND v.voud_vou_nomor <> ?), 0) AS lain
             FROM tgarmenbpb_hdr h
             WHERE h.bpb_nomor = ?`,
            [nomor, r.voud_nota],
          );
          const dpBpg = await getAlokasiDpBpg(r.voud_nota);
          baris.nilaiMax =
            Number(g.total) > 0
              ? Math.max(0, Number(g.total) - Number(g.lain) - dpBpg.alokasi)
              : 0; // BPB tanpa harga: nominal bebas
        }
        // PO Celup yang dibayar per bahan: kirim rincian + status ceklis
        if (r.voud_type === "POB") {
          const [[ada]] = await db.query(
            `SELECT COUNT(*) AS n FROM tvoucher_dtl_item
             WHERE vdi_vou_nomor = ? AND vdi_nota = ?`,
            [nomor, r.voud_nota],
          );
          if (Number(ada.n) > 0) {
            const items = await getItemsCelup(r.voud_nota, nomor);
            baris.breakdown = true;
            baris.items = items.map((i) => ({ ...i, checked: i.milikIni }));
            baris.nilaiMax = round2(
              items
                .filter((i) => i.jumlahSisa > EPS_JML)
                .reduce((s, i) => s + i.nilaiSisa, 0),
            );
          }
        }
        return baris;
      }),
  );

  // Bahan tambahan
  const [dtl2] = await db.query(
    `SELECT voud2_nama AS nama, voud2_satuan AS satuan,
            voud2_jumlah AS jumlah, voud2_harga AS harga,
            voud2_tambah AS tambah
     FROM tvoucher_dtl2
     WHERE voud2_vou_nomor = ?`,
    [nomor],
  );
  const bahanTambahan = dtl2.map((r) => ({
    nama: r.nama,
    satuan: r.satuan,
    jumlah: Number(r.jumlah),
    harga: Number(r.harga),
    nilai: Number(r.jumlah) * Number(r.harga),
    tambah: Number(r.tambah) === 1,
  }));

  // Potongan (akun UM PAJAK / HUTANG PAJAK). Dua langkah, bukan JOIN lintas
  // schema, supaya tidak kena collation mismatch.
  const [dtl3] = await db.query(
    `SELECT voud3_rek_kode AS rekKode, voud3_keterangan AS keterangan,
            voud3_persen AS persen, voud3_nilai AS nilai
     FROM tvoucher_dtl3
     WHERE voud3_vou_nomor = ?
     ORDER BY voud3_nourut`,
    [nomor],
  );
  const namaRek = new Map();
  if (dtl3.length) {
    const [rek] = await db.query(
      `SELECT rek_kode, rek_nama FROM finance.trekening WHERE rek_kode IN (?)`,
      [dtl3.map((r) => r.rekKode)],
    );
    for (const r of rek) namaRek.set(r.rek_kode, r.rek_nama);
  }
  const potongan = dtl3.map((r) => ({
    rekKode: r.rekKode,
    rekNama: namaRek.get(r.rekKode) || "",
    keterangan: r.keterangan || "",
    persen: Number(r.persen) || 0,
    nilai: Number(r.nilai) || 0,
  }));

  // cekClose / pin5 status — Delphi cekClose, sekarang pakai
  // tutupBukuService (bukan cekTutupPeriode)
  let pin5Status = "";
  let pin5Urut = 0;
  const tutup = await cekIsTutupBuku(hdr.vou_tanggal);
  if (tutup) {
    const [[lastPin]] = await db.query(
      `SELECT pin_acc, pin_dipakai, pin_urut
       FROM tspk_pin5
       WHERE pin_trs = 'VOUCHER HUTANG' AND pin_nomor = ?
       ORDER BY pin_urut DESC LIMIT 1`,
      [nomor],
    );
    if (!lastPin) {
      pin5Status = "MINTA";
    } else {
      pin5Urut = lastPin.pin_urut;
      if (lastPin.pin_acc === "" && lastPin.pin_dipakai === "") {
        pin5Status = "WAIT";
      } else if (lastPin.pin_acc === "Y" && lastPin.pin_dipakai === "") {
        pin5Status = "ACC";
      } else if (lastPin.pin_acc === "N") {
        pin5Status = "TOLAK";
      } else {
        // pin_dipakai='Y' → sudah dipakai, sudah close biasa
        pin5Status = "MINTA";
      }
    }
  }

  return {
    nomor: hdr.vou_nomor,
    tanggal: hdr.vou_tanggal,
    supKode: hdr.vou_sup_kode,
    supNama: hdr.sup_nama,
    supRekening: hdr.vou_rekening || "",
    supBank: hdr.vou_bank || "",
    supCabang: hdr.vou_cabang || "",
    supAtasnama: hdr.vou_atasnama || "",
    nomorPajak: hdr.vou_nomor_pajak || "",
    nomorInvoice: hdr.vou_nomor_invoice || "",
    statusPpn: Number(hdr.vou_sts_ppn) === 1,
    ppn: Number(hdr.vou_ppn) || 0,
    disc: Number(hdr.vou_disc) || 0,
    keterangan: hdr.vou_keterangan || "",
    detail,
    bahanTambahan,
    potongan,
    pin5Status,
    pin5Urut,
  };
};

// ── cekStatusRealisasi ────────────────────────────────────────────────
// Delphi cekstatusrealisasi: vou_status_realisasi <> '0'
const cekStatusRealisasi = async (nomor) => {
  const [[row]] = await db.query(
    `SELECT vou_status_realisasi FROM tvoucher_hdr WHERE vou_nomor = ?`,
    [nomor],
  );
  if (!row) return false;
  return row.vou_status_realisasi !== "0" && row.vou_status_realisasi !== 0;
};

// ── Rekap Pembayaran yang belum dipakai, untuk satu supplier ──────────
// Satu unit = satu voucher: baris berfaktur dikelompokkan per faktur,
// baris tanpa faktur berdiri sendiri (satu nota satu voucher).
const getRekapTersedia = async (supKode) => {
  const sup = String(supKode || "").trim();
  if (!sup) throw new Error("Pilih supplier dahulu.");

  const [rows] = await db.query(
    `SELECT d.rkbd_nomor AS rekapNomor, d.rkbd_nourut AS noUrut,
            DATE_FORMAT(h.rkb_tanggal, '%Y-%m-%d') AS tanggalRekap,
            d.rkbd_bulan_tagihan AS bulanTagihan,
            d.rkbd_tipe AS tipe, d.rkbd_nota AS nota,
            ABS(d.rkbd_nominal) AS nominal,
            DATE_FORMAT(d.rkbd_tgl_rencana, '%Y-%m-%d') AS tglRencana,
            d.rkbd_faktur_pajak AS fakturPajak, d.rkbd_invoice AS invoice,
            d.rkbd_keterangan AS keterangan
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr h ON h.rkb_nomor = d.rkbd_nomor
     WHERE d.rkbd_sup_kode = ? AND d.rkbd_vou_nomor = ''
       AND d.rkbd_tipe <> 'VOU'
       AND h.rkb_status = 'AKTIF'
     ORDER BY d.rkbd_faktur_pajak = '', d.rkbd_faktur_pajak,
              h.rkb_tanggal DESC, d.rkbd_nomor, d.rkbd_nourut`,
    [sup],
  );

  const unit = new Map();
  for (const r of rows) {
    const faktur = String(r.fakturPajak || "").trim();
    const key = faktur ? `F|${faktur}` : `R|${r.rekapNomor}|${r.noUrut}`;
    let u = unit.get(key);
    if (!u) {
      u = { key, fakturPajak: faktur, invoice: "", total: 0, baris: [] };
      unit.set(key, u);
    }
    const nominal = Number(r.nominal);
    const tanda = ["RET", "PJG"].includes(r.tipe) ? -1 : 1;
    u.total = Math.round((u.total + tanda * nominal) * 100) / 100;
    if (!u.invoice && r.invoice) u.invoice = r.invoice;
    u.baris.push({ ...r, nominal });
  }
  return [...unit.values()];
};

// ── Validasi rekening snapshot terhadap master supplier ──────────────
// Sumber sah: tsupplieritem (multi rekening) atau header tsupplier.
// Nilai yang dikembalikan diambil langsung dari DB agar tidak tercampur.
const validasiRekeningSupplier = async (
  supKode,
  { rekening = "", bank = "", atasnama = "" } = {},
) => {
  const sup = String(supKode || "").trim();
  const rekIn = String(rekening || "").trim();
  const bankIn = String(bank || "")
    .trim()
    .toUpperCase();
  const anIn = String(atasnama || "")
    .trim()
    .toUpperCase();

  const [items] = await db.query(
    `SELECT TRIM(IFNULL(supd_rekening, '')) AS rekening,
            TRIM(IFNULL(supd_bank, '')) AS bank,
            '' AS cabang,
            TRIM(IFNULL(supd_atasnama, '')) AS atasnama
     FROM tsupplieritem
     WHERE supd_kode = ? AND TRIM(IFNULL(supd_rekening, '')) <> ''`,
    [sup],
  );

  const [[hdr]] = await db.query(
    `SELECT TRIM(IFNULL(sup_rekening, '')) AS rekening,
            TRIM(IFNULL(sup_bank, '')) AS bank,
            TRIM(IFNULL(sup_cabang, '')) AS cabang,
            TRIM(IFNULL(sup_atasnama, '')) AS atasnama
     FROM tsupplier
     WHERE sup_kode = ? AND TRIM(IFNULL(sup_rekening, '')) <> ''`,
    [sup],
  );

  const punyaRekening = items.length > 0 || !!hdr;

  if (!rekIn) {
    if (punyaRekening) {
      throw new Error(
        `Supplier ${sup} memiliki rekening terdaftar. Pilih rekening lewat tombol cari supplier terlebih dahulu.`,
      );
    }
    return { rekening: "", bank: "", cabang: "", atasnama: "" };
  }

  const cocokItem = items.filter((r) => r.rekening === rekIn);
  if (cocokItem.length === 1) {
    return cocokItem[0];
  }
  if (cocokItem.length > 1) {
    const tepat = cocokItem.filter(
      (r) =>
        r.bank.toUpperCase() === bankIn && r.atasnama.toUpperCase() === anIn,
    );
    if (tepat.length >= 1) return tepat[0];
    throw new Error(
      `Rekening ${rekIn} tercatat ganda untuk supplier ${sup}. Pilih ulang baris rekening lewat tombol cari supplier.`,
    );
  }

  if (hdr && hdr.rekening === rekIn) {
    return hdr;
  }

  throw new Error(
    `Rekening ${rekIn} tidak terdaftar pada master supplier ${sup}.`,
  );
};

// ── Save ──────────────────────────────────────────────────────────────
// Delphi simpandata:
// - UPDATE/INSERT tvoucher_hdr
// - DELETE + INSERT tvoucher_dtl
// - DELETE + INSERT tvoucher_dtl2
// - Jika pin5Status='ACC' → UPDATE tspk_pin5 SET pin_dipakai='Y'
// - Validasi tutup periode (bypass jika ACC)
const save = async (payload, userKode) => {
  const {
    isEdit,
    nomor,
    tanggal,
    supKode,
    supRekening,
    supBank,
    supAtasnama,
    nomorPajak,
    nomorInvoice,
    statusPpn,
    ppn,
    disc,
    keterangan,
    detail,
    bahanTambahan,
    potongan,
    pin5Status,
    pin5Urut,
    cabs = null, // diisi controller dari login, bukan dari klien
  } = payload;

  // Validasi tutup periode — bypass jika ACC (Delphi: or (xminta5='ACC'))
  const tutup = await cekIsTutupBuku(tanggal);
  if (tutup && pin5Status !== "ACC") {
    if (pin5Status === "MINTA") {
      throw new Error(
        "Transaksi tsb sudah diclose. Silahkan minta approve untuk bisa menyimpan perubahan data.",
      );
    }
    if (pin5Status === "WAIT") {
      throw new Error("Transaksi tsb sudah diclose. Sedang menunggu approve.");
    }
    if (pin5Status === "TOLAK") {
      throw new Error(
        "Transaksi tsb sudah diclose. Pengajuan perubahan ditolak.",
      );
    }
    throw new Error(
      "Anda tidak boleh input di tanggal periode yang sudah diclose.",
    );
  }

  // Cek realisasi jika edit
  if (isEdit) {
    const sudahRealisasi = await cekStatusRealisasi(nomor);
    if (sudahRealisasi)
      throw new Error("Voucher ini sudah di realisasi, tidak bisa di edit.");
    await assertVoucherTidakDiRekap(nomor);
    const [[dibayar]] = await db.query(
      `SELECT nomor, vou_link FROM bayar_debet_detail
       WHERE vou_nomor = ? LIMIT 1`,
      [nomor],
    );
    if (dibayar)
      throw new Error(
        `Voucher ini sudah dibayar/diajukan di ${dibayar.vou_link || dibayar.nomor}, tidak bisa di edit.`,
      );
  }

  if (!supKode) throw new Error("Supplier belum diisi.");

  const rekSnap = await validasiRekeningSupplier(supKode, {
    rekening: supRekening,
    bank: supBank,
    atasnama: supAtasnama,
  });

  const ket = String(keterangan || "").trim();
  if (!ket) throw new Error("Keterangan voucher wajib diisi.");

  // Biaya tambahan (materai, selisih beli ecer/roll, dsb.) boleh untuk semua tipe nota.
  const bahanIsi = (Array.isArray(bahanTambahan) ? bahanTambahan : []).filter(
    (b) => b && b.nama,
  );

  const daftarBpb = detail
    .filter((d) => d.tipe === "BPB" && d.nomor)
    .map((d) => d.nomor);
  if (daftarBpb.length) {
    const [lain] = await db.query(
      `SELECT b.bpb_nomor
       FROM tbpb_hdr b
       INNER JOIN tpo_hdr p ON p.po_nomor = b.bpb_po_nomor
       WHERE b.bpb_nomor IN (?) AND p.po_jenis = 4`,
      [daftarBpb],
    );
    if (lain.length) {
      throw new Error(
        `BPB ${lain.map((r) => r.bpb_nomor).join(", ")} berasal dari PO Lain-lain dan dibayar lewat Pengajuan Transfer.`,
      );
    }
  }

  for (const d of detail.filter((x) => x.tipe === "BPB" && x.nomor)) {
    const dp = await getAlokasiDpBpb(d.nomor);
    if (dp.alokasi <= 0) continue;
    const [[lain]] = await db.query(
      `SELECT IFNULL(SUM(voud_total), 0) AS sudah FROM tvoucher_dtl
       WHERE voud_nota = ? AND voud_vou_nomor <> ?`,
      [d.nomor, isEdit ? nomor : ""],
    );
    const maks = round2(dp.total - dp.alokasi - Number(lain.sudah));
    if (Number(d.nilai) > maks + 0.005) {
      throw new Error(
        `Nilai BPB ${d.nomor} melebihi sisa setelah DP PO ${dp.po}. Sisa: ${maks.toLocaleString("id-ID")}.`,
      );
    }
  }

  for (const d of detail.filter((x) => x.tipe === "POL" && x.nomor)) {
    const info = await getInfoPoLain(
      d.nomor,
      supKode,
      isEdit ? nomor : "",
      Number(statusPpn),
    );
    if (!info) {
      throw new Error(
        `PO ${d.nomor} tidak ditemukan untuk supplier ${supKode}, atau status PPN-nya tidak sama dengan voucher.`,
      );
    }

    const sisa = info.total - info.sudah;
    if (Number(d.nilai) > sisa + 0.005) {
      throw new Error(
        `Nilai PO ${info.nomor} melebihi sisa. Sisa: ${sisa.toLocaleString("id-ID")}.`,
      );
    }
    d.nomor = info.nomor; // normalkan ke penulisan asli di database
  }

  // PO Non Bahan (PON)
  const daftarPon = detail.filter((d) => d.tipe === "PON" && d.nomor);
  const unikPon = new Set(daftarPon.map((d) => String(d.nomor).toUpperCase()));
  if (unikPon.size !== daftarPon.length) {
    throw new Error(
      "PO yang sama tidak boleh dipanggil dua kali dalam satu voucher.",
    );
  }
  for (const d of daftarPon) {
    const info = await getInfoPoNonBahan(d.nomor, supKode, {
      excludeVou: isEdit ? nomor : "",
      statusPpn: Number(statusPpn),
    });
    if (!info) {
      throw new Error(
        `PO ${d.nomor} tidak ditemukan untuk supplier ${supKode}, atau status PPN-nya tidak sama dengan voucher.`,
      );
    }
    if (!(Number(d.nilai) > 0)) {
      throw new Error(`Nilai PO ${info.nomor} harus lebih dari 0.`);
    }
    const sisa = info.total - info.sudah;
    if (Number(d.nilai) > sisa + 0.005) {
      throw new Error(
        `Nilai PO ${info.nomor} melebihi sisa. Sisa: ${sisa.toLocaleString("id-ID")}.`,
      );
    }
    d.nomor = info.nomor;
  }

  // PO External MMT (POE) dan PO Jasa MMT (POJ): aturan sama dengan PO Bahan
  for (const tipe of ["POE", "POJ"]) {
    const daftar = detail.filter((d) => d.tipe === tipe && d.nomor);
    const unik = new Set(daftar.map((d) => String(d.nomor).toUpperCase()));
    if (unik.size !== daftar.length) {
      throw new Error(
        "PO yang sama tidak boleh dipanggil dua kali dalam satu voucher.",
      );
    }
    for (const d of daftar) {
      const info = await getInfoPoMmt(tipe, d.nomor, supKode, {
        excludeVou: isEdit ? nomor : "",
        cabs,
      });
      if (info.error) throw new Error(info.error);
      if (!(Number(d.nilai) > 0)) {
        throw new Error(`Nilai PO ${info.nomor} harus lebih dari 0.`);
      }
      const sisa = info.total - info.sudah;
      if (Number(d.nilai) > sisa + 0.005) {
        throw new Error(
          `Nilai PO ${info.nomor} melebihi sisa. Sisa: ${sisa.toLocaleString("id-ID")}.`,
        );
      }
      d.nomor = info.nomor;
    }
  }
  if (cabs) {
    const daftarBpj = detail
      .filter((x) => x.tipe === "BPJ" && x.nomor)
      .map((x) => x.nomor);
    if (daftarBpj.length) {
      const [cabBpjRows] = await db.query(
        `SELECT bpj_nomor, bpj_cab FROM tbpj_hdr WHERE bpj_nomor IN (?)`,
        [daftarBpj],
      );
      const luar = cabBpjRows.filter(
        (r) =>
          !cabs.includes(
            String(r.bpj_cab || "")
              .trim()
              .toUpperCase(),
          ),
      );
      if (luar.length)
        throw new Error(
          `BPB Jasa ${luar.map((r) => r.bpj_nomor).join(", ")} bukan cabang anda.`,
        );
    }
  }
  for (const d of detail.filter((x) => x.tipe === "BPE" && x.nomor)) {
    await cekBpeVsPoe(d.nomor, isEdit ? nomor : "", cabs);
  }
  for (const d of detail.filter((x) => x.tipe === "BPJ" && x.nomor)) {
    await cekBpjVsPoj(d.nomor, isEdit ? nomor : "");
  }

  // PON vs BPG: tidak boleh keduanya di satu voucher, dan tidak boleh bila voucher lain sudah memakai salah satunya
  const daftarBpgVou = detail
    .filter((d) => d.tipe === "BPG" && d.nomor)
    .map((d) => d.nomor);
  if (daftarPon.length && daftarBpgVou.length) {
    const [campurPon] = await db.query(
      `SELECT bpb_nomor FROM tgarmenbpb_hdr
       WHERE bpb_nomor IN (?) AND bpb_po_nomor IN (?)`,
      [daftarBpgVou, daftarPon.map((d) => d.nomor)],
    );
    if (campurPon.length) {
      throw new Error(
        `BPB ${campurPon.map((r) => r.bpb_nomor).join(", ")} milik PO yang juga ada di voucher ini sebagai PO Non Bahan. Pilih salah satu.`,
      );
    }
  }

  const daftarPob = detail
    .filter((d) => d.tipe === "POB" && d.nomor)
    .map((d) => d.nomor);
  const unikPob = new Set(daftarPob.map((n) => String(n).toUpperCase()));
  if (unikPob.size !== daftarPob.length) {
    throw new Error(
      "PO yang sama tidak boleh dipanggil dua kali dalam satu voucher.",
    );
  }
  if (daftarPob.length && daftarBpb.length) {
    const [campur] = await db.query(
      `SELECT DISTINCT b.bpb_nomor
       FROM tpo_hdr c
       CROSS JOIN tbpb_hdr b
       WHERE c.po_nomor IN (?) AND b.bpb_nomor IN (?)
         AND ${SQL_BPB_MILIK_PO("b", "c")}`,
      [daftarPob, daftarBpb],
    );
    if (campur.length) {
      throw new Error(
        `BPB ${campur.map((r) => r.bpb_nomor).join(", ")} milik PO yang juga ada di voucher ini sebagai PO Bahan. Pilih salah satu.`,
      );
    }
  }

  // Saat edit, PO yang sudah ada di voucher ini tidak kena batas tanggal mulai
  const nomorPobLama = new Set();
  if (isEdit) {
    const [lamaPob] = await db.query(
      `SELECT voud_nota FROM tvoucher_dtl
       WHERE voud_vou_nomor = ? AND voud_type = 'POB'`,
      [nomor],
    );
    for (const r of lamaPob)
      nomorPobLama.add(String(r.voud_nota).toUpperCase());
  }

  for (const d of detail.filter((x) => x.tipe === "POB" && x.nomor)) {
    const info = await getInfoPoBahan(d.nomor, supKode, {
      excludeVou: isEdit ? nomor : "",
      statusPpn: Number(statusPpn),
      cekTanggal: !nomorPobLama.has(String(d.nomor).toUpperCase()),
    });
    if (!info) {
      throw new Error(
        await alasanPoBahanTidakValid(d.nomor, supKode, statusPpn),
      );
    }

    d.nomor = info.nomor;
    d.itemSimpan = null;

    // Per bahan hanya bila user memilih mode itu (d.breakdown === true).
    // Mode nilai bebas (DP / bayar sebagian) lewat jalur sisa PO di bawah.
    if (perluBreakdownCelup(info.jenis, supKode) && d.breakdown === true) {
      const mode = await cekModeCelup(info.nomor, isEdit ? nomor : "");
      if (mode.utuhLain) {
        throw new Error(
          `PO ${info.nomor} sudah pernah divoucher dengan nilai bebas (tanpa rincian bahan). Tidak bisa dibayar per bahan, gunakan mode nilai bebas.`,
        );
      }
      if (!mode.utuhIni) {
        const input = new Map(
          (Array.isArray(d.items) ? d.items : [])
            .filter((i) => i.checked)
            .map((i) => [Number(i.nourut), Number(i.jumlahBayar)]),
        );
        if (!input.size) {
          throw new Error(`PO ${info.nomor}: centang minimal satu bahan.`);
        }
        const semua = await getItemsCelup(info.nomor, isEdit ? nomor : "");
        const terpilih = semua.filter((i) => input.has(i.nourut));
        if (terpilih.length !== input.size) {
          throw new Error(
            `PO ${info.nomor}: ada bahan yang tidak ditemukan. Muat ulang nota.`,
          );
        }
        // Jumlah divalidasi dan nilai dihitung ulang di server, bukan angka kiriman klien
        const itemSimpan = terpilih.map((i) => {
          const jml = round4(input.get(i.nourut));
          if (!(jml > 0)) {
            throw new Error(
              `PO ${info.nomor}: jumlah bahan ${i.kode} harus lebih dari 0.`,
            );
          }
          if (jml > i.jumlahSisa + EPS_JML) {
            throw new Error(
              `PO ${info.nomor}: jumlah bahan ${i.kode} melebihi sisa (${i.jumlahSisa.toLocaleString("id-ID")}).`,
            );
          }
          const jumlah = Math.min(jml, i.jumlahSisa);
          return {
            nourut: i.nourut,
            jumlah,
            jumlahPo: i.jumlah,
            nilai: nilaiBayarItem(i, jumlah),
          };
        });
        d.nilai = round2(itemSimpan.reduce((s, i) => s + i.nilai, 0));
        d.total = round2(
          d.nilai - (Number(d.bs) || 0) * (Number(d.tarif) || 0),
        );
        d.itemSimpan = itemSimpan;
        continue;
      }
      // utuhIni: baris lama voucher ini (dibuat sebelum fitur rincian) → jalur lama di bawah
    }

    const sisa = info.total - info.sudah;
    if (Number(d.nilai) > sisa + 0.005) {
      throw new Error(
        `Nilai PO ${info.nomor} melebihi sisa. Sisa: ${sisa.toLocaleString("id-ID")}.`,
      );
    }
  }

  // Validasi BPB Non Bahan (BPG): nilai manual harus > 0 dan tidak boleh dobel voucher
  for (const d of detail.filter((x) => x.tipe === "BPG" && x.nomor)) {
    const nilaiBpg = Number(d.nilai);
    if (!(nilaiBpg > 0)) {
      throw new Error(`Nilai BPB Non Bahan ${d.nomor} harus lebih dari 0.`);
    }
    const [[bpg]] = await db.query(
      `SELECT h.bpb_nomor,
              ${sqlTotalBpg("h")} AS Total
       FROM tgarmenbpb_hdr h
       WHERE h.bpb_nomor = ?`,
      [d.nomor],
    );
    if (!bpg) throw new Error(`BPB Non Bahan ${d.nomor} tidak ditemukan.`);

    const [[lain]] = await db.query(
      `SELECT COUNT(*) AS n, IFNULL(SUM(voud_total), 0) AS sudah
       FROM tvoucher_dtl
       WHERE voud_nota = ? AND voud_type = 'BPG'
         AND voud_vou_nomor <> ?`,
      [d.nomor, isEdit ? nomor : ""],
    );
    if (Number(bpg.Total) === 0) {
      if (Number(lain.n) > 0) {
        throw new Error(`BPB Non Bahan ${d.nomor} sudah pernah divoucherkan.`);
      }
    } else {
      const dpBpg = await getAlokasiDpBpg(d.nomor);
      const maksBpg = Number(bpg.Total) - Number(lain.sudah) - dpBpg.alokasi;
      if (nilaiBpg > maksBpg + 0.005) {
        throw new Error(
          `Nilai BPB Non Bahan ${d.nomor} melebihi sisa. Sisa: ${maksBpg.toLocaleString("id-ID")}.`,
        );
      }
    }
  }

  // Resi Surat Jalan (RES): satu resi hanya satu voucher. Nilai ditentukan SERVER
  // (jumlah biaya kirim semua SJ ber-resi itu), bukan angka kiriman klien.
  const daftarRes = detail.filter((d) => d.tipe === "RES" && d.nomor);
  const unikRes = new Set(
    daftarRes.map((d) => String(d.nomor).trim().toUpperCase()),
  );
  if (unikRes.size !== daftarRes.length) {
    throw new Error(
      "Resi yang sama tidak boleh dipanggil dua kali dalam satu voucher.",
    );
  }
  for (const d of daftarRes) {
    const info = await getInfoResiSj(d.nomor, isEdit ? nomor : "");
    if (!info) {
      throw new Error(`Resi ${d.nomor} tidak ditemukan di Update Status SJ.`);
    }
    if (info.vouLain) {
      throw new Error(
        `Resi ${info.nomor} sudah ada di voucher ${info.vouLain}.`,
      );
    }
    Object.assign(d, {
      nomor: info.nomor,
      tanggal: info.tanggal,
      nilai: info.total,
      bs: 0,
      tarif: 0,
      potongan: 0,
      total: info.total,
    });
  }

  // Hitung total — Delphi hitung():
  // BPB/BPJ/POE → += total, RET/PJG → -= total
  // Total = xtotal - xpotongan (bahan tambahan)
  let xtotal = 0;
  for (const d of detail) {
    if (d.tipe && d.nomor) {
      if (
        [
          "BPB",
          "BPJ",
          "POE",
          "POJ",
          "MMT",
          "BPE",
          "BPG",
          "POL",
          "POB",
          "PON",
          "RES",
        ].includes(d.tipe)
      ) {
        xtotal += Number(d.total);
      } else if (["RET", "PJG"].includes(d.tipe)) {
        xtotal -= Number(d.total);
      }
    }
  }
  // vou_total disimpan gross (belum dikurangi bahan tambahan).
  // Pengurangan bahan tambahan dilakukan saat browse/tampil (kolom Net),
  // bukan saat simpan — supaya Total header konsisten dengan total detail.
  const vouTotal = xtotal;

  // ── Potongan ──
  // Akun hanya boleh dari kelompok UM PAJAK / HUTANG PAJAK (dicek di server,
  // payload klien tidak dipercaya). Persen > 0: nilai dihitung server dari
  // total nota (vou_total gross); persen 0: nominal manual. Tanpa jurnal.
  const potonganIsi = (Array.isArray(potongan) ? potongan : []).filter(
    (p) => p && (p.rekKode || Number(p.nilai) > 0 || Number(p.persen) > 0),
  );
  const potonganFinal = [];
  if (potonganIsi.length) {
    const kodeRek = [
      ...new Set(potonganIsi.map((p) => String(p.rekKode || ""))),
    ];
    const [rekOk] = await db.query(
      `SELECT r.rek_kode
       FROM finance.trekening r
       INNER JOIN finance.tkelompok k ON k.kol_id = r.rek_kol_id
       WHERE r.rek_kode IN (?) AND r.rek_isaktif = 0
         AND k.kol_nama IN ('UM PAJAK', 'HUTANG PAJAK')`,
      [kodeRek],
    );
    const sah = new Set(rekOk.map((r) => r.rek_kode));
    for (const p of potonganIsi) {
      const kode = String(p.rekKode || "");
      if (!kode) throw new Error("Potongan: account belum dipilih.");
      if (!sah.has(kode))
        throw new Error(
          `Potongan: account ${kode} bukan akun UM PAJAK / HUTANG PAJAK.`,
        );
      const persen = Number(p.persen) || 0;
      if (persen < 0 || persen > 100)
        throw new Error("Potongan: persen harus antara 0 dan 100.");
      const nilai =
        persen > 0 ? round2((vouTotal * persen) / 100) : round2(p.nilai);
      if (!(nilai > 0))
        throw new Error(`Potongan ${kode}: nilai harus lebih dari 0.`);
      potonganFinal.push({
        rekKode: kode,
        keterangan: String(p.keterangan || "").slice(0, 100),
        persen,
        nilai,
      });
    }
    const bahanNet = bahanIsi.reduce(
      (s, b) =>
        s +
        (b.tambah ? -1 : 1) * (Number(b.jumlah) || 0) * (Number(b.harga) || 0),
      0,
    );
    const totalPotongan = potonganFinal.reduce((s, p) => s + p.nilai, 0);
    if (vouTotal - bahanNet - (Number(disc) || 0) - totalPotongan < -0.005)
      throw new Error("Total potongan dan biaya melebihi nilai voucher.");
  }

  const invoice = String(nomorInvoice || "")
    .trim()
    .slice(0, 50);
  const tahun = tanggal.substring(0, 4);
  const conn = await db.getConnection();
  await conn.beginTransaction();
  try {
    let anomor = nomor;

    if (isEdit) {
      // Delphi UPDATE tvoucher_hdr
      await conn.query(
        `UPDATE tvoucher_hdr SET
           vou_tanggal = ?, vou_sup_kode = ?, vou_rekening = ?, vou_bank = ?,
           vou_cabang = ?, vou_atasnama = ?, vou_nomor_pajak = ?,
           vou_nomor_invoice = ?,
           vou_sts_ppn = ?, vou_ppn = ?, vou_disc = ?, vou_total = ?,
           vou_keterangan = ?, date_modified = NOW(), user_modified = ?
         WHERE vou_nomor = ?`,
        [
          tanggal,
          supKode,
          rekSnap.rekening,
          rekSnap.bank,
          rekSnap.cabang,
          rekSnap.atasnama,
          nomorPajak,
          invoice,
          statusPpn ? 1 : 0,
          ppn || 0,
          disc || 0,
          vouTotal,
          keterangan || "",
          userKode,
          nomor,
        ],
      );
    } else {
      // Delphi INSERT tvoucher_hdr
      anomor = await getMaxNomor(tahun);
      await conn.query(
        `INSERT INTO tvoucher_hdr
          (vou_nomor, vou_tanggal, vou_sup_kode, vou_rekening, vou_bank,
            vou_cabang, vou_atasnama, vou_nomor_pajak,
            vou_nomor_invoice,
            vou_sts_ppn, vou_ppn, vou_disc, vou_total, vou_keterangan,
            date_create, user_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [
          anomor,
          tanggal,
          supKode,
          rekSnap.rekening,
          rekSnap.bank,
          rekSnap.cabang,
          rekSnap.atasnama,
          nomorPajak || "",
          invoice,
          statusPpn ? 1 : 0,
          ppn || 0,
          disc || 0,
          vouTotal,
          keterangan || "",
          userKode,
        ],
      );
    }

    // Delphi: DELETE FROM tvoucher_dtl WHERE vouD_vou_nomor = FID
    const deleteNomor = isEdit ? nomor : anomor;
    await conn.query(`DELETE FROM tvoucher_dtl_item WHERE vdi_vou_nomor = ?`, [
      deleteNomor,
    ]);
    await conn.query(`DELETE FROM tvoucher_dtl WHERE voud_vou_nomor = ?`, [
      deleteNomor,
    ]);
    for (const d of detail) {
      if (d.tipe && d.nomor) {
        await conn.query(
          `INSERT INTO tvoucher_dtl
             (voud_vou_nomor, voud_type, voud_nota, voud_tgl_nota,
              voud_total, voud_bs, voud_tarifbs)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            anomor,
            d.tipe,
            d.nomor,
            d.tanggal,
            Number(d.nilai),
            Number(d.bs) || 0,
            Number(d.tarif) || 0,
          ],
        );
        for (const it of d.itemSimpan || []) {
          // Locked read: dua user yang menyimpan bahan yang sama diserialkan di sini
          const [[pakai]] = await conn.query(
            `SELECT IFNULL(SUM(vdi_jumlah), 0) AS dibayar
             FROM tvoucher_dtl_item
             WHERE vdi_nota = ? AND vdi_pod_nourut = ? FOR UPDATE`,
            [d.nomor, it.nourut],
          );
          if (Number(pakai.dibayar) + it.jumlah > it.jumlahPo + EPS_JML) {
            throw new Error(
              "Ada bahan PO yang baru saja dibayar di voucher lain. Muat ulang nota lalu cek ulang jumlahnya.",
            );
          }
          await conn.query(
            `INSERT INTO tvoucher_dtl_item
               (vdi_vou_nomor, vdi_nota, vdi_pod_nourut, vdi_jumlah, vdi_nilai)
             VALUES (?, ?, ?, ?, ?)`,
            [anomor, d.nomor, it.nourut, it.jumlah, it.nilai],
          );
        }
      }
    }

    // Delphi: DELETE FROM tvoucher_dtl2 WHERE vouD2_vou_nomor = FID
    await conn.query(`DELETE FROM tvoucher_dtl2 WHERE voud2_vou_nomor = ?`, [
      deleteNomor,
    ]);
    for (const b of bahanTambahan) {
      if (b.nama) {
        await conn.query(
          `INSERT INTO tvoucher_dtl2
             (voud2_vou_nomor, voud2_nama, voud2_satuan, voud2_harga, voud2_jumlah, voud2_tambah)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            anomor,
            b.nama,
            b.satuan || "",
            Number(b.harga),
            Number(b.jumlah),
            b.tambah ? 1 : 0,
          ],
        );
      }
    }

    await conn.query(`DELETE FROM tvoucher_dtl3 WHERE voud3_vou_nomor = ?`, [
      deleteNomor,
    ]);
    for (const [i, p] of potonganFinal.entries()) {
      await conn.query(
        `INSERT INTO tvoucher_dtl3
           (voud3_vou_nomor, voud3_nourut, voud3_rek_kode,
            voud3_keterangan, voud3_persen, voud3_nilai)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [anomor, i + 1, p.rekKode, p.keterangan, p.persen, p.nilai],
      );
    }

    // ── Rujukan Rekap Pembayaran ──
    // 1. Lepas baris rekap yang notanya sudah tidak ada di voucher ini (edit)
    const dipakai = new Set(
      detail
        .filter((d) => d.tipe && d.nomor)
        .map((d) => `${d.tipe}|${d.nomor}`),
    );
    const [lama] = await conn.query(
      `SELECT rkbd_nomor, rkbd_nourut, rkbd_tipe, rkbd_nota
       FROM trekap_bayar_dtl WHERE rkbd_vou_nomor = ? AND rkbd_tipe <> 'VOU'`,
      [anomor],
    );
    for (const r of lama) {
      if (!dipakai.has(`${r.rkbd_tipe}|${r.rkbd_nota}`)) {
        await conn.query(
          `UPDATE trekap_bayar_dtl SET rkbd_vou_nomor = ''
           WHERE rkbd_nomor = ? AND rkbd_nourut = ? AND rkbd_vou_nomor = ?`,
          [r.rkbd_nomor, r.rkbd_nourut, anomor],
        );
      }
    }
    // 2. Pasang baris rekap yang dipanggil (harus masih bebas dan AKTIF)
    for (const d of detail.filter(
      (x) => x.tipe && x.nomor && x.rekapNomor && x.rekapNoUrut,
    )) {
      const [ok] = await conn.query(
        `UPDATE trekap_bayar_dtl d
         INNER JOIN trekap_bayar_hdr h ON h.rkb_nomor = d.rkbd_nomor
         SET d.rkbd_vou_nomor = ?
         WHERE d.rkbd_nomor = ? AND d.rkbd_nourut = ?
           AND d.rkbd_vou_nomor = '' AND h.rkb_status = 'AKTIF'
           AND d.rkbd_sup_kode = ? AND d.rkbd_tipe = ? AND d.rkbd_nota = ?`,
        [anomor, d.rekapNomor, d.rekapNoUrut, supKode, d.tipe, d.nomor],
      );
      if (ok.affectedRows !== 1) {
        throw new Error(
          `Baris rekap ${d.rekapNomor} no. ${d.rekapNoUrut} (${d.nomor}) sudah dipakai voucher lain, dibatalkan, atau berubah. Muat ulang rekap.`,
        );
      }
    }

    // Delphi simpandata: jika xminta5='ACC' → UPDATE tspk_pin5 SET pin_dipakai='Y'
    if (pin5Status === "ACC" && pin5Urut > 0) {
      await conn.query(
        `UPDATE tspk_pin5
         SET pin_dipakai = 'Y'
         WHERE pin_trs = 'VOUCHER HUTANG' AND pin_nomor = ? AND pin_urut = ?`,
        [deleteNomor, pin5Urut],
      );
    }

    await conn.commit();
    return { nomor: anomor };
  } catch (e) {
    await conn.rollback();
    // Dua user menyimpan bahan yang sama bersamaan → ditahan UNIQUE (vdi_nota, vdi_pod_nourut)
    if (e.code === "ER_LOCK_DEADLOCK") {
      throw new Error(
        "Voucher lain sedang menyimpan PO yang sama. Coba simpan lagi.",
      );
    }
    throw e;
  } finally {
    conn.release();
  }
};

// ══════════════════════════════════════════════════════════════════════
// REALISASI VOUCHER
// ══════════════════════════════════════════════════════════════════════

// ── Auto nomor realisasi: BYR/KODE/YY/NNNNN ──────────────────────────
const getMaxNomorRealisasi = async (kode, tanggal) => {
  const yy = new Date(tanggal).getFullYear().toString().slice(-2);
  const prefix = `BYR/${kode}/${yy}`;
  const [[row]] = await db.query(
    `SELECT IFNULL(MAX(RIGHT(nomor,5)),'00000') AS mx
     FROM bayar_debet
     WHERE LEFT(nomor,?) = ?`,
    [prefix.length, prefix],
  );
  const next = Number(row.mx) + 1;
  return `${prefix}${String(next).padStart(5, "0")}`;
};

// ── Kode Bayar ────────────────────────────────────────────────────────
const searchKodeBayar = async (q = "") => {
  const like = `%${q}%`;
  const [rows] = await db.query(
    `SELECT kb_kode AS kode, kb_nama AS nama
     FROM tkodebayar
     ${q ? "WHERE kb_kode LIKE ? OR kb_nama LIKE ?" : ""}
     ORDER BY kb_kode`,
    q ? [like, like] : [],
  );
  return rows;
};

const getKodeBayar = async (kode) => {
  const [[row]] = await db.query(
    `SELECT kb_kode AS kode, kb_nama AS nama
     FROM tkodebayar WHERE kb_kode = ?`,
    [kode],
  );
  if (!row) throw new Error("Kode bayar tidak ditemukan.");
  return row;
};

// ── Account (tperusahaan_dtl) ─────────────────────────────────────────
const searchAccount = async (q = "") => {
  const like = `%${q}%`;
  const [rows] = await db.query(
    `SELECT d.perushd_rekening AS rekening, d.perushd_bank AS bank,
            d.perushd_atasnama AS atasnama, d.perushd_cabang AS cabang
     FROM tperusahaan_dtl d
     INNER JOIN tperusahaan p
       ON p.perush_kode = d.perushd_perush_kode AND p.perush_status_utama = 1
     ${q ? "WHERE d.perushd_rekening LIKE ? OR d.perushd_bank LIKE ? OR d.perushd_atasnama LIKE ?" : ""}
     ORDER BY d.perushd_rekening`,
    q ? [like, like, like] : [],
  );
  return rows;
};

// ── Search Voucher belum direalisasi ──────────────────────────────────
const searchVoucherRealisasi = async (q = "", excludeNomor = "") => {
  const like = `%${q}%`;
  const [rows] = await db.query(
    `SELECT h.vou_nomor AS Nomor,
            DATE_FORMAT(h.vou_tanggal, '%Y-%m-%d') AS Tanggal,
            s.sup_nama AS Supplier,
            ${sqlNominalVoucher("h")} AS Total
     FROM tvoucher_hdr h
     INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
     WHERE h.vou_nomor NOT IN (
       SELECT b.vou_nomor FROM bayar_debet_detail b
       ${excludeNomor ? "WHERE b.nomor != ?" : ""}
     )
     ${q ? "AND (h.vou_nomor LIKE ? OR s.sup_nama LIKE ?)" : ""}
     ORDER BY h.vou_nomor DESC LIMIT 100`,
    [...(excludeNomor ? [excludeNomor] : []), ...(q ? [like, like] : [])],
  );
  return rows;
};

// ── Load satu baris voucher untuk detail realisasi ────────────────────
const loadVoucherRealisasiDetail = async (vouNomor, currentNomor = "") => {
  const [[row]] = await db.query(
    `SELECT h.vou_nomor AS vouNomor, s.sup_nama AS supplier,
            DATE_FORMAT(h.vou_tanggal, '%Y-%m-%d') AS tanggalVou,
            ${sqlNominalVoucher("h")} AS nilai,
            h.vou_status_realisasi AS statusReal
     FROM tvoucher_hdr h
     INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
     WHERE h.vou_nomor = ?`,
    [vouNomor],
  );
  if (!row) throw new Error("Voucher tidak ditemukan.");
  if (Number(row.statusReal) === 1) {
    if (currentNomor) {
      const [[own]] = await db.query(
        `SELECT 1 FROM bayar_debet_detail
         WHERE nomor = ? AND vou_nomor = ?`,
        [currentNomor, vouNomor],
      );
      if (!own) throw new Error("Voucher ini sudah direalisasi.");
    } else {
      throw new Error("Voucher ini sudah direalisasi.");
    }
  }
  return {
    vouNomor: row.vouNomor,
    supplier: row.supplier,
    tanggalVou: row.tanggalVou,
    nilai: Number(row.nilai),
  };
};

// ── Get detail form realisasi (edit mode) ─────────────────────────────
const getDetailFormRealisasi = async (nomor) => {
  const [rows] = await db.query(
    `SELECT a.nomor, a.kode AS kodeBayar, kb.kb_nama AS namaBayar,
            DATE_FORMAT(a.tanggal, '%Y-%m-%d') AS tanggal,
            DATE_FORMAT(a.tanggal_tempo, '%Y-%m-%d') AS tanggalTempo,
            a.account, IFNULL(d.perushd_bank, '') AS namaAccount,
            b.vou_nomor AS vouNomor, s.sup_nama AS supplier,
            DATE_FORMAT(h.vou_tanggal, '%Y-%m-%d') AS tanggalVou,
            ${sqlNominalVoucher("h")} AS nilai
     FROM bayar_debet a
     INNER JOIN tkodebayar kb ON kb.kb_kode = a.kode
     INNER JOIN bayar_debet_detail b ON b.nomor = a.nomor
     INNER JOIN tvoucher_hdr h ON h.vou_nomor = b.vou_nomor
     INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
     LEFT JOIN tperusahaan_dtl d ON d.perushd_rekening = a.account
     LEFT JOIN tperusahaan p
       ON p.perush_kode = d.perushd_perush_kode AND p.perush_status_utama = 1
     WHERE a.nomor = ?`,
    [nomor],
  );
  if (!rows.length) throw new Error("Data tidak ditemukan.");
  const hdr = rows[0];
  return {
    nomor: hdr.nomor,
    kodeBayar: hdr.kodeBayar,
    namaBayar: hdr.namaBayar,
    tanggal: hdr.tanggal,
    tanggalTempo: hdr.tanggalTempo,
    account: hdr.account,
    namaAccount: hdr.namaAccount,
    detail: rows.map((r) => ({
      vouNomor: r.vouNomor,
      supplier: r.supplier,
      tanggalVou: r.tanggalVou,
      nilai: Number(r.nilai),
    })),
  };
};

// ── Save realisasi ────────────────────────────────────────────────────
const saveRealisasi = async (payload, userKode) => {
  const { isEdit, nomor, kodeBayar, account, tanggal, tanggalTempo, detail } =
    payload;
  const [netRows] = await db.query(
    `SELECT h.vou_nomor AS nomor, ${sqlNominalVoucher("h")} AS nilai
     FROM tvoucher_hdr h WHERE h.vou_nomor IN (?)`,
    [detail.map((d) => d.vouNomor).concat(["-"])],
  );
  const petaNet = new Map(netRows.map((r) => [r.nomor, Number(r.nilai)]));
  for (const d of detail) {
    if (!petaNet.has(d.vouNomor))
      throw new Error(`Voucher ${d.vouNomor} tidak ditemukan.`);
    d.nilai = petaNet.get(d.vouNomor);
  }
  const total = detail.reduce((s, d) => s + Number(d.nilai), 0);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    let finalNomor = nomor;

    if (!isEdit) {
      if (kodeBayar !== "BG")
        finalNomor = await getMaxNomorRealisasi(kodeBayar, tanggal);
      await conn.query(
        `INSERT INTO bayar_debet
         (nomor, kode, account, tanggal, tanggal_tempo, total, kodeuser)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          finalNomor,
          kodeBayar,
          account,
          tanggal,
          tanggalTempo,
          total,
          userKode,
        ],
      );
    } else {
      const [dariPjt] = await conn.query(
        `SELECT vou_link FROM bayar_debet_detail
         WHERE nomor = ? AND IFNULL(vou_link, '') <> '' LIMIT 1`,
        [nomor],
      );
      if (dariPjt.length) {
        throw new Error(
          `Pembayaran ini dibuat dari Pengajuan Transfer ${dariPjt[0].vou_link}. Ubah lewat Pengajuan Transfer.`,
        );
      }
      await conn.query(
        `UPDATE bayar_debet
         SET tanggal=?, tanggal_tempo=?, account=?, total=?
         WHERE nomor=?`,
        [tanggal, tanggalTempo, account, total, nomor],
      );
      // Reset status realisasi voucher lama
      await conn.query(
        `UPDATE tvoucher_hdr h
         INNER JOIN bayar_debet_detail d ON d.vou_nomor = h.vou_nomor
         SET h.vou_status_realisasi = 0 WHERE d.nomor = ?`,
        [nomor],
      );
    }

    await conn.query(`DELETE FROM bayar_debet_detail WHERE nomor = ?`, [
      finalNomor,
    ]);
    const [dipakaiLain] = await conn.query(
      `SELECT vou_nomor, nomor, vou_link FROM bayar_debet_detail
       WHERE vou_nomor IN (?) AND nomor <> ? LIMIT 1`,
      [detail.map((d) => d.vouNomor).concat(["-"]), finalNomor],
    );
    if (dipakaiLain.length) {
      throw new Error(
        `Voucher ${dipakaiLain[0].vou_nomor} sudah ada di pembayaran ${dipakaiLain[0].vou_link || dipakaiLain[0].nomor}.`,
      );
    }
    for (const d of detail) {
      await conn.query(
        `INSERT INTO bayar_debet_detail (nomor, vou_nomor, nilai)
         VALUES (?, ?, ?)`,
        [finalNomor, d.vouNomor, d.nilai],
      );
      await conn.query(
        `UPDATE tvoucher_hdr SET vou_status_realisasi = 1
         WHERE vou_nomor = ?`,
        [d.vouNomor],
      );
    }

    await conn.commit();
    return { nomor: finalNomor };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

// ── Hapus realisasi ───────────────────────────────────────────────────
const hapusRealisasi = async (nomor) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [dariPjt] = await conn.query(
      `SELECT vou_link FROM bayar_debet_detail
       WHERE nomor = ? AND IFNULL(vou_link, '') <> '' LIMIT 1`,
      [nomor],
    );
    if (dariPjt.length) {
      throw new Error(
        `Pembayaran ini dibuat dari Pengajuan Transfer ${dariPjt[0].vou_link}. Batalkan lewat Pengajuan Transfer.`,
      );
    }
    await conn.query(
      `UPDATE tvoucher_hdr h
       INNER JOIN bayar_debet_detail d ON d.vou_nomor = h.vou_nomor
       SET h.vou_status_realisasi = 0 WHERE d.nomor = ?`,
      [nomor],
    );
    await conn.query(`DELETE FROM bayar_debet_detail WHERE nomor = ?`, [nomor]);
    await conn.query(`DELETE FROM bayar_debet WHERE nomor = ?`, [nomor]);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

// ── Sisa kekurangan pembayaran per nota PO (untuk kolom browse voucher) ──
// daftar: [{ tipe: 'POL'|'POB'|'PON', nomor, sup }]
// Return Map: "TIPE|NOMOR|SUP" → { sisa, adaUangMuka }
const getSisaPoBatch = async (daftar) => {
  const hasil = new Map();
  const per = (t) => daftar.filter((d) => d.tipe === t);
  const kunci = (t, n, s) => `${t}|${n}|${s}`;

  const pol = per("POL");
  if (pol.length) {
    const nomor = [...new Set(pol.map((d) => d.nomor))];
    const [tot] = await db.query(
      `SELECT h.po_nomor AS nomor, d.pod_sup_kode AS sup,
              ${SQL_TOTAL_PO_LAIN} AS total
       FROM tpo_hdr h
       INNER JOIN tpo_dtl d
         ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
       WHERE h.po_nomor IN (?) AND h.po_jenis = 4
       GROUP BY h.po_nomor, d.pod_sup_kode`,
      [nomor],
    );
    const [vou] = await db.query(
      `SELECT v.voud_nota AS nomor, vh.vou_sup_kode AS sup,
              SUM(v.voud_total) AS sudah
       FROM tvoucher_dtl v
       INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
       WHERE v.voud_nota IN (?) AND v.voud_type = 'POL'
       GROUP BY v.voud_nota, vh.vou_sup_kode`,
      [nomor],
    );
    const [pt] = await db.query(
      `SELECT ptd_trs AS nomor, ptd_sup_kode AS sup, SUM(ptd_nominal) AS sudah
       FROM finance.tpengajuan_transfer_dtl
       WHERE ptd_trs IN (?) AND ptd_batal = ''
       GROUP BY ptd_trs, ptd_sup_kode`,
      [nomor],
    );
    const [um] = await db.query(
      `SELECT pd.pumd_nomor_sumber AS nomor, x.pod_sup_kode AS sup,
              SUM(pd.pumd_nominal_ajuan) AS sudah
       FROM tpengajuan_uang_muka_dtl pd
       JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
       JOIN tpo_dtl x ON x.pod_po_Nomor = pd.pumd_nomor_sumber
                     AND x.pod_nourut = pd.pumd_item_nourut
       WHERE pd.pumd_sumber = 'PO_LAIN_LAIN'
         AND pd.pumd_nomor_sumber IN (?)
         AND (ph.pum_status = 'DIAJUKAN'
              OR (ph.pum_status = 'REALISASI' AND pd.pumd_status_acc = 'ACC'))
       GROUP BY pd.pumd_nomor_sumber, x.pod_sup_kode`,
      [nomor],
    );
    const sudah = new Map();
    for (const r of [...vou, ...pt, ...um]) {
      const k = kunci("POL", r.nomor, r.sup);
      sudah.set(k, (sudah.get(k) || 0) + Number(r.sudah));
    }
    const adaUm = new Set(um.map((r) => kunci("POL", r.nomor, r.sup)));
    for (const r of tot) {
      const k = kunci("POL", r.nomor, r.sup);
      hasil.set(k, {
        sisa: round2(Number(r.total) - (sudah.get(k) || 0)),
        adaUangMuka: adaUm.has(k),
      });
    }
  }

  const pob = per("POB");
  if (pob.length) {
    const nomor = [...new Set(pob.map((d) => d.nomor))];
    const [rows] = await db.query(
      // POB
      `SELECT h.po_nomor AS nomor, ${SQL_TOTAL_PO_BAHAN} AS total,
              IFNULL((SELECT SUM(v.voud_total) FROM tvoucher_dtl v
                      WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'POB'), 0)
              + IFNULL((SELECT SUM(bv.voud_total)
                        FROM tbpb_hdr b
                        INNER JOIN tvoucher_dtl bv ON bv.voud_nota = b.bpb_nomor
                        WHERE ${SQL_BPB_MILIK_PO("b", "h")}), 0) AS sudah
       FROM tpo_hdr h
       INNER JOIN tpo_dtl d
         ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
       WHERE h.po_nomor IN (?)
       GROUP BY h.po_nomor, h.po_status_ppn, h.po_ppn`,
      [nomor],
    );
    for (const r of rows) {
      // PO ini tidak dibedakan per supplier → kunci pakai '*'
      hasil.set(kunci("POB", r.nomor, "*"), {
        sisa: round2(Number(r.total) - Number(r.sudah)),
        adaUangMuka: false,
      });
    }
  }

  const pon = per("PON");
  if (pon.length) {
    const nomor = [...new Set(pon.map((d) => d.nomor))];
    const [rows] = await db.query(
      // PON
      `SELECT h.po_nomor AS nomor, ${SQL_TOTAL_PON} AS total,
              IFNULL((SELECT SUM(${sqlPonTerpakai("v")}) FROM tvoucher_dtl v
                      WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'PON'), 0)
              + IFNULL((SELECT SUM(bv.voud_total)
                        FROM tgarmenbpb_hdr b
                        INNER JOIN tvoucher_dtl bv
                          ON bv.voud_nota = b.bpb_nomor AND bv.voud_type = 'BPG'
                        WHERE b.bpb_po_nomor = h.po_nomor), 0) AS sudah
       FROM tgarmenpo_hdr h
       INNER JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
       WHERE h.po_nomor IN (?)
       GROUP BY h.po_nomor, h.po_ppn, h.po_disc_tipe, h.po_disc_nilai`,
      [nomor],
    );
    for (const r of rows) {
      hasil.set(kunci("PON", r.nomor, "*"), {
        sisa: round2(Number(r.total) - Number(r.sudah)),
        adaUangMuka: false,
      });
    }
  }

  return hasil;
};

// ── Isi nota untuk modal pencarian (BPB, MMT) ──
// kolom bertanda opsional hanya dikirim kalau ada barisnya yang terisi
// (bukan kosong / 0), jadi harga dan disc hilang sendiri kalau nota tanpa harga.
const NOTA_ITEMS = {
  BPB: {
    sql: `SELECT d.bpbd_bhn_kode AS kode, b.Bhn_Name AS nama,
                 d.bpbd_spk_nomor AS spk, d.bpbd_warna AS warna,
                 d.bpbd_gramasi AS gramasi, d.bpbd_setting AS setting,
                 d.bpbd_roll AS roll, d.bpbd_Jumlah AS jumlah,
                 d.bpbd_bhn_satuan AS satuan, d.bpbd_jumlahyard AS yard,
                 d.bpbd_harga AS harga, d.bpbd_disc AS disc
          FROM tbpb_dtl d
          LEFT JOIN tbahan b ON b.Bhn_kode = d.bpbd_bhn_kode
          WHERE d.bpbd_bpb_Nomor = ?
          ORDER BY d.bpbd_nourut`,
    kolom: [
      { key: "kode", label: "Kode Bahan" },
      { key: "nama", label: "Nama Bahan" },
      { key: "spk", label: "SPK", opsional: true },
      { key: "warna", label: "Warna", opsional: true },
      { key: "gramasi", label: "Gramasi", opsional: true },
      { key: "setting", label: "Setting", opsional: true },
      { key: "roll", label: "Roll", rata: "kanan", opsional: true },
      { key: "jumlah", label: "Jumlah", rata: "kanan" },
      { key: "satuan", label: "Satuan" },
      { key: "yard", label: "Yard", rata: "kanan", opsional: true },
      { key: "harga", label: "Harga", rata: "kanan", opsional: true },
      { key: "disc", label: "Disc %", rata: "kanan", opsional: true },
    ],
  },
  MMT: {
    sql: `SELECT d.recd_brg_kode AS kode, b.brg_nama AS nama,
                 d.recd_qty AS qty, d.recd_qty_terima AS qtyTerima,
                 d.recd_brg_satuan AS satuan, d.recd_harga AS harga,
                 d.recd_discpr AS disc, d.recd_keterangan AS keterangan
          FROM trec_mmt_dtl d
          LEFT JOIN tbarang_mmt b ON b.brg_kode = d.recd_brg_kode
          WHERE d.recd_rec_nomor = ?
          ORDER BY d.recd_nourut`,
    kolom: [
      { key: "kode", label: "Kode Barang" },
      { key: "nama", label: "Nama Barang" },
      { key: "qty", label: "Qty", rata: "kanan" },
      { key: "qtyTerima", label: "Qty Terima", rata: "kanan", opsional: true },
      { key: "satuan", label: "Satuan" },
      { key: "harga", label: "Harga", rata: "kanan", opsional: true },
      { key: "disc", label: "Disc %", rata: "kanan", opsional: true },
      { key: "keterangan", label: "Keterangan", opsional: true },
    ],
  },
  BPG: {
    sql: `
      SELECT d.bpbd_brg_kode AS kode,
             (SELECT b.brg_nama FROM tgarmen_brg b
               WHERE b.brg_kode = d.bpbd_brg_kode LIMIT 1) AS nama,
             (SELECT b.brg_satuan FROM tgarmen_brg b
               WHERE b.brg_kode = d.bpbd_brg_kode LIMIT 1) AS satuan,
             d.bpbd_jumlah AS jumlah,
             d.bpbd_harga AS harga,
             d.bpbd_ket AS ket,
             d.bpbd_kegunaan AS kegunaan,
             d.bpbd_spk_nomor AS spk
      FROM tgarmenbpb_dtl d
      WHERE d.bpbd_nomor = ?
      ORDER BY d.bpbd_nourut`,
    kolom: [
      { key: "kode", label: "Kode" },
      { key: "nama", label: "Nama Barang" },
      { key: "satuan", label: "Satuan" },
      { key: "jumlah", label: "Jumlah", rata: "right" },
      { key: "harga", label: "Harga", rata: "right", opsional: true },
      { key: "ket", label: "Keterangan", opsional: true },
      { key: "kegunaan", label: "Kegunaan", opsional: true },
      { key: "spk", label: "SPK", opsional: true },
    ],
  },
};

const terisi = (v) => {
  if (v === null || v === undefined || v === "") return false;
  return typeof v === "number" ? v !== 0 : true;
};

const getNotaItems = async (type, nomor) => {
  const cfg =
    NOTA_ITEMS[
      type === "BPB" && String(nomor).toUpperCase().startsWith("MMT.")
        ? "MMT"
        : type
    ];
  if (!cfg) throw new Error("Tipe nota ini belum punya detail.");
  if (!nomor) throw new Error("Nomor nota wajib diisi.");

  const [rows] = await db.query(cfg.sql, [nomor]);

  const kolom = cfg.kolom
    .filter((k) => !k.opsional || rows.some((r) => terisi(r[k.key])))
    .map(({ key, label, rata }) =>
      rata ? { key, label, rata } : { key, label },
    );

  return { kolom, baris: rows };
};

module.exports = {
  getMaxNomor,
  getSupplier,
  searchSupplier,
  getNotaDetail,
  searchNota,
  getDetailForm,
  cekStatusRealisasi,
  getRekapTersedia,
  getSisaPoBatch,
  save,
  // Realisasi
  getMaxNomorRealisasi,
  searchKodeBayar,
  getKodeBayar,
  searchAccount,
  searchVoucherRealisasi,
  loadVoucherRealisasiDetail,
  getDetailFormRealisasi,
  saveRealisasi,
  hapusRealisasi,
  getNotaItems,
};
