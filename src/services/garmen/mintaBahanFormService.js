const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");

// Tata cara Spanduk di Permintaan Bahan (bahan SB, header = bahan + detail SPK/MAP,
// tanpa setting/komponen, konstruksi + panjang + lebar dari master bahan) mengikuti
// cabang "Minta Ke" (pemilik gudang bahan), BUKAN cabang peminta.
const CABANG_SPANDUK = ["P02"];
// Cabang "Minta Ke" yang valid (gudang bahan) dan pembatasan per cabang peminta
// (sama dengan Permintaan Barang: P02 hanya ke P02 atau P04).
const CABANG_MINTA_KE = ["P01", "P02", "P04", "P05"];
const MINTA_KE_BOLEH = { P02: ["P02", "P04"] };
// Cabang peminta yang SPK-nya punya divisi sendiri (P02 = 1 Spanduk, P05 = 5 MMT):
// tanpa cek planning garmen dan tanpa kunci qty dari MKB.
const DIVISI_SPK_PEMINTA = { P02: 1, P05: 5 };
// Pilihan "Divisi" (lokasi produksi) mengikuti cabang PEMINTA; disimpan huruf kapital.
const DIVISI_SPANDUK = ["PROOF", "PRODUKSI P02", "PRODUKSI MITRA", "BATIK"];
const DIVISI_PEMINTA = {
  P02: DIVISI_SPANDUK,
  P05: ["CUTING", "SUBLIM", "PROOF", "FINISHING"],
};
const normCab = (cabang) =>
  String(cabang || "")
    .trim()
    .toUpperCase();
const adalahSpanduk = (cabang) => CABANG_SPANDUK.includes(normCab(cabang));
// Dokumen sebelum kolom min_mintake ada: Minta Ke = cabang peminta
const mintaKeEfektif = (cabang, mintaKe) => normCab(mintaKe) || normCab(cabang);
const validasiMintaKe = (cabang, mintaKe) => {
  const ke = mintaKeEfektif(cabang, mintaKe);
  if (!CABANG_MINTA_KE.includes(ke)) {
    throw new Error(`Minta Ke ${ke || "-"} tidak valid.`);
  }
  const boleh = MINTA_KE_BOLEH[normCab(cabang)];
  if (boleh && !boleh.includes(ke)) {
    throw new Error(
      `Cabang ${normCab(cabang)} hanya boleh meminta ke ${boleh.join(" atau ")}.`,
    );
  }
  return ke;
};

const PERLU_APPROVAL = ["GANTI BS", "GANTI HILANG", "TAMBAHAN"];
const perluApproval = (ket) =>
  PERLU_APPROVAL.includes(
    String(ket || "")
      .trim()
      .toUpperCase(),
  );

// Garmen + Keterangan BARU: qty dikunci dari MKB (dihitung server, bukan dari form)
const KET_QTY_TERKUNCI = ["BARU"];
const qtyTerkunciMkb = (cabang, mintaKe, ket) =>
  !adalahSpanduk(mintaKe) &&
  !DIVISI_SPK_PEMINTA[normCab(cabang)] &&
  KET_QTY_TERKUNCI.includes(
    String(ket || "")
      .trim()
      .toUpperCase(),
  );

// Rumus Delphi: satuan KG dibagi babaran, selain itu dikali
const hitungJumlahMinta = (pcs, babaran, satuan) => {
  const b = Number(babaran) || 1;
  const p = Number(pcs) || 0;
  const hasil = String(satuan || "").toUpperCase() === "KG" ? p / b : p * b;
  return Number(hasil.toFixed(2));
};

const bulatkanQty = (v) => {
  const n = Number(v) || 0;
  const hasil = Number(n.toFixed(2));
  return n > 0 && hasil === 0 ? 0.01 : hasil;
};

// Nomor permintaan BARU yang sudah memuat SPK ini
// (format lama: di header, format baru Spanduk: di detail)
const cariBaruSpk = async (conn, cabang, spk, nomorSendiri = "") => {
  const [rows] = await conn.query(
    `SELECT h.min_nomor
       FROM tmintabahan_hdr h
       LEFT JOIN tmintabahan_dtl d ON d.mind_nomor = h.min_nomor
      WHERE h.min_cab = ? AND h.min_ket LIKE "%BARU%" AND h.min_nomor <> ?
        AND (h.min_spk_nomor = ? OR d.mind_spk_nomor = ?)
      LIMIT 1`,
    [cabang, nomorSendiri, spk, spk],
  );
  return rows.length > 0 ? rows[0].min_nomor : null;
};

// --- HELPER: CEK STATUS PIN 5 ---
const checkPinStatus = async (nomor, conn) => {
  const qPin = `SELECT pin_urut, pin_acc, pin_dipakai FROM tspk_pin5 WHERE pin_trs="MINTA BAHAN" AND pin_nomor=? ORDER BY pin_urut DESC LIMIT 1`;
  const [rows] = await conn.query(qPin, [nomor]);

  // Jika belum pernah ada pengajuan PIN, kembalikan string kosong
  if (rows.length === 0) return { status: "", urut: 0, acc: "", dipakai: "" };

  const pin = rows[0];
  if (pin.pin_acc === "" && pin.pin_dipakai === "")
    return {
      status: "WAIT",
      urut: pin.pin_urut,
      acc: pin.pin_acc,
      dipakai: pin.pin_dipakai,
    };
  if (pin.pin_acc === "Y" && pin.pin_dipakai === "")
    return {
      status: "ACC",
      urut: pin.pin_urut,
      acc: pin.pin_acc,
      dipakai: pin.pin_dipakai,
    };
  if (pin.pin_acc === "N")
    return {
      status: "TOLAK",
      urut: pin.pin_urut,
      acc: pin.pin_acc,
      dipakai: pin.pin_dipakai,
    };

  return {
    status: "MINTA",
    urut: pin.pin_urut,
    acc: pin.pin_acc,
    dipakai: pin.pin_dipakai,
  };
};

