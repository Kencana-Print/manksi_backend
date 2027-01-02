const db = require("../../config/database");
const { getHariLibur } = require("../hariLiburService");
const hitung = require("./upahCetakHitung");
const hitungQrg = require("./upahQuiringHitung");
const hitungJht = require("./upahJahitHitung");
const hitungLpt = require("./upahLipatHitung");
const {
  adalahSuperadmin,
  bolehLihatSemuaCabang,
  cabangUser,
  norm,
} = require("./lhk/lhkCommon");

// ============================================================
// Upah Borongan (menu 2003) — FORM SERVICE
//  - buat periode = header + tarik LHK + hitung, satu transaksi
//  - hitung ulang = upsert per (periode, NIK); potongan tidak tersentuh
//  - status DRAFT -> POTONGAN -> FINAL; LHK dikunci mulai POTONGAN
//  - tarif dibaca dari snapshot periode (disegarkan hanya saat DRAFT)
// ============================================================

const T = {
  hdr: "tupah_periode",
  lhkPeriode: "tupah_periode_lhk",
  orang: "tupah_periode_orang",
  hari: "tupah_periode_hari",
  potongan: "tupah_periode_potongan",
  cetakHari: "tupah_cetak_hari",
  cetakDtl: "tupah_cetak_dtl",
  quiringDtl: "tupah_quiring_dtl",
  jahitDtl: "tupah_jahit_dtl",
  lipatDtl: "tupah_lipat_dtl",
};

const KODE_DIVISI = {
  CETAK: "CTK",
  QUIRING: "QRG",
  JAHIT: "JHT",
  LIPAT: "LPT",
};
const DIVISI_TERSEDIA = ["CETAK", "QUIRING", "JAHIT", "LIPAT"];
// Cabang yang boleh punya periode, per divisi. Tambah di sini bila divisi
// lain atau cabang lain ikut.
const CABANG_TERSEDIA = {
  CETAK: ["P02"],
  QUIRING: ["P02"],
  JAHIT: ["P02"],
  LIPAT: ["P02"],
};
const JENIS_POTONGAN = [
  "BPJS",
  "SALAH_TRANSFER",
  "CASH",
  "KAS",
  "KAS_BS",
  "KOPERASI",
  "TABUNGAN",
  "LAINNYA",
];
const MAKS_HARI_PERIODE = 31;
const MAKS_NOMINAL = 99999999.99;
const REGEX_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

const galat = (pesan, status = 400) => {
  const e = new Error(pesan);
  e.statusCode = status;
  return e;
};

// tabel berkolasi latin1: karakter di luar latin1 diganti "?"
const bersih = (s, max) =>
  String(s || "")
    .replace(/[^\u0000-ÿ]/g, "?")
    .trim()
    .slice(0, max);

const bacaTanggal = (v, label) => {
  const s = String(v || "").trim();
  const d = new Date(`${s}T00:00:00Z`);
  if (!REGEX_TANGGAL.test(s) || Number.isNaN(d.getTime())) {
    throw galat(`${label} tidak valid (format YYYY-MM-DD)`);
  }
  if (d.toISOString().slice(0, 10) !== s) {
    throw galat(`${label} tidak valid`);
  }
  return s;
};

const bacaPeriode = (body) => {
  const tglAwal = bacaTanggal(body?.tglAwal, "Tanggal awal");
  const tglAkhir = bacaTanggal(body?.tglAkhir, "Tanggal akhir");
  if (tglAwal > tglAkhir) {
    throw galat("Tanggal awal tidak boleh lebih besar dari tanggal akhir");
  }
  const jumlahHari = hitung.daftarTanggal(tglAwal, tglAkhir).length;
  if (jumlahHari > MAKS_HARI_PERIODE) {
    throw galat(`Periode maksimal ${MAKS_HARI_PERIODE} hari`);
  }
  return { tglAwal, tglAkhir, keterangan: bersih(body?.keterangan, 200) };
};

const sisip = async (q, sql, baris) => {
  if (baris.length > 0) {
    await q.query(sql, [baris]);
  }
};

// ── Akses ───────────────────────────────────────────────────────────────────

const pastikanCabang = (pabKode, user, tulis) => {
  if (adalahSuperadmin(user)) {
    return;
  }
  if (!tulis && bolehLihatSemuaCabang(user)) {
    return;
  }
  if (norm(pabKode) !== cabangUser(user)) {
    throw galat("Periode ini bukan milik cabang Anda", 403);
  }
};

const muatPeriode = async (
  q,
  id,
  user,
  { kunci = false, tulis = true } = {},
) => {
  const idNum = Number(id);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    throw galat("Id periode tidak valid");
  }
  const [[h]] = await q.query(
    `SELECT upr_id, upr_nomor, upr_divisi, upr_pab_kode, upr_status,
            DATE_FORMAT(upr_tgl_awal, '%Y-%m-%d') AS tgl_awal,
            DATE_FORMAT(upr_tgl_akhir, '%Y-%m-%d') AS tgl_akhir,
            upr_tarif_snapshot, upr_total_meter, upr_total_bruto,
            upr_dihitung_date
     FROM ${T.hdr} WHERE upr_id = ? ${kunci ? "FOR UPDATE" : ""}`,
    [idNum],
  );
  if (!h) {
    throw galat("Periode tidak ditemukan", 404);
  }
  pastikanCabang(h.upr_pab_kode, user, tulis);
  return {
    id: h.upr_id,
    nomor: h.upr_nomor,
    divisi: h.upr_divisi,
    cabang: norm(h.upr_pab_kode),
    status: h.upr_status,
    tglAwal: h.tgl_awal,
    tglAkhir: h.tgl_akhir,
    snapshot: h.upr_tarif_snapshot,
    totalMeter: Number(h.upr_total_meter) || 0,
    totalBruto: Number(h.upr_total_bruto) || 0,
    sudahDihitung: h.upr_dihitung_date !== null,
  };
};

const pastikanDraft = (h) => {
  if (h.status !== "DRAFT") {
    throw galat(
      `Periode ${h.nomor} berstatus ${h.status}, hanya DRAFT yang bisa diubah`,
      409,
    );
  }
};

// ── Tarif ───────────────────────────────────────────────────────────────────

const ambilTarif = async (q, divisi, tgl) => {
  const [[h]] = await q.query(
    `SELECT uth_id, uth_lembur_per_jam, uth_lembur_pengali_libur, uth_uang_makan,
            uth_min_jam_lembur_makan, uth_min_hadir_premi, uth_target_m_periode,
            uth_faktor_pendek, uth_ambang_pendek_m, uth_pengali_pool_libur
     FROM tupah_tarif_hdr
     WHERE uth_divisi = ? AND uth_berlaku_mulai <= ?
     ORDER BY uth_berlaku_mulai DESC LIMIT 1`,
    [divisi, tgl],
  );
  if (!h) {
    throw galat(
      `Belum ada tarif ${divisi} yang berlaku pada ${tgl}. Isi dulu di menu Tarif Upah Borongan`,
    );
  }
  const n = Number;
  const [plangkan] = await q.query(
    `SELECT utp_jumlah, utp_lebar, utp_tarif FROM tupah_tarif_plangkan
     WHERE utp_uth_id = ?`,
    [h.uth_id],
  );
  const [bonus] = await q.query(
    `SELECT utb_dari_m, utb_tarif FROM tupah_tarif_bonus WHERE utb_uth_id = ?`,
    [h.uth_id],
  );
  const [status] = await q.query(
    `SELECT uts_status, uts_bulan, uts_tarif, uts_subsidi FROM tupah_tarif_status
     WHERE uts_uth_id = ?`,
    [h.uth_id],
  );
  const [premi] = await q.query(
    `SELECT utm_tahun_mulai, utm_premi FROM tupah_tarif_premi WHERE utm_uth_id = ?`,
    [h.uth_id],
  );
  const [hasil] = await q.query(
    `SELECT uta_jenis, uta_tarif FROM tupah_tarif_hasil WHERE uta_uth_id = ?`,
    [h.uth_id],
  );
  const [jahit] = await q.query(
    `SELECT utj_jenis, utj_dari, utj_tarif FROM tupah_tarif_jahit
     WHERE utj_uth_id = ? ORDER BY utj_jenis, utj_dari`,
    [h.uth_id],
  );
  return {
    id: h.uth_id,
    hdr: {
      lemburPerJam: n(h.uth_lembur_per_jam),
      lemburPengaliLibur: n(h.uth_lembur_pengali_libur),
      uangMakan: n(h.uth_uang_makan),
      minJamLemburMakan: n(h.uth_min_jam_lembur_makan),
      minHadirPremi: n(h.uth_min_hadir_premi),
      targetM: n(h.uth_target_m_periode),
      faktorPendek: n(h.uth_faktor_pendek),
      ambangPendekM: n(h.uth_ambang_pendek_m),
      pengaliPoolLibur: n(h.uth_pengali_pool_libur),
    },
    plangkan: plangkan.map((r) => ({
      jumlah: n(r.utp_jumlah),
      lebar: n(r.utp_lebar),
      tarif: n(r.utp_tarif),
    })),
    bonus: bonus.map((r) => ({
      dariM: n(r.utb_dari_m),
      tarif: n(r.utb_tarif),
    })),
    status: status.map((r) => ({
      status: r.uts_status,
      bulan: n(r.uts_bulan),
      tarif: n(r.uts_tarif),
      subsidi: n(r.uts_subsidi),
    })),
    premi: premi.map((r) => ({
      tahunMulai: n(r.utm_tahun_mulai),
      premi: n(r.utm_premi),
    })),
    hasil: hasil.map((r) => ({ jenis: r.uta_jenis, tarif: n(r.uta_tarif) })),
    jahit: jahit.map((r) => ({
      jenis: r.utj_jenis,
      dari: n(r.utj_dari),
      tarif: n(r.utj_tarif),
    })),
  };
};

const bacaSnapshot = (teks) => {
  let t;
  try {
    t = JSON.parse(teks);
  } catch {
    throw galat("Snapshot tarif periode rusak, hitung ulang saat DRAFT", 409);
  }
  if (!t?.hdr || !Array.isArray(t.plangkan) || !Array.isArray(t.bonus)) {
    throw galat("Snapshot tarif periode tidak lengkap", 409);
  }
  return t;
};

// ── Kumpulkan data sumber lalu hitung (tanpa menulis) ───────────────────────

