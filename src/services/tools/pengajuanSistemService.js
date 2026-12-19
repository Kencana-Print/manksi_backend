const pool = require("../../config/database");

// Sesuaikan dengan hasil SELECT DISTINCT user_bagian FROM tuser WHERE user_aktif = 0
const BAGIAN_AUDIT = ["AUDIT"];
const BAGIAN_EDP = ["EDP", "IT"];
const ADMIN_KODES = ["ADMIN", "DEVELOPER"];

const JENIS_LIST = ["KOMPLAIN", "UPDATE"];
const STATUS_LIST = [
  "DRAFT",
  "DIAJUKAN",
  "DITINDAKLANJUTI",
  "PROGRESS",
  "SELESAI",
  "BATAL",
  "DITOLAK",
];
const TAHAP_EDP_LIST = ["ANALISIS", "PENGERJAAN", "TESTING", "DEPLOY"];

const STATUS_ACTIVE_QUEUE = new Set([
  "DIAJUKAN",
  "DITINDAKLANJUTI",
  "PROGRESS",
  "ANTREAN_EDP",
]);
const FINAL_STATUSES = new Set(["SELESAI", "DITOLAK", "BATAL"]);

const createHttpError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const normUpper = (v) =>
  String(v || "")
    .trim()
    .toUpperCase();
const isValidDate = (v) =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

// Hitung status rollup header dari array status item (dipakai ulang nanti saat aksi simpan/update)
const hitungStatusHeader = (statusItems = []) => {
  if (!statusItems.length) return "DRAFT";
  const uniq = new Set(statusItems);
  if (uniq.size === 1) return statusItems[0];
  if (uniq.has("PROGRESS")) return "PROGRESS";
  if (uniq.has("DITINDAKLANJUTI")) return "DITINDAKLANJUTI";
  if (uniq.has("DIAJUKAN")) return "DIAJUKAN";
  if (uniq.has("DRAFT")) return "DRAFT";
  if (uniq.has("SELESAI")) return "SELESAI";
  if (uniq.has("DITOLAK")) return "DITOLAK";
  return "BATAL";
};

const buatCountsKosong = () => {
  const counts = { SEMUA: 0 };
  for (const s of STATUS_LIST) counts[s] = 0;
  counts.ANTREAN_EDP = 0;
  return counts;
};

// Baca identitas terbaru langsung dari tuser (mencegah nama/bagian JWT usang atau kosong)
const getActor = async (jwtUser) => {
  const kode = String(jwtUser?.kode || "").trim();
  if (!kode) {
    throw createHttpError(401, "Identitas user login tidak valid.");
  }

  const [rows] = await pool.query(
    `SELECT user_kode, user_nama, user_bagian, user_cab
     FROM tuser
     WHERE user_kode = ?
     LIMIT 1`,
    [kode],
  );

  const row = rows[0] || {};
  const userKode = String(row.user_kode || kode).trim();
  const userNama = String(row.user_nama || jwtUser?.nama || userKode).trim();
  const userBagian = String(row.user_bagian ?? jwtUser?.bagian ?? "").trim();
  const userCabang = String(row.user_cab ?? jwtUser?.cabang ?? "").trim();

  const kodeUpper = normUpper(userKode);
  const bagianUpper = normUpper(userBagian);

  const isAdmin = ADMIN_KODES.includes(kodeUpper);
  const isAudit = BAGIAN_AUDIT.includes(bagianUpper);
  const isEdp = BAGIAN_EDP.includes(bagianUpper);

  let role = "PENGAJU";
  let defaultStatus = "SEMUA";
  if (isAdmin) {
    role = "ADMIN";
    defaultStatus = "SEMUA";
  } else if (isAudit) {
    role = "AUDIT";
    defaultStatus = "DIAJUKAN";
  } else if (isEdp) {
    role = "EDP";
    defaultStatus = "ANTREAN_EDP";
  }

  return {
    kode: userKode,
    nama: userNama,
    bagian: userBagian,
    cabang: userCabang,
    bagianUpper,
    isAdmin,
    isAudit,
    isEdp,
    role,
    defaultStatus,
  };
};

