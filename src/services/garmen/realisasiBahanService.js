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
const getBrowse = async (startDate, endDate, cabang) => {
  const qMaster = `
    SELECT 
      h.promin_nomor AS Nomor, 
      DATE_FORMAT(h.promin_tanggal, '%Y-%m-%d') AS Tanggal, 
      DATE_FORMAT(h.date_create, '%H:%i:%s') AS Jam,
      IFNULL(mh.min_cab, '') AS Cab,
      IF(IFNULL(mh.min_mintake, '') <> '', mh.min_mintake, IFNULL(mh.min_cab, '')) AS MintaKe,
      h.promin_minta AS NoMinta,
      g.gdg_nama AS Gudang, 
      gp.gdgp_cab AS GdgProduksi, 
      h.promin_keterangan AS Keterangan, 
      h.promin_alasan_beda AS AlasanBeda,
      h.promin_spk_nomor AS SPK, 
      IFNULL(s.spk_nama, m.mspk_nama) AS NamaSPK, 
      h.promin_jumlah AS Jumlah, 
      IFNULL(s.spk_jumlah, m.mspk_jumlah) AS JmlOrder,
      IFNULL(mh.min_close, 0) AS MintaClose,
      IF(IFNULL(mh.min_bhn_kode, '') <> '', 1, 0) AS FormatBaru,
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
    LEFT JOIN tmintabahan_hdr mh ON mh.min_nomor = h.promin_minta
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
      h.min_cab AS Cab,
      IF(IFNULL(h.min_mintake, '') <> '', h.min_mintake, h.min_cab) AS MintaKe,
      h.min_nomor AS NoMinta,
      '' AS Gudang,
      '' AS GdgProduksi,
      h.min_ket AS Keterangan,
      '' AS AlasanBeda,
      h.min_spk_nomor AS SPK,
      IFNULL(s.spk_nama, m.mspk_nama) AS NamaSPK,
      0 AS Jumlah,
      IFNULL(s.spk_jumlah, m.mspk_jumlah) AS JmlOrder,
      h.min_close AS MintaClose,
      IF(IFNULL(h.min_bhn_kode, '') <> '', 1, 0) AS FormatBaru,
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

  const params = [startDate, endDate, startDate, endDate];
  let filterCab = "";
  if (cabang && cabang !== "ALL") {
    // Cabang peminta (menyetujui realisasi) atau cabang tujuan / gudang (Minta Ke)
    filterCab = " WHERE (z.Cab = ? OR z.MintaKe = ?)";
    params.push(cabang, cabang);
  }
  const query = `SELECT * FROM (${qMaster} UNION ALL ${qOpenMinta}) z${filterCab} ORDER BY z.Nomor`;
  const [rows] = await db.query(query, params);
  const daftarSpk = [...new Set(rows.map((r) => r.SPK).filter(Boolean))];
  const statusSpk = await hitungStatusBahanSpk(daftarSpk);

  const babaranMap = await getBabaranSpk(rows.map((r) => r.SPK));

  // Format baru: status mengikuti Permintaan (close dihitung per baris SPK/MAP)
  const STATUS_MINTA = { 0: "BELUM", 1: "CLOSE", 2: "PROSES", 9: "CLOSE" };
  const INFO_MINTA = {
    BELUM: "Belum ada SPK/MAP yang terpenuhi",
    PROSES: "Sebagian SPK/MAP terpenuhi",
    CLOSE: "Semua SPK/MAP terpenuhi",
  };

  return rows.map((r) => {
    const baru = Number(r.FormatBaru) === 1;
    const st = baru ? null : statusSpk.get(r.SPK);
    const stMinta = STATUS_MINTA[Number(r.MintaClose)] || "BELUM";
    return {
      ...r,
      FormatBaru: baru,
      Aktif: r.Aktif ?? "Y",
      StatusBahan: baru ? stMinta : st?.status || "",
      StatusBahanInfo: baru ? INFO_MINTA[stMinta] : st?.info || "",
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
/**
 * Detail SPK/MAP satu Realisasi format baru (alokasi per SPK di dtl3)
 */
const getDetailSpk = async (nomor) => {
  const query = `
    SELECT
      d3.promind3_spk_nomor AS SPK,
      IFNULL(s.spk_nama, m.mspk_nama) AS NamaSPK,
      IFNULL(s.spk_jumlah, m.mspk_jumlah) AS JmlOrder,
      md.mind_jumlah AS Minta,
      d3.promind3_jumlah AS Jumlah
    FROM tproduksiminta_dtl3 d3
    INNER JOIN tproduksiminta_hdr h ON h.promin_nomor = d3.promind3_promin_nomor
    LEFT JOIN tmintabahan_dtl md
           ON md.mind_nomor = h.promin_minta AND md.mind_spk_nomor = d3.promind3_spk_nomor
    LEFT JOIN tspk s ON s.spk_nomor = d3.promind3_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = d3.promind3_spk_nomor
    WHERE d3.promind3_promin_nomor = ?
    ORDER BY d3.promind3_spk_nomor
  `;
  const [rows] = await db.query(query, [nomor]);
  return rows;
};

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

const TOLERANSI_MKB = 0.05;

const indukBahan = (kode) => {
  const k = String(kode || "");
  return k.startsWith("SB") ? k : k.substring(0, 7);
};

const adalahBarisSubstitusi = (ket) =>
  /^substitusi/i.test(String(ket || "").trim());

/**
 * Status permintaan bahan: 1 = CLOSE, 2 = ONPROSES, 0 = OPEN.
 * kecualiRealisasi: nomor realisasi yang diabaikan (dipakai saat realisasi dihapus).
 * - Aturan 1 (semua jenis): per bahan diminta dibatasi qty minta; bahan asli yang
 *   digantikan (mind_substitusi_untuk) dianggap terpenuhi.
 * - BARU: aturan 2, total realisasi vs MKB per satuan, toleransi 5%. Realisasi dibatasi
 *   MKB per bahan induk, kecuali permintaan punya baris Substitusi (total semua kode per satuan).
 * - Selain BARU + ada baris Substitusi: total realisasi semua kode >= total minta
 *   tanpa baris substitusi, per satuan.
 */
const hitungStatusMinta = async (conn, noMinta, kecualiRealisasi = "") => {
  const [[hdr]] = await conn.query(
    `SELECT min_spk_nomor AS spk, IFNULL(min_ket, '') AS ket,
            IFNULL(min_bhn_kode, '') AS bhn
     FROM tmintabahan_hdr WHERE min_nomor = ?`,
    [noMinta],
  );
  if (!hdr) return 0;

  // ── Spanduk format baru (header = bahan, detail = SPK/MAP): dihitung per
  // baris SPK/MAP dari jatah di tproduksiminta_dtl3. CLOSE bila semua SPK/MAP
  // sudah terpenuhi; ONPROSES bila sebagian; OPEN bila belum ada jatah sama sekali.
  if (String(hdr.bhn).trim() !== "") {
    const [perSpk] = await conn.query(
      `SELECT d.mind_spk_nomor AS spk, SUM(d.mind_jumlah) AS minta,
              IFNULL(MAX(x.jml), 0) AS terpenuhi
       FROM tmintabahan_dtl d
       LEFT JOIN (
         SELECT a.promind3_spk_nomor AS spk, SUM(a.promind3_jumlah) AS jml
         FROM tproduksiminta_dtl3 a
         INNER JOIN tproduksiminta_hdr ph ON ph.promin_nomor = a.promind3_promin_nomor
         WHERE ph.promin_minta = ? AND ph.promin_aktif = 'Y' AND ph.promin_nomor <> ?
         GROUP BY a.promind3_spk_nomor
       ) x ON x.spk = d.mind_spk_nomor
       WHERE d.mind_nomor = ? AND IFNULL(d.mind_spk_nomor, '') <> ''
       GROUP BY d.mind_spk_nomor`,
      [noMinta, kecualiRealisasi, noMinta],
    );
    const totalTerpenuhi = perSpk.reduce(
      (s, r) => s + (Number(r.terpenuhi) || 0),
      0,
    );
    if (totalTerpenuhi <= 0) return 0;
    const semuaPenuh =
      perSpk.length > 0 &&
      perSpk.every((r) => round2(r.terpenuhi) >= round2(r.minta));
    return semuaPenuh ? 1 : 2;
  }
  const isBaru = String(hdr.ket).toUpperCase().includes("BARU");

  const [mintaRows] = await conn.query(
    `SELECT md.mind_bhn_kode AS kode, md.mind_jumlah AS minta,
            IFNULL(md.mind_ket, '') AS ket,
            IFNULL(md.mind_substitusi_untuk, '') AS untuk,
            IFNULL(b.Bhn_satuan, '') AS sat
     FROM tmintabahan_dtl md
     LEFT JOIN tbahan b ON b.Bhn_kode = md.mind_bhn_kode
     WHERE md.mind_nomor = ?`,
    [noMinta],
  );

  // Realisasi permintaan ini saja: bahan = kodem (diminta), kalau kosong bahan fisik
  const [realRows] = await conn.query(
    `SELECT x.kode, x.qty, IFNULL(b.Bhn_satuan, '') AS sat
     FROM (
       SELECT IF(IFNULL(pd.promind_kodem, '') <> '', pd.promind_kodem, pd.promind_bhn_kode) AS kode,
              SUM(pd.promind_jumlah) AS qty
       FROM tproduksiminta_dtl pd
       INNER JOIN tproduksiminta_hdr ph ON ph.promin_nomor = pd.promind_promin_nomor
       WHERE ph.promin_minta = ? AND ph.promin_aktif = 'Y' AND ph.promin_nomor <> ?
       GROUP BY 1
     ) x
     LEFT JOIN tbahan b ON b.Bhn_kode = x.kode`,
    [noMinta, kecualiRealisasi],
  );

  const totalRealisasi = realRows.reduce((s, r) => s + (Number(r.qty) || 0), 0);
  if (totalRealisasi <= 0) return 0;

  // ── Aturan 1: per bahan diminta ──
  const realPerKode = new Map(
    realRows.map((r) => [r.kode, Number(r.qty) || 0]),
  );
  const diganti = new Set(mintaRows.map((r) => r.untuk).filter(Boolean));
  let totalMinta = 0;
  let totalCapped = 0;
  for (const m of mintaRows) {
    const minta = Number(m.minta) || 0;
    const real = realPerKode.get(m.kode) || 0;
    totalMinta += minta;
    totalCapped += diganti.has(m.kode) ? minta : Math.min(real, minta);
  }
  if (totalMinta > 0 && round2(totalCapped) >= round2(totalMinta)) return 1;

  // ── Selain BARU, ada baris Substitusi: total minta (tanpa baris substitusi) vs total realisasi ──
  if (!isBaru && mintaRows.some((m) => adalahBarisSubstitusi(m.ket))) {
    const mintaPerSat = new Map();
    for (const m of mintaRows) {
      if (adalahBarisSubstitusi(m.ket)) continue;
      mintaPerSat.set(
        m.sat,
        (mintaPerSat.get(m.sat) || 0) + (Number(m.minta) || 0),
      );
    }
    const realPerSat = new Map();
    for (const r of realRows) {
      realPerSat.set(
        r.sat,
        (realPerSat.get(r.sat) || 0) + (Number(r.qty) || 0),
      );
    }
    const sats = [...mintaPerSat.entries()].filter(([, v]) => v > 0);
    if (
      sats.length > 0 &&
      sats.every(
        ([sat, minta]) => round2(realPerSat.get(sat) || 0) >= round2(minta),
      )
    ) {
      return 1;
    }
  }

  // ── BARU: total realisasi vs MKB ──
  if (isBaru) {
    // MKB bisa tersimpan di nomor SPK atau nomor SO (spk_so_ref), sama seperti form Permintaan Bahan
    const [[spkRow]] = await conn.query(
      `SELECT spk_so_ref AS soRef FROM tspk WHERE spk_nomor = ?`,
      [hdr.spk],
    );
    const lookup = spkRow && spkRow.soRef ? [hdr.spk, spkRow.soRef] : [hdr.spk];
    const [mkbRows] = await conn.query(
      `SELECT i.mkbd_bhn_kode AS kode, SUM(i.mkbd_jumlah) AS butuh,
              IFNULL(MAX(b.Bhn_satuan), '') AS sat
       FROM tmkb_hdr j
       INNER JOIN tmkb_dtl i ON i.mkbd_mkb_nomor = j.MKB_NOMOR
       LEFT JOIN tbahan b ON b.Bhn_kode = i.mkbd_bhn_kode
       WHERE j.MKB_SPK_NOMOR IN (?)
       GROUP BY i.mkbd_bhn_kode`,
      [lookup],
    );

    if (mkbRows.length > 0) {
      const mkbPerInduk = new Map();
      for (const r of mkbRows) {
        const key = `${indukBahan(r.kode)}|${r.sat}`;
        mkbPerInduk.set(
          key,
          (mkbPerInduk.get(key) || 0) + (Number(r.butuh) || 0),
        );
      }
      const realPerInduk = new Map();
      for (const r of realRows) {
        const key = `${indukBahan(r.kode)}|${r.sat}`;
        realPerInduk.set(
          key,
          (realPerInduk.get(key) || 0) + (Number(r.qty) || 0),
        );
      }
      // Ada baris Substitusi: kode pengganti bisa beda induk dari MKB, jadi total realisasi per satuan
      // dipakai apa adanya. Selain itu realisasi per bahan induk dibatasi MKB-nya, lalu dijumlah per satuan.
      const adaSubstitusi = mintaRows.some((m) => adalahBarisSubstitusi(m.ket));
      const realPerSatBaru = new Map();
      for (const r of realRows) {
        realPerSatBaru.set(
          r.sat,
          (realPerSatBaru.get(r.sat) || 0) + (Number(r.qty) || 0),
        );
      }
      const perSatuan = new Map();
      for (const [key, butuh] of mkbPerInduk) {
        const sat = key.split("|")[1];
        const cur = perSatuan.get(sat) || { butuh: 0, capped: 0 };
        cur.butuh += butuh;
        if (!adaSubstitusi) {
          cur.capped += Math.min(realPerInduk.get(key) || 0, butuh);
        }
        perSatuan.set(sat, cur);
      }
      if (adaSubstitusi) {
        for (const [sat, cur] of perSatuan) {
          cur.capped = realPerSatBaru.get(sat) || 0;
        }
      }
      const daftar = [...perSatuan.values()].filter((v) => v.butuh > 0);
      if (
        daftar.length > 0 &&
        daftar.every(
          (v) => round2(v.capped) >= round2(v.butuh * (1 - TOLERANSI_MKB)),
        )
      ) {
        return 1;
      }
    }
  }

  return 2;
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

    // 2. Hitung ulang status (rumus sama dengan simpan realisasi),
    // realisasi yang sedang dihapus dikecualikan
    const minCloseStatus = await hitungStatusMinta(conn, noMinta, nomor);

    // 4. Eksekusi Update & Delete
    await conn.query(
      `UPDATE tmintabahan_hdr SET min_close = ? WHERE min_nomor = ?`,
      [minCloseStatus, noMinta],
    );
    const { batalkanMasukMmt } = require("./realisasiBahanFormService");
    await batalkanMasukMmt(conn, nomor);
    await conn.query(
      `DELETE FROM tproduksiminta_dtl3 WHERE promind3_promin_nomor = ?`,
      [nomor],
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
// Per cabang GUDANG tujuan (Minta Ke), karena gudang itulah yang merealisasi.
// HO / ALL melihat semua. Dokumen lama (min_mintake kosong) dibaca sebagai cabang peminta.
const hitungBelumRealisasi = async (cabang = "") => {
  const cab = String(cabang || "")
    .trim()
    .toUpperCase();
  const lihatSemua = !cab || cab === "ALL" || cab.startsWith("HO");
  if (!lihatSemua && !/^[A-Z0-9-]{1,5}$/.test(cab)) {
    throw new Error("Cabang tidak valid.");
  }
  const params = [MINGGU_NOTIF];
  let filterCabang = "";
  if (!lihatSemua) {
    filterCabang = ` AND IF(IFNULL(min_mintake, '') <> '', min_mintake, min_cab) = ?`;
    params.push(cab);
  }
  const [[r]] = await db.query(
    `SELECT COUNT(*) AS n FROM tmintabahan_hdr
     WHERE min_close = 0
       AND min_tanggal >= DATE_SUB(CURDATE(), INTERVAL (WEEKDAY(CURDATE()) + 7 * (? - 1)) DAY)${filterCabang}`,
    params,
  );
  return Number(r.n);
};

module.exports = {
  hitungStatusBahanSpk,
  getBrowse,
  getDetail,
  getDetailSpk,
  getBrowseDetail,
  deleteData,
  ajukanPerubahan,
  hitungBelumRealisasi,
  hitungStatusMinta,
};