// LHK sumber periode DRAFT, per divisi. Quiring mengambil dua jenis sekaligus:
// LHK Quiring (oven, jemuran, potong tambahan, orang) dan LHK Koli (colly).
// Keduanya tidak punya status approval, semua yang ada di cabang dan rentang
// tanggal ikut.
const lhkCetakDraft = async (q, h) => {
  const [rows] = await q.query(
    `SELECT lch_nomor AS nomor, DATE_FORMAT(lch_tanggal, '%Y-%m-%d') AS tgl
     FROM tlhk_cetak_hdr
     WHERE lch_tanggal BETWEEN ? AND ?
       AND UPPER(TRIM(lch_pab_kode)) = ?
       AND lch_apv_status IN ('', 'Y')
     ORDER BY lch_tanggal, lch_nomor`,
    [h.tglAwal, h.tglAkhir, h.cabang],
  );
  return rows;
};

const lhkQuiringDraft = async (q, h) => {
  const [qrg] = await q.query(
    `SELECT lqh_nomor AS nomor, DATE_FORMAT(lqh_tanggal, '%Y-%m-%d') AS tgl
     FROM tlhk_quiring_hdr
     WHERE lqh_tanggal BETWEEN ? AND ? AND UPPER(TRIM(lqh_pab_kode)) = ?
     ORDER BY lqh_tanggal, lqh_nomor`,
    [h.tglAwal, h.tglAkhir, h.cabang],
  );
  const [koli] = await q.query(
    `SELECT lkh_nomor AS nomor, DATE_FORMAT(lkh_tanggal, '%Y-%m-%d') AS tgl
     FROM tlhk_koli_hdr
     WHERE lkh_tanggal BETWEEN ? AND ? AND UPPER(TRIM(lkh_pab_kode)) = ?
     ORDER BY lkh_tanggal, lkh_nomor`,
    [h.tglAwal, h.tglAkhir, h.cabang],
  );
  return [
    ...qrg.map((r) => ({ ...r, jenis: "QUIRING" })),
    ...koli.map((r) => ({ ...r, jenis: "KOLI" })),
  ];
};

// Periode non-DRAFT menyimpan nomor LHK saja; jenisnya dicari lagi
const tandaiJenisQuiring = async (q, rows) => {
  if (rows.length === 0) {
    return rows;
  }
  const [qrg] = await q.query(
    `SELECT lqh_nomor AS nomor FROM tlhk_quiring_hdr WHERE lqh_nomor IN (?)`,
    [rows.map((r) => r.nomor)],
  );
  const adaQuiring = new Set(qrg.map((r) => r.nomor));
  return rows.map((r) => ({
    ...r,
    jenis: adaQuiring.has(r.nomor) ? "QUIRING" : "KOLI",
  }));
};

// LHK Jahit tidak punya status approval: semua LHK cabang dalam rentang ikut
const lhkJahitDraft = async (q, h) => {
  const [rows] = await q.query(
    `SELECT ljh_nomor AS nomor, DATE_FORMAT(ljh_tanggal, '%Y-%m-%d') AS tgl
     FROM tlhk_jahit_hdr
     WHERE ljh_tanggal BETWEEN ? AND ? AND UPPER(TRIM(ljh_pab_kode)) = ?
     ORDER BY ljh_tanggal, ljh_nomor`,
    [h.tglAwal, h.tglAkhir, h.cabang],
  );
  return rows;
};

// LHK Lipat tidak punya status approval: semua LHK cabang dalam rentang ikut
const lhkLipatDraft = async (q, h) => {
  const [rows] = await q.query(
    `SELECT llh_nomor AS nomor, DATE_FORMAT(llh_tanggal, '%Y-%m-%d') AS tgl
     FROM tlhk_lipat_hdr
     WHERE llh_tanggal BETWEEN ? AND ? AND UPPER(TRIM(llh_pab_kode)) = ?
     ORDER BY llh_tanggal, llh_nomor`,
    [h.tglAwal, h.tglAkhir, h.cabang],
  );
  return rows;
};

const ambilLhk = async (q, h) => {
  const quiring = h.divisi === "QUIRING";
  if (h.status === "DRAFT") {
    const ambilDraft = {
      CETAK: lhkCetakDraft,
      QUIRING: lhkQuiringDraft,
      JAHIT: lhkJahitDraft,
      LIPAT: lhkLipatDraft,
    }[h.divisi];
    const rows = await ambilDraft(q, h);
    if (rows.length > 0) {
      const [dipakai] = await q.query(
        `SELECT l.upl_lhk_nomor AS lhk, p.upr_nomor AS periode
         FROM ${T.lhkPeriode} l
         JOIN ${T.hdr} p ON p.upr_id = l.upl_upr_id
         WHERE l.upl_divisi = ? AND l.upl_upr_id <> ? AND l.upl_lhk_nomor IN (?)
         LIMIT 1`,
        [h.divisi, h.id, rows.map((r) => r.nomor)],
      );
      if (dipakai.length > 0) {
        throw galat(
          `LHK ${dipakai[0].lhk} sudah dipakai periode ${dipakai[0].periode}`,
          409,
        );
      }
    }
    return rows;
  }
  const [rows] = await q.query(
    `SELECT upl_lhk_nomor AS nomor, DATE_FORMAT(upl_tanggal, '%Y-%m-%d') AS tgl
     FROM ${T.lhkPeriode} WHERE upl_upr_id = ? ORDER BY upl_tanggal, upl_lhk_nomor`,
    [h.id],
  );
  return quiring ? tandaiJenisQuiring(q, rows) : rows;
};

// Karyawan (HRD), absensi, lembur, pengecualian status, dan hari libur untuk
// sekumpulan NIK: dipakai Cetak dan Quiring.
const muatPendukung = async (q, h, semuaNik) => {
  const peringatan = [];

  const karyawan = new Map();
  const kodeKeNik = new Map();
  if (semuaNik.length > 0) {
    const [kar] = await q.query(
      `SELECT kar_nik AS nik, kar_nama AS nama, kar_kode_absensi AS kode,
              kar_rekeningbank AS rekening,
              DATE_FORMAT(kar_tgl_masuk, '%Y-%m-%d') AS tgl_masuk,
              kar_sistem_gaji AS sistem_gaji
       FROM hrd2.tkaryawan WHERE kar_nik IN (?)`,
      [semuaNik],
    );
    for (const k of kar) {
      const nik = String(k.nik).trim();
      const masuk =
        k.tgl_masuk && !String(k.tgl_masuk).startsWith("0000")
          ? k.tgl_masuk
          : null;
      karyawan.set(nik, {
        nama: String(k.nama || "").trim(),
        rekening: String(k.rekening || "").trim(),
        tglMasuk: masuk,
        sistemGaji: k.sistem_gaji,
      });
      const kode = String(k.kode || "").trim();
      if (kode) {
        kodeKeNik.set(kode, nik);
      }
    }
  }

  const scan = new Set();
  if (kodeKeNik.size > 0) {
    const [absen] = await q.query(
      `SELECT a.nik AS kode, DATE_FORMAT(a.tanggal, '%Y-%m-%d') AS tgl,
              CASE WHEN a.scan1 IS NULL THEN 0
                   WHEN TIME(a.scan1) = '00:00:00' THEN 0
                   ELSE 1 END AS ada
       FROM hrd2.tabsensi a
       WHERE a.nik IN (?) AND a.tanggal BETWEEN ? AND ?`,
      [[...kodeKeNik.keys()], h.tglAwal, h.tglAkhir],
    );
    for (const a of absen) {
      const nik = kodeKeNik.get(String(a.kode).trim());
      if (nik && Number(a.ada) === 1) {
        scan.add(`${nik}|${a.tgl}`);
      }
    }
  }
  for (const nik of semuaNik) {
    const k = karyawan.get(nik);
    if (k && ![...kodeKeNik.values()].includes(nik)) {
      peringatan.push(`${k.nama} (${nik}) tidak punya kode absensi di HRD`);
    }
  }

  const lembur = new Map();
  if (semuaNik.length > 0) {
    const [lem] = await q.query(
      `SELECT d.lemd_kar_nik AS nik, DATE_FORMAT(h.lem_tanggal, '%Y-%m-%d') AS tgl,
              TIME_TO_SEC(d.lemd_jammulai) AS mulai,
              TIME_TO_SEC(d.lemd_jamakhir) AS akhir,
              d.lemd_hari_libur AS libur
       FROM hrd2.tlembur_hdr h
       JOIN hrd2.tlembur_dtl d ON d.lemd_lem_nomor = h.lem_nomor
       WHERE h.lem_tanggal BETWEEN ? AND ? AND d.lemd_kar_nik IN (?)`,
      [h.tglAwal, h.tglAkhir, semuaNik],
    );
    for (const r of lem) {
      const kunci = `${String(r.nik).trim()}|${r.tgl}`;
      const jam = hitung.jamPenuh(r.mulai, r.akhir);
      const sebelumnya = lembur.get(kunci) || { biasa: 0, libur: 0 };
      if (Number(r.libur) === 1) {
        sebelumnya.libur += jam;
      } else {
        sebelumnya.biasa += jam;
      }
      lembur.set(kunci, sebelumnya);
    }
  }

  const pengecualian = new Map();
  if (semuaNik.length > 0) {
    const [ukr] = await q.query(
      `SELECT ukr_nik AS nik, ukr_status AS status,
              DATE_FORMAT(ukr_tgl_naik, '%Y-%m-%d') AS tgl_naik
       FROM tupah_karyawan WHERE ukr_nik IN (?)`,
      [semuaNik],
    );
    for (const r of ukr) {
      pengecualian.set(String(r.nik).trim(), {
        status: r.status,
        tglNaik:
          r.tgl_naik && !String(r.tgl_naik).startsWith("0000")
            ? r.tgl_naik
            : null,
      });
    }
  }

  const hariLibur = new Set(
    (await getHariLibur(h.tglAwal, h.tglAkhir)).map((x) => x.tgl),
  );

  return { karyawan, scan, lembur, pengecualian, hariLibur, peringatan };
};

