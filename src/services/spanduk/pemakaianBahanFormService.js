const db = require("../../config/database");
const returBahanForm = require("../garmen/returBahanFormService");
const {
  adalahSuperadmin,
  cabangUser,
  galat,
  teks,
  norm,
  round2,
  angka,
  cekTutupBuku,
} = require("./lhk/lhkCommon");

// Sama dengan rumus Butuh Yard: meter = yard x 0.9
const FAKTOR_MTR = 0.9;
// Selisih pembulatan 2 desimal pada stok yard
const TOLERANSI_YARD = 0.01;

const unik = (daftar) => [...new Set(daftar)];

// ── LHK Cetak ───────────────────────────────────────────────────────────────

/** Header LHK Cetak + cek cabang pabrik (superadmin bebas). */
const ambilLhk = async (q, nomor, user) => {
  const [[lhk]] = await q.query(
    `SELECT lch_nomor, DATE_FORMAT(lch_tanggal, '%Y-%m-%d') AS tanggal,
            lch_pab_kode, lch_sesi, lch_apv_status
     FROM tlhk_cetak_hdr WHERE lch_nomor = ?`,
    [nomor],
  );
  if (!lhk) throw galat(`LHK Cetak ${nomor} tidak ditemukan.`, "notFound");
  if (!adalahSuperadmin(user) && norm(lhk.lch_pab_kode) !== cabangUser(user)) {
    throw galat("LHK Cetak ini bukan milik cabang Anda.", "forbidden");
  }
  return lhk;
};

/** SPK/MAP di LHK Cetak, urut nomor. */
const ambilDaftarSpk = async (q, nomorLhk) => {
  const [rows] = await q.query(
    `SELECT TRIM(lcd_spk_nomor) AS spk, lcd_qty_cetak AS qty_cetak
     FROM tlhk_cetak_dtl
     WHERE lcd_lch_nomor = ?
     ORDER BY lcd_spk_nomor`,
    [nomorLhk],
  );
  return rows.map((r) => ({ spk: r.spk, qty_cetak: Number(r.qty_cetak) || 0 }));
};

/**
 * Info SPK atau MAP (LHK Cetak boleh memuat keduanya).
 * Kebutuhan yard hanya ada di SPK; MAP: null.
 */
const ambilInfoSpk = async (q, daftar) => {
  const peta = new Map();
  if (daftar.length === 0) return peta;
  const [rows] = await q.query(
    `SELECT spk_nomor AS nomor, spk_nama AS nama, spk_jumlah AS jumlah,
            spk_cab AS cab, spk_bhn_kode AS bahan_kode,
            spk_bhn_butuh_yard AS butuh_yard, 'SPK' AS jenis
     FROM tspk WHERE spk_nomor IN (?)
     UNION ALL
     SELECT mspk_nomor, mspk_nama, mspk_jumlah, mspk_cab, '', NULL, 'MAP'
     FROM tmemospk WHERE mspk_nomor IN (?)`,
    [daftar, daftar],
  );
  for (const r of rows) {
    const nomor = teks(r.nomor);
    if (!peta.has(nomor)) {
      peta.set(nomor, {
        nomor,
        nama: r.nama,
        jumlah: r.jumlah,
        cab: r.cab,
        jenis: r.jenis,
        bahan_kode: teks(r.bahan_kode),
        butuh_yard: r.butuh_yard === null ? null : Number(r.butuh_yard),
      });
    }
  }
  return peta;
};

// ── Realisasi, roll, saldo ──────────────────────────────────────────────────

/**
 * Pasangan (SPK, roll) dari Realisasi aktif yang dialokasikan ke SPK itu:
 * format baru lewat tproduksiminta_dtl3, format lama lewat promin_spk_nomor.
 * Dua query lalu digabung di JS (menghindari UNION lintas tabel).
 */
const ambilPasangan = async (q, daftarSpk) => {
  if (daftarSpk.length === 0) return [];
  const [baru] = await q.query(
    `SELECT a.promind3_spk_nomor AS spk, d2.promind2_barcode AS barcode,
            d2.promind2_bhn_kode AS bhn_kode, h.promin_nomor AS promin
     FROM tproduksiminta_dtl3 a
     JOIN tproduksiminta_hdr h
       ON h.promin_nomor = a.promind3_promin_nomor AND h.promin_aktif = 'Y'
     JOIN tproduksiminta_dtl2 d2 ON d2.promind2_promin_nomor = h.promin_nomor
     WHERE a.promind3_spk_nomor IN (?) AND a.promind3_jumlah > 0
       AND IFNULL(d2.promind2_barcode, '') <> ''`,
    [daftarSpk],
  );
  const [lama] = await q.query(
    `SELECT h.promin_spk_nomor AS spk, d2.promind2_barcode AS barcode,
            d2.promind2_bhn_kode AS bhn_kode, h.promin_nomor AS promin
     FROM tproduksiminta_hdr h
     JOIN tproduksiminta_dtl2 d2 ON d2.promind2_promin_nomor = h.promin_nomor
     WHERE h.promin_aktif = 'Y' AND h.promin_spk_nomor IN (?)
       AND IFNULL(d2.promind2_barcode, '') <> ''`,
    [daftarSpk],
  );
  const hasil = new Map();
  for (const r of [...baru, ...lama]) {
    const spk = teks(r.spk);
    const barcode = norm(r.barcode);
    const kunci = `${spk}|${barcode}`;
    if (!hasil.has(kunci)) {
      hasil.set(kunci, {
        spk,
        barcode,
        bhn_kode: teks(r.bhn_kode),
        promin: r.promin,
      });
    }
  }
  return [...hasil.values()];
};

