const db = require("../../config/database");

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Status bahan per SPK: total realisasi (Net) dibanding MKB, per bahan.
 * Aturan meniru min_close: realisasi dicocokkan per bahan yang diminta
 * (promind_kodem), bahan asli yang sudah digantikan substitusi tidak dihitung,
 * kelebihan satu bahan tidak menutup kekurangan bahan lain.
 * Hasil: Map spk -> { status, info }
 */
const hitungStatusBahanSpk = async (daftarSpk) => {
  const hasil = new Map();
  if (daftarSpk.length === 0) return hasil;

  // MKB kadang tersimpan atas nomor SO asal (spk_so_ref)
  const [refRows] = await db.query(
    `SELECT spk_nomor, spk_so_ref FROM tspk WHERE spk_nomor IN (?)`,
    [daftarSpk],
  );
  const refPerSpk = new Map(
    refRows.filter((r) => r.spk_so_ref).map((r) => [r.spk_nomor, r.spk_so_ref]),
  );
  const kunciMkb = [...new Set([...daftarSpk, ...refPerSpk.values()])];

  const [[mkbRows], [realRows], [waivedRows]] = await Promise.all([
    db.query(
      `SELECT h.mkb_spk_nomor AS Kunci, d.mkbd_bhn_kode AS Kode,
              SUM(d.mkbd_jumlah) AS Butuh
       FROM tmkb_hdr h
       INNER JOIN tmkb_dtl d ON d.mkbd_mkb_nomor = h.mkb_nomor
       WHERE h.mkb_spk_nomor IN (?)
       GROUP BY h.mkb_spk_nomor, d.mkbd_bhn_kode`,
      [kunciMkb],
    ),
    db.query(
      `SELECT h.promin_spk_nomor AS Spk,
              IF(IFNULL(d.promind_kodem, '') = '', d.promind_bhn_kode, d.promind_kodem) AS Kode,
              SUM(d.promind_jumlah) AS Realisasi
       FROM tproduksiminta_hdr h
       INNER JOIN tproduksiminta_dtl d ON d.promind_promin_nomor = h.promin_nomor
       WHERE h.promin_spk_nomor IN (?) AND h.promin_aktif = 'Y'
       GROUP BY h.promin_spk_nomor,
                IF(IFNULL(d.promind_kodem, '') = '', d.promind_bhn_kode, d.promind_kodem)`,
      [daftarSpk],
    ),
    db.query(
      `SELECT DISTINCT mh.min_spk_nomor AS Spk, md.mind_substitusi_untuk AS Kode
       FROM tmintabahan_hdr mh
       INNER JOIN tmintabahan_dtl md ON md.mind_nomor = mh.min_nomor
       WHERE mh.min_spk_nomor IN (?) AND IFNULL(md.mind_substitusi_untuk, '') <> ''`,
      [daftarSpk],
    ),
  ]);

  const mkbPerKunci = new Map();
  for (const m of mkbRows) {
    if (!mkbPerKunci.has(m.Kunci)) mkbPerKunci.set(m.Kunci, []);
    mkbPerKunci.get(m.Kunci).push(m);
  }
  const realPerSpk = new Map();
  for (const r of realRows) {
    if (!realPerSpk.has(r.Spk)) realPerSpk.set(r.Spk, new Map());
    realPerSpk.get(r.Spk).set(r.Kode, Number(r.Realisasi) || 0);
  }
  const waivedPerSpk = new Map();
  for (const w of waivedRows) {
    if (!waivedPerSpk.has(w.Spk)) waivedPerSpk.set(w.Spk, new Set());
    waivedPerSpk.get(w.Spk).add(w.Kode);
  }

  for (const spk of daftarSpk) {
    const butuhPerKode = new Map();
    for (const kunci of [spk, refPerSpk.get(spk)]) {
      for (const m of mkbPerKunci.get(kunci) ?? []) {
        butuhPerKode.set(
          m.Kode,
          (butuhPerKode.get(m.Kode) || 0) + Number(m.Butuh),
        );
      }
    }
    const real = realPerSpk.get(spk) ?? new Map();
    const waived = waivedPerSpk.get(spk) ?? new Set();

    let total = 0;
    let penuh = 0;
    let lebih = 0;
    let adaRealisasi = false;
    for (const [kode, butuh] of butuhPerKode) {
      if (waived.has(kode) || round2(butuh) <= 0) continue;
      total++;
      const sudah = real.get(kode) || 0;
      if (sudah > 0) adaRealisasi = true;
      if (round2(sudah) >= round2(butuh)) {
        penuh++;
        if (round2(sudah) > round2(butuh)) lebih++;
      }
    }

    let status = "BELUM";
    if (total === 0) status = "TANPA MKB";
    else if (penuh === total) status = "CLOSE";
    else if (adaRealisasi) status = "PROSES";

    let info =
      total === 0
        ? "MKB SPK ini tidak ditemukan"
        : `${penuh}/${total} bahan terpenuhi`;
    if (lebih > 0) info += `, ${lebih} bahan melebihi MKB`;
    hasil.set(spk, { status, info });
  }
  return hasil;
};