// Guard visibilitas per item detail (aman bila user_bagian kosong)
const buildVisibilityCondition = (actor, hAlias = "h", dAlias = "d") => {
  if (actor.isAdmin) {
    return { sql: "1 = 1", params: [] };
  }

  const ownOrSameBagian = `(${hAlias}.pjs_user_kode = ? OR (? <> '' AND UPPER(TRIM(${hAlias}.pjs_bagian)) = ?))`;
  const ownParams = [actor.kode, actor.bagianUpper, actor.bagianUpper];

  if (actor.isAudit) {
    return {
      sql: `(${dAlias}.pjsd_status_item <> 'DRAFT' OR ${ownOrSameBagian})`,
      params: ownParams,
    };
  }

  if (actor.isEdp) {
    return {
      sql: `(${dAlias}.pjsd_status_item IN ('DITINDAKLANJUTI', 'PROGRESS', 'SELESAI') OR ${ownOrSameBagian})`,
      params: ownParams,
    };
  }

  return {
    sql: ownOrSameBagian,
    params: ownParams,
  };
};

// Susun filter WHERE untuk browse, counter tab, dan export (1 sumber kebenaran)
const buildBrowseFilters = (query, actor) => {
  const vis = buildVisibilityCondition(actor, "h", "d");
  const baseConds = [`(${vis.sql})`];
  const baseParams = [...vis.params];

  const startDate = String(query.startDate || "").trim();
  const endDate = String(query.endDate || "").trim();
  if (isValidDate(startDate) && isValidDate(endDate)) {
    baseConds.push("h.pjs_tanggal BETWEEN ? AND ?");
    baseParams.push(startDate, endDate);
  } else if (isValidDate(startDate)) {
    baseConds.push("h.pjs_tanggal >= ?");
    baseParams.push(startDate);
  } else if (isValidDate(endDate)) {
    baseConds.push("h.pjs_tanggal <= ?");
    baseParams.push(endDate);
  }

  const jenis = normUpper(query.jenis);
  if (JENIS_LIST.includes(jenis)) {
    baseConds.push("h.pjs_jenis = ?");
    baseParams.push(jenis);
  }

  const keparahan = normUpper(query.keparahan);
  if (KEPARAHAN_LIST.includes(keparahan)) {
    baseConds.push(
      "COALESCE(d.pjsd_keparahan_final, d.pjsd_keparahan_user) = ?",
    );
    baseParams.push(keparahan);
  }

  // Filter dropdown bagian hanya berlaku untuk AUDIT, EDP, atau ADMIN
  const bagianFilter = normUpper(query.bagian);
  if (
    (actor.isAdmin || actor.isAudit || actor.isEdp) &&
    bagianFilter &&
    bagianFilter !== "SEMUA"
  ) {
    baseConds.push("UPPER(TRIM(h.pjs_bagian)) = ?");
    baseParams.push(bagianFilter);
  }

  const search = String(query.search || "").trim();
  if (search) {
    const like = `%${search}%`;
    baseConds.push(`(
      h.pjs_nomor LIKE ?
      OR h.pjs_user_nama LIKE ?
      OR h.pjs_bagian LIKE ?
      OR h.pjs_keterangan LIKE ?
      OR d.pjsd_judul LIKE ?
      OR d.pjsd_modul LIKE ?
      OR d.pjsd_isi LIKE ?
      OR d.pjsd_no_ref_transaksi LIKE ?
      OR d.pjsd_pic_edp_nama LIKE ?
    )`);
    baseParams.push(like, like, like, like, like, like, like, like, like);
  }

  const statusRaw = normUpper(query.status || "SEMUA");
  const status =
    STATUS_LIST.includes(statusRaw) || statusRaw === "ANTREAN_EDP"
      ? statusRaw
      : "SEMUA";

  const fullConds = [...baseConds];
  const fullParams = [...baseParams];
  if (status === "ANTREAN_EDP") {
    fullConds.push("d.pjsd_status_item IN ('DITINDAKLANJUTI', 'PROGRESS')");
  } else if (status !== "SEMUA") {
    fullConds.push("d.pjsd_status_item = ?");
    fullParams.push(status);
  }

  return {
    vis,
    status,
    baseWhereSql: baseConds.join(" AND "),
    baseParams,
    fullWhereSql: fullConds.join(" AND "),
    fullParams,
  };
};

