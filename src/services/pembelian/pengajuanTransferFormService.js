const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");
const { assertBolehPosting, sqlTanpaInduk } = require("../postingGuardService");
const {
  TANGGAL_MULAI_KLAIM,
  kasByRek,
  semuaSupKlaim,
  rekPerJenis,
  JENIS_VIA_PJT,
} = require("../piutang/klaimKasKecilKonstanta");
const {
  getItemPengajuanDanaBbk,
  kunciItemPengajuanDanaBbk,
  PGJ_BBK_MULAI,
} = require("./uangMukaService");

// ── Account header (rekening bank — rek_rekening<>"" AND rek_jp=0) ────
const getAccountOptions = async () => {
  const [rows] = await db.query(`
    SELECT rek_kode AS kode, rek_nama AS nama, rek_rekening AS rekening
    FROM finance.trekening
    WHERE rek_rekening <> '' AND rek_jp = 0 AND rek_isaktif = 0
    ORDER BY rek_kode
  `);
  return rows;
};

// ── Supplier search ───────────────────────────────────────────────────
const getSupplierOptions = async (search = "") => {
  const [rows] = await db.query(
    `
    SELECT sup_kode AS kode, sup_nama AS nama
    FROM tsupplier
    WHERE sup_aktif = 'Y'
      AND (sup_nama LIKE ? OR sup_kode LIKE ?)
    ORDER BY sup_nama 
  `,
    [`%${search}%`, `%${search}%`],
  );
  return rows;
};

// ── Supplier detail (bank/rekening per supplier) ──────────────────────
const getSupplierDetail = async (kode) => {
  const [rows] = await db.query(
    `
    SELECT a.sup_kode AS kode, a.sup_nama AS nama,
      b.supd_bank AS bank, b.supd_rekening AS rekening,
      b.supd_atasnama AS atasnama
    FROM tsupplier a
    LEFT JOIN tsupplieritem b ON b.supd_kode = a.sup_kode
    WHERE a.sup_aktif = 'Y' AND a.sup_kode = ?
    ORDER BY b.supd_bank
  `,
    [kode],
  );
  return rows;
};

// ── Voucher hasil Rekap Pembayaran (F7) ───────────────────────────────
// Hanya voucher yang tertaut ke baris rekap AKTIF (rkbd_vou_nomor) dan belum
// dipakai Pengajuan Transfer (belum ada di bayar_debet_detail, sama dengan F2).
// Dua langkah (bukan JOIN lintas tabel) supaya tidak kena collation mismatch.
const getRekapVoucherOptions = async (search = "") => {
  const [rekap] = await db.query(
    `SELECT d.rkbd_vou_nomor AS vouNomor,
            GROUP_CONCAT(DISTINCT d.rkbd_nomor ORDER BY d.rkbd_nomor
                         SEPARATOR ', ') AS rekapNomor,
            DATE_FORMAT(MIN(d.rkbd_tgl_rencana), '%Y-%m-%d') AS tglRencana
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr rh
       ON rh.rkb_nomor = d.rkbd_nomor AND rh.rkb_status = 'AKTIF'
     WHERE d.rkbd_vou_nomor <> ''
     GROUP BY d.rkbd_vou_nomor`,
  );
  if (!rekap.length) return [];

  const [rows] = await db.query(
    `SELECT h.vou_nomor AS nomor,
        DATE_FORMAT(h.vou_tanggal,'%Y-%m-%d') AS tanggal,
        h.vou_sup_kode AS supKode,
        s.sup_nama AS supplier,
        IFNULL(h.vou_keterangan, '') AS keterangan,
        TRIM(IFNULL(h.vou_bank, '')) AS bank,
        TRIM(IFNULL(h.vou_rekening, '')) AS rekening,
        TRIM(IFNULL(h.vou_atasnama, '')) AS atasnama,
        ${SQL_NOMINAL_VOUCHER} AS nominal
     FROM tvoucher_hdr h
     INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
     WHERE h.vou_nomor IN (?)
       AND NOT EXISTS (
         SELECT 1 FROM bayar_debet_detail b WHERE b.vou_nomor = h.vou_nomor
       )`,
    [rekap.map((r) => r.vouNomor)],
  );

  const infoRekap = new Map(rekap.map((r) => [r.vouNomor, r]));
  const kata = String(search || "")
    .trim()
    .toLowerCase();
  return rows
    .map((r) => ({
      ...r,
      nominal: Number(r.nominal),
      rekapNomor: infoRekap.get(r.nomor)?.rekapNomor || "",
      tglRencana: infoRekap.get(r.nomor)?.tglRencana || "",
    }))
    .filter(
      (r) =>
        !kata ||
        r.nomor.toLowerCase().includes(kata) ||
        String(r.supplier || "")
          .toLowerCase()
          .includes(kata) ||
        r.rekapNomor.toLowerCase().includes(kata),
    )
    .sort(
      (a, b) =>
        String(a.tglRencana).localeCompare(String(b.tglRencana)) ||
        a.nomor.localeCompare(b.nomor),
    );
};

// ── Voucher pembayaran (F2) ───────────────────────────────────────────
// Delphi: voucher belum ada di bayar_debet_detail
const getVoucherOptions = async (search = "") => {
  const [rows] = await db.query(
    `
    SELECT h.vou_nomor AS nomor,
      DATE_FORMAT(h.vou_tanggal,'%Y-%m-%d') AS tanggal,
      h.vou_sup_kode AS supKode,
      s.sup_nama AS supplier,
      IFNULL(h.vou_keterangan, '') AS keterangan,
      TRIM(IFNULL(h.vou_bank, '')) AS bank,
      TRIM(IFNULL(h.vou_rekening, '')) AS rekening,
      TRIM(IFNULL(h.vou_atasnama, '')) AS atasnama,
      ${SQL_NOMINAL_VOUCHER} AS nominal
    FROM tvoucher_hdr h
    INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
    WHERE h.vou_nomor NOT IN (
      SELECT b.vou_nomor FROM bayar_debet_detail b
    )
    AND (h.vou_nomor LIKE ? OR s.sup_nama LIKE ?)
    ORDER BY h.vou_nomor DESC 
  `,
    [`%${search}%`, `%${search}%`],
  );
  return rows;
};

// ── PO External (F3) ─────────────────────────────────────────────────
const getPoExternalOptions = async (search = "") => {
  const [rows] = await db.query(
    `
    SELECT x.Nomor AS nomor,
      DATE_FORMAT(x.Tanggal,'%Y-%m-%d') AS tanggal,
      x.SPK AS spk,
      x.Supplier AS supplier,
      (x.Nominal - x.DP - x.Voucher) AS nominal
    FROM (
      SELECT h.poe_nomor AS Nomor, h.poe_tanggal AS Tanggal,
        h.poe_spk_nomor AS SPK, u.sup_nama AS Supplier,
        h.poe_total AS Nominal,
        IFNULL((SELECT SUM(c.poed2_nominal) FROM tpoexternal_dtl2 c
                WHERE c.poed2_nomor = h.poe_nomor), 0) AS DP,
        IFNULL((SELECT SUM(v.voud_total) FROM tvoucher_dtl v
                WHERE v.voud_nota = h.poe_nomor), 0) AS Voucher
      FROM tpoexternal_hdr h
      LEFT JOIN tsupplier u ON u.sup_kode = h.poe_sup
    ) x
    WHERE (x.Nominal - x.DP - x.Voucher) > 0
      AND (x.Nomor LIKE ? OR x.Supplier LIKE ? OR x.SPK LIKE ?)
    ORDER BY x.Nomor 
  `,
    [`%${search}%`, `%${search}%`, `%${search}%`],
  );
  return rows;
};

// Petty cash Kaosan hanya boleh diajukan Finance bila sudah direkap Purchasing:
// ada di baris rekap AKTIF bertipe PCK. Hasil: Set nomor petty cash (huruf besar).
const pckSudahDirekap = async (conn, nomors = null) => {
  const [rows] = await conn.query(
    `SELECT DISTINCT d.rkbd_nota AS nota
     FROM trekap_bayar_dtl d
     INNER JOIN trekap_bayar_hdr h
       ON h.rkb_nomor = d.rkbd_nomor AND h.rkb_status = 'AKTIF'
     WHERE d.rkbd_tipe = 'PCK'${nomors ? " AND d.rkbd_nota IN (?)" : ""}`,
    nomors ? [nomors] : [],
  );
  return new Set(rows.map((r) => String(r.nota).toUpperCase()));
};

// ── Petty Cash (F4) ───────────────────────────────────────────────────
const getPettyCashOptions = async (search = "") => {
  const direkap = await pckSudahDirekap(db);
  if (!direkap.size) return [];

  const [rows] = await db.query(
    `
    SELECT h.pck_nomor AS nomor,
      DATE_FORMAT(h.pck_tanggal,'%Y-%m-%d') AS tanggal,
      h.pck_cab AS store,
      g.gdg_nama AS namaStore,
      h.pck_total AS nominal
    FROM retail.tpettycash_klaim_hdr h
    LEFT JOIN retail.tgudang g ON g.gdg_kode = h.pck_cab
    WHERE h.pck_status = 'APPROVED'
      AND IFNULL(h.pck_pth_nomor, '') = ''
      AND NOT EXISTS (
        SELECT 1 FROM finance.tpengajuan_transfer_dtl d
        WHERE d.ptd_trs = h.pck_nomor
      )
      AND (h.pck_nomor LIKE ? OR h.pck_cab LIKE ?)
    ORDER BY h.pck_nomor
  `,
    [`%${search}%`, `%${search}%`],
  );
  return rows
    .filter((r) => direkap.has(String(r.nomor).toUpperCase()))
    .map((r) => ({ ...r, nominal: Number(r.nominal) }));
};

// ── BKK (F1) — cari nomor BKK yang mau dipanggil ke Pengajuan Transfer.
// Exclude BKK yang sudah pernah dipakai sebagai No. Transaksi di
// Pengajuan Transfer manapun (pola exclude sama dengan Petty Cash di atas).
const getBkkOptions = async (search = "") => {
  const [rows] = await db.query(
    `
    SELECT h.jur_no AS nomor,
      DATE_FORMAT(h.jur_tanggal,'%Y-%m-%d') AS tanggal,
      h.jur_penerima AS penerima,
      h.jur_keterangan AS keterangan,
      IFNULL((
        SELECT SUM(jurd_kredit) FROM finance.tjurnalitem
        WHERE jurd_jur_no = h.jur_no
      ), 0) AS nominal
    FROM finance.tjurnal h
    WHERE h.jur_tipetransaksi = 'BKK'
      AND h.jur_no NOT IN (
        SELECT d.ptd_trs FROM finance.tpengajuan_transfer_dtl d
        WHERE d.ptd_trs <> ''
      )
      AND (h.jur_no LIKE ? OR h.jur_penerima LIKE ? OR h.jur_keterangan LIKE ?)
    ORDER BY h.jur_no DESC
  `,
    [`%${search}%`, `%${search}%`, `%${search}%`],
  );

  // BKK yang terkunci di Klaim Kas Kecil aktif diajukan lewat F8, bukan F1
  const [kunci] = await db.query(
    `SELECT kkd_kunci FROM tklaim_kaskecil_dtl WHERE kkd_kunci IS NOT NULL`,
  );
  const dikunci = new Set(kunci.map((r) => r.kkd_kunci));

  return rows
    .filter((r) => !dikunci.has(r.nomor))
    .map((r) => ({ ...r, nominal: Number(r.nominal) }));
};

// ── PO Lain-lain (F6) ─────────────────────────────────────────────────
// Total per (PO, supplier): qty × harga × (100-disc)/100, + PPN kalau
// po_status_ppn = 1. Rumus sama dengan BPB di voucherPembayaranFormService.
// Dipakai di lookup dan validasi simpan supaya angkanya selalu sama.
const SQL_TOTAL_PO_LAIN = `
  ROUND(
    SUM(d.pod_Jumlah * d.pod_hargabeli * (100 - d.pod_disc) / 100
        * (100 + d.pod_ppn) / 100),
  2)`;

// excludeNomor = nomor pengajuan yang sedang diedit, supaya baris miliknya
// sendiri tidak dihitung sebagai "sudah diajukan".
const getPoLainOptions = async (search = "", excludeNomor = "") => {
  const [rows] = await db.query(
    `
    SELECT x.nomor, x.tanggal, x.supKode, x.supplier,
      x.total, x.sudah, ROUND(x.total - x.sudah, 2) AS nominal
    FROM (
      SELECT h.po_nomor AS nomor,
        DATE_FORMAT(h.po_tanggal,'%Y-%m-%d') AS tanggal,
        d.pod_sup_kode AS supKode,
        IFNULL(s.sup_nama,'') AS supplier,
        ${SQL_TOTAL_PO_LAIN} AS total,
        IFNULL((
          SELECT SUM(t.ptd_nominal)
          FROM finance.tpengajuan_transfer_dtl t
          WHERE t.ptd_trs = h.po_nomor
            AND t.ptd_sup_kode = d.pod_sup_kode
            AND t.ptd_batal = ''
            AND t.ptd_nomor <> ?
        ), 0)
        + IFNULL((
          SELECT SUM(v.voud_total)
          FROM tvoucher_dtl v
          INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
          WHERE v.voud_nota = h.po_nomor AND v.voud_type = 'POL'
            AND vh.vou_sup_kode = d.pod_sup_kode
        ), 0) AS sudah
      FROM tpo_hdr h
      INNER JOIN tpo_dtl d
        ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
      LEFT JOIN tsupplier s ON s.sup_kode = d.pod_sup_kode
      WHERE h.po_jenis = 4
        AND d.pod_sup_kode IS NOT NULL AND d.pod_sup_kode <> ''
        AND NOT EXISTS (
          SELECT 1 FROM tpengajuan_uang_muka_dtl pd
          JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
          JOIN tpo_dtl x ON x.pod_po_Nomor = pd.pumd_nomor_sumber
                        AND x.pod_nourut = pd.pumd_item_nourut
          WHERE pd.pumd_sumber = 'PO_LAIN_LAIN'
            AND pd.pumd_nomor_sumber = h.po_nomor
            AND x.pod_sup_kode = d.pod_sup_kode
            AND (ph.pum_status = 'DIAJUKAN'
                 OR (ph.pum_status = 'REALISASI' AND pd.pumd_status_acc = 'ACC'))
        )
      GROUP BY h.po_nomor, h.po_tanggal, h.po_status_ppn, h.po_ppn,
               d.pod_sup_kode, s.sup_nama
    ) x
    WHERE (x.total - x.sudah) > 0.005
      AND (x.nomor LIKE ? OR x.supplier LIKE ?)
    ORDER BY x.nomor DESC
    LIMIT 200
  `,
    [excludeNomor || "", `%${search}%`, `%${search}%`],
  );
  return rows.map((r) => ({
    ...r,
    total: Number(r.total),
    sudah: Number(r.sudah),
    nominal: Number(r.nominal),
  }));
};

