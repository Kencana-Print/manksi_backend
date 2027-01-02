const db = require("../../config/database");
const { getHariLibur } = require("../hariLiburService");
const { hitungInsentifSpv } = require("./insentifSpvHitung");
const {
  adalahSuperadmin,
  bolehLihatSemuaCabang,
  cabangUser,
  norm,
} = require("./lhk/lhkCommon");

const T = {
  hdr: "tinsentif_spv",
  hari: "tinsentif_spv_hari",
  tarif: "tinsentif_spv_tarif",
  tier: "tinsentif_spv_tarif_tier",
  spv: "tinsentif_spv_tarif_spv",
};

// Insentif SPV Cetak hanya untuk pabrik P02 (sumber: periode Upah Borongan Cetak)
const CABANG = "P02";
const REGEX_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;
const MAKS_HARI = 31;

const galat = (pesan, status = 400) => {
  const e = new Error(pesan);
  e.statusCode = status;
  return e;
};

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// ── Akses ───────────────────────────────────────────────────────────────────

const pastikanCabang = (pabKode, user, tulis) => {
  if (adalahSuperadmin(user)) {
    return;
  }
  if (!tulis && bolehLihatSemuaCabang(user)) {
    return;
  }
  if (norm(pabKode) !== cabangUser(user)) {
    throw galat("Data ini bukan milik cabang Anda", 403);
  }
};

const muatHeader = async (
  q,
  id,
  user,
  { kunci = false, tulis = true } = {},
) => {
  const idNum = Number(id);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    throw galat("Id tidak valid");
  }
  const [[h]] = await q.query(
    `SELECT isp_id AS id, isp_nomor AS nomor, isp_pab_kode AS pab,
            DATE_FORMAT(isp_tgl_awal, '%Y-%m-%d') AS tglAwal,
            DATE_FORMAT(isp_tgl_akhir, '%Y-%m-%d') AS tglAkhir,
            isp_nik AS nik, isp_nama AS nama, isp_status AS status,
            isp_tarif_snapshot AS snapshot,
            isp_output_meter * 1e0 AS outputMeter,
            isp_dasar_biaya * 1e0 AS dasarBiaya,
            isp_pembulatan * 1e0 AS pembulatan,
            isp_pot_koperasi * 1e0 AS potKoperasi,
            isp_keterangan AS keterangan
     FROM ${T.hdr} WHERE isp_id = ? ${kunci ? "FOR UPDATE" : ""}`,
    [idNum],
  );
  if (!h) {
    throw galat("Insentif SPV tidak ditemukan", 404);
  }
  pastikanCabang(h.pab, user, tulis);
  return h;
};

// ── Input ───────────────────────────────────────────────────────────────────

const cekPeriode = (tglAwal, tglAkhir) => {
  if (!REGEX_TANGGAL.test(String(tglAwal || ""))) {
    throw galat("Tanggal awal tidak valid (format YYYY-MM-DD)");
  }
  if (!REGEX_TANGGAL.test(String(tglAkhir || ""))) {
    throw galat("Tanggal akhir tidak valid (format YYYY-MM-DD)");
  }
  if (tglAwal > tglAkhir) {
    throw galat("Tanggal awal tidak boleh lebih besar dari tanggal akhir");
  }
  const hari =
    (Date.parse(`${tglAkhir}T00:00:00Z`) - Date.parse(`${tglAwal}T00:00:00Z`)) /
      86400000 +
    1;
  if (hari > MAKS_HARI) {
    throw galat(`Periode terlalu panjang (maksimum ${MAKS_HARI} hari)`);
  }
};

const cekPotongan = (v) => {
  const s = String(v ?? "").trim();
  if (s === "") {
    return 0;
  }
  if (!/^\d+(\.\d+)?$/.test(s)) {
    throw galat(
      "Potongan koperasi harus angka tidak negatif (desimal pakai titik)",
    );
  }
  const n = round2(Number(s));
  if (n > 99999999.99) {
    throw galat("Potongan koperasi terlalu besar");
  }
  return n;
};

// ── Sumber data ─────────────────────────────────────────────────────────────