// Quiring: pool harian dari LHK Quiring (oven, jemuran, potong tambahan) dan
// LHK Koli (colly), dibagi rata ke orang di LHK Quiring yang ber-scan.
const kumpulkanQuiring = async (q, h, tarif) => {
  const lhk = await ambilLhk(q, h);
  const lhkQrg = lhk.filter((l) => l.jenis === "QUIRING");
  const lhkKoli = lhk.filter((l) => l.jenis === "KOLI");
  if (lhkQrg.length === 0) {
    throw galat(
      `Tidak ada LHK Quiring cabang ${h.cabang} pada ${h.tglAwal} s/d ${h.tglAkhir}`,
    );
  }
  const tglLhk = new Map(lhk.map((l) => [l.nomor, l.tgl]));
  const peringatan = [];

  const [dtl] = await q.query(
    `SELECT lqd_lqh_nomor AS lhk, TRIM(lqd_spk_nomor) AS spk,
            lqd_j_oven AS oven, lqd_j_jemuran AS jemuran, lqd_j_potong AS potong
     FROM tlhk_quiring_dtl WHERE lqd_lqh_nomor IN (?)
     ORDER BY lqd_lqh_nomor, lqd_spk_nomor`,
    [lhkQrg.map((l) => l.nomor)],
  );
  const [dtl2] = await q.query(
    `SELECT lqd2_lqh_nomor AS lhk, TRIM(lqd2_kar_nik) AS nik
     FROM tlhk_quiring_dtl_2 WHERE lqd2_lqh_nomor IN (?)`,
    [lhkQrg.map((l) => l.nomor)],
  );
  let koli = [];
  if (lhkKoli.length > 0) {
    [koli] = await q.query(
      `SELECT lkd_lkh_nomor AS lhk, TRIM(lkd_spk_nomor) AS spk, lkd_j_koli AS colly
       FROM tlhk_koli_dtl WHERE lkd_lkh_nomor IN (?)
       ORDER BY lkd_lkh_nomor, lkd_spk_nomor`,
      [lhkKoli.map((l) => l.nomor)],
    );
  }

  const daftarSpk = [
    ...new Set([...dtl, ...koli].map((r) => r.spk).filter(Boolean)),
  ];
  const panjangSpk = new Map();
  if (daftarSpk.length > 0) {
    const [spk] = await q.query(
      `SELECT TRIM(spk_nomor) AS nomor, spk_panjang AS panjang
       FROM tspk WHERE spk_nomor IN (?)`,
      [daftarSpk],
    );
    for (const r of spk) {
      panjangSpk.set(r.nomor, Number(r.panjang) || null);
    }
  }
  const sumber = [
    ...dtl.map((r) => ({
      tanggal: tglLhk.get(r.lhk),
      spk: r.spk,
      sumber: "QUIRING",
      lhk: r.lhk,
      panjang: panjangSpk.get(r.spk) ?? null,
      oven: r.oven,
      jemuran: r.jemuran,
      potong: r.potong,
      colly: 0,
    })),
    ...koli.map((r) => ({
      tanggal: tglLhk.get(r.lhk),
      spk: r.spk,
      sumber: "KOLI",
      lhk: r.lhk,
      panjang: panjangSpk.get(r.spk) ?? null,
      oven: 0,
      jemuran: 0,
      potong: 0,
      colly: r.colly,
    })),
  ];
  for (const spk of daftarSpk) {
    if (!panjangSpk.has(spk)) {
      peringatan.push(`SPK ${spk} tidak ditemukan`);
    }
  }

  const orangLhk = new Map();
  for (const r of dtl2) {
    const tgl = tglLhk.get(r.lhk);
    if (!orangLhk.has(tgl)) {
      orangLhk.set(tgl, new Set());
    }
    orangLhk.get(tgl).add(r.nik);
  }
  const semuaNik = [...new Set(dtl2.map((r) => r.nik).filter(Boolean))];
  const pend = await muatPendukung(q, h, semuaNik);

  const hasil = hitungQrg.hitungQuiring({
    tarif,
    tglAwal: h.tglAwal,
    tglAkhir: h.tglAkhir,
    hariLibur: pend.hariLibur,
    sumber,
    orangLhk,
    karyawan: pend.karyawan,
    scan: pend.scan,
    lembur: pend.lembur,
    pengecualian: pend.pengecualian,
  });
  hasil.peringatan.unshift(...peringatan, ...pend.peringatan);
  return { lhk, hasil };
};

// Peringatan NIK yang sama di periode lain yang beririsan, lalu bentuk paket
const selesaikanPaket = async (q, h, tarif, lhk, hasil) => {
  const bentrok = await cariBentrokNik(
    q,
    h,
    hasil.orang.map((o) => o.nik),
  );
  for (const b of bentrok) {
    hasil.peringatan.push(
      `${b.nik} juga ada di periode ${b.nomor} (${b.divisi}) yang beririsan`,
    );
  }
  return { tarif, lhk, hasil, bentrok };
};

const kumpulkanJahit = async (q, h, tarif) => {
  const lhk = await ambilLhk(q, h);
  if (lhk.length === 0) {
    throw galat(
      `Tidak ada LHK Jahit cabang ${h.cabang} pada ${h.tglAwal} s/d ${h.tglAkhir}`,
    );
  }
  const nomorLhk = lhk.map((l) => l.nomor);
  const tglLhk = new Map(lhk.map((l) => [l.nomor, l.tgl]));
  const peringatan = [];

  // Jahit tambahan (m) dan tali ada di baris SPK; qty per orang di detail 2
  const [dtl] = await q.query(
    `SELECT ljd_ljh_nomor AS lhk, TRIM(ljd_spk_nomor) AS spk,
            ljd_tambah_jahit AS tambah_m, ljd_tambah_tali AS tambah_tali
     FROM tlhk_jahit_dtl WHERE ljd_ljh_nomor IN (?)`,
    [nomorLhk],
  );
  const [dtl2] = await q.query(
    `SELECT ljd2_ljh_nomor AS lhk, TRIM(ljd2_spk_nomor) AS spk,
            TRIM(ljd2_kar_nik) AS nik, ljd2_qty_jahit AS qty
     FROM tlhk_jahit_dtl_2 WHERE ljd2_ljh_nomor IN (?)
     ORDER BY ljd2_ljh_nomor, ljd2_spk_nomor`,
    [nomorLhk],
  );

  const tambah = new Map();
  for (const r of dtl) {
    const kunci = `${r.lhk}|${r.spk}`;
    const nilai = {
      m: Number(r.tambah_m) || 0,
      tali: Number(r.tambah_tali) || 0,
    };
    const ada = tambah.get(kunci);
    if (!ada) {
      tambah.set(kunci, nilai);
    } else if (ada.m !== nilai.m || ada.tali !== nilai.tali) {
      peringatan.push(
        `LHK ${r.lhk} / ${r.spk}: SPK muncul lebih dari sekali dengan jahit tambahan/tali berbeda, baris pertama dipakai`,
      );
    }
  }

  const daftarSpk = [...new Set(dtl2.map((r) => r.spk).filter(Boolean))];
  const infoSpk = new Map();
  if (daftarSpk.length > 0) {
    const [spk] = await q.query(
      `SELECT TRIM(spk_nomor) AS nomor, spk_panjang AS panjang, spk_lebar AS lebar
       FROM tspk WHERE spk_nomor IN (?)`,
      [daftarSpk],
    );
    for (const r of spk) {
      infoSpk.set(r.nomor, {
        panjang: Number(r.panjang) || null,
        lebar: Number(r.lebar) || null,
      });
    }
  }
  for (const spk of daftarSpk) {
    if (!infoSpk.has(spk)) {
      peringatan.push(`SPK ${spk} tidak ditemukan`);
    }
  }

  const sumber = dtl2
    .filter((r) => r.nik)
    .map((r) => {
      const s = infoSpk.get(r.spk);
      const t = tambah.get(`${r.lhk}|${r.spk}`);
      return {
        tanggal: tglLhk.get(r.lhk),
        lhk: r.lhk,
        spk: r.spk,
        nik: r.nik,
        qty: Number(r.qty) || 0,
        panjang: s ? s.panjang : null,
        lebar: s ? s.lebar : null,
        tambahM: t ? t.m : 0,
        tambahTali: t ? t.tali : 0,
      };
    });

  const semuaNik = [...new Set(sumber.map((r) => r.nik))];
  const pend = await muatPendukung(q, h, semuaNik);

  const hasil = hitungJht.hitungJahit({
    tarif,
    tglAwal: h.tglAwal,
    tglAkhir: h.tglAkhir,
    hariLibur: pend.hariLibur,
    sumber,
    karyawan: pend.karyawan,
    scan: pend.scan,
    lembur: pend.lembur,
    pengecualian: pend.pengecualian,
  });
  hasil.peringatan.unshift(...peringatan, ...pend.peringatan);
  return { lhk, hasil };
};

// Lipat: upah per orang = qty lipat x (tarif lipat menurut panjang + tarif plong
// menurut mata ayam). Panjang dan lebar dari SPK atau MAP (memo SPK).
const kumpulkanLipat = async (q, h, tarif) => {
  const lhk = await ambilLhk(q, h);
  if (lhk.length === 0) {
    throw galat(
      `Tidak ada LHK Lipat cabang ${h.cabang} pada ${h.tglAwal} s/d ${h.tglAkhir}`,
    );
  }
  const nomorLhk = lhk.map((l) => l.nomor);
  const tglLhk = new Map(lhk.map((l) => [l.nomor, l.tgl]));
  const peringatan = [];

  const [dtl] = await q.query(
    `SELECT lld_llh_nomor AS lhk, TRIM(lld_spk_nomor) AS spk,
            lld_mata_ayam AS mata_ayam
     FROM tlhk_lipat_dtl WHERE lld_llh_nomor IN (?)`,
    [nomorLhk],
  );
  const [dtl2] = await q.query(
    `SELECT lld2_llh_nomor AS lhk, TRIM(lld2_spk_nomor) AS spk,
            TRIM(lld2_kar_nik) AS nik, lld2_qty_lipat AS qty
     FROM tlhk_lipat_dtl_2 WHERE lld2_llh_nomor IN (?)
     ORDER BY lld2_llh_nomor, lld2_spk_nomor`,
    [nomorLhk],
  );

  const mataAyam = new Map(
    dtl.map((r) => [`${r.lhk}|${r.spk}`, Number(r.mata_ayam) || 0]),
  );

  const daftarSpk = [...new Set(dtl2.map((r) => r.spk).filter(Boolean))];
  const infoSpk = new Map();
  if (daftarSpk.length > 0) {
    const [spk] = await q.query(
      `SELECT TRIM(spk_nomor) AS nomor, spk_panjang AS panjang, spk_lebar AS lebar
       FROM tspk WHERE spk_nomor IN (?)
       UNION ALL
       SELECT TRIM(mspk_nomor), mspk_panjang, mspk_lebar
       FROM tmemospk WHERE mspk_nomor IN (?)`,
      [daftarSpk, daftarSpk],
    );
    for (const r of spk) {
      if (!infoSpk.has(r.nomor)) {
        infoSpk.set(r.nomor, {
          panjang: Number(r.panjang) || null,
          lebar: Number(r.lebar) || null,
        });
      }
    }
  }
  for (const spk of daftarSpk) {
    if (!infoSpk.has(spk)) {
      peringatan.push(`SPK/MAP ${spk} tidak ditemukan`);
    }
  }

  const sumber = dtl2
    .filter((r) => r.nik)
    .map((r) => {
      const s = infoSpk.get(r.spk);
      return {
        tanggal: tglLhk.get(r.lhk),
        lhk: r.lhk,
        spk: r.spk,
        nik: r.nik,
        qty: Number(r.qty) || 0,
        panjang: s ? s.panjang : null,
        lebar: s ? s.lebar : null,
        mataAyam: mataAyam.get(`${r.lhk}|${r.spk}`) || 0,
      };
    });

  const semuaNik = [...new Set(sumber.map((r) => r.nik))];
  const pend = await muatPendukung(q, h, semuaNik);

  const hasil = hitungLpt.hitungLipat({
    tarif,
    tglAwal: h.tglAwal,
    tglAkhir: h.tglAkhir,
    hariLibur: pend.hariLibur,
    sumber,
    karyawan: pend.karyawan,
    scan: pend.scan,
    lembur: pend.lembur,
    pengecualian: pend.pengecualian,
  });
  hasil.peringatan.unshift(...peringatan, ...pend.peringatan);
  return { lhk, hasil };
};

