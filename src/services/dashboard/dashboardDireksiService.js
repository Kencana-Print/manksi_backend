const db = require("../../config/database");
const konfirmasiPraOrderService = require("../ppic/konfirmasiPraOrderService");
const permintaanMarkerService = require("../garmen/permintaanMarkerService");
const { getKapasitasBrowse } = require("../ppic/penjadwalanPpicFormService");
const { enrichSewing } = require("../ppic/planningSpkFormService");
const { withCuttingOutput } = require("../ppic/cuttingOutputHelper");

// ─────────────────────────────────────────────────────────
// Dashboard Direksi — Garmen (divisi 4).
// Prinsip: angka kartu dan daftar hasil klik berasal dari satu
// sumber data yang sama (fungsi muat*), supaya jumlahnya selalu
// sama dengan menu/laporan aslinya.
// ─────────────────────────────────────────────────────────

const DIVISI_GARMEN = 4;

// Kapasitas komitmen kirim: batas persen dan jumlah periode Open terdekat.
const BATAS_KAPASITAS = { perhatian: 90, kritis: 100 };
const JUMLAH_PERIODE_KAPASITAS = 4;

// Planning vs actual: persen pencapaian di bawah batas ini = status.
const BATAS_PLANNING = { perhatian: 95, kritis: 85 };

// Standar leadtime sampel/MAP Garmen: tanggal MAP sampai BAST MAP dibuat.
const LEADTIME_MAP_HARI = 7;

// Standar waktu penyelesaian (hari kalender). Ubah di sini saja.
// Perlu perhatian = melewati standar, kritis = melewati 2x standar.
const STANDAR_HARI = {
  praOrderBelumKonfirmasi: 3,
  soBelumSpk: 3,
  mapLewatLeadtime: LEADTIME_MAP_HARI,
};
const batasDariStandar = (hari) => ({
  perhatian: hari + 1,
  kritis: hari * 2 + 1,
});
const BATAS_STATUS = {
  praOrderBelumKonfirmasi: batasDariStandar(
    STANDAR_HARI.praOrderBelumKonfirmasi,
  ),
  soBelumSpk: batasDariStandar(STANDAR_HARI.soBelumSpk),
  mapLewatLeadtime: batasDariStandar(STANDAR_HARI.mapLewatLeadtime),
};
const teksStandar = (kode) =>
  `Standar ${STANDAR_HARI[kode]} hari. Perlu perhatian bila ada yang menunggu lebih dari ${STANDAR_HARI[kode]} hari, kritis bila lebih dari ${STANDAR_HARI[kode] * 2} hari.`;

const ATURAN_STATUS = {
  praOrderBelumKonfirmasi: teksStandar("praOrderBelumKonfirmasi"),
  soBelumSpk: teksStandar("soBelumSpk"),
  permintaanMarkerBelumTerpenuhi:
    "Perlu perhatian bila sisa waktu ke deadline ≤ 1 hari, kritis bila ada yang lewat deadline.",
  kapasitasKomitmen: `Perlu perhatian bila ada periode terisi lebih dari ${BATAS_KAPASITAS.perhatian}%, kritis bila lebih dari ${BATAS_KAPASITAS.kritis}%. Periode yang kapasitasnya belum diisi tidak dinilai.`,
  planningVsActual: `Perlu perhatian bila pencapaian Sewing atau Cutting di bawah ${BATAS_PLANNING.perhatian}%, kritis bila di bawah ${BATAS_PLANNING.kritis}%.`,
  mapLewatLeadtime: `Standar ${STANDAR_HARI.mapLewatLeadtime} hari dari tanggal MAP sampai BAST MAP dibuat. Perlu perhatian bila ada MAP berumur lebih dari ${STANDAR_HARI.mapLewatLeadtime} hari tanpa BAST MAP, kritis bila lebih dari ${STANDAR_HARI.mapLewatLeadtime * 2} hari.`,
};

// ── Helper tanggal (WIB) ──
const hariIni = () =>
  new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });

const selisihHari = (tanggal) => {
  if (!tanggal) return 0;
  const awal = Date.parse(`${String(tanggal).slice(0, 10)}T00:00:00Z`);
  const akhir = Date.parse(`${hariIni()}T00:00:00Z`);
  if (Number.isNaN(awal)) return 0;
  return Math.max(0, Math.round((akhir - awal) / 86400000));
};

