const db = require("../../config/database");

// ============================================================
// Tarif Upah Borongan (menu 2002) — FORM SERVICE
//  - saat ini hanya divisi CETAK; struktur tarif Quiring, Jahit, dan Lipat
//    berbeda (upah per pcs) dan dibuat setelah Cetak selesai
//  - satu versi = header (parameter) + 4 daftar: plangkan, bonus, status
//    karyawan baru, premi masa kerja
//  - simpan = ganti seluruh isi daftar dalam satu transaksi
// ============================================================

const DIVISI_TERSEDIA = ["CETAK", "QUIRING", "JAHIT", "LIPAT"];
// Quiring: upah per hasil kerja (tanpa plangkan dan bonus target)
const JENIS_HASIL = ["OVEN", "JEMURAN", "POTONG_TAMBAHAN", "COLLY"];
// Jahit: tarif tali, tarif pokok untuk panjang < 1 m, dan upah harian karyawan
// baru (parameter disimpan, hitungannya belum dipakai)
const JENIS_HASIL_JAHIT = ["TALI", "PANJANG_KURANG_1", "HARIAN_BARU"];
// Lipat: hanya upah harian karyawan baru (parameter disimpan, belum dipakai)
const JENIS_HASIL_LIPAT = ["HARIAN_BARU"];
const STATUS_KARYAWAN = ["BELUM", "SUDAH"];

const galat = (pesan, status = 400) =>
  Object.assign(new Error(pesan), { status });

const angka = (v, label, min, max, desimal = 2) => {
  const teks = String(v ?? "")
    .trim()
    .replace(",", ".");
  if (teks === "") throw galat(`${label} wajib diisi.`);
  const n = Number(teks);
  if (!Number.isFinite(n)) throw galat(`${label} harus berupa angka.`);
  if (n < min || n > max)
    throw galat(`${label} harus antara ${min} dan ${max}.`);
  const f = 10 ** desimal;
  return Math.round(n * f) / f;
};

const bulat = (v, label, min, max) => {
  const teks = String(v ?? "").trim();
  if (!/^\d+$/.test(teks)) throw galat(`${label} harus berupa bilangan bulat.`);
  const n = Number(teks);
  if (n < min || n > max)
    throw galat(`${label} harus antara ${min} dan ${max}.`);
  return n;
};

// tabel berkolasi latin1: karakter di luar latin1 diganti "?"
const bersih = (s, max) =>
  String(s || "")
    .replace(/[^\u0000-ÿ]/g, "?")
    .trim()
    .slice(0, max);

const tanggal = (v, label) => {
  const s = String(v || "").trim();
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime())) {
    throw galat(`${label} tidak valid (format tahun-bulan-tanggal).`);
  }
  if (d.toISOString().slice(0, 10) !== s) throw galat(`${label} tidak valid.`);
  return s;
};

const daftar = (v, label, maks) => {
  if (!Array.isArray(v) || v.length === 0) {
    throw galat(`${label} wajib diisi minimal satu baris.`);
  }
  if (v.length > maks) throw galat(`${label} terlalu banyak baris.`);
  return v;
};

// Urutan wajib 1, 2, 3, ... tanpa lompat (mengisi celah = kesalahan input).
const harusBerurutan = (angkaUrut, label) => {
  angkaUrut.forEach((n, i) => {
    if (n !== i + 1) {
      throw galat(`${label} harus berurutan dari 1 tanpa lompat.`);
    }
  });
};