// Tarif berlaku pada tanggal awal periode; SPV harus terdaftar di tarif itu
const muatTarif = async (q, nik, tglAwal) => {
  const [[t]] = await q.query(
    `SELECT ist_id AS id, DATE_FORMAT(ist_berlaku_mulai, '%Y-%m-%d') AS berlaku
     FROM ${T.tarif} WHERE ist_berlaku_mulai <= ?
     ORDER BY ist_berlaku_mulai DESC LIMIT 1`,
    [tglAwal],
  );
  if (!t) {
    throw galat(
      `Belum ada master tarif Insentif SPV yang berlaku pada ${tglAwal}`,
    );
  }
  const [tier] = await q.query(
    `SELECT istt_min_meter * 1e0 AS min, istt_persen * 1e0 AS persen
     FROM ${T.tier} WHERE istt_ist_id = ? ORDER BY istt_min_meter`,
    [t.id],
  );
  const [[s]] = await q.query(
    `SELECT ists_pengali * 1e0 AS pengali FROM ${T.spv}
     WHERE ists_ist_id = ? AND ists_nik = ?`,
    [t.id, nik],
  );
  if (!s) {
    throw galat(
      `NIK ${nik} tidak terdaftar sebagai penerima di master tarif Insentif SPV`,
    );
  }
  return { id: t.id, berlaku: t.berlaku, tier, pengali: Number(s.pengali) };
};

const snapshotKeTarif = (snapshot) => {
  const s = JSON.parse(snapshot);
  return { id: s.id, berlaku: s.berlaku, tier: s.tier, pengali: s.pengali };
};

const muatSpv = async (q, nik) => {
  const [[k]] = await q.query(
    `SELECT kar_nik AS nik, kar_nama AS nama, kar_kode_absensi AS kode,
            kar_status_aktif AS aktif, kar_sistem_gaji AS sistem
     FROM hrd2.tkaryawan WHERE kar_nik = ? LIMIT 1`,
    [nik],
  );
  if (!k) {
    throw galat(`NIK ${nik} tidak ditemukan di HRD`);
  }
  if (Number(k.aktif) !== 1) {
    throw galat(`${String(k.nama).trim()} (${nik}) tidak aktif di HRD`);
  }
  return {
    nama: String(k.nama || "").trim(),
    kode: String(k.kode || "").trim(),
    // Gaji bulanan: Sabtu libur (masuk = lembur)
    sabtuLibur:
      String(k.sistem || "")
        .trim()
        .toUpperCase() === "BULANAN",
  };
};

// Meter dan biaya per hari dari periode Upah Borongan Cetak P02 yang ada
const muatSumber = async (q, h, kodeAbsensi) => {
  const peringatan = [];
  const [hari] = await q.query(
    `SELECT DATE_FORMAT(c.uch_tanggal, '%Y-%m-%d') AS tanggal,
            c.uch_total_meter * 1e0 AS meter, c.uch_pool * 1e0 AS biaya,
            p.upr_nomor AS nomor, p.upr_status AS status
     FROM tupah_cetak_hari c
     JOIN tupah_periode p ON p.upr_id = c.uch_upr_id
     WHERE p.upr_divisi = 'CETAK' AND p.upr_pab_kode = ?
       AND c.uch_tanggal BETWEEN ? AND ?`,
    [CABANG, h.tglAwal, h.tglAkhir],
  );
  const belumFinal = [
    ...new Set(hari.filter((x) => x.status !== "FINAL").map((x) => x.nomor)),
  ];
  if (belumFinal.length > 0) {
    peringatan.push(
      `Periode Cetak ${belumFinal.join(", ")} belum FINAL: angka insentif bisa berubah`,
    );
  }

  const scan = new Set();
  if (kodeAbsensi) {
    const [absen] = await q.query(
      `SELECT DATE_FORMAT(a.tanggal, '%Y-%m-%d') AS tgl
       FROM hrd2.tabsensi a
       WHERE a.nik = ? AND a.tanggal BETWEEN ? AND ?
         AND a.scan1 IS NOT NULL AND TIME(a.scan1) <> '00:00:00'`,
      [kodeAbsensi, h.tglAwal, h.tglAkhir],
    );
    for (const a of absen) {
      scan.add(a.tgl);
    }
  } else {
    peringatan.push(
      "SPV tidak punya kode absensi di HRD: semua hari kerja dianggap tidak masuk",
    );
  }

  const hariLibur = new Set(
    (await getHariLibur(h.tglAwal, h.tglAkhir)).map((x) => x.tgl),
  );
  return { hariCetak: hari, scan, hariLibur, peringatan };
};

