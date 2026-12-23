const db = require("../../config/database");

// ─────────────────────────────────────────────────────────
// GET SPK INFO
// Sesuai Delphi edtNomorSPKExit — UNION tspk+tmemospk
// Validasi pending penuh + CMO dilakukan di controller
// ─────────────────────────────────────────────────────────
const getSpkInfo = async (nomorSpk) => {
  // Sesuai Delphi edtNomorSPKExit — LEFT JOIN tbarang (bukan INNER)
  // karena tidak semua SPK punya tbarang (SPK-JA-xx dll hanya di tspk)
  const [rows] = await db.query(
    `SELECT spk_nomor AS nomor,
            IFNULL(b.brg_name, s.spk_nama) AS nama,
            jo_nama,
            spk_jumlah AS total_jumlah, spk_ukuran AS ukuran,
            spk_pending, spk_accpending, spk_cmo AS cmo
     FROM tspk s
     LEFT  JOIN tbarang     b ON b.brg_kode    = s.spk_nomor
     LEFT  JOIN tjenisorder   ON jo_kode        = s.spk_jo_kode
     WHERE s.spk_aktif = 'Y' AND s.spk_nomor = ?
     UNION ALL
     SELECT mspk_nomor, mspk_nama, jo_nama,
            mspk_jumlah, mspk_ukuran,
            '' AS spk_pending, '' AS spk_accpending, mspk_cmo AS cmo
     FROM tmemospk
     LEFT JOIN tjenisorder ON mspk_jo_kode = jo_kode
     WHERE mspk_nomor = ?
     LIMIT 1`,
    [nomorSpk, nomorSpk],
  );
  return rows[0] || null;
};

// ─────────────────────────────────────────────────────────
// GET JASA LIST — sesuai Delphi F1 edtJasa
// JOIN tgudangproduksi via gdgp_jasa=jasa_ket, auto-fill gudang saat pilih
// Filter per cab
// ─────────────────────────────────────────────────────────
const getJasaList = async (cab = "") => {
  const cabFilter = cab && cab !== "" && cab !== "HO-";
  const [rows] = await db.query(
    `SELECT j.jasa_kode AS Kode, j.jasa_nama AS Nama,
            g.gdgp_kode AS gdgp_kode, g.gdgp_nama AS gdgp_nama
     FROM tjasa j
     LEFT JOIN tgudangproduksi g ON g.gdgp_jasa = j.jasa_ket
     WHERE j.jasa_gdgp_kode IS NOT NULL
       AND g.gdgp_aktif = 0
       AND g.gdgp_nama NOT LIKE '%QC%'
       ${cabFilter ? "AND g.gdgp_cab = ?" : ""}
     ORDER BY j.jasa_nama`,
    cabFilter ? [cab] : [],
  );
  return rows;
};

// ─────────────────────────────────────────────────────────
// GET PLANNING PPIC — sesuai Delphi isiplan
// Query berbeda per kode jasa:
// J07=cutting, J08=bordir, J09=sublim, J01=cetak
// J02=jahit (pakai plan_linea..k UNION)
// Selainnya pakai field dinamis s1
// ─────────────────────────────────────────────────────────
const getPlanningPpic = async (nomorSpk, jasaKode) => {
  // Sesuai struktur tplan_ppic_dtl2 terbaru:
  // plan_divisi = CUTTING/SEWING/KOLI, plan_qty_jadwal = qty
  // Mapping jasa → divisi:
  const divisiMap = {
    J07: "CUTTING", // cutting
    J01: "CUTTING", // cetak
    J08: "CUTTING", // bordir
    J09: "CUTTING", // sublim
    J02: "SEWING", // jahit
    J03: "KOLI", // koli/finishing
  };
  const divisi = divisiMap[jasaKode];
  if (!divisi) return [];

  const [rows] = await db.query(
    `SELECT
       d.plan_pl_nomor                             AS no_planning,
       DATE_FORMAT(d.plan_tgl_jadwal, '%Y-%m-%d') AS tanggal,
       d.plan_qty_jadwal                           AS jumlah,
       d.plan_divisi                               AS status,
       d.plan_line_kelompok                        AS line_kelompok
     FROM tplan_ppic_dtl2 d
     INNER JOIN tplan_ppic_hdr h ON h.pl_nomor = d.plan_pl_nomor
     WHERE h.pl_close = 'N'
       AND d.plan_spk = ?
       AND d.plan_divisi = ?
       AND d.plan_qty_jadwal <> 0
     ORDER BY h.pl_nomor DESC, d.plan_tgl_jadwal ASC`,
    [nomorSpk, divisi],
  );
  return rows;
};

// ─────────────────────────────────────────────────────────
// HITUNG SUDAH PO + SUDAH LHK per bahan (sesuai Delphi lhkpo)
// Dipanggil saat load kode bahan ke grid
// ─────────────────────────────────────────────────────────
const getLhkPo = async (kodeBahan, nomorSpk, gdgpKode, excludeNomor = "") => {
  const [[row]] = await db.query(
    `SELECT
       IFNULL((
         SELECT SUM(d.pojd_jumlah)
         FROM tpojasa_hdr h
         INNER JOIN tpojasa_dtl d ON d.pojd_pojh_nomor = h.pojh_nomor
         WHERE h.pojh_spk_nomor = ? AND h.pojh_gdgp_kode = ?
           AND h.pojh_nomor <> ?
           AND d.pojd_bhn_kode = ?
       ), 0) AS sudah_po,
       IFNULL((
         SELECT SUM(d.mpd_jumlah)
         FROM tmutasiproduksi_hdr h
         INNER JOIN tmutasiproduksi_dtl d ON d.mpd_mph_nomor = h.mph_nomor
         WHERE h.mph_spk_nomor = ? AND h.mph_gdgasal = ?
           AND d.mpd_bhn_kode = ?
       ), 0) AS sudah_lhk`,
    [
      nomorSpk,
      gdgpKode,
      excludeNomor,
      kodeBahan,
      nomorSpk,
      gdgpKode,
      kodeBahan,
    ],
  );
  return {
    sudah_po: Number(row.sudah_po) || 0,
    sudah_lhk: Number(row.sudah_lhk) || 0,
  };
};