// Validasi server: nomor PO bisa diketik manual di grid (kolom No.
// Transaksi tidak readonly), jadi lookup saja tidak cukup. Dipanggil di
// dalam transaksi SETELAH baris yang belum direalisasi dihapus, sehingga
// "sudah diajukan" otomatis tidak ikut menghitung baris pengajuan ini.
// Sekalian menormalkan d.trs ke penulisan nomor PO asli di database.
const validasiPoLain = async (conn, detail) => {
  const baris = detail.filter((d) => d.nama && d.trs && !d.jurnal && !d.batal);
  if (!baris.length) return;

  const daftarTrs = [...new Set(baris.map((d) => String(d.trs).trim()))];
  const [lain] = await conn.query(
    `SELECT po_nomor FROM tpo_hdr WHERE po_jenis = 4 AND po_nomor IN (?)`,
    [daftarTrs],
  );
  if (!lain.length) return;
  const kanonik = new Map(
    lain.map((r) => [r.po_nomor.toUpperCase(), r.po_nomor]),
  );

  const grup = new Map();
  for (const d of baris) {
    const po = kanonik.get(String(d.trs).trim().toUpperCase());
    if (!po) continue;
    d.trs = po;
    const sup = String(d.kode || "").trim();
    const key = `${po}|${sup}`;
    const g = grup.get(key) || { po, sup, nominal: 0 };
    g.nominal += Number(d.nominal) || 0;
    grup.set(key, g);
  }

  for (const g of grup.values()) {
    const [[tot]] = await conn.query(
      `SELECT ${SQL_TOTAL_PO_LAIN} AS total
       FROM tpo_hdr h
       INNER JOIN tpo_dtl d
         ON d.pod_po_Nomor = h.po_nomor AND d.pod_bhn_kode <> ''
       WHERE h.po_nomor = ? AND d.pod_sup_kode = ?
       GROUP BY h.po_nomor, h.po_status_ppn, h.po_ppn`,
      [g.po, g.sup],
    );
    if (!tot) {
      throw new Error(
        `Supplier ${g.sup || "(kosong)"} tidak ada pada PO ${g.po}.`,
      );
    }
    const [[pum]] = await conn.query(
      `SELECT 1 AS x
       FROM tpengajuan_uang_muka_dtl pd
       JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
       JOIN tpo_dtl x ON x.pod_po_Nomor = pd.pumd_nomor_sumber
                     AND x.pod_nourut = pd.pumd_item_nourut
       WHERE pd.pumd_sumber = 'PO_LAIN_LAIN'
         AND pd.pumd_nomor_sumber = ? AND x.pod_sup_kode = ?
         AND (ph.pum_status = 'DIAJUKAN'
              OR (ph.pum_status = 'REALISASI' AND pd.pumd_status_acc = 'ACC'))
       LIMIT 1`,
      [g.po, g.sup],
    );
    if (pum) {
      throw new Error(
        `PO ${g.po} (supplier ${g.sup}) sudah diajukan lewat Uang Muka.`,
      );
    }
    const [[sd]] = await conn.query(
      `SELECT IFNULL(SUM(ptd_nominal), 0) AS sudah
       FROM finance.tpengajuan_transfer_dtl
       WHERE ptd_trs = ? AND ptd_sup_kode = ? AND ptd_batal = ''`,
      [g.po, g.sup],
    );
    const [[vd]] = await conn.query(
      `SELECT IFNULL(SUM(v.voud_total), 0) AS sudah
       FROM tvoucher_dtl v
       INNER JOIN tvoucher_hdr vh ON vh.vou_nomor = v.voud_vou_nomor
       WHERE v.voud_nota = ? AND v.voud_type = 'POL' AND vh.vou_sup_kode = ?`,
      [g.po, g.sup],
    );
    const sisa = Number(tot.total) - Number(sd.sudah) - Number(vd.sudah);
    if (g.nominal > sisa + 0.005) {
      throw new Error(
        `Nominal melebihi sisa PO ${g.po} (supplier ${g.sup}). Sisa: ${sisa.toLocaleString("id-ID")}.`,
      );
    }
  }
};

// Petty cash yang diketik manual di No. Transaksi juga harus sudah direkap.
// Baris yang sudah tersimpan di pengajuan ini atau berasal dari sisa dokumen
// lama dilewati, supaya mengubah dokumen lama tidak ikut terblokir.
const validasiPckSudahDirekap = async (conn, detail, nomorPjt) => {
  const baris = detail.filter(
    (d) => d.nama && d.trs && !d.jurnal && !d.batal && !d.asalNomor,
  );
  if (!baris.length) return;

  const daftar = [...new Set(baris.map((d) => String(d.trs).trim()))];
  const [pck] = await conn.query(
    `SELECT pck_nomor FROM retail.tpettycash_klaim_hdr WHERE pck_nomor IN (?)`,
    [daftar],
  );
  if (!pck.length) return; // bukan petty cash
  const kanonik = new Map(
    pck.map((r) => [r.pck_nomor.toUpperCase(), r.pck_nomor]),
  );

  const [lama] = await conn.query(
    `SELECT DISTINCT ptd_trs FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_nomor = ? AND ptd_trs IN (?)`,
    [nomorPjt || "", [...kanonik.values()]],
  );
  const sudahDiSini = new Set(lama.map((r) => String(r.ptd_trs).toUpperCase()));
  const direkap = await pckSudahDirekap(conn, [...kanonik.values()]);

  for (const d of baris) {
    const kunci = String(d.trs).trim().toUpperCase();
    const nomor = kanonik.get(kunci);
    if (!nomor || sudahDiSini.has(kunci)) continue;
    if (!direkap.has(kunci))
      throw new Error(
        `Petty cash ${nomor} belum direkap Purchasing. Minta Purchasing memasukkannya lewat Rekap Pengajuan di Rekap Pembayaran.`,
      );
    d.trs = nomor;
  }
};

// ── Validasi voucher di server ────────────────────────────────────────
// Baris VOU bisa diketik manual dan lookup F2/F7 hanya saran, jadi server
// harus memastikan: voucher ada, supplier cocok, nominal tidak melebihi sisa
// voucher, dan voucher belum dipakai Pengajuan Transfer lain. Dipanggil di
// dalam transaksi (mode baru/edit); link milik pengajuan ini sendiri tidak
// dihitung. `<=>` karena vou_link data lama bisa NULL.

// Net voucher = Total - Bahan Tambahan (bertanda) - Disc - Potongan.
// SATU-SATUNYA definisi net; semua modul memakai ini (Browse, Realisasi,
// Rekap, Pengajuan Transfer, BBK) supaya angkanya tidak pernah beda.
const sqlNominalVoucher = (a = "h") => `(${a}.vou_total - IFNULL((
  SELECT SUM(IF(voud2_tambah = 1, -1, 1) * voud2_harga * voud2_jumlah)
  FROM tvoucher_dtl2
  WHERE voud2_vou_nomor = ${a}.vou_nomor
), 0) - IFNULL(${a}.vou_disc, 0) - IFNULL((
  SELECT SUM(voud3_nilai)
  FROM tvoucher_dtl3
  WHERE voud3_vou_nomor = ${a}.vou_nomor
), 0))`;
const SQL_NOMINAL_VOUCHER = sqlNominalVoucher("h");

const validasiVoucher = async (conn, detail, nomorPjt) => {
  const baris = detail.filter(
    (d) =>
      d.nama &&
      !d.jurnal &&
      !d.batal &&
      String(d.trs || "")
        .trim()
        .startsWith("VOU"),
  );
  if (!baris.length) return;

  const daftar = [...new Set(baris.map((d) => String(d.trs).trim()))];
  const [vou] = await conn.query(
    `SELECT h.vou_nomor AS nomor, h.vou_sup_kode AS sup,
            TRIM(IFNULL(h.vou_bank, '')) AS bank,
            TRIM(IFNULL(h.vou_rekening, '')) AS rekening,
            TRIM(IFNULL(h.vou_atasnama, '')) AS atasnama,
            ${SQL_NOMINAL_VOUCHER} AS nominal
     FROM tvoucher_hdr h
     WHERE h.vou_nomor IN (?)`,
    [daftar],
  );
  const peta = new Map(vou.map((v) => [v.nomor.toUpperCase(), v]));

  const [lain] = await conn.query(
    `SELECT vou_nomor, vou_link FROM bayar_debet_detail
     WHERE vou_nomor IN (?) AND NOT (vou_link <=> ?)`,
    [vou.map((v) => v.nomor).concat(["-"]), nomorPjt],
  );
  const dipakai = new Map(lain.map((r) => [r.vou_nomor, r.vou_link]));

  const diForm = new Set();
  for (const d of baris) {
    const v = peta.get(String(d.trs).trim().toUpperCase());
    if (!v) throw new Error(`Voucher ${d.trs} tidak ditemukan.`);
    if (diForm.has(v.nomor))
      throw new Error(`Voucher ${v.nomor} diinput lebih dari satu kali.`);
    diForm.add(v.nomor);

    if (dipakai.has(v.nomor)) {
      const link = dipakai.get(v.nomor);
      throw new Error(
        `Voucher ${v.nomor} sudah dibayar/diajukan${link ? ` di ${link}` : ""}.`,
      );
    }
    if (String(d.kode || "").trim() !== String(v.sup || "").trim())
      throw new Error(
        `Supplier baris ${v.nomor} tidak sama dengan supplier voucher (${v.sup}).`,
      );
    const nominal = Number(d.nominal) || 0;
    if (!(nominal > 0))
      throw new Error(`Nominal baris ${v.nomor} harus lebih dari 0.`);
    if (nominal > Number(v.nominal) + 0.005)
      throw new Error(
        `Nominal ${v.nomor} melebihi sisa voucher (${Number(v.nominal).toLocaleString("id-ID")}).`,
      );
    if (v.rekening) {
      d.bank = v.bank;
      d.rekening = v.rekening;
      d.atasnama = v.atasnama;
    }
    d.trs = v.nomor;
  }
};

// Baris PJT dibatalkan: voucher dilepas supaya bisa diajukan lagi, dan total
// bayar_debet disesuaikan.
const lepasVoucherBaris = async (conn, nomorPjt, nourut) => {
  const [[row]] = await conn.query(
    `SELECT d.ptd_trs AS trs, h.pth_byrvoucher AS byr
     FROM finance.tpengajuan_transfer_dtl d
     INNER JOIN finance.tpengajuan_transfer_hdr h ON h.pth_nomor = d.ptd_nomor
     WHERE d.ptd_nomor = ? AND d.ptd_nourut = ?`,
    [nomorPjt, nourut],
  );
  const vou = String(row?.trs || "");
  if (!vou.startsWith("VOU")) return;
  await conn.query(
    `DELETE FROM bayar_debet_detail WHERE vou_link = ? AND vou_nomor = ?`,
    [nomorPjt, vou],
  );
  if (row.byr) {
    await conn.query(
      `UPDATE bayar_debet
       SET total = (SELECT IFNULL(SUM(nilai), 0) FROM bayar_debet_detail
                    WHERE nomor = ?)
       WHERE nomor = ?`,
      [row.byr, row.byr],
    );
  }
};