const hitungSekarang = async (q, h, tarif) => {
  const spv = await muatSpv(q, h.nik);
  const sumber = await muatSumber(q, h, spv.kode);
  const hasil = hitungInsentifSpv({
    tglAwal: h.tglAwal,
    tglAkhir: h.tglAkhir,
    tarif: tarif.tier,
    pengali: tarif.pengali,
    hariCetak: sumber.hariCetak,
    scan: sumber.scan,
    hariLibur: sumber.hariLibur,
    sabtuLibur: spv.sabtuLibur,
    potKoperasi: h.potKoperasi,
  });
  hasil.peringatan = [...sumber.peringatan, ...hasil.peringatan];
  hasil.nama = spv.nama;
  return hasil;
};

// ── Tulis ───────────────────────────────────────────────────────────────────

const simpanHasil = async (conn, h, tarif, hasil, user) => {
  await conn.query(`DELETE FROM ${T.hari} WHERE ish_isp_id = ?`, [h.id]);
  if (hasil.hari.length > 0) {
    await conn.query(
      `INSERT INTO ${T.hari}
         (ish_isp_id, ish_tanggal, ish_libur, ish_hadir, ish_kurang, ish_meter, ish_biaya)
       VALUES ?`,
      [
        hasil.hari.map((x) => [
          h.id,
          x.tanggal,
          x.libur,
          x.hadir,
          x.kurang,
          x.meter,
          x.biaya,
        ]),
      ],
    );
  }
  await conn.query(
    `UPDATE ${T.hdr} SET isp_nama = ?, isp_tarif_id = ?, isp_tarif_snapshot = ?,
            isp_total_meter = ?, isp_meter_kurang = ?, isp_output_meter = ?,
            isp_total_biaya = ?, isp_biaya_kurang = ?, isp_dasar_biaya = ?,
            isp_persen = ?, isp_pengali = ?, isp_insentif = ?, isp_pembulatan = ?,
            isp_pot_koperasi = ?, isp_terima = ?,
            isp_dihitung_user = ?, isp_dihitung_date = NOW(),
            isp_user_modified = ?, isp_date_modified = NOW()
     WHERE isp_id = ?`,
    [
      hasil.nama,
      tarif.id,
      JSON.stringify(tarif),
      hasil.totalMeter,
      hasil.meterKurang,
      hasil.outputMeter,
      hasil.totalBiaya,
      hasil.biayaKurang,
      hasil.dasarBiaya,
      hasil.persen,
      hasil.pengali,
      hasil.insentif,
      hasil.pembulatan,
      hasil.potKoperasi,
      hasil.terima,
      user.kode,
      user.kode,
      h.id,
    ],
  );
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
    throw e;
  } finally {
    conn.release();
  }
};

// Satu SPV tidak boleh punya dua periode yang tanggalnya beririsan
const pastikanTidakBentrok = async (q, nik, tglAwal, tglAkhir, exceptId) => {
  const [[b]] = await q.query(
    `SELECT isp_nomor AS nomor FROM ${T.hdr}
     WHERE isp_nik = ? AND isp_tgl_awal <= ? AND isp_tgl_akhir >= ? AND isp_id <> ?
     LIMIT 1`,
    [nik, tglAkhir, tglAwal, exceptId || 0],
  );
  if (b) {
    throw galat(
      `NIK ${nik} sudah punya periode ${b.nomor} yang beririsan`,
      409,
    );
  }
};

const buatNomor = async (conn, tglAwal) => {
  const prefix = `ISP-${tglAwal.slice(2, 4)}${tglAwal.slice(5, 7)}-`;
  const [[r]] = await conn.query(
    `SELECT IFNULL(MAX(CAST(SUBSTRING(isp_nomor, ?) AS UNSIGNED)), 0) AS maks
     FROM ${T.hdr} WHERE isp_nomor LIKE ?`,
    [prefix.length + 1, `${prefix}%`],
  );
  return `${prefix}${String(Number(r.maks) + 1).padStart(3, "0")}`;
};

// Nama lengkap Adm Produksi = user yang menginput, diambil dari HRD lewat NIK
// akunnya (tuser.user_nik); gagal = pakai user_nama.
const namaAdmProduksi = async (q, user) => {
  const [[u]] = await q.query(
    `SELECT user_nik AS nik, user_nama AS nama FROM tuser WHERE user_kode = ?`,
    [user.kode],
  );
  const nik = String(u?.nik || "").trim();
  if (nik) {
    const [[k]] = await q.query(
      `SELECT kar_nama AS nama FROM hrd2.tkaryawan
       WHERE kar_nik = ? ORDER BY kar_status_aktif DESC LIMIT 1`,
      [nik],
    );
    const nama = String(k?.nama || "").trim();
    if (nama) {
      return nama;
    }
  }
  return String(u?.nama || user.nama || user.kode).trim();
};