// ─────────────────────────────────────────────────────────
// LOAD KODE BAHAN ke grid (Tab Komponen)
// Sesuai Delphi loaddatadetail + lhkpo
// Jasa J08 (bordir) → filter bhn_bordir=1
// ─────────────────────────────────────────────────────────
const loadKodeBahan = async (
  kodeBahan,
  jasaKode,
  nomorSpk,
  gdgpKode,
  excludeNomor = "",
) => {
  const isBordir = jasaKode === "J08";
  let query = `SELECT bhn_kode AS kode, bhn_name AS nama, bhn_satuan AS satuan
               FROM tbahan
               WHERE bhn_aktif = 0 AND bhn_jb_kode = 'LL'
                 AND bhn_kode LIKE ?`;
  if (isBordir) query += ` AND bhn_bordir = 1`;
  query += ` LIMIT 1`;

  const [[bahan]] = await db.query(query, [`%${kodeBahan}`]);
  if (!bahan) {
    return {
      error: isBordir
        ? "Kode tsb bukan titik bordir. Tekan F1 untuk bantuan."
        : "Kode tsb tidak ditemukan.",
    };
  }

  const lhkpo = await getLhkPo(bahan.kode, nomorSpk, gdgpKode, excludeNomor);
  return {
    kode: bahan.kode,
    nama: bahan.nama,
    satuan: bahan.satuan,
    sudah_po: lhkpo.sudah_po,
    sudah_lhk: lhkpo.sudah_lhk,
    total_sudah: lhkpo.sudah_po + lhkpo.sudah_lhk,
    // kurang dihitung di frontend: jumlahPO - total_sudah
  };
};

// ─────────────────────────────────────────────────────────
// SEARCH BAHAN (F1 di grid)
// Jasa J08 → filter bhn_bordir=1
// Tab Bahan → include stok dari vmasterstok_bahan
// ─────────────────────────────────────────────────────────
const searchBahan = async (
  q = "",
  jasaKode = "",
  withStok = false,
  page = 1,
  limit = 30,
) => {
  const isBordir = jasaKode === "J08";
  const offset = (page - 1) * limit;

  let query = withStok
    ? `SELECT b.bhn_kode AS Kode, b.bhn_name AS Nama, b.bhn_satuan AS Satuan,
              IFNULL((SELECT SUM(m.vStok) FROM vmasterstok_bahan m WHERE m.vKode = b.bhn_kode), 0) AS Stok
       FROM tbahan b`
    : `SELECT bhn_kode AS Kode, bhn_name AS Nama, bhn_satuan AS Satuan FROM tbahan b`;

  query += ` WHERE b.bhn_jb_kode = 'LL' AND b.bhn_aktif = 0`;
  if (isBordir) query += ` AND b.bhn_bordir = 1`;
  if (q) query += ` AND (b.bhn_kode LIKE ? OR b.bhn_name LIKE ?)`;
  query += ` ORDER BY b.bhn_kode LIMIT ? OFFSET ?`;

  const params = q ? [`%${q}%`, `%${q}%`, limit, offset] : [limit, offset];
  const [rows] = await db.query(query, params);
  return rows;
};

// ─────────────────────────────────────────────────────────
// AUTO-FILL GRID DARI MUTASI (sesuai Delphi CheckBox1Click "Set")
// Load bahan dari tmutasiproduksi_dtl untuk SPK yang sama
// ─────────────────────────────────────────────────────────
const getSetFromMutasi = async (
  nomorSpk,
  gdgpKode,
  jumlahPO,
  excludeNomor = "",
) => {
  const [rows] = await db.query(
    `SELECT DISTINCT d.mpd_bhn_kode AS kode, d.MPD_NAMA AS nama, d.MPD_satuan AS satuan
     FROM tmutasiproduksi_dtl d
     INNER JOIN tmutasiproduksi_hdr h ON d.mpd_mph_nomor = h.mph_nomor
     WHERE h.mph_spk_nomor = ? AND d.mpd_bhn_kode IS NOT NULL AND d.MPD_satuan <> ''`,
    [nomorSpk],
  );

  // Hitung lhkpo per bahan
  const result = [];
  for (const r of rows) {
    const lhkpo = await getLhkPo(r.kode, nomorSpk, gdgpKode, excludeNomor);
    result.push({
      kode: r.kode,
      nama: r.nama,
      satuan: r.satuan,
      jumlah: Number(jumlahPO) || 0,
      sudah_po: lhkpo.sudah_po,
      sudah_lhk: lhkpo.sudah_lhk,
      total_sudah: lhkpo.sudah_po + lhkpo.sudah_lhk,
      kurang: Number(jumlahPO) - (lhkpo.sudah_po + lhkpo.sudah_lhk),
    });
  }
  return result;
};

// ─────────────────────────────────────────────────────────
// SEARCH SUPPLIER (sesuai Delphi F1 edtSupKode)
// ─────────────────────────────────────────────────────────
const searchSupplier = async (q = "", page = 1, limit = 30) => {
  const offset = (page - 1) * limit;
  const [rows] = await db.query(
    `SELECT sup_kode AS Kode, sup_nama AS Nama, sup_alamat AS Alamat, sup_kota AS Kota
     FROM tsupplier
     WHERE sup_aktif = 'Y'
       AND (sup_kode LIKE ? OR sup_nama LIKE ? OR sup_kota LIKE ?)
     ORDER BY sup_nama
     LIMIT ? OFFSET ?`,
    [`%${q}%`, `%${q}%`, `%${q}%`, limit, offset],
  );
  return rows;
};