/**
 * Babaran per SPK, diambil dari MKB (tmkb_dtl.mkbd_babaran).
 * Ditampilkan per komponen: "BADAN: 0,25 | LENGAN: 0,1".
 * MKB bisa tersimpan di nomor SPK atau nomor SO (spk_so_ref).
 */
const getBabaranSpk = async (daftarSpk) => {
  const hasil = new Map();
  const daftar = [...new Set(daftarSpk.filter(Boolean))];
  if (daftar.length === 0) return hasil;

  // nomor yang dipakai di tmkb_hdr.mkb_spk_nomor -> nomor SPK di browse
  const refKeSpk = new Map(daftar.map((s) => [s, s]));
  const [refRows] = await db.query(
    `SELECT spk_nomor, IFNULL(spk_so_ref, '') AS so_ref
     FROM tspk WHERE spk_nomor IN (?)`,
    [daftar],
  );
  refRows.forEach((r) => {
    if (r.so_ref) refKeSpk.set(r.so_ref, r.spk_nomor);
  });

  const [rows] = await db.query(
    `SELECT h.mkb_spk_nomor AS nomor_ref,
            IFNULL(d.mkbd_komponen, '') AS komponen,
            d.mkbd_babaran AS babaran
     FROM tmkb_hdr h
     INNER JOIN tmkb_dtl d ON d.mkbd_mkb_nomor = h.mkb_nomor
     WHERE h.mkb_spk_nomor IN (?) AND d.mkbd_babaran > 0
     ORDER BY h.mkb_spk_nomor, d.mkbd_nourut`,
    [[...refKeSpk.keys()]],
  );

  const perSpk = new Map();
  rows.forEach((r) => {
    const spk = refKeSpk.get(r.nomor_ref);
    if (!spk) return;
    const angka = String(Number(Number(r.babaran).toFixed(4))).replace(
      ".",
      ",",
    );
    const teks = r.komponen ? `${r.komponen}: ${angka}` : angka;
    if (!perSpk.has(spk)) perSpk.set(spk, []);
    if (!perSpk.get(spk).includes(teks)) perSpk.get(spk).push(teks);
  });
  perSpk.forEach((arr, spk) => hasil.set(spk, arr.join(" | ")));
  return hasil;
};

/**
 * Mendapatkan data utama Browse Realisasi Minta Bahan
 */