/**
 * Cek apakah suatu nomor Minta Bahan butuh pengajuan PIN5 (real-time).
 * Menggunakan sumber & logika PERSIS SAMA dengan validasi di saveMintaBahan,
 * supaya hasil di Browse selalu konsisten dengan hasil saat Simpan di Form.
 */
const getCloseStatus = async (nomor) => {
  const [rows] = await db.query(
    `SELECT min_tanggal FROM tmintabahan_hdr WHERE min_nomor = ?`,
    [nomor],
  );
  if (rows.length === 0) throw new Error("Nomor tsb tidak ditemukan");

  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const tglTrs = new Date(rows[0].min_tanggal);

  const pinInfo = await checkPinStatus(nomor, db);

  // Logika identik dgn: if (tglTrs < zdtClose && pinInfo.status !== "ACC")
  const needsPin5 = tglTrs < zdtClose && pinInfo.status !== "ACC";

  return {
    needsPin5,
    pinStatus: pinInfo.status, // "", "WAIT", "ACC", "TOLAK"
  };
};

/**
 * Mendapatkan Daftar Komponen untuk Dropdown Grid
 */
const getKomponenOptions = async () => {
  const [rows] = await db.query(`SELECT komponen FROM tkomponen ORDER BY no`);
  return rows.map((r) => r.komponen);
};

/**
 * Validasi dan Load Data SPK + Auto-populate MKB (Translasi dari procedure planning)
 */