// ─────────────────────────────────────────────────────────
// GET SUPPLIER BY KODE (sesuai Delphi edtSupKodeExit)
// ─────────────────────────────────────────────────────────
const getSupplierByKode = async (kode) => {
  const [[row]] = await db.query(
    `SELECT sup_kode AS Kode, sup_nama AS Nama, sup_alamat AS Alamat, sup_kota AS Kota
     FROM tsupplier WHERE sup_aktif = 'Y' AND sup_kode = ? LIMIT 1`,
    [kode],
  );
  return row || null;
};

// ─────────────────────────────────────────────────────────
// SEARCH GUDANG PRODUKSI (sesuai Delphi F1 edtGdgProduksi)
// Filter: gdgp_jasa <> "" AND NOT LIKE %QC% per cab
// ─────────────────────────────────────────────────────────
const searchGudangProduksi = async (q = "", cab = "") => {
  let query = `SELECT gdgp_kode AS Kode, gdgp_nama AS Nama
               FROM tgudangproduksi
               WHERE gdgp_aktif = 0 AND gdgp_jasa <> ''
                 AND gdgp_nama NOT LIKE '%QC%'`;
  const params = [];
  if (cab) {
    query += ` AND gdgp_cab = ?`;
    params.push(cab);
  }
  if (q) {
    query += ` AND (gdgp_kode LIKE ? OR gdgp_nama LIKE ?)`;
    params.push(`%${q}%`, `%${q}%`);
  }
  query += ` ORDER BY gdgp_nama`;
  const [rows] = await db.query(query, params);
  return rows;
};

// ─────────────────────────────────────────────────────────
// CEK PENDING GUDANG PRODUKSI (sesuai Delphi edtGdgProduksiExit)
// ─────────────────────────────────────────────────────────
const cekPendingGudang = async (nomorSpk, gdgpKode) => {
  const [[row]] = await db.query(
    `SELECT spk_ppotong, spk_pcetak, spk_pbordir, spk_pjahit, spk_pfinishing
     FROM tspk
     WHERE spk_pending = 'PENDING SEBAGIAN' AND spk_accpending = 'N'
       AND spk_cmo <> '' AND spk_aktif = 'Y' AND spk_nomor = ?
     LIMIT 1`,
    [nomorSpk],
  );
  if (!row) return null;

  const pendingMap = {
    GP001: { field: "spk_ppotong", msg: "Cuting" },
    GP015: { field: "spk_ppotong", msg: "Cuting" },
    GP002: { field: "spk_pcetak", msg: "Cetak" },
    GP017: { field: "spk_pcetak", msg: "Cetak" },
    GP014: { field: "spk_pbordir", msg: "Bordir" },
    GP016: { field: "spk_pbordir", msg: "Bordir" },
    GP003: { field: "spk_pjahit", msg: "Jahit" },
    GP018: { field: "spk_pjahit", msg: "Jahit" },
    GP004: { field: "spk_pfinishing", msg: "Finishing" },
    GP019: { field: "spk_pfinishing", msg: "Finishing" },
  };
  const info = pendingMap[gdgpKode];
  if (info && row[info.field] === "Y") {
    return `No.Spk tsb di pending dibagian ${info.msg}.\nHubungi marketing jika akan tetap melanjutkan transaksi.`;
  }
  return null;
};