/**
 * Saldo roll (yard) secara global, bukan per SPK:
 *   diterima = jumlah Realisasi aktif untuk barcode itu
 *   terpakai = pakai + waste di dokumen Pemakaian LAIN (nomorSendiri dikecualikan)
 * Roll yang di dokumen lain ditandai "kembalikan sisa" dianggap tertutup:
 * saldo 0 karena sisanya menunggu Retur.
 */
const ambilSaldoRoll = async (q, barcodes, nomorSendiri) => {
  const peta = new Map();
  if (barcodes.length === 0) return peta;
  const [terima] = await q.query(
    `SELECT d2.promind2_barcode AS barcode, SUM(d2.promind2_jumlah) AS diterima
     FROM tproduksiminta_dtl2 d2
     JOIN tproduksiminta_hdr h
       ON h.promin_nomor = d2.promind2_promin_nomor AND h.promin_aktif = 'Y'
     WHERE d2.promind2_barcode IN (?)
     GROUP BY d2.promind2_barcode`,
    [barcodes],
  );
  const [pakai] = await q.query(
    `SELECT pmbd_barcode AS barcode,
            SUM(pmbd_pakai + pmbd_waste) AS terpakai,
            MIN(CASE WHEN pmbd_retur = 'Y' THEN pmbd_pmb_nomor END) AS nomor_tutup
     FROM tpemakaian_bahan_dtl
     WHERE pmbd_barcode IN (?) AND pmbd_pmb_nomor <> ?
     GROUP BY pmbd_barcode`,
    [barcodes, nomorSendiri],
  );
  const petaPakai = new Map(pakai.map((r) => [norm(r.barcode), r]));
  for (const r of terima) {
    const barcode = norm(r.barcode);
    const diterima = Number(r.diterima) || 0;
    const p = petaPakai.get(barcode);
    const terpakai = p ? Number(p.terpakai) || 0 : 0;
    const tutup = p && p.nomor_tutup ? p.nomor_tutup : null;
    peta.set(barcode, {
      diterima_yard: round2(diterima),
      saldo_yard: tutup ? 0 : round2(diterima - terpakai),
      tertutup_oleh: tutup,
    });
  }
  return peta;
};

/** Total Permintaan Bahan format baru per (SPK/MAP, bahan). */
const ambilMinta = async (q, daftarSpk) => {
  if (daftarSpk.length === 0) return [];
  const [rows] = await q.query(
    `SELECT d.mind_spk_nomor AS spk, h.min_bhn_kode AS bhn_kode,
            SUM(d.mind_jumlah) AS jumlah
     FROM tmintabahan_dtl d
     JOIN tmintabahan_hdr h ON h.min_nomor = d.mind_nomor
     WHERE d.mind_spk_nomor IN (?) AND IFNULL(h.min_bhn_kode, '') <> ''
     GROUP BY d.mind_spk_nomor, h.min_bhn_kode`,
    [daftarSpk],
  );
  return rows.map((r) => ({
    spk: teks(r.spk),
    bhn_kode: teks(r.bhn_kode),
    jumlah: Number(r.jumlah) || 0,
  }));
};

/**
 * Alokasi per Realisasi dan pemakaian yang sudah terjadi (dokumen lain), dipakai
 * form untuk menebak default "kembalikan sisa": sisa roll boleh dikembalikan bila
 * semua SPK lain di Realisasi yang sama sudah memakai >= alokasinya.
 */
const ambilRealisasi = async (q, daftarPromin, nomorSendiri) => {
  if (daftarPromin.length === 0) return [];
  const [alokBaru] = await q.query(
    `SELECT promind3_promin_nomor AS promin, promind3_spk_nomor AS spk,
            promind3_jumlah AS jumlah
     FROM tproduksiminta_dtl3
     WHERE promind3_promin_nomor IN (?)`,
    [daftarPromin],
  );
  // Format lama: seluruh Realisasi untuk satu SPK (tanpa baris dtl3)
  const [alokLama] = await q.query(
    `SELECT h.promin_nomor AS promin, h.promin_spk_nomor AS spk,
            (SELECT IFNULL(SUM(x.promind_Jumlah), 0)
             FROM tproduksiminta_dtl x
             WHERE x.promind_promin_Nomor = h.promin_nomor) AS jumlah
     FROM tproduksiminta_hdr h
     WHERE h.promin_nomor IN (?) AND IFNULL(h.promin_spk_nomor, '') <> ''
       AND NOT EXISTS (SELECT 1 FROM tproduksiminta_dtl3 a
                       WHERE a.promind3_promin_nomor = h.promin_nomor)`,
    [daftarPromin],
  );
  const [pakai] = await q.query(
    `SELECT r.promin, d.pmbd_spk_nomor AS spk,
            SUM(d.pmbd_pakai + d.pmbd_waste) AS terpakai
     FROM tpemakaian_bahan_dtl d
     JOIN (SELECT DISTINCT promind2_barcode AS barcode,
                           promind2_promin_nomor AS promin
           FROM tproduksiminta_dtl2
           WHERE promind2_promin_nomor IN (?)) r ON r.barcode = d.pmbd_barcode
     WHERE d.pmbd_pmb_nomor <> ?
     GROUP BY r.promin, d.pmbd_spk_nomor`,
    [daftarPromin, nomorSendiri],
  );
  const petaPakai = new Map(
    pakai.map((r) => [`${r.promin}|${teks(r.spk)}`, Number(r.terpakai) || 0]),
  );
  const hasil = new Map();
  for (const r of [...alokBaru, ...alokLama]) {
    const spk = teks(r.spk);
    if (!hasil.has(r.promin)) hasil.set(r.promin, []);
    hasil.get(r.promin).push({
      spk,
      jumlah: Number(r.jumlah) || 0,
      terpakai_lain: round2(petaPakai.get(`${r.promin}|${spk}`) ?? 0),
    });
  }
  return [...hasil.entries()].map(([nomor, alokasi]) => ({ nomor, alokasi }));
};