// ── Operasi ─────────────────────────────────────────────────────────────────

const create = async (body, user) => {
  const { tglAwal, tglAkhir } = body || {};
  cekPeriode(tglAwal, tglAkhir);
  const nik = String(body?.nik || "").trim();
  if (!nik) {
    throw galat("SPV wajib dipilih");
  }
  pastikanCabang(CABANG, user, true);
  const potKoperasi = cekPotongan(body?.potKoperasi);
  const keterangan = String(body?.keterangan || "")
    .trim()
    .slice(0, 200);

  return jalankanTransaksi(async (conn) => {
    await pastikanTidakBentrok(conn, nik, tglAwal, tglAkhir, 0);
    const tarif = await muatTarif(conn, nik, tglAwal);
    const nomor = await buatNomor(conn, tglAwal);
    const adm = await namaAdmProduksi(conn, user);
    const [ins] = await conn.query(
      `INSERT INTO ${T.hdr}
         (isp_nomor, isp_pab_kode, isp_tgl_awal, isp_tgl_akhir, isp_nik,
          isp_pot_koperasi, isp_keterangan, isp_adm_nama,
          isp_user_create, isp_date_create, isp_user_modified, isp_date_modified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, NOW())`,
      [
        nomor,
        CABANG,
        tglAwal,
        tglAkhir,
        nik,
        potKoperasi,
        keterangan,
        adm,
        user.kode,
        user.kode,
      ],
    );
    const h = { id: ins.insertId, tglAwal, tglAkhir, nik, potKoperasi };
    const hasil = await hitungSekarang(conn, h, tarif);
    await simpanHasil(conn, h, tarif, hasil, user);
    return { Id: h.id, Nomor: nomor, Peringatan: hasil.peringatan };
  });
};

const hitungUlang = async (id, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true });
    if (h.status !== "DRAFT") {
      throw galat(
        `Periode ${h.nomor} berstatus ${h.status}, hanya DRAFT yang bisa dihitung ulang`,
        409,
      );
    }
    const tarif = await muatTarif(conn, h.nik, h.tglAwal);
    const hasil = await hitungSekarang(conn, h, tarif);
    await simpanHasil(conn, h, tarif, hasil, user);
    return { Id: h.id, Nomor: h.nomor, Peringatan: hasil.peringatan };
  });

// Ubah periode, SPV, keterangan, atau potongan koperasi; simpan = hitung ulang
const update = async (id, body, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true });
    if (h.status !== "DRAFT") {
      throw galat(
        `Periode ${h.nomor} berstatus ${h.status}, hanya DRAFT yang bisa diubah`,
        409,
      );
    }
    const tglAwal = body?.tglAwal ?? h.tglAwal;
    const tglAkhir = body?.tglAkhir ?? h.tglAkhir;
    cekPeriode(tglAwal, tglAkhir);
    const nik = String(body?.nik ?? h.nik).trim();
    const potKoperasi =
      body?.potKoperasi === undefined
        ? h.potKoperasi
        : cekPotongan(body.potKoperasi);
    const keterangan = String(body?.keterangan ?? h.keterangan)
      .trim()
      .slice(0, 200);
    await pastikanTidakBentrok(conn, nik, tglAwal, tglAkhir, h.id);
    const tarif = await muatTarif(conn, nik, tglAwal);
    await conn.query(
      `UPDATE ${T.hdr} SET isp_tgl_awal = ?, isp_tgl_akhir = ?, isp_nik = ?,
              isp_pot_koperasi = ?, isp_keterangan = ? WHERE isp_id = ?`,
      [tglAwal, tglAkhir, nik, potKoperasi, keterangan, h.id],
    );
    const baru = { ...h, tglAwal, tglAkhir, nik, potKoperasi };
    const hasil = await hitungSekarang(conn, baru, tarif);
    await simpanHasil(conn, baru, tarif, hasil, user);
    return { Id: h.id, Nomor: h.nomor, Peringatan: hasil.peringatan };
  });