// ─────────────────────────────────────────────────────────
// GET BY NOMOR (loaddataall)
// ─────────────────────────────────────────────────────────
const getById = async (nomor) => {
  const [[hdr]] = await db.query(
    `SELECT
       h.*,
       DATE_FORMAT(h.pojh_tanggal, '%Y-%m-%d')  AS pojh_tanggal_fmt,
       DATE_FORMAT(h.pojh_dateline,'%Y-%m-%d')  AS pojh_dateline_fmt,
       j.jasa_nama,
       s.sup_nama, s.sup_alamat, s.sup_kota,
       g.gdgp_nama
     FROM tpojasa_hdr h
     LEFT JOIN tjasa           j ON j.jasa_kode  = h.pojh_jasa_kode
     LEFT JOIN tsupplier       s ON s.sup_kode   = h.pojh_sup_kode
     LEFT JOIN tgudangproduksi g ON g.gdgp_kode  = h.pojh_gdgp_kode
     WHERE h.pojh_nomor = ?`,
    [nomor],
  );
  if (!hdr) return null;

  // Load SPK info
  const spkInfo = hdr.pojh_spk_nomor
    ? await getSpkInfo(hdr.pojh_spk_nomor)
    : null;

  // PO spanduk: rincian di tabel samping, bukan tpojasa_dtl
  const spanduk = await getDetailSpanduk(
    nomor,
    hdr.pojh_spk_nomor,
    hdr.pojh_tanggal_fmt,
  );

  // Detail — pisah tab komponen (statuspotong bukan 1) vs bahan (statuspotong=1)
  const [dtl] = spanduk
    ? [[]]
    : await db.query(
        `SELECT d.*, b.bhn_name AS nama, b.bhn_satuan
     FROM tpojasa_dtl d
     LEFT JOIN tbahan b ON b.bhn_kode = d.pojd_bhn_kode
     WHERE d.pojd_pojh_nomor = ?
     ORDER BY d.pojd_statuspotong, d.pojd_bhn_kode`,
        [nomor],
      );

  // Hitung lhkpo untuk setiap baris komponen saat load edit
  const komponen = [];
  const bahan = [];
  for (const r of dtl) {
    const lhkpo = await getLhkPo(
      r.pojd_bhn_kode,
      hdr.pojh_spk_nomor,
      hdr.pojh_gdgp_kode,
      nomor,
    );
    const row = {
      kode: r.pojd_bhn_kode,
      nama: r.nama || r.pojd_nama || "",
      satuan: r.pojd_bhn_satuan || "",
      jumlah: Number(r.pojd_jumlah) || 0,
      harga: Number(r.pojd_harga) || 0,
      gdg_kode: r.pojd_gdg_kode || "",
      sudah_po: lhkpo.sudah_po,
      sudah_lhk: lhkpo.sudah_lhk,
      total_sudah: lhkpo.sudah_po + lhkpo.sudah_lhk,
    };
    if (r.pojd_statuspotong === 1) bahan.push(row);
    else komponen.push(row);
  }

  // Planning tersimpan (pojh_plan_nomor dll)
  const planning = hdr.pojh_plan_nomor
    ? [
        {
          no_planning: hdr.pojh_plan_nomor,
          tanggal: hdr.pojh_plan_tanggal
            ? new Date(hdr.pojh_plan_tanggal).toISOString().substring(0, 10)
            : "",
          jumlah: Number(hdr.pojh_plan_jumlah) || 0,
          status: "",
          ambil: true,
        },
      ]
    : [];

  // PIN5 / tutup buku
  const tutupBukuService = require("../tutupBukuService");
  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const zClose = await tutupBukuService.getManualTutupBuku("PO JASA");
  const tglTrs = new Date(hdr.pojh_tanggal);
  const isClose = zClose ? tglTrs < zClose : tglTrs < zdtClose;

  let pin5Status = "",
    pin5Urut = 0;
  if (isClose) {
    const [pinRows] = await db.query(
      `SELECT pin_acc, pin_dipakai, pin_urut FROM tspk_pin5
       WHERE pin_trs = 'PO JASA' AND pin_nomor = ?
       ORDER BY pin_urut DESC LIMIT 1`,
      [nomor],
    );
    if (!pinRows.length) {
      pin5Status = "MINTA";
    } else {
      const p = pinRows[0];
      pin5Urut = p.pin_urut;
      if (p.pin_acc === "" && p.pin_dipakai === "") pin5Status = "WAIT";
      else if (p.pin_acc === "Y" && p.pin_dipakai === "") pin5Status = "ACC";
      else if (p.pin_acc === "N") pin5Status = "TOLAK";
      else pin5Status = "MINTA";
    }
  }

  return {
    header: {
      ...hdr,
      pojh_tanggal: hdr.pojh_tanggal_fmt,
      pojh_dateline: hdr.pojh_dateline_fmt,
    },
    spkInfo,
    komponen,
    bahan,
    planning,
    spanduk,
    pin5Status,
    pin5Urut,
  };
};

// ─────────────────────────────────────────────────────────
// GENERATE NOMOR — PJG/NNNNN/YYYY per cab
// Sesuai Delphi getmaxnomor
// ─────────────────────────────────────────────────────────
const generateNomor = async (conn, tanggal, cab) => {
  const tahun = new Date(tanggal).getFullYear();
  const prefix = `PJG/`;
  const suffix = `/${tahun}`;

  // Lock table level agar aman dari race condition
  const [[row]] = await conn.query(
    `SELECT IFNULL(MAX(CAST(SUBSTRING(pojh_nomor, 5, 5) AS UNSIGNED)), 0) AS max_val
   FROM tpojasa_hdr
   WHERE pojh_nomor LIKE ?`,
    [`PJG/%/${tahun}`],
  );
  const next = parseInt(row.max_val, 10) + 1;
  return `${prefix}${String(next).padStart(5, "0")}${suffix}`;
};