const ambilNamaBahan = async (q, kodeBahan) => {
  const peta = new Map();
  if (kodeBahan.length === 0) return peta;
  const [rows] = await q.query(
    `SELECT Bhn_kode AS kode, Bhn_Name AS nama, Bhn_satuan AS satuan
     FROM tbahan WHERE Bhn_kode IN (?)`,
    [kodeBahan],
  );
  for (const r of rows) peta.set(teks(r.kode), r);
  return peta;
};

// ── Data form ───────────────────────────────────────────────────────────────

/**
 * Semua data yang dibutuhkan grid SPK x roll untuk satu LHK Cetak.
 * nomorSendiri = dokumen Pemakaian yang sedang diedit (pemakaiannya tidak
 * dihitung sebagai "dipakai dokumen lain"); kosong untuk dokumen baru.
 */
const rakitForm = async (q, nomorLhk, nomorSendiri, user) => {
  const lhk = await ambilLhk(q, nomorLhk, user);
  const daftar = await ambilDaftarSpk(q, nomorLhk);
  const nomorSpk = daftar.map((b) => b.spk);
  const info = await ambilInfoSpk(q, nomorSpk);
  const pasangan = await ambilPasangan(q, nomorSpk);
  const barcodes = unik(pasangan.map((p) => p.barcode));
  const saldo = await ambilSaldoRoll(q, barcodes, nomorSendiri);
  const minta = await ambilMinta(q, nomorSpk);
  const realisasi = await ambilRealisasi(
    q,
    unik(pasangan.map((p) => p.promin)),
    nomorSendiri,
  );

  const bhnRoll = new Map();
  for (const p of pasangan) {
    if (!bhnRoll.has(p.barcode)) {
      bhnRoll.set(p.barcode, { bhn_kode: p.bhn_kode, promin: p.promin });
    }
  }
  const kodeBahan = unik([
    ...[...bhnRoll.values()].map((r) => r.bhn_kode),
    ...[...info.values()].map((s) => s.bahan_kode).filter(Boolean),
  ]);
  const bahan = await ambilNamaBahan(q, kodeBahan);

  const rolls = barcodes
    .map((barcode) => {
      const r = bhnRoll.get(barcode);
      const s = saldo.get(barcode);
      const b = bahan.get(r.bhn_kode);
      return {
        barcode,
        bhn_kode: r.bhn_kode,
        nama_bahan: b ? b.nama : "",
        satuan: b ? b.satuan : "",
        promin: r.promin,
        diterima_yard: s ? s.diterima_yard : 0,
        saldo_yard: s ? s.saldo_yard : 0,
        tertutup_oleh: s ? s.tertutup_oleh : null,
      };
    })
    .sort(
      (a, b) =>
        a.bhn_kode.localeCompare(b.bhn_kode) ||
        a.barcode.localeCompare(b.barcode),
    );

  const spk = daftar.map((b) => {
    const i = info.get(b.spk);
    return {
      nomor: b.spk,
      nama: i ? i.nama : "",
      jumlah: i ? i.jumlah : null,
      jenis: i ? i.jenis : "",
      ada: Boolean(i),
      bahan_kode: i ? i.bahan_kode : "",
      butuh_yard: i ? i.butuh_yard : null,
      qty_cetak: b.qty_cetak,
      rolls: pasangan.filter((p) => p.spk === b.spk).map((p) => p.barcode),
    };
  });

  return {
    lhk: {
      nomor: lhk.lch_nomor,
      tanggal: lhk.tanggal,
      pabrik: lhk.lch_pab_kode,
      sesi: lhk.lch_sesi,
      apv_status: lhk.lch_apv_status,
    },
    spk,
    rolls,
    minta,
    realisasi,
  };
};

/** Form baru / sinkron ulang. nomor = dokumen yang sedang diedit (opsional). */
const getFormLhk = async (nomorLhk, nomor, user) => {
  const no = teks(nomorLhk);
  if (!no) throw galat("LHK Cetak wajib dipilih.");
  const data = await rakitForm(db, no, teks(nomor), user);
  const [[ada]] = await db.query(
    `SELECT MIN(pmb_nomor) AS nomor FROM tpemakaian_bahan_hdr WHERE pmb_lhk_nomor = ?`,
    [no],
  );
  return { ...data, nomor_pmb: ada && ada.nomor ? ada.nomor : null };
};