// Hitung selisih hari (umur tiket) tanpa nilai negatif
const hitungUmurHari = (tglMulai, tglAkhir = null) => {
  if (!tglMulai) return 0;
  const mulai = new Date(tglMulai);
  const akhir = tglAkhir ? new Date(tglAkhir) : new Date();
  mulai.setHours(0, 0, 0, 0);
  akhir.setHours(0, 0, 0, 0);
  const diff = Math.floor((akhir.getTime() - mulai.getTime()) / 86400000);
  return Math.max(0, diff);
};

// ── 1) Metadata konteks role & opsi filter ────────────────────────────────
const getMeta = async (jwtUser) => {
  const actor = await getActor(jwtUser);

  let bagianOptions = [];
  if (actor.isAdmin || actor.isAudit || actor.isEdp) {
    const [[userBagianRows], [hdrBagianRows]] = await Promise.all([
      pool.query(
        `SELECT DISTINCT TRIM(user_bagian) AS bagian
         FROM tuser
         WHERE user_aktif = 0 AND TRIM(user_bagian) <> ''`,
      ),
      pool.query(
        `SELECT DISTINCT TRIM(pjs_bagian) AS bagian
         FROM tpengajuan_sistem_hdr
         WHERE TRIM(pjs_bagian) <> ''`,
      ),
    ]);

    const set = new Set();
    for (const r of [...userBagianRows, ...hdrBagianRows]) {
      if (r.bagian) set.add(r.bagian);
    }
    bagianOptions = [...set].sort((a, b) => a.localeCompare(b));
  } else if (actor.bagian) {
    bagianOptions = [actor.bagian];
  }

  return {
    user: {
      kode: actor.kode,
      nama: actor.nama,
      bagian: actor.bagian,
      cabang: actor.cabang,
      role: actor.role,
      isAdmin: actor.isAdmin,
      isAudit: actor.isAudit,
      isEdp: actor.isEdp,
    },
    defaultStatus: actor.defaultStatus,
    countBasis: "ITEM",
    bagianOptions,
    enums: {
      jenis: JENIS_LIST,
      status: STATUS_LIST,
      tahapEdp: TAHAP_EDP_LIST,
    },
  };
};