const kumpulkan = async (q, h, { segarkanTarif }) => {
  const tarif =
    segarkanTarif || !h.snapshot
      ? await ambilTarif(q, h.divisi, h.tglAwal)
      : bacaSnapshot(h.snapshot);

  if (h.divisi === "QUIRING") {
    const paket = await kumpulkanQuiring(q, h, tarif);
    return selesaikanPaket(q, h, tarif, paket.lhk, paket.hasil);
  }
  if (h.divisi === "JAHIT") {
    const paket = await kumpulkanJahit(q, h, tarif);
    return selesaikanPaket(q, h, tarif, paket.lhk, paket.hasil);
  }
  if (h.divisi === "LIPAT") {
    const paket = await kumpulkanLipat(q, h, tarif);
    return selesaikanPaket(q, h, tarif, paket.lhk, paket.hasil);
  }

  const lhk = await ambilLhk(q, h);
  if (lhk.length === 0) {
    throw galat(
      `Tidak ada LHK Cetak cabang ${h.cabang} pada ${h.tglAwal} s/d ${h.tglAkhir} ` +
        `(LHK yang ditolak atau menunggu persetujuan tidak ikut)`,
    );
  }
  const nomorLhk = lhk.map((l) => l.nomor);
  const tglLhk = new Map(lhk.map((l) => [l.nomor, l.tgl]));

  const [dtl] = await q.query(
    `SELECT lcd_lch_nomor AS lhk, TRIM(lcd_spk_nomor) AS spk,
            lcd_qty_cetak AS qty_cetak, lcd_qty_plangkan AS qty_plangkan
     FROM tlhk_cetak_dtl WHERE lcd_lch_nomor IN (?)
     ORDER BY lcd_lch_nomor, lcd_spk_nomor`,
    [nomorLhk],
  );
  const [dtl2] = await q.query(
    `SELECT lcd2_lch_nomor AS lhk, TRIM(lcd2_kar_nik) AS nik
     FROM tlhk_cetak_dtl_2 WHERE lcd2_lch_nomor IN (?)`,
    [nomorLhk],
  );

  const daftarSpk = [...new Set(dtl.map((r) => r.spk).filter(Boolean))];
  const infoSpk = new Map();
  if (daftarSpk.length > 0) {
    const [spk] = await q.query(
      `SELECT TRIM(spk_nomor) AS nomor, spk_panjang AS panjang,
              spk_lebar AS lebar, spk_jumlah AS jumlah,
              GREATEST(IFNULL(spk_lajur, 1), 1) AS lajur
       FROM tspk WHERE spk_nomor IN (?)`,
      [daftarSpk],
    );
    const [memo] = await q.query(
      `SELECT TRIM(mspk_nomor) AS nomor, mspk_panjang AS panjang,
              mspk_lebar AS lebar, mspk_jumlah AS jumlah,
              1 AS lajur
       FROM tmemospk WHERE mspk_nomor IN (?)`,
      [daftarSpk],
    );
    for (const r of [...spk, ...memo]) {
      if (!infoSpk.has(r.nomor)) {
        infoSpk.set(r.nomor, r);
      }
    }
  }

  const peringatan = [];
  const baris = dtl.map((r) => {
    const s = infoSpk.get(r.spk);
    if (!s) {
      peringatan.push(`LHK ${r.lhk}: SPK/MAP ${r.spk} tidak ditemukan`);
    }
    return {
      tanggal: tglLhk.get(r.lhk),
      lhk: r.lhk,
      spk: r.spk,
      qtyCetak: r.qty_cetak,
      qtyPlangkan: r.qty_plangkan,
      panjang: s ? s.panjang : null,
      lebar: s ? s.lebar : null,
      jumlahOrder: s ? s.jumlah : null,
      lajur: s ? s.lajur : 1,
    };
  });

  const orangLhk = new Map();
  for (const r of dtl2) {
    const tgl = tglLhk.get(r.lhk);
    if (!orangLhk.has(tgl)) {
      orangLhk.set(tgl, new Set());
    }
    orangLhk.get(tgl).add(r.nik);
  }
  const semuaNik = [...new Set(dtl2.map((r) => r.nik).filter(Boolean))];
  const pend = await muatPendukung(q, h, semuaNik);
  peringatan.push(...pend.peringatan);

  const hasil = hitung.hitungCetak({
    tarif,
    tglAwal: h.tglAwal,
    tglAkhir: h.tglAkhir,
    hariLibur: pend.hariLibur,
    baris,
    orangLhk,
    karyawan: pend.karyawan,
    scan: pend.scan,
    lembur: pend.lembur,
    pengecualian: pend.pengecualian,
  });
  hasil.peringatan.unshift(...peringatan);

  return selesaikanPaket(q, h, tarif, lhk, hasil);
};

// NIK yang sama di periode lain (divisi apa pun) yang beririsan tanggalnya
const cariBentrokNik = async (q, h, niks) => {
  if (niks.length === 0) {
    return [];
  }
  const [rows] = await q.query(
    `SELECT o.upo_nik AS nik, p.upr_nomor AS nomor, p.upr_divisi AS divisi
     FROM ${T.orang} o
     JOIN ${T.hdr} p ON p.upr_id = o.upo_upr_id
     WHERE o.upo_nik IN (?) AND p.upr_id <> ?
       AND p.upr_tgl_awal <= ? AND p.upr_tgl_akhir >= ?`,
    [niks, h.id, h.tglAkhir, h.tglAwal],
  );
  return rows;
};

// ── Tulis hasil hitung ──────────────────────────────────────────────────────

const KOLOM_ORANG = [
  "upo_upr_id",
  "upo_nik",
  "upo_nama",
  "upo_rekening",
  "upo_tgl_masuk",
  "upo_status_baru",
  "upo_faktor_borong",
  "upo_faktor_subsidi",
  "upo_masa_kerja_bulan",
  "upo_hari_hadir",
  "upo_premi_berhak",
  "upo_upah_borong",
  "upo_upah_sisa",
  "upo_upah_subsidi",
  "upo_bonus",
  "upo_lembur_jam_biasa",
  "upo_lembur_jam_libur",
  "upo_upah_lembur",
  "upo_hari_uang_makan",
  "upo_uang_makan",
  "upo_premi_tarif",
  "upo_premi",
  "upo_total_bruto",
  "upo_total_potongan",
  "upo_netto",
  "upo_catatan",
];
// Kolom yang tidak ditimpa saat hitung ulang: potongan dihitung dari upp
const KOLOM_TIDAK_DITIMPA = [
  "upo_upr_id",
  "upo_nik",
  "upo_total_potongan",
  "upo_netto",
];

const hitungUlangTotal = async (conn, id) => {
  await conn.query(
    `UPDATE ${T.orang} o
     SET o.upo_total_potongan = IFNULL((
       SELECT SUM(p.upp_nominal) FROM ${T.potongan} p
       WHERE p.upp_upr_id = o.upo_upr_id AND p.upp_nik = o.upo_nik), 0)
     WHERE o.upo_upr_id = ?`,
    [id],
  );
  await conn.query(
    `UPDATE ${T.orang} SET upo_netto = upo_total_bruto - upo_total_potongan
     WHERE upo_upr_id = ?`,
    [id],
  );
  await conn.query(
    `UPDATE ${T.hdr} h
     SET h.upr_total_bruto = IFNULL((SELECT SUM(o.upo_total_bruto) FROM ${T.orang} o
                                     WHERE o.upo_upr_id = h.upr_id), 0),
         h.upr_total_potongan = IFNULL((SELECT SUM(o.upo_total_potongan) FROM ${T.orang} o
                                        WHERE o.upo_upr_id = h.upr_id), 0),
         h.upr_total_netto = IFNULL((SELECT SUM(o.upo_netto) FROM ${T.orang} o
                                     WHERE o.upo_upr_id = h.upr_id), 0)
     WHERE h.upr_id = ?`,
    [id],
  );
};