const bacaPayload = (p) => {
  const divisi = String(p?.divisi || "CETAK")
    .trim()
    .toUpperCase();
  if (!DIVISI_TERSEDIA.includes(divisi)) {
    throw galat(
      "Struktur tarif divisi ini belum tersedia. Saat ini Cetak, Quiring, Jahit, dan Lipat.",
    );
  }
  const cetak = divisi === "CETAK";
  const jahit = divisi === "JAHIT";
  const lipat = divisi === "LIPAT";

  const hdr = {
    divisi,
    berlakuMulai: tanggal(p?.berlakuMulai, "Tanggal berlaku"),
    keterangan: bersih(p?.keterangan, 200),
    lemburPerJam: angka(p?.lemburPerJam, "Lembur per jam", 0, 9999999.99),
    lemburPengaliLibur: angka(
      p?.lemburPengaliLibur,
      "Pengali lembur hari libur",
      1,
      99.99,
    ),
    uangMakan: angka(p?.uangMakan, "Uang makan", 0, 9999999.99),
    minJamLemburMakan: bulat(
      p?.minJamLemburMakan,
      "Minimal jam lembur untuk uang makan",
      0,
      24,
    ),
    // 0 = wajib hadir di semua hari kerja efektif (libur dihitung hadir)
    minHadirPremi: bulat(p?.minHadirPremi, "Minimal hadir untuk premi", 0, 31),
    targetM: cetak
      ? angka(p?.targetM, "Target meter per periode", 1, 9999999999.99)
      : 0,
    faktorPendek: cetak
      ? angka(p?.faktorPendek, "Faktor tarif order pendek", 1, 99.99)
      : 1,
    ambangPendekM: cetak
      ? angka(p?.ambangPendekM, "Batas meter order pendek", 0, 9999999999.99)
      : 0,
    pengaliPoolLibur: angka(
      p?.pengaliPoolLibur,
      "Pengali upah hari Minggu/libur",
      1,
      99.99,
    ),
  };

  // Plangkan: kunci (jumlah, lebar); per lebar jumlah harus 1, 2, 3, ...
  const plangkan = (
    cetak ? daftar(p?.plangkan, "Tarif plangkan", 200) : []
  ).map((r, i) => ({
    jumlah: bulat(r?.jumlah, `Plangkan baris ${i + 1}: jumlah`, 1, 99),
    lebar: angka(r?.lebar, `Plangkan baris ${i + 1}: lebar`, 0.01, 99.99),
    tarif: angka(r?.tarif, `Plangkan baris ${i + 1}: tarif`, 0.01, 9999999.99),
  }));
  const perLebar = new Map();
  for (const r of plangkan) {
    const k = r.lebar.toFixed(2);
    if (!perLebar.has(k)) perLebar.set(k, []);
    perLebar.get(k).push(r.jumlah);
  }
  for (const [lebar, jumlah] of perLebar) {
    const urut = [...jumlah].sort((a, b) => a - b);
    if (new Set(urut).size !== urut.length) {
      throw galat(`Plangkan lebar ${lebar}: ada jumlah plangkan yang dobel.`);
    }
    harusBerurutan(urut, `Jumlah plangkan lebar ${lebar}`);
  }

  // Bonus: batas bawah meter, naik, baris pertama harus 0.
  const bonus = (cetak ? daftar(p?.bonus, "Tarif bonus", 10) : [])
    .map((r, i) => ({
      dariM: angka(
        r?.dariM,
        `Bonus baris ${i + 1}: dari meter`,
        0,
        9999999999.99,
      ),
      tarif: angka(r?.tarif, `Bonus baris ${i + 1}: tarif`, 0, 9999999.99),
    }))
    .sort((a, b) => a.dariM - b.dariM);
  if (cetak && bonus[0].dariM !== 0) {
    throw galat("Tarif bonus: baris pertama harus dimulai dari 0 meter.");
  }
  if (new Set(bonus.map((r) => r.dariM)).size !== bonus.length) {
    throw galat("Tarif bonus: ada batas meter yang dobel.");
  }

  // Status karyawan baru: per status bulan harus 1, 2, 3, ... (boleh kosong).
  const status = (Array.isArray(p?.status) ? p.status : []).map((r, i) => {
    const st = String(r?.status || "")
      .trim()
      .toUpperCase();
    if (!STATUS_KARYAWAN.includes(st)) {
      throw galat(`Status baris ${i + 1}: harus BELUM atau SUDAH.`);
    }
    return {
      status: st,
      bulan: bulat(r?.bulan, `Status baris ${i + 1}: bulan`, 1, 99),
      tarif: angka(r?.tarif, `Status baris ${i + 1}: tarif`, 0, 1),
      subsidi: angka(r?.subsidi, `Status baris ${i + 1}: subsidi`, 0, 1),
    };
  });
  for (const st of STATUS_KARYAWAN) {
    const bulan = status
      .filter((r) => r.status === st)
      .map((r) => r.bulan)
      .sort((a, b) => a - b);
    if (new Set(bulan).size !== bulan.length) {
      throw galat(`Status ${st}: ada bulan yang dobel.`);
    }
    harusBerurutan(bulan, `Bulan status ${st}`);
  }

  // Premi: tahun mulai tier, naik, baris pertama harus 0.
  const premi = daftar(p?.premi, "Tarif premi", 30)
    .map((r, i) => ({
      tahunMulai: bulat(
        r?.tahunMulai,
        `Premi baris ${i + 1}: tahun mulai`,
        0,
        99,
      ),
      premi: angka(r?.premi, `Premi baris ${i + 1}: premi`, 0, 9999999.99),
    }))
    .sort((a, b) => a.tahunMulai - b.tahunMulai);
  if (premi[0].tahunMulai !== 0) {
    throw galat("Tarif premi: baris pertama harus dimulai dari tahun 0.");
  }
  if (new Set(premi.map((r) => r.tahunMulai)).size !== premi.length) {
    throw galat("Tarif premi: ada tahun mulai yang dobel.");
  }

  // Tarif hasil kerja (Quiring dan Jahit): semua jenisnya wajib terisi
  const jenisHasil = cetak
    ? []
    : jahit
      ? JENIS_HASIL_JAHIT
      : lipat
        ? JENIS_HASIL_LIPAT
        : JENIS_HASIL;
  const hasil = jenisHasil.map((jenis) => ({
    jenis,
    tarif: angka(
      (Array.isArray(p?.hasil) ? p.hasil : []).find((r) => r?.jenis === jenis)
        ?.tarif,
      `Tarif ${jenis}`,
      0.01,
      9999999.99,
    ),
  }));

  // Tabel tarif Jahit: panjang SPK (pokok) dan meter jahit tambahan (tambahan)
  const tabelJahit = (nilai, label, jenis) => {
    const baris = daftar(nilai, label, 100)
      .map((r, i) => ({
        jenis,
        dari: angka(r?.dari, `${label} baris ${i + 1}: meter`, 0.01, 999.99),
        tarif: bulat(r?.tarif, `${label} baris ${i + 1}: tarif`, 1, 9999999),
      }))
      .sort((a, b) => a.dari - b.dari);
    if (new Set(baris.map((r) => r.dari)).size !== baris.length) {
      throw galat(`${label}: ada meter yang dobel.`);
    }
    return baris;
  };
  // Lipat memakai tabel yang sama: POKOK = tarif lipat menurut panjang produk,
  // TAMBAHAN = tarif plong menurut jumlah mata ayam
  const tarifJahit = jahit
    ? [
        ...tabelJahit(p?.pokok, "Tarif pokok", "POKOK"),
        ...tabelJahit(p?.tambahan, "Tarif jahit tambahan", "TAMBAHAN"),
      ]
    : lipat
      ? [
          ...tabelJahit(p?.pokok, "Tarif lipat", "POKOK"),
          ...tabelJahit(p?.tambahan, "Tarif plong", "TAMBAHAN"),
        ]
      : [];

  return { hdr, plangkan, bonus, status, premi, hasil, tarifJahit };
};