// ── 2) Browse header-detail expandable (BaseBrowse) ───────────────────────
const getBrowseList = async (query, jwtUser) => {
  const actor = await getActor(jwtUser);
  const f = buildBrowseFilters(query, actor);

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const itemsPerPage = Math.min(
    100,
    Math.max(1, parseInt(query.itemsPerPage, 10) || 25),
  );
  const offset = (page - 1) * itemsPerPage;

  // Sorting aman via allowlist
  const sortOrder = normUpper(query.sortOrder) === "ASC" ? "ASC" : "DESC";
  const sortMap = {
    Nomor: `h.pjs_nomor ${sortOrder}`,
    Tanggal: `h.pjs_tanggal ${sortOrder}, h.pjs_nomor ${sortOrder}`,
    Jenis: `h.pjs_jenis ${sortOrder}, h.pjs_nomor DESC`,
    Bagian: `h.pjs_bagian ${sortOrder}, h.pjs_nomor DESC`,
    UserNama: `h.pjs_user_nama ${sortOrder}, h.pjs_nomor DESC`,
  };

  let orderBySql = sortMap[query.sortBy];
  if (!orderBySql) {
    if (STATUS_ACTIVE_QUEUE.has(f.status)) {
      // Tab aktif: paling lama masuk lebih dulu (FIFO)
      orderBySql = "tgl_antre ASC, h.pjs_nomor ASC";
    } else {
      orderBySql = "h.pjs_tanggal DESC, h.pjs_nomor DESC";
    }
  }

  // Jalankan counter item per status & total dokumen paralel
  const [[countRows], [[totalRow]], [pageNomorsRows]] = await Promise.all([
    pool.query(
      `SELECT d.pjsd_status_item AS status, COUNT(*) AS jml
       FROM tpengajuan_sistem_hdr h
       JOIN tpengajuan_sistem_dtl d ON d.pjsd_nomor = h.pjs_nomor
       WHERE ${f.baseWhereSql}
       GROUP BY d.pjsd_status_item`,
      f.baseParams,
    ),
    pool.query(
      `SELECT COUNT(DISTINCT h.pjs_nomor) AS total
       FROM tpengajuan_sistem_hdr h
       JOIN tpengajuan_sistem_dtl d ON d.pjsd_nomor = h.pjs_nomor
       WHERE ${f.fullWhereSql}`,
      f.fullParams,
    ),
    pool.query(
      `SELECT
         h.pjs_nomor,
         COALESCE(h.date_submit, h.date_create) AS tgl_antre
       FROM tpengajuan_sistem_hdr h
       JOIN tpengajuan_sistem_dtl d ON d.pjsd_nomor = h.pjs_nomor
       WHERE ${f.fullWhereSql}
       GROUP BY h.pjs_nomor, h.pjs_tanggal, h.pjs_jenis, h.pjs_bagian, h.pjs_user_nama, h.date_submit, h.date_create
       ORDER BY ${orderBySql}
       LIMIT ? OFFSET ?`,
      [...f.fullParams, itemsPerPage, offset],
    ),
  ]);

  const counts = buatCountsKosong();
  for (const r of countRows) {
    const jml = Number(r.jml || 0);
    if (counts[r.status] !== undefined) counts[r.status] = jml;
    counts.SEMUA += jml;
  }

  counts.ANTREAN_EDP = (counts.DITINDAKLANJUTI || 0) + (counts.PROGRESS || 0);

  const total = Number(totalRow?.total || 0);
  const nomors = pageNomorsRows.map((r) => r.pjs_nomor);

  if (nomors.length === 0) {
    return {
      items: [],
      total,
      page,
      itemsPerPage,
      counts,
      countBasis: "ITEM",
      role: actor.role,
    };
  }

  // Ambil header + SELURUH item visible + jumlah lampiran per item (tidak terdistorsi filter tab status)
  const [[hdrRows], [dtlRows], [lampRows]] = await Promise.all([
    pool.query(
      `SELECT
         pjs_nomor, pjs_tanggal, pjs_jenis, pjs_status,
         pjs_user_kode, pjs_user_nama, pjs_bagian, pjs_cabang,
         pjs_keterangan, pjs_ref_nomor, date_create, date_submit
       FROM tpengajuan_sistem_hdr h
       WHERE h.pjs_nomor IN (?)`,
      [nomors],
    ),
    pool.query(
      `SELECT
         d.pjsd_id, d.pjsd_nomor, d.pjsd_urut, d.pjsd_judul, d.pjsd_modul,
         d.pjsd_isi, d.pjsd_no_ref_transaksi, d.pjsd_harapan_manfaat,
         d.pjsd_waktu_kejadian, d.pjsd_target_tgl,
         d.pjsd_status_item,
         d.pjsd_alasan_batal, d.pjsd_user_batal, d.pjsd_tgl_batal,
         d.pjsd_catatan_audit, d.pjsd_alasan_tolak, d.pjsd_user_audit, d.pjsd_tgl_audit,
         d.pjsd_pic_edp, d.pjsd_pic_edp_nama, d.pjsd_progress_pct,
         d.pjsd_tahap_edp, d.pjsd_catatan_edp, d.pjsd_estimasi_selesai,
         d.pjsd_tgl_mulai, d.pjsd_tgl_selesai
       FROM tpengajuan_sistem_hdr h
       JOIN tpengajuan_sistem_dtl d ON d.pjsd_nomor = h.pjs_nomor
       WHERE d.pjsd_nomor IN (?) AND (${f.vis.sql})
       ORDER BY d.pjsd_nomor ASC, d.pjsd_urut ASC`,
      [nomors, ...f.vis.params],
    ),
    pool.query(
      `SELECT pjsl_dtl_id, pjsl_tipe, COUNT(*) AS jml
       FROM tpengajuan_sistem_lampiran
       WHERE pjsl_nomor IN (?)
       GROUP BY pjsl_dtl_id, pjsl_tipe`,
      [nomors],
    ),
  ]);

  const lampPengajuMap = new Map();
  const lampEdpMap = new Map();
  for (const r of lampRows) {
    const id = Number(r.pjsl_dtl_id);
    if (r.pjsl_tipe === "BUKTI_EDP") {
      lampEdpMap.set(id, Number(r.jml || 0));
    } else {
      lampPengajuMap.set(id, Number(r.jml || 0));
    }
  }

  const dtlByNomor = new Map();
  for (const r of dtlRows) {
    const dtlId = Number(r.pjsd_id);
    const jmlLampPengaju = lampPengajuMap.get(dtlId) || 0;
    const jmlLampEdp = lampEdpMap.get(dtlId) || 0;
    const item = {
      Id: dtlId,
      Nomor: r.pjsd_nomor,
      Urut: Number(r.pjsd_urut),
      Judul: r.pjsd_judul,
      Modul: r.pjsd_modul,
      Isi: r.pjsd_isi,
      NoRefTransaksi: r.pjsd_no_ref_transaksi,
      HarapanManfaat: r.pjsd_harapan_manfaat,
      WaktuKejadian: r.pjsd_waktu_kejadian,
      TargetTgl: r.pjsd_target_tgl,
      StatusItem: r.pjsd_status_item,
      SesuaiStatusTab:
        f.status === "SEMUA" ||
        (f.status === "ANTREAN_EDP"
          ? r.pjsd_status_item === "DITINDAKLANJUTI" ||
            r.pjsd_status_item === "PROGRESS"
          : r.pjsd_status_item === f.status),
      AlasanBatal: r.pjsd_alasan_batal,
      UserBatal: r.pjsd_user_batal,
      TglBatal: r.pjsd_tgl_batal,
      CatatanAudit: r.pjsd_catatan_audit,
      AlasanTolak: r.pjsd_alasan_tolak,
      UserAudit: r.pjsd_user_audit,
      TglAudit: r.pjsd_tgl_audit,
      PicEdp: r.pjsd_pic_edp,
      PicEdpNama: r.pjsd_pic_edp_nama,
      ProgressPct: Number(r.pjsd_progress_pct || 0),
      TahapEdp: r.pjsd_tahap_edp,
      CatatanEdp: r.pjsd_catatan_edp,
      EstimasiSelesai: r.pjsd_estimasi_selesai,
      TglMulai: r.pjsd_tgl_mulai,
      TglSelesai: r.pjsd_tgl_selesai,
      JmlLampiranPengaju: jmlLampPengaju,
      JmlLampiranEdp: jmlLampEdp,
      JmlLampiran: jmlLampPengaju + jmlLampEdp,
    };

    if (!dtlByNomor.has(r.pjsd_nomor)) dtlByNomor.set(r.pjsd_nomor, []);
    dtlByNomor.get(r.pjsd_nomor).push(item);
  }

  const hdrMap = new Map(hdrRows.map((h) => [h.pjs_nomor, h]));
  const items = nomors
    .map((nomor) => {
      const h = hdrMap.get(nomor);
      if (!h) return null;

      const dtlList = dtlByNomor.get(nomor) || [];
      const statusCounts = {
        DRAFT: 0,
        DIAJUKAN: 0,
        DITINDAKLANJUTI: 0,
        PROGRESS: 0,
        SELESAI: 0,
        BATAL: 0,
        DITOLAK: 0,
      };

      let jmlLampiran = 0;
      let sumProgress = 0;
      let cntProgress = 0;
      let maxFinalDate = null;
      const picSet = new Set();

      for (const it of dtlList) {
        statusCounts[it.StatusItem] = (statusCounts[it.StatusItem] || 0) + 1;
        jmlLampiran += it.JmlLampiran;

        if (it.StatusItem !== "DITOLAK" && it.StatusItem !== "BATAL") {
          sumProgress += it.ProgressPct;
          cntProgress += 1;
        }
        if (it.PicEdpNama || it.PicEdp) {
          picSet.add(it.PicEdpNama || it.PicEdp);
        }

        const tglFinalItem =
          it.TglSelesai ||
          it.TglBatal ||
          (it.StatusItem === "DITOLAK" ? it.TglAudit : null);
        if (
          tglFinalItem &&
          (!maxFinalDate || new Date(tglFinalItem) > new Date(maxFinalDate))
        ) {
          maxFinalDate = tglFinalItem;
        }
      }

      const semuaFinal =
        dtlList.length > 0 &&
        dtlList.every((it) => FINAL_STATUSES.has(it.StatusItem));
      const tglMulaiUmur = h.date_submit || h.pjs_tanggal;

      return {
        Nomor: h.pjs_nomor,
        Tanggal: h.pjs_tanggal,
        Jenis: h.pjs_jenis,
        Status: hitungStatusHeader(dtlList.map((it) => it.StatusItem)),
        StatusHeaderDb: h.pjs_status,
        UserKode: h.pjs_user_kode,
        UserNama: h.pjs_user_nama,
        Bagian: h.pjs_bagian,
        Cabang: h.pjs_cabang,
        Keterangan: h.pjs_keterangan,
        RefNomor: h.pjs_ref_nomor,
        DateCreate: h.date_create,
        DateSubmit: h.date_submit,
        RingkasanJudul: dtlList[0]?.Judul || "",
        JmlItem: dtlList.length,
        JmlDraft: statusCounts.DRAFT,
        JmlDiajukan: statusCounts.DIAJUKAN,
        JmlDitindaklanjuti: statusCounts.DITINDAKLANJUTI,
        JmlProgress: statusCounts.PROGRESS,
        JmlSelesai: statusCounts.SELESAI,
        JmlBatal: statusCounts.BATAL,
        JmlDitolak: statusCounts.DITOLAK,
        JmlLampiran: jmlLampiran,
        AvgProgressPct:
          cntProgress > 0 ? Math.round(sumProgress / cntProgress) : 0,
        PicEdpList: [...picSet].join(", "),
        UmurHari: hitungUmurHari(
          tglMulaiUmur,
          semuaFinal ? maxFinalDate : null,
        ),
        Items: dtlList,
      };
    })
    .filter(Boolean);

  return {
    items,
    total,
    page,
    itemsPerPage,
    counts,
    countBasis: "ITEM",
    role: actor.role,
  };
};

