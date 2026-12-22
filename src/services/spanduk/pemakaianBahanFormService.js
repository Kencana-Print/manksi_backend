const db = require("../../config/database");
const {
  adalahSuperadmin,
  cabangUser,
  galat,
  teks,
  norm,
  round2,
  angka,
  parseTanggal,
  cekTutupBuku,
  fmtTgl,
} = require("./lhk/lhkCommon");

// Sama dengan rumus Butuh Yard: meter = yard x 0.9
const FAKTOR_MTR = 0.9;
// Selisih pembulatan 2 desimal pada stok meter
const TOLERANSI_YARD = 0.01;
// Dokumen bertanggal SEBELUM ini boleh tanpa roll (masa transisi).
// Mulai tanggal ini roll wajib. Majukan kalau roll sudah siap lebih awal.
const TANGGAL_WAJIB_ROLL = "2026-12-21";

const hariIni = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** SPK + cek cabang user (superadmin bebas). */
const ambilSpk = async (q, spkNomor, user) => {
  const [[spk]] = await q.query(
    `SELECT spk_nomor, spk_nama, spk_jumlah, spk_cab, spk_bhn_kode, spk_bhn_butuh_yard
     FROM tspk WHERE spk_nomor = ?`,
    [spkNomor],
  );
  if (!spk) throw galat("SPK tidak ditemukan.", "notFound");
  if (!adalahSuperadmin(user) && norm(spk.spk_cab) !== cabangUser(user)) {
    throw galat("SPK bukan milik cabang Anda.", "forbidden");
  }
  return spk;
};

/**
 * Roll yang sudah direalisasikan ke SPK + saldonya di produksi.
 * saldo = jumlah Realisasi aktif - pakai/waste di dokumen Pemakaian lain.
 * nomorSendiri dikecualikan agar edit tidak menghitung dirinya sendiri.
 */
const ambilRoll = async (q, spkNomor, nomorSendiri, barcodes = null) => {
  const params = [nomorSendiri, spkNomor, spkNomor];
  let filter = "";
  if (barcodes) {
    filter = "AND d2.promind2_barcode IN (?)";
    params.push(barcodes);
  }
  const [rows] = await q.query(
    `SELECT d2.promind2_barcode AS barcode,
            d2.promind2_bhn_kode AS bhn_kode,
            b.Bhn_Name AS nama_bahan,
            b.Bhn_satuan AS satuan,
            SUM(d2.promind2_jumlah) AS diterima,
            IFNULL(MAX(p.terpakai), 0) AS terpakai
     FROM tproduksiminta_dtl2 d2
     INNER JOIN tproduksiminta_hdr h
        ON h.promin_nomor = d2.promind2_promin_nomor AND h.promin_aktif = 'Y'
     LEFT JOIN tbahan b ON b.Bhn_kode = d2.promind2_bhn_kode
     LEFT JOIN (
       SELECT pmbd_barcode, SUM(pmbd_pakai + pmbd_waste) AS terpakai
       FROM tpemakaian_bahan_dtl
       WHERE pmbd_pmb_nomor <> ?
       GROUP BY pmbd_barcode
     ) p ON p.pmbd_barcode = d2.promind2_barcode
     WHERE (h.promin_spk_nomor = ?
            OR EXISTS (SELECT 1 FROM tproduksiminta_dtl3 a
                       WHERE a.promind3_promin_nomor = h.promin_nomor
                         AND a.promind3_spk_nomor = ?
                         AND a.promind3_jumlah > 0)) ${filter}
     GROUP BY d2.promind2_barcode, d2.promind2_bhn_kode, b.Bhn_Name, b.Bhn_satuan
     ORDER BY d2.promind2_bhn_kode, d2.promind2_barcode`,
    params,
  );
  return rows.map((r) => {
    // Barcode Realisasi dan Pemakaian sama-sama yard: tanpa konversi 0.9
    const saldoYard = round2(Number(r.diterima) - Number(r.terpakai));
    return {
      barcode: r.barcode,
      bhn_kode: r.bhn_kode,
      nama_bahan: r.nama_bahan,
      satuan: r.satuan,
      diterima_yard: Number(r.diterima),
      saldo_yard: saldoYard,
    };
  });
};