const awalTahunBerjalan = () => `${hariIni().slice(0, 4)}-01-01`;

// Jumlah hari kerja (Senin-Sabtu, Minggu libur) dari mulai s.d. akhir, inklusif.
const hariKerjaAntara = (mulai, akhir) => {
  const d = new Date(`${mulai}T00:00:00Z`);
  const batas = new Date(`${akhir}T00:00:00Z`);
  let n = 0;
  while (d <= batas) {
    if (d.getUTCDay() !== 0) n += 1;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
};

const kurangiHari = (tanggal, jumlah) => {
  const d = new Date(`${tanggal}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - jumlah);
  return d.toISOString().slice(0, 10);
};

const statusDariUmur = (umur, batas) => {
  if (umur >= batas.kritis) return "kritis";
  if (umur >= batas.perhatian) return "perhatian";
  return "baik";
};

const maks = (angka) => (angka.length ? Math.max(...angka) : 0);

// ═════════════════════════════════════════════
// KARTU 1 — Pra Order belum dikonfirmasi
// Sumber: Konfirmasi Pra Order (menu 1325), status PPIC = PENDING.
// Memanggil getBrowse yang sama dengan menu aslinya.
// ═════════════════════════════════════════════
const muatPraOrderBelumKonfirmasi = async (user) => {
  const rows = await konfirmasiPraOrderService.getBrowse(
    { divisi: String(DIVISI_GARMEN), status: "PENDING" },
    user,
  );
  const items = rows
    .map((r) => ({
      nomor: r.Nomor,
      tanggal: r.Tanggal,
      customer: r.Customer || "",
      namaPekerjaan: r.NamaPekerjaan || "",
      qtyRencana: Number(r.QtyRencana) || 0,
      tglKirim: r.TglKirim || "",
      umur: selisihHari(r.Tanggal),
    }))
    .sort((a, b) => b.umur - a.umur || a.nomor.localeCompare(b.nomor));
  return items;
};

const KOLOM_PRA_ORDER = [
  { key: "nomor", label: "Nomor" },
  { key: "tanggal", label: "Tanggal", tipe: "tanggal" },
  { key: "customer", label: "Customer" },
  { key: "namaPekerjaan", label: "Pekerjaan" },
  { key: "qtyRencana", label: "Qty rencana", tipe: "angka" },
  { key: "tglKirim", label: "Tgl kirim", tipe: "tanggal" },
  { key: "umur", label: "Menunggu (hari)", tipe: "angka" },
];

// ═════════════════════════════════════════════
// KARTU 2 — SO belum ter-SPK
// Sumber: filter yang sama dengan pencarian SO untuk pembuatan SPK
// PPIC (salesOrderService.searchAvailableForSpk): SO aktif, sudah
// di-approve CMO, belum punya SPK PPIC turunan (so_spk_ref kosong).
// Dibatasi divisi 4 dan SO tahun berjalan.
// ═════════════════════════════════════════════
const muatSoBelumSpk = async () => {
  const [rows] = await db.query(
    `SELECT
       s.so_nomor AS nomor,
       DATE_FORMAT(s.so_tanggal, '%Y-%m-%d') AS tanggal,
       DATE_FORMAT(IFNULL(s.so_cmo_tanggal, s.so_tanggal), '%Y-%m-%d') AS tglApprove,
       s.so_nama AS namaPekerjaan,
       IFNULL(s.so_jumlah, 0) AS qty,
       s.so_workshop AS workshop,
       c.cus_nama AS customer
     FROM tsalesorder s
     LEFT JOIN tcustomer c ON c.cus_kode = s.so_cus_kode
     WHERE s.so_aktif = 'Y'
       AND s.so_cmo <> ''
       AND (s.so_spk_ref IS NULL OR s.so_spk_ref = '')
       AND s.so_divisi LIKE '${DIVISI_GARMEN}%'
       AND DATE(s.so_tanggal) >= ?
     ORDER BY tglApprove ASC, s.so_nomor ASC`,
    [awalTahunBerjalan()],
  );
  return rows.map((r) => ({
    nomor: r.nomor,
    tanggal: r.tanggal,
    tglApprove: r.tglApprove,
    customer: r.customer || "",
    namaPekerjaan: r.namaPekerjaan || "",
    workshop: r.workshop || "",
    qty: Number(r.qty) || 0,
    umur: selisihHari(r.tglApprove),
  }));
};

const KOLOM_SO_BELUM_SPK = [
  { key: "nomor", label: "Nomor SO" },
  { key: "tglApprove", label: "Approve CMO", tipe: "tanggal" },
  { key: "customer", label: "Customer" },
  { key: "namaPekerjaan", label: "Pekerjaan" },
  { key: "workshop", label: "Workshop" },
  { key: "qty", label: "Qty", tipe: "angka" },
  { key: "umur", label: "Menunggu (hari)", tipe: "angka" },
];

// ═════════════════════════════════════════════
// KARTU 5 — Permintaan Marker belum terpenuhi
// Sumber: Permintaan Marker (menu 189), status hasil hitungStatus
// yang sama dengan browse: OPEN dan PROSES. PENDING/CANCEL/DONE/CLOSE
// tidak dihitung. Dibatasi permintaan tahun berjalan.
// ═════════════════════════════════════════════
const muatPermintaanMarker = async () => {
  const rows = await permintaanMarkerService.getBrowse({
    startDate: awalTahunBerjalan(),
    endDate: hariIni(),
  });
  return rows
    .filter((r) => r.status === "OPEN" || r.status === "PROSES")
    .map((r) => ({
      nomor: r.nomor,
      tanggal: r.tanggal,
      deadline: r.deadline || "",
      sisaHari:
        r.sisaHari === null || r.sisaHari === undefined
          ? null
          : Number(r.sisaHari),
      status: r.status,
      spk: r.spkNomor || "",
      namaSpk: r.spkNama || "",
      pic: r.picNama || "",
      umur: selisihHari(r.tanggal),
    }))
    .sort(
      (a, b) =>
        (a.sisaHari ?? 9999) - (b.sisaHari ?? 9999) ||
        a.nomor.localeCompare(b.nomor),
    );
};

const KOLOM_MARKER = [
  { key: "nomor", label: "Nomor" },
  { key: "tanggal", label: "Tanggal", tipe: "tanggal" },
  { key: "spk", label: "SPK" },
  { key: "namaSpk", label: "Nama SPK" },
  { key: "status", label: "Status" },
  { key: "pic", label: "PIC" },
  { key: "deadline", label: "Deadline", tipe: "tanggal" },
  { key: "sisaHari", label: "Sisa hari", tipe: "angka" },
];

const statusMarker = (items) => {
  const sisa = items.map((i) => i.sisaHari).filter((n) => n !== null);
  if (sisa.some((n) => n < 0)) return "kritis";
  if (sisa.some((n) => n <= 1)) return "perhatian";
  return "baik";
};

// ═════════════════════════════════════════════
// KARTU 6 — MAP lewat standar leadtime
// MAP Garmen (divisi 4) aktif, belum close, sudah di-approve CMO,
// belum punya BAST MAP (tkesesuaianmap, sama dengan kolom CetakBAST
// di browse BAST Garmen), umur dari tanggal MAP lebih dari
// LEADTIME_MAP_HARI. Dibatasi MAP tahun berjalan.
// ═════════════════════════════════════════════
const muatMapLewatLeadtime = async () => {
  const batasTanggal = kurangiHari(hariIni(), LEADTIME_MAP_HARI);
  const [rows] = await db.query(
    `SELECT
       m.mspk_nomor AS nomor,
       DATE_FORMAT(m.mspk_tanggal, '%Y-%m-%d') AS tanggal,
       m.mspk_nama AS nama,
       IFNULL(m.mspk_rencana_order, 0) AS rencana,
       c.cus_nama AS customer
     FROM tmemospk m
     LEFT JOIN tcustomer c ON c.cus_kode = m.mspk_cus_kode
     WHERE m.mspk_divisi = ${DIVISI_GARMEN}
       AND m.mspk_aktif = 'Y'
       AND m.mspk_close = 'N'
       AND m.mspk_cmo <> ''
       AND NOT EXISTS (
         SELECT 1 FROM tkesesuaianmap k WHERE k.mspk_nomor = m.mspk_nomor
       )
       AND DATE(m.mspk_tanggal) >= ?
       AND DATE(m.mspk_tanggal) < ?
     ORDER BY m.mspk_tanggal ASC, m.mspk_nomor ASC`,
    [awalTahunBerjalan(), batasTanggal],
  );
  return rows.map((r) => {
    const umur = selisihHari(r.tanggal);
    return {
      nomor: r.nomor,
      tanggal: r.tanggal,
      customer: r.customer || "",
      nama: r.nama || "",
      rencana: Number(r.rencana) || 0,
      umur,
      lewat: Math.max(0, umur - LEADTIME_MAP_HARI),
    };
  });
};

const KOLOM_MAP = [
  { key: "nomor", label: "Nomor MAP" },
  { key: "tanggal", label: "Tanggal", tipe: "tanggal" },
  { key: "customer", label: "Customer" },
  { key: "nama", label: "Nama" },
  { key: "rencana", label: "Qty rencana", tipe: "angka" },
  { key: "umur", label: "Umur (hari)", tipe: "angka" },
  { key: "lewat", label: "Lewat standar (hari)", tipe: "angka" },
];

// ═════════════════════════════════════════════
// KARTU 3 — Kapasitas komitmen kirim per periode
// Sumber: periode Komitmen Kirim P04 divisi 4 yang masih Open dan belum
// berakhir (maks. JUMLAH_PERIODE_KAPASITAS terdekat). Angka kapasitas dan
// beban dihitung getKapasitasBrowse, fungsi yang sama dengan kolom
// kapasitas di Browse Komitmen Kirim. Hanya membaca (tidak memanggil
// getBrowse karena fungsi itu ikut membersihkan baris MAP).
// ═════════════════════════════════════════════
const muatKapasitasKomitmen = async () => {
  const [periode] = await db.query(
    `SELECT h.pjw_nomor AS Nomor,
            DATE_FORMAT(h.pjw_tgl1, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(h.pjw_tgl2, '%Y-%m-%d') AS TglAkhir,
            h.pjw_cab AS Cabang,
            h.pjw_close AS Close
     FROM tpenjadwalan_ppic_hdr h
     WHERE h.pjw_cab = 'P04'
       AND h.pjw_divisi = ${DIVISI_GARMEN}
       AND h.pjw_close = 'N'
       AND h.pjw_tgl2 >= ?
     ORDER BY h.pjw_tgl1 ASC, h.pjw_nomor ASC
     LIMIT ${JUMLAH_PERIODE_KAPASITAS}`,
    [hariIni()],
  );
  const kap = await getKapasitasBrowse(periode);
  return periode.map((p) => {
    const k = kap[p.Nomor];
    return {
      nomor: p.Nomor,
      tglAwal: p.TglAwal,
      tglAkhir: p.TglAkhir,
      kapasitasMenit: k ? Math.round(k.kapasitasMenit) : null,
      bebanMenit: k ? Math.round(k.bebanMenit) : null,
      persen: k ? Math.round(k.persen * 10) / 10 : null,
      tanpaSmvPcs: k ? Number(k.tanpaSmvPcs) || 0 : 0,
    };
  });
};

const KOLOM_KAPASITAS = [
  { key: "nomor", label: "Periode" },
  { key: "tglAwal", label: "Mulai", tipe: "tanggal" },
  { key: "tglAkhir", label: "Selesai", tipe: "tanggal" },
  { key: "bebanMenit", label: "Order (menit)", tipe: "angka" },
  { key: "kapasitasMenit", label: "Kapasitas (menit)", tipe: "angka" },
  { key: "persen", label: "Terisi (%)", tipe: "angka" },
  { key: "tanpaSmvPcs", label: "Pcs tanpa SMV", tipe: "angka" },
];

const statusKapasitas = (items) => {
  const persen = items.map((i) => i.persen).filter((n) => n !== null);
  if (!persen.length) return "tanpaData";
  const tertinggi = Math.max(...persen);
  if (tertinggi > BATAS_KAPASITAS.kritis) return "kritis";
  if (tertinggi > BATAS_KAPASITAS.perhatian) return "perhatian";
  return "baik";
};

// ═════════════════════════════════════════════
// KARTU 4 — Planning PPIC vs actual (Sewing dan Cutting)
// Sumber: Planning SPK PPIC P04 yang belum Close dan periodenya mencakup
// hari ini, hanya SPK divisi 4. Format dan actual sama dengan menu
// Planning SPK (enrichSewing dan withCuttingOutput).
//  - Sewing: target baris x (hari kerja sejak TglJadwal s.d. hari ini,
//    maks. plan_hari) / plan_hari. Actual = output LHK Sewing periode plan.
//    Baris format lama (tanpa target) tidak dihitung.
//  - Cutting: target = Qty Jadwal baris yang TglJadwal-nya sudah lewat atau
//    hari ini. Actual = output LHK Potong baris yang sama.
// ═════════════════════════════════════════════
const muatPlanningVsActual = async () => {
  const hari = hariIni();
  const [rows] = await db.query(
    `SELECT h.pl_nomor AS plan,
            DATE_FORMAT(h.pl_tgl1, '%Y-%m-%d') AS tgl1,
            DATE_FORMAT(h.pl_tgl2, '%Y-%m-%d') AS tgl2,
            d.plan_divisi,
            d.plan_spk AS NomorSPK,
            s.spk_nama AS NamaSPK,
            DATE_FORMAT(d.plan_tgl_jadwal, '%Y-%m-%d') AS TglJadwal,
            d.plan_qty_jadwal AS QtyJadwal,
            d.plan_line_kelompok, d.plan_line_kelompok AS LineKelompok,
            d.plan_hari, d.plan_jam, d.plan_target_output,
            d.plan_mp, d.plan_smv, d.plan_smv_sumber
     FROM tplan_ppic_hdr h
     JOIN tplan_ppic_dtl2 d ON d.plan_pl_nomor = h.pl_nomor
     JOIN tspk s ON s.spk_nomor = CONVERT(d.plan_spk USING latin1)
     WHERE h.pl_cab = 'P04' AND h.pl_close = 'N'
       AND h.pl_tgl1 <= ? AND h.pl_tgl2 >= ?
       AND d.plan_divisi IN ('SEWING','CUTTING')
       AND s.spk_divisi = ${DIVISI_GARMEN}
     ORDER BY h.pl_nomor, d.plan_tgl_jadwal ASC, d.plan_line_kelompok ASC, d.plan_spk ASC`,
    [hari, hari],
  );

  const perPlan = {};
  for (const r of rows) {
    (perPlan[r.plan] ??= {
      tgl1: r.tgl1,
      tgl2: r.tgl2,
      sewing: [],
      cutting: [],
    })[r.plan_divisi === "SEWING" ? "sewing" : "cutting"].push(r);
  }

  const hasil = [];
  for (const [plan, p] of Object.entries(perPlan)) {
    const sewingBaru = p.sewing.filter((r) => !!r.plan_smv_sumber);
    const sewing = sewingBaru.length
      ? await enrichSewing(sewingBaru, p.tgl1, p.tgl2)
      : [];
    for (const r of sewing) {
      const hariPlan = Number(r.plan_hari) || 0;
      const lewat =
        r.TglJadwal > hari
          ? 0
          : Math.min(hariKerjaAntara(r.TglJadwal, hari), hariPlan);
      const target =
        hariPlan > 0
          ? Math.round((r.plan_target_output * lewat) / hariPlan)
          : 0;
      hasil.push({
        proses: "Sewing",
        plan,
        spk: r.NomorSPK,
        namaSpk: r.NamaSPK || "",
        line: r.plan_line_kelompok || "",
        tglJadwal: r.TglJadwal,
        target,
        aktual: Math.round(Number(r.actual_output) || 0),
      });
    }

    const cutting = await withCuttingOutput(
      p.cutting,
      p.tgl1,
      p.tgl2,
      "LineKelompok",
    );
    for (const r of cutting) {
      if (r.TglJadwal > hari) continue;
      hasil.push({
        proses: "Cutting",
        plan,
        spk: r.NomorSPK,
        namaSpk: r.NamaSPK || "",
        line: r.LineKelompok || "",
        tglJadwal: r.TglJadwal,
        target: Math.round(Number(r.QtyJadwal) || 0),
        aktual: Math.round(Number(r.Output) || 0),
      });
    }
  }

  return hasil.map((r) => ({
    ...r,
    persen: r.target > 0 ? Math.round((r.aktual / r.target) * 1000) / 10 : null,
  }));
};

const KOLOM_PLANNING = [
  { key: "proses", label: "Proses" },
  { key: "plan", label: "Plan" },
  { key: "spk", label: "SPK" },
  { key: "namaSpk", label: "Nama SPK" },
  { key: "line", label: "Line / Kelompok" },
  { key: "tglJadwal", label: "Tgl jadwal", tipe: "tanggal" },
  { key: "target", label: "Target s.d. hari ini", tipe: "angka" },
  { key: "aktual", label: "Aktual", tipe: "angka" },
  { key: "persen", label: "Capaian (%)", tipe: "angka" },
];

// Total capaian per proses = jumlah aktual / jumlah target (bukan rata-rata persen baris).
const totalPlanning = (items, proses) => {
  const baris = items.filter((i) => i.proses === proses);
  const target = baris.reduce((a, i) => a + i.target, 0);
  const aktual = baris.reduce((a, i) => a + i.aktual, 0);
  return {
    target,
    aktual,
    persen: target > 0 ? Math.round((aktual / target) * 1000) / 10 : null,
  };
};

const statusPlanning = (items) => {
  const persen = ["Sewing", "Cutting"]
    .map((p) => totalPlanning(items, p).persen)
    .filter((n) => n !== null);
  if (!persen.length) return "tanpaData";
  const terendah = Math.min(...persen);
  if (terendah < BATAS_PLANNING.kritis) return "kritis";
  if (terendah < BATAS_PLANNING.perhatian) return "perhatian";
  return "baik";
};

// ═════════════════════════════════════════════
// Registri kartu. Kartu lain (kapasitas, planning vs actual, marker,
// MAP) ditambahkan di sini dengan pola yang sama.
// ═════════════════════════════════════════════
const KARTU = {
  praOrderBelumKonfirmasi: {
    judul: "Pra order belum dikonfirmasi",
    rumus:
      "Pra Order Garmen (divisi 4) dengan status konfirmasi PPIC masih PENDING, sama dengan menu Konfirmasi Pra Order. Umur dihitung dari tanggal Pra Order dibuat.",
    kolom: KOLOM_PRA_ORDER,
    muat: muatPraOrderBelumKonfirmasi,
    ringkas: (items) => ({
      jumlah: items.length,
      satuan: "pra order",
      ringkas: [
        {
          label: "Menunggu paling lama",
          nilai: maks(items.map((i) => i.umur)),
          satuan: "hari",
        },
        {
          label: `Lewat standar ${STANDAR_HARI.praOrderBelumKonfirmasi} hari`,
          nilai: items.filter(
            (i) => i.umur >= BATAS_STATUS.praOrderBelumKonfirmasi.perhatian,
          ).length,
          satuan: "pra order",
        },
        {
          label: "Total qty rencana",
          nilai: items.reduce((a, i) => a + i.qtyRencana, 0),
          satuan: "pcs",
        },
      ],
    }),
  },
  soBelumSpk: {
    judul: "SO belum ter-SPK",
    rumus:
      "SO Garmen (divisi 4) tahun berjalan yang aktif, sudah di-approve CMO, dan belum punya SPK PPIC turunan, sama dengan daftar SO pada pembuatan SPK. Umur dihitung dari tanggal approve CMO.",
    kolom: KOLOM_SO_BELUM_SPK,
    muat: muatSoBelumSpk,
    ringkas: (items) => ({
      jumlah: items.length,
      satuan: "SO",
      ringkas: [
        {
          label: "Total qty",
          nilai: items.reduce((a, i) => a + i.qty, 0),
          satuan: "pcs",
        },
        {
          label: "Menunggu paling lama",
          nilai: maks(items.map((i) => i.umur)),
          satuan: "hari",
        },
        {
          label: `Lewat standar ${STANDAR_HARI.soBelumSpk} hari`,
          nilai: items.filter(
            (i) => i.umur >= BATAS_STATUS.soBelumSpk.perhatian,
          ).length,
          satuan: "SO",
        },
      ],
    }),
  },
  kapasitasKomitmen: {
    judul: "Kapasitas komitmen kirim",
    rumus: `Total menit order (jumlah rencana x SMV jenis order) dibagi kapasitas menit (hari x jam x operator) per periode Komitmen Kirim P04 yang masih Open, ${JUMLAH_PERIODE_KAPASITAS} periode terdekat. Sama dengan kolom kapasitas di Browse Komitmen Kirim.`,
    kolom: KOLOM_KAPASITAS,
    muat: muatKapasitasKomitmen,
    status: statusKapasitas,
    ringkas: (items) => {
      const persen = items.map((i) => i.persen).filter((n) => n !== null);
      return {
        jumlah: persen.length ? Math.max(...persen) : null,
        satuan: "% terisi (tertinggi)",
        ringkas: [
          {
            label: "Periode melebihi kapasitas",
            nilai: persen.filter((n) => n > BATAS_KAPASITAS.kritis).length,
            satuan: "periode",
          },
          {
            label: "Periode tanpa data kapasitas",
            nilai: items.filter((i) => i.persen === null).length,
            satuan: "periode",
          },
        ],
      };
    },
  },
  planningVsActual: {
    judul: "Planning vs actual produksi",
    rumus:
      "Total aktual dibagi total target sampai hari ini, per proses. Sewing: target planning dihitung pro-rata hari kerja (Senin-Sabtu), aktual dari LHK Sewing. Cutting: target = Qty Jadwal yang tanggalnya sudah lewat, aktual dari LHK Potong. Planning SPK PPIC P04 divisi 4 yang periodenya mencakup hari ini.",
    kolom: KOLOM_PLANNING,
    muat: muatPlanningVsActual,
    status: statusPlanning,
    ringkas: (items) => {
      const sewing = totalPlanning(items, "Sewing");
      const cutting = totalPlanning(items, "Cutting");
      return {
        jumlah: sewing.persen,
        satuan: "% Sewing",
        ringkas: [
          { label: "Sewing aktual", nilai: sewing.aktual, satuan: "pcs" },
          { label: "Sewing target", nilai: sewing.target, satuan: "pcs" },
          { label: "Cutting capaian", nilai: cutting.persen, satuan: "%" },
          { label: "Cutting aktual", nilai: cutting.aktual, satuan: "pcs" },
          { label: "Cutting target", nilai: cutting.target, satuan: "pcs" },
        ],
      };
    },
  },
  permintaanMarkerBelumTerpenuhi: {
    judul: "Permintaan marker belum terpenuhi",
    rumus:
      "Permintaan Marker tahun berjalan dengan status OPEN (belum dikerjakan) atau PROSES (sedang dikerjakan), sama dengan status di menu Permintaan Marker. PENDING dan CANCEL tidak dihitung.",
    kolom: KOLOM_MARKER,
    muat: muatPermintaanMarker,
    status: statusMarker,
    ringkas: (items) => ({
      jumlah: items.length,
      satuan: "permintaan",
      ringkas: [
        {
          label: "Open",
          nilai: items.filter((i) => i.status === "OPEN").length,
          satuan: "permintaan",
        },
        {
          label: "Proses",
          nilai: items.filter((i) => i.status === "PROSES").length,
          satuan: "permintaan",
        },
        {
          label: "Lewat deadline",
          nilai: items.filter((i) => i.sisaHari !== null && i.sisaHari < 0)
            .length,
          satuan: "permintaan",
        },
      ],
    }),
  },
  mapLewatLeadtime: {
    judul: "MAP lewat standar leadtime",
    rumus: `MAP Garmen (divisi 4) tahun berjalan yang aktif, belum close, sudah di-approve CMO, belum punya BAST MAP, dan umurnya dari tanggal MAP sudah lebih dari ${LEADTIME_MAP_HARI} hari.`,
    kolom: KOLOM_MAP,
    muat: muatMapLewatLeadtime,
    ringkas: (items) => ({
      jumlah: items.length,
      satuan: "MAP",
      ringkas: [
        {
          label: "Terlama lewat standar",
          nilai: maks(items.map((i) => i.lewat)),
          satuan: "hari",
        },
        {
          label: `Umur > ${BATAS_STATUS.mapLewatLeadtime.kritis - 1} hari`,
          nilai: items.filter(
            (i) => i.umur >= BATAS_STATUS.mapLewatLeadtime.kritis,
          ).length,
          satuan: "MAP",
        },
      ],
    }),
  },
};

// Tingkat urgensi per baris daftar (titik status di dialog). Memakai batas yang
// sama dengan status kartu, jadi warna baris dan warna kartu selalu searah.
const LEVEL_BARIS = {
  praOrderBelumKonfirmasi: (r) =>
    statusDariUmur(r.umur, BATAS_STATUS.praOrderBelumKonfirmasi),
  soBelumSpk: (r) => statusDariUmur(r.umur, BATAS_STATUS.soBelumSpk),
  kapasitasKomitmen: (r) => {
    if (r.persen === null) return null;
    if (r.persen > BATAS_KAPASITAS.kritis) return "kritis";
    if (r.persen > BATAS_KAPASITAS.perhatian) return "perhatian";
    return "baik";
  },
  planningVsActual: (r) => {
    if (r.persen === null) return null;
    if (r.persen < BATAS_PLANNING.kritis) return "kritis";
    if (r.persen < BATAS_PLANNING.perhatian) return "perhatian";
    return "baik";
  },
  permintaanMarkerBelumTerpenuhi: (r) => {
    if (r.sisaHari === null) return "baik";
    if (r.sisaHari < 0) return "kritis";
    if (r.sisaHari <= 1) return "perhatian";
    return "baik";
  },
  mapLewatLeadtime: (r) =>
    statusDariUmur(r.umur, BATAS_STATUS.mapLewatLeadtime),
};

const hitungSebaran = (items, levelBaris) => {
  const hasil = { kritis: 0, perhatian: 0, baik: 0 };
  if (!levelBaris) return hasil;
  for (const i of items) {
    const l = levelBaris(i);
    if (l && hasil[l] !== undefined) hasil[l] += 1;
  }
  return hasil;
};

const bangunKartu = async (kode, user) => {
  const def = KARTU[kode];
  const items = await def.muat(user);
  const batas = BATAS_STATUS[kode];
  const umurTertua = def.status ? null : maks(items.map((i) => i.umur));
  return {
    kode,
    judul: def.judul,
    rumus: def.rumus,
    batas,
    umurTertua,
    sebaran: hitungSebaran(items, LEVEL_BARIS[kode]),
    aturanStatus: ATURAN_STATUS[kode],
    status: def.status ? def.status(items) : statusDariUmur(umurTertua, batas),
    ...def.ringkas(items),
  };
};

// Ringkasan semua kartu. Satu kartu gagal tidak mengosongkan dashboard.
const getRingkasan = async (user) => {
  const kodeKartu = Object.keys(KARTU);
  const hasil = await Promise.allSettled(
    kodeKartu.map((kode) => bangunKartu(kode, user)),
  );
  const kartu = hasil.map((h, i) => {
    if (h.status === "fulfilled") return h.value;
    console.error(
      `[DIREKSI] kartu ${kodeKartu[i]} gagal: ${h.reason?.message}`,
    );
    return {
      kode: kodeKartu[i],
      judul: KARTU[kodeKartu[i]].judul,
      error: "Data kartu ini gagal dimuat.",
    };
  });
  return { diperbarui: new Date().toISOString(), kartu };
};

// Daftar rinci untuk dialog saat kartu diklik.
const getDaftar = async (kode, user) => {
  const def = KARTU[kode];
  if (!def) {
    const err = new Error("Kartu tidak dikenal.");
    err.statusCode = 404;
    throw err;
  }
  const baris = await def.muat(user);
  const levelBaris = LEVEL_BARIS[kode];
  return {
    kode,
    judul: def.judul,
    kolom: def.kolom,
    baris: levelBaris
      ? baris.map((b) => ({ ...b, level: levelBaris(b) }))
      : baris,
  };
};

module.exports = { getRingkasan, getDaftar };
