const db = require("../../../config/database");

const NAMA_BULAN = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];
const NAMA_HARI = [
  "Minggu",
  "Senin",
  "Selasa",
  "Rabu",
  "Kamis",
  "Jumat",
  "Sabtu",
];

// Sales yang sudah tidak dipakai: tidak muncul di daftar, tidak boleh diinput PO
const SALES_NONAKTIF = ["108"]; // SALES ONLINE
// Target digabung ke sales lain: { kodeTujuan: [kodeSumber, ...] }
const GABUNG_TARGET = { "037": ["004"] }; // target ZAKI digabung ke PUJI
const SALES_TIDAK_TAMPIL = [
  ...SALES_NONAKTIF,
  ...Object.values(GABUNG_TARGET).flat(),
];

const pastikanSalesBoleh = (salKode) => {
  if (!salKode) throw new Error("Sales wajib dipilih.");
  if (SALES_TIDAK_TAMPIL.includes(String(salKode))) {
    throw new Error(
      "Sales ini sudah tidak dipakai atau targetnya digabung ke sales lain.",
    );
  }
};

const pad2 = (n) => String(n).padStart(2, "0");
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// "Hari ini" mengikuti WIB, bukan zona waktu server
const hariIniJakarta = () =>
  new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });

const parseTanggal = (str, label) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ""));
  if (!m) throw new Error(`${label} tidak valid (format YYYY-MM-DD).`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new Error(`${label} tidak valid.`);
  }
  return { y, m: mo, d, ymd: `${y}-${pad2(mo)}-${pad2(d)}` };
};

const hariKe = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Minggu

// Hari libur dalam satu bulan penuh: Map "YYYY-MM-DD" -> keterangan
const getHariLiburBulan = async (y, m) => {
  const awal = `${y}-${pad2(m)}-01`;
  const akhir = `${y}-${pad2(m)}-${pad2(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  const [rows] = await db.query(
    `SELECT DATE_FORMAT(hl_tanggal, '%Y-%m-%d') AS tgl, hl_keterangan AS ket
     FROM thari_libur WHERE hl_tanggal BETWEEN ? AND ?`,
    [awal, akhir],
  );
  return new Map(rows.map((r) => [r.tgl, r.ket || "Libur"]));
};

// Sudah adakah baris kalender libur untuk tahun tsb (dasar peringatan di layar)
const kalenderLiburAda = async (y) => {
  const [[r]] = await db.query(
    `SELECT COUNT(*) AS n FROM thari_libur WHERE hl_tanggal BETWEEN ? AND ?`,
    [`${y}-01-01`, `${y}-12-31`],
  );
  return Number(r.n) > 0;
};

// Pembagi target per hari: hari dalam sebulan penuh, tanpa Minggu dan tanpa libur
const jumlahHariKerja = (y, m, libur) => {
  const total = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let n = 0;
  for (let d = 1; d <= total; d++) {
    const ymd = `${y}-${pad2(m)}-${pad2(d)}`;
    if (hariKe(y, m, d) !== 0 && !libur.has(ymd)) n++;
  }
  return n;
};

// ─────────────────────────────────────────────────────────
// Target bulanan sales = garmen_premium + garmen_medium + spanduk_kain + digital_print
// (kpi.ttarget_mkt, baris minggu = 0 → satu baris per sales per bulan)
const getTargetBulan = async (salKode, tahun, bulan) => {
  const kodeList = [salKode, ...(GABUNG_TARGET[salKode] || [])];
  const [rows] = await db.query(
    `SELECT kode_sales, MAX(\`user\`) AS nama, MAX(kode) AS tipe,
            SUM(garmen_premium) AS garmen_premium,
            SUM(garmen_medium)  AS garmen_medium,
            SUM(spanduk_kain)   AS spanduk_kain,
            SUM(digital_print)  AS digital_print
     FROM kpi.ttarget_mkt
     WHERE kode_sales IN (?) AND tahun = ? AND bulan = ? AND minggu = 0
     GROUP BY kode_sales`,
    [kodeList, tahun, bulan],
  );

  const utama = rows.find((r) => r.kode_sales === salKode);
  let nama = utama?.nama;
  let tipe = utama?.tipe;
  if (!nama) {
    // Bulan ini belum ada target: nama diambil dari periode lain
    const [nm] = await db.query(
      `SELECT MAX(\`user\`) AS nama, MAX(kode) AS tipe
       FROM kpi.ttarget_mkt WHERE kode_sales = ?`,
      [salKode],
    );
    nama = nm[0]?.nama || salKode;
    tipe = nm[0]?.tipe || "";
  }

  const rincian = {
    garmen_premium: 0,
    garmen_medium: 0,
    spanduk_kain: 0,
    digital_print: 0,
  };
  for (const r of rows) {
    for (const k of Object.keys(rincian)) rincian[k] += Number(r[k] || 0);
  }
  const bulanan = Object.values(rincian).reduce((a, b) => a + b, 0);

  return {
    ada: rows.length > 0,
    nama,
    tipe: tipe || "",
    rincian,
    bulanan,
    gabungDari: rows.filter((r) => r.kode_sales !== salKode).map((r) => r.nama),
  };
};