const ubahStatus = async (id, statusBaru, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true });
    const tujuan = norm(statusBaru);
    if (h.status === "DRAFT" && tujuan === "FINAL") {
      // Data sumber (periode Cetak, absensi, tarif) tidak boleh berubah sejak hitungan terakhir
      const hasil = await hitungSekarang(conn, h, snapshotKeTarif(h.snapshot));
      if (
        round2(hasil.outputMeter) !== round2(h.outputMeter) ||
        round2(hasil.dasarBiaya) !== round2(h.dasarBiaya) ||
        hasil.pembulatan !== Number(h.pembulatan)
      ) {
        throw galat(
          "Data sumber berubah sejak hitungan terakhir. Hitung ulang dulu",
          409,
        );
      }
      if (hasil.tanpaData.length > 0) {
        throw galat(
          `Tanggal ${hasil.tanpaData.join(", ")} belum ada di periode Cetak. Lengkapi periode Cetak dulu`,
          409,
        );
      }
      if (hasil.terima < 0) {
        throw galat("Potongan koperasi melebihi insentif", 409);
      }
      await conn.query(
        `UPDATE ${T.hdr} SET isp_status = 'FINAL', isp_final_user = ?, isp_final_date = NOW(),
                isp_user_modified = ?, isp_date_modified = NOW() WHERE isp_id = ?`,
        [user.kode, user.kode, h.id],
      );
    } else if (h.status === "FINAL" && tujuan === "DRAFT") {
      if (!adalahSuperadmin(user)) {
        throw galat("Insentif FINAL hanya bisa dibuka oleh superadmin", 403);
      }
      await conn.query(
        `UPDATE ${T.hdr} SET isp_status = 'DRAFT', isp_final_user = '', isp_final_date = NULL,
                isp_user_modified = ?, isp_date_modified = NOW() WHERE isp_id = ?`,
        [user.kode, h.id],
      );
    } else {
      throw galat(
        `Perubahan status ${h.status} ke ${tujuan || "(kosong)"} tidak diizinkan`,
        409,
      );
    }
    return { Id: h.id, Nomor: h.nomor, Status: tujuan };
  });

// Detail untuk form dan cetakan. Periode DRAFT dihitung ulang di memori untuk
// peringatan dan penanda PerluHitungUlang; FINAL hanya data tersimpan.
const getDetail = async (id, user) => {
  const h = await muatHeader(db, id, user, { tulis: false });
  const [[r]] = await db.query(
    `SELECT isp_nomor AS Nomor, isp_pab_kode AS Cabang, isp_status AS Status,
            DATE_FORMAT(isp_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(isp_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            isp_nik AS Nik, isp_nama AS Nama, isp_keterangan AS Keterangan,
            isp_total_meter * 1e0 AS TotalMeter, isp_meter_kurang * 1e0 AS MeterKurang,
            isp_output_meter * 1e0 AS OutputMeter, isp_total_biaya * 1e0 AS TotalBiaya,
            isp_biaya_kurang * 1e0 AS BiayaKurang, isp_dasar_biaya * 1e0 AS DasarBiaya,
            isp_persen * 1e0 AS Persen, isp_pengali * 1e0 AS Pengali,
            isp_insentif * 1e0 AS Insentif, isp_pembulatan * 1e0 AS Pembulatan,
            isp_pot_koperasi * 1e0 AS PotKoperasi, isp_terima * 1e0 AS Terima,
            isp_adm_nama AS AdmProduksi, isp_user_create AS UserCreate,
            DATE_FORMAT(isp_dihitung_date, '%Y-%m-%d %H:%i:%s') AS DihitungDate,
            DATE_FORMAT(isp_final_date, '%Y-%m-%d %H:%i:%s') AS FinalDate
     FROM ${T.hdr} WHERE isp_id = ?`,
    [h.id],
  );
  const [hari] = await db.query(
    `SELECT DATE_FORMAT(ish_tanggal, '%Y-%m-%d') AS Tanggal, ish_libur AS Libur,
            ish_hadir AS Hadir, ish_kurang AS Kurang,
            ish_meter * 1e0 AS Meter, ish_biaya * 1e0 AS Biaya
     FROM ${T.hari} WHERE ish_isp_id = ? ORDER BY ish_tanggal`,
    [h.id],
  );
  let peringatan = [];
  let perluHitungUlang = 0;
  const tarif = h.snapshot ? snapshotKeTarif(h.snapshot) : null;
  if (h.status === "DRAFT" && tarif) {
    const hasil = await hitungSekarang(db, h, tarif);
    peringatan = hasil.peringatan;
    perluHitungUlang =
      round2(hasil.outputMeter) !== round2(h.outputMeter) ||
      round2(hasil.dasarBiaya) !== round2(h.dasarBiaya) ||
      hasil.pembulatan !== Number(h.pembulatan)
        ? 1
        : 0;
  }
  return {
    Id: h.id,
    ...r,
    Hari: hari,
    Tier: tarif ? tarif.tier : [],
    Peringatan: peringatan,
    PerluHitungUlang: perluHitungUlang,
  };
};