// ── 3) Detail lengkap 1 nomor (header + detail + lampiran + log) ──────────
const getDetail = async (nomor, jwtUser) => {
  const actor = await getActor(jwtUser);
  const vis = buildVisibilityCondition(actor, "h", "d");

  const [hdrRows] = await pool.query(
    `SELECT * FROM tpengajuan_sistem_hdr WHERE pjs_nomor = ? LIMIT 1`,
    [nomor],
  );
  if (hdrRows.length === 0) {
    throw createHttpError(404, `Pengajuan ${nomor} tidak ditemukan.`);
  }
  const h = hdrRows[0];

  const isOwner = h.pjs_user_kode === actor.kode;
  const isSameBagian =
    actor.bagianUpper !== "" && normUpper(h.pjs_bagian) === actor.bagianUpper;

  const [dtlRows] = await pool.query(
    `SELECT d.*
     FROM tpengajuan_sistem_hdr h
     JOIN tpengajuan_sistem_dtl d ON d.pjsd_nomor = h.pjs_nomor
     WHERE d.pjsd_nomor = ? AND (${vis.sql})
     ORDER BY d.pjsd_urut ASC`,
    [nomor, ...vis.params],
  );

  // Tolak akses jika bukan admin, bukan pemilik/rekan satu bagian, dan tidak punya item yang boleh dilihat
  if (!actor.isAdmin && !isOwner && !isSameBagian && dtlRows.length === 0) {
    throw createHttpError(
      403,
      "Anda tidak memiliki akses untuk melihat pengajuan ini.",
    );
  }

  const dtlIds = dtlRows.map((d) => Number(d.pjsd_id));
  const [lampRows, logRows] = await Promise.all([
    dtlIds.length > 0
      ? pool
          .query(
            `SELECT pjsl_id, pjsl_nomor, pjsl_dtl_id, pjsl_tipe,
                  pjsl_nama_asli, pjsl_path, pjsl_mime, pjsl_size_byte,
                  user_upload, date_upload
           FROM tpengajuan_sistem_lampiran
           WHERE pjsl_nomor = ? AND pjsl_dtl_id IN (?)
           ORDER BY pjsl_id ASC`,
            [nomor, dtlIds],
          )
          .then(([rows]) => rows)
      : Promise.resolve([]),
    pool
      .query(
        `SELECT log_id, log_nomor, log_dtl_id, log_aksi,
                log_status_dari, log_status_ke, log_catatan,
                log_user_kode, log_user_nama, log_created_at
         FROM tpengajuan_sistem_log
         WHERE log_nomor = ?
         ORDER BY log_created_at ASC, log_id ASC`,
        [nomor],
      )
      .then(([rows]) => rows),
  ]);

  const lampByDtl = new Map();
  for (const l of lampRows) {
    const key = Number(l.pjsl_dtl_id);
    if (!lampByDtl.has(key)) lampByDtl.set(key, []);
    lampByDtl.get(key).push({
      Id: Number(l.pjsl_id),
      DtlId: key,
      Tipe: l.pjsl_tipe,
      NamaAsli: l.pjsl_nama_asli,
      Path: l.pjsl_path,
      Mime: l.pjsl_mime,
      SizeByte: Number(l.pjsl_size_byte),
      UserUpload: l.user_upload,
      DateUpload: l.date_upload,
    });
  }

  const visibleDtlSet = new Set(dtlIds);
  const logs = logRows
    .filter(
      (lg) =>
        lg.log_dtl_id === null || visibleDtlSet.has(Number(lg.log_dtl_id)),
    )
    .map((lg) => ({
      Id: Number(lg.log_id),
      Nomor: lg.log_nomor,
      DtlId: lg.log_dtl_id === null ? null : Number(lg.log_dtl_id),
      Aksi: lg.log_aksi,
      StatusDari: lg.log_status_dari,
      StatusKe: lg.log_status_ke,
      Catatan: lg.log_catatan,
      UserKode: lg.log_user_kode,
      UserNama: lg.log_user_nama,
      CreatedAt: lg.log_created_at,
    }));

  const items = dtlRows.map((r) => {
    const id = Number(r.pjsd_id);
    return {
      Id: id,
      Nomor: r.pjsd_nomor,
      Urut: Number(r.pjsd_urut),
      Judul: r.pjsd_judul,
      Modul: r.pjsd_modul,
      Isi: r.pjsd_isi,
      NoRefTransaksi: r.pjsd_no_ref_transaksi,
      HarapanManfaat: r.pjsd_harapan_manfaat,
      WaktuKejadian: r.pjsd_waktu_kejadian,
      TargetTgl: r.pjsd_target_tgl,
      StatusItem: r.pjsd_status_item,
      AlasanBatal: r.pjsd_alasan_batal,
      UserBatal: r.pjsd_user_batal,
      TglBatal: r.pjsd_tgl_batal,
      CatatanAudit: r.pjsd_catatan_audit,
      AlasanTolak: r.pjsd_alasan_tolak,
      UserAudit: r.pjsd_user_audit,
      TglAudit: r.pjsd_tgl_audit,
      PicEdp: r.pjsd_pic_edp,
      PicEdpNama: r.pjsd_pic_edp_nama,
      ProgressPct: Number(r.pjsd_progress_pct || 0),
      TahapEdp: r.pjsd_tahap_edp,
      CatatanEdp: r.pjsd_catatan_edp,
      EstimasiSelesai: r.pjsd_estimasi_selesai,
      TglMulai: r.pjsd_tgl_mulai,
      TglSelesai: r.pjsd_tgl_selesai,
      Lampiran: lampByDtl.get(id) || [],
    };
  });

  return {
    header: {
      Nomor: h.pjs_nomor,
      Tanggal: h.pjs_tanggal,
      Jenis: h.pjs_jenis,
      Status: hitungStatusHeader(items.map((it) => it.StatusItem)),
      StatusHeaderDb: h.pjs_status,
      UserKode: h.pjs_user_kode,
      UserNama: h.pjs_user_nama,
      Bagian: h.pjs_bagian,
      Cabang: h.pjs_cabang,
      Keterangan: h.pjs_keterangan,
      RefNomor: h.pjs_ref_nomor,
      DateCreate: h.date_create,
      DateSubmit: h.date_submit,
    },
    items,
    logs,
  };
};

