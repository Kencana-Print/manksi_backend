const db = require("../../config/database");
const { ensurePermintaanDana } = require("./pengajuanUangMukaService");
const {
  assertBolehPosting,
  sqlTanpaInduk,
  hitungSaldoAkun,
} = require("../postingGuardService");
const {
  assertBkkBelumDiklaim,
  assertTidakKeKasKlaim,
} = require("../piutang/klaimKasKecilGuardService");
const supplierService = require("../master/supplierService");

// ATM milik pembuat dana belanja + ATM tim untuk laci tertentu.
const getAtmSumber = async (conn, userKode, laciKode) => {
  const { getAtmMilikUser } = require("./uangMukaRealisasiService");
  const { ATM_TIM_PER_LACI } = require("./pengajuanUangMukaService");
  const milik = await getAtmMilikUser(conn, userKode);
  const tambahan = (ATM_TIM_PER_LACI[laciKode] || []).filter(
    (k) => !milik.some((a) => a.kode === k),
  );
  if (!tambahan.length) return milik;
  const [rows] = await conn.query(
    `SELECT rek_kode AS kode, rek_nama AS nama
     FROM finance.trekening
     WHERE rek_kode IN (?) AND rek_isaktif = 0
     ORDER BY rek_kode`,
    [tambahan],
  );
  return [...milik, ...rows];
};

const TANGGAL_MULAI_SISA = "2026-10-22";
const AMBANG_SISA = 100;
const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });
const fmtRp = (n) => Number(n || 0).toLocaleString("id-ID");
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
// Sumber per baris tersimpan sebagai kode ATM + nominal ATM; kosong = kas laci penuh.
// Data lama: sumber ATM tanpa nominal ATM = seluruh baris dari ATM itu; kode laci = kas.
const bacaSumber = (kode, nominalAtm, total, laci) => {
  const k = String(kode || "");
  if (!k || k === laci) return { sumber: "", nominal_atm: 0 };
  const atm = Number(nominalAtm) || 0;
  return { sumber: k, nominal_atm: atm > 0 ? atm : r2(total) };
};

// Bon dengan date_create >= tanggal ini: item permintaan pembelian (MB...) wajib
// punya BPB non bahan dari Gudang, dan stok TIDAK lagi ditulis ke
// tmasterstok_finance. Bon sebelum tanggal ini berjalan seperti dulu.
const TANGGAL_MULAI_BPB = "2026-11-18"; // ← GANTI sesuai tanggal go-live
const PREFIX_MB = ["MBA", "MBO", "MBS", "MBK"];
const adalahMB = (s) => PREFIX_MB.includes(String(s || "").substring(0, 3));

// Nomor permintaan pembelian yang terkait satu baris detail:
// ga=2 dari tkasbonitem (d.mb), ga=0 dari tkasbonitem2 (d.pjh berawalan MB*).
const mbDariDetail = (d) =>
  d.ga === 2 ? d.mb || "" : d.ga === 0 && adalahMB(d.pjh) ? d.pjh : "";

// Dipanggil SEBELUM transaksi: tabel MyISAM tidak ikut rollback.
const validasiBpbNonBahan = async (detail) => {
  for (const d of detail) {
    if (!d.uraian || !d.verified || Number(d.qty) === 0) continue;
    const mb = mbDariDetail(d);
    if (!mb) continue;

    if (!d.bpb)
      throw badRequest(
        `"${d.uraian}": nomor BPB non bahan untuk ${mb} wajib diisi. Minta Gudang menyimpan BPB-nya terlebih dahulu.`,
      );
    const [[ada]] = await db.query(
      `SELECT 1 AS ok
       FROM tgarmenbpb_hdr h
       INNER JOIN tgarmenbpb_dtl x ON x.bpbd_nomor = h.bpb_nomor
       WHERE h.bpb_nomor = ? AND h.bpb_mb_nomor = ? AND x.bpbd_brg_kode = ?
       LIMIT 1`,
      [d.bpb, mb, d.kdbrg || ""],
    );
    if (!ada)
      throw badRequest(
        `"${d.uraian}": BPB ${d.bpb} tidak ditemukan atau bukan milik ${mb} / barang ${d.kdbrg || "-"}.`,
      );
  }
};