const simpanDaftar = async (conn, id, d) => {
  if (d.plangkan.length > 0) {
    await conn.query(
      `INSERT INTO tupah_tarif_plangkan (utp_uth_id, utp_jumlah, utp_lebar, utp_tarif)
       VALUES ?`,
      [d.plangkan.map((r) => [id, r.jumlah, r.lebar, r.tarif])],
    );
  }
  if (d.bonus.length > 0) {
    await conn.query(
      `INSERT INTO tupah_tarif_bonus (utb_uth_id, utb_dari_m, utb_tarif) VALUES ?`,
      [d.bonus.map((r) => [id, r.dariM, r.tarif])],
    );
  }
  if (d.hasil.length > 0) {
    await conn.query(
      `INSERT INTO tupah_tarif_hasil (uta_uth_id, uta_jenis, uta_tarif) VALUES ?`,
      [d.hasil.map((r) => [id, r.jenis, r.tarif])],
    );
  }
  if (d.tarifJahit.length > 0) {
    await conn.query(
      `INSERT INTO tupah_tarif_jahit (utj_uth_id, utj_jenis, utj_dari, utj_tarif)
       VALUES ?`,
      [d.tarifJahit.map((r) => [id, r.jenis, r.dari, r.tarif])],
    );
  }
  if (d.status.length > 0) {
    await conn.query(
      `INSERT INTO tupah_tarif_status
         (uts_uth_id, uts_status, uts_bulan, uts_tarif, uts_subsidi)
       VALUES ?`,
      [d.status.map((r) => [id, r.status, r.bulan, r.tarif, r.subsidi])],
    );
  }
  await conn.query(
    `INSERT INTO tupah_tarif_premi (utm_uth_id, utm_tahun_mulai, utm_premi)
     VALUES ?`,
    [d.premi.map((r) => [id, r.tahunMulai, r.premi])],
  );
};

const hapusDaftar = async (conn, id) => {
  await conn.query(`DELETE FROM tupah_tarif_plangkan WHERE utp_uth_id = ?`, [
    id,
  ]);
  await conn.query(`DELETE FROM tupah_tarif_bonus WHERE utb_uth_id = ?`, [id]);
  await conn.query(`DELETE FROM tupah_tarif_status WHERE uts_uth_id = ?`, [id]);
  await conn.query(`DELETE FROM tupah_tarif_premi WHERE utm_uth_id = ?`, [id]);
  await conn.query(`DELETE FROM tupah_tarif_hasil WHERE uta_uth_id = ?`, [id]);
  await conn.query(`DELETE FROM tupah_tarif_jahit WHERE utj_uth_id = ?`, [id]);
};