// Kebalikan lepasVoucherBaris: baris yang batalnya dibatalkan ("Gak Jadi")
// menautkan voucher lagi. Ditolak bila voucher sudah dipakai pengajuan lain.
const pasangVoucherBaris = async (conn, nomorPjt, nourut, userKode) => {
  const [[row]] = await conn.query(
    `SELECT d.ptd_trs AS trs, d.ptd_nominal AS nominal,
            h.pth_byrvoucher AS byr, h.pth_rek_kode AS rek,
            DATE_FORMAT(h.pth_tanggal, '%Y-%m-%d') AS tanggal
     FROM finance.tpengajuan_transfer_dtl d
     INNER JOIN finance.tpengajuan_transfer_hdr h ON h.pth_nomor = d.ptd_nomor
     WHERE d.ptd_nomor = ? AND d.ptd_nourut = ?`,
    [nomorPjt, nourut],
  );
  const vou = String(row?.trs || "");
  if (!vou.startsWith("VOU")) return;

  const [ada] = await conn.query(
    `SELECT vou_link FROM bayar_debet_detail WHERE vou_nomor = ? LIMIT 1`,
    [vou],
  );
  if (ada.length)
    throw new Error(
      `Voucher ${vou} sudah dipakai${ada[0].vou_link ? ` di ${ada[0].vou_link}` : ""}, pembatalan baris ini tidak bisa dibatalkan.`,
    );

  let byr = row.byr || "";
  if (!byr) {
    byr = await getVoucherNomor(row.tanggal, conn);
    await conn.query(
      `INSERT INTO bayar_debet
         (nomor, kode, account, tanggal, tanggal_tempo, total, kodeuser)
       VALUES (?, 'BT', ?, ?, ?, 0, ?)
       ON DUPLICATE KEY UPDATE total = total`,
      [byr, row.rek, row.tanggal, row.tanggal, userKode],
    );
    await conn.query(
      `UPDATE finance.tpengajuan_transfer_hdr SET pth_byrvoucher = ?
       WHERE pth_nomor = ?`,
      [byr, nomorPjt],
    );
  }
  await conn.query(
    `INSERT INTO bayar_debet_detail (nomor, vou_nomor, vou_link, nilai)
     VALUES (?, ?, ?, ?)`,
    [byr, vou, nomorPjt, Number(row.nominal) || 0],
  );
  await conn.query(
    `UPDATE bayar_debet
     SET total = (SELECT IFNULL(SUM(nilai), 0) FROM bayar_debet_detail
                  WHERE nomor = ?)
     WHERE nomor = ?`,
    [byr, byr],
  );
};

// Samakan ptd_batal baris belum-realisasi dengan form (termasuk "Gak Jadi",
// yang sebelumnya tidak pernah tersimpan) dan atur link voucher mengikutinya.
const selaraskanBatal = async (conn, nomorPjt, d, userKode) => {
  const [[cur]] = await conn.query(
    `SELECT ptd_batal AS batal FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_nomor = ? AND ptd_nourut = ?`,
    [nomorPjt, d.nourut],
  );
  const lama = String(cur?.batal || "");
  const baru = String(d.batal || "");
  if (lama === baru) return;
  await conn.query(
    `UPDATE finance.tpengajuan_transfer_dtl SET ptd_batal = ?
     WHERE ptd_nomor = ? AND ptd_nourut = ?`,
    [baru, nomorPjt, d.nourut],
  );
  if (baru && !lama) await lepasVoucherBaris(conn, nomorPjt, d.nourut);
  else if (!baru && lama)
    await pasangVoucherBaris(conn, nomorPjt, d.nourut, userKode);
};

// ── Panggil Rekap Pembayaran ──────────────────────────────────────────
// Rekap AKTIF yang masih punya transaksi belum masuk pengajuan: voucher
// (belum ada di bayar_debet_detail) dan petty cash dari Rekap Pengajuan (PCK).

// Petty cash di rekap yang masih boleh diajukan. Aturan sama dengan F4:
// APPROVED, belum terikat PTH di retail, dan belum jadi No. Transaksi di
// Pengajuan Transfer mana pun (kunci yang sama dipakai Rekap Pembayaran untuk
// mengunci barisnya). Key Map = nomor huruf besar.
const ambilPckSiap = async (nomors) => {
  const daftar = [
    ...new Set(nomors.map((n) => String(n || "").trim()).filter(Boolean)),
  ];
  if (!daftar.length) return new Map();

  const [pck] = await db.query(
    `SELECT h.pck_nomor AS nomor, h.pck_cab AS store,
            g.gdg_nama AS namaStore, h.pck_total AS nominal
     FROM retail.tpettycash_klaim_hdr h
     LEFT JOIN retail.tgudang g ON g.gdg_kode = h.pck_cab
     WHERE h.pck_nomor IN (?)
       AND h.pck_status = 'APPROVED'
       AND IFNULL(h.pck_pth_nomor, '') = ''`,
    [daftar],
  );
  if (!pck.length) return new Map();

  const [dipakai] = await db.query(
    `SELECT DISTINCT ptd_trs FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_trs IN (?)`,
    [pck.map((r) => r.nomor)],
  );
  const terpakai = new Set(dipakai.map((r) => String(r.ptd_trs).toUpperCase()));

  return new Map(
    pck
      .filter((r) => !terpakai.has(r.nomor.toUpperCase()))
      .map((r) => [
        r.nomor.toUpperCase(),
        { ...r, nominal: Number(r.nominal) },
      ]),
  );
};

const getRekapPanggilOptions = async (search = "") => {
  const kata = `%${String(search || "").trim()}%`;
  const [rows] = await db.query(
    `SELECT h.rkb_nomor AS nomor,
            DATE_FORMAT(h.rkb_tanggal,'%Y-%m-%d') AS tanggal,
            IFNULL(h.rkb_keterangan,'') AS keterangan,
            d.rkbd_vou_nomor AS vou, d.rkbd_tipe AS tipe,
            d.rkbd_nota AS nota, d.rkbd_nominal AS nominal
     FROM trekap_bayar_hdr h
     INNER JOIN trekap_bayar_dtl d
       ON d.rkbd_nomor = h.rkb_nomor
      AND (d.rkbd_vou_nomor <> '' OR d.rkbd_tipe = 'PCK')
     WHERE h.rkb_status = 'AKTIF'
       AND (h.rkb_nomor LIKE ? OR h.rkb_keterangan LIKE ?)
     ORDER BY h.rkb_nomor DESC`,
    [kata, kata],
  );
  if (!rows.length) return [];

  const adalahPck = (r) => r.tipe === "PCK";

  const daftarVou = [
    ...new Set(rows.filter((r) => !adalahPck(r)).map((r) => r.vou)),
  ];
  const [bayar] = daftarVou.length
    ? await db.query(
        `SELECT DISTINCT vou_nomor FROM bayar_debet_detail WHERE vou_nomor IN (?)`,
        [daftarVou],
      )
    : [[]];
  const terpakai = new Set(bayar.map((r) => r.vou_nomor));
  const pckSiap = await ambilPckSiap(rows.filter(adalahPck).map((r) => r.nota));

  const peta = new Map();
  const sudahDihitung = new Map(); // nomor rekap -> kunci transaksi unik
  for (const r of rows) {
    let kunci;
    if (adalahPck(r)) {
      if (!pckSiap.has(String(r.nota).toUpperCase())) continue;
      kunci = `PCK|${String(r.nota).toUpperCase()}`;
    } else {
      if (terpakai.has(r.vou)) continue;
      kunci = `VOU|${r.vou}`;
    }
    const g = peta.get(r.nomor) || {
      nomor: r.nomor,
      tanggal: r.tanggal,
      keterangan: r.keterangan,
      jumlah: 0,
      total: 0,
    };
    // Satu voucher bisa tertaut ke beberapa baris rekap: dihitung sekali
    const ada = sudahDihitung.get(r.nomor) || new Set();
    if (!ada.has(kunci)) {
      ada.add(kunci);
      g.jumlah += 1;
    }
    sudahDihitung.set(r.nomor, ada);
    g.total += Number(r.nominal) || 0;
    peta.set(r.nomor, g);
  }
  return [...peta.values()].slice(0, 100);
};

