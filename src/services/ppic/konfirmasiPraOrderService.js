const db = require("../../config/database");
const praOrderFormService = require("../penjualan/praOrderFormService");

// ─────────────────────────────────────────────────────────
// Divisi yang TIDAK butuh konfirmasi PPIC sama sekali — sama
// persis daftar isDivisiTanpaCekPpic di praOrderFormService.
// convertToMintaHarga. Pra Order dari divisi ini otomatis
// dikecualikan dari antrian konfirmasi.
// ─────────────────────────────────────────────────────────
const DIVISI_TANPA_KONFIRMASI = ["MMT"];

// Bagian yang boleh konfirmasi semua divisi (Sanggup / Ready), selain ADMIN
const BAGIAN_BEBAS_KONFIRMASI = ["AUDIT", "EDP", "DIREKSI"];

// TAMBAHAN di atas aturan bagian lama: role RBAC (trbac_user_role) yang boleh
// konfirmasi. user_bagian di tuser tidak selalu mengikuti posisi/jabatan
// terbaru, sedangkan role di trbac disinkron dari HRD. Syarat lama tetap
// berlaku; lolos bila salah satunya terpenuhi.
const ROLE_KONFIRMASI_PPIC = [
  "PPIC_SPV_PPIC",
  "PPIC_STF_PPIC",
  "PRD_MGR_PRODUKSI",
];
const ROLE_KONFIRMASI_SPANDUK = ["PRD3_SPV_FINISHING_QC_DAN_GUDANG"];

const punyaRoleKonfirmasi = async (userKode, cabang, daftarRole) => {
  const cab = String(cabang || "").trim() || "HO-";
  const [rows] = await db.query(
    `SELECT 1
     FROM trbac_user_role ur
     JOIN trbac_role r ON r.role_kode = ur.ur_role_kode AND r.role_aktif = 1
     WHERE ur.ur_user_kode = ?
       AND ur.ur_role_kode IN (?)
       AND (ur.ur_cabang = '*' OR ur.ur_cabang = ?)
       AND (ur.ur_berlaku_dari IS NULL OR ur.ur_berlaku_dari <= CURDATE())
       AND (ur.ur_berlaku_sampai IS NULL OR ur.ur_berlaku_sampai >= CURDATE())
     LIMIT 1`,
    [userKode, daftarRole, cab],
  );
  return rows.length > 0;
};

const assertBagianDivisi = async (divisi, bagian, userKode, cabang) => {
  if (String(userKode || "").toUpperCase() === "ADMIN") return;
  const b = String(bagian || "").toUpperCase();
  if (BAGIAN_BEBAS_KONFIRMASI.includes(b)) return;
  const spanduk = Number(divisi) === 1;
  // syarat lama: bagian di tuser
  if (spanduk ? b === "PRODUKSI" : b === "PPIC") return;
  // tambahan: role di trbac
  const daftarRole = spanduk ? ROLE_KONFIRMASI_SPANDUK : ROLE_KONFIRMASI_PPIC;
  if (await punyaRoleKonfirmasi(userKode, cabang, daftarRole)) return;
  throw new Error(
    spanduk
      ? "Pra Order Spanduk hanya bisa dikonfirmasi oleh bagian PRODUKSI."
      : "Pra Order ini hanya bisa dikonfirmasi oleh bagian PPIC.",
  );
};

// Cabang -> divisi yang boleh dilihat/dikonfirmasi. Cabang di luar peta ini
// (HO-, kosong, dst) tidak dibatasi; ADMIN dan BAGIAN_BEBAS_KONFIRMASI juga bebas.
const DIVISI_PER_CABANG = { P02: [1], P01: [4], P04: [4], P05: [5] };

const WORKSHOP_VALID = ["P01", "P02", "P04", "P05"];

const divisiBolehUser = (user) => {
  if (!user) return null;
  if (String(user.kode || "").toUpperCase() === "ADMIN") return null;
  if (BAGIAN_BEBAS_KONFIRMASI.includes(String(user.bagian || "").toUpperCase()))
    return null;
  return DIVISI_PER_CABANG[String(user.cabang || "").toUpperCase()] ?? null;
};

const assertDivisiCabang = (divisi, user) => {
  const boleh = divisiBolehUser(user);
  if (boleh && !boleh.includes(Number(divisi))) {
    throw new Error("Pra Order ini bukan untuk divisi cabang Anda.");
  }
};