const getBrowse = async (startDate, endDate) => {
  const qMaster = `
    SELECT 
      h.promin_nomor AS Nomor, 
      DATE_FORMAT(h.promin_tanggal, '%Y-%m-%d') AS Tanggal, 
      DATE_FORMAT(h.date_create, '%H:%i:%s') AS Jam,
      h.promin_minta AS NoMinta,
      g.gdg_nama AS Gudang, 
      gp.gdgp_cab AS GdgProduksi, 
      h.promin_keterangan AS Keterangan, 
      h.promin_alasan_beda AS AlasanBeda,
      h.promin_spk_nomor AS SPK, 
      IFNULL(s.spk_nama, m.mspk_nama) AS NamaSPK, 
      h.promin_jumlah AS Jumlah, 
      IFNULL(s.spk_jumlah, m.mspk_jumlah) AS JmlOrder,
      h.promin_aktif AS Aktif,
      IFNULL((
        SELECT IFNULL(
          IF(pin_acc="" AND pin_dipakai="", "WAIT",
          IF(pin_acc="Y" AND pin_dipakai="", "ACC",
          IF(pin_acc="Y" AND pin_dipakai="Y", "",
          IF(pin_acc="N", "TOLAK", "")))), "")
        FROM tspk_pin5 
        WHERE pin_trs="REALISASI MINTA BAHAN" AND pin_nomor=h.promin_nomor 
        ORDER BY pin_urut DESC LIMIT 1
      ), "") AS Ngedit,
      IFNULL((
        SELECT IFNULL(
          IF(pin_acc="" AND pin_dipakai="", "WAIT",
          IF(pin_acc="Y", "ACC",
          IF(pin_acc="N", "TOLAK", ""))), "")
        FROM tspk_pin5 
        WHERE pin_trs="REALISASI BEDA BAHAN" AND pin_nomor=h.promin_nomor AND pin_urut=1
      ), "") AS StatusBeda,
      h.user_create AS Usr,
      'REALISASI' AS RowType
    FROM tproduksiminta_hdr h
    LEFT JOIN tgudang g ON g.gdg_kode = h.promin_gdg_asal 
    LEFT JOIN tgudangproduksi gp ON gp.gdgp_kode = h.promin_gdgp_kode
    LEFT JOIN tspk s ON s.spk_nomor = h.promin_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.promin_spk_nomor 
    WHERE h.promin_tanggal >= ? AND h.promin_tanggal <= ?
  `;

  // Permintaan Bahan yang masih Open (min_close=0) — belum direalisasi
  // sama sekali. tmintabahan_hdr TIDAK punya kolom gudang/jumlah header
  // (itu baru muncul di level tproduksiminta_hdr/dtl saat direalisasi),
  // jadi Gudang/GdgProduksi/Jumlah/JmlOrder dikosongkan untuk baris ini.
  const qOpenMinta = `
    SELECT
      h.min_nomor AS Nomor,
      DATE_FORMAT(h.min_tanggal, '%Y-%m-%d') AS Tanggal,
      DATE_FORMAT(h.date_create, '%H:%i:%s') AS Jam,
      h.min_nomor AS NoMinta,
      '' AS Gudang,
      '' AS GdgProduksi,
      h.min_ket AS Keterangan,
      '' AS AlasanBeda,
      h.min_spk_nomor AS SPK,
      IFNULL(s.spk_nama, m.mspk_nama) AS NamaSPK,
      0 AS Jumlah,
      IFNULL(s.spk_jumlah, m.mspk_jumlah) AS JmlOrder,
      'Y' AS Aktif,
      '' AS Ngedit,
      '' AS StatusBeda,
      h.user_create AS Usr,
      'MINTA' AS RowType
    FROM tmintabahan_hdr h
    LEFT JOIN tspk s ON s.spk_nomor = h.min_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.min_spk_nomor
    WHERE h.min_tanggal >= ? AND h.min_tanggal <= ? AND h.min_close = 0
  `;

  const query = `SELECT * FROM (${qMaster} UNION ALL ${qOpenMinta}) z ORDER BY z.Nomor`;
  const [rows] = await db.query(query, [
    startDate,
    endDate,
    startDate,
    endDate,
  ]);
  const daftarSpk = [...new Set(rows.map((r) => r.SPK).filter(Boolean))];
  const statusSpk = await hitungStatusBahanSpk(daftarSpk);

  const babaranMap = await getBabaranSpk(rows.map((r) => r.SPK));

  return rows.map((r) => {
    const st = statusSpk.get(r.SPK);
    return {
      ...r,
      Aktif: r.Aktif ?? "Y",
      StatusBahan: st?.status || "",
      StatusBahanInfo: st?.info || "",
      Babaran: babaranMap.get(r.SPK) || "",
    };
  });
};

/**
 * Mendapatkan detail untuk satu nomor realisasi (Untuk Expand/View)
 */
const getDetail = async (nomor) => {
  const query = `
    SELECT 
      d.promind_promin_nomor AS Nomor, 
      d.promind_bhn_kode AS Kode, 
      b.bhn_name AS Nama,
      IFNULL(st.bs_nama, '') AS Setting,
      b.bhn_satuan AS Satuan, 
      d.promind_jumlah AS Net, 
      d.promind_gross AS Gross, 
      d.promind_keterangan AS Keterangan
    FROM tproduksiminta_dtl d
    INNER JOIN tproduksiminta_hdr h ON h.promin_nomor = d.promind_promin_nomor 
    LEFT JOIN tbahan b ON b.bhn_kode = d.promind_bhn_kode 
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.promind_bhn_kode, 8, 2) AND LEFT(d.promind_bhn_kode, 2) <> 'SB'
    WHERE h.promin_nomor = ?
    ORDER BY d.promind_bhn_kode
  `;
  const [rows] = await db.query(query, [nomor]);
  return rows;
};

/**
 * Mendapatkan SEMUA detail dalam range tanggal (Untuk Export Detail Excel)
 */
const getBrowseDetail = async (startDate, endDate) => {
  const query = `
    SELECT 
      d.promind_promin_nomor AS Nomor, 
      d.promind_bhn_kode AS Kode, 
      b.bhn_name AS Nama,
      IFNULL(st.bs_nama, '') AS Setting,
      b.bhn_satuan AS Satuan, 
      d.promind_jumlah AS Net, 
      d.promind_gross AS Gross, 
      d.promind_keterangan AS Keterangan
    FROM tproduksiminta_dtl d
    INNER JOIN tproduksiminta_hdr h ON h.promin_nomor = d.promind_promin_nomor 
    LEFT JOIN tbahan b ON b.bhn_kode = d.promind_bhn_kode 
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.promind_bhn_kode, 8, 2) AND LEFT(d.promind_bhn_kode, 2) <> 'SB'
    WHERE h.promin_tanggal >= ? AND h.promin_tanggal <= ?
    ORDER BY d.promind_promin_nomor, h.promin_tanggal, d.promind_bhn_kode
  `;
  const [rows] = await db.query(query, [startDate, endDate]);
  return rows;
};