/** Pakai/waste (yard) SPK ini dari dokumen lain, tanpa dokumen yang sedang diedit. */
const ambilKumulatif = async (q, spkNomor, nomorSendiri) => {
  const [[r]] = await q.query(
    `SELECT IFNULL(SUM(d.pmbd_pakai), 0) AS pakai, IFNULL(SUM(d.pmbd_waste), 0) AS waste
     FROM tpemakaian_bahan_dtl d
     INNER JOIN tpemakaian_bahan_hdr h ON h.pmb_nomor = d.pmbd_pmb_nomor
     WHERE h.pmb_spk_nomor = ? AND h.pmb_nomor <> ?`,
    [spkNomor, nomorSendiri],
  );
  return {
    pakai_yard: round2(Number(r.pakai)),
    waste_yard: round2(Number(r.waste)),
  };
};

/** Bahan yang boleh dipakai tanpa roll: bahan SPK + bahan di Realisasi aktif SPK. */
const ambilBahanSpk = async (q, spkNomor) => {
  const [real] = await q.query(
    `SELECT DISTINCT d.promind_bhn_kode AS kode
     FROM tproduksiminta_dtl d
     INNER JOIN tproduksiminta_hdr h
        ON h.promin_nomor = d.promind_promin_nomor AND h.promin_aktif = 'Y'
     WHERE (h.promin_spk_nomor = ?
            OR EXISTS (SELECT 1 FROM tproduksiminta_dtl3 a
                       WHERE a.promind3_promin_nomor = h.promin_nomor
                         AND a.promind3_spk_nomor = ?
                         AND a.promind3_jumlah > 0))`,
    [spkNomor, spkNomor],
  );
  const [[spk]] = await q.query(
    `SELECT spk_bhn_kode FROM tspk WHERE spk_nomor = ?`,
    [spkNomor],
  );
  const kode = new Set(real.map((r) => r.kode).filter(Boolean));
  if (spk && spk.spk_bhn_kode) kode.add(spk.spk_bhn_kode);
  if (kode.size === 0) return [];
  const [rows] = await q.query(
    `SELECT Bhn_kode AS kode, Bhn_Name AS nama, Bhn_satuan AS satuan
     FROM tbahan WHERE Bhn_kode IN (?) ORDER BY Bhn_kode`,
    [[...kode]],
  );
  return rows;
};

const infoSpk = (spk) => ({
  nomor: spk.spk_nomor,
  nama: spk.spk_nama,
  jumlah: spk.spk_jumlah,
  bahan_kode: spk.spk_bhn_kode,
  kebutuhan_yard:
    spk.spk_bhn_butuh_yard === null ? null : Number(spk.spk_bhn_butuh_yard),
});

/** Data awal form setelah SPK dipanggil: info SPK + roll yang tersedia. */
const getFormSpk = async (spkNomor, user) => {
  const spk = await ambilSpk(db, spkNomor, user);
  const rolls = await ambilRoll(db, spkNomor, "");
  const kumulatif = await ambilKumulatif(db, spkNomor, "");
  const bahan = await ambilBahanSpk(db, spkNomor);
  return {
    spk: infoSpk(spk),
    rolls,
    kumulatif,
    bahan,
    tanggal_wajib_roll: TANGGAL_WAJIB_ROLL,
  };
};