const tulis = async (conn, h, paket, user) => {
  const { tarif, lhk, hasil } = paket;
  const id = h.id;

  if (h.status === "DRAFT") {
    await conn.query(`DELETE FROM ${T.lhkPeriode} WHERE upl_upr_id = ?`, [id]);
    await sisip(
      conn,
      `INSERT INTO ${T.lhkPeriode} (upl_upr_id, upl_divisi, upl_lhk_nomor, upl_tanggal)
       VALUES ?`,
      lhk.map((l) => [id, h.divisi, l.nomor, l.tgl]),
    );
  }

  for (const [tabel, kolom] of [
    [T.hari, "uph_upr_id"],
    [T.cetakDtl, "ucd_upr_id"],
    [T.quiringDtl, "uqd_upr_id"],
    [T.jahitDtl, "ujd_upr_id"],
    [T.lipatDtl, "uld_upr_id"],
    [T.cetakHari, "uch_upr_id"],
  ]) {
    await conn.query(`DELETE FROM ${tabel} WHERE ${kolom} = ?`, [id]);
  }

  await sisip(
    conn,
    `INSERT INTO ${T.cetakDtl}
       (ucd_upr_id, ucd_tanggal, ucd_lhk_nomor, ucd_spk_nomor, ucd_qty_cetak,
        ucd_panjang, ucd_jml_order, ucd_plangkan, ucd_lebar, ucd_kelas_lebar,
        ucd_meter, ucd_tarif_dasar, ucd_pendek, ucd_tarif, ucd_nilai, ucd_catatan)
     VALUES ?`,
    (h.divisi === "CETAK" ? hasil.baris : []).map((b) => [
      id,
      b.tanggal,
      b.lhk,
      b.spk,
      b.qtyCetak,
      b.panjang ?? 0,
      b.jumlahOrder ?? 0,
      b.plangkan,
      b.lebar ?? 0,
      b.kelasLebar,
      b.meter,
      b.tarifDasar,
      b.pendek,
      b.tarif,
      b.nilai,
      b.catatan,
    ]),
  );
  await sisip(
    conn,
    `INSERT INTO ${T.quiringDtl}
       (uqd_upr_id, uqd_tanggal, uqd_spk_nomor, uqd_lhk_quiring, uqd_lhk_koli,
        uqd_panjang, uqd_qty_oven, uqd_m_jemuran, uqd_m_potong, uqd_qty_colly,
        uqd_nilai_oven, uqd_nilai_jemuran, uqd_nilai_potong, uqd_nilai_colly,
        uqd_nilai, uqd_catatan)
     VALUES ?`,
    (h.divisi === "QUIRING" ? hasil.baris : []).map((b) => [
      id,
      b.tanggal,
      b.spk,
      b.lhkQuiring || null,
      b.lhkKoli || null,
      b.panjang ?? 0,
      b.oven,
      b.jemuran,
      b.potong,
      b.colly,
      b.nilaiOven,
      b.nilaiJemuran,
      b.nilaiPotong,
      b.nilaiColly,
      b.nilai,
      b.catatan,
    ]),
  );
  await sisip(
    conn,
    `INSERT INTO ${T.jahitDtl}
       (ujd_upr_id, ujd_tanggal, ujd_lhk, ujd_spk_nomor, ujd_nik, ujd_nama,
        ujd_qty, ujd_panjang, ujd_lebar, ujd_tambah_m, ujd_tambah_tali,
        ujd_tarif_pokok, ujd_tarif_tambah, ujd_tarif_tali, ujd_faktor,
        ujd_tarif, ujd_nilai, ujd_catatan)
     VALUES ?`,
    (h.divisi === "JAHIT" ? hasil.baris : []).map((b) => [
      id,
      b.tanggal,
      b.lhk,
      b.spk,
      b.nik,
      b.nama,
      b.qty,
      b.panjang ?? 0,
      b.lebar ?? 0,
      b.tambahM,
      b.tambahTali,
      b.tarifPokok,
      b.tarifTambah,
      b.tarifTali,
      b.faktor,
      b.tarif,
      b.nilai,
      b.catatan,
    ]),
  );
  await sisip(
    conn,
    `INSERT INTO ${T.lipatDtl}
       (uld_upr_id, uld_tanggal, uld_lhk, uld_spk_nomor, uld_nik, uld_nama,
        uld_qty, uld_panjang, uld_lebar, uld_mata_ayam, uld_tarif_lipat,
        uld_tarif_plong, uld_faktor, uld_tarif, uld_nilai, uld_catatan)
     VALUES ?`,
    (h.divisi === "LIPAT" ? hasil.baris : []).map((b) => [
      id,
      b.tanggal,
      b.lhk,
      b.spk,
      b.nik,
      b.nama,
      b.qty,
      b.panjang ?? 0,
      b.lebar ?? 0,
      b.mataAyam,
      b.tarifLipat,
      b.tarifPlong,
      b.faktor,
      b.tarif,
      b.nilai,
      b.catatan,
    ]),
  );
  await sisip(
    conn,
    `INSERT INTO ${T.cetakHari}
       (uch_upr_id, uch_tanggal, uch_libur, uch_total_meter, uch_pengali,
        uch_pool, uch_jml_hadir, uch_per_orang)
     VALUES ?`,
    hasil.hari.map((x) => [
      id,
      x.tanggal,
      x.libur,
      x.totalMeter,
      x.pengali,
      x.pool,
      x.jmlHadir,
      x.perOrang,
    ]),
  );
  await sisip(
    conn,
    `INSERT INTO ${T.hari}
       (uph_upr_id, uph_nik, uph_tanggal, uph_ada_lhk, uph_ada_scan, uph_hadir,
        uph_libur, uph_lembur_jam, uph_lembur_libur, uph_uang_makan)
     VALUES ?`,
    hasil.hariOrang.map((x) => [
      id,
      x.nik,
      x.tanggal,
      x.adaLhk,
      x.adaScan,
      x.hadir,
      x.libur,
      x.lemburJam,
      x.lemburLibur,
      x.uangMakan,
    ]),
  );

  // Upsert per (periode, NIK): potongan tidak ikut ditimpa
  await sisip(
    conn,
    `INSERT INTO ${T.orang} (${KOLOM_ORANG.join(", ")}) VALUES ?
     ON DUPLICATE KEY UPDATE ${KOLOM_ORANG.filter(
       (k) => !KOLOM_TIDAK_DITIMPA.includes(k),
     )
       .map((k) => `${k} = VALUES(${k})`)
       .join(", ")}`,
    hasil.orang.map((o) => [
      id,
      o.nik,
      o.nama,
      o.rekening,
      o.tglMasuk,
      o.statusBaru,
      o.faktorBorong,
      o.faktorSubsidi,
      o.masaKerjaBulan,
      o.hariHadir,
      o.premiBerhak,
      o.upahBorong,
      o.upahSisa,
      o.upahSubsidi,
      o.bonus,
      o.lemburJamBiasa,
      o.lemburJamLibur,
      o.upahLembur,
      o.hariUangMakan,
      o.uangMakan,
      o.premiTarif,
      o.premi,
      o.totalBruto,
      0,
      o.totalBruto,
      o.catatan,
    ]),
  );

  // Orang yang tidak lagi terhitung: baris dan potongannya dilepas
  const niks = hasil.orang.map((o) => o.nik);
  const [lepas] = await conn.query(
    `SELECT upo_nik AS nik FROM ${T.orang}
     WHERE upo_upr_id = ? ${niks.length > 0 ? "AND upo_nik NOT IN (?)" : ""}`,
    niks.length > 0 ? [id, niks] : [id],
  );
  if (lepas.length > 0) {
    const nikLepas = lepas.map((r) => r.nik);
    const [[pot]] = await conn.query(
      `SELECT COUNT(*) AS n FROM ${T.potongan}
       WHERE upp_upr_id = ? AND upp_nik IN (?)`,
      [id, nikLepas],
    );
    if (Number(pot.n) > 0) {
      hasil.peringatan.push(
        `${nikLepas.length} orang tidak lagi terhitung; ${pot.n} baris potongan mereka ikut dilepas`,
      );
    }
    await conn.query(
      `DELETE FROM ${T.potongan} WHERE upp_upr_id = ? AND upp_nik IN (?)`,
      [id, nikLepas],
    );
    await conn.query(
      `DELETE FROM ${T.orang} WHERE upo_upr_id = ? AND upo_nik IN (?)`,
      [id, nikLepas],
    );
  }

  await hitungUlangTotal(conn, id);

  const set = [
    "upr_hari_kerja = ?",
    "upr_total_meter = ?",
    "upr_bonus_pool = ?",
    "upr_dihitung_user = ?",
    "upr_dihitung_date = NOW()",
    "upr_user_modified = ?",
    "upr_date_modified = NOW()",
  ];
  const params = [
    hasil.hariKerja,
    hasil.totalMeter,
    hasil.bonusPool,
    user.kode,
    user.kode,
  ];
  if (h.status === "DRAFT") {
    set.push("upr_tarif_id = ?", "upr_tarif_snapshot = ?");
    params.push(tarif.id, JSON.stringify(tarif));
  }
  params.push(id);
  await conn.query(
    `UPDATE ${T.hdr} SET ${set.join(", ")} WHERE upr_id = ?`,
    params,
  );
};

// ── Nomor dan bentrok periode ───────────────────────────────────────────────

const buatNomor = async (conn, divisi, tglAwal) => {
  const prefix = `UB-${KODE_DIVISI[divisi]}-${tglAwal.slice(2, 4)}${tglAwal.slice(5, 7)}-`;
  const [[r]] = await conn.query(
    `SELECT IFNULL(MAX(CAST(SUBSTRING(upr_nomor, ?) AS UNSIGNED)), 0) AS maks
     FROM ${T.hdr} WHERE upr_nomor LIKE ? FOR UPDATE`,
    [prefix.length + 1, `${prefix}%`],
  );
  return `${prefix}${String(Number(r.maks) + 1).padStart(3, "0")}`;
};

const cekBentrokPeriode = async (
  conn,
  divisi,
  cabang,
  tglAwal,
  tglAkhir,
  idSendiri,
) => {
  const [rows] = await conn.query(
    `SELECT upr_nomor FROM ${T.hdr}
     WHERE upr_divisi = ? AND UPPER(TRIM(upr_pab_kode)) = ?
       AND upr_tgl_awal <= ? AND upr_tgl_akhir >= ? AND upr_id <> ?
     LIMIT 1 FOR UPDATE`,
    [divisi, cabang, tglAkhir, tglAwal, idSendiri],
  );
  if (rows.length > 0) {
    throw galat(
      `Periode beririsan dengan ${rows[0].upr_nomor} (divisi dan cabang sama)`,
      409,
    );
  }
};

const jalankanTransaksi = async (fn) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hasil = await fn(conn);
    await conn.commit();
    return hasil;
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e.code === "ER_DUP_ENTRY") {
      throw galat(
        "Data bentrok dengan input lain yang bersamaan, coba lagi",
        409,
      );
    }
    throw e;
  } finally {
    conn.release();
  }
};

// ── Aksi ────────────────────────────────────────────────────────────────────