const getSpkDetailsAndMkb = async (
  spkNomor,
  cabang,
  keterangan,
  isEdit = false,
  mintaKe = "",
) => {
  // Tata cara ikut "Minta Ke"; divisi SPK wajib ikut cabang PEMINTA
  const spanduk = adalahSpanduk(mintaKeEfektif(cabang, mintaKe));
  const divisiWajib = DIVISI_SPK_PEMINTA[normCab(cabang)] || (spanduk ? 1 : 0);

  // 1. Query SPK dengan UNION (Identik dengan Delphi) + divisi
  const querySpk = `
    SELECT * FROM (
      SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_jumlah AS Jumlah, 
             spk_pending, spk_accpending, spk_ppotong, spk_cmo AS cmo,
             spk_so_ref AS SoRef, spk_divisi AS Divisi
      FROM tspk WHERE spk_aktif="Y"
      UNION ALL
      SELECT mspk_nomor AS Nomor, mspk_nama AS Nama, mspk_jumlah AS Jumlah, 
             "" AS spk_pending, "" AS spk_accpending, "" AS spk_ppotong, mspk_cmo AS cmo,
             "" AS SoRef, mspk_divisi AS Divisi
      FROM tmemospk
    ) final WHERE Nomor = ?
  `;
  const [spkRows] = await db.query(querySpk, [spkNomor]);
  if (spkRows.length === 0) throw new Error("No.Spk belum terdaftar.");
  const spk = spkRows[0];

  // SPK/MAP harus divisi cabang peminta (P02 = Spanduk, P05 = MMT)
  if (divisiWajib && Number(spk.Divisi) !== divisiWajib) {
    throw new Error(
      divisiWajib === 5
        ? "SPK/MAP tsb bukan divisi MMT."
        : "SPK/MAP tsb bukan divisi Spanduk.",
    );
  }

  // 2. Validasi PENDING
  if (spk.spk_pending === "PENDING PENUH" && spk.spk_accpending === "N") {
    throw new Error(
      "No.Spk tsb di pending penuh.\nHubungi marketing jika akan tetap melanjutkan transaksi.",
    );
  }
  if (
    spk.spk_pending === "PENDING SEBAGIAN" &&
    spk.spk_ppotong === "Y" &&
    spk.spk_accpending === "N"
  ) {
    throw new Error(
      "No.Spk tsb di pending dibagian Cuting.\nHubungi marketing jika akan tetap melanjutkan transaksi.",
    );
  }

  // 3. Validasi CMO
  if (!spk.cmo || spk.cmo === "") {
    throw new Error("SPK tsb belum di approve oleh Chief Marketing.");
  }

  // 4. Validasi PLANNING (hanya Non-MAP, bukan Spanduk, dan bukan peminta P02/P05)
  if (
    !spanduk &&
    !DIVISI_SPK_PEMINTA[normCab(cabang)] &&
    !spkNomor.toUpperCase().startsWith("MAP")
  ) {
    // cek planning di SPK PPIC-nya SENDIRI *dan* SO asalnya
    // (spk_so_ref) — MKB/planning kadang tersimpan pakai nomor SO
    // kalau diinput sebelum SPK PPIC-nya jadi.
    const lookupNomors = spk.SoRef ? [spkNomor, spk.SoRef] : [spkNomor];

    const [planRows] = await db.query(
      `SELECT SUM(plan_datang) as total_datang
     FROM tplanningspk
     WHERE plan_spk IN (?)`,
      [lookupNomors],
    );
    const totalDatang = planRows[0]?.total_datang || 0;

    if (Number(totalDatang) === 0) {
      throw new Error(
        "SPK tsb belum input planning kedatangan bahan.\nHubungi divisi pembelian.",
      );
    }

    const [cuttingRows] = await db.query(
      `SELECT SUM(qty) AS total_cutting FROM (
       SELECT SUM(plan_qty_jadwal) AS qty
       FROM tplan_ppic_dtl2
       WHERE plan_spk IN (?) AND plan_divisi = 'CUTTING'
       UNION ALL
       SELECT SUM(plan_cutting) AS qty
       FROM tplanningspk
       WHERE plan_spk IN (?)
     ) x`,
      [lookupNomors, lookupNomors],
    );
    const totalCutting = cuttingRows[0]?.total_cutting || 0;

    if (Number(totalCutting) === 0) {
      throw new Error("SPK tsb belum input planning Cutting.");
    }
  }

  // 5. Load MKB (setting hanya bermakna untuk kode garmen)
  const queryMkb = `
    SELECT j.mkb_nomor, DATE_FORMAT(j.mkb_tanggal, '%Y-%m-%d') as mkb_tanggal, 
           i.mkbd_bhn_kode, SUM(i.mkbd_babaran) AS babaran, SUM(i.mkbd_jumlah) AS butuh, 
           IFNULL(b.Bhn_Name,"") AS nama, IFNULL(b.Bhn_satuan,"") AS sat,
           IFNULL(MAX(st.bs_nama),"") AS setting,
           IFNULL(MAX(b.bhn_konstruksi),"") AS konstruksi,
           MAX(b.bhn_panjang) AS panjang, MAX(b.bhn_lebar) AS lebar,
           CAST(GROUP_CONCAT(i.mkbd_komponen SEPARATOR ", ") AS CHAR) AS komponen
    FROM tmkb_hdr j
    INNER JOIN tmkb_dtl i ON i.mkbd_mkb_nomor = j.MKB_NOMOR
    LEFT JOIN tbahan b ON b.Bhn_kode = i.mkbd_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(i.mkbd_bhn_kode, 8, 2) AND LEFT(i.mkbd_bhn_kode, 2) <> 'SB'
    WHERE j.MKB_SPK_NOMOR IN (?)
    GROUP BY i.mkbd_bhn_kode
  `;
  const [mkbRows] = await db.query(queryMkb, [
    spk.SoRef ? [spkNomor, spk.SoRef] : [spkNomor],
  ]);

  // 6. Validasi CEK BARU
  if (!isEdit && keterangan && keterangan.toUpperCase().includes("BARU")) {
    const nomorBaru = await cariBaruSpk(db, cabang, spkNomor);
    if (nomorBaru) {
      throw new Error(
        `SPK tsb sudah dibuatkan permintaan baru dengan nomor: ${nomorBaru}\nAlihkan ke tambahan atau lainnya.`,
      );
    }
  }

  const ukuran = (v) => (v === null || v === undefined ? null : Number(v));

  // Spanduk + BARU: bahan dan qty dari pemakaian bahan SPK (null = MAP, isi manual).
  // Hanya SPK divisi Spanduk (1); SPK MMT (P05) tidak punya pemakaian bahan, isi manual.
  const pemakaianSpk =
    spanduk &&
    Number(spk.Divisi) === 1 &&
    String(keterangan || "")
      .trim()
      .toUpperCase() === "BARU"
      ? await ambilPemakaianSpk(db, spkNomor)
      : null;
  if (pemakaianSpk) {
    return {
      spkInfo: { Nama: spk.Nama, Jumlah: spk.Jumlah },
      mkbHeader: null,
      mkbDetails: [pemakaianSpk],
      terkunci: true,
    };
  }

  return {
    spkInfo: { Nama: spk.Nama, Jumlah: spk.Jumlah },
    mkbHeader:
      mkbRows.length > 0
        ? { nomor: mkbRows[0].mkb_nomor, tanggal: mkbRows[0].mkb_tanggal }
        : null,
    terkunci: false,
    mkbDetails: mkbRows.map((r) => {
      const pcs = Number(spk.Jumlah);
      return {
        kode: r.mkbd_bhn_kode,
        nama: r.nama,
        satuan: r.sat,
        setting: spanduk ? "" : r.setting,
        konstruksi: r.konstruksi,
        panjang: ukuran(r.panjang),
        lebar: ukuran(r.lebar),
        babaran: r.babaran,
        pcs: pcs,
        butuh: r.butuh,
        jumlah: bulatkanQty(r.butuh),
        komponen: spanduk ? "" : r.komponen,
        ket: "",
      };
    }),
  };
};

/**
 * Generate Auto Nomor (Delphi: getmaxnomor)
 */
const generateNomor = async (tahun, conn) => {
  const prefix = `MIN${tahun}.`;
  const [rows] = await conn.query(
    `SELECT IFNULL(MAX(RIGHT(min_nomor, 5)), 0) AS jumlah FROM tmintabahan_hdr WHERE LEFT(min_nomor, 8) = ?`,
    [prefix],
  );
  const nextNum = parseInt(rows[0].jumlah, 10) + 1;
  return `${prefix}${String(nextNum).padStart(5, "0")}`;
};

/**
 * Load Data untuk Mode Edit (Delphi: loaddataall)
 */