// ─────────────────────────────────────────────────────────
// Daftar sales untuk filter (semua yang punya baris target di bulan tsb)
// ─────────────────────────────────────────────────────────
const getSalesList = async (tahun, bulan) => {
  const th = Number(tahun);
  const bl = Number(bulan);
  if (!th || bl < 1 || bl > 12) throw new Error("Tahun/bulan tidak valid.");

  const [rows] = await db.query(
    `SELECT kode_sales AS kode, MAX(\`user\`) AS nama, MAX(kode) AS tipe,
            SUM(garmen_premium + garmen_medium + spanduk_kain + digital_print) AS target
     FROM kpi.ttarget_mkt
     WHERE tahun = ? AND bulan = ? AND minggu = 0
       AND kode_sales IS NOT NULL AND kode_sales <> ''
     GROUP BY kode_sales`,
    [th, bl],
  );
  const targetPer = new Map(rows.map((r) => [r.kode, Number(r.target || 0)]));

  return rows
    .filter((r) => !SALES_TIDAK_TAMPIL.includes(String(r.kode)))
    .map((r) => {
      let target = Number(r.target || 0);
      for (const src of GABUNG_TARGET[r.kode] || []) {
        target += targetPer.get(src) || 0;
      }
      return {
        kode: r.kode,
        nama: r.nama,
        tipe: r.tipe,
        target: Math.round(target),
      };
    })
    .filter((s) => s.target > 0)
    .sort((a, b) => String(a.nama).localeCompare(String(b.nama)));
};

// ─────────────────────────────────────────────────────────
// Laporan harian
// Baris tanggal: dari tanggal awal s.d. min(tanggal akhir, hari ini).
// Bulan lalu otomatis lengkap; bulan berjalan berhenti di hari ini.
// ─────────────────────────────────────────────────────────
const getBrowse = async ({ startDate, endDate, salKode }) => {
  const s = parseTanggal(startDate, "Tanggal awal");
  const e = parseTanggal(endDate, "Tanggal akhir");
  pastikanSalesBoleh(salKode);
  const kodeSales = [salKode, ...(GABUNG_TARGET[salKode] || [])];
  if (s.y !== e.y || s.m !== e.m) {
    throw new Error("Filter tanggal harus dalam satu bulan yang sama.");
  }
  if (e.ymd < s.ymd) {
    throw new Error("Tanggal awal tidak boleh lebih besar dari tanggal akhir.");
  }

  const tahun = s.y;
  const bulan = s.m;
  const hariIni = hariIniJakarta();
  const akhirEfektif = e.ymd > hariIni ? hariIni : e.ymd;
  const lastDay = akhirEfektif >= s.ymd ? Number(akhirEfektif.slice(8, 10)) : 0;

  const target = await getTargetBulan(salKode, tahun, bulan);
  const libur = await getHariLiburBulan(tahun, bulan);
  const hariKerja = jumlahHariKerja(tahun, bulan, libur);
  const perHari = hariKerja > 0 ? target.bulanan / hariKerja : 0;

  // PO per tanggal (jumlah semua entri hari itu)
  const [poRows] = await db.query(
    `SELECT DATE_FORMAT(ap_tanggal, '%Y-%m-%d') AS tgl,
            SUM(ap_nominal) AS po, COUNT(*) AS jml
     FROM tmkt_achievement_po
     WHERE ap_sal_kode IN (?) AND ap_tanggal BETWEEN ? AND ?
     GROUP BY ap_tanggal`,
    [kodeSales, s.ymd, e.ymd],
  );
  const poMap = new Map(poRows.map((r) => [r.tgl, r]));

  const rows = [];
  let totalTarget = 0;
  let totalPo = 0;
  for (let d = s.d; d <= lastDay; d++) {
    const ymd = `${tahun}-${pad2(bulan)}-${pad2(d)}`;
    const minggu = hariKe(tahun, bulan, d) === 0;
    const ketLibur = libur.get(ymd) || null;
    const targetHarian = minggu || ketLibur ? 0 : perHari;
    const p = poMap.get(ymd);
    const po = Number(p?.po || 0);
    totalTarget += targetHarian;
    totalPo += po;
    rows.push({
      tanggal: ymd,
      tgl: d,
      hari: NAMA_HARI[hariKe(tahun, bulan, d)],
      isMinggu: minggu,
      libur: ketLibur,
      targetHarian: round2(targetHarian),
      po: round2(po),
      jmlPo: Number(p?.jml || 0),
      achv: targetHarian > 0 ? round2((po / targetHarian) * 100) : null,
    });
  }

  // Daftar entri PO untuk dialog revisi
  const [entries] = await db.query(
    `SELECT ap_id AS id, DATE_FORMAT(ap_tanggal, '%Y-%m-%d') AS tanggal,
            ap_po_nomor AS poNomor, ap_nominal AS nominal,
            user_create AS userCreate
     FROM tmkt_achievement_po
     WHERE ap_sal_kode IN (?) AND ap_tanggal BETWEEN ? AND ?
     ORDER BY ap_tanggal, ap_id`,
    [kodeSales, s.ymd, e.ymd],
  );

  return {
    sales: { kode: salKode, nama: target.nama, tipe: target.tipe },
    periode: {
      tahun,
      bulan,
      namaBulan: NAMA_BULAN[bulan - 1],
      startDate: s.ymd,
      endDate: e.ymd,
      akhirTampil: lastDay > 0 ? akhirEfektif : null,
    },
    target: {
      ada: target.ada,
      gabungDari: target.gabungDari,
      bulanan: Math.round(target.bulanan),
      rincian: target.rincian,
      hariKerja,
      hariLibur: [...libur.keys()].filter(
        (k) => hariKe(tahun, bulan, Number(k.slice(8, 10))) !== 0,
      ).length,
      kalenderLiburAda: await kalenderLiburAda(tahun),
      perHari: round2(perHari),
    },
    rows,
    total: {
      target: round2(totalTarget),
      po: round2(totalPo),
      achv: totalTarget > 0 ? round2((totalPo / totalTarget) * 100) : null,
    },
    entries: entries.map((r) => ({ ...r, nominal: Number(r.nominal) })),
  };
};