// Divisi dan cabang periode baru. Superadmin boleh memilih cabang (default
// cabang pertama yang tersedia); user lain memakai cabangnya sendiri.
const bacaDivisiCabang = (body, user) => {
  const divisi = norm(body?.divisi || "CETAK");
  if (!DIVISI_TERSEDIA.includes(divisi)) {
    throw galat(
      "Divisi ini belum tersedia. Saat ini Cetak, Quiring, Jahit, dan Lipat",
    );
  }
  const diizinkan = CABANG_TERSEDIA[divisi];
  const cabang = adalahSuperadmin(user)
    ? norm(body?.cabang) || diizinkan[0]
    : cabangUser(user);
  if (!diizinkan.includes(cabang)) {
    throw galat(
      `Cabang ${cabang || "-"} tidak tersedia untuk divisi ${divisi} (${diizinkan.join(", ")})`,
      403,
    );
  }
  return { divisi, cabang };
};

const petakanBarisCetak = (b) => ({
  Tanggal: b.tanggal,
  Lhk: b.lhk,
  Spk: b.spk,
  QtyCetak: b.qtyCetak,
  Panjang: b.panjang ?? 0,
  JmlOrder: b.jumlahOrder ?? 0,
  Plangkan: b.plangkan,
  Lebar: b.lebar ?? 0,
  KelasLebar: b.kelasLebar,
  Meter: b.meter,
  TarifDasar: b.tarifDasar,
  Pendek: b.pendek,
  Tarif: b.tarif,
  Nilai: b.nilai,
  Catatan: b.catatan,
});

const petakanBarisQuiring = (b) => ({
  Tanggal: b.tanggal,
  Spk: b.spk,
  LhkQuiring: b.lhkQuiring,
  LhkKoli: b.lhkKoli,
  Panjang: b.panjang ?? 0,
  QtyOven: b.oven,
  MJemuran: b.jemuran,
  MPotong: b.potong,
  QtyColly: b.colly,
  NilaiOven: b.nilaiOven,
  NilaiJemuran: b.nilaiJemuran,
  NilaiPotong: b.nilaiPotong,
  NilaiColly: b.nilaiColly,
  Nilai: b.nilai,
  Catatan: b.catatan,
});

const petakanBarisJahit = (b) => ({
  Tanggal: b.tanggal,
  Lhk: b.lhk,
  Spk: b.spk,
  Nik: b.nik,
  Nama: b.nama,
  Qty: b.qty,
  Panjang: b.panjang ?? 0,
  Lebar: b.lebar ?? 0,
  TambahM: b.tambahM,
  TambahTali: b.tambahTali,
  TarifPokok: b.tarifPokok,
  TarifTambah: b.tarifTambah,
  TarifTali: b.tarifTali,
  Faktor: b.faktor,
  Tarif: b.tarif,
  Nilai: b.nilai,
  Catatan: b.catatan,
});

const petakanBarisLipat = (b) => ({
  Tanggal: b.tanggal,
  Lhk: b.lhk,
  Spk: b.spk,
  Nik: b.nik,
  Nama: b.nama,
  Qty: b.qty,
  Panjang: b.panjang ?? 0,
  Lebar: b.lebar ?? 0,
  MataAyam: b.mataAyam,
  TarifLipat: b.tarifLipat,
  TarifPlong: b.tarifPlong,
  Faktor: b.faktor,
  Tarif: b.tarif,
  Nilai: b.nilai,
  Catatan: b.catatan,
});

// Bentuk hasil hitung sama dengan getDetail, tetapi tanpa menyimpan apa pun
const petakanPaket = (paket, h) => {
  const { tarif, lhk, hasil } = paket;
  const totalBruto = hasil.orang.reduce((a, o) => a + o.totalBruto, 0);
  return {
    Id: 0,
    Nomor: "",
    Divisi: h.divisi,
    Cabang: h.cabang,
    TglAwal: h.tglAwal,
    TglAkhir: h.tglAkhir,
    Status: "DRAFT",
    TarifId: tarif.id,
    HariKerja: hasil.hariKerja,
    TotalMeter: hasil.totalMeter,
    BonusPool: hasil.bonusPool,
    TotalBruto: totalBruto,
    TotalPotongan: 0,
    TotalNetto: totalBruto,
    Keterangan: null,
    DihitungUser: null,
    DihitungDate: null,
    PotonganUser: null,
    PotonganDate: null,
    FinalUser: null,
    FinalDate: null,
    UserCreate: null,
    DateCreate: null,
    Potongan: [],
    Lhk: lhk.map((l) => ({ Nomor: l.nomor, Tanggal: l.tgl })),
    Orang: hasil.orang.map((o) => ({
      Nik: o.nik,
      Nama: o.nama,
      Rekening: o.rekening,
      TglMasuk: o.tglMasuk,
      StatusKaryawan: o.statusBaru,
      FaktorBorong: o.faktorBorong,
      FaktorSubsidi: o.faktorSubsidi,
      MasaKerjaBulan: o.masaKerjaBulan,
      HariHadir: o.hariHadir,
      PremiBerhak: o.premiBerhak,
      UpahBorong: o.upahBorong,
      UpahSisa: o.upahSisa,
      UpahSubsidi: o.upahSubsidi,
      Bonus: o.bonus,
      LemburJamBiasa: o.lemburJamBiasa,
      LemburJamLibur: o.lemburJamLibur,
      UpahLembur: o.upahLembur,
      HariUangMakan: o.hariUangMakan,
      UangMakan: o.uangMakan,
      PremiTarif: o.premiTarif,
      Premi: o.premi,
      TotalBruto: o.totalBruto,
      TotalPotongan: 0,
      Netto: o.totalBruto,
      Catatan: o.catatan,
    })),
    Potongan: [],
    JenisPotongan: JENIS_POTONGAN,
    Hari: hasil.hari.map((x) => ({
      Tanggal: x.tanggal,
      Libur: x.libur,
      TotalMeter: x.totalMeter,
      Pengali: x.pengali,
      Pool: x.pool,
      JmlHadir: x.jmlHadir,
      PerOrang: x.perOrang,
    })),
    Baris: h.divisi === "CETAK" ? hasil.baris.map(petakanBarisCetak) : [],
    BarisQuiring:
      h.divisi === "QUIRING" ? hasil.baris.map(petakanBarisQuiring) : [],
    BarisJahit: h.divisi === "JAHIT" ? hasil.baris.map(petakanBarisJahit) : [],
    BarisLipat: h.divisi === "LIPAT" ? hasil.baris.map(petakanBarisLipat) : [],
  };
};

// Pratinjau periode baru: tarik LHK dan hitung, tanpa menulis ke database.
// Masalah data (belum ada LHK, tarif, periode beririsan, LHK sudah dipakai)
// dikembalikan sebagai Pesan, bukan error, karena dipanggil setiap tanggal
// berubah.
const pratinjau = async (body, user) => {
  const { divisi, cabang } = bacaDivisiCabang(body, user);
  const { tglAwal, tglAkhir } = bacaPeriode(body);
  const h = {
    id: 0,
    divisi,
    cabang,
    tglAwal,
    tglAkhir,
    status: "DRAFT",
    snapshot: null,
  };
  try {
    await cekBentrokPeriode(db, divisi, cabang, tglAwal, tglAkhir, 0);
    const paket = await kumpulkan(db, h, { segarkanTarif: true });
    return {
      Pesan: null,
      Peringatan: paket.hasil.peringatan,
      Detail: petakanPaket(paket, h),
    };
  } catch (e) {
    if (e.statusCode && e.statusCode < 500) {
      return { Pesan: e.message, Peringatan: [], Detail: null };
    }
    throw e;
  }
};

const create = async (body, user) => {
  const { divisi, cabang } = bacaDivisiCabang(body, user);
  const { tglAwal, tglAkhir, keterangan } = bacaPeriode(body);
  return jalankanTransaksi(async (conn) => {
    const [[pab]] = await conn.query(
      "SELECT 1 AS ada FROM tpabrik WHERE pab_kode = ? LIMIT 1",
      [cabang],
    );
    if (!pab) {
      throw galat(`Cabang ${cabang} tidak ditemukan`);
    }
    await cekBentrokPeriode(conn, divisi, cabang, tglAwal, tglAkhir, 0);
    const tarif = await ambilTarif(conn, divisi, tglAwal);
    const nomor = await buatNomor(conn, divisi, tglAwal);
    const [ins] = await conn.query(
      `INSERT INTO ${T.hdr}
         (upr_nomor, upr_divisi, upr_pab_kode, upr_tgl_awal, upr_tgl_akhir,
          upr_status, upr_tarif_id, upr_tarif_snapshot, upr_hari_kerja,
          upr_total_meter, upr_bonus_pool, upr_total_bruto, upr_total_potongan,
          upr_total_netto, upr_keterangan, upr_user_create, upr_date_create)
       VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?, 0, 0, 0, 0, 0, 0, ?, ?, NOW())`,
      [
        nomor,
        divisi,
        cabang,
        tglAwal,
        tglAkhir,
        tarif.id,
        JSON.stringify(tarif),
        keterangan,
        user.kode,
      ],
    );
    const h = await muatPeriode(conn, ins.insertId, user, { kunci: true });
    const paket = await kumpulkan(conn, h, { segarkanTarif: true });
    await tulis(conn, h, paket, user);
    return { Id: h.id, Nomor: nomor, Peringatan: paket.hasil.peringatan };
  });
};

const update = async (id, body, user) => {
  const { tglAwal, tglAkhir, keterangan } = bacaPeriode(body);
  return jalankanTransaksi(async (conn) => {
    const h = await muatPeriode(conn, id, user, { kunci: true });
    pastikanDraft(h);
    await cekBentrokPeriode(conn, h.divisi, h.cabang, tglAwal, tglAkhir, h.id);
    await conn.query(
      `UPDATE ${T.hdr}
       SET upr_tgl_awal = ?, upr_tgl_akhir = ?, upr_keterangan = ?,
           upr_user_modified = ?, upr_date_modified = NOW()
       WHERE upr_id = ?`,
      [tglAwal, tglAkhir, keterangan, user.kode, h.id],
    );
    const baru = { ...h, tglAwal, tglAkhir };
    const paket = await kumpulkan(conn, baru, { segarkanTarif: true });
    await tulis(conn, baru, paket, user);
    return { Id: h.id, Nomor: h.nomor, Peringatan: paket.hasil.peringatan };
  });
};

// Hitung ulang: DRAFT menarik ulang LHK dan menyegarkan tarif; POTONGAN memakai
// himpunan LHK dan snapshot tarif yang sudah terkunci.
const hitungUlang = async (id, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatPeriode(conn, id, user, { kunci: true });
    if (h.status === "FINAL") {
      throw galat(`Periode ${h.nomor} sudah FINAL`, 409);
    }
    const paket = await kumpulkan(conn, h, {
      segarkanTarif: h.status === "DRAFT",
    });
    await tulis(conn, h, paket, user);
    return { Id: h.id, Nomor: h.nomor, Peringatan: paket.hasil.peringatan };
  });