const getMintaBahan = async (nomor) => {
  const queryHdr = `
    SELECT 
      h.*, 
      IF(IFNULL(h.min_mintake, '') <> '', h.min_mintake, h.min_cab) AS mintake,
      IFNULL(k.mkb_nomor, "") AS mkb_nomor, DATE_FORMAT(k.mkb_tanggal, '%Y-%m-%d') AS mkb_tanggal,
      IFNULL(s.spk_nama, m.Mspk_nama) AS namaspk, IFNULL(s.spk_jumlah, m.Mspk_jumlah) AS jumlahspk,
      IFNULL(hb.Bhn_Name, '') AS bhn_nama, IFNULL(hb.Bhn_satuan, '') AS bhn_satuan,
      IFNULL(hb.bhn_konstruksi, '') AS bhn_konstruksi, hb.bhn_panjang AS bhn_panjang, hb.bhn_lebar AS bhn_lebar
    FROM tmintabahan_hdr h
    LEFT JOIN tspk s ON s.spk_nomor = h.min_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.min_spk_nomor
    LEFT JOIN tmkb_hdr k ON k.mkb_spk_nomor = h.min_spk_nomor AND h.min_spk_nomor <> ''
    LEFT JOIN tbahan hb ON hb.Bhn_kode = h.min_bhn_kode
    WHERE h.min_nomor = ?
  `;
  const [hdr] = await db.query(queryHdr, [nomor]);
  if (hdr.length === 0) throw new Error("Nomor tsb tidak ditemukan");

  // Spanduk format baru: header = bahan, detail = SPK
  if (String(hdr[0].min_bhn_kode || "").trim()) {
    const [dtlSpk] = await db.query(
      `SELECT d.mind_spk_nomor AS spk, IFNULL(s.spk_nama, m.Mspk_nama) AS namaSpk,
              d.mind_pcs AS pcs, d.mind_babaran AS babaran,
              d.mind_jumlah AS jumlah, d.mind_ket AS ket
         FROM tmintabahan_dtl d
         LEFT JOIN tspk s ON s.spk_nomor = d.mind_spk_nomor
         LEFT JOIN tmemospk m ON m.mspk_nomor = d.mind_spk_nomor
        WHERE d.mind_nomor = ?
        ORDER BY d.mind_spk_nomor`,
      [nomor],
    );
    const pinBaru = await checkPinStatus(nomor, db);
    hdr[0].pin_status = pinBaru.status;
    hdr[0].pin_acc = pinBaru.acc;
    hdr[0].pin_dipakai = pinBaru.dipakai;
    return { header: hdr[0], details: dtlSpk };
  }

  const queryDtl = `
    SELECT 
      d.mind_bhn_kode AS kode, b.Bhn_Name AS nama, b.Bhn_satuan AS satuan,
      IFNULL(st.bs_nama, '') AS setting,
      IFNULL(b.bhn_konstruksi, '') AS konstruksi, b.bhn_panjang AS panjang, b.bhn_lebar AS lebar,
      d.mind_babaran AS babaran, d.mind_pcs AS pcs, d.mind_jumlah AS jumlah,
      d.mind_komponen AS komponen, d.mind_ket AS ket,
      IFNULL((
        SELECT SUM(i.mkbd_jumlah) FROM tmkb_hdr j 
        INNER JOIN tmkb_dtl i ON i.mkbd_mkb_nomor=j.MKB_NOMOR 
        WHERE j.MKB_SPK_NOMOR=h.min_spk_nomor AND i.mkbd_bhn_kode=d.mind_bhn_kode 
        GROUP BY i.mkbd_bhn_kode
      ), 0) AS butuh
    FROM tmintabahan_dtl d
    INNER JOIN tmintabahan_hdr h ON d.mind_nomor = h.min_nomor
    LEFT JOIN tbahan b ON b.Bhn_kode = d.mind_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.mind_bhn_kode, 8, 2) AND LEFT(d.mind_bhn_kode, 2) <> 'SB'
    WHERE d.mind_nomor = ?
  `;
  const [dtl] = await db.query(queryDtl, [nomor]);

  // Eksekusi Helper dan Sisipkan Hasil ke Header
  const pinInfo = await checkPinStatus(nomor, db);
  hdr[0].pin_status = pinInfo.status;
  hdr[0].pin_acc = pinInfo.acc;
  hdr[0].pin_dipakai = pinInfo.dipakai;

  return { header: hdr[0], details: dtl };
};

/**
 * Garmen + BARU: pcs, babaran, dan jumlah ditimpa dari MKB SPK di server,
 * apa pun yang dikirim form. Bahan di luar MKB ditolak.
 */
const kunciQtyDariMkb = async (conn, payload) => {
  const [spkRows] = await conn.query(
    `SELECT Jumlah, SoRef FROM (
       SELECT spk_nomor AS Nomor, spk_jumlah AS Jumlah, spk_so_ref AS SoRef
       FROM tspk WHERE spk_aktif="Y"
       UNION ALL
       SELECT mspk_nomor AS Nomor, mspk_jumlah AS Jumlah, "" AS SoRef
       FROM tmemospk
     ) x WHERE Nomor = ? LIMIT 1`,
    [payload.spk],
  );
  if (spkRows.length === 0) throw new Error("No.Spk belum terdaftar.");
  const { Jumlah, SoRef } = spkRows[0];

  const [mkb] = await conn.query(
    `SELECT i.mkbd_bhn_kode AS kode, SUM(i.mkbd_babaran) AS babaran,
            SUM(i.mkbd_jumlah) AS butuh
     FROM tmkb_hdr j
     INNER JOIN tmkb_dtl i ON i.mkbd_mkb_nomor = j.MKB_NOMOR
     WHERE j.MKB_SPK_NOMOR IN (?)
     GROUP BY i.mkbd_bhn_kode`,
    [SoRef ? [payload.spk, SoRef] : [payload.spk]],
  );
  const peta = new Map(mkb.map((m) => [m.kode, m]));

  for (const d of payload.details || []) {
    if (!d.kode || !d.nama) continue;
    const m = peta.get(d.kode);
    if (!m) {
      throw new Error(
        `Bahan ${d.kode} tidak ada di MKB SPK ini. Untuk Keterangan BARU hanya bahan dari MKB yang bisa diminta.`,
      );
    }
    d.pcs = Number(Jumlah) || 0;
    d.babaran = Number(m.babaran) || 0;
    d.jumlah = bulatkanQty(m.butuh);
  }
};