// Baris siap pakai untuk grid PJT dari satu rekap. Voucher: nominal dihitung
// ulang dari voucher; rekening = rekening pertama di master supplier, bila
// supplier punya lebih dari satu rekening atau tidak punya, baris diberi
// tanda supaya Finance memeriksa. Petty cash (PCK): nominal = pck_total saat
// ini, supplier/rekening sengaja kosong (sama seperti F4) dan diberi tanda
// "ISI" supaya Finance mengisinya sebelum simpan.
const getRekapPanggilRows = async (rekapNomor) => {
  const nomor = String(rekapNomor || "").trim();
  const [[hdr]] = await db.query(
    `SELECT rkb_status AS status FROM trekap_bayar_hdr WHERE rkb_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw new Error("Rekap pembayaran tidak ditemukan.");
  if (hdr.status !== "AKTIF")
    throw new Error("Rekap pembayaran sudah dibatalkan.");

  const [rekap] = await db.query(
    `SELECT rkbd_vou_nomor AS vou, rkbd_tipe AS tipe, rkbd_nota AS nota,
            IFNULL(rkbd_keterangan, '') AS ket
     FROM trekap_bayar_dtl
     WHERE rkbd_nomor = ? AND (rkbd_vou_nomor <> '' OR rkbd_tipe = 'PCK')
     ORDER BY rkbd_nourut`,
    [nomor],
  );
  if (!rekap.length) return [];

  // Urutan rekap, tanpa duplikat (satu voucher bisa muncul di banyak baris);
  // keterangan = yang pertama terisi di antara baris-barisnya
  const urutan = [];
  const lihat = new Map();
  for (const r of rekap) {
    const pck = r.tipe === "PCK";
    const no = pck ? r.nota : r.vou;
    const kunci = `${pck ? "PCK" : "VOU"}|${String(no).toUpperCase()}`;
    const ket = String(r.ket || "").trim();
    const ada = lihat.get(kunci);
    if (ada) {
      if (!ada.ket && ket) ada.ket = ket;
      continue;
    }
    const u = { pck, no, ket };
    lihat.set(kunci, u);
    urutan.push(u);
  }
  const daftarVou = urutan.filter((u) => !u.pck).map((u) => u.no);
  const daftarPck = urutan.filter((u) => u.pck).map((u) => u.no);

  // ── Voucher ──
  const hasilVou = new Map();
  if (daftarVou.length) {
    const [bayar] = await db.query(
      `SELECT DISTINCT vou_nomor FROM bayar_debet_detail WHERE vou_nomor IN (?)`,
      [daftarVou],
    );
    const terpakai = new Set(bayar.map((r) => r.vou_nomor));
    const sisa = daftarVou.filter((v) => !terpakai.has(v));

    if (sisa.length) {
      const [vou] = await db.query(
        `SELECT h.vou_nomor AS nomor, h.vou_sup_kode AS supKode,
                IFNULL(s.sup_nama, '') AS supNama,
                IFNULL(h.vou_keterangan, '') AS keterangan,
                TRIM(IFNULL(h.vou_bank, '')) AS vouBank,
                TRIM(IFNULL(h.vou_rekening, '')) AS vouRekening,
                TRIM(IFNULL(h.vou_atasnama, '')) AS vouAtasnama,
                ${SQL_NOMINAL_VOUCHER} AS nominal
         FROM tvoucher_hdr h
         LEFT JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
         WHERE h.vou_nomor IN (?)`,
        [sisa],
      );
      const petaVou = new Map(vou.map((v) => [v.nomor, v]));

      const supFallback = [
        ...new Set(
          vou
            .filter((v) => !v.vouRekening)
            .map((v) => v.supKode)
            .filter(Boolean),
        ),
      ];
      const petaBank = new Map();
      if (supFallback.length) {
        const [bank] = await db.query(
          `SELECT supd_kode AS kode, supd_bank AS bank, supd_rekening AS rekening,
                  supd_atasnama AS atasnama
           FROM tsupplieritem
           WHERE supd_kode IN (?)
           ORDER BY supd_kode, supd_bank`,
          [supFallback],
        );
        for (const b of bank) {
          const arr = petaBank.get(b.kode) || [];
          arr.push(b);
          petaBank.set(b.kode, arr);
        }
      }

      for (const no of sisa) {
        const v = petaVou.get(no);
        if (!v || !(Number(v.nominal) > 0.005)) continue;
        const pakaiSnap = !!v.vouRekening;
        const daftar = pakaiSnap ? [] : petaBank.get(v.supKode) || [];
        const b = daftar[0];
        hasilVou.set(no, {
          jenis: "VOU",
          trs: v.nomor,
          kode: v.supKode,
          nama: v.supNama,
          bank: pakaiSnap ? v.vouBank : b?.bank || "",
          rekening: pakaiSnap ? v.vouRekening : b?.rekening || "",
          atasnama: pakaiSnap ? v.vouAtasnama : b?.atasnama || "",
          nominal: Number(v.nominal),
          ket: String(v.keterangan || "")
            .trim()
            .slice(0, 250),
          rekapNomor: nomor,
          cekRekening: pakaiSnap
            ? ""
            : daftar.length === 0
              ? "KOSONG"
              : daftar.length > 1
                ? "BANYAK"
                : "",
        });
      }
    }
  }

  // ── Petty cash (PCK) ──
  const pckSiap = await ambilPckSiap(daftarPck);

  return urutan
    .map((u) => {
      if (!u.pck) {
        const r = hasilVou.get(u.no);
        // Keterangan baris rekap (bila ada) didahulukan, lalu keterangan voucher
        return r ? { ...r, ket: (u.ket || r.ket).slice(0, 250) } : null;
      }
      const p = pckSiap.get(String(u.no).toUpperCase());
      if (!p) return null;
      const store = p.namaStore || p.store;
      return {
        jenis: "PCK",
        trs: p.nomor,
        kode: "",
        nama: "",
        bank: "",
        rekening: "",
        atasnama: "",
        nominal: p.nominal,
        ket: `Petty Cash ${store} (${p.nomor})`,
        namaStore: store,
        rekapNomor: nomor,
        cekRekening: "ISI",
      };
    })
    .filter(Boolean);
};

// Supplier tujuan klaim per kas (master tsupplier + rekening pertama).
// Bila supplier punya lebih dari satu rekening, dipakai yang pertama
// berdasarkan nama bank.
const ambilSupplierKlaim = async (conn, rekKode) => {
  const kas = kasByRek(rekKode);
  if (!kas)
    throw new Error(`Supplier tujuan untuk kas ${rekKode} belum diatur.`);
  // Klaim PC (laci Finance) tidak punya supplier; bentuk objek dijaga sama
  // supaya konsumen (lookup BBK, validasiKlaimBbk) tidak perlu cabang khusus.
  if (!kas.sup)
    return { kode: "", nama: "", bank: "", rekening: "", atasnama: "" };
  const [rows] = await conn.query(
    `SELECT a.sup_kode AS kode, a.sup_nama AS nama,
            b.supd_bank AS bank, b.supd_rekening AS rekening,
            b.supd_atasnama AS atasnama
     FROM tsupplier a
     LEFT JOIN tsupplieritem b ON b.supd_kode = a.sup_kode
     WHERE a.sup_aktif = 'Y' AND a.sup_kode = ?
     ORDER BY b.supd_bank
     LIMIT 1`,
    [kas.sup],
  );
  if (!rows.length)
    throw new Error(`Supplier ${kas.sup} tidak ditemukan atau tidak aktif.`);
  const r = rows[0];
  return {
    kode: r.kode,
    nama: r.nama || "",
    bank: r.bank || "",
    rekening: r.rekening || "",
    atasnama: r.atasnama || "",
  };
};

// ── Klaim Kas Kecil (F8) ──────────────────────────────────────────────
// Klaim AKTIF yang belum dipanggil baris PJT aktif lain. Dua langkah
// (bukan JOIN lintas schema). excludeNomor = pengajuan yang sedang diedit.
const getKlaimKasKecilOptions = async (
  search = "",
  excludeNomor = "",
  bbkNomor = "",
  untuk = "PJT",
) => {
  // PJT hanya boleh memanggil klaim jenis JENIS_VIA_PJT (P04); BBK memanggil semua.
  const rekBoleh =
    untuk === "BBK" ? null : JENIS_VIA_PJT.flatMap((j) => rekPerJenis(j));
  const params = [bbkNomor || ""];
  let filterRek = "";
  if (rekBoleh) {
    filterRek = "AND h.kkh_rek_tujuan IN (?)";
    params.push(rekBoleh);
  }
  params.push(`%${search}%`, `%${search}%`);

  const [rows] = await db.query(
    `SELECT h.kkh_nomor AS nomor,
        DATE_FORMAT(h.kkh_tanggal,'%Y-%m-%d') AS tanggal,
        h.kkh_cabang AS cabang,
        h.kkh_rek_tujuan AS rekKode,
        h.kkh_total AS nominal,
        h.kkh_keterangan AS keterangan,
        (SELECT COUNT(*) FROM tklaim_kaskecil_dtl d
          WHERE d.kkd_kkh_nomor = h.kkh_nomor) AS jumlahBkk
     FROM tklaim_kaskecil_hdr h
     WHERE h.kkh_status = 'AKTIF'
       AND (h.kkh_bbk_nomor = '' OR h.kkh_bbk_nomor = ?)
       ${filterRek}
       AND (h.kkh_nomor LIKE ? OR h.kkh_cabang LIKE ?)
     ORDER BY h.kkh_nomor DESC
     LIMIT 200`,
    params,
  );
  if (!rows.length) return [];

  const [dipakai] = await db.query(
    `SELECT DISTINCT ptd_trs FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_trs IN (?) AND ptd_batal = '' AND ptd_nomor <> ?`,
    [rows.map((r) => r.nomor), excludeNomor || ""],
  );
  const terpakai = new Set(dipakai.map((r) => r.ptd_trs));

  const kodeRek = [...new Set(rows.map((r) => r.rekKode))];
  const [rek] = await db.query(
    `SELECT rek_kode, rek_nama, rek_rekening
     FROM finance.trekening WHERE rek_kode IN (?)`,
    [kodeRek],
  );
  const infoRek = new Map(rek.map((r) => [r.rek_kode, r]));

  const supPerRek = new Map();
  const hasil = [];
  for (const r of rows.filter((x) => !terpakai.has(x.nomor))) {
    if (!supPerRek.has(r.rekKode))
      supPerRek.set(r.rekKode, await ambilSupplierKlaim(db, r.rekKode));
    hasil.push({
      ...r,
      nominal: Number(r.nominal),
      jumlahBkk: Number(r.jumlahBkk),
      rekNama: infoRek.get(r.rekKode)?.rek_nama || "",
      rekRekening: infoRek.get(r.rekKode)?.rek_rekening || "",
      sup: supPerRek.get(r.rekKode),
    });
  }
  return hasil;
};

// ── Petty Cash Purchasing via bank (F-key baru) ───────────────────────
// PC yang bagian ATM-nya direalisasi lewat bank (pum_bank_atm terisi) dipanggil
// sebagai bukti transaksi. Saldo sudah pindah di BBK/BBM saat realisasi PC,
// jadi PJT tidak membuat jurnal lagi, hanya mencatat tanggal realisasi.
const POLA_PC = /^PC\.\d{4}\.\d{5}$/i;

const ambilPettyCash = async (conn, nomors, kunci = false) => {
  if (!nomors.length) return new Map();
  const [rows] = await conn.query(
    `SELECT pum_nomor, pum_status, pum_nominal_atm, pum_rek_atm, pum_bank_atm,
            pum_transfer_jur_no_atm
     FROM tpengajuan_uang_muka_hdr
     WHERE pum_jenis = 'PC' AND pum_nomor IN (?)${kunci ? " FOR UPDATE" : ""}`,
    [nomors],
  );
  return new Map(rows.map((r) => [r.pum_nomor.toUpperCase(), r]));
};

// BBK PC harus masih utuh: kredit di bank sumber dan nominalnya = nominal ATM.
const pastikanJurnalPettyCash = async (conn, pc) => {
  const [[j]] = await conn.query(
    `SELECT COUNT(*) AS n, IFNULL(SUM(jurd_kredit),0) AS kredit,
            MAX(jurd_rek_kode) AS rek
     FROM finance.tjurnalitem WHERE jurd_jur_no = ? AND jurd_nourut = 0`,
    [pc.pum_transfer_jur_no_atm || ""],
  );
  if (
    !pc.pum_transfer_jur_no_atm ||
    Number(j.n) !== 1 ||
    Math.abs(Number(j.kredit) - Number(pc.pum_nominal_atm)) > 0.005 ||
    j.rek !== pc.pum_bank_atm
  )
    throw new Error(
      `Jurnal ${pc.pum_transfer_jur_no_atm || "-"} milik ${pc.pum_nomor} tidak sesuai dengan Petty Cash. Hubungi EDP.`,
    );
};

const getPettyCashBankOptions = async (search = "", excludeNomor = "") => {
  const kata = `%${search}%`;
  const [rows] = await db.query(
    `SELECT pum_nomor AS nomor,
            DATE_FORMAT(pum_tanggal,'%Y-%m-%d') AS tanggal,
            pum_cabang AS cabang, pum_user_create AS pemohon,
            pum_keterangan AS keterangan, pum_rek_atm AS rekAtm,
            pum_bank_atm AS rekBank, pum_nominal_atm AS nominal
     FROM tpengajuan_uang_muka_hdr
     WHERE pum_jenis = 'PC' AND pum_status = 'REALISASI'
       AND pum_bank_atm <> '' AND pum_nominal_atm > 0
       AND (pum_nomor LIKE ? OR pum_user_create LIKE ? OR pum_keterangan LIKE ?)
     ORDER BY pum_nomor DESC LIMIT 200`,
    [kata, kata, kata],
  );
  if (!rows.length) return [];

  const [dipakai] = await db.query(
    `SELECT DISTINCT ptd_trs FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_trs IN (?) AND ptd_batal = '' AND ptd_nomor <> ?`,
    [rows.map((r) => r.nomor), excludeNomor || ""],
  );
  const terpakai = new Set(dipakai.map((r) => String(r.ptd_trs).toUpperCase()));

  const supPerAtm = new Map();
  const hasil = [];
  for (const r of rows.filter((x) => !terpakai.has(x.nomor.toUpperCase()))) {
    if (!supPerAtm.has(r.rekAtm))
      supPerAtm.set(r.rekAtm, await ambilSupplierKlaim(db, r.rekAtm));
    hasil.push({
      ...r,
      nominal: Number(r.nominal),
      sup: supPerAtm.get(r.rekAtm),
    });
  }
  return hasil;
};

// Mode baru/edit: kunci PC, cek syarat, lalu normalkan baris dari data server
// (nomor, nominal, supplier ATM). Dipanggil SETELAH baris belum-realisasi dihapus.
const validasiPettyCashBank = async (conn, detail, nomorPjt) => {
  const baris = detail.filter(
    (d) =>
      d.nama &&
      d.trs &&
      !d.jurnal &&
      !d.batal &&
      POLA_PC.test(String(d.trs).trim()),
  );
  if (!baris.length) return;

  const peta = await ambilPettyCash(
    conn,
    [...new Set(baris.map((d) => String(d.trs).trim()))],
    true,
  );
  const dipakaiDiForm = new Set();
  for (const d of baris) {
    const pc = peta.get(String(d.trs).trim().toUpperCase());
    if (!pc) continue;

    if (pc.pum_status !== "REALISASI")
      throw new Error(
        `Petty Cash ${pc.pum_nomor} belum/tidak berstatus REALISASI.`,
      );
    if (!pc.pum_bank_atm || !(Number(pc.pum_nominal_atm) > 0))
      throw new Error(
        `Petty Cash ${pc.pum_nomor} tidak direalisasi lewat bank, tidak bisa dipanggil di Pengajuan Transfer.`,
      );
    if (dipakaiDiForm.has(pc.pum_nomor))
      throw new Error(
        `Petty Cash ${pc.pum_nomor} diinput lebih dari satu kali.`,
      );
    dipakaiDiForm.add(pc.pum_nomor);

    // FOR UPDATE: baca data terbaru, bukan snapshot transaksi ini
    const [[lain]] = await conn.query(
      `SELECT ptd_nomor FROM finance.tpengajuan_transfer_dtl
       WHERE ptd_trs = ? AND ptd_batal = '' AND ptd_nomor <> ? LIMIT 1 FOR UPDATE`,
      [pc.pum_nomor, nomorPjt],
    );
    if (lain)
      throw new Error(
        `Petty Cash ${pc.pum_nomor} sudah dipanggil di Pengajuan Transfer ${lain.ptd_nomor}.`,
      );

    await pastikanJurnalPettyCash(conn, pc);

    const sup = await ambilSupplierKlaim(conn, pc.pum_rek_atm);
    d.trs = pc.pum_nomor;
    d.nominal = Number(pc.pum_nominal_atm);
    d.kode = sup.kode;
    d.nama = sup.nama;
    d.bank = sup.bank;
    d.rekening = sup.rekening;
    d.atasnama = sup.atasnama;
  }
};

// Mode realisasi: kembalikan data PC bila baris ini baris PC (dibaca dari
// database, bukan payload). Baris PC TIDAK boleh lewat jalur jurnal standar.
const bacaBarisPettyCash = async (conn, nomorPjt, d) => {
  const [[row]] = await conn.query(
    `SELECT ptd_trs, ptd_nominal FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_nomor = ? AND ptd_nourut = ?`,
    [nomorPjt, d.nourut],
  );
  const trs = String(row?.ptd_trs || "").trim();
  if (!POLA_PC.test(trs)) return null;
  const pc = (await ambilPettyCash(conn, [trs], true)).get(trs.toUpperCase());
  if (!pc) return null;

  if (d.batal || !d.tglRealisasi) return pc;
  if (pc.pum_status !== "REALISASI" || !pc.pum_bank_atm)
    throw new Error(
      `Petty Cash ${pc.pum_nomor} tidak valid untuk direalisasi.`,
    );
  if (Math.abs(Number(row.ptd_nominal) - Number(pc.pum_nominal_atm)) > 0.005)
    throw new Error(`Nominal baris ${pc.pum_nomor} berbeda dengan Petty Cash.`);
  await pastikanJurnalPettyCash(conn, pc);
  return pc;
};

// Hanya mencatat tanggal realisasi. ptd_jur_no diisi nomor BBK milik PC supaya
// browse/status membaca baris ini "sudah direalisasi"; jurnalnya TIDAK dibuat
// atau dihapus di sini.
const realisasiBarisPettyCash = async (conn, nomorPjt, d, pc, userKode) => {
  if (!d.tglRealisasi) {
    if (d.jurnal) {
      await conn.query(
        `UPDATE finance.tpengajuan_transfer_dtl SET
           ptd_realisasi = NULL, ptd_akun = '', ptd_jur_no = '',
           ptd_cc_kode = 0, ptd_dc_nama = '', ptd_batal = ?
         WHERE ptd_nomor = ? AND ptd_nourut = ?`,
        [d.batal || "", nomorPjt, d.nourut],
      );
    } else {
      await selaraskanBatal(conn, nomorPjt, d, userKode);
    }
    return;
  }
  if (d.batal)
    throw new Error(
      `Baris ${pc.pum_nomor} dibatalkan, tidak bisa direalisasi.`,
    );
  await conn.query(
    `UPDATE finance.tpengajuan_transfer_dtl SET
       ptd_realisasi = ?, ptd_ket = ?, ptd_akun = ?, ptd_jur_no = ?,
       ptd_cc_kode = 0, ptd_dc_nama = ''
     WHERE ptd_nomor = ? AND ptd_nourut = ?`,
    [
      d.tglRealisasi,
      d.ket || "",
      pc.pum_rek_atm,
      pc.pum_transfer_jur_no_atm,
      nomorPjt,
      d.nourut,
    ],
  );
};

// Nominal tiap BKK di jurnal harus sama dengan snapshot klaim. Menutup
// jendela waktu antara klaim dibuat dan diajukan/direalisasi (tabel
// Finance MyISAM, tidak bisa satu transaksi dengan klaim).
const pastikanNominalBkk = async (conn, klaim) => {
  const [dtl] = await conn.query(
    `SELECT kkd_jur_no, kkd_nominal FROM tklaim_kaskecil_dtl
     WHERE kkd_kkh_nomor = ? AND kkd_tipe = 'BKK'`,
    [klaim.kkh_nomor],
  );
  // Klaim yang seluruhnya baris manual tidak punya BKK untuk dicocokkan
  if (!dtl.length) return;

  // PC dan ATM: kredit BKK ada di laci pemilik (PD / user), bukan di kas tujuan
  // klaim, jadi akun tidak difilter (baris kredit nourut 0 hanya satu per BKK).
  // KAS_KECIL: akun kredit harus salah satu sumber (laci / induk lama).
  const kas = kasByRek(klaim.kkh_rek_tujuan);
  const tanpaFilterAkun = kas?.jenis === "PC" || kas?.jenis === "ATM";
  const sumber = kas?.sumber?.length ? kas.sumber : [klaim.kkh_rek_tujuan];
  const idBkk = dtl.map((d) => d.kkd_jur_no);
  const filterAkun = tanpaFilterAkun ? "" : "AND jurd_rek_kode IN (?)";
  const params = tanpaFilterAkun ? [idBkk] : [sumber, idBkk];

  const [jur] = await conn.query(
    `SELECT jurd_jur_no AS bkk, ROUND(SUM(jurd_kredit), 2) AS nominal
      FROM finance.tjurnalitem
     WHERE jurd_nourut = 0 ${filterAkun} AND jurd_jur_no IN (?)
     GROUP BY jurd_jur_no`,
    params,
  );
  const peta = new Map(jur.map((r) => [r.bkk, Number(r.nominal)]));
  const beda = dtl
    .filter((d) => {
      const jurnal = peta.get(d.kkd_jur_no);
      if (jurnal === undefined) return true; // BKK hilang / akun tidak cocok
      return Math.abs(jurnal - Number(d.kkd_nominal)) > 0.011;
    })
    .map((d) => d.kkd_jur_no);
  if (beda.length)
    throw new Error(
      `Nominal atau akun BKK berikut berubah sejak klaim ${klaim.kkh_nomor} dibuat: ${beda.join(", ")}. Batalkan klaim lalu buat ulang.`,
    );
};

// Validasi server saat simpan (mode baru/edit). Dipanggil SETELAH baris
// yang belum direalisasi dihapus, jadi baris pengajuan ini sendiri tidak
// terhitung sebagai "sudah dipakai". Sekaligus mengisi ulang kolom baris
// klaim dari data server (nomor, nominal, nama, rekening, atas nama).
const validasiKlaimKasKecil = async (conn, detail, rekKode, nomorPjt) => {
  const baris = detail.filter((d) => d.nama && d.trs && !d.jurnal && !d.batal);
  if (!baris.length) return;

  const daftarTrs = [...new Set(baris.map((d) => String(d.trs).trim()))];

  // BKK yang terkunci klaim aktif tidak boleh diajukan langsung (F1/ketik manual)
  const [kunci] = await conn.query(
    `SELECT kkd_kunci, kkd_kkh_nomor FROM tklaim_kaskecil_dtl
     WHERE kkd_kunci IN (?) LIMIT 1`,
    [daftarTrs],
  );
  if (kunci.length)
    throw new Error(
      `BKK ${kunci[0].kkd_kunci} sudah diklaim di Klaim Kas Kecil ${kunci[0].kkd_kkh_nomor}. Ajukan lewat F8 Klaim Kas Kecil.`,
    );

  const [klaim] = await conn.query(
    `SELECT kkh_nomor, kkh_cabang, kkh_status, kkh_total, kkh_rek_tujuan,
            kkh_bbk_nomor
     FROM tklaim_kaskecil_hdr WHERE kkh_nomor IN (?) FOR UPDATE`,
    [daftarTrs],
  );
  if (!klaim.length) return;
  const peta = new Map(klaim.map((k) => [k.kkh_nomor.toUpperCase(), k]));

  const dipakaiDiForm = new Set();
  for (const d of baris) {
    const k = peta.get(String(d.trs).trim().toUpperCase());
    if (!k) continue;

    if (k.kkh_status !== "AKTIF")
      throw new Error(`Klaim ${k.kkh_nomor} sudah dibatalkan.`);
    if (k.kkh_bbk_nomor)
      throw new Error(
        `Klaim ${k.kkh_nomor} sudah dibayar lewat BBK ${k.kkh_bbk_nomor}.`,
      );
    if (!JENIS_VIA_PJT.includes(kasByRek(k.kkh_rek_tujuan)?.jenis))
      throw new Error(
        `Klaim ${k.kkh_nomor} (pusat) dibayar lewat BBK, tidak lewat Pengajuan Transfer.`,
      );
    if (dipakaiDiForm.has(k.kkh_nomor))
      throw new Error(`Klaim ${k.kkh_nomor} diinput lebih dari satu kali.`);
    dipakaiDiForm.add(k.kkh_nomor);
    if (rekKode === k.kkh_rek_tujuan)
      throw new Error(
        `Rekening asal tidak boleh sama dengan kas kecil tujuan (${k.kkh_rek_tujuan}).`,
      );

    const [[lain]] = await conn.query(
      `SELECT ptd_nomor FROM finance.tpengajuan_transfer_dtl
       WHERE ptd_trs = ? AND ptd_batal = '' AND ptd_nomor <> ? LIMIT 1`,
      [k.kkh_nomor, nomorPjt],
    );
    if (lain)
      throw new Error(
        `Klaim ${k.kkh_nomor} sudah dipanggil di Pengajuan Transfer ${lain.ptd_nomor}.`,
      );

    await pastikanNominalBkk(conn, k);

    const sup = await ambilSupplierKlaim(conn, k.kkh_rek_tujuan);
    d.trs = k.kkh_nomor;
    d.nominal = Number(k.kkh_total);
    d.kode = sup.kode;
    d.nama = sup.nama;
    d.bank = sup.bank;
    d.rekening = sup.rekening;
    d.atasnama = sup.atasnama;
  }
};

// Supplier tujuan klaim (kas kecil cabang / ATM) hanya boleh dipakai lewat
// baris klaim, yaitu No. Transaksi berisi nomor klaim yang ada. Baris manual
// ke supplier itu ditolak mulai tanggal mulai klaim (sebelumnya alur lama).
// Dipanggil SETELAH validasiKlaimKasKecil (baris klaim sudah dinormalkan).
const assertSupplierKlaimHanyaLewatKlaim = async (conn, detail, tanggal) => {
  if (!tanggal || String(tanggal).slice(0, 10) < TANGGAL_MULAI_KLAIM) return;
  const supKlaim = new Set(semuaSupKlaim());
  const baris = detail.filter(
    (d) =>
      d.nama &&
      !d.jurnal &&
      !d.batal &&
      supKlaim.has(String(d.kode || "").trim()),
  );
  if (!baris.length) return;

  const daftarTrs = [
    ...new Set(baris.map((d) => String(d.trs || "").trim()).filter(Boolean)),
  ];
  let klaimAda = new Set();
  if (daftarTrs.length) {
    const [klaim] = await conn.query(
      `SELECT kkh_nomor FROM tklaim_kaskecil_hdr WHERE kkh_nomor IN (?)`,
      [daftarTrs],
    );
    klaimAda = new Set(klaim.map((k) => k.kkh_nomor.toUpperCase()));
  }
  const salah = baris.filter(
    (d) =>
      !klaimAda.has(
        String(d.trs || "")
          .trim()
          .toUpperCase(),
      ),
  );
  if (salah.length)
    throw new Error(
      `Supplier ${[...new Set(salah.map((d) => d.nama))].join(", ")} khusus pengisian kas lewat Klaim. Ajukan lewat F8 Klaim Kas Kecil.`,
    );
};

// Supplier baris PJT dari database (bukan payload klien), dicatat di baris
// debit BBK hasil realisasi supaya BBK menampilkan supplier/bank/rekening.
const ambilSupplierBaris = async (conn, nomorPjt, nourut) => {
  const [[r]] = await conn.query(
    `SELECT d.ptd_sup_kode AS kode,
            COALESCE(NULLIF(s.sup_nama, ''), d.ptd_atasnama) AS nama,
            d.ptd_bank AS bank, d.ptd_rekening AS rekening,
            d.ptd_atasnama AS atasnama
     FROM finance.tpengajuan_transfer_dtl d
     LEFT JOIN tsupplier s ON s.sup_kode = d.ptd_sup_kode
     WHERE d.ptd_nomor = ? AND d.ptd_nourut = ?`,
    [nomorPjt, nourut],
  );
  return {
    kode: r?.kode || "",
    nama: r?.nama || "",
    bank: r?.bank || "",
    rekening: r?.rekening || "",
    atasnama: r?.atasnama || "",
  };
};

// Mode realisasi: baris klaim dipaksa ke akun kas kecil dan nominal tersimpan.
// Data dibaca dari baris PJT di database, bukan dari payload klien.
const terapkanKlaimRealisasi = async (conn, nomorPjt, d, rekKode) => {
  const [[row]] = await conn.query(
    `SELECT ptd_trs, ptd_nominal FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_nomor = ? AND ptd_nourut = ?`,
    [nomorPjt, d.nourut],
  );
  if (!row || !row.ptd_trs) return null;
  const [[k]] = await conn.query(
    `SELECT kkh_nomor, kkh_status, kkh_total, kkh_rek_tujuan, kkh_bbk_nomor
     FROM tklaim_kaskecil_hdr WHERE kkh_nomor = ?`,
    [row.ptd_trs],
  );
  if (!k) return null;

  if (k.kkh_status !== "AKTIF")
    throw new Error(`Klaim ${k.kkh_nomor} sudah dibatalkan.`);
  if (k.kkh_bbk_nomor)
    throw new Error(
      `Klaim ${k.kkh_nomor} sudah dibayar lewat BBK ${k.kkh_bbk_nomor}.`,
    );
  if (rekKode === k.kkh_rek_tujuan)
    throw new Error(
      `Rekening asal tidak boleh sama dengan kas kecil tujuan (${k.kkh_rek_tujuan}).`,
    );

  d.rekkode = k.kkh_rek_tujuan;
  d.nominal = Number(row.ptd_nominal);
  d.cckode = 0;
  d.dcnama = "";
  d.dckode = 0;

  if (!d.jurnal && d.tglRealisasi) await pastikanNominalBkk(conn, k);
  return { nomor: k.kkh_nomor, rek: k.kkh_rek_tujuan };
};

// Biaya baris manual klaim ATM: BBK otomatis, Dr akun biaya / Cr kas ATM,
// satu jurnal per baris (tanggal = tanggal baris). Nomor mengikuti pola
// BKM/BBM otomatis (NN + nomor PJT) sehingga ikut terhapus oleh delete
// jur_otomatis di awal mode realisasi dan dibuat ulang tiap simpan.
const postingBiayaManual = async (conn, nomorPjt, klaimNomor, rekKas, user) => {
  const [rows] = await conn.query(
    `SELECT DATE_FORMAT(kkd_tanggal,'%Y-%m-%d') AS tanggal,
            kkd_uraian AS uraian, kkd_nominal AS nominal,
            kkd_akun_biaya AS akun,
            kkd_cc_kode AS cc, kkd_dc_nama AS dc
     FROM tklaim_kaskecil_dtl
     WHERE kkd_kkh_nomor = ? AND kkd_tipe = 'MANUAL'
     ORDER BY kkd_jur_no`,
    [klaimNomor],
  );
  for (const m of rows) {
    await assertBolehPosting([m.akun, rekKas], m.tanggal, conn);

    const [[mx]] = await conn.query(
      `SELECT IFNULL(MAX(CAST(LEFT(jur_no,2) AS UNSIGNED)),0) AS max_val
       FROM finance.tjurnal WHERE jur_otomatis=1 AND SUBSTRING(jur_no,3)=?`,
      [nomorPjt],
    );
    const urut = Number(mx.max_val) + 1;
    if (urut > 99)
      throw new Error(
        `Jurnal otomatis ${nomorPjt} melebihi 99. Kurangi baris manual atau klaim dalam satu pengajuan.`,
      );
    const noJur = String(100 + urut).slice(-2) + nomorPjt;
    const uraian = String(m.uraian || "");

    await conn.query(
      `INSERT INTO finance.tjurnal
         (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
          jur_keterangan, jur_rek_kode, jur_otomatis, date_create, user_create)
       VALUES (?, ?, 'BBK', 'P01', ?, ?, 1, NOW(), ?)`,
      [
        noJur,
        m.tanggal,
        `BBK OTOMATIS: BIAYA MANUAL KLAIM ${klaimNomor}`,
        rekKas,
        user.kode,
      ],
    );
    await conn.query(`DELETE FROM finance.tjurnalitem WHERE jurd_jur_no = ?`, [
      noJur,
    ]);
    await conn.query(
      `INSERT INTO finance.tjurnalitem
         (jurd_jur_no, jurd_rek_kode, jurd_kredit, jurd_uraian, jurd_nourut)
       VALUES (?, ?, ?, ?, 0)`,
      [noJur, rekKas, m.nominal, uraian],
    );
    await conn.query(
      `INSERT INTO finance.tjurnalitem
         (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian,
          jurd_debet, jurd_rek_kode, jurd_cc_kode, jurd_dcnama)
       VALUES (?, 'BBK', 1, ?, ?, ?, ?, ?)`,
      [noJur, uraian, m.nominal, m.akun, m.cc, m.dc],
    );
  }
};

const getAccountAll = async (search = "") => {
  const [rows] = await db.query(
    `
    SELECT rek_kode AS kode, rek_nama AS nama, rek_cabang AS cabang
    FROM finance.trekening
    WHERE rek_isaktif = 0${sqlTanpaInduk()}
      AND (rek_kode LIKE ? OR rek_nama LIKE ?)
    ORDER BY rek_kode LIMIT 500
  `,
    [`%${search}%`, `%${search}%`],
  );
  return rows;
};

// ── Load form edit ────────────────────────────────────────────────────
const getDetailForm = async (nomor) => {
  const [rows] = await db.query(
    `
    SELECT h.pth_nomor, DATE_FORMAT(h.pth_tanggal,'%Y-%m-%d') AS pth_tanggal,
      h.pth_rek_kode, h.pth_byrvoucher,
      r.rek_nama, r.rek_rekening,
      d.ptd_nourut, d.ptd_sup_kode, s.sup_nama,
      d.ptd_bank, d.ptd_rekening, d.ptd_atasnama,
      d.ptd_trs, d.ptd_nominal, d.ptd_ket,
      DATE_FORMAT(d.ptd_realisasi,'%Y-%m-%d') AS ptd_realisasi,
      d.ptd_akun, k.rek_nama AS akunnama,
      d.ptd_cc_kode, c.cc_nama,
      d.ptd_dc_nama, d.ptd_jur_no, d.ptd_batal,
      d.ptd_diajukan, d.ptd_asal_nomor, d.ptd_pgj, d.ptd_pgj_qty
    FROM finance.tpengajuan_transfer_hdr h
    INNER JOIN finance.tpengajuan_transfer_dtl d ON d.ptd_nomor = h.pth_nomor
    LEFT JOIN finance.trekening r ON r.rek_kode = h.pth_rek_kode
    LEFT JOIN tsupplier s ON s.sup_kode = d.ptd_sup_kode
    LEFT JOIN finance.trekening k ON k.rek_kode = d.ptd_akun
    LEFT JOIN finance.tcostcenter c ON c.cc_kode = d.ptd_cc_kode
    WHERE h.pth_nomor = ?
    ORDER BY d.ptd_nourut
  `,
    [nomor],
  );

  if (rows.length === 0)
    throw new Error("Nomor Pengajuan Transfer tersebut belum ada.");

  const h = rows[0];
  const detail = rows
    .filter((r) => r.sup_nama || r.ptd_nominal)
    .map((r) => ({
      nourut: r.ptd_nourut,
      kode: r.ptd_sup_kode || "",
      nama: r.sup_nama || r.ptd_atasnama || "",
      bank: r.ptd_bank || "",
      rekening: r.ptd_rekening || "",
      atasnama: r.ptd_atasnama || "",
      trs: r.ptd_trs || "",
      nominal: Number(r.ptd_nominal) || 0,
      ket: r.ptd_ket || "",
      tglRealisasi: r.ptd_realisasi || "",
      rekkode: r.ptd_akun || "",
      reknama: r.akunnama || "",
      cckode: r.ptd_cc_kode || 0,
      ccnama: r.cc_nama || "",
      dcnama: r.ptd_dc_nama || "",
      dckode: r.ptd_cc_kode || 0,
      jurnal: r.ptd_jur_no || "",
      batal: r.ptd_batal || "",
      klaim: false,
      pc: false,
      diajukan: Number(r.ptd_diajukan) !== 0,
      asalNomor: r.ptd_asal_nomor || "",
      pgj: r.ptd_pgj || "",
      pgjQty: Number(r.ptd_pgj_qty) || 0,
    }));

  // Tandai baris Klaim Kas Kecil dan isi akun tujuan untuk realisasi
  const daftarTrs = [...new Set(detail.map((d) => d.trs).filter(Boolean))];
  if (daftarTrs.length) {
    const [klaim] = await db.query(
      `SELECT kkh_nomor, kkh_rek_tujuan FROM tklaim_kaskecil_hdr
       WHERE kkh_nomor IN (?)`,
      [daftarTrs],
    );
    if (klaim.length) {
      const petaRek = new Map(
        klaim.map((k) => [k.kkh_nomor.toUpperCase(), k.kkh_rek_tujuan]),
      );
      const [rek] = await db.query(
        `SELECT rek_kode, rek_nama FROM finance.trekening WHERE rek_kode IN (?)`,
        [[...new Set(petaRek.values())]],
      );
      const namaRek = new Map(rek.map((r) => [r.rek_kode, r.rek_nama]));
      for (const d of detail) {
        const rk = petaRek.get(String(d.trs).toUpperCase());
        if (!rk) continue;
        d.klaim = true;
        if (!d.rekkode) {
          d.rekkode = rk;
          d.reknama = namaRek.get(rk) || "";
        }
      }
    }
  }

  // Tandai baris Petty Cash via bank (akun = ATM tujuan, terkunci di form)
  const trsPc = [
    ...new Set(detail.map((d) => d.trs).filter((t) => POLA_PC.test(t))),
  ];
  if (trsPc.length) {
    const petaPc = await ambilPettyCash(db, trsPc);
    const kodeAtm = [
      ...new Set([...petaPc.values()].map((p) => p.pum_rek_atm)),
    ];
    const [atmRek] = kodeAtm.length
      ? await db.query(
          `SELECT rek_kode, rek_nama FROM finance.trekening WHERE rek_kode IN (?)`,
          [kodeAtm],
        )
      : [[]];
    const namaAtm = new Map(atmRek.map((r) => [r.rek_kode, r.rek_nama]));
    for (const d of detail) {
      const pc = petaPc.get(String(d.trs).toUpperCase());
      if (!pc) continue;
      d.pc = true;
      if (!d.rekkode) {
        d.rekkode = pc.pum_rek_atm;
        d.reknama = namaAtm.get(pc.pum_rek_atm) || "";
      }
    }
  }

  return {
    nomor: h.pth_nomor,
    tanggal: h.pth_tanggal,
    rek_kode: h.pth_rek_kode,
    rek_nama: h.rek_nama || "",
    rek_rekening: h.rek_rekening || "",
    byrvoucher: h.pth_byrvoucher || "",
    detail,
  };
};

// ── Sisa pengajuan yang belum diceklis (carry-over) ───────────────────
// Baris dokumen lama yang ditunda (ptd_diajukan = 0), belum direalisasi dan
// tidak batal. Dipanggil form Tambah supaya sisa otomatis ikut ke pengajuan
// berikutnya; barisnya baru dipindah saat dokumen baru disimpan.
const getSisaCarryOver = async () => {
  const [rows] = await db.query(
    `SELECT d.ptd_nomor AS asalNomor, d.ptd_nourut AS asalNourut,
            d.ptd_sup_kode AS kode,
            COALESCE(NULLIF(s.sup_nama, ''), d.ptd_atasnama) AS nama,
            d.ptd_bank AS bank, d.ptd_rekening AS rekening,
            d.ptd_atasnama AS atasnama, d.ptd_trs AS trs,
            d.ptd_nominal AS nominal, d.ptd_ket AS ket
     FROM finance.tpengajuan_transfer_dtl d
     LEFT JOIN tsupplier s ON s.sup_kode = d.ptd_sup_kode
     WHERE d.ptd_diajukan = 0 AND d.ptd_jur_no = '' AND d.ptd_batal = ''
     ORDER BY d.ptd_nomor, d.ptd_nourut`,
  );
  if (!rows.length) return [];

  // Tandai baris Klaim Kas Kecil (nominal dikunci di form, sama seperti getDetailForm)
  const daftarTrs = [...new Set(rows.map((r) => r.trs).filter(Boolean))];
  let klaimAda = new Set();
  if (daftarTrs.length) {
    const [klaim] = await db.query(
      `SELECT kkh_nomor FROM tklaim_kaskecil_hdr WHERE kkh_nomor IN (?)`,
      [daftarTrs],
    );
    klaimAda = new Set(klaim.map((k) => k.kkh_nomor.toUpperCase()));
  }

  return rows.map((r) => ({
    nourut: 0,
    kode: r.kode || "",
    nama: r.nama || "",
    bank: r.bank || "",
    rekening: r.rekening || "",
    atasnama: r.atasnama || "",
    trs: r.trs || "",
    sumber: "",
    nominal: Number(r.nominal) || 0,
    ket: r.ket || "",
    tglRealisasi: "",
    rekkode: "",
    reknama: "",
    cckode: 0,
    ccnama: "",
    dcnama: "",
    dckode: 0,
    jurnal: "",
    batal: "",
    klaim: klaimAda.has(String(r.trs || "").toUpperCase()),
    diajukan: true,
    asalNomor: r.asalNomor,
    asalNourut: Number(r.asalNourut),
  }));
};

// ── Pengajuan Dana (F5) ───────────────────────────────────────────────
// Syarat item = syarat BBK (SQL_SYARAT_ITEM_BBK di uangMukaService). Item yang
// sudah dibayar BBK atau ditahan PJT lain disaring di getItemPengajuanDanaBbk.
const BATAS_PGJ_PJT_SEBELUM = "2999-12-31";

const getPengajuanDanaOptions = async (search = "") =>
  getItemPengajuanDanaBbk({ search, mulai: PGJ_BBK_MULAI });

// Mode baru/edit: kunci + cek item, lalu normalkan baris dari data server.
// Dipanggil SETELAH baris belum-realisasi milik PJT ini dihapus.
const validasiPengajuanDana = async (conn, detail) => {
  const baris = detail.filter((d) => d.nama && d.pgj && !d.jurnal && !d.batal);
  if (!baris.length) return;

  const sudah = new Set();
  const daftar = [];
  for (const d of baris) {
    const [nomor, nourut, ...lebih] = String(d.pgj).split("|");
    if (!nomor || !/^\d+$/.test(nourut || "") || lebih.length)
      throw new Error("Referensi Pengajuan Dana pada baris tidak valid.");
    const kunci = `${nomor}|${Number(nourut)}`;
    if (sudah.has(kunci))
      throw new Error(
        `Item ${nomor} no. ${Number(nourut)} diinput lebih dari satu kali.`,
      );
    sudah.add(kunci);
    if (String(d.trs || "").trim() !== nomor)
      throw new Error(
        `No. Transaksi baris Pengajuan Dana ${nomor} tidak boleh diubah.`,
      );
    daftar.push({ nomor, nourut: Number(nourut), kunci, baris: d });
  }

  const dataPgj = await kunciItemPengajuanDanaBbk(
    conn,
    daftar.map((x) => ({ nomor: x.nomor, nourut: x.nourut })),
    { mulai: PGJ_BBK_MULAI },
  );

  for (const x of daftar) {
    if (!(Number(x.baris.nominal) > 0))
      throw new Error(
        `Nominal item ${x.nomor} no. ${x.nourut} harus lebih dari 0.`,
      );
    // Form Pengajuan Transfer tidak punya input qty: satu baris = seluruh sisa
    // item (nominal terkunci dari F5). Qty kosong/0 dianggap seluruh sisa,
    // lalu disimpan sebagai qty nyata supaya BBK/PJT lain menghitung sisa dengan benar.
    const sisa = dataPgj.get(x.kunci)?.qtySisa || 0;
    let qty = 0;
    if (sisa > 0) {
      qty = Number(x.baris.pgjQty);
      if (!(qty > 0)) qty = sisa;
      if (qty - sisa > 0.000001)
        throw new Error(
          `Qty item ${x.nomor} no. ${x.nourut} (${qty}) melebihi sisa ${sisa}.`,
        );
    }
    x.baris.pgjQty = qty;
    x.baris.pgj = x.kunci;
  }
};

// Mode realisasi: item harus masih sah SEBELUM jurnal ditulis (tabel Finance
// tidak bisa rollback). Baris tunda dan baris yang sudah berjurnal dilewati.
const validasiPengajuanDanaRealisasi = async (conn, nomorPjt, detail) => {
  const items = [];
  for (const d of detail) {
    if (!d.nama || d.jurnal || d.batal || !d.tglRealisasi) continue;
    const [[row]] = await conn.query(
      `SELECT ptd_pgj, ptd_diajukan, ptd_pgj_qty FROM finance.tpengajuan_transfer_dtl
       WHERE ptd_nomor = ? AND ptd_nourut = ?`,
      [nomorPjt, d.nourut],
    );
    if (!row || !row.ptd_pgj || Number(row.ptd_diajukan) === 0) continue;
    const [nomor, nourut] = String(row.ptd_pgj).split("|");
    items.push({
      nomor,
      nourut: Number(nourut),
      qty: Number(row.ptd_pgj_qty) || 0,
    });
  }
  if (!items.length) return;
  const dataPgj = await kunciItemPengajuanDanaBbk(
    conn,
    items.map((i) => ({ nomor: i.nomor, nourut: i.nourut })),
    { mulai: PGJ_BBK_MULAI, pjtNomor: nomorPjt },
  );
  for (const i of items) {
    const sisa = dataPgj.get(`${i.nomor}|${i.nourut}`)?.qtySisa || 0;
    if (i.qty - sisa > 0.000001)
      throw new Error(
        `Qty item ${i.nomor} no. ${i.nourut} (${i.qty}) melebihi sisa ${sisa}.`,
      );
  }
};

// Beri penanda 'PGJ|nomor|nourut' pada baris debet jurnal BBK hasil realisasi,
// supaya Pengajuan Dana, Petty Cash, dan BBK membacanya sebagai "sudah dibayar".
const tandaiJurnalPengajuanDana = async (
  conn,
  nomorPjt,
  nourut,
  jurnalNomor,
) => {
  const [[row]] = await conn.query(
    `SELECT ptd_pgj FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_nomor = ? AND ptd_nourut = ?`,
    [nomorPjt, nourut],
  );
  if (!row || !row.ptd_pgj) return;
  await conn.query(
    `UPDATE finance.tjurnalitem SET jurd_ref = ?
     WHERE jurd_jur_no = ? AND jurd_trs = 'BBK' AND jurd_nourut = 1`,
    [`PGJ|${row.ptd_pgj}`, jurnalNomor],
  );
};

// ── Generate nomor — hardcode P01, sesuai referensi ──
const getMaxNomor = async (conn) => {
  const prefix = `P01-PJT.${new Date().getFullYear()}.`;
  const [[row]] = await (conn || db).query(
    `
    SELECT IFNULL(MAX(CAST(RIGHT(pth_nomor,5) AS UNSIGNED)),0) AS max_val
    FROM finance.tpengajuan_transfer_hdr WHERE pth_nomor LIKE ?
  `,
    [`${prefix}%`],
  );
  return `${prefix}${String(Number(row.max_val) + 1).padStart(5, "0")}`;
};

// ── Generate nomor BBK jurnal ─────────────────────────────────────────
// Delphi getjurnal: P01-BBK.YYYY.NNNNN
const getJurnalNomor = async (conn, noj) => {
  const prefix = `P01-BBK.${new Date().getFullYear()}.`;
  const [[row]] = await (conn || db).query(
    `
    SELECT IFNULL(MAX(CAST(RIGHT(jur_no,5) AS UNSIGNED)),0) AS max_val
    FROM finance.tjurnal WHERE jur_no LIKE ?
  `,
    [`${prefix}%`],
  );
  return `${prefix}${String(Number(row.max_val) + noj).padStart(5, "0")}`;
};

// ── Generate voucher nomor ────────────────────────────────────────────
const getVoucherNomor = async (tanggal, conn) => {
  const yy = new Date(tanggal).getFullYear().toString().slice(-2);
  const prefix = `BYR/BT/${yy}`;
  const [[row]] = await (conn || db).query(
    `
    SELECT IFNULL(MAX(CAST(RIGHT(nomor,5) AS UNSIGNED)),0) AS max_val
    FROM bayar_debet WHERE LEFT(nomor,9) = ?
  `,
    [prefix],
  );
  return `${prefix}${String(Number(row.max_val) + 1).padStart(5, "0")}`;
};

// ── Cek tutup buku — pola sama dengan pengajuanTransferService.js ─────
const cekIsTutupBuku = async (tanggal) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const limitDate =
    await tutupBukuService.getTanggalTutupBukuUntukTanggal(tanggal);
  limitDate.setHours(0, 0, 0, 0);

  const zCloseManual = await tutupBukuService.getManualTutupBuku("PJT");
  const tgl = new Date(tanggal);

  if (zCloseManual) {
    zCloseManual.setHours(0, 0, 0, 0);
    return tgl < zCloseManual;
  }
  return limitDate < today;
};

// ── Pindahkan baris sisa dari dokumen lama ke dokumen yang sedang disimpan ──
// Dipanggil di dalam transaksi SEBELUM validasi, supaya validator (voucher,
// PO Lain, klaim) tidak melihat baris lama sebagai "sudah dipakai". Yang
// dipakai untuk melepas link adalah data baris lama di database, bukan
// payload klien. Baris baru dibuat oleh alur simpan biasa dengan
// ptd_asal_nomor = dokumen lama.
const pindahBarisSisa = async (conn, d) => {
  const asal = String(d.asalNomor || "").trim();
  const nourut = Number(d.asalNourut);

  const [[lama]] = await conn.query(
    `SELECT ptd_trs AS trs FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_nomor = ? AND ptd_nourut = ?
       AND ptd_diajukan = 0 AND ptd_jur_no = '' AND ptd_batal = ''
     FOR UPDATE`,
    [asal, nourut],
  );
  if (!lama)
    throw new Error(
      `Sisa ${asal} (baris ${nourut}) sudah dipindah, direalisasi, atau diubah pengguna lain. Tutup form ini lalu klik Tambah lagi.`,
    );

  await lepasVoucherBaris(conn, asal, nourut);
  if (String(lama.trs || "").startsWith("POE")) {
    await conn.query(
      `DELETE FROM tpoexternal_dtl2 WHERE poed2_nomor = ? AND poed2_link = ?`,
      [lama.trs, asal],
    );
  }
  await conn.query(
    `DELETE FROM finance.tpengajuan_transfer_dtl
     WHERE ptd_nomor = ? AND ptd_nourut = ?`,
    [asal, nourut],
  );
};

// ── Simpan (mode baru/edit — bukan realisasi) ─────────────────────────
const saveData = async (payload, user) => {
  const { isEdit, isRealisasi, nomor, tanggal, rek_kode, detail } = payload;

  if (await cekIsTutupBuku(tanggal)) {
    throw new Error("Periode sudah ditutup. Tidak bisa disimpan.");
  }

  const conn = await db.getConnection();
  await conn.beginTransaction();
  let nn = 0;
  let noj = 0;

  try {
    // ════════════════════════════════════════════════════════════════════
    // MODE REALISASI
    // ════════════════════════════════════════════════════════════════════
    if (isRealisasi) {
      await validasiPengajuanDanaRealisasi(conn, nomor, detail);
      // Delphi: delete semua jurnal otomatis realisasi lama
      await conn.query(
        `DELETE FROM finance.tjurnal WHERE jur_otomatis=1 AND MID(jur_no,3,18)=?`,
        [nomor],
      );

      // Baris yang tidak diceklis tidak boleh direalisasi (dibaca dari database,
      // bukan dari payload klien)
      const [tunda] = await conn.query(
        `SELECT ptd_nourut FROM finance.tpengajuan_transfer_dtl
         WHERE ptd_nomor = ? AND ptd_diajukan = 0`,
        [nomor],
      );
      const nourutTunda = new Set(tunda.map((r) => Number(r.ptd_nourut)));

      for (const d of detail) {
        if (!d.nama) continue;
        if (nourutTunda.has(Number(d.nourut))) continue;
        // Baris Petty Cash via bank: hanya tanggal realisasi, tanpa jurnal baru
        const pc = await bacaBarisPettyCash(conn, nomor, d);
        if (pc) {
          await realisasiBarisPettyCash(conn, nomor, d, pc, user.kode);
          continue;
        }

        // Baris Klaim Kas Kecil: akun dan nominal dipaksa dari data server
        const klaimInfo = d.batal
          ? null
          : await terapkanKlaimRealisasi(conn, nomor, d, rek_kode);

        if (d.tglRealisasi)
          await assertBolehPosting([d.rekkode], d.tglRealisasi, conn);

        // Biaya baris manual klaim ATM (aman dipanggil ulang: jurnal lama sudah
        // terhapus oleh delete jur_otomatis di awal mode realisasi)
        if (klaimInfo && d.tglRealisasi)
          await postingBiayaManual(
            conn,
            nomor,
            klaimInfo.nomor,
            klaimInfo.rek,
            user,
          );

        if (d.jurnal) {
          // ── Realisasi existing → edit atau hapus ──
          if (!d.tglRealisasi) {
            // Delphi: tglRealisasi dihapus → reset realisasi + delete jurnal
            await conn.query(
              `
              UPDATE finance.tpengajuan_transfer_dtl SET
                ptd_realisasi = NULL,
                ptd_akun      = '',
                ptd_jur_no    = '',
                ptd_cc_kode   = 0,
                ptd_dc_nama   = '',
                ptd_batal     = ?
              WHERE ptd_nomor = ? AND ptd_nourut = ?
            `,
              [d.batal || "", nomor, d.nourut],
            );
            await conn.query(`DELETE FROM finance.tjurnal WHERE jur_no = ?`, [
              d.jurnal,
            ]);
            if (d.batal) await lepasVoucherBaris(conn, nomor, d.nourut);
          } else {
            // Delphi: realisasi diubah → update dtl + update jurnal BBK
            await conn.query(
              `
              UPDATE finance.tpengajuan_transfer_dtl SET
                ptd_realisasi = ?,
                ptd_ket       = ?,
                ptd_akun      = ?,
                ptd_cc_kode   = ?,
                ptd_dc_nama   = ?
              WHERE ptd_nomor = ? AND ptd_nourut = ?
            `,
              [
                d.tglRealisasi,
                d.ket || "",
                d.rekkode || "",
                d.cckode || 0,
                d.dcnama || "",
                nomor,
                d.nourut,
              ],
            );

            // Update BBK header (jur_rek_kode = rekening bank header pengajuan,
            // sama dengan saat BBK dibuat pertama kali)
            await conn.query(
              `
              UPDATE finance.tjurnal SET
                jur_tanggal    = ?,
                jur_keterangan = ?,
                jur_rek_kode   = ?
              WHERE jur_no = ?
            `,
              [d.tglRealisasi, d.ket || "", rek_kode, d.jurnal],
            );

            // Rebuild BBK detail
            await conn.query(
              `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no = ?`,
              [d.jurnal],
            );
            // Header kredit
            await conn.query(
              `
              INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_kredit, jurd_uraian, jurd_nourut)
              VALUES (?, ?, ?, ?, 0)
            `,
              [d.jurnal, rek_kode, d.nominal, d.ket || ""],
            );
            // Detail debet (dengan supplier baris PJT)
            const sup = await ambilSupplierBaris(conn, nomor, d.nourut);
            await conn.query(
              `
              INSERT INTO finance.tjurnalitem
                (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian,
                 jurd_debet, jurd_rek_kode, jurd_cc_kode, jurd_dcnama,
                 jurd_sup_kode, jurd_sup_nama, jurd_bank, jurd_rekening,
                 jurd_atasnama)
              VALUES (?, 'BBK', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
              [
                d.jurnal,
                d.ket || "",
                d.nominal,
                d.rekkode || "",
                d.cckode || 0,
                d.dcnama || "",
                sup.kode,
                sup.nama,
                sup.bank,
                sup.rekening,
                sup.atasnama,
              ],
            );

            await tandaiJurnalPengajuanDana(conn, nomor, d.nourut, d.jurnal);

            // ── FIX: regenerate BKM/BBM otomatis (kena hapus oleh delete blanket di atas) ──
            nn++;
            const [[rowMasuk]] = await conn.query(
              `SELECT IFNULL(MAX(CAST(LEFT(jur_no,2) AS UNSIGNED)),0) AS max_val
               FROM finance.tjurnal WHERE jur_otomatis=1 AND SUBSTRING(jur_no,3)=?`,
              [nomor],
            );
            const noMasuk =
              String(100 + nn + Number(rowMasuk.max_val)).slice(-2) + nomor;
            const rekPrefix = (d.rekkode || "").substring(0, 5);

            if (rekPrefix === "A-111") {
              await conn.query(
                `
                INSERT INTO finance.tjurnal
                  (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
                  jur_keterangan, jur_rek_kode, jur_otomatis, date_create, user_create)
                VALUES (?, ?, 'BKM', 'P01',
                  'BKM OTOMATIS: REALISASI PENGAJUAN TRANSFER',
                  ?, 1, NOW(), ?)
              `,
                [noMasuk, d.tglRealisasi, d.rekkode, user.kode],
              );
              await conn.query(
                `
                INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian, jurd_nourut)
                VALUES (?, ?, ?, ?, 0)
              `,
                [noMasuk, d.rekkode, d.nominal, d.ket || ""],
              );
              await conn.query(
                `
                INSERT INTO finance.tjurnalitem
                  (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian,
                   jurd_kredit, jurd_rek_kode)
                VALUES (?, 'BKM', 1, 'REALISASI TRANSFER', ?, ?)
              `,
                [noMasuk, d.nominal, rek_kode],
              );
            } else if (
              rekPrefix === "A-112" ||
              (d.rekkode || "").startsWith("B-211")
            ) {
              await conn.query(
                `
                INSERT INTO finance.tjurnal
                  (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
                  jur_keterangan, jur_rek_kode, jur_otomatis, date_create, user_create)
                VALUES (?, ?, 'BBM', 'P01',
                  'BBM OTOMATIS: REALISASI PENGAJUAN TRANSFER',
                  ?, 1, NOW(), ?)
              `,
                [noMasuk, d.tglRealisasi, d.rekkode, user.kode],
              );
              await conn.query(
                `
                INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian, jurd_nourut)
                VALUES (?, ?, ?, ?, 0)
              `,
                [noMasuk, d.rekkode, d.nominal, d.ket || ""],
              );
              await conn.query(
                `
                  INSERT INTO finance.tjurnalitem
                    (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian,
                    jurd_kredit, jurd_rek_kode)
                  VALUES (?, 'BBM', 1, 'REALISASI TRANSFER', ?, ?)
                `,
                [noMasuk, d.nominal, rek_kode],
              );
            }
          }
        } else {
          // ── Realisasi baru ──
          await selaraskanBatal(conn, nomor, d, user.kode);
          if (d.tglRealisasi) {
            noj++;
            const jurnalNomor = await getJurnalNomor(conn, noj);

            // Update dtl — set realisasi & nomor jurnal
            await conn.query(
              `
              UPDATE finance.tpengajuan_transfer_dtl SET
                ptd_realisasi = ?,
                ptd_ket       = ?,
                ptd_akun      = ?,
                ptd_jur_no    = ?,
                ptd_cc_kode   = ?,
                ptd_dc_nama   = ?
              WHERE ptd_nomor = ? AND ptd_nourut = ?
            `,
              [
                d.tglRealisasi,
                d.ket || "",
                d.rekkode || "",
                jurnalNomor,
                d.cckode || 0,
                d.dcnama || "",
                nomor,
                d.nourut,
              ],
            );

            // Insert jurnal BBK
            await conn.query(
              `
              INSERT INTO finance.tjurnal
                (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
                 jur_penerima, jur_keterangan, jur_rek_kode,
                 date_create, user_create)
              VALUES (?, ?, 'BBK', 'P01', '',
                CONCAT('BBK OTOMATIS : ', ?), ?, NOW(), ?)
            `,
              [jurnalNomor, d.tglRealisasi, nomor, rek_kode, user.kode],
            );

            // BBK tjurnalitem
            await conn.query(
              `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no = ?`,
              [jurnalNomor],
            );
            // Header kredit
            await conn.query(
              `
              INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_kredit, jurd_uraian, jurd_nourut)
              VALUES (?, ?, ?, ?, 0)
            `,
              [jurnalNomor, rek_kode, d.nominal, d.ket || ""],
            );
            // Detail debet (dengan supplier baris PJT)
            const supBaru = await ambilSupplierBaris(conn, nomor, d.nourut);
            await conn.query(
              `
              INSERT INTO finance.tjurnalitem
                (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian,
                 jurd_debet, jurd_rek_kode, jurd_cc_kode, jurd_dcnama,
                 jurd_sup_kode, jurd_sup_nama, jurd_bank, jurd_rekening,
                 jurd_atasnama)
              VALUES (?, 'BBK', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
              [
                jurnalNomor,
                d.ket || "",
                d.nominal,
                d.rekkode || "",
                d.cckode || 0,
                d.dcnama || "",
                supBaru.kode,
                supBaru.nama,
                supBaru.bank,
                supBaru.rekening,
                supBaru.atasnama,
              ],
            );

            await tandaiJurnalPengajuanDana(conn, nomor, d.nourut, jurnalNomor);

            // ── BKM/BBM otomatis berdasarkan account ──
            // Delphi: getnomasuk pakai jur_no = cno (bukan MID)
            nn++;
            const [[rowMasuk]] = await conn.query(
              `SELECT IFNULL(MAX(CAST(LEFT(jur_no,2) AS UNSIGNED)),0) AS max_val
               FROM finance.tjurnal WHERE jur_otomatis=1 AND SUBSTRING(jur_no,3)=?`,
              [nomor],
            );
            const noMasuk =
              String(100 + nn + Number(rowMasuk.max_val)).slice(-2) + nomor;

            const rekPrefix = (d.rekkode || "").substring(0, 5);

            if (rekPrefix === "A-111") {
              // Delphi simpanbkm
              await conn.query(
                `
                INSERT INTO finance.tjurnal
                  (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
                   jur_keterangan, jur_rek_kode, jur_otomatis, date_create, user_create)
                VALUES (?, ?, 'BKM', 'P01',
                  'BKM OTOMATIS: REALISASI PENGAJUAN TRANSFER',
                  ?, 1, NOW(), ?)
              `,
                [noMasuk, d.tglRealisasi, d.rekkode, user.kode],
              );
              await conn.query(
                `
                INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian, jurd_nourut)
                VALUES (?, ?, ?, ?, 0)
              `,
                [noMasuk, d.rekkode, d.nominal, d.ket || ""],
              );
              await conn.query(
                `
                INSERT INTO finance.tjurnalitem
                  (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian,
                   jurd_kredit, jurd_rek_kode)
                VALUES (?, 'BKM', 1, 'REALISASI TRANSFER', ?, ?)
              `,
                [noMasuk, d.nominal, rek_kode],
              );
            } else if (
              rekPrefix === "A-112" ||
              (d.rekkode || "").startsWith("B-211")
            ) {
              // Delphi simpanbbm
              await conn.query(
                `
                INSERT INTO finance.tjurnal
                  (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
                   jur_keterangan, jur_rek_kode, jur_otomatis, date_create, user_create)
                VALUES (?, ?, 'BBM', 'P01',
                  'BBM OTOMATIS: REALISASI PENGAJUAN TRANSFER',
                  ?, 1, NOW(), ?)
              `,
                [noMasuk, d.tglRealisasi, d.rekkode, user.kode],
              );
              await conn.query(
                `
                INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian, jurd_nourut)
                VALUES (?, ?, ?, ?, 0)
              `,
                [noMasuk, d.rekkode, d.nominal, d.ket || ""],
              );
              await conn.query(
                `
                INSERT INTO finance.tjurnalitem
                  (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian,
                   jurd_kredit, jurd_rek_kode)
                VALUES (?, 'BBM', 1, 'REALISASI TRANSFER', ?, ?)
              `,
                [noMasuk, d.nominal, rek_kode],
              );
            }
          }
        }
      }

      await conn.commit();
      return { nomor };
    }

    // ════════════════════════════════════════════════════════════════════
    // MODE BARU / EDIT
    // ════════════════════════════════════════════════════════════════════
    let actualNomor = nomor;

    if (!detail.some((d) => d.nama && d.diajukan !== false)) {
      throw new Error("Minimal satu baris harus diceklis untuk diajukan.");
    }

    // Sebelum header/detail disentuh: tabel finance MyISAM, tidak bisa rollback
    await validasiPckSudahDirekap(conn, detail, nomor);

    if (isEdit) {
      await conn.query(
        `
        UPDATE finance.tpengajuan_transfer_hdr SET
          pth_tanggal   = ?,
          pth_rek_kode  = ?,
          date_modified = NOW(),
          user_modified = ?
        WHERE pth_nomor = ?
      `,
        [tanggal, rek_kode, user.kode, nomor],
      );
    } else {
      actualNomor = await getMaxNomor(conn);
      await conn.query(
        `
        INSERT INTO finance.tpengajuan_transfer_hdr
          (pth_nomor, pth_tanggal, pth_rek_kode, date_create, user_create)
        VALUES (?, ?, ?, NOW(), ?)
      `,
        [actualNomor, tanggal, rek_kode, user.kode],
      );
    }

    // Delphi: delete detail yang belum realisasi
    await conn.query(
      `
      DELETE FROM finance.tpengajuan_transfer_dtl
      WHERE ptd_jur_no = '' AND ptd_nomor = ?
    `,
      [actualNomor],
    );

    // Sisa dokumen lama (carry-over) dipindah ke dokumen ini
    for (const d of detail) {
      if (
        d.nama &&
        !d.jurnal &&
        d.asalNomor &&
        Number(d.asalNourut) > 0 &&
        d.asalNomor !== actualNomor
      ) {
        await pindahBarisSisa(conn, d);
      }
    }

    await validasiPoLain(conn, detail);
    await validasiKlaimKasKecil(conn, detail, rek_kode, actualNomor);
    await validasiPettyCashBank(conn, detail, actualNomor);
    await validasiPengajuanDana(conn, detail);
    // await assertSupplierKlaimHanyaLewatKlaim(conn, detail, tanggal);
    await validasiVoucher(conn, detail, actualNomor);

    // Delphi: delete link voucher & po external lama
    await conn.query(`DELETE FROM tpoexternal_dtl2 WHERE poed2_link = ?`, [
      actualNomor,
    ]);
    // Link voucher baris yang sudah direalisasi (masih ada di dtl setelah
    // delete di atas) dipertahankan, kalau tidak voucher itu bisa dibayar lagi.
    const [vouRealisasi] = await conn.query(
      `SELECT ptd_trs FROM finance.tpengajuan_transfer_dtl
       WHERE ptd_nomor = ? AND ptd_jur_no <> '' AND ptd_batal = ''
         AND ptd_trs LIKE 'VOU%'`,
      [actualNomor],
    );
    await conn.query(
      `DELETE FROM bayar_debet_detail
       WHERE vou_link = ?${vouRealisasi.length ? " AND vou_nomor NOT IN (?)" : ""}`,
      vouRealisasi.length
        ? [actualNomor, vouRealisasi.map((r) => r.ptd_trs)]
        : [actualNomor],
    );

    // Get nourut existing
    const [[maxNourut]] = await conn.query(
      `
      SELECT IFNULL(MAX(ptd_nourut), 0) AS max_val
      FROM finance.tpengajuan_transfer_dtl WHERE ptd_nomor = ?
    `,
      [actualNomor],
    );
    let nourut = Number(maxNourut.max_val);

    // Delphi: xRpVou — total nominal VOU
    let xRpVou = 0;
    for (const d of detail) {
      if (d.nama && d.trs && d.trs.startsWith("VOU") && !d.batal) {
        xRpVou += Number(d.nominal) || 0;
      }
    }

    let vouNomor = "";
    let vouInserted = false;

    for (const d of detail) {
      if (!d.nama) continue;
      if (d.jurnal) continue; // sudah realisasi → skip

      nourut++;
      await conn.query(
        `
        INSERT INTO finance.tpengajuan_transfer_dtl
          (ptd_nomor, ptd_nourut, ptd_sup_kode, ptd_bank,
           ptd_rekening, ptd_atasnama, ptd_trs,
           ptd_nominal, ptd_ket, ptd_batal,
           ptd_diajukan, ptd_asal_nomor, ptd_pgj, ptd_pgj_qty)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          actualNomor,
          nourut,
          d.kode || "",
          d.bank || "",
          d.rekening || "",
          d.atasnama || "",
          d.trs || "",
          Number(d.nominal) || 0,
          d.ket || "",
          d.batal || "",
          d.batal ? 1 : d.diajukan === false ? 0 : 1,
          String(d.asalNomor || "").slice(0, 20),
          String(d.pgj || "").slice(0, 40),
          d.pgj ? Number(d.pgjQty) || 0 : 0,
        ],
      );

      // Delphi: link voucher (trs prefix VOU)
      if ((d.trs || "").startsWith("VOU") && !d.batal) {
        if (!vouInserted) {
          vouNomor =
            payload.byrvoucher || (await getVoucherNomor(tanggal, conn));
          await conn.query(
            `
            UPDATE finance.tpengajuan_transfer_hdr SET pth_byrvoucher = ?
            WHERE pth_nomor = ?
          `,
            [vouNomor, actualNomor],
          );
          await conn.query(
            `
            INSERT INTO bayar_debet
              (nomor, kode, account, tanggal, tanggal_tempo, total, kodeuser)
            VALUES (?, 'BT', ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE total = ?
          `,
            [vouNomor, rek_kode, tanggal, tanggal, xRpVou, user.kode, xRpVou],
          );
          vouInserted = true;
        }
        await conn.query(
          `
          INSERT INTO bayar_debet_detail
            (nomor, vou_nomor, vou_link, nilai)
          VALUES (?, ?, ?, ?)
        `,
          [vouNomor, d.trs, actualNomor, Number(d.nominal) || 0],
        );
      }

      // Delphi: link PO External (trs prefix POE)
      if ((d.trs || "").startsWith("POE")) {
        await conn.query(
          `
          INSERT INTO tpoexternal_dtl2
            (poed2_nomor, poed2_tanggal, poed2_nominal, poed2_akun, poed2_link)
          VALUES (?, ?, ?, ?, ?)
        `,
          [d.trs, tanggal, Number(d.nominal) || 0, rek_kode, actualNomor],
        );
      }
    }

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
  const [[h]] = await db.query(
    `
    SELECT h.pth_nomor AS nomor,
      DATE_FORMAT(h.pth_tanggal,'%Y-%m-%d') AS tanggal,
      DATE_FORMAT(h.pth_tanggal,'%d %b %Y') AS tanggal_fmt,
      h.pth_rek_kode AS account,
      r.rek_rekening AS noRekAsal,
      r.rek_nama AS namaRekening,
      h.user_create
    FROM finance.tpengajuan_transfer_hdr h
    LEFT JOIN finance.trekening r ON r.rek_kode = h.pth_rek_kode
    WHERE h.pth_nomor = ?
  `,
    [nomor],
  );
  if (!h) throw new Error("Data tidak ditemukan.");

  const [detail] = await db.query(
    `
    SELECT COALESCE(NULLIF(s.sup_nama, ''), d.ptd_atasnama) AS namaSupplier,
      d.ptd_sup_kode AS kodeSup,
      d.ptd_bank AS bank,
      d.ptd_atasnama AS atasNama,
      d.ptd_rekening AS rekening,
      d.ptd_nominal AS nominal,
      d.ptd_ket AS keterangan,
      d.ptd_trs AS noTransaksi,
      d.ptd_pgj AS pgj,
      DATE_FORMAT(d.ptd_realisasi,'%d %b %Y') AS tglRealisasi
    FROM finance.tpengajuan_transfer_dtl d
    LEFT JOIN tsupplier s ON s.sup_kode = d.ptd_sup_kode
    WHERE d.ptd_nomor = ? AND d.ptd_batal = '' AND d.ptd_diajukan = 1
    ORDER BY d.ptd_nourut
  `,
    [nomor],
  );

  const total = detail.reduce((s, d) => s + Number(d.nominal), 0);
  return { ...h, detail, total };
};

module.exports = {
  getAccountOptions,
  getAccountAll,
  getSupplierOptions,
  getSupplierDetail,
  getRekapVoucherOptions,
  getRekapPanggilOptions,
  getRekapPanggilRows,
  SQL_NOMINAL_VOUCHER,
  sqlNominalVoucher,
  getVoucherNomor,
  getVoucherOptions,
  getPoExternalOptions,
  getPettyCashOptions,
  getBkkOptions,
  getPoLainOptions,
  getKlaimKasKecilOptions,
  getPettyCashBankOptions,
  getPengajuanDanaOptions,
  ambilSupplierKlaim,
  pastikanNominalBkk,
  postingBiayaManual,
  getDetailForm,
  getSisaCarryOver,
  saveData,
  getPrintData,
};