const getDetail = async (nomor, user) => {
  const [[hdr]] = await db.query(
    `SELECT pmb_nomor, DATE_FORMAT(pmb_tanggal, '%Y-%m-%d') AS pmb_tanggal,
            pmb_lhk_nomor, pmb_keterangan
     FROM tpemakaian_bahan_hdr WHERE pmb_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw galat("Dokumen Pemakaian Bahan tidak ditemukan.", "notFound");
  if (!hdr.pmb_lhk_nomor) {
    throw galat("Dokumen ini tidak punya LHK Cetak (format lama).");
  }
  const data = await rakitForm(db, hdr.pmb_lhk_nomor, nomor, user);
  const [details] = await db.query(
    `SELECT d.pmbd_spk_nomor AS spk, d.pmbd_barcode AS barcode,
            d.pmbd_bhn_kode AS bhn_kode, d.pmbd_pakai AS pakai,
            d.pmbd_waste AS waste, d.pmbd_retur AS retur,
            d.pmbd_keterangan AS ket
     FROM tpemakaian_bahan_dtl d
     WHERE d.pmbd_pmb_nomor = ?
     ORDER BY d.pmbd_spk_nomor, d.pmbd_bhn_kode, d.pmbd_barcode`,
    [nomor],
  );
  const adaDiLhk = new Set(data.spk.map((s) => s.nomor));
  return {
    ...data,
    header: hdr,
    details: details.map((d) => ({
      ...d,
      pakai: Number(d.pakai),
      waste: Number(d.waste),
      retur: d.retur === "Y",
    })),
    // SPK/MAP yang sudah punya isian tetapi kini tidak ada lagi di LHK Cetak
    spk_hilang: unik(details.map((d) => teks(d.spk))).filter(
      (s) => !adaDiLhk.has(s),
    ),
    tanggal_berubah: hdr.pmb_tanggal !== data.lhk.tanggal,
    retur: await ambilRetur(db, nomor),
  };
};

/**
 * Lookup LHK Cetak untuk dokumen Pemakaian. Sengaja memakai menu Pemakaian
 * (bukan menu LHK Cetak) dan tidak menyaring status approval (keputusan
 * sementara: semua LHK Cetak boleh). Nomor_PMB terisi bila LHK sudah dipakai.
 */
const getLookupLhk = async (keyword, page, limit, user) => {
  const kata = teks(keyword);
  const limitNum = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), 100);
  const halaman = Math.max(Math.floor(Number(page)) || 1, 1);
  const offset = (halaman - 1) * limitNum;

  const kondisi = ["1 = 1"];
  const params = [];
  if (kata) {
    kondisi.push(
      `(c.lch_nomor LIKE ? OR EXISTS (
         SELECT 1 FROM tlhk_cetak_dtl x
         WHERE x.lcd_lch_nomor = c.lch_nomor AND x.lcd_spk_nomor LIKE ?))`,
    );
    params.push(`%${kata}%`, `%${kata}%`);
  }
  if (!adalahSuperadmin(user)) {
    kondisi.push("c.lch_pab_kode = ?");
    params.push(cabangUser(user));
  }
  const where = `WHERE ${kondisi.join(" AND ")}`;

  const [hitung] = await db.query(
    `SELECT COUNT(*) AS total FROM tlhk_cetak_hdr c ${where}`,
    params,
  );
  const [rows] = await db.query(
    `SELECT c.lch_nomor AS Nomor,
            DATE_FORMAT(c.lch_tanggal, '%Y-%m-%d') AS Tanggal,
            c.lch_pab_kode AS Kode_Pabrik,
            c.lch_sesi AS Sesi,
            c.lch_apv_status AS Apv_Status,
            (SELECT COUNT(*) FROM tlhk_cetak_dtl d
              WHERE d.lcd_lch_nomor = c.lch_nomor) AS Jml_SPK,
            (SELECT GROUP_CONCAT(d.lcd_spk_nomor ORDER BY d.lcd_spk_nomor
                                 SEPARATOR ', ')
               FROM tlhk_cetak_dtl d
              WHERE d.lcd_lch_nomor = c.lch_nomor) AS Daftar_SPK,
            (SELECT MIN(p.pmb_nomor) FROM tpemakaian_bahan_hdr p
              WHERE p.pmb_lhk_nomor = c.lch_nomor) AS Nomor_PMB
     FROM tlhk_cetak_hdr c
     ${where}
     ORDER BY c.lch_tanggal DESC, c.lch_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );
  return { items: rows, total: Number(hitung[0].total) };
};

// ── Simpan ──────────────────────────────────────────────────────────────────

/** PMB.yymm.NNNN. Lock diambil di saveData sebelum transaksi dimulai. */
const generateNomor = async (conn, tanggal) => {
  const prefix = `PMB.${tanggal.substring(2, 4)}${tanggal.substring(5, 7)}.`;
  // FOR UPDATE = pembacaan terbaru, bukan snapshot transaksi
  const [rows] = await conn.query(
    `SELECT IFNULL(MAX(CAST(RIGHT(pmb_nomor, 4) AS UNSIGNED)), 0) AS maks
     FROM tpemakaian_bahan_hdr WHERE pmb_nomor LIKE ? FOR UPDATE`,
    [`${prefix}%`],
  );
  const next = Number(rows[0].maks) + 1;
  if (next > 9999) {
    throw galat("Nomor Pemakaian Bahan bulan ini sudah penuh.");
  }
  return `${prefix}${String(next).padStart(4, "0")}`;
};