const sama2 = (a, b) => Math.abs(a - b) < 0.005;

// Guard sebelum status naik: hitung ulang kering, harus sama dengan yang tersimpan.
// Menangkap perubahan LHK, absensi, lembur, karyawan dan tarif sejak hitungan
// terakhir (lch_date_modified bertipe date, tidak cukup sebagai penanda).
const pastikanHasilSegar = async (conn, h) => {
  if (!h.sudahDihitung) {
    throw galat("Periode belum dihitung", 409);
  }
  const paket = await kumpulkan(conn, h, {
    segarkanTarif: h.status === "DRAFT",
  });
  if (h.status !== "DRAFT") {
    // LHK yang disetujui setelah periode terkunci tidak ada di himpunan LHK
    const live = await ambilLhk(conn, { ...h, status: "DRAFT" });
    const terkunci = new Set(paket.lhk.map((l) => l.nomor));
    const baru = live.filter((l) => !terkunci.has(l.nomor));
    if (baru.length > 0) {
      throw galat(
        `Ada LHK baru di rentang periode (${baru.map((l) => l.nomor).join(", ")}). ` +
          `Kembalikan periode ke DRAFT lalu hitung ulang`,
        409,
      );
    }
  }
  const [[tersimpan]] = await conn.query(
    `SELECT (SELECT COUNT(*) FROM ${T.orang} WHERE upo_upr_id = ?) AS orang,
            (SELECT COUNT(*) FROM ${T.lhkPeriode} WHERE upl_upr_id = ?) AS lhk`,
    [h.id, h.id],
  );
  const bruto = hitung.round2(
    paket.hasil.orang.reduce((a, o) => a + o.totalBruto, 0),
  );
  if (
    Number(tersimpan.orang) !== paket.hasil.orang.length ||
    Number(tersimpan.lhk) !== paket.lhk.length ||
    !sama2(h.totalMeter, paket.hasil.totalMeter) ||
    !sama2(h.totalBruto, bruto)
  ) {
    throw galat(
      "Data sumber (LHK, absensi, lembur, karyawan atau tarif) berubah sejak hitungan terakhir. Hitung ulang dulu",
      409,
    );
  }
  if (paket.bentrok.length > 0) {
    const b = paket.bentrok[0];
    throw galat(
      `NIK ${b.nik} juga ada di periode ${b.nomor} (${b.divisi}) yang beririsan. Satu orang tidak boleh dibayar dua kali`,
      409,
    );
  }
};

const ubahStatus = async (id, statusBaru, user) => {
  const tujuan = norm(statusBaru);
  return jalankanTransaksi(async (conn) => {
    const h = await muatPeriode(conn, id, user, { kunci: true });
    const dari = h.status;

    if (dari === "DRAFT" && tujuan === "POTONGAN") {
      await pastikanHasilSegar(conn, h);
      await conn.query(
        `UPDATE ${T.hdr} SET upr_status = 'POTONGAN', upr_potongan_user = ?,
                upr_potongan_date = NOW(), upr_user_modified = ?, upr_date_modified = NOW()
         WHERE upr_id = ?`,
        [user.kode, user.kode, h.id],
      );
    } else if (dari === "POTONGAN" && tujuan === "FINAL") {
      await pastikanHasilSegar(conn, h);
      await conn.query(
        `UPDATE ${T.hdr} SET upr_status = 'FINAL', upr_final_user = ?,
                upr_final_date = NOW(), upr_user_modified = ?, upr_date_modified = NOW()
         WHERE upr_id = ?`,
        [user.kode, user.kode, h.id],
      );
    } else if (dari === "POTONGAN" && tujuan === "DRAFT") {
      await conn.query(
        `UPDATE ${T.hdr} SET upr_status = 'DRAFT', upr_potongan_user = NULL,
                upr_potongan_date = NULL, upr_user_modified = ?, upr_date_modified = NOW()
         WHERE upr_id = ?`,
        [user.kode, h.id],
      );
    } else if (dari === "FINAL" && tujuan === "POTONGAN") {
      // Membuka FINAL hanya untuk superadmin (belum ada keputusan peran HRD)
      if (!adalahSuperadmin(user)) {
        throw galat("Periode FINAL hanya bisa dibuka oleh superadmin", 403);
      }
      // Periode yang sudah diajukan ke Manager/Personalia tidak boleh dibuka
      const [[dipakai]] = await conn.query(
        `SELECT g.upg_nomor AS nomor, g.upg_status AS status
         FROM tupah_pengajuan_dtl d
         JOIN tupah_pengajuan g ON g.upg_id = d.ugd_upg_id
         WHERE d.ugd_upr_id = ?
           AND g.upg_status IN ('MENUNGGU', 'DISETUJUI', 'DIKIRIM')
         LIMIT 1 LOCK IN SHARE MODE`,
        [h.id],
      );
      if (dipakai) {
        throw galat(
          `Periode ${h.nomor} dipakai Pengajuan Gaji Borongan ${dipakai.nomor} (${dipakai.status}). Batalkan pengajuan itu dulu`,
          409,
        );
      }
      await conn.query(
        `UPDATE ${T.hdr} SET upr_status = 'POTONGAN', upr_final_user = NULL,
                upr_final_date = NULL, upr_user_modified = ?, upr_date_modified = NOW()
         WHERE upr_id = ?`,
        [user.kode, h.id],
      );
    } else {
      throw galat(
        `Perubahan status ${dari} ke ${tujuan || "(kosong)"} tidak diizinkan`,
        409,
      );
    }
    return { Id: h.id, Nomor: h.nomor, Status: tujuan };
  });
};

// ── Potongan ────────────────────────────────────────────────────────────────

const bacaPotongan = (rows) => {
  if (!Array.isArray(rows)) {
    throw galat("Data potongan tidak valid");
  }
  if (rows.length > 2000) {
    throw galat("Potongan terlalu banyak baris");
  }
  const dilihat = new Set();
  const hasil = [];
  rows.forEach((r, i) => {
    const nik = String(r?.nik || "").trim();
    const jenis = norm(r?.jenis);
    if (!nik) {
      throw galat(`Potongan baris ${i + 1}: NIK kosong`);
    }
    if (!JENIS_POTONGAN.includes(jenis)) {
      throw galat(
        `Potongan baris ${i + 1}: jenis harus salah satu dari ${JENIS_POTONGAN.join(", ")}`,
      );
    }
    const teksNominal = String(r?.nominal ?? "")
      .trim()
      .replace(",", ".");
    const nominal = Number(teksNominal);
    if (
      teksNominal === "" ||
      !Number.isFinite(nominal) ||
      nominal < 0 ||
      nominal > MAKS_NOMINAL
    ) {
      throw galat(`Potongan baris ${i + 1}: nominal tidak valid`);
    }
    const kunci = `${nik}|${jenis}`;
    if (dilihat.has(kunci)) {
      throw galat(`Potongan ${jenis} untuk NIK ${nik} dobel`);
    }
    dilihat.add(kunci);
    if (nominal > 0) {
      hasil.push({
        nik,
        jenis,
        nominal: hitung.round2(nominal),
        keterangan: bersih(r?.keterangan, 100),
      });
    }
  });
  return hasil;
};

const pastikanBolehPotongan = (h) => {
  if (h.status === "FINAL") {
    throw galat(`Periode ${h.nomor} sudah FINAL, potongan terkunci`, 409);
  }
};

const simpanPotongan = async (id, rows, user) => {
  const daftar = bacaPotongan(rows);
  return jalankanTransaksi(async (conn) => {
    const h = await muatPeriode(conn, id, user, { kunci: true });
    pastikanBolehPotongan(h);
    const [orang] = await conn.query(
      `SELECT upo_nik AS nik FROM ${T.orang} WHERE upo_upr_id = ?`,
      [h.id],
    );
    const ada = new Set(orang.map((o) => String(o.nik).trim()));
    for (const p of daftar) {
      if (!ada.has(p.nik)) {
        throw galat(`NIK ${p.nik} tidak ada di periode ${h.nomor}`);
      }
    }
    await conn.query(`DELETE FROM ${T.potongan} WHERE upp_upr_id = ?`, [h.id]);
    await sisip(
      conn,
      `INSERT INTO ${T.potongan}
         (upp_upr_id, upp_nik, upp_jenis, upp_nominal, upp_keterangan,
          upp_user_create, upp_date_create)
       VALUES ?`,
      daftar.map((p) => [
        h.id,
        p.nik,
        p.jenis,
        p.nominal,
        p.keterangan,
        user.kode,
        new Date(),
      ]),
    );
    await hitungUlangTotal(conn, h.id);
    return { Id: h.id, Nomor: h.nomor, JumlahBaris: daftar.length };
  });
};

// Salin potongan dari periode sebelumnya (divisi dan cabang sama, tanggal akhir
// paling dekat sebelum tanggal awal ini). Tidak menimpa potongan yang sudah ada.
const salinPotongan = async (id, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatPeriode(conn, id, user, { kunci: true });
    pastikanBolehPotongan(h);
    const [[prev]] = await conn.query(
      `SELECT upr_id, upr_nomor FROM ${T.hdr}
       WHERE upr_divisi = ? AND UPPER(TRIM(upr_pab_kode)) = ?
         AND upr_tgl_akhir < ? AND upr_id <> ?
       ORDER BY upr_tgl_akhir DESC LIMIT 1`,
      [h.divisi, h.cabang, h.tglAwal, h.id],
    );
    if (!prev) {
      throw galat("Belum ada periode sebelumnya untuk disalin");
    }
    const [sumber] = await conn.query(
      `SELECT upp_nik AS nik, upp_jenis AS jenis, upp_nominal AS nominal,
              upp_keterangan AS keterangan
       FROM ${T.potongan} WHERE upp_upr_id = ?`,
      [prev.upr_id],
    );
    const [orang] = await conn.query(
      `SELECT upo_nik AS nik FROM ${T.orang} WHERE upo_upr_id = ?`,
      [h.id],
    );
    const [sudah] = await conn.query(
      `SELECT upp_nik AS nik, upp_jenis AS jenis FROM ${T.potongan} WHERE upp_upr_id = ?`,
      [h.id],
    );
    const ada = new Set(orang.map((o) => String(o.nik).trim()));
    const terisi = new Set(
      sudah.map((s) => `${String(s.nik).trim()}|${s.jenis}`),
    );
    const salin = sumber.filter(
      (s) =>
        ada.has(String(s.nik).trim()) &&
        !terisi.has(`${String(s.nik).trim()}|${s.jenis}`),
    );
    await sisip(
      conn,
      `INSERT INTO ${T.potongan}
         (upp_upr_id, upp_nik, upp_jenis, upp_nominal, upp_keterangan,
          upp_user_create, upp_date_create)
       VALUES ?`,
      salin.map((s) => [
        h.id,
        String(s.nik).trim(),
        s.jenis,
        s.nominal,
        s.keterangan,
        user.kode,
        new Date(),
      ]),
    );
    await hitungUlangTotal(conn, h.id);
    return {
      Id: h.id,
      Nomor: h.nomor,
      Sumber: prev.upr_nomor,
      JumlahDisalin: salin.length,
      JumlahDilewati: sumber.length - salin.length,
    };
  });