// Pratinjau (mode tambah): hitung tanpa menyimpan, bentuk sama dengan getDetail
const pratinjau = async (body, user) => {
  const { tglAwal, tglAkhir } = body || {};
  cekPeriode(tglAwal, tglAkhir);
  const nik = String(body?.nik || "").trim();
  if (!nik) {
    throw galat("SPV wajib dipilih");
  }
  pastikanCabang(CABANG, user, true);
  const potKoperasi = cekPotongan(body?.potKoperasi);
  await pastikanTidakBentrok(db, nik, tglAwal, tglAkhir, 0);
  const tarif = await muatTarif(db, nik, tglAwal);
  const adm = await namaAdmProduksi(db, user);
  const h = { id: 0, tglAwal, tglAkhir, nik, potKoperasi };
  const r = await hitungSekarang(db, h, tarif);
  const keterangan = String(body?.keterangan || "")
    .trim()
    .slice(0, 200);
  return {
    Id: 0,
    Nomor: "",
    Cabang: CABANG,
    Status: "DRAFT",
    TglAwal: tglAwal,
    TglAkhir: tglAkhir,
    Nik: nik,
    Nama: r.nama,
    Keterangan: keterangan,
    TotalMeter: r.totalMeter,
    MeterKurang: r.meterKurang,
    OutputMeter: r.outputMeter,
    TotalBiaya: r.totalBiaya,
    BiayaKurang: r.biayaKurang,
    DasarBiaya: r.dasarBiaya,
    Persen: r.persen,
    Pengali: r.pengali,
    Insentif: r.insentif,
    Pembulatan: r.pembulatan,
    PotKoperasi: r.potKoperasi,
    Terima: r.terima,
    AdmProduksi: adm,
    UserCreate: user.kode,
    DihitungDate: null,
    FinalDate: null,
    Hari: r.hari.map((x) => ({
      Tanggal: x.tanggal,
      Libur: x.libur ? 1 : 0,
      Hadir: x.hadir ? 1 : 0,
      Kurang: x.kurang ? 1 : 0,
      Meter: x.meter,
      Biaya: x.biaya,
    })),
    Tier: tarif.tier,
    Peringatan: r.peringatan,
    PerluHitungUlang: 0,
  };
};

// SPV penerima pada master tarif yang berlaku di tanggal tertentu (untuk pilihan di form)
const daftarSpv = async (tanggal) => {
  if (!REGEX_TANGGAL.test(String(tanggal || ""))) {
    throw galat("Tanggal tidak valid");
  }
  const [[t]] = await db.query(
    `SELECT ist_id AS id FROM ${T.tarif} WHERE ist_berlaku_mulai <= ?
     ORDER BY ist_berlaku_mulai DESC LIMIT 1`,
    [tanggal],
  );
  if (!t) {
    return [];
  }
  const [spv] = await db.query(
    `SELECT ists_nik AS nik FROM ${T.spv} WHERE ists_ist_id = ? ORDER BY ists_nik`,
    [t.id],
  );
  if (spv.length === 0) {
    return [];
  }
  const niks = spv.map((x) => x.nik);
  const [kar] = await db.query(
    `SELECT kar_nik AS nik, kar_nama AS nama, kar_status_aktif AS aktif
     FROM hrd2.tkaryawan WHERE kar_nik IN (?) ORDER BY kar_status_aktif DESC`,
    [niks],
  );
  const peta = new Map();
  for (const k of kar) {
    if (!peta.has(k.nik)) {
      peta.set(k.nik, String(k.nama || "").trim());
    }
  }
  return niks.map((nik) => ({ Nik: nik, Nama: peta.get(nik) || nik }));
};

module.exports = {
  create,
  update,
  hitungUlang,
  ubahStatus,
  getDetail,
  daftarSpv,
  pratinjau,
};