/**
 * Rapikan dan validasi baris tanpa DB. Baris dengan pakai dan waste 0 dibuang
 * (grid memuat semua kombinasi SPK x roll, hanya yang terisi yang disimpan).
 * Tanda "kembalikan sisa" berlaku per roll: Y bila ada satu baris roll itu bertanda Y.
 */
const siapkanBaris = (details) => {
  if (!Array.isArray(details)) throw galat("Isi minimal satu baris.");
  const sudah = new Set();
  const baris = [];
  for (const [i, d] of details.entries()) {
    const spk = teks(d.spk);
    const barcode = norm(d.barcode);
    if (!spk || !barcode) {
      throw galat(`Baris ${i + 1}: SPK dan roll wajib ada.`);
    }
    const kunci = `${spk}|${barcode}`;
    if (sudah.has(kunci)) {
      throw galat(`Roll ${barcode} untuk ${spk} muncul lebih dari sekali.`);
    }
    sudah.add(kunci);
    const pakai = angka(d.pakai, `Aktual ${barcode}`);
    const waste = angka(d.waste, `Waste ${barcode}`);
    if (pakai + waste <= 0) continue;
    baris.push({
      spk,
      barcode,
      bhnKode: "",
      pakai,
      waste,
      pakaiMtr: round2(pakai * FAKTOR_MTR),
      wasteMtr: round2(waste * FAKTOR_MTR),
      retur: d.retur === true || norm(d.retur) === "Y",
      ket: teks(d.ket).substring(0, 255),
    });
  }
  if (baris.length === 0) {
    throw galat("Isi minimal satu baris (aktual atau waste).");
  }
  const returRoll = new Set(baris.filter((b) => b.retur).map((b) => b.barcode));
  for (const b of baris) b.retur = returRoll.has(b.barcode);
  return baris;
};

/**
 * Simpan (baru/ubah). payload:
 * { nomor?, lhk, keterangan, details:[{ spk, barcode, pakai, waste, retur, ket }] }
 * Tanggal dokumen selalu mengikuti tanggal LHK Cetak (tidak diterima dari klien).
 * Stok produksi (GP036) tidak ditulis di sini: saldo roll dihitung dari
 * Realisasi dikurangi Pemakaian (Opsi B, tanpa ledger gudang produksi).
 */
