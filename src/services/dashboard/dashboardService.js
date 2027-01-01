const { AsyncLocalStorage } = require("node:async_hooks");
const db = require("../../config/database");
const outstandingPoMitraService = require("../laporan/gudang-garmen/outstandingPoMitraService");
const standartBabaranVsRealisasiService = require("../laporan/gudang-garmen/standartBabaranVsRealisasiService");
const stokAccVsMkaService = require("../laporan/gudang-garmen/stokAccVsMkaService");
const stokBarangJadiService = require("../laporan/gudang-garmen/stokBarangJadiService");
const mutasiStokBarangJadiService = require("../laporan/gudang-garmen/mutasiStokBarangJadiService");
const targetVsAchievementService = require("../laporan/marketing/targetVsAchievementService");
const rekapPenawaranService = require("../laporan/marketing/rekapPenawaranService");
const rekapMapService = require("../laporan/marketing/rekapMapService");
const proyeksiVsRealisasiService = require("../laporan/marketing/proyeksiVsRealisasiService");
const proyeksiBulananService = require("../laporan/marketing/proyeksiBulananService");
const { isSetelahCutoff } = require("../postingGuardService");
const { BATAS_PLAFON_DIREKTUR } = require("../master/customerService");
const { getSewingReferensi } = require("../ppic/planningSpkFormService");

// ══════════════════════════════════════════════
// CACHE: stale-while-revalidate + pembaruan diam-diam
// ══════════════════════════════════════════════
const _cache = new Map();
const CACHE_TTL = 3 * 60 * 1000; // dianggap segar
const STALE_GRACE = 10 * 60 * 1000; // lewat TTL: data lama dipakai sambil diperbarui
const ACTIVE_WINDOW = 45 * 60 * 1000; // diperbarui otomatis jika ada yang membuka dalam rentang ini
const IDLE_EVICT = 30 * 60 * 60 * 1000; // dibuang jika tidak dibuka 30 jam
const WARM_HOURS = { start: 6, end: 20 }; // jam server; di luar ini tidak diperbarui
const MAX_ENTRIES = 600;

const logSlow = (label, t0) => {
  const ms = Date.now() - t0;
  if (ms > 500) console.warn(`[SLOW] ${label}: ${ms} ms`);
};

// ── Mode request: ?fresh=1 / header X-Fresh melewati simpanan ──
const _reqCtx = new AsyncLocalStorage();
const runWithCacheMode = (fresh, fn) => _reqCtx.run({ fresh }, fn);
const isFreshReq = () => _reqCtx.getStore()?.fresh === true;

const FRESH_MIN_AGE = 5 * 1000; // klik Refresh beruntun tidak menghitung ulang dua kali
const ADAPTIVE_FACTOR = 40; // TTL minimal = lama hitung × 40
const ADAPTIVE_MAX = 15 * 60 * 1000;
const effTtl = (e) =>
  Math.min(Math.max(e.ttl, (e.dur || 0) * ADAPTIVE_FACTOR), ADAPTIVE_MAX);

const refreshEntry = (key, e) => {
  if (e.refreshing) return e.refreshing;
  const t0 = Date.now();
  e.refreshing = Promise.resolve()
    .then(() => e.loader())
    .then((value) => {
      if (_cache.get(key) === e) {
        e.value = value;
        e.born = Date.now();
        e.dur = e.born - t0;
      }
      logSlow(`${e.label} (bg)`, t0);
    })
    .catch((err) => {
      console.error(`[CACHE] gagal memperbarui ${e.label}: ${err.message}`);
    })
    .finally(() => {
      e.refreshing = null;
    });
  return e.refreshing;
};

const startEntry = (key, ttlMs, loader, label, prev) => {
  const t0 = Date.now();
  const entry = {
    ttl: ttlMs,
    loader,
    label,
    last: t0,
    born: 0,
    dur: 0,
    value: undefined,
    pending: null,
    refreshing: null,
  };
  entry.pending = Promise.resolve()
    .then(() => loader())
    .then((value) => {
      entry.value = value;
      entry.born = Date.now();
      entry.dur = entry.born - t0;
      entry.pending = null;
      logSlow(label, t0);
      return value;
    })
    .catch((err) => {
      if (_cache.get(key) === entry) {
        if (prev)
          _cache.set(key, prev); // refresh gagal: pertahankan data lama
        else _cache.delete(key);
      }
      throw err;
    });
  _cache.set(key, entry);
  return entry.pending;
};

const memo = (key, ttlMs, loader, label = key, force = isFreshReq()) => {
  const now = Date.now();
  const e = _cache.get(key);

  // Refresh hanya melewati simpanan jika data bukan baru saja dihitung / sedang dihitung
  const bypass =
    force && !(e && (e.pending || (e.born && now - e.born < FRESH_MIN_AGE)));

  if (e && !bypass) {
    e.last = now;
    e.loader = loader;
    e.ttl = ttlMs;
    if (e.pending) return e.pending;
    const age = now - e.born;
    const ttl = effTtl(e);
    if (age < ttl) return Promise.resolve(e.value);
    if (age < ttl + STALE_GRACE) {
      refreshEntry(key, e); // diam-diam, user tidak menunggu
      return Promise.resolve(e.value);
    }
    _cache.delete(key); // terlalu basi: hitung ulang
  }

  return startEntry(key, ttlMs, loader, label, bypass ? e : undefined);
};
const memoSwr = memo; // semua pemanggil lama otomatis ikut pola baru

const sweepCache = () => {
  const now = Date.now();
  for (const [k, e] of _cache) {
    if (!e.pending && now - e.last > IDLE_EVICT) _cache.delete(k);
  }
  if (_cache.size > MAX_ENTRIES) {
    const lebih = _cache.size - MAX_ENTRIES;
    [..._cache]
      .filter(([, e]) => !e.pending)
      .sort((a, b) => a[1].last - b[1].last)
      .slice(0, lebih)
      .forEach(([k]) => _cache.delete(k));
  }
};

let _warming = false;
let _morningDay = "";
const warmTick = async () => {
  if (_warming) return;
  const d = new Date();
  const h = d.getHours();
  if (h < WARM_HOURS.start || h >= WARM_HOURS.end) return;

  const dayKey = d.toDateString();
  const morning = h === WARM_HOURS.start && _morningDay !== dayKey;
  if (morning) _morningDay = dayKey;

  _warming = true;
  try {
    sweepCache();
    for (const [key, e] of [..._cache]) {
      if (e.pending || e.refreshing || !e.born) continue;
      const now = Date.now();
      if (!morning && now - e.last > ACTIVE_WINDOW) continue; // tak ada yang membuka
      if (now - e.born < effTtl(e) * 0.7) continue; // masih segar
      await refreshEntry(key, e); // berurutan, satu per satu
    }
  } finally {
    _warming = false;
  }
};
setInterval(warmTick, 30 * 1000).unref();

const clearCache = (prefix = "") => {
  for (const k of [..._cache.keys()])
    if (k.startsWith(prefix)) _cache.delete(k);
};
const cacheStats = () =>
  [..._cache].map(([key, e]) => ({
    key,
    umurDetik: e.born ? Math.round((Date.now() - e.born) / 1000) : null,
    idleDetik: Math.round((Date.now() - e.last) / 1000),
    sedangDiperbarui: !!(e.pending || e.refreshing),
  }));

const RANGE_DAYS = 90;

// ── Helper: apakah user ini "super viewer" (lihat semua) ──
// Harus sama dengan isSuperViewer di DashboardView.vue
const SUPER_VIEWER_BAGIAN = ["EDP", "DIREKSI", "OWNER", "IT", "AUDIT"];
const isSuperViewer = (user) =>
  SUPER_VIEWER_BAGIAN.includes((user.bagian || "").toUpperCase().trim());

// Bagian yang boleh membuka tab Gudang Garmen dan Gudang Bahan.
// Harus sama dengan showPoBpb dan showGudangBahan di DashboardView.vue
const GUDANG_BAGIAN = ["PEMBELIAN", "GUDANG", "PPIC", "FINANCE"];
const isGudangBahanViewer = (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  return GUDANG_BAGIAN.includes(bagian) || isOpsViewer(user);
};

// PO Bahan mendekati komitmen kirim: tim Gudang/Pembelian/PPIC + FINANCE dan super viewer.
const isPembelianViewer = (user) =>
  isGudangBahanViewer(user) ||
  ["FINANCE", "EDP", "IT", "DIREKSI", "AUDIT"].includes(
    (user.bagian || "").toUpperCase().trim(),
  );

// Outstanding Beli bisa dilihat semua user login. Data otomatis dibatasi ke cabang
// user lewat resolveCabangBeli. Input (catatan, estimasi, status, progress) tetap
// dijaga canEditCatatanBeli dan canKelolaStatusBeli.
const isOutstandingBeliViewer = (user) => !!user;

// ──────────────────────────────────────────────
// 1. SPK Urgent (sudah ada di login, tapi bisa di-refresh)
// ──────────────────────────────────────────────
const getSpkUrgent = async (user) => {
  const isMarketing = (user.bagian || "").toUpperCase() === "MARKETING";
  const super_ = isSuperViewer(user);

  let sql = `
    SELECT
      s.spk_nomor    AS Spk,
      s.spk_nama     AS Nama,
      c.Cus_nama     AS Customer,
      DATE_FORMAT(s.spk_tanggal,  '%d-%m-%Y') AS Tanggal,
      DATE_FORMAT(s.spk_dateline, '%d-%m-%Y') AS Dateline,
      s.spk_jumlah       AS QtyOrder,
      s.spk_jumlah_jadi  AS QtyJadi,
      s.spk_divisi   AS Divisi,
      s.spk_cab      AS Cab,
      s.spk_workshop AS Workshop,
      DATEDIFF(s.spk_dateline, CURDATE()) AS SisaHari
    FROM tspk s
    LEFT JOIN tcustomer c ON c.Cus_kode = s.spk_cus_kode
    WHERE s.spk_aktif = 'Y'
      AND s.spk_close = 0
      AND s.spk_cus_kode IN (
            SELECT cus_kode FROM tcustomer WHERE cus_keramat = 'Y'
          )
      AND s.spk_tanggal >= '2024-01-01'
      AND DATEDIFF(s.spk_dateline, CURDATE()) <= 3
  `;

  // Non-super & non-marketing: filter per divisi
  if (!super_ && !isMarketing && user.divisi) {
    sql += ` AND s.spk_divisi = ${db.escape(String(user.divisi))}`;
  }

  sql += ` ORDER BY s.spk_dateline ASC`;

  const [rows] = await db.query(sql);
  return rows;
};

const KODE_INDUK_KAS = "A-111101";
const KODE_LACI_FINANCE = "A-111118";

// EDP boleh melihat semua untuk kartu ini (isSuperViewer global tidak diubah).
const isKasSuper = (user) =>
  isSuperViewer(user) || (user.bagian || "").toUpperCase() === "EDP";

// EDP boleh melihat dashboard operasional (gudang / barang jadi), bukan kas
const isOpsViewer = (user) =>
  isSuperViewer(user) || (user.bagian || "").toUpperCase() === "EDP";

const bulat2 = (n) => Math.round(n * 100) / 100;

// Harus sama dengan filter duplikat jurnal otomatis kasbon di bukuBesarService.getBukuBesar,
// supaya saldo dashboard = saldo Buku Besar. Alias wajib: a = tjurnal, b = tjurnalitem.
const SQL_BUKAN_DUPLIKAT_OTOMATIS = `
  NOT (
    IFNULL(a.jur_otomatis, 0) = 1
    AND EXISTS (
      SELECT 1
      FROM finance.tkasbon k
      INNER JOIN finance.tjurnal t2
        ON t2.jur_otomatis = 1
       AND MID(t2.jur_no, 3, 18) = k.bon_nomor
      INNER JOIN finance.tjurnalitem i2
        ON i2.jurd_jur_no = t2.jur_no
       AND i2.jurd_nourut = 0
      WHERE k.bon_jur_no = MID(a.jur_no, 3, 18)
        AND i2.jurd_rek_kode = b.jurd_rek_kode
        AND i2.jurd_debet = b.jurd_debet
        AND i2.jurd_kredit = b.jurd_kredit
    )
  )`;

// Saldo induk + semua laci. Tidak bergantung user → aman di-cache bersama.
const getSaldoLaciPusat = () =>
  memo(
    "saldo-laci-pusat",
    CACHE_TTL,
    async () => {
      const [akun] = await db.query(
        `SELECT r.rek_kode AS Kode, r.rek_nama AS Nama, r.rek_pemilik AS Pemilik,
                u.user_nama AS PemilikNama
         FROM finance.trekening r
         LEFT JOIN tuser u ON u.user_kode = r.rek_pemilik
         WHERE r.rek_kode = ? OR r.rek_parent = ?
         ORDER BY r.rek_kode`,
        [KODE_INDUK_KAS, KODE_INDUK_KAS],
      );
      if (!akun.length) return [];
      const [saldoRows] = await db.query(
        `SELECT b.jurd_rek_kode AS Kode,
                IFNULL(SUM(b.jurd_debet - b.jurd_kredit), 0) AS Saldo
         FROM finance.tjurnalitem b
         JOIN finance.tjurnal a ON a.jur_no = b.jurd_jur_no
         WHERE (b.jurd_nourut = 0 OR a.jur_tipetransaksi = 'JUR')
           AND b.jurd_rek_kode IN (?)
           AND a.jur_tanggal <= CURDATE()
           AND ${SQL_BUKAN_DUPLIKAT_OTOMATIS}
         GROUP BY b.jurd_rek_kode`,
        [akun.map((a) => a.Kode)],
      );
      const saldoMap = new Map(
        saldoRows.map((r) => [r.Kode, Number(r.Saldo) || 0]),
      );
      return akun.map((a) => ({ ...a, Saldo: saldoMap.get(a.Kode) || 0 }));
    },
    "saldoLaciPusat",
  );

// Cabang selain pusat: perilaku lama (semua rekening bernama KAS), di-cache per cabang.
const getSaldoKasCabang = (cabang) =>
  memo(
    `saldo-kas-cabang|${cabang}`,
    CACHE_TTL,
    async () => {
      const [rekRows] = await db.query(
        `SELECT rek_kode, rek_nama
         FROM finance.trekening
         WHERE rek_isaktif = 0
           AND rek_cabang = ?
           AND rek_nama LIKE '%KAS%'
         ORDER BY rek_kode`,
        [cabang],
      );
      if (!rekRows.length) {
        return { Cabang: cabang, Saldo: 0, JumlahRekening: 0, Rekening: [] };
      }
      const rekKodes = rekRows.map((r) => r.rek_kode);
      const [[row]] = await db.query(
        `SELECT IFNULL(SUM(b.jurd_debet - b.jurd_kredit), 0) AS Saldo
         FROM finance.tjurnalitem b
         LEFT JOIN finance.tjurnal a ON a.jur_no = b.jurd_jur_no
         WHERE (b.jurd_nourut = 0 OR a.jur_tipetransaksi = 'JUR')
           AND b.jurd_rek_kode IN (?)
           AND a.jur_tanggal <= CURDATE()
           AND ${SQL_BUKAN_DUPLIKAT_OTOMATIS}`,
        [rekKodes],
      );
      return {
        Cabang: cabang,
        Saldo: Number(row.Saldo) || 0,
        JumlahRekening: rekKodes.length,
        Rekening: rekRows,
      };
    },
    "saldoKasCabang",
  );

const getSaldoKas = async (user) => {
  const bagian = (user?.bagian || "").toUpperCase();
  const allowed = ["FINANCE", "PEMBELIAN"];
  if (!allowed.includes(bagian) && !isKasSuper(user)) return null;

  let cabang = user?.cabang;
  if (!cabang || cabang === "HO-") cabang = "P01";
  if (cabang !== "P01") return getSaldoKasCabang(cabang);

  const semua = await getSaldoLaciPusat();
  const induk = semua.find((r) => r.Kode === KODE_INDUK_KAS);
  const anak = semua.filter((r) => r.Kode !== KODE_INDUK_KAS);

  // Opsi A: Finance dan super user (DIREKSI/AUDIT/EDP) melihat semua.
  // Pembelian hanya lacinya sendiri, mulai tanggal cut-off. Sebelum cut-off
  // belum ada pemisahan, jadi mereka melihat total seperti sebelumnya.
  const lihatSemua =
    isKasSuper(user) || bagian === "FINANCE" || !isSetelahCutoff(new Date());

  if (!lihatSemua) {
    const kodeUser = (user.kode || "").toUpperCase();
    const milik = anak.filter(
      (r) => (r.Pemilik || "").toUpperCase() === kodeUser,
    );
    if (!milik.length) {
      return {
        Cabang: "P01",
        Mode: "LACI_SENDIRI",
        Tampil: false,
        Saldo: 0,
        JumlahRekening: 0,
      };
    }
    return {
      Cabang: "P01",
      Mode: "LACI_SENDIRI",
      Tampil: true,
      Label: "Kas Operasional Pusat · laci saya",
      Saldo: bulat2(milik.reduce((s, r) => s + r.Saldo, 0)),
      JumlahRekening: milik.length,
    };
  }

  const finance = anak
    .filter((r) => r.Kode === KODE_LACI_FINANCE)
    .reduce((s, r) => s + r.Saldo, 0);
  const purchasing = anak
    .filter((r) => r.Kode !== KODE_LACI_FINANCE)
    .reduce((s, r) => s + r.Saldo, 0);
  const belumDialokasi = induk ? induk.Saldo : 0;

  return {
    Cabang: "P01",
    Mode: "PUSAT",
    Tampil: true,
    Label: "Kas Operasional Pusat",
    Saldo: bulat2(finance + purchasing + belumDialokasi),
    JumlahRekening: semua.length,
    Finance: bulat2(finance),
    Purchasing: bulat2(purchasing),
    BelumDialokasi: bulat2(belumDialokasi),
  };
};

// Kasbon per laci: belum selesai, dan transfer yang belum dikonfirmasi penerima.
// "Belum dikonfirmasi" dihitung tanpa melihat bon_selesai (kasbon yang diselesaikan
// Finance atas nama orang lain tetap belum dikonfirmasi), sama dengan kolom Terima
// di tab riwayat Uang Muka.
const getKasbonLaciPusat = (kodes) =>
  memo(
    "kasbon-laci-pusat",
    CACHE_TTL,
    async () => {
      if (!kodes.length) return [];
      const [rows] = await db.query(
        `SELECT bon_rek_kode AS Kode,
                SUM(bon_selesai = 0) AS JmlBelumSelesai,
                IFNULL(SUM(IF(bon_selesai = 0, bon_nominal, 0)), 0) AS NominalBelumSelesai,
                SUM(IFNULL(bon_transfer_jur_no, '') <> '' AND bon_konfirmasi_tgl IS NULL) AS JmlBelumKonfirmasi,
                IFNULL(SUM(IF(IFNULL(bon_transfer_jur_no, '') <> '' AND bon_konfirmasi_tgl IS NULL, bon_nominal, 0)), 0) AS NominalBelumKonfirmasi
         FROM finance.tkasbon
         WHERE bon_rek_kode IN (?)
         GROUP BY bon_rek_kode`,
        [kodes],
      );
      return rows;
    },
    "kasbonLaciPusat",
  );

// Rincian per laci untuk tab Finance. Hanya FINANCE dan super user.
const getSaldoLaci = async (user) => {
  const bagian = (user?.bagian || "").toUpperCase();
  if (bagian !== "FINANCE" && !isKasSuper(user)) return null;

  const semua = await getSaldoLaciPusat();
  const induk = semua.find((r) => r.Kode === KODE_INDUK_KAS);
  const anak = semua.filter((r) => r.Kode !== KODE_INDUK_KAS);
  const kasbon = await getKasbonLaciPusat(anak.map((r) => r.Kode));
  const kasbonMap = new Map(kasbon.map((k) => [k.Kode, k]));

  const Laci = anak.map((r) => {
    const k = kasbonMap.get(r.Kode) || {};
    return {
      Kode: r.Kode,
      Nama: r.Nama,
      Pemilik: r.Pemilik || "",
      PemilikNama: r.PemilikNama || null,
      Kelompok: r.Kode === KODE_LACI_FINANCE ? "FINANCE" : "PURCHASING",
      Saldo: r.Saldo,
      JmlBelumSelesai: Number(k.JmlBelumSelesai) || 0,
      NominalBelumSelesai: Number(k.NominalBelumSelesai) || 0,
      JmlBelumKonfirmasi: Number(k.JmlBelumKonfirmasi) || 0,
      NominalBelumKonfirmasi: Number(k.NominalBelumKonfirmasi) || 0,
    };
  });
  const belumDialokasi = induk ? induk.Saldo : 0;

  return {
    Laci,
    BelumDialokasi: bulat2(belumDialokasi),
    TotalSaldo: bulat2(Laci.reduce((s, l) => s + l.Saldo, 0) + belumDialokasi),
  };
};

// ──────────────────────────────────────────────
// 2. Ringkasan Penawaran vs SPK (bulan berjalan)
// ──────────────────────────────────────────────
const getPenawaranSummary = async (user) => {
  const super_ = isSuperViewer(user);
  let whereExtra = "";
  if (!super_ && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }
  // Penawaran yang TIDAK PUNYA baris Open sama sekali (semua baris
  // Batal, semua Close, atau campuran Batal+Close) → dianggap sudah
  // selesai/tuntas, dikecualikan dari hitungan.
  const SELESAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status NOT IN ('BATAL', 'CLOSE') THEN 1 ELSE 0 END) = 0
  `;
  const sql = `
    SELECT
      COUNT(DISTINCT h.pen_nomor) AS TotalPenawaran,
      COUNT(DISTINCT CASE WHEN so.pen_nomor IS NOT NULL 
                          THEN h.pen_nomor END) AS SudahSpk,
      COUNT(DISTINCT CASE WHEN so.pen_nomor IS NULL 
                          THEN h.pen_nomor END) AS BelumSpk
    FROM tpenawaran_hdr h
    LEFT JOIN (
      SELECT spk_pen_nomor AS pen_nomor FROM tspk
      WHERE spk_aktif = 'Y' AND spk_pen_nomor IS NOT NULL AND spk_pen_nomor <> ''
      UNION
      SELECT so_pen_nomor AS pen_nomor FROM tsalesorder
      WHERE so_aktif = 'Y' AND so_pen_nomor IS NOT NULL AND so_pen_nomor <> ''
    ) so ON so.pen_nomor = h.pen_nomor
    LEFT JOIN (${SELESAI_SUBQUERY}) sel ON sel.pen_nomor = h.pen_nomor
    WHERE sel.pen_nomor IS NULL
      AND h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 365 DAY)
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
  `;
  const [rows] = await db.query(sql);
  return rows[0];
};
// ──────────────────────────────────────────────
// 3. List Penawaran belum ada SPK
// ──────────────────────────────────────────────
const getPenawaranBelumSpk = async (user, limit = 20, offset = 0) => {
  const super_ = isSuperViewer(user);
  let whereExtra = "";
  if (!super_ && user.divisi)
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  const SELESAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status NOT IN ('BATAL', 'CLOSE') THEN 1 ELSE 0 END) = 0
  `;
  const sql = `
    SELECT
        h.pen_nomor         AS Nomor,
        h.pen_tanggal       AS Tanggal,
        c.cus_nama          AS NamaCustomer,
        h.pen_keterangan    AS Keterangan,
        v.Divisi            AS Divisi,
        DATEDIFF(CURDATE(), h.pen_tanggal) AS UmurHari
    FROM tpenawaran_hdr h
    INNER JOIN tcustomer c ON h.pen_cus_kode = c.cus_kode
    LEFT  JOIN tdivisi v   ON v.kode = h.pen_divisi
    LEFT  JOIN (
      SELECT spk_pen_nomor AS pen_nomor FROM tspk
      WHERE spk_aktif = 'Y' AND spk_pen_nomor IS NOT NULL AND spk_pen_nomor <> ''
      UNION
      SELECT so_pen_nomor AS pen_nomor FROM tsalesorder
      WHERE so_aktif = 'Y' AND so_pen_nomor IS NOT NULL AND so_pen_nomor <> ''
    ) so ON so.pen_nomor = h.pen_nomor
    LEFT JOIN (${SELESAI_SUBQUERY}) sel ON sel.pen_nomor = h.pen_nomor
    WHERE so.pen_nomor IS NULL
      AND sel.pen_nomor IS NULL
      AND h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 365 DAY)
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
    ORDER BY h.pen_tanggal ASC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ──────────────────────────────────────────────
// 4. Ringkasan SPK aktif (per status produksi)
//    Berguna untuk semua bagian produksi
// ──────────────────────────────────────────────
const getSpkSummary = async (user) => {
  const super_ = isSuperViewer(user);

  let whereExtra = "";
  if (!super_ && user.divisi) {
    whereExtra = `AND spk_divisi = ${db.escape(String(user.divisi))}`;
  }

  const sql = `
    SELECT
      COUNT(*)                                                        AS TotalAktif,
      SUM(CASE WHEN DATEDIFF(spk_dateline, CURDATE()) < 0  THEN 1 ELSE 0 END) AS Terlambat,
      SUM(CASE WHEN DATEDIFF(spk_dateline, CURDATE()) = 0  THEN 1 ELSE 0 END) AS DeadlineHariIni,
      SUM(CASE WHEN DATEDIFF(spk_dateline, CURDATE()) BETWEEN 1 AND 3
                                                               THEN 1 ELSE 0 END) AS SegeredDeadline,
      SUM(CASE WHEN spk_jumlah_jadi >= spk_jumlah          THEN 1 ELSE 0 END) AS Selesai
    FROM tspk
    WHERE spk_aktif = 'Y'
      AND spk_close = 0
      AND spk_tanggal >= '2024-01-01'
      ${whereExtra}
  `;

  const [rows] = await db.query(sql);
  return rows[0];
};

// ──────────────────────────────────────────────
// Ringkasan SO (Sales Order) — alur baru Marketing/MO, TERPISAH dari
// SPK (murni ranah produksi). Relasi 1:1 via so_spk_ref (index sudah
// ada: idx_so_spk_ref) — LEFT JOIN langsung ke tspk, bukan EXISTS/scan.
// ──────────────────────────────────────────────
const getSoSummary = async (user) => {
  const super_ = isSuperViewer(user);
  let whereExtra = "";
  if (!super_ && user.divisi) {
    whereExtra = `AND so.so_divisi = ${db.escape(String(user.divisi))}`;
  }
  const sql = `
    SELECT
      COUNT(*) AS TotalAktif,
      SUM(CASE WHEN so.so_spk_ref IS NULL OR so.so_spk_ref = ''
            THEN 1 ELSE 0 END) AS BelumSpk,
      SUM(CASE WHEN (so.so_jumlah - so.so_jumlah_kirim) > 0
            THEN 1 ELSE 0 END) AS BelumKirim,
      SUM(CASE WHEN so.so_spk_ref IS NOT NULL AND so.so_spk_ref <> ''
            AND IFNULL(s.spk_jumlah_jadi, 0) < so.so_jumlah
            THEN 1 ELSE 0 END) AS BelumJadi
    FROM tsalesorder so
    LEFT JOIN tspk s ON s.spk_nomor = CONVERT(so.so_spk_ref USING latin1) AND s.spk_aktif = 'Y'
    WHERE so.so_aktif = 'Y'
      AND so.so_close = 0
      AND so.so_tanggal >= '2024-01-01'
      ${whereExtra}
  `;
  const [rows] = await db.query(sql);
  return rows[0];
};

// ── SO Aktif — Trend Delta (minggu ini vs minggu lalu) ──
// Hitung SO baru terbit (so_tanggal) minggu ini vs minggu lalu.
// "Minggu ini" = 7 hari terakhir termasuk hari ini, "minggu lalu" =
// 7 hari sebelum itu.
const getSoAktifTrend = async (user) => {
  const super_ = isSuperViewer(user);
  let whereExtra = "";
  if (!super_ && user.divisi) {
    whereExtra = `AND so.so_divisi = ${db.escape(String(user.divisi))}`;
  }

  const sql = `
    SELECT
      SUM(CASE WHEN so.so_tanggal >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
            THEN 1 ELSE 0 END) AS MingguIni,
      SUM(CASE WHEN so.so_tanggal >= DATE_SUB(CURDATE(), INTERVAL 13 DAY)
            AND so.so_tanggal < DATE_SUB(CURDATE(), INTERVAL 6 DAY)
            THEN 1 ELSE 0 END) AS MingguLalu
    FROM tsalesorder so
    WHERE so.so_aktif = 'Y'
      AND so.so_tanggal >= DATE_SUB(CURDATE(), INTERVAL 13 DAY)
      ${whereExtra}
  `;
  const [rows] = await db.query(sql);
  const r = rows[0] || {};
  const mingguIni = Number(r.MingguIni) || 0;
  const mingguLalu = Number(r.MingguLalu) || 0;

  let delta = null; // null = tidak terbandingkan (minggu lalu 0)
  if (mingguLalu > 0) {
    delta = Math.round(((mingguIni - mingguLalu) / mingguLalu) * 10000) / 100;
  } else if (mingguIni === 0) {
    delta = 0;
  }

  return { mingguIni, mingguLalu, delta };
};

// ── PO Bahan dengan sisa MKB (seminggu terakhir) ──
const getPoBahanSisa = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  // Hanya untuk bagian yang relevan
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const sql = `
    SELECT 
      COUNT(DISTINCT h.po_Nomor) AS TotalPO,
      SUM(
        CASE WHEN (
          SELECT MAX(
            d.pod_Jumlah 
            - IFNULL((SELECT SUM(mkbd_jumlah_PO) FROM tmkb_dtl WHERE mkbd_mkb_nomor = d.pod_mkb_nomor AND mkbd_bhn_kode = d.pod_bhn_kode), 0)
            - IFNULL((
                SELECT SUM(p.mkbd_jumlah_PO) 
                FROM tmkb_dtl2 o 
                JOIN tmkb_dtl p ON p.mkbd_mkb_nomor = o.mkbd2_mkb_nomor AND p.mkbd_nourut = o.mkbd2_nourut 
                WHERE o.mkbd2_po_nomor = d.pod_po_nomor AND o.mkbd2_pourut = d.pod_nourut
              ), 0)
          )
          FROM tpo_dtl d
          WHERE d.pod_po_nomor = h.po_Nomor
        ) > 0 THEN 1 ELSE 0 END
      ) AS PoAdaSisa
    FROM tpo_hdr h
    WHERE h.po_jenis <> 1
      AND h.po_Tanggal >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)
      AND h.po_Tanggal <= CURDATE()
  `;

  const [rows] = await db.query(sql);
  return rows[0];
};

// ── PO Bahan vs BPB summary (bulan berjalan) ──
const getPoBahanVsBpbSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const sql = `
    SELECT
      COUNT(*)                                                        AS TotalPO,
      SUM(CASE WHEN h.po_close = 0 THEN 1 ELSE 0 END)               AS Open,
      SUM(CASE WHEN h.po_close = 2 THEN 1 ELSE 0 END)               AS OnProses,
      SUM(CASE WHEN h.po_close = 1 THEN 1 ELSE 0 END)               AS Close
    FROM tpo_hdr h
    WHERE h.po_jenis <> 1
      AND h.po_tanggal >= DATE_FORMAT(NOW(), '%Y-%m-01')
      AND h.po_tanggal <= CURDATE()
  `;

  const [rows] = await db.query(sql);
  return rows[0];
};

// ── Penawaran Belum MAP (Marketing Dashboard) ──
const MARKETING_BAGIAN = [
  "MARKETING",
  "EDP",
  "DIREKSI",
  "OWNER",
  "IT",
  "FINANCE",
];

const getPenawaranBelumMap = async (user, limit = 20, offset = 0) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }
  const sql = `
    SELECT
      h.pen_nomor       AS Nomor,
      h.pen_tanggal     AS Tanggal,
      c.cus_nama        AS NamaCustomer,
      h.pen_keterangan  AS Keterangan,
      COUNT(d.pend_id)  AS JmlItem,
      SUM(CASE WHEN d.pend_status NOT IN ('BATAL', 'CLOSE') THEN 0 ELSE 1 END) AS ItemSelesai,
      DATEDIFF(CURDATE(), h.pen_tanggal) AS UmurHari
    FROM tpenawaran_hdr h
    INNER JOIN tpenawaran_dtl d ON d.pend_pen_nomor = h.pen_nomor
    INNER JOIN tcustomer c ON c.cus_kode = h.pen_cus_kode
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL ${RANGE_DAYS} DAY)
      AND h.pen_tanggal <= CURDATE()
      AND NOT EXISTS (
        SELECT 1 FROM tmemospk m
        WHERE m.mspk_pen_nomor = h.pen_nomor AND m.mspk_aktif = 'Y'
      )
      ${whereExtra}
    GROUP BY h.pen_nomor, h.pen_tanggal, c.cus_nama, h.pen_keterangan
    HAVING ItemSelesai < COUNT(d.pend_id)
    ORDER BY h.pen_tanggal ASC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

const getPenawaranMapSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) {
    return {
      TotalPenawaran: 0,
      SudahMAP: 0,
      BelumMAP: 0,
      BelumMAPAdaClose: 0,
      Close: 0,
      Batal: 0,
    };
  }
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }
  // Penawaran yang TIDAK PUNYA baris Open sama sekali (murni Batal,
  // murni Close, atau campuran keduanya) → sudah selesai, dikecualikan
  // dari Total/SudahMAP/BelumMAP.
  const SELESAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status NOT IN ('BATAL', 'CLOSE') THEN 1 ELSE 0 END) = 0
  `;
  // Untuk badge Close/Batal terpisah di header — tetap dihitung dari
  // yang murni salah satunya (bukan campuran), supaya angkanya jelas
  // maknanya masing-masing.
  const BATAL_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'BATAL' THEN 0 ELSE 1 END) = 0
  `;
  const CLOSE_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'CLOSE' THEN 0 ELSE 1 END) = 0
  `;
  const sql = `
    SELECT
      COUNT(DISTINCT CASE WHEN sel.pen_nomor IS NULL
            THEN h.pen_nomor END) AS TotalPenawaran,
      COUNT(DISTINCT CASE WHEN sel.pen_nomor IS NULL
            AND m.mspk_nomor IS NOT NULL THEN h.pen_nomor END) AS SudahMAP,
      COUNT(DISTINCT CASE WHEN sel.pen_nomor IS NULL
            AND m.mspk_nomor IS NULL THEN h.pen_nomor END) AS BelumMAP,
      COUNT(DISTINCT CASE WHEN sel.pen_nomor IS NULL
            AND m.mspk_nomor IS NULL
            AND EXISTS (
              SELECT 1 FROM tpenawaran_dtl d2
              WHERE d2.pend_pen_nomor = h.pen_nomor AND d2.pend_status = 'CLOSE'
            ) THEN h.pen_nomor END) AS BelumMAPAdaClose,
      COUNT(DISTINCT cl.pen_nomor) AS Close,
      COUNT(DISTINCT bt.pen_nomor) AS Batal
    FROM tpenawaran_hdr h
    LEFT JOIN tmemospk m ON m.mspk_pen_nomor = h.pen_nomor AND m.mspk_aktif = 'Y'
    LEFT JOIN (${SELESAI_SUBQUERY}) sel ON sel.pen_nomor = h.pen_nomor
    LEFT JOIN (${BATAL_MURNI_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    LEFT JOIN (${CLOSE_MURNI_SUBQUERY}) cl ON cl.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL ${RANGE_DAYS} DAY)
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
  `;
  const [rows] = await db.query(sql);
  return rows[0];
};

// ── Penawaran Batal (90 hari terakhir) — summary + list beserta alasan ──
const getPenawaranBatalSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user))
    return { total: 0 };

  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }

  // Murni batal: SEMUA baris detail statusnya BATAL (tidak campur
  // Open/Close) — konsisten dengan badge "Batal" di getPenawaranMapSummary.
  const BATAL_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'BATAL' THEN 0 ELSE 1 END) = 0
  `;

  const sql = `
    SELECT COUNT(DISTINCT h.pen_nomor) AS Total
    FROM tpenawaran_hdr h
    INNER JOIN (${BATAL_MURNI_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL ${RANGE_DAYS} DAY)
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
  `;
  const [rows] = await db.query(sql);
  return { total: rows[0]?.Total || 0 };
};

const getPenawaranBatalList = async (user, limit = 20, offset = 0) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }

  const BATAL_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'BATAL' THEN 0 ELSE 1 END) = 0
  `;

  const sql = `
    SELECT
      h.pen_nomor         AS Nomor,
      DATE_FORMAT(h.pen_tanggal, '%d-%m-%Y') AS Tanggal,
      c.cus_nama          AS NamaCustomer,
      v.Divisi            AS Divisi,
      d.pend_nama_barang  AS NamaBarang,
      d.pend_qty * d.pend_harga AS Nilai,
      d.pend_batal        AS AlasanBatal,
      DATEDIFF(CURDATE(), h.pen_tanggal) AS UmurHari
    FROM tpenawaran_hdr h
    INNER JOIN (${BATAL_MURNI_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    INNER JOIN tpenawaran_dtl d ON d.pend_pen_nomor = h.pen_nomor
    INNER JOIN tcustomer c ON c.cus_kode = h.pen_cus_kode
    LEFT JOIN tdivisi v ON v.kode = h.pen_divisi
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL ${RANGE_DAYS} DAY)
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
    ORDER BY h.pen_tanggal DESC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ── Penawaran Batal — versi fleksibel untuk AI Chat: filter opsional
// per sales & per customer, rentang tanggal bebas (bukan tetap 90
// hari seperti getPenawaranBatalList). Definisi "batal" sama persis
// (murni — SEMUA baris detail statusnya BATAL, bukan campuran).
const getPenawaranBatalBySales = async (
  user,
  { namaSales, namaCustomer, startDate, endDate, limit = 30 } = {},
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const today = new Date();
  const oneYearAgo = new Date(today);
  oneYearAgo.setFullYear(today.getFullYear() - 1);
  const toISO = (d) => d.toISOString().substring(0, 10);

  const dStart = startDate || toISO(oneYearAgo);
  const dEnd = endDate || toISO(today);

  const BATAL_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'BATAL' THEN 0 ELSE 1 END) = 0
  `;

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (namaSales) {
    whereExtra += " AND sal.sal_nama LIKE ?";
    params.push(`%${namaSales}%`);
  }
  if (namaCustomer) {
    whereExtra += " AND c.cus_nama LIKE ?";
    params.push(`%${namaCustomer}%`);
  }
  params.push(limit);

  const sql = `
    SELECT
      h.pen_nomor         AS Nomor,
      DATE_FORMAT(h.pen_tanggal, '%d-%m-%Y') AS Tanggal,
      sal.sal_nama        AS Sales,
      c.cus_nama          AS NamaCustomer,
      v.Divisi            AS Divisi,
      d.pend_nama_barang  AS NamaBarang,
      d.pend_qty * d.pend_harga AS Nilai,
      d.pend_batal        AS AlasanBatal,
      DATEDIFF(CURDATE(), h.pen_tanggal) AS UmurHari
    FROM tpenawaran_hdr h
    INNER JOIN (${BATAL_MURNI_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    INNER JOIN tpenawaran_dtl d ON d.pend_pen_nomor = h.pen_nomor
    INNER JOIN tcustomer c ON c.cus_kode = h.pen_cus_kode
    LEFT JOIN tsales sal ON sal.sal_kode = h.pen_sal_kode
    LEFT JOIN tdivisi v ON v.kode = h.pen_divisi
    WHERE h.pen_tanggal >= ? AND h.pen_tanggal <= ?
      ${whereExtra}
    ORDER BY h.pen_tanggal DESC
    LIMIT ?
  `;
  const [rows] = await db.query(sql, params);
  return rows;
};

// ── Penawaran OPEN (belum SPK/SO, belum batal, belum close) yang
// perlu di-follow up — versi fleksibel untuk AI Chat, filter opsional
// per sales & customer. Beda dari getPenawaranBatalBySales: ini yang
// MASIH BERPELUANG (menunggu keputusan customer), bukan yang sudah
// gagal/dibatalkan.
const getPenawaranOpenBySales = async (
  user,
  { namaSales, namaCustomer, startDate, endDate, limit = 30 } = {},
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const today = new Date();
  const oneYearAgo = new Date(today);
  oneYearAgo.setFullYear(today.getFullYear() - 1);
  const toISO = (d) => d.toISOString().substring(0, 10);

  const dStart = startDate || toISO(oneYearAgo);
  const dEnd = endDate || toISO(today);

  const SELESAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status NOT IN ('BATAL', 'CLOSE') THEN 1 ELSE 0 END) = 0
  `;

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (namaSales) {
    whereExtra += " AND sal.sal_nama LIKE ?";
    params.push(`%${namaSales}%`);
  }
  if (namaCustomer) {
    whereExtra += " AND c.cus_nama LIKE ?";
    params.push(`%${namaCustomer}%`);
  }
  params.push(limit);

  const sql = `
    SELECT
      h.pen_nomor         AS Nomor,
      DATE_FORMAT(h.pen_tanggal, '%d-%m-%Y') AS Tanggal,
      sal.sal_nama        AS Sales,
      c.cus_nama          AS NamaCustomer,
      v.Divisi            AS Divisi,
      h.pen_keterangan    AS Keterangan,
      IFNULL(SUM(d.pend_qty * d.pend_harga), 0) AS TotalNilai,
      COUNT(d.pend_id)    AS JumlahItem,
      DATEDIFF(CURDATE(), h.pen_tanggal) AS UmurHari
    FROM tpenawaran_hdr h
    INNER JOIN tpenawaran_dtl d ON d.pend_pen_nomor = h.pen_nomor
    INNER JOIN tcustomer c ON c.cus_kode = h.pen_cus_kode
    LEFT JOIN tsales sal ON sal.sal_kode = h.pen_sal_kode
    LEFT JOIN tdivisi v ON v.kode = h.pen_divisi
    LEFT JOIN (
      SELECT spk_pen_nomor AS pen_nomor FROM tspk
      WHERE spk_aktif = 'Y' AND spk_pen_nomor IS NOT NULL AND spk_pen_nomor <> ''
      UNION
      SELECT so_pen_nomor AS pen_nomor FROM tsalesorder
      WHERE so_aktif = 'Y' AND so_pen_nomor IS NOT NULL AND so_pen_nomor <> ''
    ) so ON so.pen_nomor = h.pen_nomor
    LEFT JOIN (${SELESAI_SUBQUERY}) sel ON sel.pen_nomor = h.pen_nomor
    WHERE so.pen_nomor IS NULL
      AND sel.pen_nomor IS NULL
      AND h.pen_tanggal >= ? AND h.pen_tanggal <= ?
      ${whereExtra}
    GROUP BY h.pen_nomor, h.pen_tanggal, sal.sal_nama, c.cus_nama, v.Divisi, h.pen_keterangan
    ORDER BY h.pen_tanggal ASC
    LIMIT ?
  `;
  const [rows] = await db.query(sql, params);
  return rows;
};

const getKunjunganSalesSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = [
    "MARKETING",
    "EDP",
    "DIREKSI",
    "OWNER",
    "IT",
    "FINANCE",
    "AUDIT",
  ];
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return [];

  const sql = `
    SELECT 
      a.USER AS Nama_Sales,
      SUM(CASE 
        WHEN (a.Tanggal_Plan IS NOT NULL AND a.Tanggal_Plan != '0000-00-00')
          AND (a.realisasi = 'Y' OR (a.tanggal IS NOT NULL AND a.tanggal != '0000-00-00'))
        THEN 1 ELSE 0 END) AS Done,
      SUM(CASE 
        WHEN (a.Tanggal_Plan IS NOT NULL AND a.Tanggal_Plan != '0000-00-00')
          AND (a.realisasi != 'Y' AND (a.tanggal IS NULL OR a.tanggal = '0000-00-00'))
        THEN 1 ELSE 0 END) AS Failed,
      SUM(CASE 
        WHEN (a.Tanggal_Plan IS NULL OR a.Tanggal_Plan = '0000-00-00')
          AND (a.realisasi = 'Y' OR (a.tanggal IS NOT NULL AND a.tanggal != '0000-00-00'))
        THEN 1 ELSE 0 END) AS Unplan,
      COUNT(*) AS Total,

      /* ── Nominal Penawaran yang terbit setelah kunjungan ── */
      IFNULL((
        SELECT SUM(d.pend_qty * d.pend_harga)
        FROM tpenawaran_hdr ph
        INNER JOIN tpenawaran_dtl d ON d.pend_pen_nomor = ph.pen_nomor
        WHERE ph.pen_sal_kode = (
          SELECT sal_kode FROM tsales WHERE sal_nama = a.USER LIMIT 1
        )
        AND ph.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 89 DAY)
        AND ph.pen_tanggal <= CURDATE()
      ), 0) AS NominalPenawaran,

      IFNULL((
        SELECT SUM(mh.mh_harga_kalkulasi * mh.mh_jmlorder)
        FROM tmintaharga mh
        WHERE mh.mh_sal_kode = (
          SELECT sal_kode FROM tsales WHERE sal_nama = a.USER LIMIT 1
        )
        AND mh.mh_tanggal >= DATE_SUB(CURDATE(), INTERVAL 89 DAY)
        AND mh.mh_tanggal <= CURDATE()
      ), 0) AS NominalMintaHarga

    FROM marketing.tkunjungan a
    WHERE DATE(a.Tanggal_Plan) BETWEEN DATE_SUB(CURDATE(), INTERVAL 89 DAY) AND CURDATE()
       OR DATE(a.tanggal) BETWEEN DATE_SUB(CURDATE(), INTERVAL 89 DAY) AND CURDATE()
    GROUP BY a.USER
    ORDER BY Done DESC, a.USER ASC
  `;

  const [rows] = await db.query(sql);
  return rows;
};

// ── Info Kain per Order — cari 1 order spesifik (SPK/SO), tampilkan
// jenis kain (teks bebas dari spk_kain/so_kain) dan harga jual per
// item (spk_harga/so_harga). UNION tspk+tsalesorder sesuai pola
// migrasi SPK→SO yang sudah ada di tempat lain.
const getInfoKainOrder = async (
  user,
  { nomorOrder, namaOrder, limit = 10 } = {},
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];
  if (!nomorOrder && !namaOrder) return [];

  const params = [];
  let whereSpk = "s.spk_aktif = 'Y'";
  let whereSo = "so.so_aktif = 'Y'";
  if (nomorOrder) {
    whereSpk += " AND s.spk_nomor = ?";
    whereSo += " AND so.so_nomor = ?";
    params.push(nomorOrder, nomorOrder);
  } else {
    whereSpk += " AND s.spk_nama LIKE ?";
    whereSo += " AND so.so_nama LIKE ?";
    params.push(`%${namaOrder}%`, `%${namaOrder}%`);
  }
  params.push(limit);

  const sql = `
    SELECT Nomor, Nama, Customer, Divisi, Kain, Gramasi, HargaPerItem, Qty, Tanggal
    FROM (
      SELECT
        s.spk_nomor AS Nomor, s.spk_nama AS Nama, c.cus_nama AS Customer,
        v.Divisi AS Divisi, s.spk_kain AS Kain, s.spk_gramasi AS Gramasi,
        s.spk_harga AS HargaPerItem, s.spk_jumlah AS Qty,
        DATE_FORMAT(s.spk_tanggal, '%d-%m-%Y') AS Tanggal
      FROM tspk s
      LEFT JOIN tcustomer c ON c.cus_kode = s.spk_cus_kode
      LEFT JOIN tdivisi v ON v.kode = s.spk_divisi
      WHERE ${whereSpk}
      UNION ALL
      SELECT
        so.so_nomor, so.so_nama, c2.cus_nama,
        v2.Divisi, so.so_kain, so.so_gramasi,
        so.so_harga, so.so_jumlah,
        DATE_FORMAT(so.so_tanggal, '%d-%m-%Y')
      FROM tsalesorder so
      LEFT JOIN tcustomer c2 ON c2.cus_kode = so.so_cus_kode
      LEFT JOIN tdivisi v2 ON v2.kode = so.so_divisi
      WHERE ${whereSo}
    ) x
    ORDER BY Tanggal DESC
    LIMIT ?
  `;
  const [rows] = await db.query(sql, params);
  return rows;
};

// ── Ringkasan Kain — analisis lintas order: jenis kain apa yang
// paling sering dipakai dan rata-rata harga jual per item-nya.
// Grouping berdasarkan teks kain APA ADANYA (kolom ini free-text,
// jadi variasi penulisan/typo tidak digabung otomatis).
const getRingkasanKain = async (
  user,
  { startDate, endDate, limit = 15 } = {},
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const today = new Date();
  const oneYearAgo = new Date(today);
  oneYearAgo.setFullYear(today.getFullYear() - 1);
  const toISO = (d) => d.toISOString().substring(0, 10);
  const dStart = startDate || toISO(oneYearAgo);
  const dEnd = endDate || toISO(today);

  const sql = `
    SELECT
      Kain,
      COUNT(*) AS JumlahOrder,
      SUM(Qty) AS TotalQty,
      ROUND(AVG(HargaPerItem), 0) AS RataRataHarga,
      MIN(HargaPerItem) AS HargaTerendah,
      MAX(HargaPerItem) AS HargaTertinggi
    FROM (
      SELECT s.spk_kain AS Kain, s.spk_harga AS HargaPerItem, s.spk_jumlah AS Qty
      FROM tspk s
      WHERE s.spk_aktif = 'Y' AND s.spk_tanggal >= ? AND s.spk_tanggal <= ?
        AND s.spk_kain IS NOT NULL AND s.spk_kain <> ''
      UNION ALL
      SELECT so.so_kain, so.so_harga, so.so_jumlah
      FROM tsalesorder so
      WHERE so.so_aktif = 'Y' AND so.so_tanggal >= ? AND so.so_tanggal <= ?
        AND so.so_kain IS NOT NULL AND so.so_kain <> ''
    ) x
    GROUP BY Kain
    ORDER BY JumlahOrder DESC
    LIMIT ?
  `;
  const [rows] = await db.query(sql, [dStart, dEnd, dStart, dEnd, limit]);
  return rows;
};

// ── Laporan Effective Calling — per sales, 90 hari terakhir ──
// Matching MAP/SO ke Penawaran BUKAN via pen_nomor, tapi via
// kecocokan Sales + Customer yang sama (mspk_sal_kode/spk_sal_kode/
// so_sal_kode dengan pen_sal_kode). Kalau 1 penawaran match ke
// beberapa MAP/SO, tiap kombinasi jadi baris terpisah.
const getEffectiveCallingDetail = async (user, namaSales) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = [
    "MARKETING",
    "EDP",
    "DIREKSI",
    "OWNER",
    "IT",
    "FINANCE",
    "AUDIT",
  ];
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return [];

  const sql = `
    SELECT
      c.cus_nama AS NamaCustomer,
      pen.pen_nomor AS NomorPenawaran,
      pen.Qty AS QtyPenawaran,
      pen.Nilai AS NilaiPenawaran,
      IFNULL(map.JmlMap, 0) AS JmlMap,
      IFNULL(map.NilaiMap, 0) AS NilaiMap,
      map.MapNomorList,
      IFNULL(so.JmlSo, 0) AS JmlSo,
      IFNULL(so.NilaiSo, 0) AS NilaiSo,
      so.SoNomorList
    FROM tsales s
    INNER JOIN (
      SELECT
        h.pen_nomor, h.pen_sal_kode, h.pen_cus_kode,
        SUM(d.pend_qty) AS Qty,
        SUM(d.pend_harga * d.pend_qty) AS Nilai
      FROM tpenawaran_hdr h
      INNER JOIN tpenawaran_dtl d ON d.pend_pen_nomor = h.pen_nomor
      WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 89 DAY)
        AND h.pen_tanggal <= CURDATE()
        AND d.pend_batal NOT LIKE 'HANYA ALTERNATIF%'
      GROUP BY h.pen_nomor, h.pen_sal_kode, h.pen_cus_kode
    ) pen ON pen.pen_sal_kode = s.sal_kode
    INNER JOIN tcustomer c ON c.cus_kode = pen.pen_cus_kode
    LEFT JOIN (
      SELECT
        mspk_sal_kode AS sal_kode, mspk_cus_kode AS cus_kode,
        COUNT(*) AS JmlMap,
        SUM(mspk_harga * mspk_rencana_order) AS NilaiMap,
        GROUP_CONCAT(mspk_nomor ORDER BY mspk_tanggal DESC SEPARATOR ', ') AS MapNomorList
      FROM tmemospk
      WHERE mspk_aktif = 'Y'
        AND mspk_tanggal >= DATE_SUB(CURDATE(), INTERVAL 89 DAY)
        AND mspk_tanggal <= CURDATE()
      GROUP BY mspk_sal_kode, mspk_cus_kode
    ) map ON map.sal_kode = pen.pen_sal_kode AND map.cus_kode = pen.pen_cus_kode
    LEFT JOIN (
      SELECT sal_kode, cus_kode, COUNT(*) AS JmlSo, SUM(nilai) AS NilaiSo,
        GROUP_CONCAT(nomor ORDER BY nomor SEPARATOR ', ') AS SoNomorList
      FROM (
        SELECT spk_sal_kode AS sal_kode, spk_cus_kode AS cus_kode,
          spk_nomor AS nomor, spk_harga * spk_jumlah AS nilai
        FROM tspk
        WHERE spk_aktif = 'Y'
          AND spk_tanggal >= DATE_SUB(CURDATE(), INTERVAL 89 DAY)
          AND spk_tanggal <= CURDATE()
        UNION ALL
        SELECT so_sal_kode AS sal_kode, so_cus_kode AS cus_kode,
          so_nomor AS nomor, so_harga * so_jumlah AS nilai
        FROM tsalesorder
        WHERE so_aktif = 'Y'
          AND so_tanggal >= DATE_SUB(CURDATE(), INTERVAL 89 DAY)
          AND so_tanggal <= CURDATE()
      ) u
      GROUP BY sal_kode, cus_kode
    ) so ON so.sal_kode = pen.pen_sal_kode AND so.cus_kode = pen.pen_cus_kode
    WHERE s.sal_nama LIKE CONCAT(?, '%')
    ORDER BY pen.pen_nomor ASC
  `;
  const [rows] = await db.query(sql, [namaSales]);
  return rows;
};

// ── Target Collection per Sales — untuk card Marketing & Finance/Piutang ──
// Target bulan berjalan = omzet (nilai invoice) sales tsb pada BULAN M-2
// (misal bulan berjalan September → target diambil dari omzet Juli).
// Piutang Saat Ini = HANYA piutang outstanding dari invoice yang TERBIT
// di bulan target (targetBulanKey) itu sendiri — bukan seluruh piutang
// all-time. Ini supaya angkanya konsisten sebagai "berapa dari target
// bulan ini yang masih harus dilunasi", bukan piutang historis lain.
// Collection = pembayaran (piutang_kredit_detail.kredit) yang masuk pada
// periode berjalan (MTD) dan sejak awal tahun (YTD), untuk invoice yang
// terhubung ke sales tsb — terlepas dari kapan invoice itu terbit.
// Sisa Target Bulan Ini = Target Bulan Ini - Collection Bulan Ini aktual
// (berapa lagi yang harus ditagih supaya target bulan ini tercapai).
// ⚠️ ASUMSI: sales suatu invoice ditentukan dari SPK/SO yang menaungi
// baris detailnya (spk_sal_kode / so_sal_kode via invd_spk_nomor) —
// kalau 1 invoice punya baris dari SPK/SO beda sales (jarang terjadi),
// diambil salah satu (MAX) sebagai representasi invoice tsb. Invoice
// yang barisnya murni tbarang (tidak match SPK/SO manapun) tidak
// punya atribusi sales, dikecualikan dari perhitungan ini.
const EXCLUDED_SALES = [
  "YUNI",
  "KHALILI",
  "SALMA",
  "NURUL",
  "AHMAD PANCA NOVRIAWAN",
  "AYU WULANDARI",
  "UMI KARUNIATI",
];

// ⬅ BARU: format Date ke YYYY-MM-DD pakai komponen tanggal LOKAL
// (getFullYear/getMonth/getDate), BUKAN toISOString(). toISOString()
// selalu convert ke UTC dulu — kalau timezone server bukan UTC (server
// kita WIB, UTC+7), tengah malam lokal bisa jatuh ke HARI SEBELUMNYA
// dalam UTC, jadi tanggal mundur 1 hari tanpa disadari. Ini yang bikin
// invoice tanggal 31 kepotong dari rangeEnd/cutoff yang seharusnya
// mencakup tanggal itu.
const toLocalDateStr = (d) => {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
};

// Pembayaran invoice bulan target dihitung seluruhnya (tanpa batas tanggal):
// selama sudah terbayar, tetap terhitung sebagai pembayaran.
const KREDIT_SAMPAI = "9999-12-31";

// Sisa piutang per invoice di bawah batas ini (termasuk negatif / lebih bayar)
// dianggap 0: tidak ditampilkan dan tidak ikut dihitung di Target Collection.
const MIN_SISA_PIUTANG = 5000;

const PILIH_NORMAL_FILTER = `
  AND NOT EXISTS (
    SELECT 1 FROM tinv_flag tf2 WHERE tf2.invf_taknormal = p.nota
  )
`;

const INV_SALES_SUBQUERY = `
  SELECT d.invd_inv_nomor AS nota,
         MAX(COALESCE(NULLIF(s.spk_sal_kode, ''), NULLIF(so.so_sal_kode, ''))) AS sal_kode
  FROM tinv_dtl d
  LEFT JOIN tspk s ON s.spk_nomor = d.invd_spk_nomor
  LEFT JOIN tsalesorder so ON so.so_nomor = d.invd_spk_nomor
  GROUP BY d.invd_inv_nomor
`;

// Sisa efektif per invoice: lebih bayar dan sisa di bawah batas dianggap 0.
const sisaEfektif = (debet, kredit) => {
  const s = debet - kredit;
  return s >= MIN_SISA_PIUTANG ? s : 0;
};

// SATU sumber hitung Target Collection (dipakai summary DAN detail).
// Satu baris = satu invoice valid, lengkap dengan sales (SPK/SO, fallback
// sales customer) dan kredit pada tiga cutoff.
//   cutoffLalu = akhir bulan lalu (baseline piutang lama)
//   cutoffKini = batas MTD (sisa lama saat ini)
//   sal        = undefined: semua sales, null: tanpa sales, string: satu sales
const getInvoiceTargetRows = async ({
  cutoffLalu,
  cutoffKini = KREDIT_SAMPAI,
  sal,
}) => {
  const params = [cutoffLalu, cutoffKini];
  let salCond = "";
  if (sal === null) {
    salCond = "AND IFNULL(inv.sal_kode, c.cus_sales) IS NULL";
  } else if (sal !== undefined) {
    salCond = "AND IFNULL(inv.sal_kode, c.cus_sales) = ?";
    params.push(sal);
  }

  const [rows] = await db.query(
    `SELECT p.nota,
            tfm.taknormal AS nota_tampil,
            DATE_FORMAT(p.tanggal, '%Y-%m-%d') AS tgl,
            DATE_FORMAT(p.tanggal, '%Y-%m') AS bulan,
            DATE_FORMAT(p.tanggal, '%d-%m-%Y') AS tgl_tampil,
            DATE_FORMAT(p.tanggal_tempo, '%d-%m-%Y') AS tempo,
            DATEDIFF(CURDATE(), p.tanggal_tempo) AS telat,
            p.customer AS cus_kode,
            IFNULL(c.cus_nama, '') AS cus_nama,
            IFNULL(inv.sal_kode, c.cus_sales) AS sal_kode,
            IFNULL(pdt.debet, p.debet) AS debet,
            IFNULL(kr.kr_all, 0) AS kr_all,
            IFNULL(kr.kr_lalu, 0) AS kr_lalu,
            IFNULL(kr.kr_kini, 0) AS kr_kini
     FROM piutang_debet p
     LEFT JOIN (${INV_SALES_SUBQUERY}) inv ON inv.nota = p.nota
     LEFT JOIN tcustomer c ON c.cus_kode = p.customer
     LEFT JOIN (
       SELECT invf_normal, MIN(invf_taknormal) AS taknormal
       FROM tinv_flag GROUP BY invf_normal
     ) tfm ON tfm.invf_normal = p.nota
     LEFT JOIN piutang_debet pdt
       ON pdt.nota = tfm.taknormal AND pdt.is_writeoff = 0
     LEFT JOIN (
       SELECT IFNULL(tf.invf_normal, kd.nota) AS nota,
              SUM(kd.kredit) AS kr_all,
              SUM(IF(kh.tanggal <= ?, kd.kredit, 0)) AS kr_lalu,
              SUM(IF(kh.tanggal <= ?, kd.kredit, 0)) AS kr_kini
       FROM piutang_kredit_detail kd
       INNER JOIN piutang_kredit_header kh ON kh.nomor = kd.nomor
       LEFT JOIN tinv_flag tf ON tf.invf_taknormal = kd.nota
       GROUP BY IFNULL(tf.invf_normal, kd.nota)
     ) kr ON kr.nota = p.nota
     WHERE p.is_writeoff = 0
       AND (p.flag = 0 OR EXISTS (SELECT 1 FROM tinv_flag tf3 WHERE tf3.invf_normal = p.nota))
       ${PILIH_NORMAL_FILTER}
     AND NOT EXISTS (
         SELECT 1 FROM tinv_hdr x
         WHERE x.inv_nomor = p.nota
           AND x.inv_keterangan LIKE '%INV YG DIKIRIM%'
           AND NOT EXISTS (
             SELECT 1 FROM tinv_flag f WHERE f.invf_normal = p.nota
           )
       )
       ${salCond}`,
    params,
  );

  return rows.map((r) => ({
    nota: r.nota,
    notaTampil: r.nota_tampil || r.nota,
    tgl: r.tgl,
    bulan: r.bulan,
    tglTampil: r.tgl_tampil,
    tempo: r.tempo,
    telat: Number(r.telat) || 0,
    cusKode: r.cus_kode,
    cusNama: r.cus_nama,
    salKode: r.sal_kode,
    debet: Number(r.debet) || 0,
    krAll: Number(r.kr_all) || 0,
    krLalu: Number(r.kr_lalu) || 0,
    krKini: Number(r.kr_kini) || 0,
  }));
};

const getTargetCollectionSales = async (user, bulan, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = [
    "MARKETING",
    "FINANCE",
    "EDP",
    "DIREKSI",
    "OWNER",
    "IT",
    "AUDIT",
  ];
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const now = new Date();
  const bln = bulan ? Number(bulan) : now.getMonth() + 1;
  const thn = tahun ? Number(tahun) : now.getFullYear();

  let targetBln = bln - 2;
  let targetThn = thn;
  if (targetBln <= 0) {
    targetBln += 12;
    targetThn -= 1;
  }

  let rangeStartBln = 1 - 2;
  let rangeStartThn = thn;
  if (rangeStartBln <= 0) {
    rangeStartBln += 12;
    rangeStartThn -= 1;
  }
  const rangeStart = `${rangeStartThn}-${String(rangeStartBln).padStart(2, "0")}-01`;
  const rangeEnd = toLocalDateStr(new Date(targetThn, targetBln, 0));
  const targetBulanKey = `${targetThn}-${String(targetBln).padStart(2, "0")}`;
  const tglAwalTarget = `${targetBulanKey}-01`;
  const akhirBulanLalu = toLocalDateStr(new Date(thn, bln - 1, 0));

  const mtdEndCandidate = toLocalDateStr(new Date(thn, bln, 0));
  const todayStr = toLocalDateStr(now);
  const mtdEnd = mtdEndCandidate < todayStr ? mtdEndCandidate : todayStr;
  const ytdStart = `${thn}-01-01`;

  // Satu query per-invoice: sumber yang sama dengan drill-down detail.
  const rows = await getInvoiceTargetRows({
    cutoffLalu: akhirBulanLalu,
    cutoffKini: mtdEnd,
  });

  const targetMtdBySales = {};
  const targetYtdBySales = {};
  const piutangBySales = {};
  const realtimeBySales = {};
  const lamaAwalBySales = {};
  const lamaKiniBySales = {};
  const tambah = (o, k, v) => {
    o[k] = (o[k] || 0) + v;
  };

  for (const r of rows) {
    if (!r.salKode) continue;
    tambah(realtimeBySales, r.salKode, sisaEfektif(r.debet, r.krAll));

    if (r.tgl >= rangeStart && r.tgl <= rangeEnd) {
      tambah(targetYtdBySales, r.salKode, r.debet);
      if (r.bulan === targetBulanKey) {
        tambah(targetMtdBySales, r.salKode, r.debet);
        tambah(piutangBySales, r.salKode, sisaEfektif(r.debet, r.krAll));
      }
    }

    if (r.tgl < tglAwalTarget) {
      tambah(lamaAwalBySales, r.salKode, sisaEfektif(r.debet, r.krLalu));
      tambah(lamaKiniBySales, r.salKode, sisaEfektif(r.debet, r.krKini));
    }
  }

  // Collection YTD: atribusi sales sama (SPK/SO, fallback sales customer)
  const [collectionYtdRows] = await db.query(
    `SELECT IFNULL(inv.sal_kode, c.cus_sales) AS sal_kode,
            SUM(d.kredit) AS Bayar
     FROM piutang_kredit_detail d
     INNER JOIN piutang_kredit_header h ON h.nomor = d.nomor
     INNER JOIN piutang_debet p ON p.nota = d.nota
     LEFT JOIN (${INV_SALES_SUBQUERY}) inv ON inv.nota = d.nota
     LEFT JOIN tcustomer c ON c.cus_kode = p.customer
     WHERE IFNULL(inv.sal_kode, c.cus_sales) IS NOT NULL
       AND h.tanggal >= ? AND h.tanggal <= ?
       AND p.nota NOT IN (SELECT x.inv_nomor FROM tinv_hdr x WHERE x.INV_Keterangan LIKE "%INV YG DIKIRIM%")
     GROUP BY IFNULL(inv.sal_kode, c.cus_sales)`,
    [ytdStart, mtdEnd],
  );
  const collectionYtdBySales = {};
  for (const r of collectionYtdRows) {
    collectionYtdBySales[r.sal_kode] = Number(r.Bayar) || 0;
  }

  const [salesRows] = await db.query(
    `SELECT sal_kode, sal_nama FROM tsales WHERE sal_nama NOT IN (?)`,
    [EXCLUDED_SALES],
  );
  const salKodeSet = new Set([
    ...Object.keys(targetYtdBySales),
    ...Object.keys(piutangBySales),
    ...Object.keys(collectionYtdBySales),
    ...Object.keys(realtimeBySales),
    ...Object.keys(lamaAwalBySales),
  ]);

  const items = salesRows
    .filter((s) => salKodeSet.has(s.sal_kode))
    .map((s) => {
      const targetMtd = targetMtdBySales[s.sal_kode] || 0;
      const targetYtd = targetYtdBySales[s.sal_kode] || 0;
      const piutang = piutangBySales[s.sal_kode] || 0;
      const collectionMtdOmzet = targetMtd - piutang;
      const collectionYtd = collectionYtdBySales[s.sal_kode] || 0;

      const piutangRealtime = realtimeBySales[s.sal_kode] || 0;
      const targetPiutangLama = lamaAwalBySales[s.sal_kode] || 0;
      const sisaPiutangLama = lamaKiniBySales[s.sal_kode] || 0;
      const collectionLama = Math.max(targetPiutangLama - sisaPiutangLama, 0);

      const targetTotal = targetMtd + targetPiutangLama;
      const collectionMtd = collectionMtdOmzet + collectionLama;

      return {
        salKode: s.sal_kode,
        namaSales: s.sal_nama,
        targetBulanIni: targetMtd,
        targetPiutangLama,
        targetTotal,
        piutangSaatIni: piutang,
        piutangRealtime,
        collectionMtd,
        collectionYtd,
        sisaCollectionMtd: targetTotal - collectionMtd,
        pctCollectionMtd:
          targetTotal > 0 ? (collectionMtd / targetTotal) * 100 : null,
        pctCollectionYtd:
          targetYtd > 0 ? (collectionYtd / targetYtd) * 100 : null,
      };
    })
    .filter((r) =>
      [
        r.targetBulanIni,
        r.piutangSaatIni,
        r.targetPiutangLama,
        r.targetTotal,
        r.collectionMtd,
        r.piutangRealtime,
      ].some((v) => Math.abs(v) >= 0.5),
    )
    .sort((a, b) => b.targetTotal - a.targetTotal);

  const grandTotal = items.reduce(
    (acc, r) => ({
      targetBulanIni: acc.targetBulanIni + r.targetBulanIni,
      targetPiutangLama: acc.targetPiutangLama + r.targetPiutangLama,
      targetTotal: acc.targetTotal + r.targetTotal,
      piutangSaatIni: acc.piutangSaatIni + r.piutangSaatIni,
      piutangRealtime: acc.piutangRealtime + r.piutangRealtime,
      collectionMtd: acc.collectionMtd + r.collectionMtd,
      collectionYtd: acc.collectionYtd + r.collectionYtd,
      sisaCollectionMtd: acc.sisaCollectionMtd + r.sisaCollectionMtd,
    }),
    {
      targetBulanIni: 0,
      targetPiutangLama: 0,
      targetTotal: 0,
      piutangSaatIni: 0,
      piutangRealtime: 0,
      collectionMtd: 0,
      collectionYtd: 0,
      sisaCollectionMtd: 0,
    },
  );
  const targetYtdGrand = Object.values(targetYtdBySales).reduce(
    (s, v) => s + v,
    0,
  );

  return {
    bulan: bln,
    tahun: thn,
    targetBulanLabel: `${String(targetBln).padStart(2, "0")}/${targetThn}`,
    items,
    grandTotal: {
      ...grandTotal,
      pctCollectionMtd:
        grandTotal.targetTotal > 0
          ? (grandTotal.collectionMtd / grandTotal.targetTotal) * 100
          : null,
      pctCollectionYtd:
        targetYtdGrand > 0
          ? (grandTotal.collectionYtd / targetYtdGrand) * 100
          : null,
    },
  };
};

// Drill-down Target Collection per Sales. Memakai getInvoiceTargetRows yang
// SAMA dengan summary, jadi:
//   ringkasan.baru.debet = Target Omzet,   ringkasan.baru.sisa = Piutang Saat Ini
//   ringkasan.lama.sisa  = Target Piutang Lama
const getTargetCollectionDetail = async (user, salKode, bulan, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = [
    "MARKETING",
    "FINANCE",
    "EDP",
    "DIREKSI",
    "OWNER",
    "IT",
    "AUDIT",
  ];
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const now = new Date();
  const bln = bulan ? Number(bulan) : now.getMonth() + 1;
  const thn = tahun ? Number(tahun) : now.getFullYear();

  let targetBln = bln - 2;
  let targetThn = thn;
  if (targetBln <= 0) {
    targetBln += 12;
    targetThn -= 1;
  }
  const targetBulanKey = `${targetThn}-${String(targetBln).padStart(2, "0")}`;
  const tglAwalTarget = `${targetBulanKey}-01`;
  const akhirBulanLalu = toLocalDateStr(new Date(thn, bln - 1, 0));

  // tambahkan sebelum getInvoiceTargetRows
  const mtdEndCandidate = toLocalDateStr(new Date(thn, bln, 0));
  const todayStr = toLocalDateStr(now);
  const mtdEnd = mtdEndCandidate < todayStr ? mtdEndCandidate : todayStr;

  const rows = await getInvoiceTargetRows({
    cutoffLalu: akhirBulanLalu,
    cutoffKini: mtdEnd,
    sal: salKode || null,
  });

  const urut = (a, b) =>
    a.tgl === b.tgl ? a.nota.localeCompare(b.nota) : a.tgl < b.tgl ? -1 : 1;

  const bentuk = (jenis, r, sisa) => ({
    jenis,
    nota: r.notaTampil,
    notaAsli: r.nota,
    tanggal: r.tglTampil,
    tempo: r.tempo,
    terlambatHari: r.telat,
    cusKode: r.cusKode,
    cusNama: r.cusNama,
    debet: r.debet,
    sisa,
    terbayar: r.debet - sisa,
    sisaKini: sisaEfektif(r.debet, r.krAll),
    sudahDitandai: false,
  });

  const baru = rows
    .filter((r) => r.bulan === targetBulanKey)
    .sort(urut)
    .map((r) => bentuk("BARU", r, sisaEfektif(r.debet, r.krAll)));

  const lama = rows
    .filter((r) => r.tgl < tglAwalTarget && sisaEfektif(r.debet, r.krLalu) > 0)
    .sort(urut)
    .map((r) => ({
      ...bentuk("LAMA", r, sisaEfektif(r.debet, r.krKini)),
      targetAwal: sisaEfektif(r.debet, r.krLalu),
    }));

  const items = [...baru, ...lama];

  // Penanda inkaso: query kecil khusus invoice yang tampil
  if (items.length) {
    const [tandaRows] = await db.query(
      `SELECT DISTINCT pik_nota FROM tproyeksi_inkaso
       WHERE pik_status <> 'BATAL' AND pik_nota IN (?)`,
      [items.map((i) => i.notaAsli)],
    );
    const ditandai = new Set(tandaRows.map((t) => t.pik_nota));
    for (const i of items) i.sudahDitandai = ditandai.has(i.notaAsli);
  }

  const jumlah = (arr, f) => arr.reduce((s, x) => s + f(x), 0);

  return {
    targetBulanLabel: `${String(targetBln).padStart(2, "0")}/${targetThn}`,
    items,
    ringkasan: {
      baru: {
        debet: jumlah(baru, (i) => i.debet),
        sisa: jumlah(baru, (i) => i.sisa),
      },
      lama: {
        debet: jumlah(lama, (i) => i.debet),
        sisa: jumlah(lama, (i) => i.sisa),
        target: jumlah(lama, (i) => i.targetAwal),
      },
    },
  };
};

// ── Potensi: role helpers ──
const isCmoUser = (user) => {
  const flags = user.flags || {};
  const truthy = (v) => v === 1 || v === "1" || v === true || v === "Y";
  return truthy(flags.cmo) || truthy(flags.cmo3);
};

const KAOSAN_CABANG_PREFIX = "K";
const isMoSalesUser = (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const cabang = (user.cabang || "").toUpperCase();
  if (bagian !== "MARKETING") return false;
  if (cabang === "P03") return false;
  if (cabang.startsWith(KAOSAN_CABANG_PREFIX)) return false;
  return true;
};

// Siapa yang boleh LIHAT (semua data, tanpa filter kepemilikan — web ini shared workspace)
const canViewPotensi = (user) =>
  isMoSalesUser(user) ||
  isCmoUser(user) ||
  ["EDP", "DIREKSI", "OWNER", "AUDIT", "FINANCE"].includes(
    (user.bagian || "").toUpperCase(),
  );

// Siapa yang boleh SET/BATAL (hanya MO + CMO — bukan role oversight EDP/DIREKSI/OWNER/AUDIT)
const canWritePotensi = (user) => isMoSalesUser(user) || isCmoUser(user);

// ── Daftar Penawaran/MAP Open yang belum ditandai potensial (SEMUA, tanpa filter sal_kode) ──
const getPotensiSourceOptions = async (
  user,
  { namaCustomer, sumber, limit = 20, offset = 0 } = {},
) => {
  if (!canViewPotensi(user)) return { items: [], total: 0 };

  const params = [];
  let sumberFilter = "";
  if (sumber === "PENAWARAN" || sumber === "MAP") {
    sumberFilter = "AND src.Sumber = ?";
    params.push(sumber);
  }
  let custFilter = "";
  if (namaCustomer) {
    custFilter =
      "AND (src.cus_nama LIKE ? OR src.Nomor LIKE ? OR src.NamaItem LIKE ?)";
    const like = `%${namaCustomer}%`;
    params.push(like, like, like);
  }

  const SELESAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status NOT IN ('BATAL', 'CLOSE') THEN 1 ELSE 0 END) = 0
  `;

  const sql = `
    SELECT * FROM (
      -- ⬅ DIUBAH: sekarang per BARIS DETAIL (pend_id), bukan lagi
      -- di-GROUP_CONCAT jadi satu baris per penawaran — karena satu
      -- penawaran bisa punya beberapa item dengan harga beda-beda,
      -- tiap item ditandai potensial secara terpisah.
      SELECT
        'PENAWARAN' AS Sumber,
        h.pen_nomor AS Nomor,
        d.pend_id AS PendId,
        h.pen_tanggal AS Tanggal,
        h.pen_sal_kode AS sal_kode,
        s.sal_nama,
        c.cus_nama,
        d.pend_nama_barang AS NamaItem,
        (d.pend_qty * d.pend_harga) AS Nominal
      FROM tpenawaran_hdr h
      INNER JOIN tpenawaran_dtl d ON d.pend_pen_nomor = h.pen_nomor
      INNER JOIN tcustomer c ON c.cus_kode = h.pen_cus_kode
      LEFT JOIN tsales s ON s.sal_kode = h.pen_sal_kode
      LEFT JOIN (${SELESAI_SUBQUERY}) sel ON sel.pen_nomor = h.pen_nomor
      WHERE sel.pen_nomor IS NULL
        AND d.pend_nama_barang <> ''
        AND NOT EXISTS (
          SELECT 1 FROM tpotensi p
          WHERE p.pot_pen_nomor = h.pen_nomor
            AND p.pot_pend_id = d.pend_id
            AND p.pot_status <> 'BATAL'
        )

      UNION ALL

      SELECT
        'MAP' AS Sumber,
        m.mspk_nomor AS Nomor,
        NULL AS PendId,
        m.mspk_tanggal AS Tanggal,
        m.mspk_sal_kode AS sal_kode,
        s.sal_nama,
        c.cus_nama,
        m.mspk_nama AS NamaItem,
        (m.mspk_harga * m.mspk_rencana_order) AS Nominal
      FROM tmemospk m
      INNER JOIN tcustomer c ON c.cus_kode = m.mspk_cus_kode
      LEFT JOIN tsales s ON s.sal_kode = m.mspk_sal_kode
      WHERE m.mspk_aktif = 'Y' AND m.mspk_close = 0
        AND NOT EXISTS (SELECT 1 FROM tspk sp WHERE sp.spk_memo = m.mspk_nomor AND sp.spk_aktif = 'Y')
        AND NOT EXISTS (SELECT 1 FROM tsalesorder so WHERE so.so_memo = m.mspk_nomor AND so.so_aktif = 'Y')
        AND NOT EXISTS (
          SELECT 1 FROM tpotensi p
          WHERE p.pot_mspk_nomor = m.mspk_nomor AND p.pot_status <> 'BATAL'
        )
    ) src
    WHERE 1=1 ${sumberFilter} ${custFilter}
    ORDER BY src.Tanggal DESC
    LIMIT ? OFFSET ?
  `;

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM (${sql.replace(/LIMIT \? OFFSET \?/, "")}) x`,
    params,
  );
  const [rows] = await db.query(sql, [
    ...params,
    Number(limit),
    Number(offset),
  ]);

  return { items: rows, total: Number(total) };
};

// --- GENERATE NOMOR POTENSI ---
// Format: POT_{perushKode}_{joKode}_{6 digit urut}, scan counter per kombinasi perush+JO
const generatePotensiNomor = async (conn, perushKode, joKode) => {
  const query = `
    SELECT IFNULL(MAX(CAST(SUBSTR(pot_nomor, LENGTH(pot_nomor) - 5) AS UNSIGNED)), 0) AS max_val
    FROM tpotensi
    WHERE pot_nomor LIKE ?
    FOR UPDATE
  `;
  const prefix = `POT_${perushKode}_${joKode}_`;
  const [[row]] = await conn.query(query, [`${prefix}%`]);

  const nextNum = parseInt(row.max_val, 10) + 1;
  const numStr = String(nextNum).padStart(6, "0");

  return `${prefix}${numStr}`;
};

// Telusuri mundur rantai revisi dari sebuah nomor MAP, kembalikan
// array [nomorSendiri, ...leluhurnya] — dipakai buat cek duplikat
// supaya revisi baru dari MAP yang sudah ditandai potensi nggak
// kehitung dobel.
const getMapAncestorChain = async (conn, mspkNomor) => {
  const chain = [mspkNomor];
  let current = mspkNomor;
  for (let i = 0; i < 5; i++) {
    const [[row]] = await conn.query(
      `SELECT mspk_referensi FROM tmemospk WHERE mspk_nomor = ?`,
      [current],
    );
    if (!row || !row.mspk_referensi) break;
    chain.push(row.mspk_referensi);
    current = row.mspk_referensi;
  }
  return chain;
};

// payload: { sumber: 'PENAWARAN'|'MAP', nomorSumber, namaItem, harga }
// Tidak ada lagi pengecekan kepemilikan — siapapun MO/CMO boleh menandai
// Penawaran/MAP siapapun; pot_sal_kode tetap dicatat dari sales pemilik ASLI transaksi,
// bukan dari user yang menandai (itu tercatat di user_create).
const setPotensi = async (payload, user) => {
  if (!canWritePotensi(user)) {
    throw new Error("Anda tidak memiliki akses untuk menandai potensi.");
  }

  const { sumber, nomorSumber, pendId, namaItem, harga } = payload;
  if (!sumber || !nomorSumber) throw new Error("Sumber & nomor wajib diisi.");
  const namaItemFinal = namaItem || nomorSumber; // ⬅ fallback, bukan reject total

  let salKode, cusKode, perushKode, joKode;
  if (sumber === "PENAWARAN") {
    const [[h]] = await db.query(
      `SELECT pen_sal_kode, pen_cus_kode, pen_perush_kode FROM tpenawaran_hdr WHERE pen_nomor = ?`,
      [nomorSumber],
    );
    if (!h) throw new Error("Penawaran tidak ditemukan.");
    salKode = h.pen_sal_kode;
    cusKode = h.pen_cus_kode;
    perushKode = h.pen_perush_kode;
    joKode = "LL";
  } else if (sumber === "MAP") {
    const [[m]] = await db.query(
      `SELECT mspk_sal_kode, mspk_cus_kode, mspk_perush_kode, mspk_jo_kode FROM tmemospk WHERE mspk_nomor = ?`,
      [nomorSumber],
    );
    if (!m) throw new Error("MAP tidak ditemukan.");
    salKode = m.mspk_sal_kode;
    cusKode = m.mspk_cus_kode;
    perushKode = m.mspk_perush_kode;
    joKode = m.mspk_jo_kode;
  } else {
    throw new Error("Sumber tidak dikenali.");
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    // ⬅ DIUBAH: duplicate check untuk PENAWARAN sekarang ikut cek
    // pot_pend_id (per-item), bukan cuma pot_pen_nomor — item lain
    // dari penawaran yang sama tetap boleh ditandai terpisah.
    const dupSql =
      sumber === "PENAWARAN"
        ? `SELECT pot_nomor FROM tpotensi
       WHERE pot_pen_nomor = ? AND pot_pend_id ${pendId ? "= ?" : "IS NULL"}
         AND pot_status <> 'BATAL' FOR UPDATE`
        : `SELECT pot_nomor FROM tpotensi
       WHERE pot_mspk_nomor IN (?) AND pot_status <> 'BATAL' FOR UPDATE`;
    const dupParams =
      sumber === "PENAWARAN"
        ? pendId
          ? [nomorSumber, pendId]
          : [nomorSumber]
        : [await getMapAncestorChain(conn, nomorSumber)];

    const [[dup]] = await conn.query(dupSql, dupParams);
    if (dup)
      throw new Error("Transaksi ini sudah ditandai potensial sebelumnya.");

    const nomor = await generatePotensiNomor(conn, perushKode, joKode);
    await conn.query(
      `INSERT INTO tpotensi
         (pot_nomor, pot_sal_kode, pot_cus_kode, pot_pen_nomor, pot_pend_id, pot_mspk_nomor,
          pot_nama_item, pot_harga, pot_status, user_create, date_create)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, NOW())`,
      [
        nomor,
        salKode,
        cusKode || "",
        sumber === "PENAWARAN" ? nomorSumber : null,
        sumber === "PENAWARAN" ? pendId || null : null, // ⬅ BARU
        sumber === "MAP" ? nomorSumber : null,
        namaItemFinal,
        Number(harga) || 0,
        user.kode,
      ],
    );

    await conn.commit();
    _cache.delete(POTENSI_CACHE_KEY);
    return { nomor };
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY" && err.message.includes("uq_pot_dedupe")) {
      throw new Error("Transaksi ini sudah ditandai potensial sebelumnya.");
    }
    throw err;
  } finally {
    conn.release();
  }
};

// items: [{ sumber: 'PENAWARAN'|'MAP', nomorSumber, namaItem, harga }, ...]
// Sekali transaksi, all-or-nothing — kalau satu item gagal (duplikat/nomor
// tidak ketemu), seluruh batch dibatalkan supaya user tahu persis item mana
// yang bermasalah dan tidak ada insert setengah jalan.
const setPotensiBulk = async (items, user) => {
  if (!canWritePotensi(user)) {
    throw new Error("Anda tidak memiliki akses untuk menandai potensi.");
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Tidak ada item dipilih.");
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const created = [];

    for (const it of items) {
      const { sumber, nomorSumber, pendId, namaItem, harga } = it;
      if (!sumber || !nomorSumber) {
        throw new Error(`Data tidak lengkap untuk ${nomorSumber || "-"}.`);
      }
      const namaItemFinal = namaItem || nomorSumber;

      let salKode, cusKode, perushKode, joKode;
      if (sumber === "PENAWARAN") {
        const [[h]] = await conn.query(
          `SELECT pen_sal_kode, pen_cus_kode, pen_perush_kode FROM tpenawaran_hdr WHERE pen_nomor = ? FOR UPDATE`,
          [nomorSumber],
        );
        if (!h) throw new Error(`Penawaran ${nomorSumber} tidak ditemukan.`);
        salKode = h.pen_sal_kode;
        cusKode = h.pen_cus_kode;
        perushKode = h.pen_perush_kode;
        joKode = "LL";
      } else if (sumber === "MAP") {
        const [[m]] = await conn.query(
          `SELECT mspk_sal_kode, mspk_cus_kode, mspk_perush_kode, mspk_jo_kode FROM tmemospk WHERE mspk_nomor = ? FOR UPDATE`,
          [nomorSumber],
        );
        if (!m) throw new Error(`MAP ${nomorSumber} tidak ditemukan.`);
        salKode = m.mspk_sal_kode;
        cusKode = m.mspk_cus_kode;
        perushKode = m.mspk_perush_kode;
        joKode = m.mspk_jo_kode;
      } else {
        throw new Error("Sumber tidak dikenali.");
      }

      // ⬅ DIUBAH: sama seperti setPotensi, ikut cek pot_pend_id
      const dupSql =
        sumber === "PENAWARAN"
          ? `SELECT pot_nomor FROM tpotensi
             WHERE pot_pen_nomor = ? AND pot_pend_id ${pendId ? "= ?" : "IS NULL"}
               AND pot_status <> 'BATAL' FOR UPDATE`
          : `SELECT pot_nomor FROM tpotensi
             WHERE pot_mspk_nomor = ? AND pot_status <> 'BATAL' FOR UPDATE`;
      const dupParams =
        sumber === "PENAWARAN"
          ? pendId
            ? [nomorSumber, pendId]
            : [nomorSumber]
          : [nomorSumber];

      const [[dup]] = await conn.query(dupSql, dupParams);
      if (dup)
        throw new Error(`${nomorSumber} sudah ditandai potensial sebelumnya.`);

      const nomor = await generatePotensiNomor(conn, perushKode, joKode);
      await conn.query(
        `INSERT INTO tpotensi
           (pot_nomor, pot_sal_kode, pot_cus_kode, pot_pen_nomor, pot_pend_id, pot_mspk_nomor,
            pot_nama_item, pot_harga, pot_status, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, NOW())`,
        [
          nomor,
          salKode,
          cusKode || "",
          sumber === "PENAWARAN" ? nomorSumber : null,
          sumber === "PENAWARAN" ? pendId || null : null, // ⬅ BARU
          sumber === "MAP" ? nomorSumber : null,
          namaItemFinal,
          Number(harga) || 0,
          user.kode,
        ],
      );
      created.push(nomor);
    }

    await conn.commit();
    _cache.delete(POTENSI_CACHE_KEY);
    return { created };
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY" && err.message.includes("uq_pot_dedupe")) {
      throw new Error("Transaksi ini sudah ditandai potensial sebelumnya.");
    }
    throw err;
  } finally {
    conn.release();
  }
};

const batalPotensi = async (nomor, alasan, user) => {
  if (!canWritePotensi(user)) {
    throw new Error("Anda tidak memiliki akses untuk membatalkan potensi.");
  }
  if (!alasan) throw new Error("Alasan batal wajib diisi.");

  const [[row]] = await db.query(
    `SELECT pot_status FROM tpotensi WHERE pot_nomor = ?`,
    [nomor],
  );
  if (!row) throw new Error("Data potensi tidak ditemukan.");
  if (row.pot_status === "BATAL") throw new Error("Data ini sudah dibatalkan.");

  await db.query(
    `UPDATE tpotensi
     SET pot_status = 'BATAL', pot_alasan_batal = ?, user_modified = ?, date_modified = NOW()
     WHERE pot_nomor = ?`,
    [alasan, user.kode, nomor],
  );
  _cache.delete(POTENSI_CACHE_KEY);
};

// Periode bulanan dari query (bulan 1-12 + tahun). null = semua (all time).
const parsePeriodePotensi = ({ bulan, tahun } = {}) => {
  const b = Number(bulan);
  const t = Number(tahun);
  if (
    !Number.isInteger(b) ||
    !Number.isInteger(t) ||
    b < 1 ||
    b > 12 ||
    t < 2000 ||
    t > 2100
  ) {
    return null;
  }
  const mm = String(b).padStart(2, "0");
  const lastDay = String(new Date(Date.UTC(t, b, 0)).getUTCDate()).padStart(
    2,
    "0",
  );
  return {
    key: `${t}-${mm}`,
    startDate: `${t}-${mm}-01`,
    endDate: `${t}-${mm}-${lastDay}`,
  };
};

// Resolve rantai: Penawaran → MAP (kalau sudah dikonversi) → MAP revisi
// terbaru (sampai 5 level). Dipakai di getPotensiList & getPotensiSummary
// supaya keduanya selalu konsisten nunjukin representasi TERKINI.
const POTENSI_RESOLVE_JOIN = `
  LEFT JOIN tmemospk map_from_pen
    ON p.pot_pen_nomor IS NOT NULL
    AND map_from_pen.mspk_pen_nomor = p.pot_pen_nomor
    AND map_from_pen.mspk_pen_id = p.pot_pend_id
    AND map_from_pen.mspk_aktif = 'Y'
  LEFT JOIN tmemospk map_r1 ON map_r1.mspk_referensi = COALESCE(p.pot_mspk_nomor, map_from_pen.mspk_nomor)
  LEFT JOIN tmemospk map_r2 ON map_r2.mspk_referensi = map_r1.mspk_nomor
  LEFT JOIN tmemospk map_r3 ON map_r3.mspk_referensi = map_r2.mspk_nomor
  LEFT JOIN tmemospk map_r4 ON map_r4.mspk_referensi = map_r3.mspk_nomor
  LEFT JOIN tmemospk map_r5 ON map_r5.mspk_referensi = map_r4.mspk_nomor
`;

const POTENSI_RESOLVED_NOMOR = `
  COALESCE(
    map_r5.mspk_nomor, map_r4.mspk_nomor, map_r3.mspk_nomor,
    map_r2.mspk_nomor, map_r1.mspk_nomor,
    map_from_pen.mspk_nomor, p.pot_mspk_nomor, p.pot_pen_nomor
  )
`;

const POTENSI_RESOLVED_HARGA = `
  COALESCE(
    map_r5.mspk_harga * map_r5.mspk_rencana_order,
    map_r4.mspk_harga * map_r4.mspk_rencana_order,
    map_r3.mspk_harga * map_r3.mspk_rencana_order,
    map_r2.mspk_harga * map_r2.mspk_rencana_order,
    map_r1.mspk_harga * map_r1.mspk_rencana_order,
    map_from_pen.mspk_harga * map_from_pen.mspk_rencana_order,
    p.pot_harga
  )
`;

// Data potensi + hasil resolve rantai MAP + status realisasi.
// Dihitung sekali (190-an baris), dipakai bersama oleh summary & list.
const POTENSI_CACHE_KEY = "potensi:resolved";

const loadPotensiResolved = () =>
  memo(POTENSI_CACHE_KEY, 30 * 1000, async () => {
    const [rows] = await db.query(`
      SELECT
        p.pot_nomor, p.pot_status, p.date_create, p.user_create,
        DATE_FORMAT(p.date_create, '%Y-%m') AS BlnTandai,
        DATE_FORMAT(p.date_modified, '%Y-%m') AS BlnBatal,
        p.pot_pen_nomor, p.pot_mspk_nomor,
        p.pot_harga AS HargaAsli,
        s.sal_nama, c.cus_nama,
        map_from_pen.mspk_nomor AS m0,
        map_r1.mspk_nomor AS m1, map_r2.mspk_nomor AS m2,
        map_r3.mspk_nomor AS m3, map_r4.mspk_nomor AS m4,
        map_r5.mspk_nomor AS m5,
        ${POTENSI_RESOLVED_NOMOR} AS NomorSumber,
        COALESCE(map_r5.mspk_nama, map_r4.mspk_nama, map_r3.mspk_nama,
                 map_r2.mspk_nama, map_r1.mspk_nama, map_from_pen.mspk_nama,
                 p.pot_nama_item) AS pot_nama_item,
        (${POTENSI_RESOLVED_HARGA}) AS pot_harga,
        IF(p.pot_mspk_nomor IS NOT NULL OR map_from_pen.mspk_nomor IS NOT NULL,
           'MAP', 'PENAWARAN') AS Sumber
      FROM tpotensi p
      LEFT JOIN tsales s ON s.sal_kode = p.pot_sal_kode
      LEFT JOIN tcustomer c ON c.cus_kode = p.pot_cus_kode
      ${POTENSI_RESOLVE_JOIN}
    `);

    const memoNos = new Set();
    const penNos = new Set();
    for (const r of rows) {
      for (const n of [r.pot_mspk_nomor, r.m0, r.m1, r.m2, r.m3, r.m4, r.m5]) {
        if (n) memoNos.add(n);
      }
      if (r.pot_pen_nomor && !r.m0) penNos.add(r.pot_pen_nomor);
    }

    const memoReal = new Set();
    if (memoNos.size) {
      const list = [...memoNos];
      const [found] = await db.query(
        `SELECT so_memo AS n FROM tsalesorder
          WHERE so_aktif = 'Y' AND so_memo IN (?)
         UNION
         SELECT spk_memo AS n FROM tspk
          WHERE spk_aktif = 'Y' AND spk_memo IN (?)`,
        [list, list],
      );
      for (const f of found) memoReal.add(f.n);
    }

    const penReal = new Set();
    if (penNos.size) {
      const list = [...penNos];
      const [found] = await db.query(
        `SELECT spk_pen_nomor AS n FROM tspk
          WHERE spk_aktif = 'Y' AND spk_pen_nomor IN (?)
         UNION
         SELECT so_pen_nomor AS n FROM tsalesorder
          WHERE so_aktif = 'Y' AND so_pen_nomor IN (?)`,
        [list, list],
      );
      for (const f of found) penReal.add(f.n);
    }

    return rows.map((r) => {
      const adaMemoReal = [
        r.pot_mspk_nomor,
        r.m0,
        r.m1,
        r.m2,
        r.m3,
        r.m4,
        r.m5,
      ].some((n) => n && memoReal.has(n));
      const adaPenReal =
        !!r.pot_pen_nomor && !r.m0 && penReal.has(r.pot_pen_nomor);
      return {
        ...r,
        pot_harga: Number(r.pot_harga) || 0,
        HargaAsli: Number(r.HargaAsli) || 0,
        IsRealisasi: adaMemoReal || adaPenReal ? 1 : 0,
      };
    });
  });

// SEMUA data — tanpa filter sal_kode. Tanpa bulan/tahun = all time.
// Dengan bulan/tahun: potensi dihitung per bulan DITANDAI; batal per bulan DIBATALKAN.
const getPotensiSummary = async (user, { bulan, tahun } = {}) => {
  if (!canViewPotensi(user)) return null;

  const periode = parsePeriodePotensi({ bulan, tahun });
  const rows = await loadPotensiResolved();
  let jmlItem = 0;
  let totalPotensi = 0;
  let totalRealisasi = 0;
  let totalBatal = 0;

  for (const r of rows) {
    if (r.pot_status === "BATAL") {
      if (periode && r.BlnBatal !== periode.key) continue;
      totalBatal += r.HargaAsli;
      continue;
    }
    if (periode && r.BlnTandai !== periode.key) continue;
    if (r.IsRealisasi) {
      totalRealisasi += r.pot_harga;
    } else {
      jmlItem += 1;
      totalPotensi += r.pot_harga;
    }
  }
  return { jmlItem, totalPotensi, totalRealisasi, totalBatal };
};

const getPotensiList = async (
  user,
  { limit = 20, offset = 0, bulan, tahun } = {},
) => {
  if (!canViewPotensi(user)) return { items: [], total: 0 };

  const periode = parsePeriodePotensi({ bulan, tahun });
  const rows = await loadPotensiResolved();
  const aktif = rows
    .filter(
      (r) =>
        r.pot_status !== "BATAL" &&
        !r.IsRealisasi &&
        (!periode || r.BlnTandai === periode.key),
    )
    .sort((a, b) => new Date(b.date_create) - new Date(a.date_create));

  const items = aktif
    .slice(Number(offset), Number(offset) + Number(limit))
    .map((r) => ({
      pot_nomor: r.pot_nomor,
      pot_status: r.pot_status,
      date_create: r.date_create,
      user_create: r.user_create,
      sal_nama: r.sal_nama,
      cus_nama: r.cus_nama,
      NomorSumber: r.NomorSumber,
      pot_nama_item: r.pot_nama_item,
      pot_harga: r.pot_harga,
      Sumber: r.Sumber,
      IsRealisasi: r.IsRealisasi,
    }));

  return { items, total: aktif.length };
};

const getPotensiBatalList = async (
  user,
  { startDate, endDate, bulan, tahun, limit = 20, offset = 0 } = {},
) => {
  if (!canViewPotensi(user)) return { items: [], total: 0 };

  // bulan/tahun menimpa startDate/endDate (filter berdasarkan tanggal batal)
  const periode = parsePeriodePotensi({ bulan, tahun });
  if (periode) {
    startDate = periode.startDate;
    endDate = periode.endDate;
  }

  const params = [];
  let dateFilter = "";
  if (startDate && endDate) {
    dateFilter = "AND p.date_modified >= ? AND p.date_modified <= ?";
    params.push(startDate, `${endDate} 23:59:59`);
  }

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM tpotensi p WHERE p.pot_status = 'BATAL' ${dateFilter}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT
       p.pot_nomor, p.pot_nama_item, p.pot_harga, p.pot_alasan_batal,
       p.date_create, p.date_modified AS TanggalBatal,
       p.user_create, p.user_modified,
       s.sal_nama, c.cus_nama,
       IFNULL(p.pot_pen_nomor, p.pot_mspk_nomor) AS NomorSumber,
       IF(p.pot_pen_nomor IS NOT NULL, 'PENAWARAN', 'MAP') AS Sumber
     FROM tpotensi p
     LEFT JOIN tsales s ON s.sal_kode = p.pot_sal_kode
     LEFT JOIN tcustomer c ON c.cus_kode = p.pot_cus_kode
     WHERE p.pot_status = 'BATAL' ${dateFilter}
     ORDER BY p.date_modified DESC
     LIMIT ? OFFSET ?`,
    [...params, Number(limit), Number(offset)],
  );

  return { items: rows, total: Number(total) };
};

// ══════════════════════════════════════════════
// PROYEKSI INKASO (Marketing) — invoice jatuh tempo yang masih ada sisa
// ══════════════════════════════════════════════

// Sisa tagihan per baris piutang_debet `p` (dipakai untuk set kecil/1 invoice)
const INKASO_SISA_CORR = `
  (IFNULL((
      SELECT pd2.debet
      FROM piutang_debet pd2
      WHERE pd2.nota = (SELECT tf.invf_taknormal FROM tinv_flag tf WHERE tf.invf_normal = p.nota LIMIT 1)
        AND pd2.is_writeoff = 0
      LIMIT 1
    ), p.debet) - IFNULL((
    SELECT SUM(kd.kredit)
    FROM piutang_kredit_detail kd
    INNER JOIN piutang_kredit_header kh ON kh.nomor = kd.nomor
    WHERE kd.nota = IFNULL(
      (SELECT tf.invf_taknormal FROM tinv_flag tf WHERE tf.invf_normal = p.nota LIMIT 1),
      p.nota
    )
  ), 0))
`;

// Sisa <= toleransi dianggap lunas (sama dengan Rekap Piutang)
const INKASO_TOL = 1000;

// Sales invoice: dari SPK/SO di detail invoice, fallback ke sales customer
// (sama dengan atribusi Target Collection). Butuh alias p dan c (tcustomer).
const INKASO_SAL_CORR = `
  IFNULL((
    SELECT MAX(COALESCE(s.spk_sal_kode, so.so_sal_kode))
    FROM tinv_dtl d
    LEFT JOIN tspk s ON s.spk_nomor = d.invd_spk_nomor
    LEFT JOIN tsalesorder so ON so.so_nomor = d.invd_spk_nomor
    WHERE d.invd_inv_nomor = p.nota
  ), c.cus_sales)
`;

const INKASO_VALID_FILTER = `
  AND p.is_writeoff = 0
  AND (p.flag = 0 OR EXISTS (SELECT 1 FROM tinv_flag tf WHERE tf.invf_normal = p.nota))
  ${PILIH_NORMAL_FILTER}
`;

const generateInkasoNomor = async (conn) => {
  const [[row]] = await conn.query(
    `SELECT IFNULL(MAX(CAST(SUBSTR(pik_nomor, LENGTH(pik_nomor) - 5) AS UNSIGNED)), 0) AS max_val
     FROM tproyeksi_inkaso
     WHERE pik_nomor LIKE 'INK_%'
     FOR UPDATE`,
  );
  return `INK_${String(Number(row.max_val) + 1).padStart(6, "0")}`;
};

// Invoice jatuh tempo yang masih ada sisa & belum ditandai (SEMUA sales)
const getInkasoSourceOptions = async (
  user,
  { namaCustomer, salKode, limit = 100, offset = 0 } = {},
) => {
  if (!canViewPotensi(user)) return { items: [], total: 0, salesSummary: [] };

  const params = [];
  let custFilter = "";
  if (namaCustomer) {
    custFilter = "AND src.CusNama LIKE ?";
    params.push(`%${namaCustomer}%`);
  }
  let salFilter = "";
  if (salKode) {
    salFilter = "AND src.SalKode = ?";
    params.push(salKode);
  }

  // Set-based (satu kali scan kredit) karena menghitung seluruh invoice
  // jatuh tempo; subquery korelasi di sini akan lambat.
  const innerSql = `
    SELECT src.*, s.sal_nama AS SalNama
    FROM (
      SELECT
        p.nota AS Nota,
        IFNULL(tfm.taknormal, p.nota) AS NotaTampil,
        DATE_FORMAT(p.tanggal, '%d-%m-%Y') AS Tanggal,
        DATE_FORMAT(p.tanggal_tempo, '%d-%m-%Y') AS Tempo,
        DATEDIFF(CURDATE(), p.tanggal_tempo) AS TerlambatHari,
        p.customer AS CusKode,
        c.cus_nama AS CusNama,
        ${INKASO_SAL_CORR} AS SalKode,
        p.debet AS Nominal,
        IFNULL(kr.kredit, 0) AS Terbayar,
        (p.debet - IFNULL(kr.kredit, 0)) AS Sisa
      FROM piutang_debet p
      INNER JOIN tcustomer c ON c.cus_kode = p.customer
      LEFT JOIN (
        SELECT invf_normal, MIN(invf_taknormal) AS taknormal
        FROM tinv_flag GROUP BY invf_normal
      ) tfm ON tfm.invf_normal = p.nota
      LEFT JOIN (
        SELECT kd.nota, SUM(kd.kredit) AS kredit
        FROM piutang_kredit_detail kd
        INNER JOIN piutang_kredit_header kh ON kh.nomor = kd.nomor
        GROUP BY kd.nota
      ) kr ON kr.nota = IFNULL(tfm.taknormal, p.nota)
      WHERE p.tanggal_tempo < CURDATE()
        ${INKASO_VALID_FILTER}
        AND (p.debet - IFNULL(kr.kredit, 0)) > 0
        AND NOT EXISTS (
          SELECT 1 FROM tproyeksi_inkaso k
          WHERE k.pik_nota = p.nota AND k.pik_status <> 'BATAL'
        )
    ) src
    LEFT JOIN tsales s ON s.sal_kode = src.SalKode
    WHERE 1=1 ${custFilter} ${salFilter}
  `;

  // Urut per sales (tanpa sales di paling bawah) → customer → paling telat dulu,
  // supaya baris satu sales selalu berurutan di semua halaman.
  const [rows] = await db.query(
    `${innerSql}
     ORDER BY (s.sal_nama IS NULL), s.sal_nama, src.SalKode, src.CusNama,
              src.TerlambatHari DESC, src.Nota
     LIMIT ? OFFSET ?`,
    [...params, Number(limit), Number(offset)],
  );

  // Ringkasan per sales hanya dihitung di halaman pertama (scan penuh sekali saja)
  let total;
  let salesSummary = [];
  if (Number(offset) === 0) {
    const [sumRows] = await db.query(
      `SELECT x.SalKode, x.SalNama, COUNT(*) AS jml, SUM(x.Sisa) AS total
       FROM (${innerSql}) x
       GROUP BY x.SalKode, x.SalNama
       ORDER BY (x.SalNama IS NULL), x.SalNama`,
      params,
    );
    salesSummary = sumRows.map((r) => ({
      SalKode: r.SalKode,
      SalNama: r.SalNama,
      jml: Number(r.jml),
      total: Number(r.total),
    }));
    total = salesSummary.reduce((s, r) => s + r.jml, 0);
  }

  return { items: rows, total, salesSummary };
};

// items: [{ nota, tglTarget?, catatan? }] — all-or-nothing
const setInkasoBulk = async (items, user) => {
  if (!canWritePotensi(user)) {
    throw new Error(
      "Anda tidak memiliki akses untuk menandai proyeksi inkaso.",
    );
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Tidak ada invoice dipilih.");
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const created = [];

    for (const it of items) {
      const nota = String(it.nota || "").trim();
      if (!nota) throw new Error("Nomor invoice wajib diisi.");

      const tglTarget = it.tglTarget ? String(it.tglTarget).slice(0, 10) : null;
      if (tglTarget && !/^\d{4}-\d{2}-\d{2}$/.test(tglTarget)) {
        throw new Error(`Tanggal target untuk ${nota} tidak valid.`);
      }
      const catatan = String(it.catatan || "").slice(0, 255);

      // Nominal, sales, dan status jatuh tempo SELALU dihitung ulang di server
      const [[inv]] = await conn.query(
        `SELECT
           p.nota AS Nota,
           p.customer AS CusKode,
           DATEDIFF(CURDATE(), p.tanggal_tempo) AS Telat,
           ${INKASO_SAL_CORR} AS SalKode,
           ${INKASO_SISA_CORR} AS Sisa
         FROM piutang_debet p
         LEFT JOIN tcustomer c ON c.cus_kode = p.customer
         WHERE p.nota = ? ${INKASO_VALID_FILTER}`,
        [nota],
      );
      if (!inv) throw new Error(`Invoice ${nota} tidak ditemukan.`);
      if (Number(inv.Sisa) <= INKASO_TOL) {
        throw new Error(`Invoice ${nota} sudah lunas.`);
      }

      const [[dup]] = await conn.query(
        `SELECT pik_nomor FROM tproyeksi_inkaso
         WHERE pik_nota = ? AND pik_status <> 'BATAL' FOR UPDATE`,
        [nota],
      );
      if (dup) {
        throw new Error(`Invoice ${nota} sudah ditandai proyeksi inkaso.`);
      }

      const nomor = await generateInkasoNomor(conn);
      await conn.query(
        `INSERT INTO tproyeksi_inkaso
           (pik_nomor, pik_nota, pik_sal_kode, pik_cus_kode, pik_nominal,
            pik_tgl_target, pik_catatan, pik_status, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, NOW())`,
        [
          nomor,
          nota,
          inv.SalKode || "",
          inv.CusKode || "",
          Number(inv.Sisa),
          tglTarget,
          catatan,
          user.kode,
        ],
      );
      created.push(nomor);
    }

    await conn.commit();
    return { created };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

const batalInkaso = async (nomor, alasan, user) => {
  if (!canWritePotensi(user)) {
    throw new Error(
      "Anda tidak memiliki akses untuk membatalkan proyeksi inkaso.",
    );
  }
  if (!alasan || !String(alasan).trim()) {
    throw new Error("Alasan batal wajib diisi.");
  }

  const [[row]] = await db.query(
    `SELECT pik_status FROM tproyeksi_inkaso WHERE pik_nomor = ?`,
    [nomor],
  );
  if (!row) throw new Error("Data proyeksi inkaso tidak ditemukan.");
  if (row.pik_status === "BATAL") throw new Error("Data ini sudah dibatalkan.");

  await db.query(
    `UPDATE tproyeksi_inkaso
     SET pik_status = 'BATAL', pik_alasan_batal = ?, user_modified = ?, date_modified = NOW()
     WHERE pik_nomor = ?`,
    [String(alasan).trim().slice(0, 255), user.kode, nomor],
  );
};

// Ringkasan + daftar per sales (semua sales, tanpa filter kepemilikan)
const getInkasoDashboard = async (user) => {
  if (!canViewPotensi(user)) return null;

  const [rows] = await db.query(
    `SELECT
       k.pik_nomor AS Nomor,
       k.pik_nota AS Nota,
       k.pik_sal_kode AS SalKode,
       s.sal_nama AS SalNama,
       k.pik_cus_kode AS CusKode,
       c.cus_nama AS CusNama,
       k.pik_nominal AS NominalAwal,
       DATE_FORMAT(p.tanggal, '%d-%m-%Y') AS Tanggal,
       DATE_FORMAT(p.tanggal_tempo, '%d-%m-%Y') AS Tempo,
       DATEDIFF(CURDATE(), p.tanggal_tempo) AS TerlambatHari,
       DATE_FORMAT(k.pik_tgl_target, '%Y-%m-%d') AS TglTarget,
       k.pik_catatan AS Catatan,
       k.user_create AS UserCreate,
       k.date_create AS DateCreate,
       ${INKASO_SISA_CORR} AS Sisa
     FROM tproyeksi_inkaso k
     INNER JOIN piutang_debet p ON p.nota = k.pik_nota
       ${INKASO_VALID_FILTER}
     LEFT JOIN tcustomer c ON c.cus_kode = k.pik_cus_kode
     LEFT JOIN tsales s ON s.sal_kode = k.pik_sal_kode
     WHERE k.pik_status <> 'BATAL'`,
  );

  const [[batal]] = await db.query(
    `SELECT IFNULL(SUM(pik_nominal), 0) AS TotalBatal
     FROM tproyeksi_inkaso WHERE pik_status = 'BATAL'`,
  );

  const summary = {
    jmlItem: 0,
    totalProyeksi: 0,
    totalRealisasi: 0,
    totalBatal: Number(batal.TotalBatal) || 0,
  };
  const grup = new Map();

  for (const r of rows) {
    const nominal = Number(r.NominalAwal) || 0;
    const sisa = Number(r.Sisa) || 0;
    const terealisasi = Math.min(nominal, Math.max(nominal - sisa, 0));
    summary.totalRealisasi += terealisasi;
    if (sisa <= INKASO_TOL) continue; // sudah lunas → keluar dari daftar aktif

    summary.jmlItem += 1;
    summary.totalProyeksi += sisa;

    const key = r.SalKode || "";
    if (!grup.has(key)) {
      grup.set(key, {
        salKode: key,
        salNama: r.SalNama || "(Tanpa Sales)",
        jmlItem: 0,
        totalSisa: 0,
        totalTerealisasi: 0,
        items: [],
      });
    }
    const g = grup.get(key);
    g.jmlItem += 1;
    g.totalSisa += sisa;
    g.totalTerealisasi += terealisasi;
    g.items.push({
      nomor: r.Nomor,
      nota: r.Nota,
      cusKode: r.CusKode,
      cusNama: r.CusNama,
      tanggal: r.Tanggal,
      tempo: r.Tempo,
      terlambatHari: Number(r.TerlambatHari) || 0,
      nominalAwal: nominal,
      sisa,
      terealisasi,
      tglTarget: r.TglTarget,
      catatan: r.Catatan,
      userCreate: r.UserCreate,
      dateCreate: r.DateCreate,
    });
  }

  const bySales = [...grup.values()]
    .map((g) => ({
      ...g,
      items: g.items.sort((a, b) => b.terlambatHari - a.terlambatHari),
    }))
    .sort((a, b) => b.totalSisa - a.totalSisa);

  return { summary, bySales };
};

const getInkasoBatalList = async (user, { limit = 20, offset = 0 } = {}) => {
  if (!canViewPotensi(user)) return { items: [], total: 0 };

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM tproyeksi_inkaso WHERE pik_status = 'BATAL'`,
  );
  const [rows] = await db.query(
    `SELECT
       k.pik_nomor AS Nomor, k.pik_nota AS Nota, k.pik_nominal AS Nominal,
       k.pik_alasan_batal AS AlasanBatal, k.date_create AS DateCreate,
       k.date_modified AS TanggalBatal, k.user_create AS UserCreate,
       k.user_modified AS UserModified,
       s.sal_nama AS SalNama, c.cus_nama AS CusNama
     FROM tproyeksi_inkaso k
     LEFT JOIN tsales s ON s.sal_kode = k.pik_sal_kode
     LEFT JOIN tcustomer c ON c.cus_kode = k.pik_cus_kode
     WHERE k.pik_status = 'BATAL'
     ORDER BY k.date_modified DESC
     LIMIT ? OFFSET ?`,
    [Number(limit), Number(offset)],
  );
  return { items: rows, total: Number(total) };
};

// ══════════════════════════════════════════════
// DASHBOARD MARKETING — TAMBAHAN
// ══════════════════════════════════════════════

// 1. Achievement Ringkas — reuse getByDivisi + getBySales, filter Urut=1
const getAchievementSummary = async (user, tahun, bulanAwal, bulanAkhir) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;

  const thn = tahun || new Date().getFullYear();
  const bAwal = bulanAwal || new Date().getMonth() + 1;
  const bAkhir = bulanAkhir || new Date().getMonth() + 1;

  const [byDivisi, bySalesRaw] = await Promise.all([
    targetVsAchievementService.getByDivisi(thn, bAwal, bAkhir),
    targetVsAchievementService.getBySales(thn, bAwal, bAkhir),
  ]);

  const bySalesOnly = bySalesRaw.filter((r) => Number(r.Urut) === 1);
  const sortedByAch = [...bySalesOnly].sort(
    (a, b) => Number(b.Ach || 0) - Number(a.Ach || 0),
  );

  const totalTarget = byDivisi.reduce((s, r) => s + Number(r.Target || 0), 0);
  const totalRealisasi = byDivisi.reduce(
    (s, r) => s + Number(r.Realisasi || 0),
    0,
  );

  return {
    totalTarget,
    totalRealisasi,
    totalAch: totalTarget > 0 ? (totalRealisasi / totalTarget) * 100 : 0,
    byDivisi,
    topSales: sortedByAch.slice(0, 5),
    bottomSales: sortedByAch.slice(-5).reverse(),
  };
};

// 2. Growth YoY — reuse getSalesPerformance apa adanya
const getGrowthYoy = async (user, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const thn = tahun || new Date().getFullYear();
  const rows = await targetVsAchievementService.getSalesPerformance(thn);
  return rows.map((r) => ({
    bulan: r.bulan,
    namaBulan: r.nama_bulan,
    aktual: Number(r.aktual) || 0,
    ly: Number(r.ly) || 0,
    yoy: Number(r.yoy) || 0,
    runAktual: Number(r.run_aktual) || 0,
    runYoy: Number(r.run_yoy) || 0,
    runGrowthPersen: Number(r.run_growth_persen) || 0,
    persenProyeksi: Number(r.persen_proyeksi) || 0,
  }));
};

// 3. Funnel Penawaran → Realisasi (+ Batal/Confirm), summarize per divisi
const getPenawaranFunnel = async (user, bulan, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;

  const rows = await rekapPenawaranService.getRekap({ bulan, tahun });

  const byDivisi = {};
  for (const r of rows) {
    const key = r.Divisi;
    if (!byDivisi[key]) {
      byDivisi[key] = {
        Divisi: key,
        JmlPenawaran: 0,
        Nominal: 0,
        Realisasi: 0,
        Batal: 0,
        Confirm: 0,
      };
    }
    byDivisi[key].JmlPenawaran += Number(r.JmlPenawaran || 0);
    byDivisi[key].Nominal += Number(r.Nominal || 0);
    byDivisi[key].Realisasi += Number(r.Realisasi || 0);
    byDivisi[key].Batal += Number(r.Batal || 0);
    byDivisi[key].Confirm += Number(r.Confirm || 0);
  }

  const result = Object.values(byDivisi).map((d) => ({
    ...d,
    PresentaseRealisasi:
      d.Nominal > 0 ? Math.round((d.Realisasi / d.Nominal) * 10000) / 100 : 0,
    PresentaseBatal:
      d.Nominal > 0 ? Math.round((d.Batal / d.Nominal) * 10000) / 100 : 0,
    PresentaseConfirm:
      d.Nominal > 0 ? Math.round((d.Confirm / d.Nominal) * 10000) / 100 : 0,
  }));

  const grandTotal = result.reduce(
    (acc, d) => ({
      Nominal: acc.Nominal + d.Nominal,
      Realisasi: acc.Realisasi + d.Realisasi,
      Batal: acc.Batal + d.Batal,
      Confirm: acc.Confirm + d.Confirm,
    }),
    { Nominal: 0, Realisasi: 0, Batal: 0, Confirm: 0 },
  );

  return { byDivisi: result, grandTotal };
};

// ── Realisasi Penawaran — histori bulanan per divisi (12 bulan). GARMEN
// dipisah PREMIUM/MEDIUM berdasarkan tpenawaran_hdr.pen_tipe. Per bulan
// dihitung jumlah item & nilai (pend_harga * pend_qty) per status.
const getRealisasiPenawaranBulanan = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const sql = `
    -- OPEN & BATAL: per baris seperti sebelumnya
    SELECT
      DATE_FORMAT(r.tanggal, '%Y-%m') AS Bulan,
      CASE
        WHEN r.divisi = 'GARMEN' AND UPPER(IFNULL(h.pen_tipe, '')) = 'PREMIUM' THEN 'GARMEN PREMIUM'
        WHEN r.divisi = 'GARMEN' AND UPPER(IFNULL(h.pen_tipe, '')) = 'MEDIUM' THEN 'GARMEN MEDIUM'
        WHEN r.divisi = 'GARMEN' THEN 'GARMEN LAINNYA'
        ELSE r.divisi
      END AS DivisiGroup,
      IF(d.pend_status = '', 'OPEN', d.pend_status) AS Status,
      COUNT(*) AS JmlItem,
      SUM(d.pend_harga * d.pend_qty) AS Nilai
    FROM rekappenawaran r
    INNER JOIN tpenawaran_hdr h ON h.pen_nomor = r.Nomor
    INNER JOIN tpenawaran_dtl d ON d.pend_pen_nomor = r.Nomor
    WHERE r.tanggal >= DATE_SUB(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL 11 MONTH)
      AND r.tanggal <= CURDATE()
      AND d.pend_batal NOT LIKE 'HANYA ALTERNATIF%'
      AND d.pend_status <> 'CLOSE'
    GROUP BY Bulan, DivisiGroup, Status

    UNION ALL

    -- CLOSE: dedup per (nomor, nama_barang, ukuran) — alternatif harga
    -- untuk item yang sama dihitung SATU KALI saja (yang closed).
    -- Hanya dihitung kalau nomor penawaran itu punya MAP/SO real
    -- (bukan close manual tanpa realisasi).
    SELECT
      DATE_FORMAT(r.tanggal, '%Y-%m') AS Bulan,
      CASE
        WHEN r.divisi = 'GARMEN' AND UPPER(IFNULL(h.pen_tipe, '')) = 'PREMIUM' THEN 'GARMEN PREMIUM'
        WHEN r.divisi = 'GARMEN' AND UPPER(IFNULL(h.pen_tipe, '')) = 'MEDIUM' THEN 'GARMEN MEDIUM'
        WHEN r.divisi = 'GARMEN' THEN 'GARMEN LAINNYA'
        ELSE r.divisi
      END AS DivisiGroup,
      'CLOSE' AS Status,
      COUNT(*) AS JmlItem,
      SUM(dc.NilaiClose) AS Nilai
    FROM rekappenawaran r
    INNER JOIN tpenawaran_hdr h ON h.pen_nomor = r.Nomor
    INNER JOIN (
      SELECT pend_pen_nomor, pend_nama_barang, pend_ukuran,
        MAX(CASE WHEN pend_status = 'CLOSE' THEN pend_harga * pend_qty END) AS NilaiClose,
        MAX(CASE WHEN pend_status = 'CLOSE' THEN 1 ELSE 0 END) AS IsClose
      FROM tpenawaran_dtl
      WHERE pend_batal NOT LIKE 'HANYA ALTERNATIF%'
      GROUP BY pend_pen_nomor, pend_nama_barang, pend_ukuran
    ) dc ON dc.pend_pen_nomor = r.Nomor AND dc.IsClose = 1
    INNER JOIN (
      SELECT mspk_pen_nomor AS pen_nomor FROM tmemospk
        WHERE mspk_aktif = 'Y' AND mspk_pen_nomor IS NOT NULL AND mspk_pen_nomor <> ''
      UNION
      SELECT spk_pen_nomor AS pen_nomor FROM tspk
        WHERE spk_aktif = 'Y' AND spk_pen_nomor IS NOT NULL AND spk_pen_nomor <> ''
      UNION
      SELECT so_pen_nomor AS pen_nomor FROM tsalesorder
        WHERE so_aktif = 'Y' AND so_pen_nomor IS NOT NULL AND so_pen_nomor <> ''
    ) mapso ON mapso.pen_nomor = r.Nomor
    WHERE r.tanggal >= DATE_SUB(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL 11 MONTH)
      AND r.tanggal <= CURDATE()
    GROUP BY Bulan, DivisiGroup
  `;
  const [rows] = await db.query(sql);

  // Susun ke bentuk: [{ divisi, bulanan: [{Bulan, statuses:{OPEN,CLOSE,BATAL}, totalItem, totalNilai}] }]
  const byDivisi = {};
  const byTotal = {}; // ⬅ agregat semua divisi, per bulan+status

  for (const row of rows) {
    const { DivisiGroup, Bulan, Status, JmlItem, Nilai } = row;
    const jml = Number(JmlItem) || 0;
    const nilai = Number(Nilai) || 0;

    if (!byDivisi[DivisiGroup]) byDivisi[DivisiGroup] = {};
    if (!byDivisi[DivisiGroup][Bulan]) {
      byDivisi[DivisiGroup][Bulan] = {
        Bulan,
        statuses: {},
        totalItem: 0,
        totalNilai: 0,
      };
    }
    const bucket = byDivisi[DivisiGroup][Bulan];
    bucket.statuses[Status] = { JmlItem: jml, Nilai: nilai };
    bucket.totalItem += jml;
    bucket.totalNilai += nilai;

    // Akumulasi ke Total
    if (!byTotal[Bulan])
      byTotal[Bulan] = { Bulan, statuses: {}, totalItem: 0, totalNilai: 0 };
    if (!byTotal[Bulan].statuses[Status])
      byTotal[Bulan].statuses[Status] = { JmlItem: 0, Nilai: 0 };
    byTotal[Bulan].statuses[Status].JmlItem += jml;
    byTotal[Bulan].statuses[Status].Nilai += nilai;
    byTotal[Bulan].totalItem += jml;
    byTotal[Bulan].totalNilai += nilai;
  }

  const months = [];
  const now = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
    );
  }

  const result = Object.keys(byDivisi)
    .sort()
    .map((divisi) => ({
      divisi,
      bulanan: months.map(
        (m) =>
          byDivisi[divisi][m] || {
            Bulan: m,
            statuses: {},
            totalItem: 0,
            totalNilai: 0,
          },
      ),
    }));

  // Sisipkan card Total di paling depan
  result.unshift({
    divisi: "TOTAL SEMUA DIVISI",
    bulanan: months.map(
      (m) =>
        byTotal[m] || { Bulan: m, statuses: {}, totalItem: 0, totalNilai: 0 },
    ),
  });

  return result;
};

// 4. Funnel MAP → Realisasi, summarize per divisi
const getMapFunnel = async (user, bulan, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const rows = await rekapMapService.getRekap({ bulan, tahun });

  const byDivisi = {};
  for (const r of rows) {
    const key = r.Divisi;
    if (!byDivisi[key]) {
      byDivisi[key] = { Divisi: key, JmlMAP: 0, Nominal: 0, Realisasi: 0 };
    }
    byDivisi[key].JmlMAP += Number(r.JmlMAP || 0);
    byDivisi[key].Nominal += Number(r.Nominal || 0);
    byDivisi[key].Realisasi += Number(r.Realisasi || 0);
  }

  return Object.values(byDivisi).map((d) => ({
    ...d,
    Presentase:
      d.Nominal > 0 ? Math.round((d.Realisasi / d.Nominal) * 10000) / 100 : 0,
  }));
};

// 5. Proyeksi vs Realisasi — reuse getBrowse, summarize + top-N gap customer
const getProyeksiVsRealisasiSummary = async (
  user,
  startDate,
  endDate,
  page = 1,
  limit = 20,
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;

  const dStart =
    startDate ||
    new Date(new Date().getFullYear(), new Date().getMonth(), 1)
      .toISOString()
      .substring(0, 10);
  const dEnd = endDate || new Date().toISOString().substring(0, 10);

  const rows = await proyeksiVsRealisasiService.getBrowse(dStart, dEnd);

  const totalMemo = rows.reduce((s, r) => s + (r.TotalMemo || 0), 0);
  const totalRealisasiMemo = rows.reduce(
    (s, r) => s + (r.RealisasiMemo || 0),
    0,
  );
  const totalRealisasiAll = rows.reduce((s, r) => s + (r.RealisasiAll || 0), 0);

  const withGap = rows
    .map((r) => ({
      CusKode: r.CUS_KODE ?? r.CusKode,
      CusNama: r.CUS_NAMA ?? r.CusNama,
      JoKode: r.JO_KODE ?? r.JoKode,
      JoNama: r.JO_NAMA ?? r.JoNama,
      TotalMemo: r.TotalMemo || r.TOTAL_MEMO || 0,
      RealisasiMemo: r.RealisasiMemo ?? r.REALISASI_MEMO ?? null,
      gap:
        (r.TotalMemo || r.TOTAL_MEMO || 0) -
        (r.RealisasiMemo || r.REALISASI_MEMO || 0),
    }))
    .filter((r) => r.gap > 0)
    .sort((a, b) => b.gap - a.gap);

  const start = (page - 1) * limit;
  const paged = withGap.slice(start, start + limit);

  return {
    totalMemo,
    totalRealisasiMemo,
    totalRealisasiAll,
    gapCustomer: paged,
    totalGapCount: withGap.length,
    hasMore: start + limit < withGap.length,
  };
};

// 6. Pipeline Menggantung (Memo belum SPK + Penawaran belum Memo/SPK) —
// reuse getProyeksi mode 1
const getPipelineMenggantung = async (
  user,
  startDate,
  endDate,
  page = 1,
  limit = 20,
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;

  const dStart =
    startDate ||
    new Date(new Date().getFullYear(), new Date().getMonth(), 1)
      .toISOString()
      .substring(0, 10);
  const dEnd = endDate || new Date().toISOString().substring(0, 10);

  const rows = await proyeksiBulananService.getProyeksi(dStart, dEnd);
  const totalNilai = rows.reduce((s, r) => s + Number(r.Jumlah || 0), 0);
  const sorted = [...rows].sort(
    (a, b) => Number(b.Jumlah || 0) - Number(a.Jumlah || 0),
  );

  const start = (page - 1) * limit;
  const paged = sorted.slice(start, start + limit).map((r) => ({
    Customer: r.Customer,
    NamaSpk: r.NamaSpk,
    Sales: r.Sales,
    Divisi: r.Divisi,
    Jumlah: Number(r.Jumlah) || 0,
  }));

  return {
    totalItem: rows.length,
    totalNilai,
    items: paged,
    hasMore: start + limit < sorted.length,
  };
};

// 7. Achievement per bulan (12 bulan) — untuk kolom "Growth vs Achievement"
// di panel Growth YoY. Reuse getByDivisi per bulan, agregasi Target/Realisasi.
const getAchievementMonthly = async (user, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const thn = tahun || new Date().getFullYear();
  const months = Array.from({ length: 12 }, (_, i) => i + 1);

  const results = await Promise.all(
    months.map((m) => targetVsAchievementService.getByDivisi(thn, m, m)),
  );

  return months.map((m, idx) => {
    const rows = results[idx] || [];
    const target = rows.reduce((s, r) => s + Number(r.Target || 0), 0);
    const realisasi = rows.reduce((s, r) => s + Number(r.Realisasi || 0), 0);
    return {
      bulan: m,
      target,
      realisasi,
      ach: target > 0 ? (realisasi / target) * 100 : 0,
    };
  });
};

// ── Dashboard Piutang (AR) ──
const PIUTANG_JOINS = `
  LEFT JOIN (
    SELECT invf_normal, MIN(invf_taknormal) AS taknormal
    FROM tinv_flag GROUP BY invf_normal
  ) tfm ON tfm.invf_normal = p.nota
  LEFT JOIN (
    SELECT kd.nota, SUM(kd.kredit) AS kredit
    FROM piutang_kredit_detail kd
    INNER JOIN piutang_kredit_header kh ON kh.nomor = kd.nomor
    GROUP BY kd.nota
  ) kr ON kr.nota = IFNULL(tfm.taknormal, p.nota)
`;
const PIUTANG_WHERE = `
  p.is_writeoff = 0
  AND (p.flag = 0 OR tfm.invf_normal IS NOT NULL)
`;
const PIUTANG_SISA = "(p.debet - IFNULL(kr.kredit, 0))";
const PIUTANG_ALLOWED = ["FINANCE", "DIREKSI", "OWNER", "AUDIT", "EDP", "IT"];

const getPiutangDashboard = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!PIUTANG_ALLOWED.includes(bagian)) return null;

  const [[sumRows], [top5], [terimaRows], [trend]] = await Promise.all([
    db.query(`
      SELECT
        IFNULL(SUM(p.debet), 0) AS TotalDebet,
        IFNULL(SUM(IFNULL(kr.kredit, 0)), 0) AS TotalKredit,
        IFNULL(SUM(${PIUTANG_SISA}), 0) AS TotalOutstanding,
        IFNULL(SUM(CASE WHEN DATE_FORMAT(p.tanggal, '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')
              THEN p.debet ELSE 0 END), 0) AS InvoiceBulanIni,
        IFNULL(SUM(CASE WHEN p.tanggal_tempo < CURDATE() AND ${PIUTANG_SISA} > 0
              THEN 1 ELSE 0 END), 0) AS OverdueTotal
      FROM piutang_debet p
      ${PIUTANG_JOINS}
      WHERE ${PIUTANG_WHERE}
    `),
    db.query(`
      SELECT c.cus_nama AS Customer, SUM(${PIUTANG_SISA}) AS Saldo
      FROM piutang_debet p
      ${PIUTANG_JOINS}
      INNER JOIN tcustomer c ON c.cus_kode = p.customer
      WHERE ${PIUTANG_WHERE}
      GROUP BY p.customer, c.cus_nama
      HAVING Saldo > 0
      ORDER BY Saldo DESC
      LIMIT 10
    `),
    db.query(`
      SELECT IFNULL(SUM(d.kredit), 0) AS TerimaBulanIni
      FROM piutang_kredit_detail d
      INNER JOIN piutang_kredit_header h ON h.nomor = d.nomor
      WHERE DATE_FORMAT(h.tanggal, '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')
    `),
    db.query(`
      SELECT Bulan, SUM(Debet) AS TotalTagihan, SUM(Kredit) AS TotalPenerimaan
      FROM (
        SELECT DATE_FORMAT(tanggal, '%Y-%m') AS Bulan, debet AS Debet, 0 AS Kredit
        FROM piutang_debet
        WHERE is_writeoff = 0
          AND tanggal >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 5 MONTH), '%Y-%m-01')
        UNION ALL
        SELECT DATE_FORMAT(h.tanggal, '%Y-%m'), 0, d.kredit
        FROM piutang_kredit_detail d
        INNER JOIN piutang_kredit_header h ON d.nomor = h.nomor
        WHERE h.tanggal >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 5 MONTH), '%Y-%m-01')
      ) x
      GROUP BY Bulan
      ORDER BY Bulan ASC
    `),
  ]);

  const s = sumRows[0] || {};
  return {
    summary: {
      TotalDebet: Number(s.TotalDebet) || 0,
      TotalKredit: Number(s.TotalKredit) || 0,
      TotalOutstanding: Number(s.TotalOutstanding) || 0,
      InvoiceBulanIni: Number(s.InvoiceBulanIni) || 0,
      TerimaBulanIni: Number(terimaRows[0]?.TerimaBulanIni) || 0,
      overdueTotal: Number(s.OverdueTotal) || 0,
    },
    top5,
    overdue: [], // list overdue memakai getPiutangOverdue (paged)
    trend,
  };
};

const getPiutangOverdue = async (user, limit = 20, offset = 0) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!PIUTANG_ALLOWED.includes(bagian)) return [];

  const [rows] = await db.query(
    `SELECT
       p.nota AS Invoice,
       c.cus_nama AS Customer,
       DATE_FORMAT(p.tanggal_tempo, '%d-%m-%Y') AS Tempo,
       DATEDIFF(CURDATE(), p.tanggal_tempo) AS TerlambatHari,
       ${PIUTANG_SISA} AS SisaTagihan
     FROM piutang_debet p
     ${PIUTANG_JOINS}
     INNER JOIN tcustomer c ON c.cus_kode = p.customer
     WHERE ${PIUTANG_WHERE}
       AND p.tanggal_tempo < CURDATE()
       AND ${PIUTANG_SISA} > 0
     ORDER BY TerlambatHari DESC, p.nota ASC
     LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  return rows;
};

const getPenerimaanSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = ["FINANCE", "DIREKSI", "OWNER", "AUDIT", "EDP", "IT"];
  if (!allowed.includes(bagian)) return null;

  // Query 1: Total penerimaan & jumlah transaksi bulan ini
  const sqlPenerimaan = `
    SELECT
      IFNULL(SUM(debet), 0)  AS TotalPenerimaanBulanIni,
      COUNT(*)                AS JmlTransaksiBulanIni
    FROM terima_bayar_debet
    WHERE DATE_FORMAT(tanggal, '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')
  `;

  // Query 2: Total kredit yang no_buktinya berasal dari penerimaan bulan ini
  // (artinya penerimaan bulan ini yang sudah diaplikasikan ke invoice)
  const sqlAplikasi = `
    SELECT IFNULL(SUM(d.kredit), 0) AS TotalSudahAplikasi
    FROM piutang_kredit_detail d
    INNER JOIN terima_bayar_debet t ON t.nomor = d.no_bukti
    WHERE DATE_FORMAT(t.tanggal, '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')
  `;

  const [[rowPen], [rowApp]] = await Promise.all([
    db.query(sqlPenerimaan),
    db.query(sqlAplikasi),
  ]);

  const totalPenerimaan = Number(rowPen[0]?.TotalPenerimaanBulanIni) || 0;
  const jmlTransaksi = Number(rowPen[0]?.JmlTransaksiBulanIni) || 0;
  const sudahAplikasi = Number(rowApp[0]?.TotalSudahAplikasi) || 0;
  const belumAplikasi = Math.max(0, totalPenerimaan - sudahAplikasi);

  return {
    TotalPenerimaanBulanIni: totalPenerimaan,
    JmlTransaksiBulanIni: jmlTransaksi,
    SaldoBelumAplikasi: Math.round(belumAplikasi),
  };
};

// ── Rekap Invoice Bulanan (dipisah per perusahaan JA, MD, KP dan per divisi) ──
const REKAP_INV_PERUSH = ["JA", "MD", "KP"];
// Rekap Invoice Bulanan mengikuti Excel: ditambah SM. Rekap SPK belum invoice tetap tiga perusahaan.
const REKAP_INV_PERUSH_BULANAN = [...REKAP_INV_PERUSH, "SM"];

const getRekapInvoiceBulanan = async (user, bulan, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!PIUTANG_ALLOWED.includes(bagian) && !isSuperViewer(user)) return null;

  const now = new Date();
  const bln = bulan ? Number(bulan) : now.getMonth() + 1;
  const thn = tahun ? Number(tahun) : now.getFullYear();

  const startDate = `${thn}-${String(bln).padStart(2, "0")}-01`;
  const endDate = toLocalDateStr(new Date(thn, bln, 0));

  const sql = `
    SELECT
      h.inv_perush_kode                        AS Perusahaan,
      h.inv_nomor                              AS NoInvoice,
      DATE_FORMAT(h.inv_tanggal, '%d-%m-%Y')   AS TglInv,
      IFNULL(c.cus_nama, '')                   AS Customer,
      IFNULL(dtl.SpkList, '-')                 AS Spk,
      COALESCE(IF(FIND_IN_SET(dv.Divisi, dtl.DivisiList) > 0, dv.Divisi, dtl.DivisiDetail), dv.Divisi, 'LAINNYA') AS Divisi,
      IFNULL(dtl.Qty, 0)                       AS Qty,
      IFNULL(p.debet, 0)                       AS Nominal,
      -- Sesuaikan kolom DPP/PPN jika di tinv_hdr sudah ada kolom sendiri
      ROUND(IFNULL(p.debet, 0) / IF(IFNULL(h.inv_ppn, 0) > 0, 1 + (h.inv_ppn / 100), 1), 0) AS Dpp,
      IFNULL(p.debet, 0) - ROUND(IFNULL(p.debet, 0) / IF(IFNULL(h.inv_ppn, 0) > 0, 1 + (h.inv_ppn / 100), 1), 0) AS Ppn,
      DATE_FORMAT(sj.TglKirim, '%d-%m-%Y')     AS TglKirim,
      CASE
        WHEN p.nota IS NULL THEN '-'
        WHEN ${PIUTANG_SISA} <= 1000 THEN 'LUNAS'
        WHEN IFNULL(kr.kredit, 0) > 0 THEN 'SEBAGIAN'
        ELSE 'BELUM LUNAS'
      END                                      AS Status
    FROM tinv_hdr h
    LEFT JOIN tcustomer c ON c.cus_kode = h.inv_cus_kode
    LEFT JOIN tdivisi dv ON dv.kode = h.inv_divisi
    LEFT JOIN (
      SELECT
        d.invd_inv_nomor,
        SUM(d.invd_jumlah) AS Qty,
        GROUP_CONCAT(DISTINCT NULLIF(d.invd_spk_nomor, '') ORDER BY d.invd_spk_nomor SEPARATOR ', ') AS SpkList,
        MAX(COALESCE(dvs.Divisi, dvo.Divisi)) AS DivisiDetail,
        GROUP_CONCAT(DISTINCT COALESCE(dvs.Divisi, dvo.Divisi)) AS DivisiList
      FROM tinv_dtl d
      LEFT JOIN tspk s ON s.spk_nomor = d.invd_spk_nomor
      LEFT JOIN tsalesorder so ON so.so_nomor = d.invd_spk_nomor
      LEFT JOIN tdivisi dvs ON dvs.kode = s.spk_divisi
      LEFT JOIN tdivisi dvo ON dvo.kode = so.so_divisi
      GROUP BY d.invd_inv_nomor
    ) dtl ON dtl.invd_inv_nomor = h.inv_nomor
    LEFT JOIN (
      SELECT
        d.invd_inv_nomor,
        MAX(sjh.sj_tanggal) AS TglKirim
      FROM tinv_dtl d
      INNER JOIN tsj_dtl sjd ON sjd.sjd_spk_nomor = d.invd_spk_nomor
      INNER JOIN tsj_hdr sjh ON sjh.sj_nomor = sjd.sjd_sj_nomor AND sjh.sj_approve <> 2
      GROUP BY d.invd_inv_nomor
    ) sj ON sj.invd_inv_nomor = h.inv_nomor
    LEFT JOIN piutang_debet p ON p.nota = h.inv_nomor AND p.is_writeoff = 0
    ${PIUTANG_JOINS}
    WHERE h.inv_status_otomatis = 0
      AND h.inv_flag = 0
      AND IFNULL(p.debet, 0) > 0
      AND h.inv_perush_kode IN (?)
      AND h.inv_tanggal >= ?
      AND h.inv_tanggal <= ?
    ORDER BY h.inv_perush_kode ASC, COALESCE(IF(FIND_IN_SET(dv.Divisi, dtl.DivisiList) > 0, dv.Divisi, dtl.DivisiDetail), dv.Divisi, 'LAINNYA') ASC, h.inv_tanggal ASC, h.inv_nomor ASC
  `;

  const [rows] = await db.query(sql, [
    REKAP_INV_PERUSH_BULANAN,
    startDate,
    endDate,
  ]);

  // Struktur output: { JA: { divisi: { [namaDivisi]: { items, subtotal } }, total }, MD: ..., KP: ... }
  const grouped = {};
  for (const kode of REKAP_INV_PERUSH_BULANAN) {
    grouped[kode] = {
      perusahaan: kode,
      divisiList: [],
      _divMap: {},
      total: { qty: 0, nominal: 0, dpp: 0, ppn: 0, jumlahInvoice: 0 },
    };
  }

  for (const r of rows) {
    const pKode = r.Perusahaan;
    if (!grouped[pKode]) continue;
    const div = r.Divisi || "LAINNYA";
    const g = grouped[pKode];

    if (!g._divMap[div]) {
      g._divMap[div] = {
        divisi: div,
        items: [],
        subtotal: { qty: 0, nominal: 0, dpp: 0, ppn: 0, jumlahInvoice: 0 },
      };
      g.divisiList.push(g._divMap[div]);
    }

    const item = {
      NoInvoice: r.NoInvoice,
      Customer: r.Customer,
      Spk: r.Spk,
      Divisi: div,
      TglInv: r.TglInv,
      Qty: Number(r.Qty) || 0,
      Nominal: Number(r.Nominal) || 0,
      Dpp: Number(r.Dpp) || 0,
      Ppn: Number(r.Ppn) || 0,
      TglKirim: r.TglKirim || "-",
      Status: r.Status,
    };

    const d = g._divMap[div];
    d.items.push(item);
    d.subtotal.qty += item.Qty;
    d.subtotal.nominal += item.Nominal;
    d.subtotal.dpp += item.Dpp;
    d.subtotal.ppn += item.Ppn;
    d.subtotal.jumlahInvoice += 1;

    g.total.qty += item.Qty;
    g.total.nominal += item.Nominal;
    g.total.dpp += item.Dpp;
    g.total.ppn += item.Ppn;
    g.total.jumlahInvoice += 1;
  }

  const perPerusahaan = REKAP_INV_PERUSH_BULANAN.map((kode) => ({
    perusahaan: kode,
    divisiList: grouped[kode].divisiList,
    total: grouped[kode].total,
  }));

  return {
    bulan: bln,
    tahun: thn,
    perPerusahaan,
  };
};

const getRekapSpkBelumInvoice = async (user, bulan, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!PIUTANG_ALLOWED.includes(bagian) && !isSuperViewer(user)) return null;

  const now = new Date();
  const bln = bulan ? Number(bulan) : now.getMonth() + 1;
  const thn = tahun ? Number(tahun) : now.getFullYear();

  const startDate = `${thn}-${String(bln).padStart(2, "0")}-01`;
  const endDate = toLocalDateStr(new Date(thn, bln, 0));

  const sql = `
    SELECT
      s.perusahaan                                              AS Perusahaan,
      IFNULL(dv.Divisi, 'LAINNYA')                              AS Divisi,
      COUNT(DISTINCT s.nomor)                                   AS JmlSpk,
      ROUND(SUM((s.qty - IFNULL(inv.qty_inv, 0)) * s.harga), 0) AS Nominal
    FROM (
      SELECT
        spk_nomor             AS nomor,
        spk_perush_kode       AS perusahaan,
        spk_divisi            AS divisi_kode,
        IFNULL(spk_jumlah, 0) AS qty,
        IFNULL(spk_harga, 0)  AS harga
      FROM tspk
      WHERE spk_aktif = 'Y'
        AND spk_close = 0
        AND NOT EXISTS (
          SELECT 1 FROM tsalesorder pso
          WHERE pso.so_nomor = tspk.spk_so_ref
            AND pso.so_aktif = 'Y'
            AND pso.so_close = 0
        )
        AND spk_perush_kode IN (?)
        AND spk_tanggal >= ?
        AND spk_tanggal <= ?
      UNION ALL
      SELECT
        so_nomor             AS nomor,
        so_perush_kode       AS perusahaan,
        so_divisi            AS divisi_kode,
        IFNULL(so_jumlah, 0) AS qty,
        IFNULL(so_harga, 0)  AS harga
      FROM tsalesorder
      WHERE so_aktif = 'Y'
        AND so_close = 0
        AND so_perush_kode IN (?)
        AND so_tanggal >= ?
        AND so_tanggal <= ?
    ) s
    LEFT JOIN tdivisi dv ON dv.kode = s.divisi_kode
    LEFT JOIN (
      SELECT
        d.invd_spk_nomor,
        SUM(IFNULL(d.invd_jumlah, 0)) AS qty_inv
      FROM tinv_dtl d
      INNER JOIN tinv_hdr h
        ON h.inv_nomor = d.invd_inv_nomor
        AND h.inv_status_otomatis = 0
        AND h.inv_flag = 0
      GROUP BY d.invd_spk_nomor
    ) inv ON inv.invd_spk_nomor = s.nomor
    WHERE s.qty > IFNULL(inv.qty_inv, 0)
    GROUP BY s.perusahaan, IFNULL(dv.Divisi, 'LAINNYA')
    ORDER BY Divisi ASC, s.perusahaan ASC
  `;

  const [rows] = await db.query(sql, [
    REKAP_INV_PERUSH,
    startDate,
    endDate,
    REKAP_INV_PERUSH,
    startDate,
    endDate,
  ]);

  const makeEmptyPerush = () => {
    const obj = {};
    for (const kode of REKAP_INV_PERUSH) {
      obj[kode] = { jmlSpk: 0, nominal: 0 };
    }
    return obj;
  };

  const divMap = new Map();
  const totalPerPerusahaan = makeEmptyPerush();
  const grandTotal = { jmlSpk: 0, nominal: 0 };

  for (const r of rows) {
    const pKode = r.Perusahaan;
    if (!totalPerPerusahaan[pKode]) continue;

    const div = r.Divisi || "LAINNYA";
    if (!divMap.has(div)) {
      divMap.set(div, {
        divisi: div,
        perPerusahaan: makeEmptyPerush(),
      });
    }

    const jmlSpk = Number(r.JmlSpk) || 0;
    const nominal = Math.round(Number(r.Nominal) || 0);

    divMap.get(div).perPerusahaan[pKode].jmlSpk += jmlSpk;
    divMap.get(div).perPerusahaan[pKode].nominal += nominal;

    totalPerPerusahaan[pKode].jmlSpk += jmlSpk;
    totalPerPerusahaan[pKode].nominal += nominal;

    grandTotal.jmlSpk += jmlSpk;
    grandTotal.nominal += nominal;
  }

  return {
    bulan: bln,
    tahun: thn,
    perusahaanList: REKAP_INV_PERUSH,
    rows: Array.from(divMap.values()),
    totalPerPerusahaan,
    grandTotal,
  };
};

const REKAP_BULAN_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
];

const getTotalInvoiceKeseluruhan = async (user, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!PIUTANG_ALLOWED.includes(bagian) && !isSuperViewer(user)) return null;

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  const thn = tahun ? Number(tahun) : currentYear;
  const maxBulan =
    thn === currentYear ? currentMonth : thn < currentYear ? 12 : 0;

  if (maxBulan === 0) {
    return { tahun: thn, maxBulan: 0, months: [] };
  }

  // Ambil mulai Des tahun sebelumnya agar Jan tetap punya pembanding MoM (SELISIH)
  const startDate = `${thn - 1}-12-01`;
  const endDate = toLocalDateStr(new Date(thn, maxBulan, 0));

  const sql = `
    SELECT
      b.Periode,
      COUNT(DISTINCT b.inv_nomor)                       AS JmlInvoice,
      SUM(IF(b.ppn_rate > 0, b.dpp_val, 0))             AS TotalDpp,
      SUM(IF(b.ppn_rate > 0, b.nominal - b.dpp_val, 0)) AS TotalPpn,
      SUM(IF(b.ppn_rate <= 0, b.nominal, 0))            AS TotalNonPpn
    FROM (
      SELECT
        h.inv_nomor,
        DATE_FORMAT(h.inv_tanggal, '%Y-%m') AS Periode,
        IFNULL(h.inv_ppn, 0) AS ppn_rate,
        ROUND(IFNULL(p.debet, 0), 0) AS nominal,
        ROUND(
          IFNULL(p.debet, 0) / IF(IFNULL(h.inv_ppn, 0) > 0, 1 + (h.inv_ppn / 100), 1),
          0
        ) AS dpp_val
      FROM tinv_hdr h
      LEFT JOIN piutang_debet p ON p.nota = h.inv_nomor AND p.is_writeoff = 0
      WHERE h.inv_status_otomatis = 0
        AND h.inv_flag = 0
        AND IFNULL(p.debet, 0) > 0
        AND h.inv_perush_kode IN (?)
        AND h.inv_tanggal >= ?
        AND h.inv_tanggal <= ?
    ) b
    GROUP BY b.Periode
    ORDER BY b.Periode ASC
  `;

  const [rows] = await db.query(sql, [
    REKAP_INV_PERUSH_BULANAN,
    startDate,
    endDate,
  ]);

  const byPeriod = new Map();
  for (const r of rows) {
    const totalDpp = Math.round(Number(r.TotalDpp) || 0);
    const totalPpn = Math.round(Number(r.TotalPpn) || 0);
    const totalNonPpn = Math.round(Number(r.TotalNonPpn) || 0);
    byPeriod.set(r.Periode, {
      jmlInvoice: Number(r.JmlInvoice) || 0,
      totalDpp,
      totalPpn,
      totalNonPpn,
      totalTagihan: totalDpp + totalPpn + totalNonPpn,
    });
  }

  const prevDec = byPeriod.get(`${thn - 1}-12`) ?? null;
  const months = [];

  for (let m = 1; m <= maxBulan; m++) {
    const periode = `${thn}-${String(m).padStart(2, "0")}`;
    const data = byPeriod.get(periode) ?? {
      jmlInvoice: 0,
      totalDpp: 0,
      totalPpn: 0,
      totalNonPpn: 0,
      totalTagihan: 0,
    };

    const prevTagihan =
      m === 1
        ? prevDec
          ? prevDec.totalTagihan
          : null
        : months[m - 2].totalTagihan;

    const selisih =
      prevTagihan !== null ? data.totalTagihan - prevTagihan : null;
    const statusSelisih =
      selisih === null
        ? null
        : selisih > 0
          ? "NAIK"
          : selisih < 0
            ? "TURUN"
            : "TETAP";

    months.push({
      bulan: m,
      tahun: thn,
      periode,
      label: `${REKAP_BULAN_SHORT[m - 1]}-${String(thn).slice(-2)}`,
      jmlInvoice: data.jmlInvoice,
      totalDpp: data.totalDpp,
      totalPpn: data.totalPpn,
      totalNonPpn: data.totalNonPpn,
      totalTagihan: data.totalTagihan,
      selisih,
      statusSelisih,
    });
  }

  return {
    tahun: thn,
    maxBulan,
    months,
  };
};

// ── Dashboard Gudang Bahan ──
const getGudangBahanDashboard = async (user) => {
  if (!isGudangBahanViewer(user)) return null;

  const cabang = user.cabangGarmen || "P04"; // default cabang garmen

  // ── 1. Metric: Total jenis bahan aktif ──
  const sqlTotalBahan = `
    SELECT COUNT(*) AS TotalJenis
    FROM tgarmen_brg
    WHERE brg_aktif = 'Y' AND brg_jenis = 'ACCESORIES'
  `;

  // ── 2. Metric: Item di bawah buffer ──
  // Hitung StokAkhir per barang lalu bandingkan dengan buffer
  const sqlBawahBuffer = `
    SELECT COUNT(*) AS JmlBawahBuffer
    FROM (
      SELECT
        b.brg_kode,
        b.brg_buffer,
        IFNULL(SUM(s.mst_stok_in - s.mst_stok_out), 0) AS StokAkhir
      FROM tgarmen_brg b
      LEFT JOIN tmasterstok_acc s ON s.mst_brg_kode = b.brg_kode
        AND s.mst_aktif = 'Y'
        AND s.mst_cab = ?
      WHERE b.brg_aktif = 'Y'
        AND b.brg_jenis = 'ACCESORIES'
        AND b.brg_buffer > 0
      GROUP BY b.brg_kode, b.brg_buffer
    ) x
    WHERE x.StokAkhir < x.brg_buffer
  `;

  // ── 3. Metric: Total barcode aktif (stok > 0) ──
  const sqlTotalBarcode = `
    SELECT COUNT(DISTINCT mst_brg_kode) AS TotalBarcode
    FROM tmasterstok_barcode
    WHERE mst_aktif = 'Y'
  `;

  // ── 4. Metric: Barcode stok minus ──
  const sqlBarcodeMinus = `
    SELECT COUNT(*) AS JmlMinus
    FROM (
      SELECT
        LEFT(mst_brg_kode, LENGTH(mst_brg_kode) - 7) AS Kode,
        SUM(mst_stok_in - mst_stok_out) AS Stok
      FROM tmasterstok_barcode
      WHERE mst_aktif = 'Y'
      GROUP BY LEFT(mst_brg_kode, LENGTH(mst_brg_kode) - 7)
      HAVING Stok < -0.1
    ) x
  `;

  // ── 5. Panel: Stok di bawah buffer (detail) ──
  const sqlDetailBawahBuffer = `
    SELECT Kode, Nama, Satuan, Buffer, StokAkhir
    FROM (
      SELECT
        b.brg_kode  AS Kode,
        IF(b.brg_note = '', b.brg_nama, CONCAT(b.brg_nama, ' - ', b.brg_note)) AS Nama,
        b.brg_satuan AS Satuan,
        b.brg_buffer AS Buffer,
        IFNULL(SUM(s.mst_stok_in - s.mst_stok_out), 0) AS StokAkhir
      FROM tgarmen_brg b
      LEFT JOIN tmasterstok_acc s ON s.mst_brg_kode = b.brg_kode
        AND s.mst_aktif = 'Y'
        AND s.mst_cab = ?
      WHERE b.brg_aktif = 'Y'
        AND b.brg_jenis = 'ACCESORIES'
        AND b.brg_buffer > 0
      GROUP BY b.brg_kode, b.brg_nama, b.brg_note, b.brg_satuan, b.brg_buffer
    ) x
    WHERE x.StokAkhir < x.Buffer
    ORDER BY (x.StokAkhir / x.Buffer) ASC
    LIMIT 20
  `;

  // ── 6. Panel: Top stok terbesar (detail) ──
  const sqlTopStok = `
    SELECT Kode, Nama, Satuan, Buffer, StokAkhir
    FROM (
      SELECT
        b.brg_kode  AS Kode,
        IF(b.brg_note = '', b.brg_nama, CONCAT(b.brg_nama, ' - ', b.brg_note)) AS Nama,
        b.brg_satuan AS Satuan,
        b.brg_buffer AS Buffer,
        IFNULL(SUM(s.mst_stok_in - s.mst_stok_out), 0) AS StokAkhir
      FROM tgarmen_brg b
      LEFT JOIN tmasterstok_acc s ON s.mst_brg_kode = b.brg_kode
        AND s.mst_aktif = 'Y'
        AND s.mst_cab = ?
      WHERE b.brg_aktif = 'Y'
        AND b.brg_jenis = 'ACCESORIES'
      GROUP BY b.brg_kode, b.brg_nama, b.brg_note, b.brg_satuan, b.brg_buffer
    ) x
    WHERE x.StokAkhir > 0
    ORDER BY x.StokAkhir DESC
    LIMIT 10
  `;

  // ── 7. Panel: Stok bahan barcode ringkasan ──
  const sqlBahanBarcode = `
    SELECT Kode, Nama, Satuan, Buffer, Masuk, Keluar, Stok
    FROM (
      SELECT
        LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode) - 7) AS Kode,
        b.Bhn_Name   AS Nama,
        b.Bhn_satuan AS Satuan,
        b.bhn_buffer AS Buffer,
        SUM(c.mst_stok_in)                    AS Masuk,
        SUM(c.mst_stok_out)                   AS Keluar,
        SUM(c.mst_stok_in - c.mst_stok_out)   AS Stok
      FROM tmasterstok_barcode c
      LEFT JOIN tbahan b ON b.Bhn_kode = LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode) - 7)
      WHERE c.mst_aktif = 'Y'
      GROUP BY LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode) - 7),
              b.Bhn_Name, b.Bhn_satuan, b.bhn_buffer
    ) x
    WHERE x.Stok > 0 OR x.Stok < -0.1
    ORDER BY x.Stok DESC
    LIMIT 20
  `;

  const [
    [rowTotal],
    [rowBuffer],
    [rowBarcode],
    [rowMinus],
    [detailBawahBuffer],
    [topStok],
    [bahanBarcode],
  ] = await Promise.all([
    db.query(sqlTotalBahan),
    db.query(sqlBawahBuffer, [cabang]),
    db.query(sqlTotalBarcode),
    db.query(sqlBarcodeMinus),
    db.query(sqlDetailBawahBuffer, [cabang]),
    db.query(sqlTopStok, [cabang]),
    db.query(sqlBahanBarcode),
  ]);

  return {
    metric: {
      TotalJenis: rowTotal[0]?.TotalJenis || 0,
      JmlBawahBuffer: rowBuffer[0]?.JmlBawahBuffer || 0,
      TotalBarcode: rowBarcode[0]?.TotalBarcode || 0,
      JmlMinus: rowMinus[0]?.JmlMinus || 0,
    },
    detailBawahBuffer,
    topStok,
    bahanBarcode,
  };
};

const getGudangBahanBuffer = async (user, limit = 20, offset = 0) => {
  if (!isGudangBahanViewer(user)) return null;

  const cabang = user.cabangGarmen || "P04";

  const sql = `
    SELECT Kode, Nama, Satuan, Buffer, StokAkhir
    FROM (
      SELECT
        b.brg_kode   AS Kode,
        IF(b.brg_note = '', b.brg_nama, CONCAT(b.brg_nama, ' - ', b.brg_note)) AS Nama,
        b.brg_satuan AS Satuan,
        b.brg_buffer AS Buffer,
        IFNULL(SUM(s.mst_stok_in - s.mst_stok_out), 0) AS StokAkhir
      FROM tgarmen_brg b
      LEFT JOIN tmasterstok_acc s ON s.mst_brg_kode = b.brg_kode
        AND s.mst_aktif = 'Y'
        AND s.mst_cab = ?
      WHERE b.brg_aktif = 'Y'
        AND b.brg_jenis = 'ACCESORIES'
        AND b.brg_buffer > 0
      GROUP BY b.brg_kode, b.brg_nama, b.brg_note, b.brg_satuan, b.brg_buffer
    ) x
    WHERE x.StokAkhir < x.Buffer
    ORDER BY (x.StokAkhir / x.Buffer) ASC
    LIMIT ? OFFSET ?
  `;

  const [rows] = await db.query(sql, [cabang, limit, offset]);
  return rows;
};

const getGudangBahanBarcode = async (user, limit = 20, offset = 0) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT Kode, Nama, Satuan, Buffer, Masuk, Keluar, Stok
    FROM (
      SELECT
        LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode) - 7) AS Kode,
        b.Bhn_Name   AS Nama,
        b.Bhn_satuan AS Satuan,
        b.bhn_buffer AS Buffer,
        SUM(c.mst_stok_in)                  AS Masuk,
        SUM(c.mst_stok_out)                 AS Keluar,
        SUM(c.mst_stok_in - c.mst_stok_out) AS Stok
      FROM tmasterstok_barcode c
      LEFT JOIN tbahan b ON b.Bhn_kode = LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode) - 7)
      WHERE c.mst_aktif = 'Y'
      GROUP BY LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode) - 7),
               b.Bhn_Name, b.Bhn_satuan, b.bhn_buffer
    ) x
    WHERE x.Stok > 0 OR x.Stok < -0.1
    ORDER BY x.Stok DESC
    LIMIT ? OFFSET ?
  `;

  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// Ganti subquery `spk` (LEFT JOIN ke tspk) yang muncul di 4 tempat
// (sqlMetric, sqlTren, sqlDistribusi di getRealisasiPenawaranDashboard,
// dan sqlDetail di getRealisasiPenawaranDetail) dengan versi UNION
// tspk + tsalesorder ini — nama alias di query luar TETAP "spk"
// (gak perlu ganti nama alias-nya), cukup isi definisinya diganti.
const REALISASI_SUBQUERY_DEF = `
  SELECT
    pen_nomor,
    COUNT(*)                          AS TotalSPK,
    MIN(nomor_realisasi)              AS SpkPertama,
    MIN(tgl_realisasi)                AS TglSpkPertama,
    DATEDIFF(MIN(tgl_realisasi), MIN(tgl_pen)) AS HariKonversi
  FROM (
    SELECT s.spk_pen_nomor AS pen_nomor, s.spk_nomor AS nomor_realisasi,
           s.spk_tanggal AS tgl_realisasi, h2.pen_tanggal AS tgl_pen
    FROM tspk s
    INNER JOIN tpenawaran_hdr h2 ON h2.pen_nomor = s.spk_pen_nomor
    WHERE s.spk_aktif = 'Y' AND s.spk_pen_nomor IS NOT NULL AND s.spk_pen_nomor <> ''
    UNION ALL
    SELECT so.so_pen_nomor AS pen_nomor, so.so_nomor AS nomor_realisasi,
           so.so_tanggal AS tgl_realisasi, h3.pen_tanggal AS tgl_pen
    FROM tsalesorder so
    INNER JOIN tpenawaran_hdr h3 ON h3.pen_nomor = so.so_pen_nomor
    WHERE so.so_aktif = 'Y' AND so.so_pen_nomor IS NOT NULL AND so.so_pen_nomor <> ''
  ) u
  GROUP BY pen_nomor
`;

// ── Dashboard Realisasi Penawaran ──
const getRealisasiPenawaranDashboard = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const MARKETING_BAGIAN = [
    "MARKETING",
    "EDP",
    "DIREKSI",
    "OWNER",
    "IT",
    "FINANCE",
    "AUDIT",
  ];
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;

  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }

  // BARU: subquery per pen_nomor — apakah SEMUA detailnya berstatus
  // BATAL. Kalau iya, penawaran ini "dibatalkan penuh" dan harus
  // dikeluarkan dari hitungan BelumKonversi (bukan berarti tertunda,
  // tapi memang sudah tidak akan lanjut).
  const BATAL_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'BATAL' THEN 0 ELSE 1 END) = 0
  `;

  const sqlMetric = `
    SELECT
      COUNT(DISTINCT h.pen_nomor) AS TotalPenawaran,
      COUNT(DISTINCT CASE WHEN spk.HariKonversi IS NOT NULL AND spk.HariKonversi <= 7
            THEN h.pen_nomor END) AS KonversiCepat,
      COUNT(DISTINCT CASE WHEN spk.HariKonversi IS NOT NULL AND spk.HariKonversi BETWEEN 8 AND 30
            THEN h.pen_nomor END) AS KonversiNormal,
      COUNT(DISTINCT CASE WHEN spk.HariKonversi IS NOT NULL AND spk.HariKonversi BETWEEN 31 AND 90
            THEN h.pen_nomor END) AS KonversiLambat,
      COUNT(DISTINCT CASE WHEN spk.HariKonversi IS NOT NULL AND spk.HariKonversi > 90
            THEN h.pen_nomor END) AS KonversiSangatLambat,
      COUNT(DISTINCT CASE WHEN spk.HariKonversi IS NULL AND bt.pen_nomor IS NULL
            THEN h.pen_nomor END) AS BelumKonversi,
      COUNT(DISTINCT CASE WHEN spk.HariKonversi IS NULL AND bt.pen_nomor IS NOT NULL
            THEN h.pen_nomor END) AS Batal,
      ROUND(AVG(spk.HariKonversi), 1) AS RataRataHari
    FROM tpenawaran_hdr h
    LEFT JOIN (${REALISASI_SUBQUERY_DEF}) spk ON spk.pen_nomor = h.pen_nomor
    LEFT JOIN (${BATAL_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
  `;

  const sqlTren = `
    SELECT
      DATE_FORMAT(h.pen_tanggal, '%Y-%m') AS Bulan,
      COUNT(DISTINCT h.pen_nomor) AS TotalPenawaran,
      COUNT(DISTINCT CASE WHEN spk.HariKonversi IS NOT NULL THEN h.pen_nomor END) AS Konversi,
      COUNT(DISTINCT CASE WHEN spk.HariKonversi IS NULL AND bt.pen_nomor IS NOT NULL
            THEN h.pen_nomor END) AS Batal,
      ROUND(AVG(spk.HariKonversi), 1) AS RataRataHari
    FROM tpenawaran_hdr h
    LEFT JOIN (${REALISASI_SUBQUERY_DEF}) spk ON spk.pen_nomor = h.pen_nomor
    LEFT JOIN (${BATAL_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 5 MONTH), '%Y-%m-01')
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
    GROUP BY DATE_FORMAT(h.pen_tanggal, '%Y-%m')
    ORDER BY Bulan ASC
  `;

  const sqlDistribusi = `
    SELECT
      CASE
        WHEN spk.HariKonversi <= 7              THEN 'Cepat'
        WHEN spk.HariKonversi BETWEEN 8 AND 30  THEN 'Normal'
        WHEN spk.HariKonversi BETWEEN 31 AND 90 THEN 'Lambat'
        WHEN spk.HariKonversi > 90              THEN 'Sangat Lambat'
        WHEN bt.pen_nomor IS NOT NULL           THEN 'Batal'
        ELSE 'Belum SPK'
      END AS Bucket,
      COUNT(DISTINCT h.pen_nomor) AS Jumlah
    FROM tpenawaran_hdr h
    LEFT JOIN (
      SELECT
        spk_pen_nomor,
        DATEDIFF(MIN(spk_tanggal), MIN(h2.pen_tanggal)) AS HariKonversi
      FROM tspk s
      INNER JOIN tpenawaran_hdr h2 ON h2.pen_nomor = s.spk_pen_nomor
      WHERE s.spk_aktif = 'Y'
        AND s.spk_pen_nomor IS NOT NULL
        AND s.spk_pen_nomor <> ''
      GROUP BY s.spk_pen_nomor
    ) spk ON spk.spk_pen_nomor = h.pen_nomor
    LEFT JOIN (${BATAL_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
    GROUP BY Bucket
    ORDER BY FIELD(Bucket, 'Cepat', 'Normal', 'Lambat', 'Sangat Lambat', 'Batal', 'Belum SPK')
  `;

  const [[metric], [tren], [distribusi]] = await Promise.all([
    db.query(sqlMetric),
    db.query(sqlTren),
    db.query(sqlDistribusi),
  ]);

  return { metric: metric[0] || {}, tren, distribusi };
};

// ── Helper: susun rows kategori + terima totalQty tambahan ──
const buildKategoriKonversiResult = (
  rows,
  extraKategori = [],
  totalQty = 0,
) => {
  const order = [
    "CEPAT",
    "NORMAL",
    "LAMBAT",
    "SANGAT_LAMBAT",
    "BELUM",
    ...extraKategori,
  ];
  const map = {};
  let totalItem = 0;
  let totalNilai = 0;
  for (const r of rows) {
    map[r.Kategori] = {
      JmlItem: Number(r.JmlItem) || 0,
      Nilai: Number(r.Nilai) || 0,
    };
    totalItem += Number(r.JmlItem) || 0;
    totalNilai += Number(r.Nilai) || 0;
  }
  const kategori = order.map((k) => ({
    kode: k,
    JmlItem: map[k]?.JmlItem || 0,
    Nilai: map[k]?.Nilai || 0,
    Pct: totalItem ? Math.round(((map[k]?.JmlItem || 0) / totalItem) * 100) : 0,
  }));
  return { totalItem, totalNilai, totalQty, kategori };
};

// ── Widget A Detail: Penawaran → MAP (90 hari), per-penawaran ──
const getRealisasiPenawaranToMapDetail = async (
  user,
  limit = 20,
  offset = 0,
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }

  const NILAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor,
      COUNT(*) AS JmlItem,
      SUM(pend_harga * pend_qty) AS Nilai
    FROM tpenawaran_dtl
    WHERE pend_batal NOT LIKE 'HANYA ALTERNATIF%'
    GROUP BY pend_pen_nomor
  `;
  const MAP_SUBQUERY = `
    SELECT mspk_pen_nomor AS pen_nomor,
      COUNT(*) AS TotalMap,
      MIN(mspk_nomor) AS MapPertama,
      MIN(mspk_tanggal) AS TglMapPertama
    FROM tmemospk
    WHERE mspk_aktif = 'Y' AND mspk_pen_nomor IS NOT NULL AND mspk_pen_nomor <> ''
    GROUP BY mspk_pen_nomor
  `;
  const DIRECT_SUBQUERY = `
    SELECT pen_nomor, MIN(nomor_realisasi) AS DirectPertama, MIN(tgl) AS TglDirect
    FROM (
      SELECT spk_pen_nomor AS pen_nomor, spk_nomor AS nomor_realisasi, spk_tanggal AS tgl
      FROM tspk
      WHERE spk_aktif = 'Y' AND spk_pen_nomor IS NOT NULL AND spk_pen_nomor <> ''
      UNION ALL
      SELECT so_pen_nomor AS pen_nomor, so_nomor AS nomor_realisasi, so_tanggal AS tgl
      FROM tsalesorder
      WHERE so_aktif = 'Y' AND so_pen_nomor IS NOT NULL AND so_pen_nomor <> ''
    ) u
    GROUP BY pen_nomor
  `;
  const SELESAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status NOT IN ('BATAL', 'CLOSE') THEN 1 ELSE 0 END) = 0
  `;
  const BATAL_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'BATAL' THEN 0 ELSE 1 END) = 0
  `;
  const CLOSE_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'CLOSE' THEN 0 ELSE 1 END) = 0
  `;

  const sql = `
    SELECT
      h.pen_nomor AS Nomor,
      DATE_FORMAT(h.pen_tanggal, '%d-%m-%Y') AS Tanggal,
      c.cus_nama AS Customer,
      CASE
        WHEN r.divisi = 'GARMEN' AND UPPER(IFNULL(h.pen_tipe, '')) = 'PREMIUM' THEN 'GARMEN PREMIUM'
        WHEN r.divisi = 'GARMEN' AND UPPER(IFNULL(h.pen_tipe, '')) = 'MEDIUM' THEN 'GARMEN MEDIUM'
        WHEN r.divisi = 'GARMEN' THEN 'GARMEN LAINNYA'
        ELSE r.divisi
      END AS Divisi,
      IFNULL(n.Nilai, 0) AS Nilai,
      IFNULL(n.JmlItem, 0) AS JmlItem,
      IFNULL(map.TotalMap, 0) AS TotalMap,
      COALESCE(map.MapPertama, direct.DirectPertama) AS MapPertama,
      DATE_FORMAT(COALESCE(map.TglMapPertama, direct.TglDirect), '%d-%m-%Y') AS TglMapPertama,
      CASE WHEN COALESCE(map.TglMapPertama, direct.TglDirect) IS NOT NULL
        THEN DATEDIFF(COALESCE(map.TglMapPertama, direct.TglDirect), h.pen_tanggal) END AS HariKonversi,
      CASE
        WHEN COALESCE(map.TglMapPertama, direct.TglDirect) IS NOT NULL
             AND DATEDIFF(COALESCE(map.TglMapPertama, direct.TglDirect), h.pen_tanggal) <= 7 THEN 'CEPAT'
        WHEN COALESCE(map.TglMapPertama, direct.TglDirect) IS NOT NULL
             AND DATEDIFF(COALESCE(map.TglMapPertama, direct.TglDirect), h.pen_tanggal) <= 14 THEN 'NORMAL'
        WHEN COALESCE(map.TglMapPertama, direct.TglDirect) IS NOT NULL
             AND DATEDIFF(COALESCE(map.TglMapPertama, direct.TglDirect), h.pen_tanggal) <= 30 THEN 'LAMBAT'
        WHEN COALESCE(map.TglMapPertama, direct.TglDirect) IS NOT NULL THEN 'SANGAT_LAMBAT'
        WHEN bt.pen_nomor IS NOT NULL THEN 'BATAL'
        WHEN cl.pen_nomor IS NOT NULL THEN 'CLOSE'
        ELSE 'BELUM'
      END AS Status
    FROM rekappenawaran r
    INNER JOIN tpenawaran_hdr h ON h.pen_nomor = r.Nomor
    INNER JOIN tcustomer c ON c.cus_kode = h.pen_cus_kode
    LEFT JOIN (${NILAI_SUBQUERY}) n ON n.pen_nomor = h.pen_nomor
    LEFT JOIN (${MAP_SUBQUERY}) map ON map.pen_nomor = h.pen_nomor
    LEFT JOIN (${DIRECT_SUBQUERY}) direct ON direct.pen_nomor = h.pen_nomor
    LEFT JOIN (${SELESAI_SUBQUERY}) sel ON sel.pen_nomor = h.pen_nomor
    LEFT JOIN (${BATAL_MURNI_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    LEFT JOIN (${CLOSE_MURNI_SUBQUERY}) cl ON cl.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND h.pen_tanggal <= CURDATE()
      AND NOT (sel.pen_nomor IS NOT NULL AND bt.pen_nomor IS NULL AND cl.pen_nomor IS NULL)
      ${whereExtra}
    ORDER BY h.pen_tanggal DESC
    LIMIT ? OFFSET ?
  `;

  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ── Widget B Detail: MAP → SO (90 hari), per-MAP ──
const getRealisasiMapToSoDetail = async (user, limit = 20, offset = 0) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND m.mspk_divisi = ${db.escape(String(user.divisi))}`;
  }

  const SO_SUBQUERY = `
    SELECT memo,
      COUNT(*) AS TotalSo,
      MIN(nomor_realisasi) AS SoPertama,
      MIN(tgl_realisasi) AS TglSoPertama,
      SUM(nilai) AS Nilai
    FROM (
      SELECT spk_memo AS memo, spk_nomor AS nomor_realisasi,
        spk_tanggal AS tgl_realisasi, spk_harga * spk_jumlah AS nilai
      FROM tspk
      WHERE spk_aktif = 'Y' AND spk_memo IS NOT NULL AND spk_memo <> ''
      UNION ALL
      SELECT so_memo AS memo, so_nomor AS nomor_realisasi,
        so_tanggal AS tgl_realisasi, so_harga * so_jumlah AS nilai
      FROM tsalesorder
      WHERE so_aktif = 'Y' AND so_memo IS NOT NULL AND so_memo <> ''
    ) u
    GROUP BY memo
  `;

  const sql = `
    SELECT
      m.mspk_nomor AS Nomor,
      DATE_FORMAT(m.mspk_tanggal, '%d-%m-%Y') AS Tanggal,
      c.cus_nama AS Customer,
      CASE
        WHEN dv.Divisi = 'GARMEN' AND UPPER(IFNULL(h.pen_tipe, '')) = 'PREMIUM' THEN 'GARMEN PREMIUM'
        WHEN dv.Divisi = 'GARMEN' AND UPPER(IFNULL(h.pen_tipe, '')) = 'MEDIUM' THEN 'GARMEN MEDIUM'
        WHEN dv.Divisi = 'GARMEN' THEN 'GARMEN LAINNYA'
        ELSE dv.Divisi
      END AS Divisi,
      IFNULL(so.Nilai, m.mspk_harga * m.mspk_rencana_order) AS Nilai,
      m.mspk_jumlah AS Qty,
      IFNULL(so.TotalSo, 0) AS TotalSo,
      so.SoPertama,
      DATE_FORMAT(so.TglSoPertama, '%d-%m-%Y') AS TglSoPertama,
      CASE WHEN so.TglSoPertama IS NOT NULL
        THEN DATEDIFF(so.TglSoPertama, m.mspk_tanggal) END AS HariKonversi,
      CASE
        WHEN so.TglSoPertama IS NULL THEN 'BELUM'
        WHEN DATEDIFF(so.TglSoPertama, m.mspk_tanggal) <= 7 THEN 'CEPAT'
        WHEN DATEDIFF(so.TglSoPertama, m.mspk_tanggal) <= 14 THEN 'NORMAL'
        WHEN DATEDIFF(so.TglSoPertama, m.mspk_tanggal) <= 30 THEN 'LAMBAT'
        ELSE 'SANGAT_LAMBAT'
      END AS Status
    FROM tmemospk m
    INNER JOIN tcustomer c ON c.cus_kode = m.mspk_cus_kode
    LEFT JOIN tdivisi dv ON dv.kode = m.mspk_divisi
    LEFT JOIN tpenawaran_hdr h ON h.pen_nomor = m.mspk_pen_nomor
    LEFT JOIN (${SO_SUBQUERY}) so ON so.memo = m.mspk_nomor
    WHERE m.mspk_aktif = 'Y'
      AND m.mspk_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND m.mspk_tanggal <= CURDATE()
      ${whereExtra}
    ORDER BY m.mspk_tanggal DESC
    LIMIT ? OFFSET ?
  `;

  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ── Widget A: Penawaran → MAP (90 hari) ──
const getRealisasiPenawaranToMap = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;

  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }

  const NILAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor, SUM(pend_harga * pend_qty) AS Nilai
    FROM tpenawaran_dtl
    WHERE pend_batal NOT LIKE 'HANYA ALTERNATIF%'
    GROUP BY pend_pen_nomor
  `;
  const MAP_SUBQUERY = `
    SELECT mspk_pen_nomor AS pen_nomor, MIN(mspk_tanggal) AS TglMap
    FROM tmemospk
    WHERE mspk_aktif = 'Y' AND mspk_pen_nomor IS NOT NULL AND mspk_pen_nomor <> ''
    GROUP BY mspk_pen_nomor
  `;
  // Konversi langsung Penawaran → SPK/SO (skip MAP, format lama) —
  // dipakai sebagai fallback tanggal kalau tidak ada MAP sama sekali.
  const DIRECT_SUBQUERY = `
    SELECT pen_nomor, MIN(tgl) AS TglDirect
    FROM (
      SELECT spk_pen_nomor AS pen_nomor, spk_tanggal AS tgl
      FROM tspk
      WHERE spk_aktif = 'Y' AND spk_pen_nomor IS NOT NULL AND spk_pen_nomor <> ''
      UNION ALL
      SELECT so_pen_nomor AS pen_nomor, so_tanggal AS tgl
      FROM tsalesorder
      WHERE so_aktif = 'Y' AND so_pen_nomor IS NOT NULL AND so_pen_nomor <> ''
    ) u
    GROUP BY pen_nomor
  `;
  const SELESAI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status NOT IN ('BATAL', 'CLOSE') THEN 1 ELSE 0 END) = 0
  `;
  const BATAL_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'BATAL' THEN 0 ELSE 1 END) = 0
  `;
  const CLOSE_MURNI_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'CLOSE' THEN 0 ELSE 1 END) = 0
  `;

  const sql = `
    SELECT
      CASE
        WHEN COALESCE(map.TglMap, direct.TglDirect) IS NOT NULL
             AND DATEDIFF(COALESCE(map.TglMap, direct.TglDirect), h.pen_tanggal) <= 7 THEN 'CEPAT'
        WHEN COALESCE(map.TglMap, direct.TglDirect) IS NOT NULL
             AND DATEDIFF(COALESCE(map.TglMap, direct.TglDirect), h.pen_tanggal) <= 14 THEN 'NORMAL'
        WHEN COALESCE(map.TglMap, direct.TglDirect) IS NOT NULL
             AND DATEDIFF(COALESCE(map.TglMap, direct.TglDirect), h.pen_tanggal) <= 30 THEN 'LAMBAT'
        WHEN COALESCE(map.TglMap, direct.TglDirect) IS NOT NULL THEN 'SANGAT_LAMBAT'
        WHEN bt.pen_nomor IS NOT NULL THEN 'BATAL'
        WHEN cl.pen_nomor IS NOT NULL THEN 'CLOSE'
        ELSE 'BELUM'
      END AS Kategori,
      COUNT(DISTINCT h.pen_nomor) AS JmlItem,
      IFNULL(SUM(n.Nilai), 0) AS Nilai
    FROM tpenawaran_hdr h
    LEFT JOIN (${MAP_SUBQUERY}) map ON map.pen_nomor = h.pen_nomor
    LEFT JOIN (${DIRECT_SUBQUERY}) direct ON direct.pen_nomor = h.pen_nomor
    LEFT JOIN (${SELESAI_SUBQUERY}) sel ON sel.pen_nomor = h.pen_nomor
    LEFT JOIN (${BATAL_MURNI_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    LEFT JOIN (${CLOSE_MURNI_SUBQUERY}) cl ON cl.pen_nomor = h.pen_nomor
    LEFT JOIN (${NILAI_SUBQUERY}) n ON n.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND h.pen_tanggal <= CURDATE()
      AND NOT (sel.pen_nomor IS NOT NULL AND bt.pen_nomor IS NULL AND cl.pen_nomor IS NULL)
      ${whereExtra}
    GROUP BY Kategori
  `;

  const sqlQty = `
    SELECT IFNULL(SUM(n.JmlItem), 0) AS TotalQty
    FROM tpenawaran_hdr h
    LEFT JOIN (
      SELECT pend_pen_nomor AS pen_nomor, COUNT(*) AS JmlItem
      FROM tpenawaran_dtl
      WHERE pend_batal NOT LIKE 'HANYA ALTERNATIF%'
      GROUP BY pend_pen_nomor
    ) n ON n.pen_nomor = h.pen_nomor
    LEFT JOIN (${SELESAI_SUBQUERY}) sel ON sel.pen_nomor = h.pen_nomor
    LEFT JOIN (${BATAL_MURNI_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    LEFT JOIN (${CLOSE_MURNI_SUBQUERY}) cl ON cl.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND h.pen_tanggal <= CURDATE()
      AND NOT (sel.pen_nomor IS NOT NULL AND bt.pen_nomor IS NULL AND cl.pen_nomor IS NULL)
      ${whereExtra}
  `;

  const [rows] = await db.query(sql);
  const [qtyRows] = await db.query(sqlQty);
  return buildKategoriKonversiResult(
    rows,
    ["BATAL", "CLOSE"],
    Number(qtyRows[0]?.TotalQty) || 0,
  );
};

// ── Widget B: MAP → SO (90 hari) ──
const getRealisasiMapToSo = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;

  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND m.mspk_divisi = ${db.escape(String(user.divisi))}`;
  }

  const SO_SUBQUERY = `
    SELECT memo, MIN(tgl_realisasi) AS TglRealisasi, SUM(nilai) AS Nilai
    FROM (
      SELECT spk_memo AS memo, spk_tanggal AS tgl_realisasi, spk_harga * spk_jumlah AS nilai
      FROM tspk
      WHERE spk_aktif = 'Y' AND spk_memo IS NOT NULL AND spk_memo <> ''
      UNION ALL
      SELECT so_memo AS memo, so_tanggal AS tgl_realisasi, so_harga * so_jumlah AS nilai
      FROM tsalesorder
      WHERE so_aktif = 'Y' AND so_memo IS NOT NULL AND so_memo <> ''
    ) u
    GROUP BY memo
  `;

  const sql = `
    SELECT
      CASE
        WHEN so.TglRealisasi IS NULL THEN 'BELUM'
        WHEN DATEDIFF(so.TglRealisasi, m.mspk_tanggal) <= 7 THEN 'CEPAT'
        WHEN DATEDIFF(so.TglRealisasi, m.mspk_tanggal) <= 14 THEN 'NORMAL'
        WHEN DATEDIFF(so.TglRealisasi, m.mspk_tanggal) <= 30 THEN 'LAMBAT'
        ELSE 'SANGAT_LAMBAT'
      END AS Kategori,
      COUNT(DISTINCT m.mspk_nomor) AS JmlItem,
      IFNULL(SUM(CASE WHEN so.TglRealisasi IS NOT NULL THEN so.Nilai
            ELSE m.mspk_harga * m.mspk_rencana_order END), 0) AS Nilai
    FROM tmemospk m
    LEFT JOIN (${SO_SUBQUERY}) so ON so.memo = m.mspk_nomor
    WHERE m.mspk_aktif = 'Y'
      AND m.mspk_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND m.mspk_tanggal <= CURDATE()
      ${whereExtra}
    GROUP BY Kategori
  `;

  const sqlQty = `
    SELECT IFNULL(SUM(m.mspk_jumlah), 0) AS TotalQty
    FROM tmemospk m
    WHERE m.mspk_aktif = 'Y'
      AND m.mspk_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND m.mspk_tanggal <= CURDATE()
      ${whereExtra}
  `;

  const [rows] = await db.query(sql);
  const [qtyRows] = await db.query(sqlQty);
  return buildKategoriKonversiResult(
    rows,
    [],
    Number(qtyRows[0]?.TotalQty) || 0,
  );
};

const getRealisasiPenawaranDetail = async (user, limit = 20, offset = 0) => {
  const bagian = (user.bagian || "").toUpperCase();
  const MARKETING_BAGIAN = [
    "MARKETING",
    "EDP",
    "DIREKSI",
    "OWNER",
    "IT",
    "FINANCE",
    "AUDIT",
  ];
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = `AND h.pen_divisi = ${db.escape(String(user.divisi))}`;
  }

  const BATAL_SUBQUERY = `
    SELECT pend_pen_nomor AS pen_nomor
    FROM tpenawaran_dtl
    GROUP BY pend_pen_nomor
    HAVING SUM(CASE WHEN pend_status = 'BATAL' THEN 0 ELSE 1 END) = 0
  `;

  const sql = `
    SELECT
      h.pen_nomor                                AS NomorPenawaran,
      DATE_FORMAT(h.pen_tanggal, '%d-%m-%Y')     AS TglPenawaran,
      c.cus_nama                                 AS Customer,
      IFNULL(spk.TotalSPK, 0)                    AS TotalSPK,
      spk.SpkPertama,
      DATE_FORMAT(spk.TglSpkPertama, '%d-%m-%Y') AS TglSpkPertama,
      spk.HariKonversi,
      IF(bt.pen_nomor IS NOT NULL, 1, 0)          AS IsBatal
    FROM tpenawaran_hdr h
    INNER JOIN tcustomer c ON c.cus_kode = h.pen_cus_kode
    LEFT JOIN (${REALISASI_SUBQUERY_DEF}) spk ON spk.pen_nomor = h.pen_nomor
    LEFT JOIN (${BATAL_SUBQUERY}) bt ON bt.pen_nomor = h.pen_nomor
    WHERE h.pen_tanggal >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
      AND h.pen_tanggal <= CURDATE()
      ${whereExtra}
    ORDER BY h.pen_tanggal DESC
    LIMIT ? OFFSET ?
  `;

  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ── Dashboard MAP vs SPK (summary + nilai per divisi) ──
const getMapVsSpkDashboard = async (user, startDate, endDate) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;
  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());
  const paramsMetric = [dStart, dEnd];
  const paramsDivisi = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND m.mspk_divisi = ?";
    paramsMetric.push(String(user.divisi));
    paramsDivisi.push(String(user.divisi));
  }
  const sqlMetric = `
    SELECT
      COUNT(DISTINCT m.mspk_nomor) AS TotalMAP,
      COUNT(DISTINCT CASE WHEN COALESCE(spk.nomor, so.nomor) IS NOT NULL THEN m.mspk_nomor END) AS SudahSO,
      COUNT(DISTINCT CASE WHEN COALESCE(spk.nomor, so.nomor) IS NULL THEN m.mspk_nomor END) AS BelumSO,
      IFNULL(SUM(IF(COALESCE(spk.nomor, so.nomor) IS NOT NULL,
            IFNULL(spk.nilai, so.nilai),
            m.mspk_harga  * m.mspk_rencana_order)), 0) AS TotalNilai,
      IFNULL(SUM(CASE WHEN COALESCE(spk.nomor, so.nomor) IS NOT NULL
            THEN IFNULL(spk.nilai, so.nilai) ELSE 0 END), 0) AS NilaiSudahSO,
      IFNULL(SUM(CASE WHEN COALESCE(spk.nomor, so.nomor) IS NULL
            THEN m.mspk_harga * m.mspk_rencana_order ELSE 0 END), 0) AS NilaiBelumSO
    FROM tmemospk m
    INNER JOIN tcustomer c ON c.cus_kode = m.mspk_cus_kode
    LEFT JOIN (
      SELECT spk_memo, spk_nomor AS nomor, spk_harga * spk_jumlah AS nilai
      FROM tspk WHERE spk_aktif = 'Y'
    ) spk ON spk.spk_memo = m.mspk_nomor
    LEFT JOIN (
      SELECT so_memo, so_nomor AS nomor, so_harga * so_jumlah AS nilai
      FROM tsalesorder WHERE so_aktif = 'Y'
    ) so ON so.so_memo = m.mspk_nomor
    WHERE m.mspk_tanggal >= ? AND m.mspk_tanggal <= ?
      AND m.mspk_aktif = 'Y'
      AND (m.mspk_close = 'N' OR COALESCE(spk.nomor, so.nomor) IS NOT NULL)
    ${whereExtra}
  `;
  const sqlDivisi = `
    SELECT DivisiGroup AS Divisi, TotalMAP, SudahSO, NilaiSO, NilaiPotensi
    FROM (
      SELECT
        CASE
          WHEN IFNULL(d.Divisi, 'LAINNYA') = 'GARMEN' AND UPPER(IFNULL(m.mspk_tipe, '')) = 'PREMIUM' THEN 'GARMEN PREMIUM'
          WHEN IFNULL(d.Divisi, 'LAINNYA') = 'GARMEN' AND UPPER(IFNULL(m.mspk_tipe, '')) = 'MEDIUM' THEN 'GARMEN MEDIUM'
          WHEN IFNULL(d.Divisi, 'LAINNYA') = 'GARMEN' THEN 'GARMEN LAINNYA'
          ELSE IFNULL(d.Divisi, 'LAINNYA')
        END AS DivisiGroup,
        COUNT(DISTINCT m.mspk_nomor) AS TotalMAP,
        COUNT(DISTINCT CASE WHEN COALESCE(spk.nomor, so.nomor) IS NOT NULL THEN m.mspk_nomor END) AS SudahSO,
        IFNULL(SUM(CASE WHEN COALESCE(spk.nomor, so.nomor) IS NOT NULL
              THEN IFNULL(spk.nilai, so.nilai) ELSE 0 END), 0) AS NilaiSO,
        IFNULL(SUM(CASE WHEN COALESCE(spk.nomor, so.nomor) IS NULL
              THEN m.mspk_harga * m.mspk_rencana_order ELSE 0 END), 0) AS NilaiPotensi
      FROM tmemospk m
      LEFT JOIN tdivisi d ON d.kode = m.mspk_divisi
      LEFT JOIN (
        SELECT spk_memo, spk_nomor AS nomor, spk_harga * spk_jumlah AS nilai
        FROM tspk WHERE spk_aktif = 'Y'
      ) spk ON spk.spk_memo = m.mspk_nomor
      LEFT JOIN (
        SELECT so_memo, so_nomor AS nomor, so_harga * so_jumlah AS nilai
        FROM tsalesorder WHERE so_aktif = 'Y'
      ) so ON so.so_memo = m.mspk_nomor
      WHERE m.mspk_tanggal >= ? AND m.mspk_tanggal <= ?
        AND m.mspk_aktif = 'Y'
        AND (m.mspk_close = 'N' OR COALESCE(spk.nomor, so.nomor) IS NOT NULL)
      ${whereExtra}
      GROUP BY DivisiGroup
    ) x
    ORDER BY (x.NilaiSO + x.NilaiPotensi) DESC
  `;
  const [[metricRows], [divisiRows]] = await Promise.all([
    db.query(sqlMetric, paramsMetric),
    db.query(sqlDivisi, paramsDivisi),
  ]);
  return { metric: metricRows[0] || {}, divisi: divisiRows };
};

const getMapBelumSo = async (
  user,
  limit = 20,
  offset = 0,
  startDate,
  endDate,
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];
  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());
  const params = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND m.mspk_divisi = ?";
    params.push(String(user.divisi));
  }
  params.push(limit, offset);
  const sql = `
    SELECT
      m.mspk_nomor                             AS Nomor,
      DATE_FORMAT(m.mspk_tanggal, '%d-%m-%Y') AS Tanggal,
      CASE
        WHEN IFNULL(dv.Divisi, '-') = 'GARMEN' AND UPPER(IFNULL(m.mspk_tipe, '')) = 'PREMIUM' THEN 'GARMEN PREMIUM'
        WHEN IFNULL(dv.Divisi, '-') = 'GARMEN' AND UPPER(IFNULL(m.mspk_tipe, '')) = 'MEDIUM' THEN 'GARMEN MEDIUM'
        WHEN IFNULL(dv.Divisi, '-') = 'GARMEN' THEN 'GARMEN LAINNYA'
        ELSE IFNULL(dv.Divisi, '-')
      END                                       AS Divisi,
      c.cus_nama                               AS NamaCustomer,
      m.mspk_nama                              AS NamaMAP,
      m.mspk_jumlah                            AS Jumlah,
      m.mspk_harga * m.mspk_rencana_order      AS NilaiPotensi,
      DATEDIFF(CURDATE(), m.mspk_tanggal)      AS UmurHari
    FROM tmemospk m
    INNER JOIN tcustomer c  ON c.cus_kode = m.mspk_cus_kode
    LEFT  JOIN tdivisi dv   ON dv.kode = m.mspk_divisi
    WHERE m.mspk_tanggal >= ? AND m.mspk_tanggal <= ?
      AND m.mspk_aktif = 'Y'
      AND m.mspk_close = 'N'
    ${whereExtra}
      AND NOT EXISTS (
        SELECT 1 FROM tspk s
        WHERE s.spk_memo = m.mspk_nomor AND s.spk_aktif = 'Y'
      )
      AND NOT EXISTS (
        SELECT 1 FROM tsalesorder so
        WHERE so.so_memo = m.mspk_nomor AND so.so_aktif = 'Y'
      )
    ORDER BY m.mspk_tanggal ASC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, params);
  return rows;
};

const getMapVsSjDashboard = async (user, startDate, endDate) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return null;

  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND m.mspk_divisi = ?";
    params.push(String(user.divisi));
  }

  const sql = `
    SELECT
      COUNT(DISTINCT m.mspk_nomor) AS TotalMAP,
      COUNT(DISTINCT CASE WHEN IFNULL(sj.TotalKirim, 0) = 0
            THEN m.mspk_nomor END) AS BelumKirim,
      COUNT(DISTINCT CASE WHEN IFNULL(sj.TotalKirim, 0) > 0
            AND IFNULL(sj.TotalKirim, 0) < m.mspk_jumlah
            THEN m.mspk_nomor END) AS SebagianKirim,
      COUNT(DISTINCT CASE WHEN IFNULL(sj.TotalKirim, 0) >= m.mspk_jumlah
            THEN m.mspk_nomor END) AS LunasKirim,
      IFNULL(SUM(m.mspk_jumlah), 0)               AS TotalQtyOrder,
      IFNULL(SUM(IFNULL(sj.TotalKirim, 0)), 0)     AS TotalQtyKirim
    FROM tmemospk m
    LEFT JOIN (
      SELECT d.sjd_mspk_nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl_memo d
      INNER JOIN tsj_hdr_memo h ON h.sj_nomor = d.sjd_sj_nomor
      GROUP BY d.sjd_mspk_nomor
    ) sj ON sj.sjd_mspk_nomor = m.mspk_nomor
    WHERE m.mspk_tanggal >= ? AND m.mspk_tanggal <= ?
    ${whereExtra}
  `;

  const [rows] = await db.query(sql, params);
  return rows[0] || {};
};

const getMapBelumKirim = async (
  user,
  limit = 20,
  offset = 0,
  startDate,
  endDate,
) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND m.mspk_divisi = ?";
    params.push(String(user.divisi));
  }
  params.push(limit, offset);

  const sql = `
    SELECT
      m.mspk_nomor                             AS Nomor,
      DATE_FORMAT(m.mspk_tanggal, '%d-%m-%Y') AS Tanggal,
      IFNULL(dv.Divisi, '-')                   AS Divisi,
      c.cus_nama                               AS NamaCustomer,
      m.mspk_nama                              AS NamaMAP,
      m.mspk_jumlah                            AS QtyOrder,
      IFNULL(sj.TotalKirim, 0)                 AS QtyKirim,
      DATE_FORMAT(m.mspk_dateline, '%d-%m-%Y') AS Dateline
    FROM tmemospk m
    INNER JOIN tcustomer c ON c.cus_kode = m.mspk_cus_kode
    LEFT  JOIN tdivisi dv  ON dv.kode = m.mspk_divisi
    LEFT  JOIN (
      SELECT d.sjd_mspk_nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl_memo d
      INNER JOIN tsj_hdr_memo h ON h.sj_nomor = d.sjd_sj_nomor
      GROUP BY d.sjd_mspk_nomor
    ) sj ON sj.sjd_mspk_nomor = m.mspk_nomor
    WHERE m.mspk_tanggal >= ? AND m.mspk_tanggal <= ?
    ${whereExtra}
      AND IFNULL(sj.TotalKirim, 0) < m.mspk_jumlah
    ORDER BY m.mspk_tanggal ASC
    LIMIT ? OFFSET ?
  `;

  const [rows] = await db.query(sql, params);
  return rows;
};

// ── Status Pengiriman MAP — bulanan per divisi (tahun berjalan) ──
// Realisasi = MAP sudah LUNAS kirim (TotalKirim >= mspk_jumlah).
// ⚠️ ASUMSI: hari realisasi dihitung dari mspk_tanggal ke tanggal SJ
// TERAKHIR untuk MAP itu (proxy tanggal lunas) — bukan tanggal pasti qty
// tercapai penuh. Kalau perlu presisi, butuh running-total per SJ (window
// function), belum diimplementasikan di sini.
// Belum Realisasi = umur dari mspk_tanggal sampai hari ini.
const getStatusPengirimanMapBulanan = async (user, tahun) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isSuperViewer(user)) return [];

  const thn = tahun || new Date().getFullYear();
  let whereExtra = "";
  const params = [thn];
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND m.mspk_divisi = ?";
    params.push(String(user.divisi));
  }

  const sql = `
    SELECT DivisiGroup AS Divisi, Bulan, JumlahMAP,
      Real_0_7, Real_8_14, Real_15_30, Real_30plus,
      Belum_0_7, Belum_8_14, Belum_15_30, Belum_30plus
    FROM (
      SELECT
        DivisiGroup, Bulan,
        COUNT(*) AS JumlahMAP,
        SUM(CASE WHEN IsLunas = 1 AND HariRealisasi BETWEEN 0 AND 7 THEN 1 ELSE 0 END) AS Real_0_7,
        SUM(CASE WHEN IsLunas = 1 AND HariRealisasi BETWEEN 8 AND 14 THEN 1 ELSE 0 END) AS Real_8_14,
        SUM(CASE WHEN IsLunas = 1 AND HariRealisasi BETWEEN 15 AND 30 THEN 1 ELSE 0 END) AS Real_15_30,
        SUM(CASE WHEN IsLunas = 1 AND HariRealisasi > 30 THEN 1 ELSE 0 END) AS Real_30plus,
        SUM(CASE WHEN IsLunas = 0 AND UmurHari BETWEEN 0 AND 7 THEN 1 ELSE 0 END) AS Belum_0_7,
        SUM(CASE WHEN IsLunas = 0 AND UmurHari BETWEEN 8 AND 14 THEN 1 ELSE 0 END) AS Belum_8_14,
        SUM(CASE WHEN IsLunas = 0 AND UmurHari BETWEEN 15 AND 30 THEN 1 ELSE 0 END) AS Belum_15_30,
        SUM(CASE WHEN IsLunas = 0 AND UmurHari > 30 THEN 1 ELSE 0 END) AS Belum_30plus
      FROM (
        SELECT
          y.*,
          CASE WHEN y.TotalKirim >= y.Jumlah THEN 1 ELSE 0 END AS IsLunas,
          DATEDIFF(IFNULL(y.TglTerakhirKirim, CURDATE()), y.mspk_tanggal) AS HariRealisasi,
          DATEDIFF(CURDATE(), y.mspk_tanggal) AS UmurHari
        FROM (
          SELECT
            m.mspk_nomor,
            m.mspk_tanggal,
            m.mspk_jumlah AS Jumlah,
            CASE
              WHEN IFNULL(d.Divisi, 'LAINNYA') = 'GARMEN' AND UPPER(IFNULL(m.mspk_tipe, '')) = 'PREMIUM' THEN 'GARMEN PREMIUM'
              WHEN IFNULL(d.Divisi, 'LAINNYA') = 'GARMEN' AND UPPER(IFNULL(m.mspk_tipe, '')) = 'MEDIUM' THEN 'GARMEN MEDIUM'
              WHEN IFNULL(d.Divisi, 'LAINNYA') = 'GARMEN' THEN 'GARMEN LAINNYA'
              ELSE IFNULL(d.Divisi, 'LAINNYA')
            END AS DivisiGroup,
            DATE_FORMAT(m.mspk_tanggal, '%Y-%m') AS Bulan,
            IFNULL(kirim.TotalKirim, 0) AS TotalKirim,
            kirim.TglTerakhirKirim
          FROM tmemospk m
          LEFT JOIN tdivisi d ON d.kode = m.mspk_divisi
          LEFT JOIN (
            SELECT dd.sjd_mspk_nomor, SUM(dd.sjd_jumlah) AS TotalKirim, MAX(hh.sj_tanggal) AS TglTerakhirKirim
            FROM tsj_dtl_memo dd
            INNER JOIN tsj_hdr_memo hh ON hh.sj_nomor = dd.sjd_sj_nomor
            GROUP BY dd.sjd_mspk_nomor
          ) kirim ON kirim.sjd_mspk_nomor = m.mspk_nomor
          WHERE m.mspk_aktif = 'Y'
            AND YEAR(m.mspk_tanggal) = ?
            ${whereExtra}
        ) y
      ) z
      GROUP BY DivisiGroup, Bulan
    ) result
    ORDER BY Divisi, Bulan
  `;

  const [rows] = await db.query(sql, params);

  const byDivisi = {};
  for (const r of rows) {
    if (!byDivisi[r.Divisi]) byDivisi[r.Divisi] = {};
    byDivisi[r.Divisi][r.Bulan] = {
      Bulan: r.Bulan,
      JumlahMAP: Number(r.JumlahMAP) || 0,
      real: [
        Number(r.Real_0_7) || 0,
        Number(r.Real_8_14) || 0,
        Number(r.Real_15_30) || 0,
        Number(r.Real_30plus) || 0,
      ],
      belum: [
        Number(r.Belum_0_7) || 0,
        Number(r.Belum_8_14) || 0,
        Number(r.Belum_15_30) || 0,
        Number(r.Belum_30plus) || 0,
      ],
    };
  }

  const months = [];
  for (let m = 1; m <= 12; m++) {
    months.push(`${thn}-${String(m).padStart(2, "0")}`);
  }

  return Object.keys(byDivisi)
    .sort()
    .map((divisi) => ({
      divisi,
      bulanan: months.map(
        (m) =>
          byDivisi[divisi][m] || {
            Bulan: m,
            JumlahMAP: 0,
            real: [0, 0, 0, 0],
            belum: [0, 0, 0, 0],
          },
      ),
    }));
};

// Cutoff data — transaksi sebelum tanggal ini tidak ikut dihitung
// (konsisten dengan cutoff di Laporan Stok Bahan Barcode & Umur Stok Bahan).
const CUTOFF_DATE = "2024-01-01";

// ── Stok Bahan Slow Moving & Dead Stock — per header bahan (bukan
// per barcode), dikelompokkan per Jenis Bahan. Status header = status
// TERPARAH dari barcode-barcode di bawahnya (Dead Stock > Slowmoving).
// Header yang semua barcode-nya "Perhatian"/normal/tanpa histori cetak
// TIDAK ditampilkan (di luar cakupan laporan ini).
// Threshold umur sama seperti laporan Umur Stok Bahan:
//   Slowmoving > 360 hari, Dead Stock > 720 hari (dari bar_tanggal).
const getStokSlowDeadStockBahan = async (user) => {
  if (
    !MARKETING_BAGIAN.includes((user.bagian || "").toUpperCase()) &&
    !isGudangBahanViewer(user)
  )
    return null;

  const sql = `
    SELECT
      IFNULL(bj.bj_kode, '-') AS JenisKode,
      IFNULL(bj.bj_nama, 'Lainnya') AS JenisNama,
      y.Kode,
      y.Nama,
      y.Satuan,
      y.TotalStok,
      y.UmurTerlama,
      y.Status
    FROM (
      SELECT
        z.Kode,
        b.Bhn_Name AS Nama,
        b.Bhn_satuan AS Satuan,
        SUM(z.Stok) AS TotalStok,
        MAX(z.Umur) AS UmurTerlama,
        CASE
          WHEN MAX(CASE WHEN z.Umur > 720 THEN 1 ELSE 0 END) = 1 THEN 'Dead Stock'
          ELSE 'Slowmoving'
        END AS Status
      FROM (
        SELECT
          x.Kode,
          x.Barcode,
          x.Stok,
          DATEDIFF(CURDATE(), COALESCE(h.bar_tgl_datang, h.bar_tanggal)) AS Umur
        FROM (
          SELECT
            c.mst_brg_kode AS Barcode,
            COALESCE(b9.Bhn_kode, b10.Bhn_kode, b8.Bhn_kode) AS Kode,
            SUM(c.mst_stok_in - c.mst_stok_out) AS Stok
          FROM tmasterstok_barcode c
          LEFT JOIN tbahan b9 ON b9.Bhn_kode = LEFT(c.mst_brg_kode, 9)
          LEFT JOIN tbahan b10 ON b10.Bhn_kode = LEFT(c.mst_brg_kode, 10)
          LEFT JOIN tbahan b8 ON b8.Bhn_kode = LEFT(c.mst_brg_kode, 8)
          WHERE c.mst_aktif = 'Y' AND c.mst_tanggal <= CURDATE()
          GROUP BY c.mst_brg_kode
        ) x
        LEFT JOIN tbahan_barcode_dtl d ON d.bard_barcode = x.Barcode
        LEFT JOIN tbahan_barcode_hdr h ON h.bar_nomor = d.bard_nomor
        WHERE x.Stok <> 0
      ) z
      LEFT JOIN tbahan b ON b.Bhn_kode = z.Kode
      -- BARU: cuma barcode yang UMURNYA SENDIRI sudah slowmoving/dead
      -- stock (>360 hari) yang boleh ikut nambah TotalStok bahan ini —
      -- barcode yang masih "segar" (<=360 hari) tidak ikut tercampur,
      -- meskipun bahannya sama.
      WHERE z.Umur > 360
      GROUP BY z.Kode, b.Bhn_Name, b.Bhn_satuan
    ) y
    LEFT JOIN tbahan_jenis bj ON bj.bj_kode = LEFT(y.Kode, 2)
    ORDER BY JenisNama, y.UmurTerlama DESC
  `;

  const [rows] = await db.query(sql);

  const byJenis = {};
  for (const r of rows) {
    const key = r.JenisNama;
    if (!byJenis[key]) {
      byJenis[key] = {
        jenisKode: r.JenisKode,
        jenisNama: r.JenisNama,
        totalStokPerSatuan: {},
        jmlSlowmoving: 0,
        jmlDeadStock: 0,
        items: [],
      };
    }
    const satuan = r.Satuan || "-";
    byJenis[key].totalStokPerSatuan[satuan] =
      (byJenis[key].totalStokPerSatuan[satuan] || 0) +
      (Number(r.TotalStok) || 0);
    if (r.Status === "Slowmoving") byJenis[key].jmlSlowmoving += 1;
    if (r.Status === "Dead Stock") byJenis[key].jmlDeadStock += 1;
    byJenis[key].items.push({
      Kode: r.Kode,
      Nama: r.Nama,
      Satuan: r.Satuan,
      Stok: Number(r.TotalStok) || 0,
      UmurHari: Number(r.UmurTerlama) || 0,
      Status: r.Status,
    });
  }

  return Object.values(byJenis)
    .map((g) => ({
      ...g,
      totalStokList: Object.entries(g.totalStokPerSatuan).map(
        ([satuan, stok]) => ({ satuan, stok }),
      ),
    }))
    .sort((a, b) => a.jenisNama.localeCompare(b.jenisNama));
};

// ── Konversi 1 KG Kain → Berapa Pcs, per jenis order (divisi 4 —
// Garmen). Dihitung dari REALISASI aktual produksi
// (tmutasiproduksi_hdr), seluruh histori, rata-rata tertimbang
// (total pcs ÷ total kg — bukan rata-rata dari rata-rata per SPK).
// Kategori = jo_nama untuk semua jo_kode divisi 4, KECUALI
// KK/KO/KS (Kaos) yang dipecah lagi jadi Pendek/Panjang berdasarkan
// spk_varian_ukuran (LENGAN_PENDEK/LENGAN_PANJANG). Kaos dengan
// varian lain (STANDAR, POLO, dst) tidak masuk kategori manapun
// di sini — di luar cakupan Pendek/Panjang eksplisit.
// Hanya baris dengan mph_sat_berat = 'KG' yang dihitung.
const getKonversiBabaranAktual = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!MARKETING_BAGIAN.includes(bagian) && !isGudangBahanViewer(user))
    return [];

  const KAOS_KODE = ["KK", "KO", "KS"];

  const sql = `
    SELECT
      CASE
        WHEN s.spk_jo_kode IN (${KAOS_KODE.map(() => "?").join(",")})
          AND s.spk_varian_ukuran = 'LENGAN_PENDEK' THEN 'KAOS_PENDEK'
        WHEN s.spk_jo_kode IN (${KAOS_KODE.map(() => "?").join(",")})
          AND s.spk_varian_ukuran = 'LENGAN_PANJANG' THEN 'KAOS_PANJANG'
        WHEN s.spk_jo_kode IN (${KAOS_KODE.map(() => "?").join(",")}) THEN NULL
        ELSE s.spk_jo_kode
      END AS KategoriKode,
      MAX(CASE
        WHEN s.spk_jo_kode IN (${KAOS_KODE.map(() => "?").join(",")})
          AND s.spk_varian_ukuran = 'LENGAN_PENDEK' THEN 'Kaos Lengan Pendek'
        WHEN s.spk_jo_kode IN (${KAOS_KODE.map(() => "?").join(",")})
          AND s.spk_varian_ukuran = 'LENGAN_PANJANG' THEN 'Kaos Lengan Panjang'
        ELSE jo.jo_nama
      END) AS Label,
      SUM(h.mph_jumlah) AS TotalPcs,
      SUM(h.mph_qty_berat) AS TotalKg,
      SUM(h.mph_jumlah) / NULLIF(SUM(h.mph_qty_berat), 0) AS PcsPerKg
    FROM tmutasiproduksi_hdr h
    INNER JOIN tspk s ON s.spk_nomor = h.mph_spk_nomor
    INNER JOIN tjenisorder jo ON jo.jo_kode = s.spk_jo_kode
    WHERE h.mph_sat_berat = 'KG'
      AND jo.jo_divisi = 4
    GROUP BY KategoriKode
    HAVING KategoriKode IS NOT NULL
    ORDER BY Label
  `;

  const params = [
    ...KAOS_KODE,
    ...KAOS_KODE,
    ...KAOS_KODE,
    ...KAOS_KODE,
    ...KAOS_KODE,
  ];

  const [rows] = await db.query(sql, params);

  return rows.map((r) => ({
    kategori: r.KategoriKode,
    label: r.Label,
    totalPcs: Number(r.TotalPcs) || 0,
    totalKg: Number(r.TotalKg) || 0,
    pcsPerKg: Number(r.PcsPerKg) || 0,
  }));
};

const getSpkBelumMkbCount = async (user) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT COUNT(*) AS Total
    FROM tsalesorder s
    WHERE s.so_aktif = 'Y'
      AND s.so_cmo <> ''
      AND s.so_jo_kode NOT IN ('BR', 'SB', 'SD', 'PL')
      AND s.so_bahan = 'Y'
      AND LEFT(s.so_divisi, 1) IN ('3', '4', '6')
      AND s.so_nomor NOT IN (
        SELECT h.MKB_SPK_NOMOR
        FROM tmkb_hdr h
        WHERE h.MKB_SPK_NOMOR <> ''
      )
      AND s.so_tanggal >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
  `;

  const [rows] = await db.query(sql);
  return rows[0]?.Total || 0;
};

// ── 2. Aktivitas Hari Ini (SPK baru + SO baru + MAP baru + SJ baru + penawaran baru + invoice baru) ──
const getAktivitasHariIni = async (limit = 20, offset = 0) => {
  const sql = `
    SELECT * FROM (
      SELECT
        'SPK' AS jenis,
        s.spk_nomor AS nomor,
        s.spk_nama AS nama,
        d.divisi AS divisi,
        DATE_FORMAT(s.date_create, '%H:%i') AS jam,
        s.date_create AS waktu
      FROM tspk s
      LEFT JOIN tdivisi d ON d.kode = s.spk_divisi
      WHERE s.date_create >= CURDATE() AND s.date_create < CURDATE() + INTERVAL 1 DAY
        AND s.spk_aktif = 'Y'

      UNION ALL

      SELECT
        'SO' AS jenis,
        so.so_nomor AS nomor,
        so.so_nama AS nama,
        d.divisi AS divisi,
        DATE_FORMAT(so.date_create, '%H:%i') AS jam,
        so.date_create AS waktu
      FROM tsalesorder so
      LEFT JOIN tdivisi d ON d.kode = so.so_divisi
      WHERE so.date_create >= CURDATE() AND so.date_create < CURDATE() + INTERVAL 1 DAY
        AND so.so_aktif = 'Y'

      UNION ALL

      SELECT
        'MAP' AS jenis,
        m.mspk_nomor AS nomor,
        m.mspk_nama AS nama,
        d.divisi AS divisi,
        DATE_FORMAT(m.date_create, '%H:%i') AS jam,
        m.date_create AS waktu
      FROM tmemospk m
      LEFT JOIN tdivisi d ON d.kode = m.mspk_divisi
      WHERE m.date_create >= CURDATE() AND m.date_create < CURDATE() + INTERVAL 1 DAY
        AND m.mspk_aktif = 'Y'

      UNION ALL

      SELECT
        'SJ' AS jenis,
        h.sj_nomor AS nomor,
        h.sj_keterangan AS nama,
        d.divisi AS divisi,
        DATE_FORMAT(h.date_create, '%H:%i') AS jam,
        h.date_create AS waktu
      FROM tsj_hdr h
      LEFT JOIN tdivisi d ON d.kode = h.sj_divisi
      WHERE h.date_create >= CURDATE() AND h.date_create < CURDATE() + INTERVAL 1 DAY

      UNION ALL

      SELECT
        'PENAWARAN' AS jenis,
        h.pen_nomor AS nomor,
        h.pen_keterangan AS nama,
        d.divisi AS divisi,
        DATE_FORMAT(h.date_create, '%H:%i') AS jam,
        h.date_create AS waktu
      FROM tpenawaran_hdr h
      LEFT JOIN tdivisi d ON d.kode = h.pen_divisi
      WHERE h.date_create >= CURDATE() AND h.date_create < CURDATE() + INTERVAL 1 DAY

      UNION ALL

      -- [FIX] OR di sini beda kasus dari OR-join sebelumnya: ini OR di WHERE
      -- antar 2 kolom pada tabel yang sama, MariaDB bisa index_merge selama
      -- masing-masing kolom sargable & ada index sendiri-sendiri.
      SELECT
        'INVOICE' AS jenis,
        a.inv_nomor AS nomor,
        a.inv_keterangan AS nama,
        p.perush_nama AS divisi,
        DATE_FORMAT(IFNULL(a.date_create, a.inv_tanggal), '%H:%i') AS jam,
        IFNULL(a.date_create, a.inv_tanggal) AS waktu
      FROM tinv_hdr a
      LEFT JOIN tperusahaan p ON p.perush_kode = a.inv_perush_kode
      WHERE (
          (a.inv_tanggal >= CURDATE() AND a.inv_tanggal < CURDATE() + INTERVAL 1 DAY)
          OR
          (a.date_create >= CURDATE() AND a.date_create < CURDATE() + INTERVAL 1 DAY)
        )
        AND a.inv_status_otomatis <> 1
    ) akt
    ORDER BY waktu DESC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

const getAktivitasHariIniCount = async () => {
  const sql = `
    SELECT SUM(cnt) AS total FROM (
      SELECT COUNT(*) AS cnt FROM tspk
        WHERE (DATE(spk_tanggal) = CURDATE() OR DATE(date_create) = CURDATE()) AND spk_aktif = 'Y'
      UNION ALL
      SELECT COUNT(*) FROM tsalesorder
        WHERE (DATE(so_tanggal) = CURDATE() OR DATE(date_create) = CURDATE()) AND so_aktif = 'Y'
      UNION ALL
      SELECT COUNT(*) FROM tmemospk
        WHERE (DATE(mspk_tanggal) = CURDATE() OR DATE(date_create) = CURDATE()) AND mspk_aktif = 'Y'
      UNION ALL
      SELECT COUNT(*) FROM tsj_hdr WHERE DATE(date_create) = CURDATE()
      UNION ALL
      SELECT COUNT(*) FROM tpenawaran_hdr WHERE DATE(date_create) = CURDATE()
      UNION ALL
      SELECT COUNT(*) FROM tinv_hdr
        WHERE (DATE(inv_tanggal) = CURDATE() OR DATE(date_create) = CURDATE()) AND inv_status_otomatis <> 1
    ) x
  `;
  const [rows] = await db.query(sql);
  return Number(rows[0]?.total || 0);
};

// ── 3. Trend SPK vs SO vs MAP, 7 hari terakhir (untuk C3 chart) ──
const getTrendSpk7Hari = async () => {
  const sql = `
    SELECT
      DATE_FORMAT(tgl, '%d/%m')   AS label,
      IFNULL(spk_baru, 0)         AS spk_baru,
      IFNULL(so_baru, 0)          AS so_baru,
      IFNULL(map_baru, 0)         AS map_baru
    FROM (
      SELECT DATE_SUB(CURDATE(), INTERVAL n DAY) AS tgl
      FROM (
        SELECT 0 n UNION SELECT 1 UNION SELECT 2 UNION SELECT 3
        UNION SELECT 4 UNION SELECT 5 UNION SELECT 6
      ) nums
    ) dates
    LEFT JOIN (
      SELECT DATE(spk_tanggal) AS tgl_spk, COUNT(*) AS spk_baru
      FROM tspk
      WHERE spk_tanggal >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
        AND spk_aktif = 'Y'
      GROUP BY DATE(spk_tanggal)
    ) s ON s.tgl_spk = dates.tgl
    LEFT JOIN (
      SELECT DATE(so_tanggal) AS tgl_so, COUNT(*) AS so_baru
      FROM tsalesorder
      WHERE so_tanggal >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
        AND so_aktif = 'Y'
      GROUP BY DATE(so_tanggal)
    ) so ON so.tgl_so = dates.tgl
    LEFT JOIN (
      SELECT DATE(mspk_tanggal) AS tgl_map, COUNT(*) AS map_baru
      FROM tmemospk
      WHERE mspk_tanggal >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
        AND mspk_aktif = 'Y'
      GROUP BY DATE(mspk_tanggal)
    ) m ON m.tgl_map = dates.tgl
    ORDER BY tgl ASC
  `;
  const [rows] = await db.query(sql);
  return rows;
};

// Definisi "pending" per jenis approval. HARUS sama dengan filter "belumAccSaja"
// di daftar masing-masing (approvalService.js) agar bulatan = isi daftar.
// `id` sama dengan id di ToolsApprovalView.vue; `menuId` = hak view di thakuser.
const APPROVAL_PENDING = [
  {
    id: "piutang_90",
    menuId: 256,
    sql: `SELECT COUNT(*) AS n FROM tcustomer_pin WHERE cusp_acc = ''`,
  },
  {
    id: "harga_nol",
    menuId: 257,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin WHERE pin_acc = ''`,
  },
  {
    id: "prioritas",
    menuId: 258,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin_prioritas WHERE pin_acc = ''`,
  },
  {
    id: "perubahan_data",
    menuId: 259,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin5
          WHERE pin_jenis IN ('UBAH', 'TUTUPBUKU', 'INVOICE') AND pin_acc = ''`,
  },
  {
    id: "invoice_blmsj",
    menuId: 260,
    sql: `SELECT COUNT(*) AS n FROM tapprove p
          INNER JOIN tinv_hdr h ON h.INV_nomor = p.pin_nomor
          WHERE p.pin_jenis = 'INVBLMSJ' AND p.pin_acc = ''`,
  },
  {
    id: "hapus_data",
    menuId: 261,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin5
          WHERE pin_jenis = 'HAPUS' AND pin_acc = ''`,
  },
  {
    id: "pembatalan_spk",
    menuId: 262,
    sql: `SELECT COUNT(*) AS n FROM tspk_formbatal WHERE fb_apv_user = ''`,
  },
  {
    id: "plafon_manager",
    menuId: 263,
    sql: `SELECT COUNT(*) AS n FROM tcustomer
          WHERE cus_plafon_acc = 'PENDING_MANAGER'
            AND cus_plafon > 0 AND cus_plafon < ?`,
    params: [BATAS_PLAFON_DIREKTUR],
  },
  {
    id: "plafon_direksi",
    menuId: 264,
    sql: `SELECT COUNT(*) AS n FROM tcustomer
          WHERE cus_plafon_acc = 'PENDING_DIREKSI'
            AND cus_plafon >= ?`,
    params: [BATAS_PLAFON_DIREKTUR],
  },
  {
    id: "ganti_qty_kain",
    menuId: 265,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin5
          WHERE pin_jenis = 'GANTI' AND pin_acc = ''`,
  },
  {
    id: "mutasi_noplan",
    menuId: 266,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin5
          WHERE pin_trs = 'MUTASI PRODUKSI NOPLAN' AND pin_acc = ''`,
  },
  {
    id: "spk_cetak_ulang",
    menuId: 267,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin5
          WHERE pin_trs = 'SPK CETAK ULANG' AND pin_acc = ''`,
  },
  {
    id: "nopo",
    menuId: 268,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin5
          WHERE pin_jenis = 'NOPO' AND pin_trs IN ('SO', 'MAP') AND pin_acc = ''`,
  },
  {
    id: "realisasi_beda_bahan",
    menuId: 269,
    sql: `SELECT COUNT(*) AS n FROM tspk_pin5
          WHERE pin_trs = 'REALISASI BEDA BAHAN' AND pin_acc = ''`,
  },
];

// Hanya jenis yang user punya hak view-nya (sama dengan availableApprovals di
// ToolsApprovalView.vue). Jenis tanpa hak tidak ikut dikembalikan.
const getApprovalPendingCount = async (userKode) => {
  const [hak] = await db.query(
    `SELECT hak_men_id AS id FROM thakuser
     WHERE hak_user_kode = ? AND hak_men_view = 'Y' AND hak_men_id IN (?)`,
    [userKode, APPROVAL_PENDING.map((a) => a.menuId)],
  );
  const boleh = new Set(hak.map((r) => Number(r.id)));

  const hasil = await Promise.all(
    APPROVAL_PENDING.filter((a) => boleh.has(a.menuId)).map(async (a) => {
      const [[row]] = await db.query(a.sql, a.params || []);
      return [a.id, Number(row.n)];
    }),
  );
  return Object.fromEntries(hasil);
};

// ── Pipeline SPK → Produksi (funnel), filter by spk_dateline ──
const getPipelineSpkProduksi = async (user, startDate, endDate) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  let whereExtra = "";
  const params = [startDate, endDate];
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND s.spk_divisi = ?";
    params.push(String(user.divisi));
  }

  const sql = `
    SELECT
      COUNT(DISTINCT s.spk_nomor) AS TotalMasuk,
      SUM(s.spk_jumlah) AS TotalQtyOrder,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tmkb_hdr k
        WHERE k.MKB_SPK_NOMOR = IFNULL(NULLIF(s.spk_so_ref, ''), s.spk_nomor)
      ) THEN s.spk_nomor END) AS AdaMkb,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tproduksiminta_hdr h WHERE h.promin_spk_nomor = s.spk_nomor
      ) THEN s.spk_nomor END) AS AdaRealisasi,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tmutasiproduksi_hdr h
        WHERE h.mph_spk_nomor = s.spk_nomor
          AND (h.mph_gdgasal = 'GP001' OR h.mph_gdgasal = 'GP015')
          AND h.mph_nomaterial <> ''
      ) THEN s.spk_nomor END) AS AdaLhk,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tstbj_dtl d WHERE d.STBJD_SPK_Nomor = s.spk_nomor
      ) THEN s.spk_nomor END) AS AdaStbj,
      SUM(CASE WHEN EXISTS (
        SELECT 1 FROM tstbj_dtl d WHERE d.STBJD_SPK_Nomor = s.spk_nomor
      ) THEN s.spk_jumlah ELSE 0 END) AS TotalQtyJadi,
      COUNT(DISTINCT CASE
        WHEN IFNULL(k1.TotalKirim, 0) + IFNULL(k2.TotalKirim, 0) > 0
        THEN s.spk_nomor END) AS AdaKirim,
      SUM(CASE
        WHEN IFNULL(k1.TotalKirim, 0) + IFNULL(k2.TotalKirim, 0) > 0
        THEN s.spk_jumlah ELSE 0 END) AS TotalQtyKirim
    FROM tspk s
    LEFT JOIN (
      SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      WHERE h.sj_approve <> 2
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
      GROUP BY d.sjd_spk_nomor
    ) k1 ON k1.Nomor = s.spk_nomor
    LEFT JOIN (
      SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      WHERE h.sj_approve <> 2
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
      GROUP BY d.sjd_spk_nomor
    ) k2 ON k2.Nomor = NULLIF(s.spk_so_ref, '') AND s.spk_so_ref <> s.spk_nomor
    WHERE s.spk_aktif = 'Y'
      AND s.spk_divisi IN (3, 4, 6)
      AND s.spk_dateline >= ? AND s.spk_dateline <= ?
      AND s.spk_close = 0
      AND s.spk_cmo <> ''
      AND s.spk_jo_kode NOT IN ('BR', 'SB', 'SD', 'PL')
      ${whereExtra}
  `;

  const [rows] = await db.query(sql, params);
  return rows[0] || {};
};

const getSpkSudahKirim = async (
  user,
  startDate,
  endDate,
  namaSpk,
  limit = 30,
) => {
  const params = [startDate, endDate];
  let whereNama = "";
  if (namaSpk) {
    whereNama = "AND s.spk_nama LIKE ?";
    params.push(`%${namaSpk}%`);
  }
  params.push(limit);

  const sql = `
    SELECT
      d.SJD_SPK_Nomor AS Nomor,
      s.spk_nama AS Nama,
      DATE_FORMAT(MIN(h.SJ_Tanggal), '%d-%m-%Y') AS TanggalKirimPertama,
      DATE_FORMAT(MAX(h.SJ_Tanggal), '%d-%m-%Y') AS TanggalKirimTerakhir,
      COUNT(DISTINCT h.SJ_Nomor) AS JumlahSj,
      SUM(d.SJD_Jumlah) AS TotalJumlahDikirim
    FROM tsj_dtl d
    INNER JOIN tsj_hdr h ON h.SJ_Nomor = d.SJD_SJ_Nomor
    LEFT JOIN tspk s ON s.spk_nomor = d.SJD_SPK_Nomor
    WHERE DATE(h.SJ_Tanggal) >= ? AND DATE(h.SJ_Tanggal) <= ?
      ${whereNama}
    GROUP BY d.SJD_SPK_Nomor, s.spk_nama
    ORDER BY MAX(h.SJ_Tanggal) DESC
    LIMIT ?
  `;
  const [rows] = await db.query(sql, params);
  return rows;
};

const getSpkDibuatSudahKirim = async (
  startDate,
  endDate,
  namaSpk,
  limit = 30,
) => {
  const params = [startDate, endDate];
  let whereNama = "";
  if (namaSpk) {
    whereNama = "AND s.spk_nama LIKE ?";
    params.push(`%${namaSpk}%`);
  }
  params.push(limit);

  const sql = `
    SELECT
      s.spk_nomor AS Nomor,
      s.spk_nama AS Nama,
      DATE_FORMAT(s.spk_tanggal, '%d-%m-%Y') AS TanggalDibuat,
      DATE_FORMAT(s.spk_dateline, '%d-%m-%Y') AS Dateline,
      DATE_FORMAT(MIN(h.SJ_Tanggal), '%d-%m-%Y') AS TanggalKirimPertama,
      SUM(d.SJD_Jumlah) AS TotalJumlahDikirim
    FROM tspk s
    INNER JOIN tsj_dtl d ON d.SJD_SPK_Nomor = s.spk_nomor
    INNER JOIN tsj_hdr h ON h.SJ_Nomor = d.SJD_SJ_Nomor
    WHERE s.spk_tanggal >= ? AND s.spk_tanggal <= ?
      ${whereNama}
    GROUP BY s.spk_nomor, s.spk_nama, s.spk_tanggal, s.spk_dateline
    ORDER BY s.spk_tanggal DESC
    LIMIT ?
  `;
  const [rows] = await db.query(sql, params);
  return rows;
};

// ── Bahan Kurang — base query SEKARANG termasuk detail per bahan
// (Kode, NamaBahan, Satuan), bukan cuma agregat SPK ──
const bahanKurangBaseQuery = `
  SELECT
    IFNULL(sp.spk_nomor, mm.mspk_nomor) AS Nomor,
    IFNULL(sp.spk_nama, mm.mspk_nama) AS NamaSpk,
    d.mkbd_bhn_kode AS Kode,
    b.Bhn_Name AS NamaBahan,
    b.Bhn_satuan AS Satuan,
    (d.mkbd_jumlah - (
      d.mkbd_jumlah_RS +
      IFNULL((
        SELECT SUM(dd.bpbd_Jumlah) FROM tbpb_dtl dd
        INNER JOIN tbpb_hdr hh ON hh.bpb_Nomor = dd.bpbd_bpb_Nomor
        WHERE hh.bpb_po_Nomor = i.pod_po_Nomor AND dd.bpbd_bhn_kode = i.pod_bhn_kode
      ), 0) +
      IFNULL((
        SELECT SUM(dd.bpbd_Jumlah) FROM tbpb_dtl dd
        INNER JOIN tbpb_hdr hh ON hh.bpb_Nomor = dd.bpbd_bpb_Nomor
        WHERE hh.bpb_po_Nomor = '' AND dd.bpbd_mkb = h.MKB_NOMOR
          AND dd.bpbd_bhn_kode = d.mkbd_bhn_kode
      ), 0)
    )) AS Kurang
  FROM tmkb_hdr h
  INNER JOIN tmkb_dtl d ON h.MKB_NOMOR = d.mkbd_mkb_nomor
  LEFT JOIN tbahan b ON b.Bhn_kode = d.mkbd_bhn_kode
  LEFT JOIN tpo_dtl i ON i.pod_mkb_nomor = d.mkbd_mkb_nomor AND i.pod_bhn_kode = d.mkbd_bhn_kode
  LEFT JOIN tspk sp ON sp.spk_nomor = h.MKB_SPK_NOMOR
    AND sp.spk_aktif = 'Y' AND sp.spk_close = 0 AND sp.spk_jumlah_jadi < sp.spk_jumlah
  LEFT JOIN tmemospk mm ON mm.mspk_nomor = h.MKB_SPK_NOMOR AND mm.mspk_aktif = 'Y'
  WHERE sp.spk_nomor IS NOT NULL OR mm.mspk_nomor IS NOT NULL
`;

const bahanKurangAllowed = (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  return GUDANG_BAGIAN.includes(bagian) || isSuperViewer(user);
};

const loadBahanKurang = () =>
  memo(
    "bahankurang:all",
    CACHE_TTL,
    async () => {
      const [rows] = await db.query(`
        SELECT y.Nomor, y.NamaSpk, y.Kode, y.NamaBahan, y.Satuan, y.Kurang
        FROM (${bahanKurangBaseQuery}) y
        WHERE y.Kurang > 0
      `);

      const bySpk = new Map();
      for (const r of rows) {
        let g = bySpk.get(r.Nomor);
        if (!g) {
          g = { Nomor: r.Nomor, NamaSpk: r.NamaSpk, total: 0, bahanList: [] };
          bySpk.set(r.Nomor, g);
        }
        g.total += Number(r.Kurang) || 0;
        g.bahanList.push({
          Kode: r.Kode,
          NamaBahan: r.NamaBahan,
          Satuan: r.Satuan,
          Kurang: r.Kurang,
        });
      }

      return [...bySpk.values()]
        .sort((a, b) => b.total - a.total || (a.Nomor < b.Nomor ? -1 : 1))
        .map((g) => ({
          Nomor: g.Nomor,
          NamaSpk: g.NamaSpk,
          JmlBahanKurang: g.bahanList.length,
          bahanList: g.bahanList.sort(
            (a, b) => (Number(b.Kurang) || 0) - (Number(a.Kurang) || 0),
          ),
        }));
    },
    "bahanKurang",
  );

const getBahanKurangCount = async (user) => {
  if (!bahanKurangAllowed(user)) return { total: 0 };
  const list = await loadBahanKurang();
  return { total: list.length };
};

const getBahanKurangList = async (user, limit = 20, offset = 0) => {
  if (!bahanKurangAllowed(user)) return [];
  const list = await loadBahanKurang();
  const o = Number(offset) || 0;
  return list.slice(o, o + (Number(limit) || 20));
};

// ── SPK Belum MKB — list ber-paginasi (count reuse getSpkBelumMkbCount
// yang sudah ada) ──
const getSpkBelumMkbListPaged = async (user, limit = 20, offset = 0) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT
      s.so_nomor AS Nomor,
      s.so_nama AS Nama,
      DATE_FORMAT(s.so_tanggal, '%d-%m-%Y') AS Tanggal,
      DATE_FORMAT(s.so_dateline, '%d-%m-%Y') AS Dateline,
      DATEDIFF(s.so_dateline, CURDATE()) AS SisaHari
    FROM tsalesorder s
    WHERE s.so_aktif = 'Y'
      AND s.so_cmo <> ''
      AND s.so_jo_kode NOT IN ('BR', 'SB', 'SD', 'PL')
      AND s.so_bahan = 'Y'
      AND LEFT(s.so_divisi, 1) IN ('3', '4', '6')
      AND s.so_nomor NOT IN (
        SELECT h.MKB_SPK_NOMOR FROM tmkb_hdr h WHERE h.MKB_SPK_NOMOR <> ''
      )
      AND s.so_tanggal >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
    ORDER BY s.so_dateline ASC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ── Panel 4: PO Jasa vs BPB Jasa summary (bulan berjalan) ──
// Status logic persis sama seperti laporan Approve PO Jasa:
//   pojh_status_rec <> 1                                   → Belum
//   pojh_status_rec = 1 DAN masih ada detail pojd_status=0  → Proses
//   pojh_status_rec = 1 DAN semua detail sudah settled      → Closed
const getPoJasaVsBpjSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const sql = `
    SELECT
      COUNT(*) AS TotalPO,
      SUM(CASE WHEN h.pojh_status_rec <> 1 THEN 1 ELSE 0 END) AS Belum,
      SUM(CASE WHEN h.pojh_status_rec = 1 AND EXISTS (
            SELECT 1 FROM tpojasa_dtl d
            WHERE d.pojd_status = 0 AND d.pojd_pojh_nomor = h.pojh_nomor
          ) THEN 1 ELSE 0 END) AS Proses,
      SUM(CASE WHEN h.pojh_status_rec = 1 AND NOT EXISTS (
            SELECT 1 FROM tpojasa_dtl d
            WHERE d.pojd_status = 0 AND d.pojd_pojh_nomor = h.pojh_nomor
          ) THEN 1 ELSE 0 END) AS Closed
    FROM tpojasa_hdr h
    WHERE h.pojh_tanggal >= DATE_FORMAT(NOW(), '%Y-%m-01')
      AND h.pojh_tanggal <= CURDATE()
  `;

  const [rows] = await db.query(sql);
  return rows[0] || {};
};

// ── Outstanding PO Mitra — summary + list ber-paginasi (slice
// in-memory dari getBrowse 514, sudah sorted by Kurang desc) ──
const loadOutstandingPoMitra = () => {
  const startDate = new Date().toISOString().slice(0, 8) + "01";
  const endDate = new Date().toISOString().substring(0, 10);
  return memo(`opm:${startDate}:${endDate}`, CACHE_TTL, () =>
    outstandingPoMitraService.getBrowse(startDate, endDate, "ALL"),
  );
};

const getOutstandingPoMitraSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const rows = await loadOutstandingPoMitra();
  const totalMitra = rows.length;
  const totalKurang = rows.reduce((s, r) => s + Number(r.Kurang || 0), 0);
  return { totalMitra, totalKurang };
};

const getOutstandingPoMitraList = async (user, limit = 20, offset = 0) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return [];

  const rows = await loadOutstandingPoMitra();
  const sorted = [...rows].sort(
    (a, b) => Number(b.Kurang || 0) - Number(a.Kurang || 0),
  );
  return sorted.slice(offset, offset + limit);
};

// ── Efisiensi Babaran — summary + list ber-paginasi (slice in-memory
// dari getBrowse 509 mode 'spk', sorted by Minus asc) ──
const loadEfisiensiBabaran = () => {
  const startDate = new Date().toISOString().slice(0, 8) + "01";
  const endDate = new Date().toISOString().substring(0, 10);
  return memo(`efb:${startDate}:${endDate}`, CACHE_TTL, () =>
    standartBabaranVsRealisasiService.getBrowse(
      startDate,
      endDate,
      "ALL",
      "spk",
    ),
  );
};

const getEfisiensiBabaranSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const rows = await loadEfisiensiBabaran();
  const totalSpk = rows.length;
  const spkDeviasi = rows.filter((r) => Number(r.Minus) < 0);
  return {
    totalSpk,
    jmlDeviasi: spkDeviasi.length,
    pctDeviasi: totalSpk ? Math.round((spkDeviasi.length / totalSpk) * 100) : 0,
  };
};

const getEfisiensiBabaranList = async (user, limit = 20, offset = 0) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return [];

  const rows = await loadEfisiensiBabaran();
  const spkDeviasi = rows.filter((r) => Number(r.Minus) < 0);
  const sorted = [...spkDeviasi].sort(
    (a, b) => Number(a.Minus) - Number(b.Minus),
  );
  return sorted.slice(offset, offset + limit).map((r) => ({
    Nomor: r.Nomor,
    Nama: r.Nama,
    Customer: r.Customer,
    Minus: r.Minus,
    Status: r.Status,
  }));
};

// ── Stok Acc vs MKA — item aksesoris yang StokAcc < Mka (Free < 0),
// reuse getBrowse 569, filter+sort di JS (dataset per bulan relatif
// kecil, aman tanpa query SQL terpisah) ──
const loadStokAccVsMka = () => {
  const startDate = new Date().toISOString().slice(0, 8) + "01";
  const endDate = new Date().toISOString().substring(0, 10);
  return memo(`sam:${startDate}:${endDate}`, CACHE_TTL, () =>
    stokAccVsMkaService.getBrowse(startDate, endDate),
  ).then((rows) => ({ rows, startDate, endDate }));
};

const getStokAccVsMkaCount = async (user) => {
  if (!isGudangBahanViewer(user)) return null;

  const { rows } = await loadStokAccVsMka();
  const kurang = rows.filter(
    (r) => Number(r.Free) < 0 && Number(r.StokAcc) >= 0,
  );
  return { total: kurang.length };
};

const getStokAccVsMkaList = async (user, limit = 20, offset = 0) => {
  if (!isGudangBahanViewer(user)) return null;

  const { rows, startDate, endDate } = await loadStokAccVsMka();
  const kurang = rows.filter(
    (r) => Number(r.Free) < 0 && Number(r.StokAcc) >= 0,
  );
  const sorted = [...kurang].sort((a, b) => Number(a.Free) - Number(b.Free));
  const page = sorted.slice(offset, offset + limit);

  return Promise.all(
    page.map(async (r) => {
      const dtl = await memo(
        `sam-dtl:${r.Kode}:${startDate}:${endDate}`,
        CACHE_TTL,
        () => stokAccVsMkaService.getDetail(r.Kode, startDate, endDate),
      );
      return {
        Kode: r.Kode,
        Nama: r.Nama,
        Satuan: r.Satuan,
        StokAcc: r.StokAcc,
        Mka: r.Mka,
        Free: r.Free,
        spkList: dtl.map((d) => ({
          NomorMka: d.NomorMKA,
          Spk: d.Spk,
          NamaSpk: d.Nama,
          Mka: d.Mka,
          Realisasi: d.Realisasi,
          Sisa: Number(d.Mka) - Number(d.Realisasi),
        })),
      };
    }),
  );
};

// ── Metric ringkas Barang Jadi ──
const getBarangJadiMetric = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = ["ADMIN", "PRODUKSI", "PPIC"];
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const startDate = new Date().toISOString().slice(0, 8) + "01";
  const endDate = new Date().toISOString().substring(0, 10);

  const [stokRows, mutasiRows] = await Promise.all([
    memoSwr("sbj:", 5 * 60 * 1000, () => stokBarangJadiService.getBrowse("")),
    memoSwr(`mbj:${startDate}:${endDate}`, 5 * 60 * 1000, () =>
      mutasiStokBarangJadiService.getBrowse(startDate, endDate, "", false),
    ),
  ]);

  const distinctKode = new Set(stokRows.map((r) => r.Kode));
  const totalStok = stokRows.reduce((s, r) => s + Number(r.Stok || 0), 0);
  const itemMinus = mutasiRows.filter((r) => Number(r.StokAkhir) < 0);

  return {
    TotalItem: distinctKode.size,
    TotalStok: totalStok,
    ItemBergerak: mutasiRows.length,
    ItemMinus: itemMinus.length,
  };
};

// ── Stok Barang Jadi saat ini — reuse getBrowse 506, sort desc Stok ──
const getStokBarangJadiList = async (
  user,
  limit = 20,
  offset = 0,
  gudang = "",
) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = ["ADMIN", "PRODUKSI", "PPIC"];
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return [];

  const rows = await memoSwr(`sbj:${gudang}`, 5 * 60 * 1000, () =>
    stokBarangJadiService.getBrowse(gudang),
  );

  const sorted = [...rows].sort((a, b) => Number(b.Stok) - Number(a.Stok));
  return sorted.slice(offset, offset + limit).map((r) => ({
    Kode: r.Kode,
    Nama: r.Nama,
    Ukuran: r.Ukuran,
    Gudang: r.Gudang,
    Stok: r.Stok,
    Customer: r.Customer,
  }));
};

// ── Mutasi Barang Jadi bulan ini — reuse getBrowse 508, sort by
// |pergerakan bersih| desc (item paling aktif duluan) ──
const getMutasiBarangJadiList = async (user, limit = 20, offset = 0) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = ["ADMIN", "PRODUKSI", "PPIC"];
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return [];

  const startDate = new Date().toISOString().slice(0, 8) + "01";
  const endDate = new Date().toISOString().substring(0, 10);
  const rows = await memoSwr(`mbj:${startDate}:${endDate}`, 5 * 60 * 1000, () =>
    mutasiStokBarangJadiService.getBrowse(startDate, endDate, "", false),
  );

  const withNet = rows.map((r) => ({
    ...r,
    _net: Math.abs(
      Number(r.Stbj) +
        Number(r.MutasiMasuk) +
        Number(r.Koreksi) -
        (Number(r.SuratJalan) + Number(r.MutasiKeluar)),
    ),
  }));
  const sorted = withNet.sort((a, b) => b._net - a._net);
  return sorted.slice(offset, offset + limit).map((r) => ({
    Kode: r.Kode,
    Nama: r.Nama,
    Ukuran: r.Ukuran,
    Stbj: r.Stbj,
    MutasiMasuk: r.MutasiMasuk,
    Koreksi: r.Koreksi,
    SuratJalan: r.SuratJalan,
    MutasiKeluar: r.MutasiKeluar,
    StokAkhir: r.StokAkhir,
  }));
};

// ── Pipeline Penyelesaian SPK (SPK Aktif -> STBJ -> Kirim -> Full Invoice) ──
const getPipelinePenyelesaianSpk = async (user, startDate, endDate) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND s.spk_divisi = ?";
    params.push(String(user.divisi));
  }

  const sql = `
    SELECT
      COUNT(DISTINCT s.spk_nomor) AS TotalAktif,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tstbj_dtl d WHERE d.STBJD_SPK_Nomor = s.spk_nomor
      ) THEN s.spk_nomor END) AS SudahStbj,
      COUNT(DISTINCT CASE
        WHEN IFNULL(k1.TotalKirim, 0) + IFNULL(k2.TotalKirim, 0) > 0
        THEN s.spk_nomor END) AS SudahKirim,
      COUNT(DISTINCT CASE
        WHEN IFNULL(k1.TotalKirim, 0) + IFNULL(k2.TotalKirim, 0) > 0
         AND IFNULL(i1.TotalInvoice, 0) + IFNULL(i2.TotalInvoice, 0)
             >= IFNULL(k1.TotalKirim, 0) + IFNULL(k2.TotalKirim, 0)
        THEN s.spk_nomor END) AS FullInvoice
    FROM tspk s
    LEFT JOIN (
      SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      WHERE h.sj_approve <> 2
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
      GROUP BY d.sjd_spk_nomor
    ) k1 ON k1.Nomor = s.spk_nomor
    LEFT JOIN (
      SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      WHERE h.sj_approve <> 2
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
      GROUP BY d.sjd_spk_nomor
    ) k2 ON k2.Nomor = NULLIF(s.spk_so_ref, '') AND s.spk_so_ref <> s.spk_nomor
    LEFT JOIN (
      SELECT d.invd_spk_nomor AS Nomor, SUM(d.invd_jumlah) AS TotalInvoice
      FROM tinv_dtl d
      INNER JOIN tinv_hdr h ON h.inv_nomor = d.invd_inv_nomor
      WHERE h.inv_status_otomatis = 0
      GROUP BY d.invd_spk_nomor
    ) i1 ON i1.Nomor = s.spk_nomor
    LEFT JOIN (
      SELECT d.invd_spk_nomor AS Nomor, SUM(d.invd_jumlah) AS TotalInvoice
      FROM tinv_dtl d
      INNER JOIN tinv_hdr h ON h.inv_nomor = d.invd_inv_nomor
      WHERE h.inv_status_otomatis = 0
      GROUP BY d.invd_spk_nomor
    ) i2 ON i2.Nomor = NULLIF(s.spk_so_ref, '') AND s.spk_so_ref <> s.spk_nomor
    WHERE s.spk_aktif = 'Y'
      AND s.spk_divisi IN (3, 4, 6)
      AND s.spk_dateline >= ? AND s.spk_dateline <= ?
      AND s.spk_close = 0
      AND s.spk_cmo <> ''
      AND s.spk_jo_kode NOT IN ('BR', 'SB', 'SD', 'PL')
      ${whereExtra}
  `;

  const [rows] = await db.query(sql, params);
  return rows[0] || {};
};

const CAB_PIPELINE = ["P01", "P02", "P04", "P05", "MT1"];

const getPipelinePerCabang = async (user, startDate, endDate) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const params = [startDate, endDate];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND s.spk_divisi = ?";
    params.push(String(user.divisi));
  }

  const sql = `
    SELECT
      IF(s.spk_cab IN ('P01','P02','P04','P05','MT1'), s.spk_cab, 'LAIN') AS Cab,
      MAX(IF(s.spk_cab IN ('P01','P02','P04','P05','MT1'), s.spk_workshop, NULL)) AS Workshop,
      COUNT(DISTINCT s.spk_nomor) AS TotalMasuk,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tmkb_hdr k
        WHERE k.MKB_SPK_NOMOR = IFNULL(NULLIF(s.spk_so_ref, ''), s.spk_nomor)
      ) THEN s.spk_nomor END) AS AdaMkb,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tproduksiminta_hdr h WHERE h.promin_spk_nomor = s.spk_nomor
      ) THEN s.spk_nomor END) AS AdaRealisasi,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tmutasiproduksi_hdr h
        WHERE h.mph_spk_nomor = s.spk_nomor
          AND (h.mph_gdgasal = 'GP001' OR h.mph_gdgasal = 'GP015')
          AND h.mph_nomaterial <> ''
      ) THEN s.spk_nomor END) AS AdaLhk,
      COUNT(DISTINCT CASE WHEN EXISTS (
        SELECT 1 FROM tstbj_dtl d WHERE d.STBJD_SPK_Nomor = s.spk_nomor
      ) THEN s.spk_nomor END) AS AdaStbj,
      COUNT(DISTINCT CASE
        WHEN IFNULL(k1.TotalKirim, 0) + IFNULL(k2.TotalKirim, 0) > 0
        THEN s.spk_nomor END) AS AdaKirim,
      COUNT(DISTINCT CASE
        WHEN IFNULL(k1.TotalKirim, 0) + IFNULL(k2.TotalKirim, 0) > 0
         AND IFNULL(i1.TotalInvoice, 0) + IFNULL(i2.TotalInvoice, 0)
             >= IFNULL(k1.TotalKirim, 0) + IFNULL(k2.TotalKirim, 0)
        THEN s.spk_nomor END) AS FullInvoice
    FROM tspk s
    LEFT JOIN (
      SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      WHERE h.sj_approve <> 2
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
      GROUP BY d.sjd_spk_nomor
    ) k1 ON k1.Nomor = s.spk_nomor
    LEFT JOIN (
      SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      WHERE h.sj_approve <> 2
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
      GROUP BY d.sjd_spk_nomor
    ) k2 ON k2.Nomor = NULLIF(s.spk_so_ref, '') AND s.spk_so_ref <> s.spk_nomor
    LEFT JOIN (
      SELECT d.invd_spk_nomor AS Nomor, SUM(d.invd_jumlah) AS TotalInvoice
      FROM tinv_dtl d
      INNER JOIN tinv_hdr h ON h.inv_nomor = d.invd_inv_nomor
      WHERE h.inv_status_otomatis = 0
      GROUP BY d.invd_spk_nomor
    ) i1 ON i1.Nomor = s.spk_nomor
    LEFT JOIN (
      SELECT d.invd_spk_nomor AS Nomor, SUM(d.invd_jumlah) AS TotalInvoice
      FROM tinv_dtl d
      INNER JOIN tinv_hdr h ON h.inv_nomor = d.invd_inv_nomor
      WHERE h.inv_status_otomatis = 0
      GROUP BY d.invd_spk_nomor
    ) i2 ON i2.Nomor = NULLIF(s.spk_so_ref, '') AND s.spk_so_ref <> s.spk_nomor
    WHERE s.spk_aktif = 'Y'
      AND s.spk_divisi IN (1, 3, 4, 5, 6)
      AND s.spk_dateline >= ? AND s.spk_dateline <= ?
      AND s.spk_close = 0
      AND s.spk_cmo <> ''
      AND s.spk_jo_kode NOT IN ('BR', 'SB', 'SD', 'PL')
      ${whereExtra}
    GROUP BY Cab
  `;

  const [rows] = await db.query(sql, params);
  // urutkan P01, P02, P04, P05, lalu LAIN
  const order = [...CAB_PIPELINE, "LAIN"];
  return rows.sort((a, b) => order.indexOf(a.Cab) - order.indexOf(b.Cab));
};

// ── SPK vs STBJ (summary + list SPK belum STBJ) ──
const getSpkVsStbjSummary = async (user, startDate, endDate) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND s.spk_divisi = ?";
    params.push(String(user.divisi));
  }

  const sql = `
    SELECT
      COUNT(*) AS TotalAktif,
      SUM(CASE WHEN stbj.TglJadi IS NOT NULL THEN 1 ELSE 0 END) AS SudahStbj,
      SUM(CASE WHEN stbj.TglJadi IS NULL THEN 1 ELSE 0 END) AS BelumStbj,
      ROUND(AVG(CASE WHEN stbj.TglJadi IS NOT NULL
            THEN DATEDIFF(stbj.TglJadi, s.spk_tanggal) END), 1) AS RataRataHari
    FROM tspk s
    LEFT JOIN (
      SELECT d.STBJD_SPK_Nomor AS Nomor, MAX(h.stbj_tanggal) AS TglJadi
      FROM tstbj_dtl d
      INNER JOIN tstbj_hdr h ON h.stbj_nomor = d.STBJD_STBJ_Nomor
      GROUP BY d.STBJD_SPK_Nomor
    ) stbj ON stbj.Nomor = s.spk_nomor
    WHERE s.spk_aktif = 'Y'
      AND s.spk_tanggal >= ? AND s.spk_tanggal <= ?
      ${whereExtra}
  `;

  const [rows] = await db.query(sql, params);
  return rows[0] || {};
};

const getSpkVsStbjList = async (
  user,
  limit = 20,
  offset = 0,
  startDate,
  endDate,
) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return [];

  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND s.spk_divisi = ?";
    params.push(String(user.divisi));
  }
  params.push(limit, offset);

  const sql = `
    SELECT
      s.spk_nomor AS Nomor,
      s.spk_nama AS Nama,
      DATE_FORMAT(s.spk_tanggal, '%d-%m-%Y') AS Tanggal,
      DATE_FORMAT(s.spk_dateline, '%d-%m-%Y') AS Dateline,
      DATEDIFF(s.spk_dateline, CURDATE()) AS SisaHari
    FROM tspk s
    WHERE s.spk_aktif = 'Y'
      AND s.spk_tanggal >= ? AND s.spk_tanggal <= ?
      ${whereExtra}
      AND NOT EXISTS (
        SELECT 1 FROM tstbj_dtl d WHERE d.STBJD_SPK_Nomor = s.spk_nomor
      )
    ORDER BY s.spk_dateline ASC
    LIMIT ? OFFSET ?
  `;

  const [rows] = await db.query(sql, params);
  return rows;
};

// ── SPK vs SJ (summary + list SPK belum/sebagian kirim) ──
const getSpkVsSjSummary = async (user, startDate, endDate) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return null;

  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND s.spk_divisi = ?";
    params.push(String(user.divisi));
  }

  const sql = `
    SELECT
      COUNT(*) AS TotalAktif,
      SUM(CASE WHEN IFNULL(kirim.TotalKirim, 0) = 0 THEN 1 ELSE 0 END) AS BelumKirim,
      SUM(CASE WHEN IFNULL(kirim.TotalKirim, 0) > 0
            AND IFNULL(kirim.TotalKirim, 0) < s.spk_jumlah THEN 1 ELSE 0 END) AS SebagianKirim,
      SUM(CASE WHEN IFNULL(kirim.TotalKirim, 0) >= s.spk_jumlah THEN 1 ELSE 0 END) AS LunasKirim,
      IFNULL(SUM(s.spk_jumlah), 0) AS TotalQtyOrder,
      IFNULL(SUM(IFNULL(kirim.TotalKirim, 0)), 0) AS TotalQtyKirim
    FROM tspk s
    LEFT JOIN (
      SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      WHERE h.sj_approve <> 2
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
      GROUP BY d.sjd_spk_nomor
    ) kirim ON kirim.Nomor = s.spk_nomor
    WHERE s.spk_aktif = 'Y'
      AND s.spk_tanggal >= ? AND s.spk_tanggal <= ?
      ${whereExtra}
  `;

  const [rows] = await db.query(sql, params);
  return rows[0] || {};
};

const getSpkVsSjList = async (
  user,
  limit = 20,
  offset = 0,
  startDate,
  endDate,
) => {
  const bagian = (user.bagian || "").toUpperCase();
  const allowed = GUDANG_BAGIAN;
  if (!allowed.includes(bagian) && !isSuperViewer(user)) return [];

  const dStart =
    startDate ||
    toLocalDateStr(
      new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    );
  const dEnd = endDate || toLocalDateStr(new Date());

  const params = [dStart, dEnd];
  let whereExtra = "";
  if (!isSuperViewer(user) && user.divisi) {
    whereExtra = "AND s.spk_divisi = ?";
    params.push(String(user.divisi));
  }
  params.push(limit, offset);

  const sql = `
    SELECT
      s.spk_nomor AS Nomor,
      s.spk_nama AS Nama,
      c.cus_nama AS NamaCustomer,
      DATE_FORMAT(s.spk_dateline, '%d-%m-%Y') AS Dateline,
      s.spk_jumlah AS QtyOrder,
      IFNULL(kirim.TotalKirim, 0) AS QtyKirim
    FROM tspk s
    INNER JOIN tcustomer c ON c.cus_kode = s.spk_cus_kode
    LEFT JOIN (
      SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS TotalKirim
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      WHERE h.sj_approve <> 2
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
      GROUP BY d.sjd_spk_nomor
    ) kirim ON kirim.Nomor = s.spk_nomor
    WHERE s.spk_aktif = 'Y'
      AND s.spk_tanggal >= ? AND s.spk_tanggal <= ?
      ${whereExtra}
      AND IFNULL(kirim.TotalKirim, 0) < s.spk_jumlah
    ORDER BY s.spk_dateline ASC
    LIMIT ? OFFSET ?
  `;

  const [rows] = await db.query(sql, params);
  return rows;
};

// ── SPK/SO Terkirim Belum Ditagih (SPK/SO vs SJ vs Invoice) — Finance ──
// UNION tspk + tsalesorder karena alur produksi sekarang bisa lewat SO
// langsung (so_nomor) tanpa selalu bikin baris tspk terpisah — sama
// seperti pola REALISASI_SUBQUERY_DEF. sjd_spk_nomor/invd_spk_nomor
// tetap dipakai sebagai kolom referensi nomor order generik (bisa isi
// spk_nomor ATAU so_nomor), konsisten dengan MKB_SPK_NOMOR di getSoBelumMkb.
const ORDER_SPK_SO_SUBQUERY = `
  SELECT spk_nomor AS Nomor, spk_nama AS Nama, spk_cus_kode AS CusKode, spk_tanggal AS Tanggal
  FROM tspk
  WHERE spk_aktif = 'Y'
  UNION ALL
  SELECT so_nomor AS Nomor, so_nama AS Nama, so_cus_kode AS CusKode, so_tanggal AS Tanggal
  FROM tsalesorder
  WHERE so_aktif = 'Y'
`;

// Kode perusahaan dari nomor order, untuk dicocokkan dengan kode di nomor SJ.
// Format baru "SPK-MD-KO-000014" → MD ; format lama "KP-KO-002727" → KP.
const KODE_PERUSH_ORDER = (col) =>
  `IF(${col} REGEXP '^(SPK|SO)-', MID(${col}, INSTR(${col}, '-') + 1, 2), LEFT(${col}, 2))`;

// Kirim (SJ) & invoice sama-sama dipetakan ke key SO (via tspk.spk_so_ref);
// kalau tidak punya SO, key = nomor SPK itu sendiri.
// Placeholder (urut): endDate, startDate, endDate, endDate
const KIRIM_INV_SUBQUERY = `
    INNER JOIN (
      SELECT COALESCE(sox.so_nomor, d.sjd_spk_nomor) AS Nomor,
             SUM(d.sjd_jumlah) AS TotalKirim,
             MAX(h.sj_tanggal) AS TglKirimTerakhir
      FROM tsj_dtl d
      INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
      LEFT JOIN tspk sp ON sp.spk_nomor = d.sjd_spk_nomor
      LEFT JOIN tsalesorder sox ON sox.so_nomor = sp.spk_so_ref AND sox.so_aktif = 'Y'
      WHERE h.sj_approve <> 2
        AND h.sj_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
        AND ${KODE_PERUSH_ORDER("d.sjd_spk_nomor")} = MID(h.sj_nomor, 4, 2)
        AND COALESCE(sox.so_nomor, d.sjd_spk_nomor) IN (
          SELECT COALESCE(sox2.so_nomor, d2.sjd_spk_nomor)
          FROM tsj_dtl d2
          INNER JOIN tsj_hdr h2 ON h2.sj_nomor = d2.sjd_sj_nomor
          LEFT JOIN tspk sp2 ON sp2.spk_nomor = d2.sjd_spk_nomor
          LEFT JOIN tsalesorder sox2 ON sox2.so_nomor = sp2.spk_so_ref AND sox2.so_aktif = 'Y'
          WHERE h2.sj_approve <> 2
            AND h2.sj_tanggal >= ?
            AND h2.sj_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
        )
      GROUP BY COALESCE(sox.so_nomor, d.sjd_spk_nomor)
    ) kirim ON kirim.Nomor = o.Nomor
    LEFT JOIN (
      SELECT COALESCE(soi.so_nomor, d.invd_spk_nomor) AS Nomor,
             SUM(d.invd_jumlah) AS TotalInvoice
      FROM tinv_dtl d
      INNER JOIN tinv_hdr h ON h.inv_nomor = d.invd_inv_nomor
      LEFT JOIN tspk spi ON spi.spk_nomor = d.invd_spk_nomor
      LEFT JOIN tsalesorder soi ON soi.so_nomor = spi.spk_so_ref AND soi.so_aktif = 'Y'
      WHERE h.inv_status_otomatis = 0
        AND h.inv_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
      GROUP BY COALESCE(soi.so_nomor, d.invd_spk_nomor)
    ) inv ON inv.Nomor = o.Nomor`;

const spkBelumTagihRange = (startDate, endDate) => {
  const dEnd = endDate || new Date().toISOString().substring(0, 10);
  const dStart = startDate || `${dEnd.substring(0, 7)}-01`;
  return { dStart, dEnd, base: [dEnd, dStart, dEnd, dEnd] };
};

const spkBelumTagihAllowed = (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  return (
    ["FINANCE", "DIREKSI", "OWNER", "AUDIT", "EDP", "IT"].includes(bagian) ||
    isSuperViewer(user)
  );
};

const loadSpkBelumTagih = (startDate, endDate) => {
  const { dStart, dEnd, base } = spkBelumTagihRange(startDate, endDate);
  return memo(
    `stagih:${dStart}:${dEnd}`,
    CACHE_TTL,
    async () => {
      const [rows] = await db.query(
        `
        SELECT
          o.Nomor AS Nomor,
          o.Nama AS Nama,
          IFNULL(c.cus_nama, o.CusKode) AS NamaCustomer,
          kirim.TotalKirim AS QtyKirim,
          IFNULL(inv.TotalInvoice, 0) AS QtyInvoice,
          DATE_FORMAT(kirim.TglKirimTerakhir, '%d-%m-%Y') AS TglKirimTerakhir,
          DATEDIFF(?, kirim.TglKirimTerakhir) AS UmurHari
        FROM (${ORDER_SPK_SO_SUBQUERY}) o
        LEFT JOIN tcustomer c ON c.cus_kode = o.CusKode
        ${KIRIM_INV_SUBQUERY}
        `,
        [dEnd, ...base],
      );

      const items = rows.map((r) => {
        const kirim = Number(r.QtyKirim) || 0;
        const inv = Number(r.QtyInvoice) || 0;
        return {
          Nomor: r.Nomor,
          Nama: r.Nama,
          NamaCustomer: r.NamaCustomer,
          QtyKirim: kirim,
          QtyInvoice: inv,
          QtyBelumDitagih: kirim - inv,
          TglKirimTerakhir: r.TglKirimTerakhir,
          UmurHari: Number(r.UmurHari) || 0,
        };
      });

      // Ringkasan (hitungan per nomor unik, qty dijumlah per baris seperti query lama)
      const terkirim = new Set();
      const belumInv = new Set();
      const sebagian = new Set();
      const full = new Set();
      let qtyBelum = 0;
      for (const it of items) {
        if (it.QtyKirim <= 0) continue;
        terkirim.add(it.Nomor);
        if (it.QtyInvoice === 0) belumInv.add(it.Nomor);
        else if (it.QtyInvoice < it.QtyKirim) sebagian.add(it.Nomor);
        else full.add(it.Nomor);
        qtyBelum += Math.max(it.QtyKirim - it.QtyInvoice, 0);
      }

      const list = items
        .filter((it) => it.QtyKirim > it.QtyInvoice)
        .sort(
          (a, b) => b.UmurHari - a.UmurHari || (a.Nomor < b.Nomor ? -1 : 1),
        );

      return {
        summary: {
          TotalTerkirim: terkirim.size,
          BelumInvoice: belumInv.size,
          SebagianInvoice: sebagian.size,
          FullInvoice: full.size,
          TotalQtyBelumDitagih: qtyBelum,
        },
        list,
      };
    },
    "spkBelumTagih",
  );
};

const getSpkTerkirimBelumTagihSummary = async (user, startDate, endDate) => {
  if (!spkBelumTagihAllowed(user)) return null;
  const data = await loadSpkBelumTagih(startDate, endDate);
  return data.summary;
};

const getSpkTerkirimBelumTagihList = async (
  user,
  limit = 20,
  offset = 0,
  startDate,
  endDate,
) => {
  if (!spkBelumTagihAllowed(user)) return [];
  const data = await loadSpkBelumTagih(startDate, endDate);
  const o = Number(offset) || 0;
  return data.list.slice(o, o + (Number(limit) || 20));
};

// ── Company Pulse Strip — ringkasan level perusahaan (Revenue MTD +
// Outstanding AR + Approval Pending), khusus isSuperViewer/Finance/Direksi.
// Query ringan: subset dari sqlSummary getPiutangDashboard (skip top5/
// overdue/trend yang berat), + reuse getApprovalPendingCount yang sudah
// ada tapi belum ke-export.
const getCompanyPulseSummary = async (user) => {
  const bagian = (user.bagian || "").toUpperCase();
  if (!PIUTANG_ALLOWED.includes(bagian)) return null;

  const [dash, approval] = await Promise.all([
    module.exports.getPiutangDashboard(user), // versi ter-cache
    getApprovalPendingCount(),
  ]);

  const approvalPendingTotal = Object.values(approval || {}).reduce(
    (s, v) => s + Number(v || 0),
    0,
  );

  return {
    revenueMtd: Number(dash?.summary?.InvoiceBulanIni) || 0,
    outstandingAr: Number(dash?.summary?.TotalOutstanding) || 0,
    approvalPendingTotal,
    approvalBreakdown: approval,
  };
};

// ── a. MAP/SPK belum ada Permintaan Bahan maupun Realisasi ──
const getMapSpkBelumPermintaanSummary = async (user) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT COUNT(*) AS Total FROM (
      SELECT s.spk_nomor AS Nomor
      FROM tspk s
      WHERE s.spk_aktif = 'Y' AND s.spk_close = 0
        AND s.spk_divisi IN (3, 4, 6)
        AND NOT EXISTS (SELECT 1 FROM tmintabahan_hdr h WHERE h.min_spk_nomor = s.spk_nomor)
        AND NOT EXISTS (SELECT 1 FROM tproduksiminta_hdr h WHERE h.promin_spk_nomor = s.spk_nomor)
      UNION ALL
      SELECT m.mspk_nomor AS Nomor
      FROM tmemospk m
      WHERE m.mspk_aktif = 'Y' AND m.mspk_close = 0
        AND m.mspk_divisi IN (3, 4, 6)
        AND NOT EXISTS (SELECT 1 FROM tspk s WHERE s.spk_memo = m.mspk_nomor AND s.spk_aktif = 'Y')
        AND NOT EXISTS (SELECT 1 FROM tsalesorder so WHERE so.so_memo = m.mspk_nomor AND so.so_aktif = 'Y')
        AND NOT EXISTS (SELECT 1 FROM tmintabahan_hdr h WHERE h.min_spk_nomor = m.mspk_nomor)
        AND NOT EXISTS (SELECT 1 FROM tproduksiminta_hdr h WHERE h.promin_spk_nomor = m.mspk_nomor)
    ) x
  `;
  const [rows] = await db.query(sql);
  return { total: rows[0]?.Total || 0 };
};

const getMapSpkBelumPermintaanList = async (user, limit = 20, offset = 0) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT Nomor, Nama, Sumber,
      DATE_FORMAT(Tanggal, '%d-%m-%Y') AS Tanggal,
      DATE_FORMAT(Dateline, '%d-%m-%Y') AS Dateline,
      DATEDIFF(Dateline, CURDATE()) AS SisaHari
    FROM (
      SELECT s.spk_nomor AS Nomor, s.spk_nama AS Nama, 'SPK' AS Sumber,
             s.spk_tanggal AS Tanggal, s.spk_dateline AS Dateline
      FROM tspk s
      WHERE s.spk_aktif = 'Y' AND s.spk_close = 0
        AND s.spk_divisi IN (3, 4, 6)
        AND NOT EXISTS (SELECT 1 FROM tmintabahan_hdr h WHERE h.min_spk_nomor = s.spk_nomor)
        AND NOT EXISTS (SELECT 1 FROM tproduksiminta_hdr h WHERE h.promin_spk_nomor = s.spk_nomor)
      UNION ALL
      SELECT m.mspk_nomor, m.mspk_nama, 'MAP', m.mspk_tanggal, m.mspk_dateline
      FROM tmemospk m
      WHERE m.mspk_aktif = 'Y' AND m.mspk_close = 0
        AND m.mspk_divisi IN (3, 4, 6)
        AND NOT EXISTS (SELECT 1 FROM tspk s WHERE s.spk_memo = m.mspk_nomor AND s.spk_aktif = 'Y')
        AND NOT EXISTS (SELECT 1 FROM tsalesorder so WHERE so.so_memo = m.mspk_nomor AND so.so_aktif = 'Y')
        AND NOT EXISTS (SELECT 1 FROM tmintabahan_hdr h WHERE h.min_spk_nomor = m.mspk_nomor)
        AND NOT EXISTS (SELECT 1 FROM tproduksiminta_hdr h WHERE h.promin_spk_nomor = m.mspk_nomor)
    ) x
    ORDER BY Dateline ASC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ── b. Permintaan Bahan belum direalisasi ──
const getPermintaanBelumRealisasiSummary = async (user) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT
      COUNT(*) AS Total,
      SUM(CASE WHEN min_close = 0 THEN 1 ELSE 0 END) AS BelumSamaSekali,
      SUM(CASE WHEN min_close = 2 THEN 1 ELSE 0 END) AS Sebagian
    FROM tmintabahan_hdr
    WHERE min_close IN (0, 2)
  `;
  const [rows] = await db.query(sql);
  return rows[0] || {};
};

const getPermintaanBelumRealisasiList = async (
  user,
  limit = 20,
  offset = 0,
) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT
      h.min_nomor AS Nomor,
      DATE_FORMAT(h.min_tanggal, '%d-%m-%Y') AS Tanggal,
      h.min_spk_nomor AS Spk,
      IFNULL(s.spk_nama, m.mspk_nama) AS NamaSpk,
      h.min_cab AS Cab,
      IF(h.min_close = 0, 'Belum', 'Sebagian') AS Status,
      DATEDIFF(CURDATE(), h.min_tanggal) AS UmurHari
    FROM tmintabahan_hdr h
    LEFT JOIN tspk s ON s.spk_nomor = h.min_spk_nomor
    LEFT JOIN tmemospk m ON m.mspk_nomor = h.min_spk_nomor
    WHERE h.min_close IN (0, 2)
    ORDER BY h.min_tanggal ASC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ── c. PO Bahan belum datang (belum ada BPB / masih sisa) ──
const getPoBahanBelumDatangSummary = async (user) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT COUNT(*) AS TotalPO
    FROM tpo_hdr h
    WHERE h.po_jenis <> 1 AND h.po_close IN (0, 2)
  `;
  const [rows] = await db.query(sql);
  return { total: rows[0]?.TotalPO || 0 };
};

const getPoBahanBelumDatangList = async (user, limit = 20, offset = 0) => {
  if (!isGudangBahanViewer(user)) return null;

  const sql = `
    SELECT
      h.po_nomor AS Nomor,
      DATE_FORMAT(h.po_tanggal, '%d-%m-%Y') AS Tanggal,
      s.sup_nama AS Supplier,
      IF(h.po_close = 0, 'OPEN', 'ON PROSES') AS Status,
      DATEDIFF(CURDATE(), h.po_tanggal) AS UmurHari
    FROM tpo_hdr h
    LEFT JOIN tsupplier s ON s.sup_kode = h.po_sup_kode
    WHERE h.po_jenis <> 1 AND h.po_close IN (0, 2)
    ORDER BY h.po_tanggal ASC
    LIMIT ? OFFSET ?
  `;
  const [rows] = await db.query(sql, [limit, offset]);
  return rows;
};

// ── f. Stok Bebas (Free Stock) — Stok saat ini dikurangi total
// kebutuhan MKB yang belum terealisasi, per kode bahan. Free < 0
// berarti stok fisik sudah "terpakai" oleh kebutuhan MKB lain yang
// belum diambil — meski Stok masih terlihat positif di kartu stok.
const STOK_BEBAS_BASE_QUERY = `
  SELECT X.Kode, X.Nama, X.Satuan, X.Stok, IFNULL(mk.MkbBelumRealisasi, 0) AS MkbBelumRealisasi,
    (X.Stok - IFNULL(mk.MkbBelumRealisasi, 0)) AS Free
  FROM (
    SELECT
      LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7) AS Kode,
      b.Bhn_Name AS Nama,
      b.Bhn_satuan AS Satuan,
      SUM(c.mst_stok_in - c.mst_stok_out) AS Stok
    FROM tmasterstok_barcode c
    LEFT JOIN tbahan b ON b.Bhn_kode = LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7)
    WHERE c.mst_aktif = 'Y' AND c.mst_tanggal <= CURDATE()
    GROUP BY LEFT(c.mst_brg_kode, LENGTH(c.mst_brg_kode)-7)
  ) X
  LEFT JOIN (
    SELECT d.mkbd_bhn_kode AS KodeBahan,
      SUM(GREATEST(d.mkbd_jumlah - d.mkbd_jumlah_rs - (
        IFNULL((
          SELECT SUM(i.pod_jumlah) FROM tpo_dtl i
          WHERE i.pod_mkb_nomor = h.mkb_nomor AND i.pod_bhn_kode = d.mkbd_bhn_kode
        ), 0)
        + IFNULL((
          SELECT IFNULL(SUM(i.bpbd2_jumlah), 0) FROM tpo_dtl p
          LEFT JOIN tbpb_dtl2 i ON i.bpbd2_po_nomor = p.pod_po_nomor AND i.bpbd2_nourut = p.pod_nourut
          WHERE p.pod_mkb_nomor = d.mkbd_mkb_nomor AND p.pod_bhn_kode = d.mkbd_bhn_kode
          GROUP BY p.pod_bhn_kode, p.pod_mkb_nomor
        ), 0)
        + IFNULL((
          SELECT IF(k.mkbd2_qty <= SUM(p.bpbd2_jumlah), k.mkbd2_qty, SUM(p.bpbd2_jumlah))
          FROM tbpb_dtl2 p
          INNER JOIN tmkb_dtl2 k ON k.mkbd2_po_nomor = p.bpbd2_po_nomor AND k.mkbd2_pourut = p.bpbd2_nourut
          WHERE k.mkbd2_mkb_nomor = d.mkbd_mkb_nomor AND k.mkbd2_nourut = d.mkbd_nourut
        ), 0)
        + IFNULL((
          SELECT SUM(i.bpbd_jumlah) FROM tbpb_dtl i
          WHERE i.bpbd_mkb = h.mkb_nomor AND i.bpbd_bhn_kode = d.mkbd_bhn_kode AND i.bpbd_nourut = d.mkbd_nourut
        ), 0)
      ), 0)) AS MkbBelumRealisasi
    FROM tmkb_dtl d
    LEFT JOIN tmkb_hdr h ON h.mkb_nomor = d.mkbd_mkb_nomor
    GROUP BY d.mkbd_bhn_kode
  ) mk ON mk.KodeBahan = X.Kode
  WHERE X.Stok > 0 OR X.Stok < -0.1
`;

// Satu hitungan dipakai Summary + semua halaman List
const loadStokBebas = () =>
  memo(
    "sb:all",
    CACHE_TTL,
    async () => {
      const [rows] = await db.query(`
        SELECT Kode, Nama, Satuan, Stok, MkbBelumRealisasi, Free
        FROM (${STOK_BEBAS_BASE_QUERY}) y
        WHERE y.Free < 0
        ORDER BY y.Free ASC, y.Kode ASC
      `);
      return rows;
    },
    "stokBebas",
  );

const getStokBebasSummary = async (user) => {
  if (!isGudangBahanViewer(user)) return null;
  const rows = await loadStokBebas();
  return { total: rows.length };
};

const getStokBebasList = async (user, limit = 20, offset = 0) => {
  if (!isGudangBahanViewer(user)) return null;
  const rows = await loadStokBebas();
  const o = Number(offset) || 0;
  return rows.slice(o, o + (Number(limit) || 20));
};

// ── g. Monitoring Buffer Bahan & Aksesoris KAOSAN ──
// Bahan: project KAOSAN (MID(Bhn_kode,10,1) -> tbahan_project).
// Aksesoris: tgarmen_brg tidak punya kolom project, jadi dideteksi
// dari brg_nama mengandung kata "KAOSAN" (sesuai penamaan barang).
const BUFFER_KAOSAN_BASE_QUERY = `
  SELECT Kode, Nama, Satuan, Buffer, StokAkhir, Tipe FROM (
    SELECT
      b.Bhn_kode AS Kode,
      b.Bhn_Name AS Nama,
      b.Bhn_satuan AS Satuan,
      b.bhn_buffer AS Buffer,
      IFNULL((
        SELECT SUM(m.mst_stok_in - m.mst_stok_out)
        FROM tmasterstok_barcode m
        WHERE m.mst_aktif = 'Y' AND m.mst_tanggal <= CURDATE()
          AND LEFT(m.mst_brg_kode, LENGTH(m.mst_brg_kode)-7) = b.Bhn_kode
      ), 0) AS StokAkhir,
      'BAHAN' AS Tipe
    FROM tbahan b
    LEFT JOIN tbahan_project p ON p.kode = MID(b.Bhn_kode, 10, 1)
    WHERE b.bhn_aktif = 0
      AND b.bhn_buffer > 0
      AND IFNULL(p.project, '') = 'KAOSAN'

    UNION ALL

    SELECT
      g.brg_kode AS Kode,
      g.brg_nama AS Nama,
      g.brg_satuan AS Satuan,
      g.brg_buffer AS Buffer,
      IFNULL((
        SELECT SUM(m.mst_stok_in - m.mst_stok_out)
        FROM tmasterstok_acc m
        WHERE m.mst_aktif = 'Y' AND m.mst_brg_kode = g.brg_kode
      ), 0) AS StokAkhir,
      'AKSESORIS' AS Tipe
    FROM tgarmen_brg g
    WHERE g.brg_aktif = 'Y'
      AND g.brg_buffer > 0
      AND g.brg_nama LIKE '%KAOSAN%'
  ) x
  WHERE x.StokAkhir < x.Buffer
`;

const loadBufferKaosan = () =>
  memo(
    "bkaosan:all",
    CACHE_TTL,
    async () => {
      const [rows] = await db.query(`
        SELECT Kode, Nama, Satuan, Buffer, StokAkhir, Tipe
        FROM (${BUFFER_KAOSAN_BASE_QUERY}) y
        ORDER BY (y.StokAkhir / y.Buffer) ASC, y.Kode ASC
      `);
      return rows;
    },
    "bufferKaosan",
  );

const getBufferKaosanSummary = async (user) => {
  if (!isGudangBahanViewer(user)) return null;
  const rows = await loadBufferKaosan();
  return { total: rows.length };
};

const getBufferKaosanList = async (user, limit = 20, offset = 0) => {
  if (!isGudangBahanViewer(user)) return null;
  const rows = await loadBufferKaosan();
  const o = Number(offset) || 0;
  return rows.slice(o, o + (Number(limit) || 20));
};

// ── Piutang per Customer (untuk chatbot AI) — reuse formula yang
// sama dengan getPiutangDashboard/getPiutangOverdue (piutang_debet -
// piutang_kredit_detail), difilter berdasarkan nama customer. ──
const getPiutangByCustomer = async ({
  namaCustomer,
  kodePerush,
  limit = 20,
  offset = 0,
}) => {
  const like = `%${namaCustomer}%`;
  const cabangFilter = kodePerush ? "AND p.cabang = ?" : "";

  const KREDIT_LOOKUP = `
    IFNULL((
      SELECT SUM(kd.kredit)
      FROM piutang_kredit_detail kd
      INNER JOIN piutang_kredit_header kh ON kh.nomor = kd.nomor
      WHERE kd.nota = IFNULL(
        (SELECT tf.invf_taknormal FROM tinv_flag tf WHERE tf.invf_normal = p.nota LIMIT 1),
        p.nota
      )
    ), 0)
  `;
  const OUTSTANDING_FILTER = `
    p.is_writeoff = 0
    AND (p.flag = 0 OR EXISTS (SELECT 1 FROM tinv_flag tf WHERE tf.invf_normal = p.nota))
  `;

  const sqlSummary = `
    SELECT
      COUNT(DISTINCT p.nota) AS JmlInvoiceOutstanding,
      IFNULL(SUM(p.debet) - SUM(${KREDIT_LOOKUP}), 0) AS TotalOutstanding
    FROM piutang_debet p
    INNER JOIN tcustomer c ON c.cus_kode = p.customer
    WHERE ${OUTSTANDING_FILTER} ${cabangFilter} AND c.cus_nama LIKE ?
  `;

  const sqlDetail = `
    SELECT
      p.nota AS Invoice,
      p.cabang AS Perusahaan,
      c.cus_nama AS Customer,
      DATE_FORMAT(p.tanggal, '%d-%m-%Y') AS Tanggal,
      DATE_FORMAT(p.tanggal_tempo, '%d-%m-%Y') AS Tempo,
      DATEDIFF(CURDATE(), p.tanggal_tempo) AS TerlambatHari,
      ROUND(p.debet - ${KREDIT_LOOKUP}) AS SisaTagihan
    FROM piutang_debet p
    INNER JOIN tcustomer c ON c.cus_kode = p.customer
    WHERE ${OUTSTANDING_FILTER} ${cabangFilter} AND c.cus_nama LIKE ?
    HAVING SisaTagihan > 0
    ORDER BY TerlambatHari DESC
    LIMIT ? OFFSET ?
  `;

  const summaryParams = kodePerush ? [kodePerush, like] : [like];
  const detailParams = kodePerush
    ? [kodePerush, like, limit, offset]
    : [like, limit, offset];

  const [[summaryRows], [detailRows]] = await Promise.all([
    db.query(sqlSummary, summaryParams),
    db.query(sqlDetail, detailParams),
  ]);

  return {
    customerDicari: namaCustomer,
    perusahaanDicari: kodePerush || "SEMUA",
    ringkasan: summaryRows[0] || {
      JmlInvoiceOutstanding: 0,
      TotalOutstanding: 0,
    },
    invoiceOutstanding: detailRows,
  };
};

// ── Outstanding Beli (Purchasing) ──
const OUTSTANDING_BELI_JENIS = {
  ATK: ["ATK/RTK"],
  OBAT: ["OBAT"],
  SPAREPART: ["SPAREPART"],
  ACCESORIS: ["ACCESORIES"],
  ASET: ["ASET"],
};
const OUTSTANDING_BELI_TABS = [
  ...Object.keys(OUTSTANDING_BELI_JENIS),
  "PENGAJUAN_DANA",
];

// User tertentu (di luar daftar bagian) yang boleh melihat seluruh Outstanding Beli:
// semua tab (termasuk Aset) dan semua cabang. Hanya baca; input tetap mengikuti bagian.
const KODE_OB_SEMUA = ["ANTA"];
const lihatSemuaOb = (user) =>
  KODE_OB_SEMUA.includes(
    String(user?.kode || "")
      .toUpperCase()
      .trim(),
  );

// Super viewer & P01 lihat semua; cabang lain hanya miliknya sendiri
const resolveCabangBeli = (user) => {
  if (isSuperViewer(user) || lihatSemuaOb(user)) return null;
  const cab = (user.cabang || "").toUpperCase().trim();
  if (!cab || cab === "P01") return null;
  return cab;
};

// Tab Aset: hanya bagian ini, dan melihat semua cabang (tidak dibatasi cabang user).
const BAGIAN_OB_ASET = [
  "PEMBELIAN",
  "FINANCE",
  "GA",
  "EDP",
  "IT",
  "TEKNISI",
  "AUDIT",
  "DIREKSI",
];
const bolehObAset = (user) =>
  lihatSemuaOb(user) ||
  BAGIAN_OB_ASET.includes(
    String(user?.bagian || "")
      .toUpperCase()
      .trim(),
  );

// Pembatas cabang baris Outstanding Beli: Aset tidak dibatasi cabang.
const cabangObUntuk = (user, key) =>
  key === "ASET" ? null : resolveCabangBeli(user);

const buildCabangBeli = (kolom, cabang) => {
  if (!cabang) return { sql: "", params: [] };
  if (cabang === "HO-")
    return { sql: ` AND (${kolom} = 'HO-' OR ${kolom} = 'P01')`, params: [] };
  return { sql: ` AND ${kolom} = ?`, params: [cabang] };
};

// Batas awal outstanding: awal tahun berjalan (1 Januari). Data sistem lama dianggap selesai.
// Kalau mau "sejak go-live MANKSI", ganti isi fungsi ini jadi: return "2026-09-01";
const batasAwalOutstandingBeli = () => `${new Date().getFullYear()}-01-01`;

const buildOutstandingPP = (cabang) => {
  const c = buildCabangBeli("h.mb_mintake", cabang);
  const sql = `
    SELECT x.* FROM (
      SELECT
        h.mb_nomor AS Nomor,
        h.mb_tanggal AS Tanggal,
        DATE_FORMAT(IFNULL(h.date_create, h.mb_tanggal), '%d-%m-%Y %H:%i') AS TglInput,
        DATEDIFF(CURDATE(), IFNULL(h.date_create, h.mb_tanggal)) AS WaktuTunggu,
        h.user_create AS Peminta,
        d.mbd_nourut AS Nourut,
        d.mbd_brg_kode AS Kode,
        IF(b.brg_note = '' OR b.brg_note IS NULL, b.brg_nama,
           CONCAT(b.brg_nama, ' - ', b.brg_note)) AS Item,
        b.brg_satuan AS Satuan,
        UPPER(b.brg_jenis) AS Jenis,
        d.mbd_jumlah AS QtyMinta,
        IFNULL(k1.Qty, 0) + IFNULL(k2.Qty, 0)
          + IFNULL(k3.Qty, 0) + IFNULL(k4.Qty, 0)
          + IFNULL(k5.Qty, 0) AS QtyBeli,
        IFNULL(d2.Qty, 0) AS QtyDtl2
      FROM tgarmenmintabeli_hdr h
      JOIN tgarmenmintabeli_dtl d ON d.mbd_nomor = h.mb_nomor
      LEFT JOIN tgarmen_brg b ON b.brg_kode = d.mbd_brg_kode
      LEFT JOIN (
        SELECT bond_ref_nomor, bond_ref_nourut, SUM(bond_qty_realisasi) AS Qty
        FROM finance.tkasbonitem
        WHERE bond_ref_tipe = 'PERMINTAAN_PEMBELIAN' AND bond_verified <> 0
        GROUP BY bond_ref_nomor, bond_ref_nourut
      ) k1 ON k1.bond_ref_nomor = d.mbd_nomor AND k1.bond_ref_nourut = d.mbd_nourut
      LEFT JOIN (
        SELECT bond2_link, bond2_brg_kode, SUM(bond2_qty_realisasi) AS Qty
        FROM finance.tkasbonitem2
        WHERE bond2_verified <> 0
        GROUP BY bond2_link, bond2_brg_kode
      ) k2 ON k2.bond2_link = d.mbd_nomor AND k2.bond2_brg_kode = d.mbd_brg_kode
      LEFT JOIN (
        SELECT mbd2_nomor, mbd2_brg_kode, SUM(mbd2_jumlah) AS Qty
        FROM tgarmenmintabeli_dtl2
        GROUP BY mbd2_nomor, mbd2_brg_kode
      ) d2 ON d2.mbd2_nomor = d.mbd_nomor AND d2.mbd2_brg_kode = d.mbd_brg_kode
            LEFT JOIN (
        SELECT d.pod_mb_nomor AS mb_nomor, d.pod_brg_kode AS brg_kode,
               SUM(d.pod_jumlah) AS Qty
        FROM tgarmenpo_hdr h
        JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
        WHERE h.po_status NOT LIKE '%CLOSE%' AND d.pod_mb_nomor <> ''
        GROUP BY d.pod_mb_nomor, d.pod_brg_kode
      ) k3 ON k3.mb_nomor = d.mbd_nomor AND k3.brg_kode = d.mbd_brg_kode
      LEFT JOIN (
        SELECT r.pod_mb_nomor AS mb_nomor, r.pod_brg_kode AS brg_kode,
               SUM(IF(r.pod_nourut = r.terakhir,
                      GREATEST(r.bpb - r.sebelum, 0),
                      LEAST(r.pod_jumlah, GREATEST(r.bpb - r.sebelum, 0)))) AS Qty
        FROM (
          SELECT d.pod_nomor, d.pod_nourut, d.pod_mb_nomor, d.pod_brg_kode,
                 d.pod_jumlah, b.jml AS bpb,
                 IFNULL((SELECT SUM(x.pod_jumlah) FROM tgarmenpo_dtl x
                          WHERE x.pod_nomor = d.pod_nomor
                            AND x.pod_brg_kode = d.pod_brg_kode
                            AND x.pod_nourut < d.pod_nourut), 0) AS sebelum,
                 (SELECT MAX(x.pod_nourut) FROM tgarmenpo_dtl x
                   WHERE x.pod_nomor = d.pod_nomor
                     AND x.pod_brg_kode = d.pod_brg_kode) AS terakhir
          FROM tgarmenpo_hdr h
          JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
          JOIN (
            SELECT j.bpb_po_nomor AS po, i.bpbd_brg_kode AS kode,
                   SUM(i.bpbd_jumlah) AS jml
            FROM tgarmenbpb_hdr j
            JOIN tgarmenbpb_dtl i ON i.bpbd_nomor = j.bpb_nomor
            GROUP BY j.bpb_po_nomor, i.bpbd_brg_kode
          ) b ON b.po = d.pod_nomor AND b.kode = d.pod_brg_kode
          WHERE h.po_status LIKE '%CLOSE%' AND d.pod_mb_nomor <> ''
        ) r
        GROUP BY r.pod_mb_nomor, r.pod_brg_kode
      ) k4 ON k4.mb_nomor = d.mbd_nomor AND k4.brg_kode = d.mbd_brg_kode
      LEFT JOIN (
        SELECT j.bpb_mb_nomor AS mb_nomor, i.bpbd_brg_kode AS brg_kode,
               SUM(i.bpbd_jumlah) AS Qty
        FROM tgarmenbpb_hdr j
        JOIN tgarmenbpb_dtl i ON i.bpbd_nomor = j.bpb_nomor
        WHERE IFNULL(j.bpb_po_nomor, '') = '' AND IFNULL(j.bpb_mb_nomor, '') <> ''
        GROUP BY j.bpb_mb_nomor, i.bpbd_brg_kode
      ) k5 ON k5.mb_nomor = d.mbd_nomor AND k5.brg_kode = d.mbd_brg_kode
      WHERE d.mbd_closed_manual = 0
        AND IFNULL(h.mb_status, '') NOT LIKE '%CLOSE%'
        AND h.mb_tanggal >= ?${c.sql}
    ) x
    WHERE (x.QtyMinta - x.QtyBeli) > x.QtyDtl2
    ORDER BY x.Tanggal DESC, x.Nomor DESC, x.Nourut ASC
  `;
  return { sql, params: [batasAwalOutstandingBeli(), ...c.params] };
};

const buildOutstandingPD = (cabang) => {
  const c = buildCabangBeli("a.pjh_ke", cabang);
  const sql = `
    SELECT x.* FROM (
      SELECT
        a.pjh_nomor AS Nomor,
        a.pjh_tanggal AS Tanggal,
        DATE_FORMAT(a.pjh_Tanggal, '%d-%m-%Y') AS TglInput,
        DATEDIFF(CURDATE(), a.pjh_Tanggal) AS WaktuTunggu,
        c.nama AS Peminta,
        d.pjd_nourut AS Nourut,
        d.pjd_nama AS Item,
        d.pjd_satuan AS Satuan,
        'PENGAJUAN_DANA' AS Jenis,
        d.pjd_qty AS QtyMinta,
        IF(j.jurd_ref IS NULL, IFNULL(r.Qty, 0), d.pjd_qty) AS QtyBeli
      FROM ga2.tpengajuan2_hdr a
      JOIN ga2.tpengajuan2_dtl d ON d.pjd_pjh_nomor = a.pjh_nomor
      LEFT JOIN ga2.peminta c ON c.nik = a.pjh_nik
      LEFT JOIN (
        SELECT th.pmt_pjh_nomor AS Nomor, td.pmd_nourut AS Nourut,
               SUM(td.pmd_qty_buyed) AS Qty
        FROM ga2.tpermintaan_dtl td
        JOIN ga2.tpermintaan_hdr th ON th.pmt_nomor = td.pmd_pmt_nomor
        WHERE td.pmd_verified_buyed <> 0
        GROUP BY th.pmt_pjh_nomor, td.pmd_nourut
      ) r ON r.Nomor = a.pjh_nomor AND r.Nourut = d.pjd_nourut
      LEFT JOIN (
        SELECT DISTINCT jurd_ref
        FROM finance.tjurnalitem
        WHERE jurd_trs IN ('BBK', 'BKK') AND jurd_ref LIKE 'PGJ|%'
      ) j ON j.jurd_ref = CONCAT('PGJ|', a.pjh_nomor, '|', d.pjd_nourut)       
      WHERE d.pjd_nama <> '' AND d.pjd_closed_manual = 0
        AND a.pjh_tanggal >= ?${c.sql}
    ) x
    WHERE (x.QtyMinta - x.QtyBeli) > 0
    ORDER BY x.Tanggal DESC, x.Nomor DESC, x.Nourut ASC
  `;
  return { sql, params: [batasAwalOutstandingBeli(), ...c.params] };
};

// Cache hasil lengkap (promise) per cabang — summary, count, dan page
// semua membaca dari satu query
const OB_CACHE_TTL = 60 * 1000;
const obCache = new Map();

const loadOutstandingBeliAll = (cabang) => {
  const key = cabang || "ALL";
  const hit = obCache.get(key);
  if (hit && Date.now() - hit.t < OB_CACHE_TTL) return hit.p;

  const p = (async () => {
    const pp = buildOutstandingPP(cabang);
    const pd = buildOutstandingPD(cabang);
    const [[rowsPP], [rowsPD]] = await Promise.all([
      db.query(pp.sql, pp.params),
      db.query(pd.sql, pd.params),
    ]);
    const hasil = { PENGAJUAN_DANA: rowsPD };
    for (const [tab, jenisList] of Object.entries(OUTSTANDING_BELI_JENIS)) {
      hasil[tab] = rowsPP.filter((r) => jenisList.includes(r.Jenis));
    }
    return hasil;
  })();

  obCache.set(key, { t: Date.now(), p });
  p.catch(() => obCache.delete(key)); // jangan cache kegagalan
  return p;
};

const sumberCatatanBeli = (tab) => (tab === "PENGAJUAN_DANA" ? "PD" : "PP");

const canEditCatatanBeli = (user) =>
  ["PEMBELIAN", "FINANCE", "EDP", "AUDIT", "DIREKSI"].includes(
    (user?.bagian || "").toUpperCase(),
  );

const loadCatatanBeli = async (tab, nomorList) => {
  const map = new Map();
  const unik = [...new Set(nomorList)];
  if (!unik.length) return map;
  const [rows] = await db.query(
    `SELECT ob_nomor, ob_nourut, ob_catatan
     FROM tdashboard_ob_catatan
     WHERE ob_sumber = ? AND ob_nomor IN (?)`,
    [sumberCatatanBeli(tab), unik],
  );
  for (const r of rows) map.set(`${r.ob_nomor}|${r.ob_nourut}`, r.ob_catatan);
  return map;
};

const setCatatanOutstandingBeli = async (
  { tab, nomor, nourut, catatan },
  user,
) => {
  if (!canEditCatatanBeli(user)) {
    throw new Error(
      "Hanya bagian Pembelian, Finance, EDP, Audit, dan Dir yang dapat mengisi catatan.",
    );
  }
  const key = String(tab || "").toUpperCase();
  if (!OUTSTANDING_BELI_TABS.includes(key))
    throw new Error("Tab tidak dikenali.");
  const no = String(nomor || "").trim();
  const urut = Number(nourut);
  if (!no || !Number.isInteger(urut))
    throw new Error("Data baris tidak valid.");

  const teks = String(catatan || "")
    .trim()
    .slice(0, 255);
  const sumber = sumberCatatanBeli(key);

  if (!teks) {
    await db.query(
      `DELETE FROM tdashboard_ob_catatan
       WHERE ob_sumber = ? AND ob_nomor = ? AND ob_nourut = ?`,
      [sumber, no, urut],
    );
  } else {
    await db.query(
      `INSERT INTO tdashboard_ob_catatan
         (ob_sumber, ob_nomor, ob_nourut, ob_catatan, user_modified, date_modified)
       VALUES (?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         ob_catatan = VALUES(ob_catatan),
         user_modified = VALUES(user_modified),
         date_modified = NOW()`,
      [sumber, no, urut, teks, user.kode],
    );
  }
  // list outstanding ter-cache; buang supaya catatan baru langsung terbaca
  clearCache("getOutstandingBeliList|");
};

// ── Estimasi kedatangan (input manual) dan asumsi tren kedatangan ──
// Tren = median selisih hari antara tgl PO dan BPB pertama dari PO itu, per supplier.
// Hanya BPB lewat PO (BPB langsung tidak punya supplier). Tgl BPB diinput user,
// jadi pakai median agar tidak terseret satu-dua PO yang tanggalnya terlambat diinput.
const TREN_BULAN = 12;
const TREN_MIN_PO = 3;
const TREN_CACHE_TTL = 6 * 60 * 60 * 1000;
let trenCache = null;

const ymd = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;

const median = (angka) => {
  const a = [...angka].sort((x, y) => x - y);
  const n = a.length;
  if (!n) return null;
  const m = Math.floor(n / 2);
  return n % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

const tambahHari = (tgl, hari) => {
  const d = new Date(`${tgl}T00:00:00`);
  d.setDate(d.getDate() + Math.round(hari));
  return ymd(d);
};

const loadTrenSupplier = () => {
  if (trenCache && Date.now() - trenCache.t < TREN_CACHE_TTL) {
    return trenCache.p;
  }
  const p = (async () => {
    const [rows] = await db.query(
      `SELECT x.sup, x.hari
       FROM (
         SELECT p.po_sup_kode AS sup,
                DATEDIFF(MIN(b.bpb_tanggal), p.po_tanggal) AS hari
         FROM tgarmenpo_hdr p
         JOIN tgarmenbpb_hdr b ON b.bpb_po_nomor = p.po_nomor
         WHERE p.po_sup_kode <> ''
           AND p.po_tanggal >= DATE_SUB(CURDATE(), INTERVAL ? MONTH)
         GROUP BY p.po_nomor, p.po_sup_kode, p.po_tanggal
       ) x
       WHERE x.hari >= 0`,
      [TREN_BULAN],
    );
    const perSupplier = new Map();
    for (const r of rows) {
      if (!perSupplier.has(r.sup)) perSupplier.set(r.sup, []);
      perSupplier.get(r.sup).push(Number(r.hari));
    }
    const hasil = new Map();
    for (const [sup, daftar] of perSupplier) {
      if (daftar.length < TREN_MIN_PO) continue;
      hasil.set(sup, { hari: median(daftar), sampel: daftar.length });
    }
    return hasil;
  })();
  trenCache = { t: Date.now(), p };
  p.catch(() => {
    trenCache = null; // jangan cache kegagalan
  });
  return p;
};

// Asumsi datang per baris Permintaan Pembelian: dari PO terbuka terbaru yang memuat
// barang itu. Belum di-PO, atau supplier sampelnya kurang dari TREN_MIN_PO: kosong.
const loadAsumsiDatang = async (rows) => {
  const map = new Map();
  const nomorList = [...new Set(rows.map((r) => r.Nomor))];
  if (!nomorList.length) return map;

  const [[po], tren] = await Promise.all([
    db.query(
      `SELECT d.pod_mb_nomor AS nomor, d.pod_brg_kode AS kode,
              h.po_nomor, DATE_FORMAT(h.po_tanggal, '%Y-%m-%d') AS po_tanggal,
              h.po_sup_kode, IFNULL(s.sup_nama, '') AS sup_nama
       FROM tgarmenpo_hdr h
       JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
       LEFT JOIN tsupplier s ON s.sup_kode = h.po_sup_kode
       WHERE h.po_status NOT LIKE '%CLOSE%' AND d.pod_mb_nomor IN (?)
       ORDER BY h.po_tanggal ASC, h.po_nomor ASC`,
      [nomorList],
    ),
    loadTrenSupplier(),
  ]);

  // urut ASC: baris terakhir (PO terbaru) menimpa yang lama
  for (const r of po) {
    const t = tren.get(r.po_sup_kode);
    map.set(`${r.nomor}|${r.kode}`, {
      Po: r.po_nomor,
      Supplier: r.sup_nama,
      Hari: t ? t.hari : null,
      Sampel: t ? t.sampel : null,
      Tanggal: t ? tambahHari(r.po_tanggal, t.hari) : "",
    });
  }
  return map;
};

const loadEstimasiBeli = async (tab, rows) => {
  const map = new Map();
  const unik = [...new Set(rows.map((r) => r.Nomor))];
  if (!unik.length) return map;

  const [hasil] =
    tab === "PENGAJUAN_DANA"
      ? await db.query(
          `SELECT pjd_pjh_nomor AS nomor, pjd_nourut AS nourut,
                  DATE_FORMAT(pjd_estimasi, '%Y-%m-%d') AS estimasi
           FROM ga2.tpengajuan2_dtl
           WHERE pjd_pjh_nomor IN (?) AND pjd_estimasi IS NOT NULL`,
          [unik],
        )
      : await db.query(
          `SELECT ob_nomor AS nomor, ob_nourut AS nourut,
                  DATE_FORMAT(ob_estimasi, '%Y-%m-%d') AS estimasi
           FROM tdashboard_ob_estimasi
           WHERE ob_nomor IN (?) AND ob_estimasi IS NOT NULL`,
          [unik],
        );
  for (const r of hasil) map.set(`${r.nomor}|${r.nourut}`, r.estimasi);
  return map;
};

const setEstimasiOutstandingBeli = async (
  { tab, nomor, nourut, estimasi },
  user,
) => {
  if (!canEditCatatanBeli(user)) {
    throw new Error(
      "Hanya bagian Pembelian, Finance, EDP, Audit, dan Dir yang dapat mengisi estimasi kedatangan.",
    );
  }
  const key = String(tab || "").toUpperCase();
  if (!OUTSTANDING_BELI_TABS.includes(key))
    throw new Error("Tab tidak dikenali.");
  const no = String(nomor || "").trim();
  const urut = Number(nourut);
  if (!no || !Number.isInteger(urut))
    throw new Error("Data baris tidak valid.");

  const tgl = String(estimasi || "").trim();
  if (tgl) {
    const d = new Date(`${tgl}T00:00:00`);
    if (Number.isNaN(d.getTime()) || ymd(d) !== tgl) {
      throw new Error("Tanggal estimasi tidak valid (format YYYY-MM-DD).");
    }
  }

  // Baris harus ada dan berada di cabang yang boleh dilihat user ini
  const cabang = cabangObUntuk(user, key);
  if (key === "PENGAJUAN_DANA") {
    const c = buildCabangBeli("a.pjh_ke", cabang);
    const [[ada]] = await db.query(
      `SELECT 1 AS ok
       FROM ga2.tpengajuan2_hdr a
       JOIN ga2.tpengajuan2_dtl d ON d.pjd_pjh_nomor = a.pjh_nomor
       WHERE a.pjh_nomor = ? AND d.pjd_nourut = ?${c.sql}`,
      [no, urut, ...c.params],
    );
    if (!ada) throw new Error("Baris pengajuan tidak ditemukan.");

    await db.query(
      `UPDATE ga2.tpengajuan2_dtl
       SET pjd_estimasi = ?, pjd_estimasi_user = ?, pjd_estimasi_tgl = NOW()
       WHERE pjd_pjh_nomor = ? AND pjd_nourut = ?`,
      [tgl || null, tgl ? user.kode : null, no, urut],
    );
  } else {
    const c = buildCabangBeli("h.mb_mintake", cabang);
    const [[ada]] = await db.query(
      `SELECT 1 AS ok
       FROM tgarmenmintabeli_hdr h
       JOIN tgarmenmintabeli_dtl d ON d.mbd_nomor = h.mb_nomor
       WHERE h.mb_nomor = ? AND d.mbd_nourut = ?${c.sql}`,
      [no, urut, ...c.params],
    );
    if (!ada) throw new Error("Baris permintaan tidak ditemukan.");

    if (!tgl) {
      await db.query(
        `UPDATE tdashboard_ob_estimasi
         SET ob_estimasi = NULL, user_modified = ?, date_modified = NOW()
         WHERE ob_nomor = ? AND ob_nourut = ?`,
        [user.kode, no, urut],
      );
      await bersihkanBarisOb(no, urut);
    } else {
      await db.query(
        `INSERT INTO tdashboard_ob_estimasi
           (ob_nomor, ob_nourut, ob_estimasi, user_modified, date_modified)
         VALUES (?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           ob_estimasi = VALUES(ob_estimasi),
           user_modified = VALUES(user_modified),
           date_modified = NOW()`,
        [no, urut, tgl, user.kode],
      );
    }
  }

  clearCache("getOutstandingBeliList|");
};

// ── Outstanding Beli: Status Finance & Progress ──
const STATUS_BELI_INPUT = ["PENDING", "PARTIAL", "CANCEL", "CLOSE"];
const STATUS_BELI_MENUTUP = ["CANCEL", "CLOSE"];

const canKelolaStatusBeli = (user) =>
  ["PEMBELIAN", "FINANCE"].includes((user?.bagian || "").toUpperCase());

const invalidasiOutstandingBeli = () => {
  clearCache("getOutstandingBeliList|");
  clearCache("getOutstandingBeliSummary|");
  obCache.clear();
};

const parseBarisBeli = ({ tab, nomor, nourut }) => {
  const key = String(tab || "").toUpperCase();
  if (!OUTSTANDING_BELI_TABS.includes(key))
    throw new Error("Tab tidak dikenali.");
  const no = String(nomor || "").trim();
  const urut = Number(nourut);
  if (!no || !Number.isInteger(urut))
    throw new Error("Data baris tidak valid.");
  return { key, no, urut };
};

// Baris harus masih ada di Outstanding dan di cabang yang boleh dilihat user
const cariBarisBeli = async (user, key, no, urut) => {
  const all = await loadOutstandingBeliAll(cabangObUntuk(user, key));
  return (
    (all[key] || []).find(
      (r) => String(r.Nomor) === no && Number(r.Nourut) === urut,
    ) || null
  );
};

const bersihkanBarisOb = (no, urut) =>
  db.query(
    `DELETE FROM tdashboard_ob_estimasi
     WHERE ob_nomor = ? AND ob_nourut = ?
       AND ob_estimasi IS NULL AND ob_status IS NULL AND ob_progress IS NULL`,
    [no, urut],
  );

const loadTindakBeli = async (tab, rows) => {
  const map = new Map();
  const unik = [...new Set(rows.map((r) => r.Nomor))];
  if (!unik.length) return map;

  const [hasil] =
    tab === "PENGAJUAN_DANA"
      ? await db.query(
          `SELECT pjd_pjh_nomor AS nomor, pjd_nourut AS nourut,
                  pjd_progress AS progress, pjd_status_finance AS status
           FROM ga2.tpengajuan2_dtl
           WHERE pjd_pjh_nomor IN (?)`,
          [unik],
        )
      : await db.query(
          `SELECT ob_nomor AS nomor, ob_nourut AS nourut,
                  ob_status AS status, ob_progress AS progress
           FROM tdashboard_ob_estimasi
           WHERE ob_nomor IN (?)
             AND (ob_status IS NOT NULL OR ob_progress IS NOT NULL)`,
          [unik],
        );
  for (const r of hasil) {
    map.set(`${r.nomor}|${r.nourut}`, {
      Status: r.status || null,
      Progress: r.progress || null,
    });
  }
  return map;
};

const setStatusPengajuanDana = async ({
  nomor,
  nourut,
  status,
  alasan,
  user,
}) => {
  const conn = await db.getConnection();
  await conn.beginTransaction();
  try {
    // Kunci baris item. Pengajuan Transfer/BBK memakai kunci yang sama saat
    // memanggil item, jadi proses yang bersamaan saling menunggu.
    const [rows] = await conn.query(
      `SELECT pjd_closed_manual AS closed
       FROM ga2.tpengajuan2_dtl
       WHERE pjd_pjh_nomor = ? AND pjd_nourut = ? AND pjd_nama <> ''
       FOR UPDATE`,
      [nomor, nourut],
    );
    if (!rows.length) throw new Error("Item pengajuan tidak ditemukan.");
    if (Number(rows[0].closed) === 1)
      throw new Error("Item sudah ditutup manual dan tidak bisa diubah.");

    if (status === "CANCEL" || status === "CLOSE") {
      const kunci = `${nomor}|${nourut}`;

      // Sedang diajukan di Pengajuan Transfer (belum direalisasi, tidak batal)
      const [ditahan] = await conn.query(
        `SELECT ptd_nomor FROM finance.tpengajuan_transfer_dtl
         WHERE ptd_pgj = ? AND ptd_batal = '' AND ptd_jur_no = '' LIMIT 1`,
        [kunci],
      );
      if (ditahan.length)
        throw new Error(
          `Item sedang diajukan di Pengajuan Transfer ${ditahan[0].ptd_nomor}. Hapus atau batalkan barisnya dulu.`,
        );

      const [diUangMuka] = await conn.query(
        `SELECT d.pmd_bon
         FROM ga2.tpermintaan_dtl d
         JOIN ga2.tpermintaan_hdr h ON h.pmt_nomor = d.pmd_pmt_nomor
         JOIN finance.tkasbon k ON k.bon_nomor = d.pmd_bon
         WHERE h.pmt_pjh_nomor = ? AND d.pmd_nourut = ? AND k.bon_selesai = 0
         LIMIT 1`,
        [nomor, nourut],
      );
      if (diUangMuka.length)
        throw new Error(
          `Item sedang diproses di uang muka ${diUangMuka[0].pmd_bon}. Selesaikan dulu.`,
        );

      // Sudah dibayar (BBK manual atau jurnal realisasi Pengajuan Transfer)
      if (status === "CANCEL") {
        const [dibayar] = await conn.query(
          `SELECT jurd_jur_no FROM finance.tjurnalitem
           WHERE jurd_trs IN ('BBK', 'BKK') AND jurd_ref = ? LIMIT 1`,
          [`PGJ|${kunci}`],
        );
        if (dibayar.length)
          throw new Error(
            `Item sudah dibayar lewat ${dibayar[0].jurd_jur_no}, tidak bisa di-CANCEL.`,
          );
      }

      await conn.query(
        `UPDATE ga2.tpengajuan2_dtl
         SET pjd_status_finance = ?, pjd_status_user = ?, pjd_status_tgl = NOW(),
             pjd_closed_manual = 1, pjd_closed_manual_alasan = ?,
             pjd_closed_manual_user = ?, pjd_closed_manual_tanggal = NOW()
         WHERE pjd_pjh_nomor = ? AND pjd_nourut = ? AND pjd_closed_manual = 0`,
        [status, user.kode, alasan, user.kode, nomor, nourut],
      );
    } else {
      // PENDING, atau kosong untuk menghapus status
      await conn.query(
        `UPDATE ga2.tpengajuan2_dtl
         SET pjd_status_finance = ?, pjd_status_user = ?, pjd_status_tgl = NOW()
         WHERE pjd_pjh_nomor = ? AND pjd_nourut = ? AND pjd_closed_manual = 0`,
        [status || null, user.kode, nomor, nourut],
      );
    }

    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

const setStatusOutstandingBeli = async (payload, user) => {
  if (!canKelolaStatusBeli(user)) {
    throw new Error(
      "Hanya bagian Pembelian dan Finance yang dapat mengubah status.",
    );
  }
  const { key, no, urut } = parseBarisBeli(payload);
  const status = String(payload.status || "")
    .trim()
    .toUpperCase();
  const alasan = String(payload.alasan || "").trim();
  if (status && !STATUS_BELI_INPUT.includes(status))
    throw new Error("Status tidak dikenali.");
  if (key === "PENGAJUAN_DANA" && status === "PARTIAL")
    throw new Error(
      "Untuk Pengajuan Dana, pembelian sebagian tercatat otomatis sebagai Belum Dipenuhi saat Penyelesaian.",
    );

  if (alasan.length > 255) throw new Error("Alasan maksimal 255 karakter.");
  const menutup = STATUS_BELI_MENUTUP.includes(status);
  if (menutup && !alasan)
    throw new Error("Alasan wajib diisi untuk Cancel atau Close.");

  const baris = await cariBarisBeli(user, key, no, urut);
  if (!baris)
    throw new Error(
      "Baris tidak ada di Outstanding Beli (sudah terpenuhi atau ditutup).",
    );

  const qtyMinta = Number(baris.QtyMinta) || 0;
  const qtyBeli = Number(baris.QtyBeli) || 0;
  if (status === "CLOSE" && qtyBeli <= 0)
    throw new Error("Belum ada qty terbeli. Gunakan Cancel, bukan Close.");
  if (status === "PARTIAL" && (qtyBeli <= 0 || qtyBeli >= qtyMinta))
    throw new Error("Partial hanya untuk item yang sudah terbeli sebagian.");

  if (key === "PENGAJUAN_DANA") {
    await setStatusPengajuanDana({
      nomor: no,
      nourut: urut,
      status,
      alasan,
      user,
    });
  } else {
    await db.query(
      `INSERT INTO tdashboard_ob_estimasi
         (ob_nomor, ob_nourut, ob_status, ob_status_alasan, ob_status_user,
          ob_status_tgl, user_modified, date_modified)
       VALUES (?, ?, ?, ?, ?, ${status ? "NOW()" : "NULL"}, ?, NOW())
       ON DUPLICATE KEY UPDATE
         ob_status = VALUES(ob_status),
         ob_status_alasan = VALUES(ob_status_alasan),
         ob_status_user = VALUES(ob_status_user),
         ob_status_tgl = VALUES(ob_status_tgl),
         user_modified = VALUES(user_modified),
         date_modified = NOW()`,
      [
        no,
        urut,
        status || null,
        status ? alasan || null : null,
        status ? user.kode : null,
        user.kode,
      ],
    );
    if (!status) await bersihkanBarisOb(no, urut);
    if (menutup) {
      await db.query(
        `UPDATE tgarmenmintabeli_dtl SET mbd_closed_manual = 1
         WHERE mbd_nomor = ? AND mbd_nourut = ?`,
        [no, urut],
      );
    }
  }

  invalidasiOutstandingBeli();
};

const setProgressOutstandingBeli = async (payload, user) => {
  if (!canKelolaStatusBeli(user)) {
    throw new Error(
      "Hanya bagian Pembelian dan Finance yang dapat mengisi progress.",
    );
  }
  const { key, no, urut } = parseBarisBeli(payload);
  const teks = String(payload.progress || "").trim();
  if (teks.length > 255) throw new Error("Progress maksimal 255 karakter.");

  const baris = await cariBarisBeli(user, key, no, urut);
  if (!baris) throw new Error("Baris tidak ada di Outstanding Beli.");

  if (key === "PENGAJUAN_DANA") {
    await db.query(
      `UPDATE ga2.tpengajuan2_dtl
       SET pjd_progress = ?, pjd_progress_user = ?, pjd_progress_tgl = NOW()
       WHERE pjd_pjh_nomor = ? AND pjd_nourut = ?`,
      [teks || null, teks ? user.kode : null, no, urut],
    );
  } else if (teks) {
    await db.query(
      `INSERT INTO tdashboard_ob_estimasi
         (ob_nomor, ob_nourut, ob_progress, user_modified, date_modified)
       VALUES (?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         ob_progress = VALUES(ob_progress),
         user_modified = VALUES(user_modified),
         date_modified = NOW()`,
      [no, urut, teks, user.kode],
    );
  } else {
    await db.query(
      `UPDATE tdashboard_ob_estimasi
       SET ob_progress = NULL, user_modified = ?, date_modified = NOW()
       WHERE ob_nomor = ? AND ob_nourut = ?`,
      [user.kode, no, urut],
    );
    await bersihkanBarisOb(no, urut);
  }

  clearCache("getOutstandingBeliList|");
};

const getOutstandingBeliSummary = async (user) => {
  if (!isOutstandingBeliViewer(user)) return null;
  const all = await loadOutstandingBeliAll(resolveCabangBeli(user));
  const hasil = {};
  for (const tab of OUTSTANDING_BELI_TABS) {
    if (tab === "ASET") continue;
    hasil[tab] = all[tab].length;
  }
  if (bolehObAset(user)) {
    const semuaCabang = await loadOutstandingBeliAll(null);
    hasil.ASET = semuaCabang.ASET.length;
  }
  return hasil;
};

const getOutstandingBeliList = async (
  user,
  tab = "ATK",
  limit = 20,
  offset = 0,
) => {
  if (!isOutstandingBeliViewer(user)) return null;
  const key = String(tab).toUpperCase();
  if (!OUTSTANDING_BELI_TABS.includes(key)) {
    throw new Error("Tab tidak dikenali.");
  }
  if (key === "ASET" && !bolehObAset(user)) {
    throw new Error(
      `Tab Aset hanya untuk bagian ${BAGIAN_OB_ASET.join(", ")}.`,
    );
  }
  const all = await loadOutstandingBeliAll(cabangObUntuk(user, key));
  const rows = all[key];
  const page = rows.slice(Number(offset), Number(offset) + Number(limit));
  const [catatan, estimasi, asumsi, tindak] = await Promise.all([
    loadCatatanBeli(
      key,
      page.map((r) => r.Nomor),
    ),
    loadEstimasiBeli(key, page),
    key === "PENGAJUAN_DANA"
      ? Promise.resolve(new Map())
      : loadAsumsiDatang(page),
    loadTindakBeli(key, page),
  ]);
  const items = page.map((r) => {
    const a = asumsi.get(`${r.Nomor}|${r.Kode}`);
    const t = tindak.get(`${r.Nomor}|${r.Nourut}`);
    return {
      ...r,
      Kekurangan: Number(r.QtyMinta) - Number(r.QtyBeli),
      Catatan: catatan.get(`${r.Nomor}|${r.Nourut}`) || "",
      Estimasi: estimasi.get(`${r.Nomor}|${r.Nourut}`) || "",
      Status: t?.Status || null,
      Progress: t?.Progress || null,
      AsumsiTanggal: a?.Tanggal || "",
      AsumsiHari: a?.Hari ?? null,
      AsumsiSampel: a?.Sampel ?? null,
      AsumsiPo: a?.Po || "",
      AsumsiSupplier: a?.Supplier || "",
    };
  });
  return { tab: key, total: rows.length, items };
};

// ── Pembelian: PO Bahan mendekati komitmen kirim (Penjadwalan PPIC) ──
// PO belum datang (po_close 0) / parsial (po_close 2). Baris PO dicocokkan lewat
// pod_spk_nomor (SO atau MAP) ke Komitmen Kirim periode Open; patokan = tanggal
// Kesepakatan paling awal. hari = null berarti tanpa batas (semua).
const parseHariPoKk = (hari) => {
  const n = Number(hari);
  return hari !== undefined &&
    hari !== "" &&
    Number.isInteger(n) &&
    n >= 0 &&
    n <= 365
    ? n
    : null;
};

const loadPoKomitmenKirim = (hari) =>
  memo(`pokk:${hari ?? "all"}`, CACHE_TTL, async () => {
    const [rows] = await db.query(
      `SELECT
         h.po_nomor AS Nomor,
         DATE_FORMAT(h.po_tanggal, '%d-%m-%Y') AS TglPo,
         s.sup_nama AS Supplier,
         d.pod_nourut AS Nourut,
         COALESCE(b.bhn_name, d.pod_bhn_kode) AS Bahan,
         d.pod_jumlah AS Qty,
         IFNULL((SELECT SUM(a.bpbd2_jumlah) FROM tbpb_dtl2 a
                  WHERE a.bpbd2_po_nomor = d.pod_po_nomor
                    AND a.bpbd2_nourut = d.pod_nourut), 0) AS Terima,
         d.pod_bhn_satuan AS Satuan,
         d.pod_spk_nomor AS Ref,
         COALESCE(sp.spk_nama, so.so_nama, m.mspk_nama, '') AS NamaRef,
         DATE_FORMAT(k.Tgl, '%d-%m-%Y') AS TglKomitmen,
         k.Periode AS Periode,
         DATEDIFF(k.Tgl, CURDATE()) AS SisaHari
       FROM tpo_hdr h
       INNER JOIN tpo_dtl d
         ON d.pod_po_nomor = h.po_nomor AND d.pod_status = 0 AND d.pod_bhn_kode <> ''
       INNER JOIN (
         SELECT x.Ref, MIN(x.Tgl) AS Tgl,
                SUBSTRING_INDEX(GROUP_CONCAT(x.Periode ORDER BY x.Tgl), ',', 1) AS Periode
         FROM (
           SELECT CONVERT(d2.pjwd_so_nomor USING latin1) AS Ref,
                  d2.pjwd_tgl_kesepakatan AS Tgl, d2.pjwd_pjw_nomor AS Periode
           FROM tpenjadwalan_ppic_dtl d2
           INNER JOIN tpenjadwalan_ppic_hdr h2 ON h2.pjw_nomor = d2.pjwd_pjw_nomor
           WHERE h2.pjw_close = 'N'
             AND d2.pjwd_so_nomor IS NOT NULL
             AND d2.pjwd_tgl_kesepakatan IS NOT NULL
           UNION ALL
           SELECT CONVERT(d2.pjwd_map_nomor USING latin1),
                  d2.pjwd_tgl_kesepakatan, d2.pjwd_pjw_nomor
           FROM tpenjadwalan_ppic_dtl d2
           INNER JOIN tpenjadwalan_ppic_hdr h2 ON h2.pjw_nomor = d2.pjwd_pjw_nomor
           WHERE h2.pjw_close = 'N'
             AND d2.pjwd_map_nomor IS NOT NULL
             AND d2.pjwd_tgl_kesepakatan IS NOT NULL
         ) x
         GROUP BY x.Ref
       ) k ON k.Ref = d.pod_spk_nomor
       LEFT JOIN tsupplier s ON s.sup_kode = COALESCE(NULLIF(h.po_sup_kode, ''), d.pod_sup_kode)
       LEFT JOIN tbahan b ON b.bhn_kode = d.pod_bhn_kode
       LEFT JOIN tspk sp ON sp.spk_nomor = d.pod_spk_nomor AND sp.spk_aktif = 'Y'
       LEFT JOIN tsalesorder so ON so.so_nomor = d.pod_spk_nomor AND so.so_aktif = 'Y'
       LEFT JOIN tmemospk m ON m.mspk_nomor = d.pod_spk_nomor
       WHERE h.po_jenis <> 1
         AND h.po_close IN (0, 2)
         AND IFNULL(d.pod_spk_nomor, '') <> ''
         ${hari === null ? "" : "AND DATEDIFF(k.Tgl, CURDATE()) <= ?"}
       ORDER BY k.Tgl ASC, h.po_nomor ASC, d.pod_nourut ASC`,
      hari === null ? [] : [hari],
    );
    // Status dan sisa dihitung per baris PO; baris yang sudah terima penuh dibuang
    return rows
      .map((r) => {
        const qty = Number(r.Qty) || 0;
        const terima = Number(r.Terima) || 0;
        return {
          ...r,
          Qty: qty,
          Terima: terima,
          Sisa: Math.round((qty - terima) * 100) / 100,
          Status: terima > 0 ? "PARSIAL" : "BELUM DATANG",
          SisaHari: Number(r.SisaHari),
        };
      })
      .filter((r) => r.Sisa > 0);
  });

const getPoKomitmenKirimSummary = async (user, { hari } = {}) => {
  if (!isPembelianViewer(user)) return null;
  const rows = await loadPoKomitmenKirim(parseHariPoKk(hari));
  const po = new Set();
  const telat = new Set();
  let belum = 0;
  let parsial = 0;
  for (const r of rows) {
    po.add(r.Nomor);
    if (r.Status === "BELUM DATANG") belum++;
    else parsial++;
    if (r.SisaHari < 0) telat.add(r.Nomor);
  }
  return {
    jmlPo: po.size,
    jmlBaris: rows.length,
    belumDatang: belum,
    parsial,
    terlambat: telat.size,
  };
};

const getPoKomitmenKirimList = async (
  user,
  { hari, limit = 20, offset = 0 } = {},
) => {
  if (!isPembelianViewer(user)) return null;
  const rows = await loadPoKomitmenKirim(parseHariPoKk(hari));
  return {
    total: rows.length,
    items: rows.slice(Number(offset), Number(offset) + Number(limit)),
  };
};

// ── Dashboard PPIC: SPK tahun berjalan yang masih outstanding sewing ──
// Divisi: CORPORATE = 4, KAOSAN = 3. Konstanta kapasitas baku dari Excel PPIC.
// smvMasterDivisi: divisi di Master SMV (tsmv_jenisorder) yang dipakai sebagai
// cadangan SMV bila plan PPIC dan proof garmen kosong. null = tanpa cadangan.
const PPIC_JENIS = {
  CORPORATE: {
    divisi: 4,
    line: 6,
    hariKerja: 1,
    jam: 6.5,
    mpPerLine: 15,
    smvMasterDivisi: 4,
  },
  KAOSAN: {
    divisi: 3,
    line: 5,
    hariKerja: 1,
    jam: 6.5,
    mpPerLine: 15,
    smvMasterDivisi: null,
  },
};
// ASUMSI: tplan_ppic_dtl2.plan_smv dalam MENIT; Excel memakai JAM (10/60).
const PPIC_SMV_MENIT_KE_JAM = 1 / 60;

// Dashboard PPIC hanya untuk SPK workshop P04 (spk_cab); P01 tidak ditampilkan.
const PPIC_CABANG = "P04";

const isPpicDashboardViewer = (user) => {
  const bagian = (user.bagian || "").toUpperCase().trim();
  return (
    ["ADMIN", "PPIC", "PRODUKSI", "EDP", "IT", "DIREKSI", "AUDIT"].includes(
      bagian,
    ) || isSuperViewer(user)
  );
};

// SMV Master per jenis order (menit). Dibaca terpisah tanpa JOIN ke tspk
// supaya aman dari beda collation antar tabel.
const getPpicSmvMaster = async (divisi) => {
  if (!divisi) return {};
  const [rows] = await db.query(
    `SELECT smv_jo_kode AS jo, smv_menit AS menit
     FROM tsmv_jenisorder
     WHERE smv_cab = ? AND smv_divisi = ?`,
    [PPIC_CABANG, divisi],
  );
  const map = {};
  for (const r of rows) {
    const m = Number(r.menit);
    if (m > 0) map[String(r.jo).toUpperCase()] = m;
  }
  return map;
};

const getPpicOutstandingSpk = async (user, jenis = "CORPORATE") => {
  if (!isPpicDashboardViewer(user)) return null;
  const key = String(jenis || "").toUpperCase();
  const cfg = PPIC_JENIS[key];
  if (!cfg) throw new Error("Jenis dashboard PPIC tidak valid.");

  const [rows] = await db.query(
    `SELECT
       s.spk_nomor                        AS nomor,
       s.spk_nama                         AS nama,
       IFNULL(s.spk_jumlah, 0)            AS jumlahOrder,
       IFNULL(sw.qty, 0)                  AS lhkSewing,
       sm.smv                             AS smvRaw,
       s.spk_jo_kode                      AS joKode
     FROM tspk s
     LEFT JOIN (
       SELECT h.mph_spk_nomor AS spk, SUM(d.mpd_jumlah) AS qty
       FROM tmutasiproduksi_hdr h
       JOIN tmutasiproduksi_dtl d ON d.mpd_mph_nomor = h.mph_nomor
       WHERE (h.mph_gdgasal = 'GP003' AND h.mph_gdgtujuan = 'GP004')
          OR (h.mph_gdgasal = 'GP018' AND h.mph_gdgtujuan = 'GP019')
       GROUP BY h.mph_spk_nomor
     ) sw ON sw.spk = s.spk_nomor
     LEFT JOIN (
       -- SMV dari plan PPIC sewing terbaru (nomor plan terbesar) per SPK
       SELECT CONVERT(plan_spk USING latin1) AS spk,
              SUBSTRING_INDEX(
                GROUP_CONCAT(plan_smv ORDER BY plan_pl_nomor DESC SEPARATOR ','),
                ',', 1
              ) AS smv
       FROM tplan_ppic_dtl2
       WHERE plan_divisi = 'SEWING' AND plan_smv > 0
       GROUP BY CONVERT(plan_spk USING latin1)
     ) sm ON sm.spk = s.spk_nomor
     WHERE s.spk_divisi = ?
       AND s.spk_cab = ?
       AND s.spk_aktif = 'Y'
       AND s.spk_close = 0
       AND YEAR(s.spk_tanggal) = YEAR(CURDATE())
       AND IFNULL(s.spk_jumlah, 0) - IFNULL(sw.qty, 0) > 0
     ORDER BY s.spk_tanggal ASC, s.spk_nomor ASC`,
    [cfg.divisi, PPIC_CABANG],
  );

  // Cadangan SMV (hanya jenis yang punya smvMasterDivisi, yaitu Corporate):
  // proof garmen lini JAHIT, lalu Master SMV per jenis order.
  const [proofRef, masterSmv] = await Promise.all([
    cfg.smvMasterDivisi
      ? getSewingReferensi({
          spkList: rows.map((r) => r.nomor),
          withActual: false,
        })
      : { smvBySpk: {} },
    getPpicSmvMaster(cfg.smvMasterDivisi),
  ]);

  const r2 = (n) => Math.round(n * 100) / 100;
  let totOrder = 0,
    totSewing = 0,
    totOutstanding = 0,
    totWaktu = 0,
    tanpaSmv = 0,
    smvProof = 0,
    smvMaster = 0;

  const data = rows.map((r) => {
    const order = Number(r.jumlahOrder) || 0;
    const sewing = Number(r.lhkSewing) || 0;
    const outstanding = order - sewing;

    // Urutan: plan PPIC -> proof garmen -> Master SMV jenis order
    let smvMenit = r.smvRaw == null ? 0 : Number(r.smvRaw);
    let smvSumber = smvMenit > 0 ? "PLAN" : null;
    if (!smvSumber) {
      const proof = proofRef.smvBySpk[String(r.nomor).toUpperCase()];
      if (proof && proof.sumber === "PROOF" && proof.smv > 0) {
        smvMenit = proof.smv;
        smvSumber = "PROOF";
      }
    }
    if (!smvSumber) {
      const master = masterSmv[String(r.joKode || "").toUpperCase()];
      if (master) {
        smvMenit = master;
        smvSumber = "MASTER";
      }
    }

    const smvJam = smvSumber ? smvMenit * PPIC_SMV_MENIT_KE_JAM : null;
    const waktu = smvJam ? outstanding * smvJam : 0;
    if (!smvSumber) tanpaSmv += 1;
    else if (smvSumber === "PROOF") smvProof += 1;
    else if (smvSumber === "MASTER") smvMaster += 1;

    totOrder += order;
    totSewing += sewing;
    totOutstanding += outstanding;
    totWaktu += waktu;

    return {
      nomor: r.nomor,
      nama: r.nama,
      jumlahOrder: order,
      lhkSewing: sewing,
      outstanding,
      smvJam: smvJam == null ? null : Math.round(smvJam * 10000) / 10000,
      smvSumber,
      waktuDibutuhkan: r2(waktu),
    };
  });

  const waktuProsesPerHari = cfg.line * cfg.hariKerja * cfg.jam * cfg.mpPerLine;
  return {
    jenis: key,
    rows: data,
    total: {
      jumlahOrder: totOrder,
      lhkSewing: totSewing,
      outstanding: totOutstanding,
      waktuDibutuhkan: r2(totWaktu),
      waktuProsesPerHari: r2(waktuProsesPerHari),
      outstandingHari: waktuProsesPerHari
        ? r2(totWaktu / waktuProsesPerHari)
        : 0,
      jumlahSpk: data.length,
      spkTanpaSmv: tanpaSmv,
      spkSmvProof: smvProof,
      spkSmvMaster: smvMaster,
    },
    konstanta: {
      line: cfg.line,
      hariKerja: cfg.hariKerja,
      jam: cfg.jam,
      mpPerLine: cfg.mpPerLine,
    },
  };
};

// ── Dashboard Produksi Garmen: umur stok per lini ──
// Stok lini dari tmutasiproduksi (hanya mph_apv = 'Y'): masuk (gudang = tujuan)
// dikurangi keluar (gudang = asal), per SPK per komponen. Komponen yang keluarnya
// tidak dicatat (mis. BADAN BELAKANG di Sewing) membuat selisihnya menggantung,
// jadi stok SPK diambil dari komponen dengan selisih TERKECIL.
// Umur = hari sejak mutasi masuk terakhir ke lini itu.
// Lini Cutting = bahan yang sudah direalisasi ke gudang potong (GP001) dan belum
// ada mutasi keluar dari GP001; umur dari realisasi terakhir; satuan bahan.
// Lini Gudang (permintaan bahan belum direalisasi) menyusul.
// Lini LIPAT (GP004) dan KOLI (GP013) = grup OUTSTANDING (tab sendiri), rumus
// stok mutasi sama dengan lini lain.
// Kategori: satuan PCS/PC = KOMPONEN, selain itu = BAHAN. Baris dari mutasi
// produksi otomatis pcs (KOMPONEN).
const UMUR_LINI = [
  { kode: "GUDANG", nama: "Gudang", grup: "UMUR" },
  { kode: "CUTTING", nama: "Cutting", grup: "UMUR" },
  { kode: "QCCUTTING", nama: "QC Cutting", gudang: "GP012", grup: "UMUR" },
  { kode: "DC", nama: "DC", gudang: "GP032", grup: "UMUR" },
  { kode: "SEWING", nama: "Sewing", gudang: "GP003", grup: "UMUR" },
  { kode: "LIPAT", nama: "Lipat", gudang: "GP004", grup: "OUTSTANDING" },
  { kode: "KOLI", nama: "Koli", gudang: "GP013", grup: "OUTSTANDING" },
];
const UMUR_GUDANG_POTONG = "GP001";
const SQL_SPK_UMUR = `s.spk_divisi = ? AND s.spk_cab = ? AND s.spk_aktif = 'Y'
  AND s.spk_close = 0 AND YEAR(s.spk_tanggal) = YEAR(CURDATE())`;

const umurBucket = (hari) =>
  hari <= 7 ? "b0" : hari <= 14 ? "b1" : hari <= 30 ? "b2" : "b3";

const cekJenisUmur = (jenis) => {
  const key = String(jenis || "").toUpperCase();
  if (!PPIC_JENIS[key]) throw new Error("Jenis dashboard tidak valid.");
  return key;
};

const cekKategoriUmur = (kategori) => {
  const v = String(kategori || "").toUpperCase();
  if (v && v !== "BAHAN" && v !== "KOMPONEN")
    throw new Error("Kategori tidak valid.");
  return v;
};

const cekGrupUmur = (grup) => {
  const v = String(grup || "UMUR").toUpperCase();
  if (v !== "UMUR" && v !== "OUTSTANDING") throw new Error("Grup tidak valid.");
  return v;
};

const kategoriSatuan = (satuan) =>
  ["PCS", "PC"].includes(
    String(satuan || "")
      .trim()
      .toUpperCase(),
  )
    ? "KOMPONEN"
    : "BAHAN";

// Sisa permintaan bahan per permintaan + bahan: jumlah di detail permintaan
// dikurangi total realisasi aktif (tproduksiminta.promin_minta = min_nomor).
// Hanya permintaan yang belum di-close (min_close 0 = belum, 2 = sebagian).
const querySisaPermintaan = async (scope, spk = null) => {
  const [rows] = await db.query(
    `SELECT h.min_nomor AS nomor,
            DATE_FORMAT(h.min_tanggal, '%Y-%m-%d') AS tgl,
            DATE_FORMAT(h.min_tanggal, '%d-%m-%Y') AS tglFmt,
            DATEDIFF(CURDATE(), h.min_tanggal) AS umur,
            h.min_spk_nomor AS spk, s.spk_nama AS nama,
            d.kode, b.Bhn_Name AS bahan, IFNULL(b.Bhn_satuan, '') AS satuan,
            d.minta, IFNULL(r.qty, 0) AS realisasi
     FROM tmintabahan_hdr h
     JOIN (
       SELECT mind_nomor AS nomor, mind_bhn_kode AS kode,
              SUM(mind_jumlah) AS minta
       FROM tmintabahan_dtl
       GROUP BY mind_nomor, mind_bhn_kode
     ) d ON d.nomor = h.min_nomor
     JOIN tspk s ON s.spk_nomor = h.min_spk_nomor
     LEFT JOIN tbahan b ON b.Bhn_kode = d.kode
     LEFT JOIN (
       SELECT rh.promin_minta AS nomor, rd.promind_bhn_kode AS kode,
              SUM(rd.promind_Jumlah) AS qty
       FROM tproduksiminta_hdr rh
       JOIN tproduksiminta_dtl rd ON rd.promind_promin_Nomor = rh.promin_nomor
       WHERE rh.promin_aktif = 'Y' AND rh.promin_minta <> ''
       GROUP BY rh.promin_minta, rd.promind_bhn_kode
     ) r ON r.nomor = h.min_nomor AND r.kode = d.kode
     WHERE h.min_close IN (0, 2) AND ${SQL_SPK_UMUR}
       ${spk ? "AND h.min_spk_nomor = ?" : ""}
     ORDER BY h.min_tanggal, h.min_nomor`,
    spk ? [...scope, spk] : scope,
  );
  return rows
    .map((r) => ({
      ...r,
      sisa: Math.round((Number(r.minta) - Number(r.realisasi)) * 100) / 100,
    }))
    .filter((r) => r.sisa > 0 && r.umur != null);
};

// Sisa realisasi bahan ke gudang potong (GP001) yang belum habis di-LHK.
// Per nomor realisasi + bahan, sama dengan "Sisa" di lookup No Material form
// Mutasi Produksi: realisasi - retur - (mutasi produksi + BPJ yang menunjuk
// nomor realisasi itu). Satuan: satuan di detail realisasi, fallback master.
const querySisaRealisasi = async (scope, spk = null) => {
  const [rows] = await db.query(
    `SELECT h.promin_nomor AS nomor, h.promin_spk_nomor AS spk,
            s.spk_nama AS nama, d.kode, b.Bhn_Name AS bahan,
            IFNULL(NULLIF(d.satuan, ''), IFNULL(b.Bhn_satuan, '')) AS satuan,
            DATE_FORMAT(h.promin_tanggal, '%Y-%m-%d') AS tgl,
            DATE_FORMAT(h.promin_tanggal, '%d-%m-%Y') AS tglFmt,
            DATEDIFF(CURDATE(), h.promin_tanggal) AS umur,
            d.qty AS realisasi,
            IFNULL((
              SELECT SUM(r.proretd_Jumlah) FROM tproduksiretur_dtl r
              WHERE r.proretd_nominta = h.promin_nomor
                AND r.proretd_bhn_kode = d.kode
            ), 0) AS retur,
            IFNULL((
              SELECT SUM(m.mph_qty_berat) FROM tmutasiproduksi_hdr m
              WHERE m.mph_nomaterial = h.promin_nomor
                AND m.mph_bhn_kode = d.kode
            ), 0) + IFNULL((
              SELECT SUM(j.bpj_qty_berat) FROM tbpj_hdr j
              WHERE j.bpj_nomaterial = h.promin_nomor
                AND j.bpj_bhn_kode = d.kode
            ), 0) AS terpakai
     FROM tproduksiminta_hdr h
     JOIN (
       SELECT promind_promin_Nomor AS nomor, promind_bhn_kode AS kode,
              MAX(promind_bhn_satuan) AS satuan, SUM(promind_Jumlah) AS qty
       FROM tproduksiminta_dtl
       GROUP BY promind_promin_Nomor, promind_bhn_kode
     ) d ON d.nomor = h.promin_nomor
     JOIN tspk s ON s.spk_nomor = h.promin_spk_nomor
     LEFT JOIN tbahan b ON b.Bhn_kode = d.kode
     WHERE h.promin_aktif = 'Y' AND h.promin_gdgp_kode = ?
       AND ${SQL_SPK_UMUR}
       ${spk ? "AND h.promin_spk_nomor = ?" : ""}
     ORDER BY h.promin_tanggal, h.promin_nomor`,
    spk ? [UMUR_GUDANG_POTONG, ...scope, spk] : [UMUR_GUDANG_POTONG, ...scope],
  );
  return rows
    .map((r) => ({
      ...r,
      terpakaiTotal:
        Math.round((Number(r.retur) + Number(r.terpakai)) * 100) / 100,
      sisa:
        Math.round(
          (Number(r.realisasi) - Number(r.retur) - Number(r.terpakai)) * 100,
        ) / 100,
    }))
    .filter((r) => r.sisa > 0 && r.umur != null);
};

const loadUmurStokLini = (key) =>
  memo(`ulini:${key}`, CACHE_TTL, async () => {
    const cfg = PPIC_JENIS[key];
    const scope = [cfg.divisi, PPIC_CABANG];
    const gudangs = UMUR_LINI.filter((l) => l.gudang).map((l) => l.gudang);
    const ph = gudangs.map(() => "?").join(",");
    const liniByGudang = Object.fromEntries(
      UMUR_LINI.filter((l) => l.gudang).map((l) => [l.gudang, l]),
    );

    const [mut] = await db.query(
      `SELECT t.spk, MAX(t.nama) AS nama, t.gudang, t.komponen,
              SUM(t.masuk) AS masuk, SUM(t.keluar) AS keluar,
              DATE_FORMAT(MAX(t.tgl), '%Y-%m-%d') AS tgl,
              DATEDIFF(CURDATE(), MAX(t.tgl)) AS umur
       FROM (
         SELECT h.mph_spk_nomor AS spk, s.spk_nama AS nama,
                h.mph_gdgtujuan AS gudang, d.mpd_nama AS komponen,
                d.mpd_jumlah AS masuk, 0 AS keluar, h.mph_tanggal AS tgl
         FROM tmutasiproduksi_hdr h
         JOIN tmutasiproduksi_dtl d ON d.mpd_mph_nomor = h.mph_nomor
         JOIN tspk s ON s.spk_nomor = h.mph_spk_nomor
         WHERE h.mph_apv = 'Y' AND h.mph_gdgtujuan IN (${ph}) AND ${SQL_SPK_UMUR}
         UNION ALL
         SELECT h.mph_spk_nomor, s.spk_nama, h.mph_gdgasal, d.mpd_nama,
                0, d.mpd_jumlah, NULL
         FROM tmutasiproduksi_hdr h
         JOIN tmutasiproduksi_dtl d ON d.mpd_mph_nomor = h.mph_nomor
         JOIN tspk s ON s.spk_nomor = h.mph_spk_nomor
         WHERE h.mph_apv = 'Y' AND h.mph_gdgasal IN (${ph}) AND ${SQL_SPK_UMUR}
       ) t
       GROUP BY t.spk, t.gudang, t.komponen`,
      [...gudangs, ...scope, ...gudangs, ...scope],
    );

    // Koli keluar lewat STBJ (bukan mutasi): total pcs STBJ per SPK
    const [stbj] = await db.query(
      `SELECT d.stbjd_spk_nomor AS spk, SUM(d.stbjd_jumlah) AS jml
       FROM tstbj_dtl d
       JOIN tspk s ON s.spk_nomor = d.stbjd_spk_nomor
       WHERE ${SQL_SPK_UMUR}
       GROUP BY d.stbjd_spk_nomor`,
      scope,
    );
    const stbjPerSpk = new Map(stbj.map((r) => [r.spk, Number(r.jml) || 0]));

    const per = new Map();
    for (const r of mut) {
      const masuk = Number(r.masuk) || 0;
      if (masuk <= 0) continue; // komponen yang tidak pernah masuk ke lini ini
      const keluarStbj =
        liniByGudang[r.gudang]?.kode === "KOLI"
          ? stbjPerSpk.get(r.spk) || 0
          : 0;
      const net = Math.max(0, masuk - (Number(r.keluar) || 0) - keluarStbj);
      const k = `${r.spk}|${r.gudang}`;
      const e = per.get(k) || {
        spk: r.spk,
        nama: r.nama,
        gudang: r.gudang,
        stok: Infinity,
        umur: Infinity,
        tgl: "",
      };
      e.stok = Math.min(e.stok, net);
      if (r.umur != null && Number(r.umur) < e.umur) e.umur = Number(r.umur);
      if (r.tgl && r.tgl > e.tgl) e.tgl = r.tgl;
      per.set(k, e);
    }

    const items = [];
    for (const e of per.values()) {
      if (!(e.stok > 0) || !Number.isFinite(e.umur)) continue;
      const lini = liniByGudang[e.gudang];
      items.push({
        spk: e.spk,
        nama: e.nama || "",
        lini: lini.kode,
        liniNama: lini.nama,
        kategori: "KOMPONEN",
        stok: e.stok,
        stokGudang: null,
        tglMasukTerakhir: e.tgl,
        umur: Math.max(0, e.umur),
      });
    }

    // Lini Cutting: realisasi bahan ke gudang potong yang masih bersisa
    // (belum habis di-LHK/mutasi). Satu item per SPK + kategori.
    const sisaReal = await querySisaRealisasi(scope);
    const perCut = new Map();
    for (const r of sisaReal) {
      const kategori = kategoriSatuan(r.satuan);
      const k = `${r.spk}|${kategori}`;
      const e = perCut.get(k) || {
        spk: r.spk,
        nama: r.nama || "",
        kategori,
        qty: new Map(),
        umur: Infinity,
        tgl: "",
      };
      e.qty.set(r.satuan, (e.qty.get(r.satuan) || 0) + r.sisa);
      if (Number(r.umur) < e.umur) e.umur = Number(r.umur);
      if (r.tgl > e.tgl) e.tgl = r.tgl;
      perCut.set(k, e);
    }
    for (const e of perCut.values()) {
      items.push({
        spk: e.spk,
        nama: e.nama,
        lini: "CUTTING",
        liniNama: "Cutting",
        kategori: e.kategori,
        stok: null,
        stokGudang: [...e.qty].map(([satuan, qty]) => ({
          satuan,
          qty: Math.round(qty * 100) / 100,
        })),
        tglMasukTerakhir: e.tgl,
        umur: Math.max(0, e.umur),
      });
    }

    // Lini Gudang: permintaan bahan yang belum (sepenuhnya) direalisasi.
    // Umur dihitung dari permintaan TERTUA yang masih punya sisa, karena ini
    // antrean menunggu (tglMasukTerakhir di lini ini = tanggal permintaan tertua).
    const sisaMinta = await querySisaPermintaan(scope);
    const perGudang = new Map();
    for (const r of sisaMinta) {
      const kategori = kategoriSatuan(r.satuan);
      const k = `${r.spk}|${kategori}`;
      const e = perGudang.get(k) || {
        spk: r.spk,
        nama: r.nama || "",
        kategori,
        qty: new Map(),
        umur: -1,
        tgl: "",
      };
      e.qty.set(r.satuan, (e.qty.get(r.satuan) || 0) + r.sisa);
      if (Number(r.umur) > e.umur) {
        e.umur = Number(r.umur);
        e.tgl = r.tgl;
      }
      perGudang.set(k, e);
    }
    for (const e of perGudang.values()) {
      items.push({
        spk: e.spk,
        nama: e.nama,
        lini: "GUDANG",
        liniNama: "Gudang",
        kategori: e.kategori,
        stok: null,
        stokGudang: [...e.qty].map(([satuan, qty]) => ({
          satuan,
          qty: Math.round(qty * 100) / 100,
        })),
        tglMasukTerakhir: e.tgl,
        umur: Math.max(0, e.umur),
      });
    }

    items.sort((a, b) => b.umur - a.umur || a.spk.localeCompare(b.spk));
    return items;
  });

// Satu SPK bisa punya baris Bahan dan Komponen di lini yang sama; untuk hitungan
// jumlah SPK ambil satu per SPK dengan umur terendah (stok terbaru).
const unikPerSpk = (rows) => {
  const m = new Map();
  for (const x of rows) {
    const c = m.get(x.spk);
    if (!c || x.umur < c.umur) m.set(x.spk, x);
  }
  return [...m.values()];
};

const getUmurStokLiniSummary = async (
  user,
  jenis = "CORPORATE",
  kategori = "",
  grup = "UMUR",
) => {
  if (!isPpicDashboardViewer(user)) return null;
  const rows = await loadUmurStokLini(cekJenisUmur(jenis));
  const kat = cekKategoriUmur(kategori);
  const g = cekGrupUmur(grup);
  return UMUR_LINI.filter((l) => l.grup === g).map((l) => {
    const r = unikPerSpk(
      rows.filter((x) => x.lini === l.kode && (!kat || x.kategori === kat)),
    );
    const bucket = { b0: 0, b1: 0, b2: 0, b3: 0 };
    for (const x of r) bucket[umurBucket(x.umur)] += 1;
    return {
      lini: l.kode,
      nama: l.nama,
      jmlSpk: r.length,
      totalPcs: l.gudang ? r.reduce((s, x) => s + (x.stok || 0), 0) : null,
      umurMax: r.length ? Math.max(...r.map((x) => x.umur)) : 0,
      bucket, // jumlah SPK: b0 0-7, b1 8-14, b2 15-30, b3 >30 hari
    };
  });
};

const getUmurStokLiniList = async (
  user,
  jenis = "CORPORATE",
  lini = "",
  limit = 20,
  offset = 0,
  kategori = "",
  grup = "UMUR",
) => {
  if (!isPpicDashboardViewer(user)) return null;
  const rows = await loadUmurStokLini(cekJenisUmur(jenis));
  const kat = cekKategoriUmur(kategori);
  const g = cekGrupUmur(grup);
  const kode = String(lini || "").toUpperCase();
  const liniGrup = new Set(
    UMUR_LINI.filter((l) => l.grup === g).map((l) => l.kode),
  );
  const filtered = rows.filter(
    (x) =>
      liniGrup.has(x.lini) &&
      (!kode || x.lini === kode) &&
      (!kat || x.kategori === kat),
  );
  return {
    total: filtered.length,
    items: filtered.slice(Number(offset), Number(offset) + Number(limit)),
  };
};

// Detail dokumen di balik angka stok satu SPK pada satu lini.
// - Lini mutasi (QC Cutting, DC, Sewing, Lipat, Koli): nomor mutasi produksi
//   yang masuk ke / keluar dari gudang lini itu (jumlah = mph_jumlah header).
// - Cutting: nomor realisasi permintaan bahan ke GP001 beserta bahannya.
const getUmurStokLiniDetail = async (
  user,
  jenis = "CORPORATE",
  lini = "",
  spk = "",
) => {
  if (!isPpicDashboardViewer(user)) return null;
  const cfg = PPIC_JENIS[cekJenisUmur(jenis)];
  const kode = String(lini || "").toUpperCase();
  const l = UMUR_LINI.find((x) => x.kode === kode);
  if (!l) throw new Error("Lini tidak valid.");
  const nomorSpk = String(spk || "").trim();
  if (!nomorSpk) throw new Error("Nomor SPK wajib diisi.");
  const scope = [cfg.divisi, PPIC_CABANG];

  if (l.gudang) {
    const [rows] = await db.query(
      `SELECT h.mph_nomor AS Nomor,
              DATE_FORMAT(h.mph_tanggal, '%d-%m-%Y') AS Tanggal,
              IF(h.mph_gdgtujuan = ?, 'MASUK', 'KELUAR') AS Arah,
              ga.gdgp_nama AS Asal, gt.gdgp_nama AS Tujuan,
              h.mph_jumlah AS Jumlah, 'PCS' AS Satuan,
              h.mph_keterangan AS Keterangan
       FROM tmutasiproduksi_hdr h
       JOIN tspk s ON s.spk_nomor = h.mph_spk_nomor
       LEFT JOIN tgudangproduksi ga ON ga.gdgp_kode = h.mph_gdgasal
       LEFT JOIN tgudangproduksi gt ON gt.gdgp_kode = h.mph_gdgtujuan
       WHERE h.mph_apv = 'Y' AND h.mph_spk_nomor = ?
         AND (h.mph_gdgtujuan = ? OR h.mph_gdgasal = ?)
         AND ${SQL_SPK_UMUR}
       ORDER BY h.mph_tanggal DESC, h.mph_nomor DESC`,
      [l.gudang, nomorSpk, l.gudang, l.gudang, ...scope],
    );
    if (kode !== "KOLI") return rows;

    // Koli: STBJ ikut ditampilkan sebagai KELUAR
    const [stbj] = await db.query(
      `SELECT h.stbj_nomor AS Nomor,
              DATE_FORMAT(h.stbj_tanggal, '%d-%m-%Y') AS Tanggal,
              'KELUAR' AS Arah, 'Koli' AS Asal, 'STBJ' AS Tujuan,
              SUM(d.stbjd_jumlah) AS Jumlah, 'PCS' AS Satuan,
              h.stbj_keterangan AS Keterangan
       FROM tstbj_hdr h
       JOIN tstbj_dtl d ON d.stbjd_stbj_nomor = h.stbj_nomor
       JOIN tspk s ON s.spk_nomor = d.stbjd_spk_nomor
       WHERE d.stbjd_spk_nomor = ? AND ${SQL_SPK_UMUR}
       GROUP BY h.stbj_nomor, h.stbj_tanggal, h.stbj_keterangan
       ORDER BY h.stbj_tanggal DESC, h.stbj_nomor DESC`,
      [nomorSpk, ...scope],
    );
    return [...rows, ...stbj];
  }

  if (kode === "CUTTING") {
    const rows = await querySisaRealisasi(scope, nomorSpk);
    return rows.map((r) => ({
      Nomor: r.nomor,
      Tanggal: r.tglFmt,
      Arah: "REALISASI",
      Keterangan: r.bahan || r.kode,
      Realisasi: Number(r.realisasi),
      Terpakai: r.terpakaiTotal,
      Jumlah: r.sisa,
      Satuan: r.satuan,
    }));
  }

  if (kode === "GUDANG") {
    const rows = await querySisaPermintaan(scope, nomorSpk);
    return rows.map((r) => ({
      Nomor: r.nomor,
      Tanggal: r.tglFmt,
      Arah: "PERMINTAAN",
      Keterangan: r.bahan || r.kode,
      Minta: Number(r.minta),
      Realisasi: Number(r.realisasi),
      Jumlah: r.sisa,
      Satuan: r.satuan,
    }));
  }

  return [];
};

module.exports = {
  getSpkUrgent,
  getSaldoKas,
  getSaldoLaci,
  getPenawaranSummary,
  getPenawaranBelumSpk,
  getSpkSummary,
  getSoSummary,
  getSoAktifTrend,
  getPoBahanSisa,
  getPoBahanVsBpbSummary,
  getPenawaranBelumMap,
  getPenawaranMapSummary,
  getPenawaranBatalSummary,
  getPenawaranBatalList,
  getPenawaranBatalBySales,
  getPenawaranOpenBySales,
  getInfoKainOrder,
  getRingkasanKain,
  getKunjunganSalesSummary,
  getEffectiveCallingDetail,
  getTargetCollectionSales,
  getTargetCollectionDetail,
  getPotensiSourceOptions,
  setPotensi,
  setPotensiBulk,
  batalPotensi,
  getPotensiSummary,
  getPotensiList,
  getPotensiBatalList,
  getInkasoSourceOptions,
  setInkasoBulk,
  batalInkaso,
  getInkasoDashboard,
  getInkasoBatalList,
  getPiutangDashboard,
  getPiutangOverdue,
  getPenerimaanSummary,
  getRekapInvoiceBulanan,
  getRekapSpkBelumInvoice,
  getTotalInvoiceKeseluruhan,
  getGudangBahanDashboard,
  getGudangBahanBuffer,
  getGudangBahanBarcode,
  getRealisasiPenawaranDashboard,
  getRealisasiPenawaranToMap,
  getRealisasiMapToSo,
  getRealisasiPenawaranToMapDetail,
  getRealisasiMapToSoDetail,
  getRealisasiPenawaranDetail,
  getMapVsSpkDashboard,
  getMapBelumSo,
  getMapVsSjDashboard,
  getMapBelumKirim,
  getStatusPengirimanMapBulanan,
  getStokSlowDeadStockBahan,
  getKonversiBabaranAktual,
  getSpkBelumMkbCount,
  getAktivitasHariIni,
  getAktivitasHariIniCount,
  getTrendSpk7Hari,
  getApprovalPendingCount,
  getPipelineSpkProduksi,
  getSpkSudahKirim,
  getSpkDibuatSudahKirim,
  getBahanKurangCount,
  getBahanKurangList,
  getSpkBelumMkbListPaged,
  getPoJasaVsBpjSummary,
  getOutstandingPoMitraSummary,
  getOutstandingPoMitraList,
  getEfisiensiBabaranSummary,
  getEfisiensiBabaranList,
  getStokAccVsMkaCount,
  getStokAccVsMkaList,
  getBarangJadiMetric,
  getStokBarangJadiList,
  getMutasiBarangJadiList,
  getPipelinePenyelesaianSpk,
  getPipelinePerCabang,
  getSpkVsStbjSummary,
  getSpkVsStbjList,
  getSpkVsSjSummary,
  getSpkVsSjList,
  getSpkTerkirimBelumTagihSummary,
  getSpkTerkirimBelumTagihList,
  getAchievementSummary,
  getAchievementMonthly,
  getGrowthYoy,
  getPenawaranFunnel,
  getRealisasiPenawaranBulanan,
  getMapFunnel,
  getProyeksiVsRealisasiSummary,
  getPipelineMenggantung,
  getApprovalPendingCount,
  getCompanyPulseSummary,
  getMapSpkBelumPermintaanSummary,
  getMapSpkBelumPermintaanList,
  getPermintaanBelumRealisasiSummary,
  getPermintaanBelumRealisasiList,
  getPoBahanBelumDatangSummary,
  getPoBahanBelumDatangList,
  getStokBebasSummary,
  getStokBebasList,
  getBufferKaosanSummary,
  getBufferKaosanList,
  getPiutangByCustomer,
  getOutstandingBeliSummary,
  getOutstandingBeliList,
  getPoKomitmenKirimSummary,
  getPoKomitmenKirimList,
  setCatatanOutstandingBeli,
  setEstimasiOutstandingBeli,
  setStatusOutstandingBeli,
  setProgressOutstandingBeli,
  getPpicOutstandingSpk,
  getUmurStokLiniSummary,
  getUmurStokLiniList,
  getUmurStokLiniDetail,
};

// ══════════════════════════════════════════════
// REGISTRASI CACHE — HARUS di bawah module.exports = {...}
// ══════════════════════════════════════════════
// Kunci cache = atribut user yang benar-benar mempengaruhi hasil
// (bagian, divisi, cabang, cabang garmen, dan kode khusus), bukan per user.
const scopeUser = (u) => {
  const kode = String(u.kode || "").toUpperCase();
  return [
    String(u.bagian || "").toUpperCase(),
    u.divisi ?? "",
    u.cabang ?? "",
    u.cabangGarmen ?? "",
    kode === "ADMIN" || KODE_OB_SEMUA.includes(kode) ? kode : "",
  ].join("|");
};

const cached =
  (name, ttlMs, fn) =>
  (...args) => {
    const [user, ...rest] = args;
    const key = `${name}|${scopeUser(user || {})}|${JSON.stringify(rest)}`;
    return memo(key, ttlMs, () => fn(...args), name);
  };

const MIN = 60 * 1000;
const CACHED = {
  // ── Overview ──
  getSoSummary: CACHE_TTL,
  getSoAktifTrend: CACHE_TTL,
  getTrendSpk7Hari: CACHE_TTL,
  getApprovalPendingCount: CACHE_TTL,
  getCompanyPulseSummary: CACHE_TTL,

  // ── Marketing ──
  getPenawaranSummary: CACHE_TTL,
  getPenawaranBelumSpk: CACHE_TTL,
  getPenawaranBelumMap: CACHE_TTL,
  getPenawaranMapSummary: CACHE_TTL,
  getPenawaranBatalSummary: CACHE_TTL,
  getPenawaranBatalList: CACHE_TTL,
  getKunjunganSalesSummary: CACHE_TTL,
  getEffectiveCallingDetail: CACHE_TTL,
  getRealisasiPenawaranDashboard: CACHE_TTL,
  getRealisasiPenawaranDetail: CACHE_TTL,
  getRealisasiPenawaranToMap: CACHE_TTL,
  getRealisasiMapToSo: CACHE_TTL,
  getRealisasiPenawaranToMapDetail: CACHE_TTL,
  getRealisasiMapToSoDetail: CACHE_TTL,
  getMapVsSpkDashboard: CACHE_TTL,
  getMapVsSjDashboard: CACHE_TTL,
  getMapBelumSo: CACHE_TTL,
  getMapBelumKirim: CACHE_TTL,
  getProyeksiVsRealisasiSummary: CACHE_TTL,
  getTargetCollectionSales: 5 * MIN,
  getAchievementSummary: 5 * MIN,
  getAchievementMonthly: 10 * MIN,
  getGrowthYoy: 10 * MIN,
  getRealisasiPenawaranBulanan: 10 * MIN,
  getStatusPengirimanMapBulanan: 10 * MIN,
  getStokSlowDeadStockBahan: 15 * MIN,
  getKonversiBabaranAktual: 30 * MIN,

  // ── Finance ──
  getPiutangDashboard: CACHE_TTL,
  getPiutangOverdue: CACHE_TTL,
  getPenerimaanSummary: CACHE_TTL,
  getRekapInvoiceBulanan: CACHE_TTL,
  getRekapSpkBelumInvoice: CACHE_TTL,
  getTotalInvoiceKeseluruhan: CACHE_TTL,
  getSpkTerkirimBelumTagihSummary: CACHE_TTL,
  getSpkTerkirimBelumTagihList: CACHE_TTL,

  // ── Gudang Bahan ──
  getGudangBahanDashboard: CACHE_TTL,
  getGudangBahanBuffer: CACHE_TTL,
  getGudangBahanBarcode: CACHE_TTL,
  getBahanKurangCount: CACHE_TTL,
  getBahanKurangList: CACHE_TTL,
  getSpkBelumMkbCount: CACHE_TTL,
  getSpkBelumMkbListPaged: CACHE_TTL,
  getMapSpkBelumPermintaanSummary: CACHE_TTL,
  getMapSpkBelumPermintaanList: CACHE_TTL,
  getPermintaanBelumRealisasiSummary: CACHE_TTL,
  getPermintaanBelumRealisasiList: CACHE_TTL,
  getPoBahanBelumDatangSummary: CACHE_TTL,
  getPoBahanBelumDatangList: CACHE_TTL,
  getStokBebasSummary: CACHE_TTL,
  getStokBebasList: CACHE_TTL,
  getBufferKaosanSummary: CACHE_TTL,
  getBufferKaosanList: CACHE_TTL,

  // ── Gudang Garmen ──
  getPoBahanVsBpbSummary: CACHE_TTL,
  getPoJasaVsBpjSummary: CACHE_TTL,
  getPipelineSpkProduksi: CACHE_TTL,
  getPipelinePenyelesaianSpk: CACHE_TTL,
  getPipelinePerCabang: CACHE_TTL,
  getSpkVsStbjSummary: CACHE_TTL,
  getSpkVsStbjList: CACHE_TTL,
  getSpkVsSjSummary: CACHE_TTL,
  getSpkVsSjList: CACHE_TTL,

  // ── Pembelian ──
  getOutstandingBeliSummary: CACHE_TTL,
  getOutstandingBeliList: CACHE_TTL,

  // ── PPIC ──
  getPpicOutstandingSpk: CACHE_TTL,

  // ── Produksi Garmen ──
  getUmurStokLiniSummary: CACHE_TTL,
  getUmurStokLiniList: CACHE_TTL,
};

for (const [name, ttl] of Object.entries(CACHED)) {
  if (typeof module.exports[name] !== "function") {
    console.warn(`[CACHE] fungsi tidak ditemukan, dilewati: ${name}`);
    continue;
  }
  module.exports[name] = cached(name, ttl, module.exports[name]);
}

module.exports.memo = memo;
module.exports.clearCache = clearCache;
module.exports.cacheStats = cacheStats;
module.exports.runWithCacheMode = runWithCacheMode;

// Hangatkan data barang jadi saat server baru menyala
setTimeout(() => {
  module.exports
    .getBarangJadiMetric({ kode: "ADMIN", bagian: "ADMIN" })
    .catch(() => {});
}, 5000);