const n = (v) => Number(v);

// ─────────────────────────────────────────────
// MUAT (satu versi lengkap)
// ─────────────────────────────────────────────
const muat = async (id) => {
  const [h] = await db.query(
    `SELECT uth_id AS Id, uth_divisi AS Divisi,
            DATE_FORMAT(uth_berlaku_mulai, '%Y-%m-%d') AS BerlakuMulai,
            IFNULL(uth_keterangan, '') AS Keterangan,
            uth_lembur_per_jam AS LemburPerJam,
            uth_lembur_pengali_libur AS LemburPengaliLibur,
            uth_uang_makan AS UangMakan,
            uth_min_jam_lembur_makan AS MinJamLemburMakan,
            uth_min_hadir_premi AS MinHadirPremi,
            uth_target_m_periode AS TargetM,
            uth_faktor_pendek AS FaktorPendek,
            uth_ambang_pendek_m AS AmbangPendekM,
            uth_pengali_pool_libur AS PengaliPoolLibur,
            uth_user_create AS UserCreate, uth_date_create AS DateCreate,
            uth_user_modified AS UserModified, uth_date_modified AS DateModified
     FROM tupah_tarif_hdr WHERE uth_id = ?`,
    [id],
  );
  if (h.length === 0) throw galat("Versi tarif tidak ditemukan.", 404);

  const [plangkan] = await db.query(
    `SELECT utp_jumlah AS Jumlah, utp_lebar AS Lebar, utp_tarif AS Tarif
     FROM tupah_tarif_plangkan WHERE utp_uth_id = ?
     ORDER BY utp_lebar, utp_jumlah`,
    [id],
  );
  const [bonus] = await db.query(
    `SELECT utb_dari_m AS DariM, utb_tarif AS Tarif
     FROM tupah_tarif_bonus WHERE utb_uth_id = ? ORDER BY utb_dari_m`,
    [id],
  );
  const [status] = await db.query(
    `SELECT uts_status AS Status, uts_bulan AS Bulan,
            uts_tarif AS Tarif, uts_subsidi AS Subsidi
     FROM tupah_tarif_status WHERE uts_uth_id = ?
     ORDER BY uts_status, uts_bulan`,
    [id],
  );
  const [premi] = await db.query(
    `SELECT utm_tahun_mulai AS TahunMulai, utm_premi AS Premi
     FROM tupah_tarif_premi WHERE utm_uth_id = ? ORDER BY utm_tahun_mulai`,
    [id],
  );

  const [hasil] = await db.query(
    `SELECT uta_jenis AS Jenis, uta_tarif AS Tarif
     FROM tupah_tarif_hasil WHERE uta_uth_id = ? ORDER BY uta_id`,
    [id],
  );

  const [jahit] = await db.query(
    `SELECT utj_jenis AS Jenis, utj_dari AS Dari, utj_tarif AS Tarif
     FROM tupah_tarif_jahit WHERE utj_uth_id = ? ORDER BY utj_dari`,
    [id],
  );

  const r = h[0];
  return {
    ...r,
    Pokok: jahit
      .filter((x) => x.Jenis === "POKOK")
      .map((x) => ({ Dari: n(x.Dari), Tarif: n(x.Tarif) })),
    Tambahan: jahit
      .filter((x) => x.Jenis === "TAMBAHAN")
      .map((x) => ({ Dari: n(x.Dari), Tarif: n(x.Tarif) })),
    Hasil: hasil.map((x) => ({ Jenis: x.Jenis, Tarif: n(x.Tarif) })),
    LemburPerJam: n(r.LemburPerJam),
    LemburPengaliLibur: n(r.LemburPengaliLibur),
    UangMakan: n(r.UangMakan),
    TargetM: r.TargetM === null ? null : n(r.TargetM),
    FaktorPendek: r.FaktorPendek === null ? null : n(r.FaktorPendek),
    AmbangPendekM: r.AmbangPendekM === null ? null : n(r.AmbangPendekM),
    PengaliPoolLibur:
      r.PengaliPoolLibur === null ? null : n(r.PengaliPoolLibur),
    Plangkan: plangkan.map((x) => ({
      Jumlah: x.Jumlah,
      Lebar: n(x.Lebar),
      Tarif: n(x.Tarif),
    })),
    Bonus: bonus.map((x) => ({ DariM: n(x.DariM), Tarif: n(x.Tarif) })),
    Status: status.map((x) => ({
      Status: x.Status,
      Bulan: x.Bulan,
      Tarif: n(x.Tarif),
      Subsidi: n(x.Subsidi),
    })),
    Premi: premi.map((x) => ({ TahunMulai: x.TahunMulai, Premi: n(x.Premi) })),
  };
};