/**
 * Hapus Data & Kalkulasi Ulang Status Close Minta Bahan
 */
const deleteData = async (nomor) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    // 1. Cari Nomor Minta Bahan referensinya
    const [hdrRows] = await conn.query(
      `SELECT promin_minta FROM tproduksiminta_hdr WHERE promin_nomor = ?`,
      [nomor],
    );
    if (hdrRows.length === 0)
      throw new Error("Data Realisasi tidak ditemukan.");
    const noMinta = hdrRows[0].promin_minta;

    // 2. Query kalkulasi sisa (Replikasi logika Delphi: tpo vs tbpb)
    const queryKalkulasi = `
      SELECT 
        b.mind_bhn_kode, 
        b.mind_jumlah,
        IFNULL((
          SELECT SUM(d.promind_Jumlah) 
          FROM tproduksiminta_hdr h 
          INNER JOIN tproduksiminta_dtl d ON d.promind_promin_Nomor = h.promin_nomor
          WHERE h.promin_minta = b.mind_nomor 
            AND d.promind_bhn_kode = b.mind_bhn_kode 
            AND d.promind_promin_Nomor <> ?
        ), 0) AS bpb
      FROM tmintabahan_dtl b
      WHERE b.mind_nomor = ?
    `;
    const [calcRows] = await conn.query(queryKalkulasi, [nomor, noMinta]);

    let tpo = 0;
    let tbpb = 0;

    calcRows.forEach((r) => {
      const mindJumlah = parseFloat(r.mind_jumlah) || 0;
      const bpb = parseFloat(r.bpb) || 0;

      tpo += mindJumlah;
      if (bpb <= mindJumlah) {
        tbpb += bpb;
      } else {
        tbpb += mindJumlah;
      }
    });

    // 3. Tentukan status min_close
    let minCloseStatus = 0;
    if (tbpb >= tpo) {
      minCloseStatus = 1; // Full terpenuhi
    } else if (tbpb !== 0 && tbpb < tpo) {
      minCloseStatus = 2; // Parsial
    } else {
      minCloseStatus = 0; // Belum terpenuhi sama sekali
    }

    // 4. Eksekusi Update & Delete
    await conn.query(
      `UPDATE tmintabahan_hdr SET min_close = ? WHERE min_nomor = ?`,
      [minCloseStatus, noMinta],
    );
    await conn.query(`DELETE FROM tproduksiminta_hdr WHERE promin_nomor = ?`, [
      nomor,
    ]);

    await conn.commit();
    return true;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

/**
 * Pengajuan Perubahan Data (PIN 5)
 */
const ajukanPerubahan = async (payload, userKode) => {
  const query = `
    INSERT INTO tspk_pin5 
    (pin_trs, pin_nomor, pin_urut, pin_tgl_trs, pin_ket, pin_tgl_minta, pin_user_minta, pin_alasan) 
    VALUES ("REALISASI MINTA BAHAN", ?, ?, ?, ?, NOW(), ?, ?)
    ON DUPLICATE KEY UPDATE 
      pin_tgl_trs = ?, 
      pin_ket = ?, 
      pin_acc = "", 
      pin_tgl_minta = NOW(), 
      pin_user_minta = ?, 
      pin_alasan = ?
  `;
  const params = [
    payload.nomor,
    payload.urut,
    payload.tanggal,
    payload.keterangan,
    userKode,
    payload.alasan,
    payload.tanggal,
    payload.keterangan,
    userKode,
    payload.alasan,
  ];

  const [result] = await db.query(query, params);
  return result;
};

// Badge notif Navbar hanya menghitung permintaan minggu berjalan (Senin s.d.
// hari ini). 1 = minggu ini saja, 2 = ditambah minggu lalu, dst.
const MINGGU_NOTIF = 1;

// Sama dengan baris RowType MINTA di getBrowse.
const hitungBelumRealisasi = async () => {
  const [[r]] = await db.query(
    `SELECT COUNT(*) AS n FROM tmintabahan_hdr
     WHERE min_close = 0
       AND min_tanggal >= DATE_SUB(CURDATE(), INTERVAL (WEEKDAY(CURDATE()) + 7 * (? - 1)) DAY)`,
    [MINGGU_NOTIF],
  );
  return Number(r.n);
};

module.exports = {
  hitungStatusBahanSpk,
  getBrowse,
  getDetail,
  getBrowseDetail,
  deleteData,
  ajukanPerubahan,
  hitungBelumRealisasi,
};