// ─────────────────────────────────────────────────────────
// SAVE — sesuai Delphi simpandata
// Tab Komponen → pojd_statuspotong = NULL/0
// Tab Bahan    → pojd_statuspotong = 1
// Planning     → ambil row dengan ambil=true
// ─────────────────────────────────────────────────────────
const save = async (data, userKode, isNew) => {
  const spanduk = isNew
    ? data.Cab === CAB_SPANDUK
    : await isSpandukPo(db, data.Nomor);
  if (spanduk) return saveSpanduk(data, userKode, isNew);

  const {
    Tanggal,
    Dateline,
    Cab,
    Keterangan = "",
    Note = "",
    JasaKode,
    SupKode,
    GdgpKode,
    SpkNomor,
    Tarif = 0,
    JumlahPO = 0,
    StatusPPN = 0,
    PPN = 0,
    KomponenRows = [],
    BahanRows = [],
    PlanNomor = "",
    PlanTanggal = null,
    PlanJumlah = 0,
    pin5Status = "",
    pin5Urut = null,
  } = data;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    let nomor = isNew ? await generateNomor(conn, Tanggal, Cab) : data.Nomor;

    if (isNew) {
      const [result] = await conn.query(
        `INSERT IGNORE INTO tpojasa_hdr
       (pojh_nomor, pojh_tanggal, pojh_dateline, pojh_keterangan, pojh_note,
        pojh_sup_kode, pojh_spk_nomor, pojh_status_ppn, pojh_ppn,
        pojh_gdgp_kode, pojh_jumlah, pojh_tarif, pojh_jasa_kode, pojh_cab,
        pojh_plan_nomor, pojh_plan_tanggal, pojh_plan_jumlah,
        date_create, user_create)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(),?)`,
        [
          nomor,
          Tanggal,
          Dateline || Tanggal,
          Keterangan,
          Note,
          SupKode,
          SpkNomor,
          StatusPPN,
          Number(PPN) || 0,
          GdgpKode,
          Number(JumlahPO) || 0,
          Number(Tarif) || 0,
          JasaKode,
          Cab,
          PlanNomor,
          PlanTanggal,
          Number(PlanJumlah) || 0,
          userKode,
        ],
      );

      // Jika nomor duplikat (INSERT IGNORE → affectedRows = 0), retry generate
      if (result.affectedRows === 0) {
        nomor = await generateNomor(conn, Tanggal, Cab);
        await conn.query(
          `INSERT INTO tpojasa_hdr
         (pojh_nomor, pojh_tanggal, pojh_dateline, pojh_keterangan, pojh_note,
          pojh_sup_kode, pojh_spk_nomor, pojh_status_ppn, pojh_ppn,
          pojh_gdgp_kode, pojh_jumlah, pojh_tarif, pojh_jasa_kode, pojh_cab,
          pojh_plan_nomor, pojh_plan_tanggal, pojh_plan_jumlah,
          date_create, user_create)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(),?)`,
          [
            nomor,
            Tanggal,
            Dateline || Tanggal,
            Keterangan,
            Note,
            SupKode,
            SpkNomor,
            StatusPPN,
            Number(PPN) || 0,
            GdgpKode,
            Number(JumlahPO) || 0,
            Number(Tarif) || 0,
            JasaKode,
            Cab,
            PlanNomor,
            PlanTanggal,
            Number(PlanJumlah) || 0,
            userKode,
          ],
        );
      }
    } else {
      await conn.query(
        `UPDATE tpojasa_hdr SET
           pojh_tanggal = ?, pojh_dateline = ?, pojh_keterangan = ?, pojh_note = ?,
           pojh_sup_kode = ?, pojh_spk_nomor = ?, pojh_status_ppn = ?, pojh_ppn = ?,
           pojh_gdgp_kode = ?, pojh_jumlah = ?, pojh_tarif = ?, pojh_jasa_kode = ?,
           pojh_plan_nomor = ?, pojh_plan_tanggal = ?, pojh_plan_jumlah = ?,
           date_modified = NOW(), user_modified = ?
         WHERE pojh_nomor = ?`,
        [
          Tanggal,
          Dateline || Tanggal,
          Keterangan,
          Note,
          SupKode,
          SpkNomor,
          StatusPPN,
          Number(PPN) || 0,
          GdgpKode,
          Number(JumlahPO) || 0,
          Number(Tarif) || 0,
          JasaKode,
          PlanNomor,
          PlanTanggal,
          Number(PlanJumlah) || 0,
          userKode,
          nomor,
        ],
      );
    }

    await conn.query(`DELETE FROM tpojasa_dtl WHERE pojd_pojh_nomor = ?`, [
      nomor,
    ]);

    // Tab Komponen (pojd_statuspotong = NULL)
    for (const r of KomponenRows.filter(
      (r) => r.kode && Number(r.jumlah) > 0,
    )) {
      await conn.query(
        `INSERT INTO tpojasa_dtl
           (pojd_pojh_nomor, pojd_bhn_kode, pojd_bhn_satuan, pojd_jumlah, pojd_gdg_kode)
         VALUES (?,?,?,?,?)`,
        [
          nomor,
          r.kode,
          r.satuan || "",
          Number(r.jumlah) || 0,
          r.gdg_kode || "",
        ],
      );
    }

    // Tab Bahan (pojd_statuspotong = 1)
    for (const r of BahanRows.filter((r) => r.kode && Number(r.jumlah) > 0)) {
      await conn.query(
        `INSERT INTO tpojasa_dtl
           (pojd_pojh_nomor, pojd_bhn_kode, pojd_bhn_satuan,
            pojd_jumlah, pojd_harga, pojd_gdg_kode, pojd_statuspotong)
         VALUES (?,?,?,?,?,?,1)`,
        [
          nomor,
          r.kode,
          r.satuan || "",
          Number(r.jumlah) || 0,
          Number(r.harga) || 0,
          r.gdg_kode || "",
        ],
      );
    }

    // PIN5 ACC → tandai dipakai
    if (pin5Status === "ACC" && pin5Urut) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai = 'Y'
         WHERE pin_trs = 'PO JASA' AND pin_nomor = ? AND pin_urut = ?`,
        [nomor, pin5Urut],
      );
    }

    await conn.commit();
    return nomor;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────────────────
// SPANDUK (P02) — PO Jasa Jahit / Lipat mitra luar (23 Des 2026)
// Header tetap di tpojasa_hdr; rincian upah di tpojasa_spanduk_*.
// pojh_jumlah = total pcs (jahit + lipat), pojh_tarif = total / pcs.
// ─────────────────────────────────────────────────────────
const CAB_SPANDUK = "P02";
const GDGP_SPANDUK = "GP036";
const JASA_SPANDUK = {
  JAHIT: { jasaKode: "J02", kodeDtl: "JASA-JAHIT" },
  LIPAT: { jasaKode: "J03", kodeDtl: "JASA-LIPAT" },
};
const KODE_DTL_LAIN = "JASA-LAIN";
const angka = (v) => Number(v) || 0;
const bulat2 = (v) => Math.round(angka(v) * 100) / 100;
const bulat4 = (v) => Math.round(angka(v) * 10000) / 10000;

const isSpandukPo = async (conn, nomor) => {
  if (!nomor) return false;
  const [[r]] = await conn.query(
    `SELECT COUNT(*) AS n FROM tpojasa_spanduk_hdr WHERE sph_nomor = ?`,
    [nomor],
  );
  return r.n > 0;
};

// Tier terdekat di bawahnya (batas <= nilai) dari set tarif berlaku terbaru <= tanggal.
// persis = true untuk PLONG (cocok persis jumlah plong). null = tidak ada tarif.
const cariTarifSpanduk = async (jenis, nilai, tanggal, persis = false) => {
  const [[r]] = await db.query(
    `SELECT t.tsp_tarif
     FROM tpojasa_spanduk_tarif t
     WHERE t.tsp_jenis = ? AND t.tsp_aktif = 1
       AND t.tsp_batas ${persis ? "=" : "<="} ?
       AND t.tsp_berlaku = (
         SELECT MAX(x.tsp_berlaku) FROM tpojasa_spanduk_tarif x
         WHERE x.tsp_jenis = t.tsp_jenis AND x.tsp_aktif = 1 AND x.tsp_berlaku <= ?)
     ORDER BY t.tsp_batas DESC LIMIT 1`,
    [jenis, nilai, tanggal],
  );
  return r ? angka(r.tsp_tarif) : null;
};

const getTarifSpanduk = async (
  tanggal,
  panjang,
  pjgTambah = 0,
  jmlPlong = 0,
) => ({
  jahit: await cariTarifSpanduk("JAHIT", angka(panjang), tanggal),
  lipat: await cariTarifSpanduk("LIPAT", angka(panjang), tanggal),
  tali: await cariTarifSpanduk("TALI", 0, tanggal),
  listrikJahit: await cariTarifSpanduk("LISTRIK_JAHIT", 0, tanggal),
  listrikLipat: await cariTarifSpanduk("LISTRIK_LIPAT", 0, tanggal),
  jahitTambah:
    angka(pjgTambah) > 0
      ? await cariTarifSpanduk("JAHIT_TAMBAHAN", angka(pjgTambah), tanggal)
      : null,
  plong:
    angka(jmlPlong) > 0
      ? await cariTarifSpanduk("PLONG", angka(jmlPlong), tanggal, true)
      : null,
});

// Info SPK untuk form spanduk: panjang, jumlah, sisa pcs per jasa, dan tarif dasar awal.
const getSpandukSpk = async (
  nomorSpk,
  tanggal = null,
  excludeNomor = "",
  conn = db,
) => {
  const [[spk]] = await conn.query(
    `SELECT spk_nomor, spk_nama, spk_jumlah, spk_panjang, spk_divisi
     FROM tspk WHERE spk_nomor = ? AND spk_aktif = 'Y'`,
    [nomorSpk],
  );
  if (!spk) return null;
  const [pakai] = await conn.query(
    `SELECT j.spj_jasa AS jasa, SUM(j.spj_pcs) AS pcs
     FROM tpojasa_spanduk_jasa j
     INNER JOIN tpojasa_hdr h ON h.pojh_nomor = j.spj_nomor
     WHERE h.pojh_spk_nomor = ? AND j.spj_nomor <> ?
     GROUP BY j.spj_jasa`,
    [nomorSpk, excludeNomor],
  );
  const terpakai = { JAHIT: 0, LIPAT: 0 };
  for (const p of pakai) terpakai[p.jasa] = angka(p.pcs);
  const jumlah = angka(spk.spk_jumlah);
  const panjang = angka(spk.spk_panjang);
  return {
    nomor: spk.spk_nomor,
    nama: spk.spk_nama,
    divisi: spk.spk_divisi,
    jumlah,
    panjang,
    terpakai,
    sisa: {
      JAHIT: Math.max(jumlah - terpakai.JAHIT, 0),
      LIPAT: Math.max(jumlah - terpakai.LIPAT, 0),
    },
    tarif: tanggal ? await getTarifSpanduk(tanggal, panjang) : null,
  };
};

// Pcs yang sudah diterima BPB Jasa, per jasa.
const getTerimaSpanduk = async (conn, nomor) => {
  const [rows] = await conn.query(
    `SELECT t.spt_jasa AS jasa, SUM(t.spt_jumlah) AS terima
     FROM tpojasa_spanduk_terima t
     INNER JOIN tbpj_hdr b ON b.bpj_nomor = t.spt_bpj_nomor
     WHERE b.bpj_po_nomor = ?
     GROUP BY t.spt_jasa`,
    [nomor],
  );
  const out = { JAHIT: 0, LIPAT: 0 };
  for (const r of rows) out[r.jasa] = angka(r.terima);
  return out;
};

// Validasi + hitung ulang di server (nilai dari client tidak dipercaya).
const hitungSpanduk = async (conn, data, nomorLama) => {
  const { SpkNomor, SupKode, JasaRows = [], LainRows = [] } = data;
  if (!SupKode) throw new Error("Supplier wajib diisi.");
  if (!SpkNomor) throw new Error("Nomor SPK wajib diisi.");
  const spk = await getSpandukSpk(SpkNomor, null, nomorLama, conn);
  if (!spk) throw new Error("SPK tidak ditemukan.");
  if (Number(spk.divisi) !== 1)
    throw new Error("SPK harus divisi 1 (Spanduk).");

  const dipakai = new Set();
  const jasa = [];
  for (const r of JasaRows) {
    const kode = String(r.jasa || "").toUpperCase();
    if (!JASA_SPANDUK[kode]) throw new Error(`Jasa "${r.jasa}" tidak dikenal.`);
    const pcs = angka(r.pcs);
    if (pcs <= 0) continue;
    if (dipakai.has(kode))
      throw new Error(`Jasa ${kode} diisi lebih dari satu baris.`);
    dipakai.add(kode);
    if (pcs > spk.sisa[kode])
      throw new Error(
        `Pcs ${kode} (${pcs}) melebihi sisa SPK (${spk.sisa[kode]}).`,
      );

    const row = {
      jasa: kode,
      pcs,
      tarif_dasar: angka(r.tarif_dasar),
      tarif_listrik: angka(r.tarif_listrik),
      pjg_tambah: 0,
      tarif_tambah: 0,
      pcs_tambah: 0,
      pcs_tali: 0,
      tarif_tali: 0,
      jml_plong: 0,
      pcs_plong: 0,
      tarif_plong: 0,
    };
    if (row.tarif_dasar <= 0)
      throw new Error(
        `Tarif dasar ${kode} belum ada untuk panjang SPK ini, isi manual.`,
      );
    if (row.tarif_listrik < 0)
      throw new Error(`Upah listrik ${kode} tidak boleh minus.`);

    let nilai = pcs * (row.tarif_dasar + row.tarif_listrik);
    if (kode === "JAHIT") {
      row.pjg_tambah = angka(r.pjg_tambah);
      row.pcs_tambah = angka(r.pcs_tambah);
      row.tarif_tambah = angka(r.tarif_tambah);
      row.pcs_tali = angka(r.pcs_tali);
      row.tarif_tali = angka(r.tarif_tali);
      if (row.pcs_tambah > pcs)
        throw new Error("Pcs jahit tambahan melebihi pcs jahit.");
      if (row.pcs_tambah > 0 && (row.pjg_tambah <= 0 || row.tarif_tambah <= 0))
        throw new Error(
          "Jahit tambahan: panjang dan tarif tambahan wajib diisi.",
        );
      if (row.pcs_tali > pcs)
        throw new Error("Pcs tambah tali melebihi pcs jahit.");
      if (row.pcs_tali > 0 && row.tarif_tali <= 0)
        throw new Error("Tambah tali: tarif wajib diisi.");
      nilai +=
        row.pcs_tambah * row.tarif_tambah + row.pcs_tali * row.tarif_tali;
    } else {
      row.jml_plong = Math.trunc(angka(r.jml_plong));
      row.pcs_plong = angka(r.pcs_plong);
      row.tarif_plong = angka(r.tarif_plong);
      if (row.pcs_plong > pcs) throw new Error("Pcs plong melebihi pcs lipat.");
      if (row.pcs_plong > 0) {
        if (row.jml_plong < 1 || row.jml_plong > 10)
          throw new Error("Jumlah plong harus 1 sampai 10.");
        if (row.tarif_plong <= 0) throw new Error("Tarif plong wajib diisi.");
      }
      nilai += row.pcs_plong * row.tarif_plong;
    }
    row.nilai = bulat2(nilai);
    jasa.push(row);
  }
  if (!jasa.length)
    throw new Error("Isi minimal satu jasa (jahit atau lipat) dengan pcs > 0.");

  const lain = [];
  for (const r of LainRows) {
    const nama = String(r.nama || "").trim();
    const jumlah = angka(r.jumlah);
    const nominal = angka(r.nominal);
    if (!nama && nominal === 0) continue;
    if (!nama) throw new Error("Nama biaya lain-lain wajib diisi.");
    if (jumlah <= 0)
      throw new Error(`Jumlah biaya "${nama}" harus lebih dari 0.`);
    if (nominal < 0)
      throw new Error(`Nominal biaya "${nama}" tidak boleh minus.`);
    lain.push({ nourut: lain.length + 1, nama, jumlah, nominal });
  }

  const totalJasa = bulat2(jasa.reduce((s, j) => s + j.nilai, 0));
  const totalLain = bulat2(lain.reduce((s, l) => s + l.jumlah * l.nominal, 0));
  const total = bulat2(totalJasa + totalLain);
  const pcsTotal = jasa.reduce((s, j) => s + j.pcs, 0);
  return {
    spk,
    jasa,
    lain,
    totalJasa,
    totalLain,
    total,
    pcsTotal,
    tarifRata: bulat4(total / pcsTotal),
  };
};

const saveSpanduk = async (data, userKode, isNew) => {
  const {
    Tanggal,
    Dateline,
    Keterangan = "",
    Note = "",
    SupKode,
    SpkNomor,
    StatusPPN = 0,
    PPN = 0,
    pin5Status = "",
    pin5Urut = null,
  } = data;
  if (!Tanggal) throw new Error("Tanggal wajib diisi.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const lama = isNew ? "" : data.Nomor;
    const h = await hitungSpanduk(conn, data, lama);

    // Edit: pcs tidak boleh di bawah yang sudah diterima BPB; terima dipertahankan.
    let terima = { JAHIT: 0, LIPAT: 0 };
    if (!isNew) {
      terima = await getTerimaSpanduk(conn, lama);
      for (const kode of Object.keys(terima)) {
        const pcsBaru = h.jasa.find((j) => j.jasa === kode)?.pcs || 0;
        if (pcsBaru < terima[kode])
          throw new Error(
            `Pcs ${kode} (${pcsBaru}) tidak boleh kurang dari yang sudah diterima (${terima[kode]}).`,
          );
      }
    }

    const jasaKodeHdr = h.jasa.some((j) => j.jasa === "JAHIT")
      ? JASA_SPANDUK.JAHIT.jasaKode
      : JASA_SPANDUK.LIPAT.jasaKode;

    let nomor = lama;
    if (isNew) {
      for (let i = 0; i < 3; i++) {
        nomor = await generateNomor(conn, Tanggal, CAB_SPANDUK);
        try {
          await conn.query(
            `INSERT INTO tpojasa_hdr
               (pojh_nomor, pojh_tanggal, pojh_dateline, pojh_keterangan, pojh_note,
                pojh_sup_kode, pojh_spk_nomor, pojh_status_ppn, pojh_ppn,
                pojh_gdgp_kode, pojh_jumlah, pojh_tarif, pojh_jasa_kode, pojh_cab,
                date_create, user_create)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(),?)`,
            [
              nomor,
              Tanggal,
              Dateline || Tanggal,
              Keterangan,
              Note,
              SupKode,
              SpkNomor,
              StatusPPN,
              angka(PPN),
              GDGP_SPANDUK,
              h.pcsTotal,
              h.tarifRata,
              jasaKodeHdr,
              CAB_SPANDUK,
              userKode,
            ],
          );
          break;
        } catch (e) {
          if (e.code !== "ER_DUP_ENTRY" || i === 2) throw e;
        }
      }
    } else {
      await conn.query(
        `UPDATE tpojasa_hdr SET
           pojh_tanggal = ?, pojh_dateline = ?, pojh_keterangan = ?, pojh_note = ?,
           pojh_sup_kode = ?, pojh_spk_nomor = ?, pojh_status_ppn = ?, pojh_ppn = ?,
           pojh_gdgp_kode = ?, pojh_jumlah = ?, pojh_tarif = ?, pojh_jasa_kode = ?,
           date_modified = NOW(), user_modified = ?
         WHERE pojh_nomor = ?`,
        [
          Tanggal,
          Dateline || Tanggal,
          Keterangan,
          Note,
          SupKode,
          SpkNomor,
          StatusPPN,
          angka(PPN),
          GDGP_SPANDUK,
          h.pcsTotal,
          h.tarifRata,
          jasaKodeHdr,
          userKode,
          nomor,
        ],
      );
    }

    // Tabel samping
    await conn.query(`DELETE FROM tpojasa_spanduk_hdr WHERE sph_nomor = ?`, [
      nomor,
    ]);
    await conn.query(`DELETE FROM tpojasa_spanduk_jasa WHERE spj_nomor = ?`, [
      nomor,
    ]);
    await conn.query(`DELETE FROM tpojasa_spanduk_lain WHERE spl_nomor = ?`, [
      nomor,
    ]);
    await conn.query(
      `INSERT INTO tpojasa_spanduk_hdr
         (sph_nomor, sph_spk_panjang, sph_total_jasa, sph_total_lain, sph_total)
       VALUES (?,?,?,?,?)`,
      [nomor, h.spk.panjang, h.totalJasa, h.totalLain, h.total],
    );
    for (const j of h.jasa) {
      await conn.query(
        `INSERT INTO tpojasa_spanduk_jasa
           (spj_nomor, spj_jasa, spj_pcs, spj_tarif_dasar, spj_pjg_tambah, spj_tarif_tambah,
            spj_pcs_tambah, spj_pcs_tali, spj_tarif_tali, spj_jml_plong, spj_pcs_plong,
            spj_tarif_plong, spj_tarif_listrik, spj_nilai)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          nomor,
          j.jasa,
          j.pcs,
          j.tarif_dasar,
          j.pjg_tambah,
          j.tarif_tambah,
          j.pcs_tambah,
          j.pcs_tali,
          j.tarif_tali,
          j.jml_plong,
          j.pcs_plong,
          j.tarif_plong,
          j.tarif_listrik,
          j.nilai,
        ],
      );
    }
    for (const l of h.lain) {
      await conn.query(
        `INSERT INTO tpojasa_spanduk_lain (spl_nomor, spl_nourut, spl_nama, spl_jumlah, spl_nominal)
         VALUES (?,?,?,?,?)`,
        [nomor, l.nourut, l.nama, l.jumlah, l.nominal],
      );
    }

    // tpojasa_dtl: satu baris per jasa (harga rata-rata) + satu baris biaya lain-lain,
    // supaya Voucher PJG dan Daftar Hutang yang menjumlah pojd_harga x pojd_jumlah tetap sama
    // dengan total PO.
    await conn.query(`DELETE FROM tpojasa_dtl WHERE pojd_pojh_nomor = ?`, [
      nomor,
    ]);
    for (const j of h.jasa) {
      await conn.query(
        `INSERT INTO tpojasa_dtl
           (pojd_pojh_nomor, pojd_bhn_kode, pojd_bhn_satuan, pojd_jumlah,
            pojd_jumlah_terima, pojd_harga, pojd_gdg_kode, pojd_status)
         VALUES (?,?,?,?,?,?,?,?)`,
        [
          nomor,
          JASA_SPANDUK[j.jasa].kodeDtl,
          "PCS",
          j.pcs,
          terima[j.jasa],
          bulat4(j.nilai / j.pcs),
          GDGP_SPANDUK,
          terima[j.jasa] >= j.pcs ? 1 : 0,
        ],
      );
    }
    if (h.totalLain > 0) {
      await conn.query(
        `INSERT INTO tpojasa_dtl
           (pojd_pojh_nomor, pojd_bhn_kode, pojd_bhn_satuan, pojd_jumlah,
            pojd_jumlah_terima, pojd_harga, pojd_gdg_kode, pojd_status)
         VALUES (?,?,?,?,?,?,?,?)`,
        [nomor, KODE_DTL_LAIN, "LS", 1, 1, h.totalLain, GDGP_SPANDUK, 1],
      );
    }

    if (pin5Status === "ACC" && pin5Urut) {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai = 'Y'
         WHERE pin_trs = 'PO JASA' AND pin_nomor = ? AND pin_urut = ?`,
        [nomor, pin5Urut],
      );
    }

    await conn.commit();
    return nomor;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// Rincian PO spanduk untuk form edit. null bila PO bukan PO spanduk.
const getDetailSpanduk = async (nomor, spkNomor, tanggal) => {
  const [[h]] = await db.query(
    `SELECT * FROM tpojasa_spanduk_hdr WHERE sph_nomor = ?`,
    [nomor],
  );
  if (!h) return null;
  const [jasa] = await db.query(
    `SELECT * FROM tpojasa_spanduk_jasa WHERE spj_nomor = ? ORDER BY spj_jasa`,
    [nomor],
  );
  const [lain] = await db.query(
    `SELECT spl_nourut, spl_nama, spl_jumlah, spl_nominal
     FROM tpojasa_spanduk_lain WHERE spl_nomor = ? ORDER BY spl_nourut`,
    [nomor],
  );
  return {
    ringkasan: h,
    jasa,
    lain,
    terima: await getTerimaSpanduk(db, nomor),
    spk: await getSpandukSpk(spkNomor, tanggal, nomor),
  };
};

module.exports = {
  getSpkInfo,
  getJasaList,
  getPlanningPpic,
  getLhkPo,
  loadKodeBahan,
  searchBahan,
  getSetFromMutasi,
  searchSupplier,
  getSupplierByKode,
  searchGudangProduksi,
  cekPendingGudang,
  getById,
  generateNomor,
  save,
  getSpandukSpk,
  getTarifSpanduk,
  getDetailSpanduk,
};