/**
 * Spanduk + BARU: bahan dan qty diambil dari pemakaian bahan SPK.
 * Mengembalikan null untuk MAP (tidak ada di tspk), yang tetap isi manual.
 */
const ambilPemakaianSpk = async (conn, spkNomor) => {
  const [rows] = await conn.query(
    `SELECT s.spk_jumlah, s.spk_bhn_kode, s.spk_bhn_butuh_yard,
            IFNULL(b.Bhn_Name, '') AS nama, IFNULL(b.Bhn_satuan, '') AS satuan,
            IFNULL(b.bhn_konstruksi, '') AS konstruksi,
            b.bhn_panjang AS panjang, b.bhn_lebar AS lebar
       FROM tspk s
       LEFT JOIN tbahan b ON b.Bhn_kode = s.spk_bhn_kode
      WHERE s.spk_nomor = ? AND s.spk_aktif = 'Y'`,
    [spkNomor],
  );
  if (rows.length === 0) return null;

  const r = rows[0];
  if (!r.spk_bhn_kode || r.spk_bhn_butuh_yard === null) {
    throw new Error(
      "SPK tsb belum punya pemakaian bahan (Butuh Yard).\nBuka SPK, pilih bahan lalu Simpan ulang, atau gunakan keterangan selain BARU.",
    );
  }

  const ukuran = (v) => (v === null || v === undefined ? null : Number(v));
  const pcs = Number(r.spk_jumlah) || 0;
  const jumlah = Number(Number(r.spk_bhn_butuh_yard).toFixed(2));

  return {
    kode: r.spk_bhn_kode,
    nama: r.nama,
    satuan: r.satuan,
    setting: "",
    konstruksi: r.konstruksi,
    panjang: ukuran(r.panjang),
    lebar: ukuran(r.lebar),
    babaran: pcs > 0 ? Number((jumlah / pcs).toFixed(4)) : 0,
    pcs,
    butuh: jumlah,
    jumlah,
    komponen: "",
    ket: "",
  };
};

/**
 * Spanduk + BARU: baris detail ditimpa dari pemakaian bahan SPK (apa pun yang
 * dikirim form). Mengembalikan true bila terkunci, false untuk MAP (isi manual).
 */
const kunciDariPemakaianSpk = async (conn, payload, nomorSendiri) => {
  const baris = await ambilPemakaianSpk(conn, payload.spk);
  if (!baris) return false;

  const nomorBaru = await cariBaruSpk(
    conn,
    payload.cabang,
    payload.spk,
    nomorSendiri,
  );
  if (nomorBaru) {
    throw new Error(
      `SPK tsb sudah dibuatkan permintaan baru dengan nomor: ${nomorBaru}\nAlihkan ke tambahan atau lainnya.`,
    );
  }

  payload.details = [baris];
  return true;
};

/**
 * Spanduk format baru: header = bahan, detail = SPK/MAP (satu bahan, banyak SPK).
 * Semua dicek di server. Keterangan BARU: qty tidak dikunci, tetapi tidak boleh
 * kurang dari kebutuhan SPK (Butuh Yard); kelebihan sementara masih boleh.
 * Mengembalikan 0 (format baru tidak memakai kunci qty, min_kunci_spk).
 */