// ── 4) Export Excel flat per item detail (tanpa pagination) ───────────────
const getExportDetail = async (query, jwtUser) => {
  const actor = await getActor(jwtUser);
  const f = buildBrowseFilters(query, actor);

  const [rows] = await pool.query(
    `SELECT
       h.pjs_nomor AS Nomor,
       h.pjs_tanggal AS Tanggal,
       h.pjs_jenis AS Jenis,
       h.pjs_user_kode AS UserKode,
       h.pjs_user_nama AS UserNama,
       h.pjs_bagian AS Bagian,
       h.pjs_cabang AS Cabang,
       h.pjs_keterangan AS KeteranganHeader,
       h.date_submit AS DateSubmit,
       d.pjsd_urut AS Urut,
       d.pjsd_judul AS Judul,
       d.pjsd_modul AS Modul,
       d.pjsd_isi AS Isi,
       d.pjsd_no_ref_transaksi AS NoRefTransaksi,
       d.pjsd_harapan_manfaat AS HarapanManfaat,
       d.pjsd_waktu_kejadian AS WaktuKejadian,
       d.pjsd_target_tgl AS TargetTgl,
       d.pjsd_status_item AS StatusItem,
       d.pjsd_catatan_audit AS CatatanAudit,
       d.pjsd_alasan_tolak AS AlasanTolak,
       d.pjsd_user_audit AS UserAudit,
       d.pjsd_tgl_audit AS TglAudit,
       d.pjsd_alasan_batal AS AlasanBatal,
       d.pjsd_user_batal AS UserBatal,
       d.pjsd_tgl_batal AS TglBatal,
       d.pjsd_pic_edp_nama AS PicEdpNama,
       d.pjsd_progress_pct AS ProgressPct,
       d.pjsd_tahap_edp AS TahapEdp,
       d.pjsd_catatan_edp AS CatatanEdp,
       d.pjsd_estimasi_selesai AS EstimasiSelesai,
       d.pjsd_tgl_mulai AS TglMulai,
       d.pjsd_tgl_selesai AS TglSelesai,
       (SELECT COUNT(*) FROM tpengajuan_sistem_lampiran l WHERE l.pjsl_dtl_id = d.pjsd_id) AS JmlLampiran
     FROM tpengajuan_sistem_hdr h
     JOIN tpengajuan_sistem_dtl d ON d.pjsd_nomor = h.pjs_nomor
     WHERE ${f.fullWhereSql}
     ORDER BY h.pjs_tanggal DESC, h.pjs_nomor DESC, d.pjsd_urut ASC`,
    f.fullParams,
  );

  return rows;
};

module.exports = {
  BAGIAN_AUDIT,
  BAGIAN_EDP,
  JENIS_LIST,
  STATUS_LIST,
  TAHAP_EDP_LIST,
  hitungStatusHeader,
  getActor,
  getMeta,
  getBrowseList,
  getDetail,
  getExportDetail,
};