// Bahan awal form "Versi baru": isi versi terbaru, tanpa Id dan tanggal.
// null bila divisi belum punya versi.
const muatTerbaru = async (divisi) => {
  const d = String(divisi || "CETAK")
    .trim()
    .toUpperCase();
  if (!DIVISI_TERSEDIA.includes(d)) {
    throw galat("Struktur tarif divisi ini belum tersedia.");
  }
  const [rows] = await db.query(
    `SELECT uth_id FROM tupah_tarif_hdr
     WHERE uth_divisi = ? ORDER BY uth_berlaku_mulai DESC LIMIT 1`,
    [d],
  );
  if (rows.length === 0) return null;
  const data = await muat(rows[0].uth_id);
  return { ...data, Id: null, BerlakuMulai: "", Keterangan: "" };
};

// ─────────────────────────────────────────────
// SIMPAN BARU
// ─────────────────────────────────────────────
const create = async (payload, user) => {
  const d = bacaPayload(payload);
  const h = d.hdr;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    let id;
    try {
      const [res] = await conn.query(
        `INSERT INTO tupah_tarif_hdr
           (uth_divisi, uth_berlaku_mulai, uth_keterangan, uth_lembur_per_jam,
            uth_lembur_pengali_libur, uth_uang_makan, uth_min_jam_lembur_makan,
            uth_min_hadir_premi, uth_target_m_periode, uth_faktor_pendek,
            uth_ambang_pendek_m, uth_pengali_pool_libur,
            uth_user_create, uth_date_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          h.divisi,
          h.berlakuMulai,
          h.keterangan,
          h.lemburPerJam,
          h.lemburPengaliLibur,
          h.uangMakan,
          h.minJamLemburMakan,
          h.minHadirPremi,
          h.targetM,
          h.faktorPendek,
          h.ambangPendekM,
          h.pengaliPoolLibur,
          user.kode,
        ],
      );
      id = res.insertId;
    } catch (err) {
      if (err.code === "ER_DUP_ENTRY") {
        throw galat(
          `Tarif ${h.divisi} dengan tanggal berlaku ${h.berlakuMulai} sudah ada.`,
        );
      }
      throw err;
    }
    await simpanDaftar(conn, id, d);
    await conn.commit();
    return { Id: id };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────
// UBAH
// ─────────────────────────────────────────────
const update = async (id, payload, user) => {
  const d = bacaPayload(payload);
  const h = d.hdr;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [ada] = await conn.query(
      `SELECT uth_divisi FROM tupah_tarif_hdr WHERE uth_id = ? FOR UPDATE`,
      [id],
    );
    if (ada.length === 0) throw galat("Versi tarif tidak ditemukan.", 404);
    if (ada[0].uth_divisi !== h.divisi) {
      throw galat("Divisi tidak bisa diubah setelah versi tarif dibuat.");
    }

    try {
      await conn.query(
        `UPDATE tupah_tarif_hdr
         SET uth_berlaku_mulai = ?, uth_keterangan = ?, uth_lembur_per_jam = ?,
             uth_lembur_pengali_libur = ?, uth_uang_makan = ?,
             uth_min_jam_lembur_makan = ?, uth_min_hadir_premi = ?,
             uth_target_m_periode = ?, uth_faktor_pendek = ?,
             uth_ambang_pendek_m = ?, uth_pengali_pool_libur = ?,
             uth_user_modified = ?, uth_date_modified = NOW()
         WHERE uth_id = ?`,
        [
          h.berlakuMulai,
          h.keterangan,
          h.lemburPerJam,
          h.lemburPengaliLibur,
          h.uangMakan,
          h.minJamLemburMakan,
          h.minHadirPremi,
          h.targetM,
          h.faktorPendek,
          h.ambangPendekM,
          h.pengaliPoolLibur,
          user.kode,
          id,
        ],
      );
    } catch (err) {
      if (err.code === "ER_DUP_ENTRY") {
        throw galat(
          `Tarif ${h.divisi} dengan tanggal berlaku ${h.berlakuMulai} sudah ada.`,
        );
      }
      throw err;
    }

    await hapusDaftar(conn, id);
    await simpanDaftar(conn, id, d);
    await conn.commit();
    return true;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = { muat, muatTerbaru, create, update };