const siapkanFormatBaru = async (conn, payload, nomorSendiri) => {
  const bahan = String(payload.bahan || "").trim();
  if (!bahan) throw new Error("Bahan wajib dipilih.");
  if (!bahan.toUpperCase().startsWith("SB")) {
    throw new Error(`Bahan ${bahan} bukan bahan spanduk.`);
  }
  const [bhn] = await conn.query(
    `SELECT Bhn_kode FROM tbahan WHERE Bhn_kode = ? LIMIT 1`,
    [bahan],
  );
  if (bhn.length === 0) throw new Error(`Bahan ${bahan} tidak terdaftar.`);
  payload.bahan = bhn[0].Bhn_kode;

  const ketBaru =
    String(payload.keterangan || "")
      .trim()
      .toUpperCase() === "BARU";
  const baris = (payload.details || []).filter((d) =>
    String(d?.spk || "").trim(),
  );
  if (baris.length === 0) throw new Error("Isi minimal satu SPK/MAP.");

  const sudah = new Set();
  for (const d of baris) {
    d.spk = String(d.spk).trim();
    if (sudah.has(d.spk))
      throw new Error(`SPK ${d.spk} dobel di permintaan ini.`);
    sudah.add(d.spk);

    // Validasi SPK (divisi 1, pending, CMO) dipakai ulang; isEdit=true karena
    // cek BARU dobel dilakukan di bawah dengan mengecualikan nomor sendiri.
    const info = await getSpkDetailsAndMkb(
      d.spk,
      payload.cabang,
      payload.keterangan,
      true,
      payload.mintaKe,
    );

    if (info.terkunci) {
      const p = info.mkbDetails[0];
      if (p.kode !== payload.bahan) {
        throw new Error(
          `Bahan SPK ${d.spk} adalah ${p.kode}, bukan ${payload.bahan}.\nPermintaan ini khusus bahan ${payload.bahan}.`,
        );
      }
      d.pcs = p.pcs;
      // Batas minimum = Butuh Yard SPK; di atas itu sementara masih boleh
      const jumlahForm = bulatkanQty(d.jumlah);
      if (jumlahForm < p.jumlah) {
        throw new Error(
          `Qty SPK ${d.spk} (${jumlahForm}) kurang dari kebutuhan SPK (${p.jumlah}).\nUntuk Keterangan BARU qty minimal sama dengan Butuh Yard pada SPK.`,
        );
      }
      d.jumlah = jumlahForm;
    } else {
      d.pcs = Number(d.pcs) || Number(info.spkInfo.Jumlah) || 0;
      d.jumlah = bulatkanQty(d.jumlah);
      if (!(d.jumlah > 0)) {
        throw new Error(`Qty SPK ${d.spk} harus lebih dari 0.`);
      }
    }

    if (ketBaru) {
      const nomorBaru = await cariBaruSpk(
        conn,
        payload.cabang,
        d.spk,
        nomorSendiri,
      );
      if (nomorBaru) {
        throw new Error(
          `SPK ${d.spk} sudah dibuatkan permintaan baru dengan nomor: ${nomorBaru}\nAlihkan ke tambahan atau lainnya.`,
        );
      }
    }
  }

  payload.details = baris;
  return 0;
};

/**
 * Simpan Data Baru / Edit (Delphi: simpandata)
 */