// Perilaku lama (bon sebelum TANGGAL_MULAI_BPB): stok Finance dicatat manual,
// aturan sama dengan trigger lama (MB, qty<>0, verified=1).
const catatStokFinanceLama = async (conn, d, v, nomor, bonDb, cabang) => {
  const mb = mbDariDetail(d);
  if (!mb || !d.kdbrg) return;
  await conn.query(
    `DELETE FROM finance.tmasterstok_finance
     WHERE mst_noreferensi=? AND mst_mb_nomor=? AND mst_brg_kode=?`,
    [nomor, mb, d.kdbrg],
  );
  if (v && Number(d.qty) !== 0) {
    const mstCab = cabang === "P01" ? "HO-" : cabang;
    await conn.query(
      `INSERT INTO finance.tmasterstok_finance
         (mst_jenis, mst_noreferensi, mst_mb_nomor, mst_brg_kode,
          mst_tanggal, mst_stok_in, mst_harga, mst_cab)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        d.jenis_item || "",
        nomor,
        mb,
        d.kdbrg,
        bonDb.bon_tanggal,
        d.qty,
        d.harga,
        mstCab,
      ],
    );
  }
};

// Auto-lock 3 hari kerja dinonaktifkan sementara (27 Nov 2026).
// Ubah ke true untuk mengaktifkan lagi.
const BATAS_PENYELESAIAN_AKTIF = false;

// ── Batas waktu Penyelesaian: maks 3 hari kerja sejak bon dibuat ──
// Hanya berlaku untuk bon yang date_create-nya >= TANGGAL_MULAI_BATAS.
const TANGGAL_MULAI_BATAS = "2026-10-22";
const MAKS_HARI_KERJA = 3;
const HARI_NON_KERJA = [0, 6]; // 0 = Minggu, 6 = Sabtu

// Jumlah hari kerja SETELAH `dari` sampai `sampai` (inklusif), format YYYY-MM-DD
const hitungHariKerja = (dari, sampai) => {
  const d = new Date(`${dari}T00:00:00Z`);
  const akhir = new Date(`${sampai}T00:00:00Z`);
  let n = 0;
  d.setUTCDate(d.getUTCDate() + 1);
  while (d <= akhir) {
    if (!HARI_NON_KERJA.includes(d.getUTCDay())) n++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
};

const cekBatasPenyelesaian = async (nomorBon) => {
  if (!BATAS_PENYELESAIAN_AKTIF) return;
  const [[row]] = await db.query(
    `SELECT k.bon_selesai,
            DATE_FORMAT(k.date_create, '%Y-%m-%d') AS tgl_buat,
            DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS hari_ini,
            h.pum_nomor
     FROM finance.tkasbon k
     LEFT JOIN tpengajuan_uang_muka_hdr h ON h.pum_bon_nomor = k.bon_nomor
     WHERE k.bon_nomor = ?`,
    [nomorBon],
  );
  if (!row) throw new Error("Nomor kasbon tidak ditemukan.");

  // Edit bon yang sudah selesai, kasbon lama tanpa PUM, dan bon sebelum
  // tanggal mulai tidak dikenai batas.
  if (Number(row.bon_selesai) !== 0) return;
  if (!row.pum_nomor) return;
  if (!row.tgl_buat || row.tgl_buat < TANGGAL_MULAI_BATAS) return;

  const hari = hitungHariKerja(row.tgl_buat, row.hari_ini);
  if (hari > MAKS_HARI_KERJA) {
    const [y, m, d] = row.tgl_buat.split("-");
    const err = new Error(
      `Penyelesaian melewati batas ${MAKS_HARI_KERJA} hari kerja sejak bon ${nomorBon} dibuat (${d}-${m}-${y}). Sudah ${hari} hari kerja.`,
    );
    err.status = 400;
    throw err;
  }
};

// ── Load form penyelesaian — by nomor BON (kasbon), sama seperti alur lama ──
const getFormData = async (nomor) => {
  const [[bon]] = await db.query(
    `
      SELECT k.bon_nomor, k.bon_selesai, k.bon_jenis, k.bon_tanggal,
        k.bon_pjh_nomor, k.bon_jur_no, k.bon_jur_no_atm, k.bon_rek_kode,
        k.bon_nota, k.bon_nominal, k.bon_penerima,
        k.bon_keterangan,
        k.bon_cabang, k.bon_byrvoucher,
        k.bon_sisa_rek_kode, k.bon_sisa_nominal, k.bon_sisa_jur_no,
        k.bon_transfer_jur_no, k.bon_transfer_asal,
        DATE_FORMAT(k.date_create,'%Y-%m-%d') AS tgl_buat,
        r.rek_nama,
        DATE_FORMAT(k.bon_tanggal,'%Y-%m-%d') AS bon_tanggal_fmt,
        DATE_FORMAT(t.jur_tanggal, '%Y-%m-%d') AS jur_tanggal_fmt,
        h.pum_user_create AS pum_user_create,
        h.pum_user_realisasi AS pum_user_realisasi,
        h.pum_jenis AS pum_jenis
      FROM finance.tkasbon k
      LEFT JOIN finance.tjurnal t ON t.jur_no = k.bon_jur_no
      LEFT JOIN finance.trekening r ON r.rek_kode = k.bon_rek_kode
      LEFT JOIN tpengajuan_uang_muka_hdr h ON h.pum_bon_nomor = k.bon_nomor
      WHERE k.bon_nomor = ?
    `,
    [nomor],
  );

  if (!bon) throw new Error("Nomor kasbon tidak ditemukan.");

  const isEdit = Number(bon.bon_selesai) !== 0;
  const nomerator = Number(bon.bon_jenis) === 0 ? "BKK" : "BBK";
  const today = new Date().toISOString().slice(0, 10);
  const tglBkk = bon.jur_tanggal_fmt || today;

  // ── Detail non-GA dari tkasbonitem (diisi otomatis dari sumber
  // PERMINTAAN_PEMBELIAN saat Realisasi, atau ditambah manual di sini) ──
  const [itemRows] = await db.query(
    `
    SELECT k.*,
      r.rek_nama,
      c.cc_nama,
      k.bond_nourut AS no,
      k.bond_nama   AS uraian,
      k.bond_spesifikasi AS spesifikasi,
      k.bond_satuan AS satuan,
      k.bond_sup_kode AS kdsup,
      k.bond_sup_nama AS supplier,
      k.bond_bank AS bank,
      k.bond_rekening AS rekening,
      k.bond_atasnama AS atasnama,
      k.bond_rek_kode  AS rekkode,
      k.bond_cc_kode   AS cckode,
      k.bond_dcnama    AS dcnama,
      k.bond_verified  AS verified_raw,
      k.bond_qty_realisasi,
      k.bond_nominal_realisasi,
      IF(k.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN', mb.mb_jenis, NULL) AS mb_jenis_item,
      IF(k.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN', mb.mb_cab, NULL) AS mb_cab_item,
      IF(k.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN', mbd.mbd_brg_kode, NULL) AS mb_kdbrg,
      mbd.mbd_cc_kode AS mb_cc_kode,
      mbd.mbd_dcnama AS mb_dcnama,
      mcc.cc_nama AS mb_cc_nama
    FROM finance.tkasbonitem k
    LEFT JOIN finance.trekening r ON r.rek_kode = k.bond_rek_kode
    LEFT JOIN finance.tcostcenter c ON c.cc_kode = k.bond_cc_kode
    LEFT JOIN tgarmenmintabeli_hdr mb
      ON k.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN' AND mb.mb_nomor = k.bond_ref_nomor
    LEFT JOIN tgarmenmintabeli_dtl mbd
      ON k.bond_ref_tipe = 'PERMINTAAN_PEMBELIAN' AND mbd.mbd_nomor = k.bond_ref_nomor
      AND mbd.mbd_nourut = k.bond_ref_nourut
    LEFT JOIN finance.tcostcenter mcc ON mcc.cc_kode = mbd.mbd_cc_kode
    WHERE k.bond_nomor = ?
    ORDER BY k.bond_nourut
  `,
    [nomor],
  );

  const detailNonGA = itemRows.map((r) => {
    const qtyMinta = Number(r.bond_qty);
    const qtyBeli =
      isEdit && Number(r.verified_raw) !== 0
        ? Number(r.bond_qty_realisasi)
        : Number(r.bond_qty_realisasi) || 0;
    const harga =
      isEdit && Number(r.verified_raw) !== 0
        ? Number(r.bond_nominal_realisasi)
        : Number(r.bond_nominal);
    return {
      no: r.no,
      pjh: r.bond_ref_nomor || "",
      item_nourut: r.bond_ref_nourut,
      pmt: "",
      uraian: r.uraian,
      spesifikasi: r.spesifikasi || "",
      satuan: r.satuan || "",
      qty_minta: qtyMinta,
      qty: qtyBeli,
      harga,
      total: qtyBeli * harga,
      verified: isEdit ? Number(r.verified_raw) !== 0 : true,
      guna: "",
      ga: 2,
      rekkode: r.rekkode || "",
      reknama: r.rek_nama || "",
      // CC milik kasbon yang berlaku; bila kosong, ambil dari permintaan barang.
      // Detail CC mengikuti sumber yang sama dengan CC-nya.
      cckode: r.cckode || r.mb_cc_kode || 0,
      ccnama: r.cckode ? r.cc_nama || "" : r.mb_cc_nama || "",
      dcnama: r.cckode ? r.dcnama || "" : r.mb_dcnama || "",
      kdsup: r.kdsup || "",
      supplier: r.supplier || "",
      bank: r.bank || "",
      rekening: r.rekening || "",
      atasnama: r.atasnama || "",
      gabrg: 0,
      edit: isEdit ? 1 : 0,
      pjh_link: "",
      kdbrg: r.mb_kdbrg || "",
      mb: r.bond_ref_tipe === "PERMINTAAN_PEMBELIAN" ? r.bond_ref_nomor : "",
      jenis_item: r.mb_jenis_item || "",
      cab_item: r.mb_cab_item || "",
      bpb: r.bond_bpb_nomor || "",
      ...bacaSumber(
        r.bond_sumber_rek_kode,
        r.bond_atm_nominal,
        qtyBeli * harga,
        bon.bon_rek_kode,
      ),
    };
  });

  // ── Detail GA dari ga2.tpermintaan_dtl (diisi otomatis oleh
  // saveRealisasi PUM, atau via F1 manual di sini) ──
  const [gaRows] = await db.query(
    `
    SELECT
      h.pmt_pjh_nomor, h.pmt_nomor, h.pmt_buyed,
      h.pmt_status_finance,
      DATE_FORMAT(j.pjh_tanggal,'%Y-%m-%d') AS pjh_tanggal,
      DATE_FORMAT(h.pmt_tanggal,'%Y-%m-%d') AS pmt_tanggal,
      j.pjh_jenis_permintaan, j.pjh_nonga,
      j.pjh_nik, p.nama, p.bagian, p.lokasi,
      d.pmd_nourut, d.pmd_nama, d.pmd_spesifikasi,
      d.pmd_qty_riil, d.pmd_satuan,
      d.pmd_qty_buyed, d.pmd_nilai, d.pmd_nilai_buyed,
      d.pmd_dana_approved, d.pmd_tanggal_reject,
      d.pmd_bon, d.pmd_kegunaan, d.pmd_verified_buyed,
      d.pmd_nilai_terpakai, d.pmd_tanggal_approved,
      d.pmd_tanggal_buyed, d.pmd_rek_kode, d.pmd_status_finance,
      d.pmd_sumber_rek_kode, d.pmd_atm_nominal,
      r.rek_nama, d.pmd_cc_kode, c.cc_nama, d.pmd_dcnama,
      j.pjh_cc_kode, j.pjh_cc_dcnama, pcc.cc_nama AS pjh_cc_nama
    FROM finance.tkasbon k
    INNER JOIN ga2.tpermintaan_dtl d ON d.pmd_bon = k.bon_nomor
    INNER JOIN ga2.tpermintaan_hdr h ON h.pmt_nomor = d.pmd_pmt_nomor
    INNER JOIN ga2.tpengajuan2_hdr j ON j.pjh_nomor = h.pmt_pjh_nomor
    INNER JOIN ga2.peminta p ON p.nik = j.pjh_nik
    LEFT JOIN finance.trekening r ON r.rek_kode = d.pmd_rek_kode
    LEFT JOIN finance.tcostcenter c ON c.cc_kode = d.pmd_cc_kode
    LEFT JOIN finance.tcostcenter pcc ON pcc.cc_kode = j.pjh_cc_kode
    WHERE h.pmt_approval = 1 AND d.pmd_tanggal_approved IS NOT NULL
      AND k.bon_nomor = ?
    ORDER BY d.pmd_nourut
  `,
    [nomor],
  );

  let infoPermintaan = null;
  if (gaRows.length > 0 && bon.bon_pjh_nomor) {
    const g = gaRows[0];
    infoPermintaan = {
      pjh_nomor: g.pmt_pjh_nomor,
      pjh_tanggal: g.pjh_tanggal,
      pmt_nomor: g.pmt_nomor,
      pmt_tanggal: g.pmt_tanggal,
      jenis_permintaan: g.pjh_jenis_permintaan,
      pjh_nik: g.pjh_nik,
      nama: g.nama,
      bagian: g.bagian,
      lokasi: g.lokasi,
    };
  }

  const detailGA = gaRows
    .filter((r) => r.pmd_nama)
    .map((r) => {
      const isGabrg =
        r.pjh_jenis_permintaan?.toUpperCase() === "PERMINTAAN BARANG" &&
        Number(r.pjh_nonga) === 0;
      // Delphi: jika flagedit dan pmd_verified_buyed<>0 → pakai buyed, else pakai approved/nilai
      let qty, harga;
      if (isEdit && Number(r.pmd_verified_buyed) !== 0) {
        qty = Number(r.pmd_qty_buyed);
        harga = Number(r.pmd_nilai_buyed);
      } else if (
        Number(r.pmd_dana_approved) === 0 &&
        Number(r.pmd_verified_buyed) === 0
      ) {
        // Item dari Pengajuan Dana yang direalisasi lewat baris KASBON
        // umum (belum pernah diproses Purchasing di Penyelesaian) —
        // biarkan 0, Purchasing wajib input Qty & Nominal aktual
        // sendiri, bukan mewarisi nilai dari pengajuan awal.
        qty = 0;
        harga = 0;
      } else {
        qty = Number(r.pmd_qty_riil);
        harga =
          Number(r.pmd_dana_approved) !== 0
            ? Number(r.pmd_dana_approved)
            : Number(r.pmd_nilai);
      }

      return {
        no: r.pmd_nourut,
        pjh: r.pmt_pjh_nomor || "",
        pmt: r.pmt_nomor,
        uraian: r.pmd_nama,
        spesifikasi: r.pmd_spesifikasi || "",
        satuan: r.pmd_satuan || "",
        qty_minta: Number(r.pmd_qty_riil),
        qty,
        harga,
        total: qty * harga,
        verified: isEdit ? Number(r.pmd_verified_buyed) !== 0 : true,
        guna: r.pmd_kegunaan || "",
        ga: 1,
        rekkode: r.pmd_rek_kode || "",
        reknama: r.rek_nama || "",
        cckode: r.pmd_cc_kode || r.pjh_cc_kode || 0,
        ccnama: r.cc_nama || r.pjh_cc_nama || "",
        dcnama: r.pmd_dcnama || r.pjh_cc_dcnama || "",
        statusFinance: r.pmt_status_finance || "",
        kdsup: "",
        supplier: "",
        bank: "",
        rekening: "",
        atasnama: "",
        gabrg: isGabrg ? 1 : 0,
        edit: isEdit ? 1 : 0,
        pjh_link: "",
        kdbrg: "",
        mb: "",
        jenis_item: "",
        cab_item: "",
        bpb: "",
        ...bacaSumber(
          r.pmd_sumber_rek_kode,
          r.pmd_atm_nominal,
          qty * harga,
          bon.bon_rek_kode,
        ),
      };
    });

  // ── Detail tkasbonitem2 (item baru non-GA/POE/voucher) ──
  const [item2Rows] = await db.query(
    `
    SELECT k.*,
      r.rek_nama, c.cc_nama,
      IF(k.bond2_link='','',
        IFNULL(m.mb_jenis, v.iv_jenis)) AS jenis_item,
      IF(k.bond2_link='','',
        IFNULL(m.mb_cab, v.iv_cab)) AS cab_item,
      IF(k.bond2_link='','',
        IFNULL(m.mb_nomor,'')) AS mb
    FROM finance.tkasbonitem2 k
    LEFT JOIN finance.trekening r ON r.rek_kode = k.bond2_rek_kode
    LEFT JOIN finance.tcostcenter c ON c.cc_kode = k.bond2_cc_kode
    LEFT JOIN tgarmenmintabeli_hdr m ON m.mb_nomor = k.bond2_link
    LEFT JOIN tgarmeniv_hdr v ON v.iv_nomor = k.bond2_link
    WHERE k.bond2_nomor = ?
    ORDER BY k.bond2_nourut
  `,
    [nomor],
  );

  const detailItem2 = item2Rows.map((r) => ({
    no: r.bond2_nourut,
    pjh: r.bond2_link || "",
    pmt: "",
    uraian: r.bond2_nama,
    spesifikasi: r.bond2_spesifikasi || "",
    satuan: r.bond2_satuan || "",
    qty_minta: Number(r.bond2_qty_realisasi),
    qty: Number(r.bond2_qty_realisasi),
    harga: Number(r.bond2_nominal_realisasi),
    total: Number(r.bond2_qty_realisasi) * Number(r.bond2_nominal_realisasi),
    verified: true,
    guna: "",
    ga: 0,
    rekkode: r.bond2_rek_kode || "",
    reknama: r.rek_nama || "",
    cckode: r.bond2_cc_kode || 0,
    ccnama: r.cc_nama || "",
    dcnama: r.bond2_dcnama || "",
    kdsup: r.bond2_sup_kode || "",
    supplier: r.bond2_sup_nama || "",
    bank: r.bond2_bank || "",
    rekening: r.bond2_rekening || "",
    atasnama: r.bond2_atasnama || "",
    gabrg: 0,
    edit: isEdit ? 1 : 0,
    pjh_link: r.bond2_link || "",
    kdbrg: r.bond2_brg_kode || "",
    mb: r.mb || "",
    jenis_item: r.jenis_item || "",
    cab_item: r.cab_item || "",
    bpb: r.bond2_bpb_nomor || "",
    ...bacaSumber(
      r.bond2_sumber_rek_kode,
      r.bond2_atm_nominal,
      Number(r.bond2_qty_realisasi) * Number(r.bond2_nominal_realisasi),
      bon.bon_rek_kode,
    ),
  }));

  const detail = [...detailNonGA, ...detailGA, ...detailItem2];

  // Akun sumber per baris (hanya Penyerahan Dana Belanja): laci + ATM milik pembuat PD
  // + ATM tim belanja bila laci ini terdaftar di ATM_TIM_PER_LACI
  let sumberOptions = [];
  if (bon.pum_jenis === "PD") {
    sumberOptions = [
      {
        kode: bon.bon_rek_kode,
        nama: bon.rek_nama || "",
        jenis: "KAS",
        saldo: await hitungSaldoAkun(bon.bon_rek_kode),
      },
    ];
    for (const a of await getAtmSumber(
      db,
      bon.pum_user_create,
      bon.bon_rek_kode,
    ))
      sumberOptions.push({
        kode: a.kode,
        nama: a.nama,
        jenis: "ATM",
        saldo: await hitungSaldoAkun(a.kode),
      });
  }

  return {
    nomor: bon.bon_nomor,
    jenis: Number(bon.bon_jenis) === 0 ? "KAS" : "BANK",
    nomerator,
    tanggal: bon.bon_tanggal_fmt,
    tgl_bkk: tglBkk,
    no_bkk: bon.bon_jur_no || "",
    rek_kode: bon.bon_rek_kode,
    rek_nama: bon.rek_nama,
    pjh_nomor: bon.bon_pjh_nomor || "",
    nota: bon.bon_nota || "",
    nominal: Number(bon.bon_nominal),
    penerima: bon.bon_penerima || "",
    keterangan: bon.bon_keterangan || "",
    cabang: bon.bon_cabang,
    is_edit: isEdit,
    wajib_bpb: !!bon.tgl_buat && bon.tgl_buat >= TANGGAL_MULAI_BPB,
    info_permintaan: infoPermintaan,
    detail,
    pum_user_create: bon.pum_user_create || "",
    pum_user_realisasi: bon.pum_user_realisasi || "",
    mode_laci: !!bon.bon_transfer_jur_no,
    mode_pd: bon.pum_jenis === "PD",
    no_bbk_atm: bon.bon_jur_no_atm || "",
    sumber_options: sumberOptions,
    laci_asal: bon.bon_transfer_asal || "",
    sisa: {
      wajib:
        bon.pum_jenis !== "PD" &&
        !!bon.tgl_buat &&
        bon.tgl_buat >= TANGGAL_MULAI_SISA,
      ambang: AMBANG_SISA,
      rek_kode: bon.bon_transfer_jur_no
        ? bon.bon_transfer_asal || ""
        : bon.bon_sisa_rek_kode || "",
      nominal: Number(bon.bon_sisa_nominal) || 0,
      jur_no: bon.bon_sisa_jur_no || "",
    },
  };
};

const getAccountOptions = async (jenis, cabang) => {
  const params = [];
  let where =
    jenis === "KAS"
      ? `LEFT(rek_kode,5)='A-111'${sqlTanpaInduk()}`
      : `(LEFT(rek_kode,5)='A-112' OR LEFT(rek_kode,5)='B-211')`;
  if (cabang && cabang !== "P01") {
    where += ` AND rek_cabang = ?`;
    params.push(cabang);
  }

  const [rows] = await db.query(
    `SELECT rek_kode AS kode, rek_nama AS nama, rek_cabang AS cabang
     FROM finance.trekening WHERE ${where} ORDER BY rek_kode`,
    params,
  );
  return rows;
};

// ── Semua account (dipakai modal pilih Account per baris detail) ──
const getAllAccounts = async () => {
  const [rows] = await db.query(
    `SELECT rek_kode AS kode, rek_nama AS nama, rek_cabang AS cabang
     FROM finance.trekening WHERE 1=1${sqlTanpaInduk()} ORDER BY rek_kode`,
  );
  return rows;
};

const getAccountByKode = async (kode) => {
  const [[row]] = await db.query(
    `SELECT rek_kode AS kode, rek_nama AS nama, rek_cabang AS cabang
     FROM finance.trekening WHERE rek_kode = ? AND rek_isaktif = 0`,
    [kode],
  );
  return row || null;
};

const getCostCenterOptions = async () => {
  const [rows] = await db.query(
    `SELECT cc_kode AS kode, cc_nama AS nama FROM finance.tcostcenter ORDER BY cc_nama`,
  );
  return rows;
};

const getDcOptions = async (cckode) => {
  const [rows] = await db.query(
    `SELECT dc_kode AS kode, dc_nama AS nama FROM finance.tcostcenteritem WHERE dc_kode=? ORDER BY dc_nama`,
    [cckode],
  );
  return rows;
};

const getSupplierOptions = async (search = "") => {
  const [rows] = await db.query(
    `SELECT sup_kode AS kode, sup_nama AS nama,
            supd_bank AS bank, supd_rekening AS rekening, supd_atasnama AS atasnama
     FROM tsupplier
     LEFT JOIN tsupplieritem ON supd_kode = sup_kode
     WHERE sup_aktif = 'Y' AND (sup_nama LIKE ? OR sup_kode LIKE ?)
     ORDER BY sup_nama LIMIT 50`,
    [`%${search}%`, `%${search}%`],
  );
  return rows;
};

const getMaxNomorBkk = async (cabang, nomerator, conn) => {
  const prefix = `${cabang}-${nomerator}.${new Date().getFullYear()}.`;
  const [[row]] = await (conn || db).query(
    `SELECT IFNULL(MAX(CAST(RIGHT(jur_no,5) AS UNSIGNED)),0) AS max_val
     FROM finance.tjurnal WHERE jur_no LIKE ?`,
    [`${prefix}%`],
  );
  return `${prefix}${String(Number(row.max_val) + 1).padStart(5, "0")}`;
};

const getVoucherNomor = async (kode, tanggal, conn) => {
  const yy = new Date(tanggal).getFullYear().toString().slice(-2);
  const prefix = `BYR/${kode}/${yy}`;
  const [[row]] = await (conn || db).query(
    `SELECT IFNULL(MAX(RIGHT(nomor,5)),'00000') AS mx
     FROM bayar_debet
     WHERE LEFT(nomor,?) = ?`,
    [prefix.length, prefix],
  );
  const next = Number(row.mx) + 1;
  return `${prefix}${String(next).padStart(5, "0")}`;
};

const saveData = async (payload, user) => {
  const {
    nomor,
    tgl_bkk,
    rek_kode,
    nota,
    penerima,
    keterangan,
    detail,
    pjh_nomor,
    byrvoucher,
    sisa_rek_kode,
  } = payload;

  // Nilai krusial dibaca dari DB, bukan dari payload klien.
  const [[bonDb]] = await db.query(
    `SELECT k.bon_selesai, k.bon_jur_no, k.bon_jur_no_atm, k.bon_tanggal, k.bon_jenis, k.bon_cabang, k.bon_nominal,
            k.bon_rek_kode, k.bon_transfer_jur_no, k.bon_transfer_asal, k.bon_sisa_jur_no,
            DATE_FORMAT(k.date_create, '%Y-%m-%d') AS tgl_buat,
            h.pum_jenis, h.pum_user_create
     FROM finance.tkasbon k
     LEFT JOIN tpengajuan_uang_muka_hdr h ON h.pum_bon_nomor = k.bon_nomor
     WHERE k.bon_nomor = ?`,
    [nomor],
  );
  if (!bonDb) throw new Error("Nomor kasbon tidak ditemukan.");

  await cekBatasPenyelesaian(nomor);

  // Klaim Kas Kecil: BKK penyelesaian yang sudah diklaim tidak boleh diubah
  await assertBkkBelumDiklaim(bonDb.bon_jur_no);

  // BBK ATM hasil Penyelesaian PD (bisa lebih dari satu, dipisah koma) juga
  // tidak boleh berubah bila sudah diklaim: BBK lama dihapus dan dibuat ulang.
  for (const noBbk of String(bonDb.bon_jur_no_atm || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    await assertBkkBelumDiklaim(noBbk);
  }

  const is_edit = Number(bonDb.bon_selesai) !== 0;
  const no_bkk_lama = bonDb.bon_jur_no || "";
  const cabang = bonDb.bon_cabang;
  const jenis = Number(bonDb.bon_jenis) === 0 ? "KAS" : "BANK";
  const nomerator = jenis === "KAS" ? "BKK" : "BBK";

  // Account header harus aktif dan sesuai jenis bon.
  const rek = await getAccountByKode(rek_kode);
  if (!rek) throw new Error("Account tidak ditemukan atau tidak aktif.");
  const prefixOk =
    jenis === "KAS"
      ? rek_kode.startsWith("A-111")
      : rek_kode.startsWith("A-112") || rek_kode.startsWith("B-211");
  if (!prefixOk)
    throw new Error(`Account tidak sesuai dengan jenis bon (${jenis}).`);

  // Account per baris detail harus ada dan aktif.
  for (const d of detail) {
    if (d.uraian && d.verified && d.rekkode) {
      const r = await getAccountByKode(d.rekkode);
      if (!r)
        throw new Error(`Account ${d.rekkode} pada "${d.uraian}" tidak aktif.`);
    }
  }
  // Detail ke kas kecil yang diisi ulang lewat klaim ditolak
  assertTidakKeKasKlaim(
    detail.filter((d) => d.verified && d.rekkode).map((d) => d.rekkode),
    tgl_bkk,
  );
  // Kasbon yang uangnya sudah ditransfer ke laci saat realisasi: kas
  // penyelesaian wajib laci itu, dan sisa kembali ke laci asal (Finance).
  const modeLaci = !!bonDb.bon_transfer_jur_no;
  if (modeLaci && rek_kode !== bonDb.bon_rek_kode)
    throw badRequest(
      `Kas penyelesaian harus laci penerima kasbon (${bonDb.bon_rek_kode}).`,
    );
  // Penyerahan Dana Belanja (PD): uang sudah ada di laci penyerah dan tidak pernah
  // dipindah. Kas penyelesaian wajib laci itu, sisa tidak dibukukan (tetap di laci),
  // dan hanya pemilik laci yang boleh menyelesaikan karena BKK-nya mengurangi laci itu.
  const modePd = bonDb.pum_jenis === "PD";
  if (modePd) {
    if (rek_kode !== bonDb.bon_rek_kode)
      throw badRequest(
        `Kas penyelesaian harus laci penyerah dana (${bonDb.bon_rek_kode}).`,
      );
    const [[laci]] = await db.query(
      `SELECT rek_pemilik FROM finance.trekening WHERE rek_kode = ?`,
      [bonDb.bon_rek_kode],
    );
    if (
      String(laci?.rek_pemilik || "").toUpperCase() !==
      String(user.kode || "").toUpperCase()
    )
      throw badRequest(
        `Penyelesaian Dana Belanja hanya dapat dilakukan oleh pemilik laci ${bonDb.bon_rek_kode}.`,
      );
  }
  // ── Sumber dana per baris (khusus Penyerahan Dana Belanja) ──
  // Satu baris dibayar dari kas laci (rek_kode) dan/atau SATU ATM: d.sumber = kode ATM,
  // d.nominal_atm = bagian yang dibayar ATM, sisanya (total - nominal_atm) dari kas.
  // d.sumber kosong/sama dengan laci = kas penuh. ATM harus milik pembuat dana belanja
  // atau ATM tim yang diizinkan untuk laci ini (ATM_TIM_PER_LACI).
  const atmKodeDari = (d) =>
    modePd && d.sumber && d.sumber !== rek_kode ? d.sumber : "";
  const atmDari = (d) => (atmKodeDari(d) ? r2(d.nominal_atm) : 0);
  const atmBoleh = modePd
    ? (await getAtmSumber(db, bonDb.pum_user_create, bonDb.bon_rek_kode)).map(
        (a) => a.kode,
      )
    : [];
  for (const d of detail.filter((x) => x.uraian)) {
    const atmKode = atmKodeDari(d);
    if (atmKode && !atmBoleh.includes(atmKode))
      throw badRequest(
        `Akun sumber ${atmKode} pada "${d.uraian}" bukan ATM yang diizinkan untuk laci ${bonDb.bon_rek_kode}.`,
      );
  }
  const barisTerpakai = detail.filter((d) => d.verified && d.total > 0);
  for (const d of barisTerpakai) {
    if (!atmKodeDari(d)) continue;
    const atm = atmDari(d);
    if (atm <= 0) throw badRequest(`"${d.uraian}": nominal ATM wajib diisi.`);
    if (atm > r2(d.total) + 0.005)
      throw badRequest(
        `"${d.uraian}": nominal ATM ${fmtRp(atm)} melebihi total baris ${fmtRp(d.total)}.`,
      );
  }
  const totalPerAtm = new Map(); // kode ATM -> total bagian ATM
  for (const d of barisTerpakai) {
    const k = atmKodeDari(d);
    if (!k) continue;
    totalPerAtm.set(k, r2((totalPerAtm.get(k) || 0) + atmDari(d)));
  }
  const sumberAtm = [...totalPerAtm.keys()].sort();

  await assertBolehPosting(
    [
      rek_kode,
      ...sumberAtm,
      ...detail.filter((d) => d.verified && d.rekkode).map((d) => d.rekkode),
    ],
    tgl_bkk,
  );
  const totalTerpakai = detail.reduce(
    (s, d) => s + (d.verified && d.total > 0 ? d.total : 0),
    0,
  );
  // totalKas = bagian yang benar-benar mengurangi laci (dipakai cek saldo laci).
  // totalBkk = seluruh belanja yang dibukukan di satu BKK (kredit laci). Bagian ATM
  // lebih dulu dipindahkan ke laci lewat BBK transfer + BKM otomatis.
  const totalAtm = r2([...totalPerAtm.values()].reduce((s, v) => s + v, 0));
  const totalKas = modePd ? r2(totalTerpakai - totalAtm) : totalTerpakai;
  const totalBkk = totalTerpakai;
  const sisa =
    Math.round((Number(bonDb.bon_nominal) - totalTerpakai) * 100) / 100;
  const perluBukuSisa =
    !modePd &&
    !!bonDb.tgl_buat &&
    bonDb.tgl_buat >= TANGGAL_MULAI_SISA &&
    sisa >= AMBANG_SISA;
  const sisaRekKode = modeLaci ? bonDb.bon_transfer_asal : sisa_rek_kode;
  if (perluBukuSisa) {
    if (!sisaRekKode)
      throw badRequest(
        "Sisa kasbon harus dimasukkan ke Kas atau Bank. Pilih rekening tujuan sisa.",
      );
    const rekSisa = await getAccountByKode(sisaRekKode);
    if (!rekSisa)
      throw badRequest("Account tujuan sisa tidak ditemukan atau tidak aktif.");
    if (!["A-111", "A-112", "B-211"].some((p) => sisaRekKode.startsWith(p)))
      throw badRequest("Account tujuan sisa harus akun Kas atau Bank.");
    await assertBolehPosting([sisaRekKode], tgl_bkk);
  }

  const modeBpb = !!bonDb.tgl_buat && bonDb.tgl_buat >= TANGGAL_MULAI_BPB;
  if (modeBpb) await validasiBpbNonBahan(detail);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    // Kunci baris PUM (InnoDB) supaya Batal PD dan Penyelesaian tidak jalan bersamaan.
    // Kunci di tkasbon tidak berarti karena tabelnya MyISAM.
    const [[pumKunci]] = await conn.query(
      `SELECT pum_status FROM tpengajuan_uang_muka_hdr
       WHERE pum_bon_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (modePd && (!pumKunci || pumKunci.pum_status === "BATAL"))
      throw badRequest(
        "Penyerahan Dana Belanja sudah dibatalkan atau tidak ditemukan.",
      );

    // PD: akun Kas (laci) tidak boleh minus; ATM boleh minus.
    // Bagian ATM masuk ke laci lewat BBK transfer + BKM otomatis, jadi yang mengurangi
    // laci hanya totalKas. Saat ubah, BKK lama dan BKM otomatis transfernya akan
    // diganti, jadi efek bersihnya dikembalikan dulu ke saldo yang tersedia.
    if (modePd && totalKas > 0) {
      let tersedia = Number(await hitungSaldoAkun(rek_kode, conn)) || 0;
      if (is_edit && no_bkk_lama) {
        const [[lama]] = await conn.query(
          `SELECT IFNULL(SUM(jurd_kredit), 0) AS kredit
           FROM finance.tjurnalitem
           WHERE jurd_jur_no = ? AND jurd_rek_kode = ?`,
          [no_bkk_lama, rek_kode],
        );
        const [[transferLama]] = await conn.query(
          `SELECT IFNULL(SUM(i.jurd_debet), 0) AS debet
           FROM finance.tjurnal j
           JOIN finance.tjurnalitem i ON i.jurd_jur_no = j.jur_no
           WHERE j.jur_otomatis = 1 AND j.jur_tipetransaksi = 'BKM'
             AND MID(j.jur_no, 3, 18) = ? AND j.jur_rek_kode = ?
             AND i.jurd_rek_kode = ? AND i.jurd_nourut = 0`,
          [nomor, rek_kode, rek_kode],
        );
        tersedia +=
          (Number(lama.kredit) || 0) - (Number(transferLama.debet) || 0);
      }
      if (tersedia + 0.005 < totalKas)
        throw badRequest(
          `Saldo laci ${rek_kode} tidak cukup: tersedia ${fmtRp(tersedia)}, belanja Kas ${fmtRp(totalKas)}.`,
        );
    }

    let noBkk = no_bkk_lama || "";

    // Ubah PD: tidak ada belanja terverifikasi lagi → BKK lama tidak dipakai lagi
    if (modePd && is_edit && noBkk && totalBkk === 0) {
      await conn.query(
        `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no = ?`,
        [noBkk],
      );
      await conn.query(`DELETE FROM finance.tjurnal WHERE jur_no = ?`, [noBkk]);
      noBkk = "";
    }

    if (totalBkk !== 0) {
      if (is_edit && noBkk) {
        await conn.query(
          `
          UPDATE finance.tjurnal SET
            jur_tanggal    = ?, jur_rek_kode   = ?, jur_nota       = ?,
            jur_penerima   = ?, jur_keterangan = ?, jur_otomatis   = 0,
            date_modified  = NOW(), user_modified  = ?
          WHERE jur_no = ?
        `,
          [
            tgl_bkk,
            rek_kode,
            nota || "",
            penerima,
            keterangan || "",
            user.kode,
            noBkk,
          ],
        );
      } else {
        noBkk = await getMaxNomorBkk(cabang, nomerator, conn);
        await conn.query(
          `
          INSERT INTO finance.tjurnal
            (jur_no, jur_tanggal, jur_tipetransaksi, jur_keterangan,
             jur_nota, jur_penerima, jur_cabang, jur_rek_kode,
             jur_otomatis, date_create, user_create)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NOW(), ?)
        `,
          [
            noBkk,
            tgl_bkk,
            nomerator,
            keterangan || "",
            nota || "",
            penerima,
            cabang,
            rek_kode,
            user.kode,
          ],
        );
      }

      await conn.query(
        `UPDATE finance.tkasbon SET bon_selesai=1, bon_jur_no=?, bon_rek_kode=? WHERE bon_nomor=?`,
        [noBkk, rek_kode, nomor],
      );
    } else {
      await conn.query(
        `UPDATE finance.tkasbon SET bon_selesai=1, bon_jur_no=?, bon_rek_kode=? WHERE bon_nomor=?`,
        [noBkk, rek_kode, nomor],
      );
    }

    await conn.query(
      `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no IN (
         SELECT jur_no FROM finance.tjurnal
         WHERE jur_otomatis = 1 AND MID(jur_no,3,18) = ?)`,
      [nomor],
    );
    await conn.query(
      `DELETE FROM finance.tjurnal WHERE jur_otomatis=1 AND MID(jur_no,3,18)=?`,
      [nomor],
    );
    // Mode laci: sisa lama berupa BKK transfer balik + BKM otomatisnya.
    if (modeLaci && bonDb.bon_sisa_jur_no) {
      const lama = bonDb.bon_sisa_jur_no;
      await conn.query(
        `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no IN (
           SELECT jur_no FROM finance.tjurnal
           WHERE jur_no = ? OR (jur_otomatis = 1 AND MID(jur_no,3,18) = ?))`,
        [lama, lama],
      );
      await conn.query(
        `DELETE FROM finance.tjurnal
         WHERE jur_no = ? OR (jur_otomatis = 1 AND MID(jur_no,3,18) = ?)`,
        [lama, lama],
      );
    }
    if (noBkk) {
      await conn.query(
        `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no IN (
       SELECT jur_no FROM finance.tjurnal
       WHERE jur_otomatis = 1 AND MID(jur_no,3,18) = ?)`,
        [noBkk],
      );
      await conn.query(
        `DELETE FROM finance.tjurnal WHERE jur_otomatis = 1 AND MID(jur_no,3,18) = ?`,
        [noBkk],
      );
    }
    await conn.query(`DELETE FROM finance.tkasbonitem2 WHERE bond2_nomor=?`, [
      nomor,
    ]);
    await conn.query(`DELETE FROM tpoexternal_dtl2 WHERE poed2_link=?`, [
      nomor,
    ]);
    await conn.query(`DELETE FROM bayar_debet_detail WHERE vou_link=?`, [
      nomor,
    ]);

    if (noBkk) {
      await conn.query(
        `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no = ?`,
        [noBkk],
      );
    }

    const kreditHeader = (noDok, akun, total, d0) =>
      conn.query(
        `INSERT INTO finance.tjurnalitem
          (jurd_jur_no, jurd_rek_kode, jurd_kredit, jurd_uraian,
           jurd_sup_kode, jurd_sup_nama, jurd_bank, jurd_rekening, jurd_atasnama)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          noDok,
          akun,
          total,
          keterangan || "",
          d0?.kdsup || "",
          d0?.supplier || "",
          d0?.bank || "",
          d0?.rekening || "",
          d0?.atasnama || "",
        ],
      );

    // Kredit header BKK = seluruh belanja (bagian ATM sudah dipindahkan ke laci, lihat E6)
    if (totalBkk !== 0 && noBkk) {
      await kreditHeader(noBkk, rek_kode, totalBkk, barisTerpakai[0]);
    }

    // Bagian ATM: BBK lama dihapus, lalu dibuat satu BBK per akun ATM.
    // BBM otomatis lama sudah terhapus oleh pembersihan jur_otomatis di atas.
    const bbkLama = String(bonDb.bon_jur_no_atm || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const lama of bbkLama) {
      await conn.query(
        `DELETE FROM finance.tjurnalitem WHERE jurd_jur_no = ?`,
        [lama],
      );
      await conn.query(`DELETE FROM finance.tjurnal WHERE jur_no = ?`, [lama]);
    }
    // Bagian ATM: satu BBK transfer per ATM (kredit ATM, debit laci) + BKM otomatis di laci.
    // Nomor BKM otomatis transfer memakai awalan 91, 92, ... supaya tidak bentrok dengan
    // BKM/BBM otomatis item (01, 02, ...). Pembersihan jur_otomatis di atas ikut menghapusnya
    // saat ubah.
    const bbkAtm = new Map(); // kode ATM -> nomor BBK transfer
    let urutTransfer = 0;
    for (const atmKode of sumberAtm) {
      const nilaiAtm = totalPerAtm.get(atmKode);
      const uraianTransfer = `TRANSFER DANA BELANJA ${nomor} DARI ${atmKode} KE ${rek_kode}`;
      const noBbk = await getMaxNomorBkk(cabang, "BBK", conn);
      await conn.query(
        `INSERT INTO finance.tjurnal
          (jur_no, jur_tanggal, jur_tipetransaksi, jur_keterangan,
           jur_nota, jur_penerima, jur_cabang, jur_rek_kode,
           jur_otomatis, date_create, user_create)
         VALUES (?, ?, 'BBK', ?, ?, ?, ?, ?, 0, NOW(), ?)`,
        [
          noBbk,
          tgl_bkk,
          uraianTransfer,
          nota || "",
          penerima,
          cabang,
          atmKode,
          user.kode,
        ],
      );
      await kreditHeader(noBbk, atmKode, nilaiAtm, null);
      await conn.query(
        `INSERT INTO finance.tjurnalitem
          (jurd_jur_no, jurd_trs, jurd_nourut, jurd_ref, jurd_uraian,
           jurd_debet, jurd_rek_kode, jurd_cc_kode, jurd_dcnama)
         VALUES (?, 'BBK', 1, 'TRANSFER_ATM', ?, ?, ?, 0, '')`,
        [noBbk, uraianTransfer, nilaiAtm, rek_kode],
      );

      urutTransfer++;
      const noBkmTransfer = `${String(90 + urutTransfer).padStart(2, "0")}${nomor}`;
      await conn.query(
        `INSERT INTO finance.tjurnal
          (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
           jur_penerima, jur_keterangan, jur_rek_kode,
           jur_otomatis, date_create, user_create)
         VALUES (?, ?, 'BKM', ?, ?, ?, ?, 1, NOW(), ?)`,
        [
          noBkmTransfer,
          tgl_bkk,
          cabang,
          penerima,
          `BKM OTOMATIS: ${uraianTransfer}`,
          rek_kode,
          user.kode,
        ],
      );
      await conn.query(
        `INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian)
         VALUES (?, ?, ?, ?)`,
        [noBkmTransfer, rek_kode, nilaiAtm, uraianTransfer],
      );
      await conn.query(
        `INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian, jurd_kredit, jurd_rek_kode)
         VALUES (?, 'BKM', 1, ?, ?, ?)`,
        [noBkmTransfer, keterangan || "", nilaiAtm, atmKode],
      );
      bbkAtm.set(atmKode, noBbk);
    }
    await conn.query(
      `UPDATE finance.tkasbon SET bon_jur_no_atm = ? WHERE bon_nomor = ?`,
      [[...bbkAtm.values()].join(","), nomor],
    );

    let nourut = 1;
    if (pjh_nomor) {
      const [[maxPjh]] = await conn.query(
        `
        SELECT IFNULL(MAX(x.nomer),0) AS max_val FROM (
          SELECT d.pmd_nourut AS nomer FROM ga2.tpermintaan_dtl d
          LEFT JOIN ga2.tpermintaan_hdr h ON h.pmt_nomor=d.pmd_pmt_nomor
          WHERE h.pmt_pjh_nomor=?
          UNION
          SELECT bond_nourut AS nomer FROM finance.tkasbonitem WHERE bond_nomor=?
        ) x
      `,
        [pjh_nomor, nomor],
      );
      nourut = Number(maxPjh.max_val) + 1;
    }

    let autoCounter = 0;
    let vou = 0;
    let currentByrVoucher = byrvoucher || "";
    let cpmt = "";

    for (const d of detail) {
      const v = d.verified ? 1 : 0;
      const sm =
        modePd && v && d.total > 0
          ? { kode: atmKodeDari(d), atm: atmDari(d) }
          : { kode: "", atm: 0 };

      if (!d.uraian) {
        nourut++;
        continue;
      }

      if (d.pmt && d.pmt !== cpmt) {
        await conn.query(
          `UPDATE ga2.tpermintaan_hdr SET pmt_approval=1, pmt_buyed=1 WHERE pmt_nomor=?`,
          [d.pmt],
        );
        cpmt = d.pmt;
      }

      if (d.pjh) {
        await conn.query(
          `UPDATE finance.tkasbon SET bon_pjh_nomor = ? WHERE bon_nomor = ? AND (bon_pjh_nomor = '' OR bon_pjh_nomor IS NULL)`,
          [d.pjh, nomor],
        );
      }

      if (d.ga === 1) {
        if (!v) {
          let sql = `UPDATE ga2.tpermintaan_dtl SET
            pmd_qty_buyed=0, pmd_nilai_buyed=0, pmd_verified_buyed=0, pmd_bon=?,
            pmd_sumber_rek_kode='', pmd_atm_nominal=0,
            pmd_status_finance = IF(pmd_status_finance IN ('CLOSE', 'CANCEL'), pmd_status_finance, NULL)`;
          if (d.gabrg === 0)
            sql += `, pmd_tanggal_closed=CURDATE(), pmd_user_closed='${user.kode}'`;
          sql += ` WHERE pmd_pmt_nomor=? AND pmd_nourut=?`;
          await conn.query(sql, [nomor, d.pmt, d.no]);
        } else {
          let sql = `UPDATE ga2.tpermintaan_dtl SET
            pmd_qty_buyed=?, pmd_nilai_buyed=?, pmd_verified_buyed=?,
            pmd_rek_kode=?, pmd_cc_kode=?, pmd_dcnama=?, pmd_bon=?,
            pmd_tanggal_approved=CURDATE(), pmd_user_approved=?,
            pmd_dana_approved=?, pmd_tanggal_reject=NULL,
            pmd_kode_reject=0, pmd_user_reject='',
            pmd_tanggal_buyed=CURDATE(), pmd_user_buyed=?,
            pmd_sumber_rek_kode=?, pmd_atm_nominal=?,
            pmd_status_finance = CASE
              WHEN pmd_status_finance IN ('CLOSE', 'CANCEL') THEN pmd_status_finance
              WHEN pmd_qty_riil > 0 AND ? >= pmd_qty_riil THEN 'SUDAH_DIPENUHI'
              ELSE 'BELUM_DIPENUHI'
            END`;
          if (d.gabrg === 0)
            sql += `, pmd_tanggal_closed=CURDATE(), pmd_user_closed='${user.kode}'`;
          sql += ` WHERE pmd_pmt_nomor=? AND pmd_nourut=?`;
          await conn.query(sql, [
            d.qty,
            d.harga,
            v,
            d.rekkode || "",
            d.cckode || 0,
            d.dcnama || "",
            nomor,
            user.kode,
            d.harga,
            penerima,
            sm.kode,
            sm.atm,
            d.qty,
            d.pmt,
            d.no,
          ]);
        }
      }

      if (d.ga === 2) {
        await conn.query(
          `
          UPDATE finance.tkasbonitem SET
            bond_qty_realisasi=?, bond_nominal_realisasi=?,
            bond_rek_kode=?, bond_cc_kode=?, bond_dcnama=?,
            bond_verified=?,
            bond_sup_kode=?, bond_sup_nama=?,
            bond_bank=?, bond_rekening=?, bond_atasnama=?,
            bond_bpb_nomor=?, bond_sumber_rek_kode=?, bond_atm_nominal=?
          WHERE bond_nomor=? AND bond_nourut=?
        `,
          [
            d.qty,
            d.harga,
            d.rekkode || "",
            d.cckode || 0,
            d.dcnama || "",
            v,
            d.kdsup || "",
            d.supplier || "",
            d.bank || "",
            d.rekening || "",
            d.atasnama || "",
            d.bpb || "",
            sm.kode,
            sm.atm,
            nomor,
            d.no,
          ],
        );
        if (!modeBpb)
          await catatStokFinanceLama(conn, d, v, nomor, bonDb, cabang);
      }

      if (d.ga === 0) {
        const hasPjhLink =
          ["POE", "VOU"].includes((d.pjh || "").substring(0, 3)) ||
          adalahMB(d.pjh) ||
          (d.pjh || "").substring(0, 2) === "IV";

        const kolomItem2 = [
          "bond2_nomor",
          "bond2_nourut",
          ...(hasPjhLink
            ? ["bond2_link", "bond2_brg_kode", "bond2_bpb_nomor"]
            : []),
          "bond2_nama",
          "bond2_spesifikasi",
          "bond2_satuan",
          "bond2_qty_realisasi",
          "bond2_nominal_realisasi",
          "bond2_rek_kode",
          "bond2_cc_kode",
          "bond2_dcnama",
          "bond2_sup_kode",
          "bond2_sup_nama",
          "bond2_bank",
          "bond2_rekening",
          "bond2_atasnama",
          "bond2_verified",
          "bond2_sumber_rek_kode",
          "bond2_atm_nominal",
        ];
        await conn.query(
          `INSERT INTO finance.tkasbonitem2 (${kolomItem2.join(", ")})
           VALUES (${kolomItem2.map(() => "?").join(", ")})`,
          [
            nomor,
            nourut,
            ...(hasPjhLink ? [d.pjh || "", d.kdbrg || "", d.bpb || ""] : []),
            d.uraian,
            d.spesifikasi || "",
            d.satuan || "",
            d.qty,
            d.harga,
            d.rekkode || "",
            d.cckode || 0,
            d.dcnama || "",
            d.kdsup || "",
            d.supplier || "",
            d.bank || "",
            d.rekening || "",
            d.atasnama || "",
            v,
            sm.kode,
            sm.atm,
          ],
        );
        if (!modeBpb)
          await catatStokFinanceLama(conn, d, v, nomor, bonDb, cabang);
        nourut++;

        const cpjh3 = (d.pjh || "").substring(0, 3);

        if (v && cpjh3 === "VOU") {
          if (vou === 0) {
            if (!currentByrVoucher) {
              const kodeBayar = jenis === "KAS" ? "CS" : "BT";
              currentByrVoucher = await getVoucherNomor(
                kodeBayar,
                tgl_bkk,
                conn,
              );
              await conn.query(
                `UPDATE finance.tkasbon SET bon_byrvoucher=? WHERE bon_nomor=?`,
                [currentByrVoucher, nomor],
              );
            }
            await conn.query(
              `INSERT INTO bayar_debet
                (nomor, kode, account, tanggal, tanggal_tempo, total, kodeuser)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON DUPLICATE KEY UPDATE total=?`,
              [
                currentByrVoucher,
                jenis === "KAS" ? "CS" : "BT",
                rek_kode,
                tgl_bkk,
                tgl_bkk,
                totalTerpakai,
                user.kode,
                totalTerpakai,
              ],
            );
            vou++;
          }
          await conn.query(
            `INSERT INTO bayar_debet_detail (nomor, vou_nomor, vou_link, nilai)
             VALUES (?, ?, ?, ?)`,
            [currentByrVoucher, d.pjh, nomor, d.total],
          );
        }

        if (v && cpjh3 === "POE") {
          await conn.query(
            `INSERT INTO tpoexternal_dtl2
              (poed2_nomor, poed2_tanggal, poed2_nominal, poed2_akun, poed2_link)
             VALUES (?, ?, ?, ?, ?)`,
            [d.pjh, tgl_bkk, d.total, rek_kode, nomor],
          );
        }
      }

      // Semua baris dibukukan di satu BKK (kredit laci). Sumber ATM hanya memicu BBK
      // transfer ATM → laci (E6), bukan dokumen biaya sendiri. BKM/BBM otomatis item
      // juga mengkredit laci.
      const sumber = rek_kode;
      const dok = { no: noBkk, trs: nomerator };

      if (v && d.total > 0 && dok.no) {
        const cUraian =
          `${d.uraian} ${d.spesifikasi || ""} ${d.qty} ${d.satuan || ""}${d.guna ? ` (${d.guna})` : ""}`.trim();
        const noUrut = d.ga !== 0 ? d.no : nourut - 1;
        const jurRef =
          d.ga === 1 ? `GA|${d.pmt}` : d.ga === 2 ? "ITEM" : "ITEM2";

        await conn.query(
          `INSERT INTO finance.tjurnalitem
            (jurd_jur_no, jurd_trs, jurd_nourut, jurd_ref, jurd_uraian,
             jurd_debet, jurd_rek_kode, jurd_cc_kode, jurd_dcnama,
             jurd_sup_kode, jurd_sup_nama, jurd_bank, jurd_rekening, jurd_atasnama)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            dok.no,
            dok.trs,
            noUrut,
            jurRef,
            cUraian,
            d.total,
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

        if ((d.rekkode || "").startsWith("A-111")) {
          autoCounter++;
          const noBkm = `${String(autoCounter).padStart(2, "0")}${nomor}`;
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
              new Date(tgl_bkk).toISOString().slice(0, 10).replace("T", " "),
              cabang,
              penerima,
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
            [noBkm, keterangan || "", d.total, sumber],
          );
        }

        if (
          (d.rekkode || "").startsWith("A-112") ||
          (d.rekkode || "").startsWith("B-211")
        ) {
          autoCounter++;
          const noBbm = `${String(autoCounter).padStart(2, "0")}${nomor}`;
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
              tgl_bkk,
              cabang,
              penerima,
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
            [noBbm, keterangan || "", d.total, sumber],
          );
        }
      }
    }

    // ── Sisa kasbon ──
    let sisaJurNo = "";
    if (perluBukuSisa && modeLaci) {
      // Transfer balik: laci penerima -> laci Finance (BKK + BKM otomatis).
      sisaJurNo = await getMaxNomorBkk(cabang, "BKK", conn);
      const uraianSisa = `KEMBALI SISA KASBON ${nomor}`;
      await conn.query(
        `INSERT INTO finance.tjurnal
           (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang, jur_nota,
            jur_penerima, jur_keterangan, jur_rek_kode, jur_otomatis,
            date_create, user_create)
         VALUES (?, ?, 'BKK', ?, ?, ?, ?, ?, 0, NOW(), ?)`,
        [
          sisaJurNo,
          tgl_bkk,
          cabang,
          nomor,
          penerima,
          uraianSisa,
          rek_kode,
          user.kode,
        ],
      );
      await conn.query(
        `INSERT INTO finance.tjurnalitem
           (jurd_jur_no, jurd_rek_kode, jurd_kredit, jurd_uraian)
         VALUES (?, ?, ?, ?)`,
        [sisaJurNo, rek_kode, sisa, uraianSisa],
      );
      await conn.query(
        `INSERT INTO finance.tjurnalitem
           (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian, jurd_debet,
            jurd_rek_kode, jurd_cc_kode, jurd_dcnama)
         VALUES (?, 'BKK', 1, ?, ?, ?, 0, '')`,
        [sisaJurNo, uraianSisa, sisa, sisaRekKode],
      );
      const noBkmSisa = `01${sisaJurNo}`;
      await conn.query(
        `INSERT INTO finance.tjurnal
           (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang, jur_penerima,
            jur_keterangan, jur_rek_kode, jur_otomatis, date_create, user_create)
         VALUES (?, ?, 'BKM', ?, ?, ?, ?, 1, NOW(), ?)`,
        [
          noBkmSisa,
          tgl_bkk,
          cabang,
          penerima,
          `BKM OTOMATIS: ${uraianSisa}`,
          sisaRekKode,
          user.kode,
        ],
      );
      await conn.query(
        `INSERT INTO finance.tjurnalitem
           (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian)
         VALUES (?, ?, ?, ?)`,
        [noBkmSisa, sisaRekKode, sisa, uraianSisa],
      );
      await conn.query(
        `INSERT INTO finance.tjurnalitem
           (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian, jurd_kredit,
            jurd_rek_kode)
         VALUES (?, 'BKM', 1, ?, ?, ?)`,
        [noBkmSisa, uraianSisa, sisa, rek_kode],
      );
    } else if (perluBukuSisa) {
      const tipeSisa = sisaRekKode.startsWith("A-111") ? "BKM" : "BBM";
      autoCounter++;
      sisaJurNo = `${String(autoCounter).padStart(2, "0")}${nomor}`;
      const uraianSisa = `SISA KASBON ${nomor}`;
      await conn.query(
        `INSERT INTO finance.tjurnal
          (jur_no, jur_tanggal, jur_tipetransaksi, jur_cabang,
           jur_penerima, jur_keterangan, jur_rek_kode,
           jur_otomatis, date_create, user_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, NOW(), ?)`,
        [
          sisaJurNo,
          tgl_bkk,
          tipeSisa,
          cabang,
          penerima,
          `${tipeSisa} OTOMATIS: SISA KASBON`,
          sisaRekKode,
          user.kode,
        ],
      );
      await conn.query(
        `INSERT INTO finance.tjurnalitem (jurd_jur_no, jurd_rek_kode, jurd_debet, jurd_uraian)
         VALUES (?, ?, ?, ?)`,
        [sisaJurNo, sisaRekKode, sisa, uraianSisa],
      );
      await conn.query(
        `INSERT INTO finance.tjurnalitem
          (jurd_jur_no, jurd_trs, jurd_nourut, jurd_uraian, jurd_kredit, jurd_rek_kode)
         VALUES (?, ?, 1, ?, ?, ?)`,
        [sisaJurNo, tipeSisa, uraianSisa, sisa, rek_kode],
      );
    }
    await conn.query(
      `UPDATE finance.tkasbon
       SET bon_sisa_rek_kode = ?, bon_sisa_nominal = ?, bon_sisa_jur_no = ?
       WHERE bon_nomor = ?`,
      [
        perluBukuSisa ? sisaRekKode : "",
        perluBukuSisa ? sisa : 0,
        sisaJurNo,
        nomor,
      ],
    );

    const affectedPmt = new Set(
      detail.filter((d) => d.pmt && d.uraian).map((d) => d.pmt),
    );
    for (const pmt of affectedPmt) {
      const [[sisa]] = await conn.query(
        `SELECT COUNT(*) AS cnt FROM ga2.tpermintaan_dtl
     WHERE pmd_pmt_nomor = ? AND pmd_bon = '' AND pmd_tanggal_reject IS NULL`,
        [pmt],
      );
      if (Number(sisa.cnt) === 0) {
        await conn.query(
          `UPDATE ga2.tpermintaan_hdr SET pmt_close = 1 WHERE pmt_nomor = ?`,
          [pmt],
        );
      }
    }

    // Penerima yang menyimpan Penyelesaian jelas sudah menerima uangnya:
    // konfirmasi terima otomatis (hanya bila yang menyimpan pemilik laci).
    await conn.query(
      `UPDATE finance.tkasbon k
       JOIN finance.trekening r ON r.rek_kode = k.bon_rek_kode
       SET k.bon_konfirmasi_tgl = NOW(), k.bon_konfirmasi_user = ?
       WHERE k.bon_nomor = ? AND k.bon_transfer_jur_no <> ''
         AND k.bon_konfirmasi_tgl IS NULL AND r.rek_pemilik = ?`,
      [user.kode, nomor, user.kode],
    );

    await conn.commit();
    return { nomor, no_bkk: noBkk, no_bbk_atm: [...bbkAtm.values()] };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

const getListPengajuanGA = async (cabang) => {
  let sql = `
    SELECT j.pjh_nomor AS nomor, DATE_FORMAT(j.pjh_tanggal,"%d-%m-%Y") AS tanggal,
      j.pjh_ke, j.pjh_user_kode AS nama, j.pjh_keterangan AS keterangan
    FROM ga2.tpengajuan2_hdr j
    LEFT JOIN ga2.tpermintaan_hdr h ON h.pmt_pjh_nomor = j.pjh_nomor
    WHERE (
        j.pjh_nonga = 0
        OR UPPER(j.pjh_jenis_permintaan) = 'PERMINTAAN BARANG'
      )
      AND (
        h.pmt_nomor IS NULL
        OR (
          h.pmt_close = 0
          AND EXISTS (
            SELECT 1 FROM ga2.tpermintaan_dtl d
            WHERE d.pmd_pmt_nomor = h.pmt_nomor AND d.pmd_bon = ''
          )
        )
      )
  `;
  const params = [];
  if (cabang && cabang !== "P01") {
    sql += ` AND j.pjh_ke = ?`;
    params.push(cabang);
  }
  sql += ` ORDER BY j.pjh_tanggal DESC, j.pjh_nomor DESC`;
  const [rows] = await db.query(sql, params);
  return rows;
};

const getDetailPengajuanGA = async (pjhNomor) => {
  await ensurePermintaanDana(pjhNomor);

  const [rows] = await db.query(
    `SELECT h.pmt_nomor, d.pmd_nourut, d.pmd_nama, d.pmd_spesifikasi,
      d.pmd_qty_riil, d.pmd_satuan, d.pmd_qty_buyed, d.pmd_nilai,
      d.pmd_nilai_buyed, d.pmd_dana_approved, d.pmd_tanggal_reject, d.pmd_bon,
      d.pmd_kegunaan, (d.pmd_qty_riil * d.pmd_nilai) AS total, d.pmd_verified_buyed,
      h.pmt_buyed, d.pmd_nilai_terpakai, d.pmd_tanggal_approved, d.pmd_tanggal_buyed,
      d.pmd_status_finance,
      j.pjh_jenis_permintaan, j.pjh_nonga,
      d.pmd_cc_kode, d.pmd_dcnama, cc.cc_nama
    FROM ga2.tpermintaan_dtl d
    INNER JOIN ga2.tpermintaan_hdr h ON h.pmt_nomor = d.pmd_pmt_nomor
    LEFT JOIN ga2.tpengajuan2_hdr j ON j.pjh_nomor = h.pmt_pjh_nomor
    LEFT JOIN finance.tcostcenter cc ON cc.cc_kode = d.pmd_cc_kode
    WHERE h.pmt_pjh_nomor = ?
      AND d.pmd_bon = ''
      AND IFNULL(d.pmd_status_finance, '') NOT IN ('CANCEL', 'CLOSE')
    AND NOT EXISTS (
      SELECT 1 FROM finance.tjurnalitem ji
      WHERE ji.jurd_trs IN ('BBK', 'BKK')
      AND ji.jurd_ref = CONCAT('PGJ|', ?, '|', d.pmd_nourut)
    )      
    ORDER BY d.pmd_nourut`,
    [pjhNomor, pjhNomor],
  );
  return rows.map((r) => {
    const isGabrg =
      (r.pjh_jenis_permintaan || "").toUpperCase() === "PERMINTAAN BARANG" &&
      Number(r.pjh_nonga) === 0;
    return {
      pmt: r.pmt_nomor,
      no: r.pmd_nourut,
      pjh: pjhNomor,
      uraian: r.pmd_nama,
      spesifikasi: r.pmd_spesifikasi || "",
      satuan: r.pmd_satuan || "",
      qty: Number(r.pmd_qty_riil),
      harga: Number(r.pmd_nilai),
      total: Number(r.total),
      guna: r.pmd_kegunaan || "",
      verified: true,
      ga: 1,
      cckode: r.pmd_cc_kode || 0,
      ccnama: r.cc_nama || "",
      dcnama: r.pmd_dcnama || "",
      statusFinance: r.pmd_status_finance || "",
      rekkode: "",
      reknama: "",
      edit: 0,
      gabrg: isGabrg ? 1 : 0,
      kdbrg: "",
      mb: "",
      jenis_item: "",
      cab_item: "",
      bpb: "",
      kdsup: "",
      supplier: "",
      bank: "",
      rekening: "",
      atasnama: "",
      dckode: 0,
      pjh_link: "",
    };
  });
};

const updateStatusFinance = async (pmtNomor, nourut, status) => {
  const validStatus = [
    "PENDING",
    "MENUNGGU_PEMBELIAN",
    "BULAN_DEPAN",
    "OTORISASI",
    null,
  ];
  if (!validStatus.includes(status)) throw new Error("Status tidak valid.");

  const [[cur]] = await db.query(
    `SELECT pmd_status_finance FROM ga2.tpermintaan_dtl
     WHERE pmd_pmt_nomor = ? AND pmd_nourut = ?`,
    [pmtNomor, nourut],
  );
  if (!cur) throw new Error("Item permintaan tidak ditemukan.");
  if (["SUDAH_DIPENUHI", "CLOSE", "CANCEL"].includes(cur.pmd_status_finance))
    throw new Error(
      `Item sudah berstatus ${cur.pmd_status_finance}, tidak dapat diubah.`,
    );

  await db.query(
    `UPDATE ga2.tpermintaan_dtl SET pmd_status_finance = ?
     WHERE pmd_pmt_nomor = ? AND pmd_nourut = ?`,
    [status, pmtNomor, nourut],
  );
};

const getListPoExternal = async () => {
  const [rows] = await db.query(`
    SELECT x.Nomor AS nomor, DATE_FORMAT(x.Tanggal, "%d-%m-%Y") AS tanggal, x.SPK AS spk,
           x.Nominal AS nominal, x.Supplier AS supplier
    FROM (
      SELECT h.poe_nomor AS Nomor, h.poe_tanggal AS Tanggal, h.poe_spk_nomor AS SPK,
        h.poe_sup AS Kdsup, u.Sup_nama AS Supplier, h.poe_total AS Nominal,
        (SELECT IFNULL(SUM(c.poed2_nominal),0) FROM tpoexternal_dtl2 c WHERE c.poed2_nomor=h.poe_nomor) AS DP,
        (SELECT IFNULL(SUM(v.voud_total),0) FROM tvoucher_dtl v WHERE v.voud_nota=h.poe_nomor) AS Voucher
      FROM tpoexternal_hdr h
      LEFT JOIN tsupplier u ON u.Sup_kode = h.poe_sup
    ) x
    WHERE (x.Nominal - (x.DP + x.Voucher)) > 0
    ORDER BY x.Tanggal DESC, x.Nomor DESC
  `);
  return rows.map((r) => ({ ...r, nominal: Number(r.nominal) }));
};

const getListVoucher = async () => {
  const [rows] = await db.query(`
    SELECT h.vou_nomor AS nomor, DATE_FORMAT(h.vou_tanggal, "%d-%m-%Y") AS tanggal,
           s.sup_nama AS supplier, h.vou_total AS total
    FROM tvoucher_hdr h
    INNER JOIN tsupplier s ON s.sup_kode = h.vou_sup_kode
    WHERE h.vou_nomor NOT IN (SELECT b.vou_nomor FROM bayar_debet_detail b)
    ORDER BY h.vou_tanggal DESC, h.vou_nomor DESC
  `);
  return rows.map((r) => ({ ...r, total: Number(r.total) }));
};

const getListPermintaanGarmen = async (cabang) => {
  let sql = `
    SELECT h.mb_nomor AS nomor, DATE_FORMAT(h.mb_tanggal, "%d-%m-%Y") AS tanggal, h.mb_jenis AS jenis,
      h.mb_ket AS keterangan, h.mb_priority AS priority, h.mb_cab AS cab,
      h.user_create AS usr, h.mb_bagian AS bagian
    FROM tgarmenmintabeli_hdr h
    WHERE EXISTS (
        SELECT 1
        FROM tgarmenmintabeli_dtl d
        INNER JOIN tgarmenbpb_hdr p ON p.bpb_mb_nomor = d.mbd_nomor
        INNER JOIN tgarmenbpb_dtl x
          ON x.bpbd_nomor = p.bpb_nomor AND x.bpbd_brg_kode = d.mbd_brg_kode
        WHERE d.mbd_nomor = h.mb_nomor
          AND NOT EXISTS (
            SELECT 1 FROM tgarmenmintabeli_dtl2 c
            WHERE c.mbd2_nomor = d.mbd_nomor AND c.mbd2_brg_kode = d.mbd_brg_kode
          )
          AND NOT EXISTS (
            SELECT 1 FROM finance.tkasbonitem2 k
            WHERE k.bond2_bpb_nomor = p.bpb_nomor AND k.bond2_brg_kode = d.mbd_brg_kode
          )
      )
  `;
  const params = [];
  if (cabang === "P01") {
    sql += ` AND (h.mb_mintake = 'P01' OR h.mb_mintake = 'HO' OR h.mb_mintake = 'HO-')`;
  } else if (cabang) {
    sql += ` AND h.mb_mintake = ?`;
    params.push(cabang);
  }
  sql += ` ORDER BY h.mb_tanggal DESC, h.mb_nomor DESC`;

  const [rows] = await db.query(sql, params);
  return rows;
};

const getDetailPermintaanGarmen = async (mbNomor) => {
  const [rows] = await db.query(
    `SELECT h.mb_nomor, h.mb_jenis, h.mb_cab,
      d.mbd_nourut, d.mbd_brg_kode, d.mbd_ket, d.mbd_kegunaan,
      b.brg_satuan,
      IF(IFNULL(b.brg_note,'') = '',
        CONCAT(IFNULL(b.brg_nama,''), ' ', IFNULL(d.mbd_ket,'')),
        CONCAT(IFNULL(b.brg_nama,''), ' - ', b.brg_note, ' ', IFNULL(d.mbd_ket,''))
      ) AS nama,
      p.bpb_nomor, x.bpbd_jumlah,
      d.mbd_cc_kode, d.mbd_dcnama, cc.cc_nama
    FROM tgarmenmintabeli_dtl d
    INNER JOIN tgarmenmintabeli_hdr h ON h.mb_nomor = d.mbd_nomor
    INNER JOIN tgarmenbpb_hdr p ON p.bpb_mb_nomor = d.mbd_nomor
    INNER JOIN tgarmenbpb_dtl x
      ON x.bpbd_nomor = p.bpb_nomor AND x.bpbd_brg_kode = d.mbd_brg_kode
    LEFT JOIN tgarmen_brg b ON b.brg_kode = d.mbd_brg_kode
    LEFT JOIN finance.tcostcenter cc ON cc.cc_kode = d.mbd_cc_kode
    WHERE d.mbd_nomor = ?
      AND NOT EXISTS (
        SELECT 1 FROM tgarmenmintabeli_dtl2 c
        WHERE c.mbd2_nomor = d.mbd_nomor AND c.mbd2_brg_kode = d.mbd_brg_kode
      )
      AND NOT EXISTS (
        SELECT 1 FROM finance.tkasbonitem2 k
        WHERE k.bond2_bpb_nomor = p.bpb_nomor AND k.bond2_brg_kode = d.mbd_brg_kode
      )
    ORDER BY d.mbd_nourut, p.bpb_nomor`,
    [mbNomor],
  );

  return rows.map((r) => ({
    pmt: "",
    no: r.mbd_nourut,
    pjh: r.mb_nomor,
    mb: r.mb_nomor,
    bpb: r.bpb_nomor,
    uraian: r.nama,
    spesifikasi: r.mbd_ket || "",
    satuan: r.brg_satuan || "",
    qty: Number(r.bpbd_jumlah),
    harga: 0,
    total: 0,
    guna: r.mbd_kegunaan || "",
    verified: true,
    ga: 0,
    gabrg: 1,
    kdbrg: r.mbd_brg_kode,
    jenis_item: r.mb_jenis,
    cab_item: r.mb_cab,
    rekkode: "",
    reknama: "",
    cckode: r.mbd_cc_kode || 0,
    ccnama: r.cc_nama || "",
    dcnama: r.mbd_dcnama || "",
    kdsup: "",
    supplier: "",
    bank: "",
    rekening: "",
    atasnama: "",
    edit: 0,
    pjh_link: r.mb_nomor,
    dckode: 0,
  }));
};

const getListInvoiceGarmen = async () => {
  const [rows] = await db.query(`
    SELECT h.iv_jenis AS jenis, h.iv_nomor AS invoice, DATE_FORMAT(h.iv_tanggal, "%d-%m-%Y") AS tanggal,
      (SELECT IFNULL(bpb_po_nomor,"") FROM tgarmenbpb_hdr b WHERE b.bpb_nomor=h.iv_bpb_nomor LIMIT 1) AS nopo,
      h.iv_bpb_nomor AS nobpb
    FROM tgarmeniv_hdr h
    WHERE h.iv_bbk = ""
    ORDER BY h.iv_tanggal DESC, h.iv_nomor DESC
  `);
  return rows;
};

const getDetailInvoiceGarmen = async (ivNomor) => {
  const [rows] = await db.query(
    `SELECT h.*, d.*, b.brg_satuan, m.bpb_cab AS cab, s.sup_nama,
      IF(IFNULL(b.brg_note,'') = '',
         b.brg_nama,
         CONCAT(IFNULL(b.brg_nama,''), ' - ', b.brg_note)
      ) AS nama
    FROM tgarmeniv_dtl d
    LEFT JOIN tgarmeniv_hdr h ON h.iv_nomor = d.ivd_nomor
    LEFT JOIN tgarmenbpb_hdr m ON m.bpb_nomor = h.iv_bpb_nomor
    LEFT JOIN tgarmen_brg b ON b.brg_kode = d.ivd_brg_kode
    LEFT JOIN tsupplier s ON s.sup_kode = h.iv_sup_kode
    WHERE d.ivd_nomor = ?
    ORDER BY d.ivd_nourut`,
    [ivNomor],
  );

  return rows.map((r) => {
    const qty = Number(r.ivd_jumlah);
    const harga = Number(r.ivd_harga);
    return {
      mb: "",
      no: r.ivd_nourut,
      pjh: r.ivd_nomor,
      uraian: r.nama,
      kdbrg: r.ivd_brg_kode,
      spesifikasi: r.ivd_ket || "",
      satuan: r.brg_satuan || "",
      qty,
      harga,
      total: qty * harga,
      guna: r.ivd_kegunaan || "",
      verified: true,
      ga: 0,
      gabrg: 1,
      jenis_item: r.iv_jenis,
      cab_item: r.cab,
      bpb: "",
      kdsup: r.iv_sup_kode,
      supplier: r.sup_nama,
      rekkode: "",
      reknama: "",
      cckode: 0,
      ccnama: "",
      dcnama: "",
      bank: "",
      rekening: "",
      atasnama: "",
      edit: 0,
      pjh_link: r.ivd_nomor,
      dckode: 0,
      pmt: "",
    };
  });
};

// Pembuatan supplier lewat satu pintu (cek nama kembar + lock kode) di supplierService
const createSupplier = (data, user) => supplierService.create(data, user);

module.exports = {
  getFormData,
  getAccountOptions,
  getAllAccounts,
  saveData,
  cekBatasPenyelesaian,
  getAccountByKode,
  getCostCenterOptions,
  getDcOptions,
  getSupplierOptions,
  getListPengajuanGA,
  getDetailPengajuanGA,
  getListPoExternal,
  getListVoucher,
  getListPermintaanGarmen,
  getDetailPermintaanGarmen,
  getListInvoiceGarmen,
  getDetailInvoiceGarmen,
  createSupplier,
  updateStatusFinance,
};