// ── Baca satu periode (form) ────────────────────────────────────────────────

const getDetail = async (id, user) => {
  const h = await muatPeriode(db, id, user, { tulis: false });
  const [[hdr]] = await db.query(
    `SELECT upr_id AS Id, upr_nomor AS Nomor, upr_divisi AS Divisi,
            upr_pab_kode AS Cabang,
            DATE_FORMAT(upr_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(upr_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            upr_status AS Status, upr_tarif_id AS TarifId,
            upr_hari_kerja AS HariKerja,
            upr_total_meter * 1e0 AS TotalMeter,
            upr_bonus_pool * 1e0 AS BonusPool,
            upr_total_bruto * 1e0 AS TotalBruto,
            upr_total_potongan * 1e0 AS TotalPotongan,
            upr_total_netto * 1e0 AS TotalNetto,
            upr_keterangan AS Keterangan,
            upr_dihitung_user AS DihitungUser,
            DATE_FORMAT(upr_dihitung_date, '%Y-%m-%d %H:%i:%s') AS DihitungDate,
            upr_potongan_user AS PotonganUser,
            DATE_FORMAT(upr_potongan_date, '%Y-%m-%d %H:%i:%s') AS PotonganDate,
            upr_final_user AS FinalUser,
            DATE_FORMAT(upr_final_date, '%Y-%m-%d %H:%i:%s') AS FinalDate,
            upr_user_create AS UserCreate,
            DATE_FORMAT(upr_date_create, '%Y-%m-%d %H:%i:%s') AS DateCreate
     FROM ${T.hdr} WHERE upr_id = ?`,
    [h.id],
  );
  const [lhk] = await db.query(
    `SELECT upl_lhk_nomor AS Nomor, DATE_FORMAT(upl_tanggal, '%Y-%m-%d') AS Tanggal
     FROM ${T.lhkPeriode} WHERE upl_upr_id = ? ORDER BY upl_tanggal, upl_lhk_nomor`,
    [h.id],
  );
  const [orang] = await db.query(
    `SELECT upo_nik AS Nik, upo_nama AS Nama, upo_rekening AS Rekening,
            DATE_FORMAT(upo_tgl_masuk, '%Y-%m-%d') AS TglMasuk,
            upo_status_baru AS StatusKaryawan,
            upo_faktor_borong * 1e0 AS FaktorBorong,
            upo_faktor_subsidi * 1e0 AS FaktorSubsidi,
            upo_masa_kerja_bulan AS MasaKerjaBulan,
            upo_hari_hadir AS HariHadir, upo_premi_berhak AS PremiBerhak,
            upo_upah_borong * 1e0 AS UpahBorong, upo_upah_sisa * 1e0 AS UpahSisa,
            upo_upah_subsidi * 1e0 AS UpahSubsidi, upo_bonus * 1e0 AS Bonus,
            upo_lembur_jam_biasa * 1e0 AS LemburJamBiasa,
            upo_lembur_jam_libur * 1e0 AS LemburJamLibur,
            upo_upah_lembur * 1e0 AS UpahLembur,
            upo_hari_uang_makan AS HariUangMakan, upo_uang_makan * 1e0 AS UangMakan,
            upo_premi_tarif * 1e0 AS PremiTarif, upo_premi * 1e0 AS Premi,
            upo_total_bruto * 1e0 AS TotalBruto,
            upo_total_potongan * 1e0 AS TotalPotongan, upo_netto * 1e0 AS Netto,
            upo_catatan AS Catatan
     FROM ${T.orang} WHERE upo_upr_id = ? ORDER BY upo_nama`,
    [h.id],
  );
  const [potongan] = await db.query(
    `SELECT upp_nik AS Nik, upp_jenis AS Jenis, upp_nominal * 1e0 AS Nominal,
            upp_keterangan AS Keterangan
     FROM ${T.potongan} WHERE upp_upr_id = ? ORDER BY upp_nik, upp_jenis`,
    [h.id],
  );
  const [hari] = await db.query(
    `SELECT DATE_FORMAT(uch_tanggal, '%Y-%m-%d') AS Tanggal, uch_libur AS Libur,
            uch_total_meter * 1e0 AS TotalMeter, uch_pengali * 1e0 AS Pengali,
            uch_pool * 1e0 AS Pool, uch_jml_hadir AS JmlHadir,
            uch_per_orang * 1e0 AS PerOrang
     FROM ${T.cetakHari} WHERE uch_upr_id = ? ORDER BY uch_tanggal`,
    [h.id],
  );
  const [baris] =
    h.divisi === "LIPAT"
      ? await db.query(
          `SELECT DATE_FORMAT(uld_tanggal, '%Y-%m-%d') AS Tanggal,
                  uld_lhk AS Lhk, uld_spk_nomor AS Spk, uld_nik AS Nik,
                  uld_nama AS Nama, uld_qty * 1e0 AS Qty,
                  uld_panjang * 1e0 AS Panjang, uld_lebar * 1e0 AS Lebar,
                  uld_mata_ayam AS MataAyam, uld_tarif_lipat AS TarifLipat,
                  uld_tarif_plong AS TarifPlong, uld_faktor * 1e0 AS Faktor,
                  uld_tarif * 1e0 AS Tarif, uld_nilai * 1e0 AS Nilai,
                  uld_catatan AS Catatan
           FROM ${T.lipatDtl} WHERE uld_upr_id = ?
           ORDER BY uld_tanggal, uld_spk_nomor, uld_nama`,
          [h.id],
        )
      : h.divisi === "JAHIT"
        ? await db.query(
            `SELECT DATE_FORMAT(ujd_tanggal, '%Y-%m-%d') AS Tanggal,
                  ujd_lhk AS Lhk, ujd_spk_nomor AS Spk, ujd_nik AS Nik,
                  ujd_nama AS Nama, ujd_qty AS Qty,
                  ujd_panjang * 1e0 AS Panjang, ujd_lebar * 1e0 AS Lebar,
                  ujd_tambah_m * 1e0 AS TambahM, ujd_tambah_tali AS TambahTali,
                  ujd_tarif_pokok AS TarifPokok, ujd_tarif_tambah AS TarifTambah,
                  ujd_tarif_tali AS TarifTali, ujd_faktor * 1e0 AS Faktor,
                  ujd_tarif * 1e0 AS Tarif, ujd_nilai * 1e0 AS Nilai,
                  ujd_catatan AS Catatan
           FROM ${T.jahitDtl} WHERE ujd_upr_id = ?
           ORDER BY ujd_tanggal, ujd_spk_nomor, ujd_nama`,
            [h.id],
          )
        : h.divisi === "QUIRING"
          ? await db.query(
              `SELECT DATE_FORMAT(uqd_tanggal, '%Y-%m-%d') AS Tanggal,
                  uqd_spk_nomor AS Spk, uqd_lhk_quiring AS LhkQuiring,
                  uqd_lhk_koli AS LhkKoli, uqd_panjang * 1e0 AS Panjang,
                  uqd_qty_oven * 1e0 AS QtyOven, uqd_m_jemuran * 1e0 AS MJemuran,
                  uqd_m_potong * 1e0 AS MPotong, uqd_qty_colly * 1e0 AS QtyColly,
                  uqd_nilai_oven * 1e0 AS NilaiOven,
                  uqd_nilai_jemuran * 1e0 AS NilaiJemuran,
                  uqd_nilai_potong * 1e0 AS NilaiPotong,
                  uqd_nilai_colly * 1e0 AS NilaiColly,
                  uqd_nilai * 1e0 AS Nilai, uqd_catatan AS Catatan
           FROM ${T.quiringDtl} WHERE uqd_upr_id = ?
           ORDER BY uqd_tanggal, uqd_spk_nomor`,
              [h.id],
            )
          : await db.query(
              `SELECT DATE_FORMAT(ucd_tanggal, '%Y-%m-%d') AS Tanggal, ucd_lhk_nomor AS Lhk,
            ucd_spk_nomor AS Spk, ucd_qty_cetak AS QtyCetak,
            ucd_panjang * 1e0 AS Panjang, ucd_jml_order * 1e0 AS JmlOrder,
            ucd_plangkan AS Plangkan, ucd_lebar * 1e0 AS Lebar,
            ucd_kelas_lebar * 1e0 AS KelasLebar, ucd_meter * 1e0 AS Meter,
            ucd_tarif_dasar * 1e0 AS TarifDasar, ucd_pendek AS Pendek,
            ucd_tarif * 1e0 AS Tarif, ucd_nilai * 1e0 AS Nilai,
            ucd_catatan AS Catatan
     FROM ${T.cetakDtl} WHERE ucd_upr_id = ?
     ORDER BY ucd_tanggal, ucd_lhk_nomor, ucd_spk_nomor`,
              [h.id],
            );
  return {
    ...hdr,
    Lhk: lhk,
    Orang: orang,
    Potongan: potongan,
    Hari: hari,
    Baris: h.divisi === "CETAK" ? baris : [],
    BarisQuiring: h.divisi === "QUIRING" ? baris : [],
    BarisJahit: h.divisi === "JAHIT" ? baris : [],
    BarisLipat: h.divisi === "LIPAT" ? baris : [],
    JenisPotongan: JENIS_POTONGAN,
  };
};

module.exports = {
  JENIS_POTONGAN,
  pratinjau,
  create,
  update,
  hitungUlang,
  ubahStatus,
  simpanPotongan,
  salinPotongan,
  getDetail,
};