// ─────────────────────────────────────────────────────────
// Input / revisi PO
// ─────────────────────────────────────────────────────────
const validasiInput = ({ tanggal, poNomor, nominal }) => {
  const t = parseTanggal(tanggal, "Tanggal PO");
  if (t.ymd > hariIniJakarta()) {
    throw new Error("Tanggal PO tidak boleh lebih dari hari ini.");
  }
  const nomor = String(poNomor || "").trim();
  if (!nomor) throw new Error("No. PO wajib diisi.");
  if (nomor.length > 50) throw new Error("No. PO maksimal 50 karakter.");
  const nilai = Number(nominal);
  if (!Number.isFinite(nilai) || nilai <= 0) {
    throw new Error("Nominal PO harus lebih dari 0.");
  }
  return { tgl: t.ymd, nomor, nilai: round2(nilai) };
};

const pastikanNomorBelumAda = async (nomor, exceptId = 0) => {
  const [rows] = await db.query(
    `SELECT ap_sal_kode, DATE_FORMAT(ap_tanggal, '%d-%m-%Y') AS tgl
     FROM tmkt_achievement_po
     WHERE ap_po_nomor = ? AND ap_id <> ? LIMIT 1`,
    [nomor, exceptId],
  );
  if (rows.length > 0) {
    throw new Error(
      `No. PO ${nomor} sudah diinput (sales ${rows[0].ap_sal_kode}, tanggal ${rows[0].tgl}).`,
    );
  }
};

const pastikanSalesAda = async (salKode) => {
  const [rows] = await db.query(
    `SELECT 1 FROM kpi.ttarget_mkt WHERE kode_sales = ? LIMIT 1`,
    [salKode],
  );
  if (rows.length === 0) throw new Error("Sales tidak dikenal di data target.");
};

const tambahPo = async ({ salKode, tanggal, poNomor, nominal }, user) => {
  pastikanSalesBoleh(salKode);
  const { tgl, nomor, nilai } = validasiInput({ tanggal, poNomor, nominal });
  await pastikanSalesAda(salKode);
  await pastikanNomorBelumAda(nomor);

  const [r] = await db.query(
    `INSERT INTO tmkt_achievement_po
       (ap_sal_kode, ap_tanggal, ap_po_nomor, ap_nominal, user_create, date_create)
     VALUES (?, ?, ?, ?, ?, NOW())`,
    [salKode, tgl, nomor, nilai, user.kode],
  );
  return { id: r.insertId };
};

const ubahPo = async (id, { tanggal, poNomor, nominal }, user) => {
  const [[cur]] = await db.query(
    `SELECT ap_id FROM tmkt_achievement_po WHERE ap_id = ?`,
    [id],
  );
  if (!cur) throw new Error("Data PO tidak ditemukan.");

  const { tgl, nomor, nilai } = validasiInput({ tanggal, poNomor, nominal });
  await pastikanNomorBelumAda(nomor, Number(id));

  await db.query(
    `UPDATE tmkt_achievement_po
     SET ap_tanggal = ?, ap_po_nomor = ?, ap_nominal = ?,
         user_modified = ?, date_modified = NOW()
     WHERE ap_id = ?`,
    [tgl, nomor, nilai, user.kode, id],
  );
  return { id: Number(id) };
};

const hapusPo = async (id) => {
  const [r] = await db.query(
    `DELETE FROM tmkt_achievement_po WHERE ap_id = ?`,
    [id],
  );
  if (r.affectedRows === 0) throw new Error("Data PO tidak ditemukan.");
  return { id: Number(id) };
};

module.exports = {
  getSalesList,
  getBrowse,
  tambahPo,
  ubahPo,
  hapusPo,
};