// --- BROWSE: daftar Pra Order yang butuh/sudah dikonfirmasi PPIC ---
const getBrowse = async (
  { startDate, endDate, divisi, status, workshop },
  user,
) => {
  const params = [];
  const phDivisi = DIVISI_TANPA_KONFIRMASI.map(() => "?").join(", ");
  let where = `WHERE UPPER(IFNULL(v.Divisi, '')) NOT IN (${phDivisi})`;
  params.push(...DIVISI_TANPA_KONFIRMASI);

  if (startDate && endDate) {
    where += ` AND h.pro_tanggal BETWEEN ? AND ?`;
    params.push(startDate, endDate);
  }
  if (divisi && divisi !== "0") {
    where += ` AND h.pro_divisi = ?`;
    params.push(divisi);
  }
  // Default: cuma yang PENDING (perlu tindakan). Kirim status=ALL untuk
  // lihat semua, atau status spesifik (SANGGUP/TIDAK SANGGUP) untuk histori.
  if (!status || status === "PENDING") {
    where += ` AND h.pro_status_ppic = 'PENDING'`;
  } else if (status !== "ALL") {
    where += ` AND h.pro_status_ppic = ?`;
    params.push(status);
  }

  // Filter workshop: P01/P02/P04/P05, atau KOSONG untuk yang belum diisi
  const ws = String(workshop || "")
    .trim()
    .toUpperCase();
  if (ws === "KOSONG") {
    where += ` AND (h.pro_workshop IS NULL OR TRIM(h.pro_workshop) = '')`;
  } else if (WORKSHOP_VALID.includes(ws)) {
    where += ` AND UPPER(TRIM(h.pro_workshop)) = ?`;
    params.push(ws);
  }

  const boleh = divisiBolehUser(user);
  if (boleh) {
    where += ` AND h.pro_divisi IN (${boleh.map(() => "?").join(", ")})`;
    params.push(...boleh);
  }

  const [rows] = await db.query(
    `SELECT
       h.pro_nomor AS Nomor,
       v.Divisi AS Divisi,
       h.pro_workshop AS Workshop,
       DATE_FORMAT(h.pro_tanggal, '%Y-%m-%d') AS Tanggal,
       h.pro_cus_kode AS CusKode,
       h.pro_cus_nama AS Customer,
       s.sal_nama AS Sales,
       h.pro_nama_pekerjaan AS NamaPekerjaan,
       IF(
         h.pro_divisi = 1,
         bsp.Bhn_Name,
         (SELECT GROUP_CONCAT(m.bj_nama SEPARATOR ' / ')
          FROM tpraorder_bahan b
          LEFT JOIN tbahan_jenis m ON m.bj_kode = b.prob_bahan_kode
          WHERE b.prob_pro_nomor = h.pro_nomor)
       ) AS Bahan,
       IF(h.pro_divisi = 1, h.pro_bahan_status, h.pro_status_bahan) AS StatusBahan,
       h.pro_qty_rencana AS QtyRencana,
       h.pro_jml_desain AS JmlDesain,
       h.pro_panjang AS Panjang,
       h.pro_lebar AS Lebar,
       REPLACE(REPLACE(IFNULL(h.pro_ukuran_bebas, ''), CHAR(13), ' '), CHAR(10), ' ') AS KetUkuran,
       h.pro_finishing AS Finishing,
       DATE_FORMAT(h.pro_tgl_kirim, '%Y-%m-%d') AS TglKirim,
       DATE_FORMAT(h.pro_tgl_so_estimasi, '%Y-%m-%d') AS TglEstimasiSO,
       DATE_FORMAT(h.pro_tgl_map, '%Y-%m-%d') AS TglEstimasiMAP,
       h.pro_status_ppic AS StatusPpic,
       h.pro_catatan_ppic AS CatatanPpic,
       h.pro_syarat_ketentuan AS SyaratKetentuan,
       h.pro_status AS Status,
       h.pro_mh_nomor AS NomorMH,
       DATE_FORMAT(h.date_create, '%Y-%m-%d %H:%i') AS Created,
       h.user_create AS UserCreate
     FROM tpraorder_hdr h
     LEFT JOIN tdivisi v ON v.kode = h.pro_divisi
     LEFT JOIN tsales s ON s.sal_kode = h.pro_sal_kode
     LEFT JOIN tbahan bsp ON bsp.Bhn_kode = h.pro_brg_kode
     ${where}
     ORDER BY h.pro_tanggal DESC, h.pro_nomor DESC`,
    params,
  );
  return rows;
};