const saveData = async (payload, user, isEdit = false) => {
  const nomorLhk = teks(payload.lhk);
  if (!nomorLhk) throw galat("LHK Cetak wajib dipilih.");
  const baris = siapkanBaris(payload.details);
  const keterangan = teks(payload.keterangan).substring(0, 255);

  const conn = await db.getConnection();
  let kunci = false;
  try {
    // Nomor baru: lock diambil SEBELUM transaksi dimulai. Lock yang sama
    // menjaga satu LHK Cetak hanya punya satu dokumen.
    if (!isEdit) {
      const [[k]] = await conn.query("SELECT GET_LOCK('pmb_nomor', 10) AS ok");
      if (Number(k.ok) !== 1) {
        throw galat("Sistem sibuk menomori dokumen, coba lagi.");
      }
      kunci = true;
    }
    await conn.beginTransaction();

    const lhk = await ambilLhk(conn, nomorLhk, user);
    const tanggal = lhk.tanggal;
    await cekTutupBuku(tanggal);

    let nomor = teks(payload.nomor);
    if (isEdit) {
      const [[lama]] = await conn.query(
        `SELECT pmb_lhk_nomor, DATE_FORMAT(pmb_tanggal, '%Y-%m-%d') AS tgl
         FROM tpemakaian_bahan_hdr WHERE pmb_nomor = ? FOR UPDATE`,
        [nomor],
      );
      if (!lama) {
        throw galat("Dokumen Pemakaian Bahan tidak ditemukan.", "notFound");
      }
      if (lama.pmb_lhk_nomor !== nomorLhk) {
        throw galat(
          "LHK Cetak tidak boleh diubah. Hapus dokumen lalu buat baru.",
        );
      }
      await cekTutupBuku(lama.tgl); // tanggal lama juga tidak boleh sudah ditutup
      await blokirBilaAdaRetur(conn, nomor);
    } else {
      const [dobel] = await conn.query(
        `SELECT pmb_nomor FROM tpemakaian_bahan_hdr WHERE pmb_lhk_nomor = ? LIMIT 1`,
        [nomorLhk],
      );
      if (dobel.length > 0) {
        throw galat(
          `LHK Cetak ${nomorLhk} sudah punya Pemakaian Bahan (${dobel[0].pmb_nomor}).`,
        );
      }
    }

    // SPK/MAP harus masih ada di LHK Cetak dan milik cabang user
    const daftarLhk = new Set(
      (await ambilDaftarSpk(conn, nomorLhk)).map((b) => b.spk),
    );
    const spkDipakai = unik(baris.map((b) => b.spk));
    const luar = spkDipakai.filter((s) => !daftarLhk.has(s));
    if (luar.length > 0) {
      throw galat(
        `SPK/MAP ${luar.join(", ")} tidak ada di LHK Cetak ${nomorLhk}. ` +
          `Sinkron ulang dari LHK, lalu kosongkan barisnya.`,
      );
    }
    const info = await ambilInfoSpk(conn, spkDipakai);
    for (const s of spkDipakai) {
      const i = info.get(s);
      if (!i) throw galat(`SPK/MAP ${s} tidak ditemukan.`, "notFound");
      if (!adalahSuperadmin(user) && norm(i.cab) !== cabangUser(user)) {
        throw galat(`SPK/MAP ${s} bukan milik cabang Anda.`, "forbidden");
      }
    }

    // Kunci Realisasi roll agar dua penyimpanan bersamaan tidak sama-sama
    // lolos cek saldo
    const barcodes = unik(baris.map((b) => b.barcode));
    await conn.query(
      `SELECT promind2_barcode FROM tproduksiminta_dtl2
       WHERE promind2_barcode IN (?) FOR UPDATE`,
      [barcodes],
    );

    // Roll harus ada di Realisasi aktif yang dialokasikan ke SPK/MAP itu
    const pasangan = await ambilPasangan(conn, spkDipakai);
    const sah = new Set(pasangan.map((p) => `${p.spk}|${p.barcode}`));
    const bhnRoll = new Map(pasangan.map((p) => [p.barcode, p.bhn_kode]));
    for (const b of baris) {
      if (!sah.has(`${b.spk}|${b.barcode}`)) {
        throw galat(
          `Roll ${b.barcode} tidak ada di Realisasi aktif untuk ${b.spk}.`,
        );
      }
      b.bhnKode = bhnRoll.get(b.barcode);
    }

    // Saldo roll: total pakai + waste semua SPK pada roll yang sama
    const saldo = await ambilSaldoRoll(conn, barcodes, nomor);
    const totalRoll = new Map();
    for (const b of baris) {
      totalRoll.set(
        b.barcode,
        round2((totalRoll.get(b.barcode) ?? 0) + b.pakai + b.waste),
      );
    }
    for (const [barcode, total] of totalRoll) {
      const s = saldo.get(barcode);
      if (!s)
        throw galat(`Roll ${barcode} tidak ditemukan di Realisasi aktif.`);
      if (s.tertutup_oleh && total > TOLERANSI_YARD) {
        throw galat(
          `Roll ${barcode} sudah ditutup di ${s.tertutup_oleh} (sisa menunggu Retur).`,
        );
      }
      if (total > s.saldo_yard + TOLERANSI_YARD) {
        throw galat(
          `Roll ${barcode}: total aktual + waste (${total} yd) ` +
            `melebihi saldo roll (${s.saldo_yard} yd).`,
        );
      }
    }

    if (isEdit) {
      await conn.query(
        `UPDATE tpemakaian_bahan_hdr
         SET pmb_tanggal = ?, pmb_keterangan = ?, date_modified = NOW(), user_modified = ?
         WHERE pmb_nomor = ?`,
        [tanggal, keterangan, user.kode, nomor],
      );
      await conn.query(
        `DELETE FROM tpemakaian_bahan_dtl WHERE pmbd_pmb_nomor = ?`,
        [nomor],
      );
    } else {
      nomor = await generateNomor(conn, tanggal);
      await conn.query(
        `INSERT INTO tpemakaian_bahan_hdr
         (pmb_nomor, pmb_tanggal, pmb_spk_nomor, pmb_lhk_nomor, pmb_keterangan, user_create)
         VALUES (?, ?, '', ?, ?, ?)`,
        [nomor, tanggal, nomorLhk, keterangan, user.kode],
      );
    }

    for (const b of baris) {
      await conn.query(
        `INSERT INTO tpemakaian_bahan_dtl
         (pmbd_pmb_nomor, pmbd_spk_nomor, pmbd_barcode, pmbd_bhn_kode,
          pmbd_pakai, pmbd_waste, pmbd_pakai_mtr, pmbd_waste_mtr,
          pmbd_retur, pmbd_keterangan)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nomor,
          b.spk,
          b.barcode,
          b.bhnKode,
          b.pakai,
          b.waste,
          b.pakaiMtr,
          b.wasteMtr,
          b.retur ? "Y" : "N",
          b.ket,
        ],
      );
    }

    await conn.commit();
    return { nomor };
  } catch (e) {
    await conn.rollback();
    if (e && e.code === "ER_DUP_ENTRY") {
      throw galat("LHK Cetak ini sudah punya Pemakaian Bahan.");
    }
    throw e;
  } finally {
    if (kunci) {
      await conn.query("SELECT RELEASE_LOCK('pmb_nomor')").catch(() => {});
    }
    conn.release();
  }
};

const remove = async (nomor, user) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[hdr]] = await conn.query(
      `SELECT pmb_lhk_nomor, DATE_FORMAT(pmb_tanggal, '%Y-%m-%d') AS tgl
       FROM tpemakaian_bahan_hdr WHERE pmb_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) {
      throw galat("Dokumen Pemakaian Bahan tidak ditemukan.", "notFound");
    }
    if (!adalahSuperadmin(user)) {
      const [[lhk]] = await conn.query(
        `SELECT lch_pab_kode FROM tlhk_cetak_hdr WHERE lch_nomor = ?`,
        [hdr.pmb_lhk_nomor],
      );
      if (!lhk || norm(lhk.lch_pab_kode) !== cabangUser(user)) {
        throw galat("Dokumen ini bukan milik cabang Anda.", "forbidden");
      }
    }
    await cekTutupBuku(hdr.tgl);
    await blokirBilaAdaRetur(conn, nomor);
    await conn.query(
      `DELETE FROM tpemakaian_bahan_dtl WHERE pmbd_pmb_nomor = ?`,
      [nomor],
    );
    await conn.query(`DELETE FROM tpemakaian_bahan_hdr WHERE pmb_nomor = ?`, [
      nomor,
    ]);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

// ── Retur sisa roll (RETL) ──────────────────────────────────────────────────

// Retur bahan spanduk selalu kembali ke gudang bahan ini
const GUDANG_RETUR = "WH006";
const GUDANG_PRODUKSI = "GP036"; // Gudang Produksi P02, asal retur

/** RETL dan RETP yang tertaut ke dokumen Pemakaian ini (null bila belum ada). */
const ambilRetur = async (q, nomorPmb) => {
  const [[retl]] = await q.query(
    `SELECT proret_nomor FROM tproduksireturlog_hdr WHERE proret_pmb = ? LIMIT 1`,
    [nomorPmb],
  );
  if (!retl) return null;
  const [[retp]] = await q.query(
    `SELECT proret_nomor FROM tproduksiretur_hdr WHERE proret_log = ? LIMIT 1`,
    [retl.proret_nomor],
  );
  return { retl: retl.proret_nomor, retp: retp ? retp.proret_nomor : null };
};

/** Dokumen yang sudah punya Retur tidak boleh diubah atau dihapus. */
const blokirBilaAdaRetur = async (q, nomorPmb) => {
  const retur = await ambilRetur(q, nomorPmb);
  if (retur) {
    throw galat(
      `Pemakaian ${nomorPmb} sudah punya Retur ${retur.retl}. ` +
        `Hapus Retur tersebut dulu (hanya bisa sebelum di-approve Gudang).`,
    );
  }
};

/**
 * Sisa tiap roll yang ditandai Retur di dokumen ini:
 *   sisa = diterima (Realisasi aktif) - seluruh pakai + waste (semua dokumen).
 * Roll tanpa sisa tidak ikut diretur.
 */
const ambilRollRetur = async (q, nomorPmb) => {
  const [bertanda] = await q.query(
    `SELECT DISTINCT pmbd_barcode AS barcode, pmbd_bhn_kode AS bhn
     FROM tpemakaian_bahan_dtl
     WHERE pmbd_pmb_nomor = ? AND pmbd_retur = 'Y'`,
    [nomorPmb],
  );
  if (bertanda.length === 0) return { roll: [], tanpaSisa: [] };
  const barcodes = bertanda.map((r) => norm(r.barcode));

  const [terima] = await q.query(
    `SELECT d2.promind2_barcode AS barcode,
            MIN(d2.promind2_promin_nomor) AS promin,
            SUM(d2.promind2_jumlah) AS diterima
     FROM tproduksiminta_dtl2 d2
     JOIN tproduksiminta_hdr h
       ON h.promin_nomor = d2.promind2_promin_nomor AND h.promin_aktif = 'Y'
     WHERE d2.promind2_barcode IN (?)
     GROUP BY d2.promind2_barcode`,
    [barcodes],
  );
  const [pakai] = await q.query(
    `SELECT pmbd_barcode AS barcode, SUM(pmbd_pakai + pmbd_waste) AS terpakai
     FROM tpemakaian_bahan_dtl
     WHERE pmbd_barcode IN (?)
     GROUP BY pmbd_barcode`,
    [barcodes],
  );
  const petaTerima = new Map(terima.map((r) => [norm(r.barcode), r]));
  const petaPakai = new Map(
    pakai.map((r) => [norm(r.barcode), Number(r.terpakai) || 0]),
  );

  const daftarPromin = unik(terima.map((r) => r.promin));
  const petaSup = new Map();
  if (daftarPromin.length > 0) {
    const [sup] = await q.query(
      `SELECT promind_promin_Nomor AS promin, promind_bhn_kode AS bhn,
              MAX(promind_sup_kode) AS sup
       FROM tproduksiminta_dtl
       WHERE promind_promin_Nomor IN (?)
       GROUP BY promind_promin_Nomor, promind_bhn_kode`,
      [daftarPromin],
    );
    sup.forEach((r) => petaSup.set(`${r.promin}|${r.bhn}`, teks(r.sup)));
  }

  const roll = [];
  const tanpaSisa = [];
  for (const b of bertanda) {
    const barcode = norm(b.barcode);
    const t = petaTerima.get(barcode);
    const sisa = t
      ? round2((Number(t.diterima) || 0) - (petaPakai.get(barcode) || 0))
      : 0;
    if (!t || sisa <= TOLERANSI_YARD) {
      tanpaSisa.push(barcode);
      continue;
    }
    roll.push({
      barcode,
      bhn: b.bhn,
      nominta: t.promin,
      sisa,
      sup: petaSup.get(`${t.promin}|${b.bhn}`) || "",
    });
  }
  roll.sort(
    (a, b) =>
      a.bhn.localeCompare(b.bhn) ||
      a.nominta.localeCompare(b.nominta) ||
      a.barcode.localeCompare(b.barcode),
  );
  return { roll, tanpaSisa };
};

/** Untuk layar Approve Retur: "bahan|nomor Realisasi" -> daftar sisa per roll. */
const petaSisaRollRetur = async (q, nomorPmb) => {
  const { roll } = await ambilRollRetur(q, nomorPmb);
  const peta = new Map();
  for (const r of roll) {
    const kunci = `${r.bhn}|${r.nominta}`;
    if (!peta.has(kunci)) peta.set(kunci, []);
    peta.get(kunci).push(r.sisa);
  }
  return peta;
};

/**
 * Buat RETL (Retur Bahan dari Produksi) dari roll bertanda Retur di dokumen
 * Pemakaian. Tidak menggerakkan stok: stok baru bertambah saat Gudang
 * meng-approve (RETP) dan stok produksi dihitung berkurang sejak RETL ada.
 */
const buatRetur = async (nomorPmb, user) => {
  const nomor = teks(nomorPmb);
  if (!nomor) throw galat("Nomor Pemakaian Bahan wajib diisi.");

  const conn = await db.getConnection();
  let kunci = false;
  try {
    const [[k]] = await conn.query("SELECT GET_LOCK('retl_nomor', 10) AS ok");
    if (Number(k.ok) !== 1) {
      throw galat("Sistem sibuk menomori dokumen, coba lagi.");
    }
    kunci = true;
    await conn.beginTransaction();

    const [[hdr]] = await conn.query(
      `SELECT pmb_lhk_nomor FROM tpemakaian_bahan_hdr
       WHERE pmb_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) {
      throw galat("Dokumen Pemakaian Bahan tidak ditemukan.", "notFound");
    }
    if (!adalahSuperadmin(user)) {
      const [[lhk]] = await conn.query(
        `SELECT lch_pab_kode FROM tlhk_cetak_hdr WHERE lch_nomor = ?`,
        [hdr.pmb_lhk_nomor],
      );
      if (!lhk || norm(lhk.lch_pab_kode) !== cabangUser(user)) {
        throw galat("Dokumen ini bukan milik cabang Anda.", "forbidden");
      }
    }

    const ada = await ambilRetur(conn, nomor);
    if (ada) {
      throw galat(`Pemakaian ${nomor} sudah punya Retur ${ada.retl}.`);
    }

    const [[hari]] = await conn.query(
      `SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS tgl`,
    );
    await cekTutupBuku(hari.tgl);

    const { roll, tanpaSisa } = await ambilRollRetur(conn, nomor);
    if (roll.length === 0) {
      throw galat(
        tanpaSisa.length > 0
          ? "Roll bertanda Retur sudah tidak bersisa, tidak ada yang bisa diretur."
          : "Tidak ada roll bertanda Retur di dokumen ini. Centang Retur lalu simpan dulu.",
      );
    }

    // Satu baris RETL per (bahan, nomor Realisasi)
    const grup = new Map();
    for (const r of roll) {
      const id = `${r.bhn}|${r.nominta}`;
      const g = grup.get(id) || {
        bhn: r.bhn,
        nominta: r.nominta,
        sup: r.sup,
        jumlah: 0,
        roll: 0,
      };
      g.jumlah = round2(g.jumlah + r.sisa);
      g.roll += 1;
      grup.set(id, g);
    }

    const tahun = hari.tgl.substring(0, 4);
    const nomorRetl = await returBahanForm.generateNomor("RETL", tahun, conn);

    await conn.query(
      `INSERT INTO tproduksireturlog_hdr
       (proret_nomor, proret_tanggal, proret_gdg_tujuan, proret_gdg_produksi,
        proret_keterangan, proret_pmb, date_create, user_create)
       VALUES (?, ?, ?, ?, ?, ?, NOW(), ?)`,
      [
        nomorRetl,
        hari.tgl,
        GUDANG_RETUR,
        GUDANG_PRODUKSI,
        `Retur sisa roll dari Pemakaian ${nomor}`,
        nomor,
        user.kode,
      ],
    );
    let urut = 1;
    for (const g of grup.values()) {
      await conn.query(
        `INSERT INTO tproduksireturlog_dtl
         (proretd_proret_nomor, proretd_bhn_kode, proretd_jumlah, proretd_roll,
          proretd_keterangan, proretd_sup_kode, proretd_nominta, proretd_spk,
          proretd_nourut)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)`,
        [
          nomorRetl,
          g.bhn,
          g.jumlah,
          g.roll,
          `Pemakaian ${nomor}`.substring(0, 100),
          g.sup,
          g.nominta,
          urut++,
        ],
      );
    }
    await conn.commit();
    return {
      nomor: nomorRetl,
      jumlah_roll: roll.length,
      jumlah_yard: round2(roll.reduce((a, r) => a + r.sisa, 0)),
      roll_tanpa_sisa: tanpaSisa,
    };
  } catch (e) {
    await conn.rollback();
    if (e && e.code === "ER_DUP_ENTRY") {
      throw galat(`Pemakaian ${nomor} sudah punya Retur.`);
    }
    throw e;
  } finally {
    if (kunci) {
      await conn.query("SELECT RELEASE_LOCK('retl_nomor')").catch(() => {});
    }
    conn.release();
  }
};

module.exports = {
  getFormLhk,
  getDetail,
  getLookupLhk,
  saveData,
  remove,
  buatRetur,
  petaSisaRollRetur,
};