const getDetail = async (nomor, user) => {
  const [[hdr]] = await db.query(
    `SELECT pmb_nomor, DATE_FORMAT(pmb_tanggal, '%Y-%m-%d') AS pmb_tanggal,
            pmb_spk_nomor, pmb_keterangan
     FROM tpemakaian_bahan_hdr WHERE pmb_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw galat("Dokumen Pemakaian Bahan tidak ditemukan.", "notFound");
  const spk = await ambilSpk(db, hdr.pmb_spk_nomor, user); // sekaligus cek cabang
  const rolls = await ambilRoll(db, hdr.pmb_spk_nomor, nomor);
  const kumulatif = await ambilKumulatif(db, hdr.pmb_spk_nomor, nomor);
  const bahan = await ambilBahanSpk(db, hdr.pmb_spk_nomor);
  const [details] = await db.query(
    `SELECT d.pmbd_barcode AS barcode, d.pmbd_bhn_kode AS bhn_kode, b.Bhn_Name AS nama_bahan,
            d.pmbd_pakai AS pakai, d.pmbd_waste AS waste, d.pmbd_keterangan AS ket
     FROM tpemakaian_bahan_dtl d
     LEFT JOIN tbahan b ON b.Bhn_kode = d.pmbd_bhn_kode
     WHERE d.pmbd_pmb_nomor = ?
     ORDER BY d.pmbd_bhn_kode, d.pmbd_barcode`,
    [nomor],
  );
  return {
    header: hdr,
    spk: infoSpk(spk),
    rolls,
    kumulatif,
    bahan,
    tanggal_wajib_roll: TANGGAL_WAJIB_ROLL,
    details,
  };
};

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

/** Rapikan dan validasi baris. Baris roll: bahan dari server. Baris tanpa roll: bahan dicek di saveData. */
const siapkanBaris = (details) => {
  if (!Array.isArray(details) || details.length === 0) {
    throw galat("Isi minimal satu baris.");
  }
  const sudahRoll = new Set();
  const sudahBahan = new Set();
  return details.map((d, i) => {
    const barcode = norm(d.barcode);
    const bhnKode = norm(d.bhn_kode);
    if (barcode) {
      if (sudahRoll.has(barcode)) {
        throw galat(`Roll ${barcode} dipilih lebih dari sekali.`);
      }
      sudahRoll.add(barcode);
    } else {
      if (!bhnKode) throw galat(`Baris ${i + 1}: pilih roll atau bahan.`);
      if (sudahBahan.has(bhnKode)) {
        throw galat(`Bahan ${bhnKode} tanpa roll dipilih lebih dari sekali.`);
      }
      sudahBahan.add(bhnKode);
    }
    const label = barcode || bhnKode;
    const pakai = angka(d.pakai, `Pakai ${label}`);
    const waste = angka(d.waste, `Waste ${label}`);
    if (pakai + waste <= 0) {
      throw galat(`${label}: isi pakai atau waste.`);
    }
    return {
      barcode,
      bhnKode: barcode ? "" : bhnKode,
      pakai,
      waste,
      pakaiMtr: round2(pakai * FAKTOR_MTR),
      wasteMtr: round2(waste * FAKTOR_MTR),
      ket: teks(d.ket).substring(0, 255),
    };
  });
};

/** Simpan (baru/ubah). payload: { nomor?, tanggal, spk, keterangan, details:[{barcode,pakai,waste,ket}] } */
const saveData = async (payload, user, isEdit = false) => {
  // Validasi tanpa DB dulu, supaya koneksi dan lock tidak tertahan
  const tanggal = parseTanggal(payload.tanggal);
  if (tanggal > hariIni()) {
    throw galat("Tanggal pemakaian tidak boleh lebih dari hari ini.");
  }
  const baris = siapkanBaris(payload.details);
  const barisRoll = baris.filter((b) => b.barcode);
  const barisTanpa = baris.filter((b) => !b.barcode);
  if (barisTanpa.length > 0 && tanggal >= TANGGAL_WAJIB_ROLL) {
    throw galat(
      `Mulai ${fmtTgl(TANGGAL_WAJIB_ROLL)} pemakaian wajib memilih roll.`,
    );
  }
  const keterangan = teks(payload.keterangan).substring(0, 255);

  const conn = await db.getConnection();
  let kunci = false;
  try {
    // Nomor baru: lock diambil SEBELUM transaksi dimulai
    if (!isEdit) {
      const [[k]] = await conn.query("SELECT GET_LOCK('pmb_nomor', 10) AS ok");
      if (Number(k.ok) !== 1) {
        throw galat("Sistem sibuk menomori dokumen, coba lagi.");
      }
      kunci = true;
    }
    await conn.beginTransaction();

    await cekTutupBuku(tanggal);

    let nomor = teks(payload.nomor);
    let spkNomor = teks(payload.spk);
    if (isEdit) {
      const [[lama]] = await conn.query(
        `SELECT pmb_spk_nomor, DATE_FORMAT(pmb_tanggal, '%Y-%m-%d') AS tgl
         FROM tpemakaian_bahan_hdr WHERE pmb_nomor = ? FOR UPDATE`,
        [nomor],
      );
      if (!lama) {
        throw galat("Dokumen Pemakaian Bahan tidak ditemukan.", "notFound");
      }
      if (spkNomor && spkNomor !== lama.pmb_spk_nomor) {
        throw galat("SPK tidak boleh diubah. Hapus dokumen lalu buat baru.");
      }
      spkNomor = lama.pmb_spk_nomor;
      await cekTutupBuku(lama.tgl); // tanggal lama juga tidak boleh sudah ditutup
    }
    if (!spkNomor) throw galat("SPK wajib dipilih.");
    await ambilSpk(conn, spkNomor, user);

    // Satu dokumen per SPK per tanggal
    const [dobel] = await conn.query(
      `SELECT pmb_nomor FROM tpemakaian_bahan_hdr
       WHERE pmb_spk_nomor = ? AND pmb_tanggal = ? AND pmb_nomor <> ?`,
      [spkNomor, tanggal, nomor],
    );
    if (dobel.length > 0) {
      throw galat(
        `SPK ini sudah punya Pemakaian Bahan tanggal tersebut (${dobel[0].pmb_nomor}).`,
      );
    }

    // Baris roll: kunci Realisasi roll agar dua penyimpanan bersamaan
    // tidak sama-sama lolos cek saldo
    if (barisRoll.length > 0) {
      const barcodes = barisRoll.map((b) => b.barcode);
      await conn.query(
        `SELECT promind2_barcode FROM tproduksiminta_dtl2
         WHERE promind2_barcode IN (?) FOR UPDATE`,
        [barcodes],
      );
      const roll = await ambilRoll(conn, spkNomor, nomor, barcodes);
      const petaRoll = new Map(roll.map((r) => [r.barcode, r]));
      for (const b of barisRoll) {
        const r = petaRoll.get(b.barcode);
        if (!r) {
          throw galat(
            `Roll ${b.barcode} tidak ada di Realisasi aktif SPK ini.`,
          );
        }
        if (b.pakai + b.waste > r.saldo_yard + TOLERANSI_YARD) {
          throw galat(
            `Roll ${b.barcode}: pakai + waste (${round2(b.pakai + b.waste)} yd) ` +
              `melebihi saldo roll (${r.saldo_yard} yd).`,
          );
        }
        b.bhnKode = r.bhn_kode;
      }
    }

    // Baris tanpa roll: bahan harus bahan SPK ini
    if (barisTanpa.length > 0) {
      const bahanSpk = await ambilBahanSpk(conn, spkNomor);
      const petaBahan = new Map(bahanSpk.map((x) => [norm(x.kode), x.kode]));
      for (const b of barisTanpa) {
        const kode = petaBahan.get(b.bhnKode);
        if (!kode) throw galat(`Bahan ${b.bhnKode} bukan bahan SPK ini.`);
        b.bhnKode = kode;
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
         (pmb_nomor, pmb_tanggal, pmb_spk_nomor, pmb_keterangan, user_create)
         VALUES (?, ?, ?, ?, ?)`,
        [nomor, tanggal, spkNomor, keterangan, user.kode],
      );
    }

    for (const b of baris) {
      await conn.query(
        `INSERT INTO tpemakaian_bahan_dtl
         (pmbd_pmb_nomor, pmbd_barcode, pmbd_bhn_kode, pmbd_pakai, pmbd_waste,
          pmbd_pakai_mtr, pmbd_waste_mtr, pmbd_keterangan)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nomor,
          b.barcode,
          b.bhnKode,
          b.pakai,
          b.waste,
          b.pakaiMtr,
          b.wasteMtr,
          b.ket,
        ],
      );
    }

    await conn.commit();
    return { nomor };
  } catch (e) {
    await conn.rollback();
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
      `SELECT pmb_spk_nomor, DATE_FORMAT(pmb_tanggal, '%Y-%m-%d') AS tgl
       FROM tpemakaian_bahan_hdr WHERE pmb_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) {
      throw galat("Dokumen Pemakaian Bahan tidak ditemukan.", "notFound");
    }
    await ambilSpk(conn, hdr.pmb_spk_nomor, user);
    await cekTutupBuku(hdr.tgl);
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

module.exports = { getFormSpk, getDetail, saveData, remove };