// --- DETAIL/PREVIEW: dipakai panel konfirmasi ---
// Reuse getById dari praOrderFormService — sama persis struktur data
// (header + bahan + ukuran + gambar) yang dipakai form Pra Order,
// supaya preview di sisi PPIC 1:1 dengan apa yang MO input.
const getDetail = async (nomor, user) => {
  const data = await praOrderFormService.getById(nomor);
  assertDivisiCabang(data.pro_divisi, user);
  data.BahanSpandukStok = null;
  if (Number(data.pro_divisi) === 1 && data.pro_brg_kode) {
    const [[st]] = await db.query(
      `SELECT IFNULL(SUM(mst_stok_in - mst_stok_out), 0) AS stok
       FROM tmasterstok_bahan
       WHERE mst_aktif = 'Y' AND mst_brg_kode = ?`,
      [data.pro_brg_kode],
    );
    data.BahanSpandukStok = Number(st.stok) || 0;
  }
  return data;
};

// --- KONFIRMASI KESANGGUPAN ---
const confirmKesanggupan = async (
  nomor,
  status,
  catatan,
  userKode,
  {
    tglSoEstimasi,
    tglMap,
    bagian,
    cabang,
    syaratKetentuan,
    kirim,
    kirimKet,
  } = {},
) => {
  if (!["SANGGUP", "TIDAK SANGGUP"].includes(status)) {
    throw new Error("Status konfirmasi tidak valid.");
  }
  if (status === "TIDAK SANGGUP" && !catatan?.trim()) {
    throw new Error("Catatan wajib diisi untuk status Tidak Sanggup.");
  }
  if (status === "SANGGUP" && (!tglSoEstimasi || !tglMap)) {
    throw new Error(
      "Tanggal Estimasi SO dan Estimasi MAP wajib diisi untuk status Sanggup.",
    );
  }
  const [[hdr]] = await db.query(
    `SELECT pro_divisi, pro_bahan_status FROM tpraorder_hdr WHERE pro_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw new Error("Pra Order tidak ditemukan.");
  await assertBagianDivisi(hdr.pro_divisi, bagian, userKode, cabang);
  assertDivisiCabang(hdr.pro_divisi, { kode: userKode, bagian, cabang });
  if (
    status === "SANGGUP" &&
    Number(hdr.pro_divisi) === 1 &&
    String(tglSoEstimasi) < String(tglMap)
  ) {
    throw new Error(
      "Estimasi Tanggal SO tidak boleh lebih awal dari Estimasi Tanggal MAP.",
    );
  }
  if (
    status === "SANGGUP" &&
    Number(hdr.pro_divisi) === 1 &&
    !hdr.pro_bahan_status
  ) {
    throw new Error(
      "Status bahan Spanduk wajib dikonfirmasi (READY / TIDAK READY) sebelum Sanggup.",
    );
  }
  if (status === "SANGGUP") {
    const sk = String(syaratKetentuan ?? "").trim();
    if (sk.length > 500) {
      throw new Error("Syarat & Ketentuan maksimal 500 karakter.");
    }
    if (!["CLOSED", "PARSIAL"].includes(kirim)) {
      throw new Error("Pilih pengiriman: Closed atau Parsial.");
    }
    const ketKirim = kirim === "PARSIAL" ? String(kirimKet ?? "").trim() : "";
    if (kirim === "PARSIAL" && !ketKirim) {
      throw new Error("Keterangan wajib diisi untuk pengiriman Parsial.");
    }
    if (ketKirim.length > 255) {
      throw new Error("Keterangan kirim maksimal 255 karakter.");
    }
    // Disimpan sebelum setStatusPpic: kalau setStatusPpic gagal, order masih
    // PENDING dan nilai tertimpa saat konfirmasi ulang. Filter PENDING mencegah
    // data order yang sudah dikonfirmasi tertimpa lewat pemanggilan API langsung.
    await db.query(
      `UPDATE tpraorder_hdr
       SET pro_syarat_ketentuan = ?, pro_kirim = ?, pro_kirim_ket = ?
       WHERE pro_nomor = ? AND pro_status_ppic = 'PENDING'`,
      [sk, kirim, ketKirim, nomor],
    );
  }
  await praOrderFormService.setStatusPpic(nomor, status, catatan, userKode, {
    tglSoEstimasi,
    tglMap,
  });
  return true;
};

// --- KONFIRMASI STATUS PER BAHAN (opsional, dipanggil dari panel detail) ---
const confirmStatusBahan = async (probId, status, user) => {
  const [[row]] = await db.query(
    `SELECT h.pro_divisi
     FROM tpraorder_bahan b
     JOIN tpraorder_hdr h ON h.pro_nomor = b.prob_pro_nomor
     WHERE b.prob_id = ?`,
    [probId],
  );
  if (!row) throw new Error("Bahan Pra Order tidak ditemukan.");
  assertDivisiCabang(row.pro_divisi, user);
  await praOrderFormService.setStatusBahan(probId, status);
  return true;
};

// --- KONFIRMASI STATUS BAHAN SPANDUK (level header, 1 bahan per pra order) ---
const confirmStatusBahanSpanduk = async (
  nomor,
  status,
  userKode,
  bagian,
  estDatang,
  cabang,
  brgKodePilih,
) => {
  if (!["READY", "TIDAK READY"].includes(status)) {
    throw new Error("Status bahan tidak valid.");
  }
  let est = null;
  if (status === "TIDAK READY") {
    est = String(estDatang ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(est) || Number.isNaN(Date.parse(est))) {
      throw new Error(
        "Estimasi kedatangan bahan wajib diisi untuk status Tidak Ready.",
      );
    }
  }
  const [[hdr]] = await db.query(
    `SELECT pro_divisi, pro_brg_kode, pro_mh_nomor
     FROM tpraorder_hdr WHERE pro_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw new Error("Pra Order tidak ditemukan.");
  if (Number(hdr.pro_divisi) !== 1) {
    throw new Error("Konfirmasi bahan ini hanya untuk divisi Spanduk.");
  }
  await assertBagianDivisi(hdr.pro_divisi, bagian, userKode, cabang);
  assertDivisiCabang(hdr.pro_divisi, { kode: userKode, bagian, cabang });
  if (hdr.pro_mh_nomor) {
    throw new Error("Pra Order sudah dikonversi ke Minta Harga.");
  }
  // Marketing boleh mengosongkan Kebutuhan Bahan. Bila kosong, konfirmator
  // memilih bahan master di sini; bila sudah terisi, pilihan Marketing
  // dipertahankan.
  let brgKode = hdr.pro_brg_kode || null;
  if (!brgKode) {
    brgKode = String(brgKodePilih ?? "").trim();
    if (!brgKode) {
      throw new Error(
        "Pilih bahan master dulu sebelum konfirmasi status bahan.",
      );
    }
    const [[ada]] = await db.query(
      `SELECT 1 AS ok FROM tbahan
       WHERE Bhn_kode = ? AND ${praOrderFormService.SQL_BAHAN_SPANDUK}`,
      [brgKode],
    );
    if (!ada) throw new Error("Bahan tidak valid untuk Divisi Spanduk.");
  }
  await db.query(
    `UPDATE tpraorder_hdr
     SET pro_brg_kode = IFNULL(NULLIF(pro_brg_kode, ''), ?),
         pro_bahan_status = ?, pro_bahan_est_datang = ?,
         pro_bahan_user = ?, pro_bahan_tgl = NOW()
     WHERE pro_nomor = ?`,
    [brgKode, status, est, userKode, nomor],
  );
  return true;
};

// --- LOOKUP DIVISI (untuk dropdown filter) ---
// Sama pola dengan comment di PraOrderView.vue — buang kode "6" (FIT U).
const getDivisi = async (user) => {
  const boleh = divisiBolehUser(user);
  const params = [];
  let sql = `SELECT kode AS Kode, Divisi AS Nama FROM tdivisi WHERE kode <> 6`;
  if (boleh) {
    sql += ` AND kode IN (${boleh.map(() => "?").join(", ")})`;
    params.push(...boleh);
  }
  sql += ` ORDER BY kode`;
  const [rows] = await db.query(sql, params);
  return rows;
};

module.exports = {
  getBrowse,
  getDetail,
  confirmKesanggupan,
  confirmStatusBahan,
  confirmStatusBahanSpanduk,
  getDivisi,
};