const saveMintaBahan = async (payload, user, isEdit = false) => {
  const conn = await db.getConnection();
  await conn.beginTransaction();

  try {
    let nomor = payload.nomor;

    // --- VALIDASI TUTUP BUKU & PIN ---
    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    const tglTrs = new Date(payload.tanggal);
    let pinInfo = { status: "", acc: "", dipakai: "" };

    if (isEdit) {
      pinInfo = await checkPinStatus(nomor, conn);
    }

    // Cegah edit jika lewat batas tutup buku DAN pin belum ACC
    if (tglTrs < zdtClose && pinInfo.status !== "ACC") {
      throw new Error(
        "Anda tidak boleh input di tanggal periode yang sudah diclose.\nSilahkan ajukan perubahan data (PIN5) terlebih dahulu.",
      );
    }

    // --- MINTA KE: pemilik gudang bahan, menentukan tata cara (Spanduk/Garmen) ---
    // Edit: Minta Ke tetap seperti tersimpan (format dokumen tidak boleh berubah).
    let mintaKe = mintaKeEfektif(payload.cabang, payload.mintaKe);
    let mintaKeLama = false;
    if (isEdit) {
      const [[tersimpan]] = await conn.query(
        `SELECT min_cab, min_mintake FROM tmintabahan_hdr WHERE min_nomor = ?`,
        [nomor],
      );
      if (!tersimpan) throw new Error("Nomor tsb tidak ditemukan");
      mintaKe = mintaKeEfektif(tersimpan.min_cab, tersimpan.min_mintake);
      // Dokumen sebelum kolom Minta Ke ada: dibaca sebagai cabang peminta, tanpa cek ulang
      mintaKeLama = !normCab(tersimpan.min_mintake);
    }
    if (!mintaKeLama) validasiMintaKe(payload.cabang, mintaKe);
    payload.mintaKe = mintaKe;

    // --- FORMAT DOKUMEN SPANDUK: baru = header bahan + detail SPK ---
    let formatBaru = false;
    if (adalahSpanduk(mintaKe)) {
      if (isEdit) {
        const [[fmt]] = await conn.query(
          `SELECT min_bhn_kode FROM tmintabahan_hdr WHERE min_nomor = ?`,
          [nomor],
        );
        formatBaru = String(fmt?.min_bhn_kode || "").trim() !== "";
      } else {
        formatBaru = true;
      }
    }

    // --- VALIDASI DIVISI: mengikuti cabang PEMINTA (dikunci di server) ---
    const daftarDivisi = DIVISI_PEMINTA[normCab(payload.cabang)];
    if (daftarDivisi) {
      const divisi = String(payload.divisi || "")
        .trim()
        .toUpperCase();
      if (!daftarDivisi.includes(divisi)) {
        throw new Error(
          `Divisi permintaan tidak valid untuk cabang ${normCab(payload.cabang)}.`,
        );
      }
      payload.divisi = divisi;
    }

    // --- VALIDASI KHUSUS SPANDUK (dikunci di server, bukan hanya di UI) ---
    if (adalahSpanduk(mintaKe)) {
      // Format lama saja; format baru dicek di siapkanFormatBaru
      if (!formatBaru) {
        const [spkRows] = await conn.query(
          `SELECT Divisi FROM (
             SELECT spk_nomor AS Nomor, spk_divisi AS Divisi FROM tspk WHERE spk_aktif="Y"
             UNION ALL
             SELECT mspk_nomor AS Nomor, mspk_divisi AS Divisi FROM tmemospk
           ) x WHERE Nomor = ? LIMIT 1`,
          [payload.spk],
        );
        if (spkRows.length === 0 || Number(spkRows[0].Divisi) !== 1) {
          throw new Error("SPK/MAP tsb bukan divisi Spanduk.");
        }
        const bukanSpanduk = (payload.details || []).find(
          (d) => d.kode && !String(d.kode).toUpperCase().startsWith("SB"),
        );
        if (bukanSpanduk) {
          throw new Error(`Bahan ${bukanSpanduk.kode} bukan bahan spanduk.`);
        }
      }
    }

    // --- KUNCI QTY GARMEN: Keterangan BARU, qty ikut MKB ---
    if (qtyTerkunciMkb(payload.cabang, mintaKe, payload.keterangan)) {
      await kunciQtyDariMkb(conn, payload);
    }

    // --- KUNCI SPANDUK BARU: bahan dan qty dari pemakaian bahan SPK ---
    let kunciSpk = 0;
    let bekukanDetail = false;
    let dataLamaBaru = false;
    const ketBaru =
      String(payload.keterangan || "")
        .trim()
        .toUpperCase() === "BARU";

    if (formatBaru) {
      kunciSpk = await siapkanFormatBaru(conn, payload, isEdit ? nomor : "");
    }

    if (isEdit && !formatBaru) {
      const [[kunciLama]] = await conn.query(
        `SELECT min_kunci_spk, min_ket, min_spk_nomor
           FROM tmintabahan_hdr WHERE min_nomor = ? FOR UPDATE`,
        [nomor],
      );
      if (Number(kunciLama?.min_kunci_spk) === 1) {
        if (payload.spk !== kunciLama.min_spk_nomor || !ketBaru) {
          throw new Error(
            "Permintaan BARU Spanduk ini terkunci dari pemakaian bahan SPK: SPK dan Keterangan tidak bisa diubah.\nKekurangan bahan: buat permintaan baru dengan Keterangan TAMBAHAN.",
          );
        }
        kunciSpk = 1;
        bekukanDetail = true;
      } else {
        // permintaan BARU lama (diisi manual) dibiarkan apa adanya
        dataLamaBaru =
          String(kunciLama?.min_ket || "")
            .trim()
            .toUpperCase() === "BARU";
      }
    }

    if (
      !formatBaru &&
      !bekukanDetail &&
      !dataLamaBaru &&
      ketBaru &&
      adalahSpanduk(mintaKe)
    ) {
      kunciSpk = (await kunciDariPemakaianSpk(
        conn,
        payload,
        isEdit ? nomor : "",
      ))
        ? 1
        : 0;
    }

    if (isEdit) {
      // Ambil keterangan LAMA sebelum di-UPDATE
      const [[lama]] = await conn.query(
        `SELECT min_ket FROM tmintabahan_hdr WHERE min_nomor = ?`,
        [nomor],
      );

      const qUpdate = `
        UPDATE tmintabahan_hdr SET 
          min_tanggal = ?, min_cab = ?, min_mintake = ?, min_spk_nomor = ?, min_ket = ?, min_divisi = ?,
          min_bhn_kode = IFNULL(?, min_bhn_kode), min_kunci_spk = ?,
          date_modified = NOW(), user_modified = ?
        WHERE min_nomor = ?
      `;
      await conn.query(qUpdate, [
        payload.tanggal,
        payload.cabang,
        mintaKe,
        formatBaru ? "" : payload.spk,
        payload.keterangan,
        payload.divisi,
        formatBaru ? payload.bahan : null,
        kunciSpk,
        user.kode,
        nomor,
      ]);

      // Sesuaikan status approval bila jenis permintaan berubah
      const dulu = perluApproval(lama?.min_ket);
      const kini = perluApproval(payload.keterangan);
      if (dulu && !kini) {
        await conn.query(
          `UPDATE tmintabahan_hdr SET min_apv = '', min_apvusr = '',
             min_apvalasan = '', min_apvmgr = '', min_apvmgrusr = '',
             min_apvalasanmgr = '' WHERE min_nomor = ?`,
          [nomor],
        );
      } else if (!dulu && kini) {
        await conn.query(
          `UPDATE tmintabahan_hdr SET min_apv = 'N', min_apvmgr = 'N'
           WHERE min_nomor = ?`,
          [nomor],
        );
      }

      // Update tspk_pin5 jika status sebelumnya ACC
      if (payload.pin_acc === "Y" && !payload.pin_dipakai) {
        await conn.query(
          `UPDATE tspk_pin5 SET pin_dipakai="Y" WHERE pin_trs="MINTA BAHAN" AND pin_nomor=? AND pin_dipakai=""`,
          [nomor],
        );
      }
      // Hapus detail lama (permintaan terkunci: detail tidak disentuh)
      if (!bekukanDetail) {
        await conn.query(`DELETE FROM tmintabahan_dtl WHERE mind_nomor = ?`, [
          nomor,
        ]);
      }
    } else {
      nomor = await generateNomor(payload.tanggal.substring(0, 4), conn);

      // Default Approval Logic: approval Gudang dan Manager hanya untuk
      // jenis yang sama (sinkron dengan MintaBahanView & realisasi)
      const perluApv = perluApproval(payload.keterangan);
      const min_apv = perluApv ? "N" : "";
      const min_apvmgr = perluApv ? "N" : "";

      const qInsert = `
        INSERT INTO tmintabahan_hdr 
        (min_nomor, min_tanggal, min_cab, min_mintake, min_divisi, min_spk_nomor, min_bhn_kode, min_ket, min_apv, min_apvmgr, min_kunci_spk, date_create, user_create) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)
      `;
      await conn.query(qInsert, [
        nomor,
        payload.tanggal,
        payload.cabang,
        mintaKe,
        payload.divisi,
        formatBaru ? "" : payload.spk,
        formatBaru ? payload.bahan : null,
        payload.keterangan,
        min_apv,
        min_apvmgr,
        kunciSpk,
        user.kode,
      ]);
    }

    // Insert Detail Baru
    if (formatBaru) {
      for (const d of payload.details) {
        await conn.query(
          `INSERT INTO tmintabahan_dtl (mind_nomor, mind_bhn_kode, mind_spk_nomor, mind_jumlah, mind_pcs, mind_babaran, mind_komponen, mind_ket) 
           VALUES (?, ?, ?, ROUND(?, 2), ?, ?, '', ?)`,
          [
            nomor,
            payload.bahan,
            d.spk,
            d.jumlah || 0,
            d.pcs || 0,
            d.babaran || 0,
            d.ket || "",
          ],
        );
      }
    } else {
      for (const d of bekukanDetail ? [] : payload.details) {
        if (d.kode && d.nama) {
          const qDtl = `
            INSERT INTO tmintabahan_dtl (mind_nomor, mind_bhn_kode, mind_jumlah, mind_pcs, mind_babaran, mind_komponen, mind_ket) 
            VALUES (?, ?, ROUND(?, 2), ?, ?, ?, ?)
          `;
          await conn.query(qDtl, [
            nomor,
            d.kode,
            d.jumlah || 0,
            d.pcs || 0,
            d.babaran || 0,
            d.komponen || "",
            d.ket || "",
          ]);
        }
      }
    }

    await conn.commit();
    return { nomor };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

const getPrintData = async (nomor) => {
  const queryHdr = `
    SELECT 
      h.min_nomor AS Nomor, 
      DATE_FORMAT(h.min_tanggal, '%d %b %Y') AS Tanggal, 
      h.min_ket AS Keterangan, 
      h.min_cab AS Cabang, 
      IF(IFNULL(h.min_mintake, '') <> '', h.min_mintake, h.min_cab) AS MintaKe,
      h.min_divisi AS Divisi,
      h.min_spk_nomor AS SpkNomor, 
      h.min_bhn_kode AS BahanKode,
      IFNULL(s.spk_nama, m.Mspk_nama) AS SpkNama
    FROM tmintabahan_hdr h
    LEFT JOIN tspk s ON s.spk_nomor = h.min_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.min_spk_nomor
    WHERE h.min_nomor = ?
  `;
  const [hdr] = await db.query(queryHdr, [nomor]);
  if (hdr.length === 0) throw new Error("Data tidak ditemukan");

  if (String(hdr[0].BahanKode || "").trim()) {
    const [[bhn]] = await db.query(
      `SELECT Bhn_Name AS Nama, IFNULL(bhn_konstruksi, '') AS Konstruksi,
              bhn_panjang AS Panjang, bhn_lebar AS Lebar, Bhn_satuan AS Satuan
         FROM tbahan WHERE Bhn_kode = ?`,
      [hdr[0].BahanKode],
    );
    const [dtlSpk] = await db.query(
      `SELECT d.mind_spk_nomor AS SpkNomor, IFNULL(s.spk_nama, m.Mspk_nama) AS SpkNama,
              d.mind_pcs AS Pcs, d.mind_jumlah AS Jumlah, d.mind_ket AS Keterangan
         FROM tmintabahan_dtl d
         LEFT JOIN tspk s ON s.spk_nomor = d.mind_spk_nomor
         LEFT JOIN tmemospk m ON m.mspk_nomor = d.mind_spk_nomor
        WHERE d.mind_nomor = ?
        ORDER BY d.mind_spk_nomor`,
      [nomor],
    );
    return {
      header: {
        ...hdr[0],
        BahanNama: bhn?.Nama || "",
        BahanKonstruksi: bhn?.Konstruksi || "",
        BahanPanjang: bhn?.Panjang ?? null,
        BahanLebar: bhn?.Lebar ?? null,
        BahanSatuan: bhn?.Satuan || "",
      },
      details: dtlSpk,
    };
  }

  const queryDtl = `
    SELECT 
      d.mind_bhn_kode AS Kode, 
      b.Bhn_Name AS Nama, 
      IFNULL(st.bs_nama, '') AS Setting,
      IFNULL(b.bhn_konstruksi, '') AS Konstruksi, b.bhn_panjang AS Panjang, b.bhn_lebar AS Lebar,
      b.Bhn_satuan AS Satuan,
      d.mind_jumlah AS Jumlah,
      d.mind_komponen AS Komponen, 
      d.mind_ket AS Keterangan
    FROM tmintabahan_dtl d
    LEFT JOIN tbahan b ON b.Bhn_kode = d.mind_bhn_kode
    LEFT JOIN tbahan_setting st ON st.bs_kode = SUBSTRING(d.mind_bhn_kode, 8, 2) AND LEFT(d.mind_bhn_kode, 2) <> 'SB'
    WHERE d.mind_nomor = ?
    ORDER BY d.mind_bhn_kode
  `;
  const [dtl] = await db.query(queryDtl, [nomor]);

  return { header: hdr[0], details: dtl };
};

module.exports = {
  getKomponenOptions,
  getSpkDetailsAndMkb,
  getMintaBahan,
  saveMintaBahan,
  getPrintData,
  getCloseStatus,
};
