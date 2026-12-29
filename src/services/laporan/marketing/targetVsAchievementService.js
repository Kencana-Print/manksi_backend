const db = require("../../../config/database");

/**
 * ═══════════════════════════════════════════════════════════
 * MONITORING TARGET VS ACHIEVEMENT
 * Migrasi dari ufrmlapAchievement.pas (Delphi)
 *
 * ⚠️ Flag hak akses: TIDAK ADA satupun (zcus/zLihatHarga/zLihatBeli/
 * zLihatSup) yang dicek di source ini — modul murni data agregat
 * target/realisasi, tidak ada data customer. Tidak ada gating yang
 * perlu direplikasi.
 *
 * ⚠️ PENTING: Delphi loaddata() me-load SEMUA 4 tab sekaligus saat
 * tombol Tampil/Refresh diklik (bukan lazy per-tab). getBrowse() di
 * bawah mengikuti pola ini — mengembalikan ke-4 dataset bareng.
 *
 * ⚠️ Sales Performance & Proyeksi HANYA difilter tahun — TIDAK ikut
 * filter periode bulan (sesuai ssql3/ssql4 Delphi yang tidak pakai
 * klausa "bulan between").
 * ═══════════════════════════════════════════════════════════
 */

// ─────────────────────────────────────────────────────────
// TAB 1 — BY DIVISI
// Footer Ach% BUKAN rata-rata kolom ach, tapi dihitung ulang:
// SUM(realisasi)/SUM(target)*100 — replikasikan di frontend, jangan
// AVG(ach). (Lihat Items2GetText Delphi.)
// ─────────────────────────────────────────────────────────
const getByDivisi = async (tahun, bulanAwal, bulanAkhir) => {
  const bulanLabel = `${String(bulanAwal).padStart(2, "0")} s.d ${String(bulanAkhir).padStart(2, "0")}`;

  const sql = `
    SELECT
      tahun,
      ? AS Bulan,
      ket AS Divisi,
      SUM(IFNULL(rp_target, 0)) AS Target,
      SUM(IFNULL(rp_realisasi, 0)) AS Realisasi,
      SUM(IFNULL(rp_realisasi, 0)) / SUM(IFNULL(rp_target, 0)) * 100 AS Ach
    FROM v_ach_mkt
    WHERE tahun = ?
      AND bulan BETWEEN ? AND ?
      AND ket COLLATE utf8mb4_general_ci <> 'all'
    GROUP BY tahun, ket
  `;
  const [rows] = await db.query(sql, [
    bulanLabel,
    tahun,
    bulanAwal,
    bulanAkhir,
  ]);
  return rows;
};

// ─────────────────────────────────────────────────────────
// TAB 2 — BY SALES
// Union 3-bagian: per-sales (urut=1), sub-total per group_sales
// (urut=2, sal_nama="SUB TOTAL"), grand total (urut=3,
// group_sales="ZZZZ", sal_nama="GRAND TOTAL"). Diurutkan supaya
// grand total selalu di paling bawah (group_sales "ZZZZ" > semua
// kode group sales asli — replikasi persis trik Delphi).
// ─────────────────────────────────────────────────────────
const getBySales = async (tahun, bulanAwal, bulanAkhir) => {
  const sql = `
    SELECT * FROM (
      SELECT
        tahun,
        CONCAT(?, ' s.d ', ?) AS Bulan,
        group_sales COLLATE utf8mb4_general_ci AS GroupSales,
        CAST(sal_kode AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_general_ci AS SalKode,
        CAST(sal_nama AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_general_ci AS SalNama,
        SUM(target) AS Target,
        SUM(realisasi) AS Realisasi,
        ROUND(SUM(realisasi) / NULLIF(SUM(target), 0) * 100, 2) AS Ach,
        1 AS Urut
      FROM v_omsetbysales
      WHERE tahun = ? AND bulan BETWEEN ? AND ?
      GROUP BY tahun, group_sales, sal_kode, sal_nama

      UNION ALL

      SELECT
        tahun,
        CONCAT(?, ' s.d ', ?) AS Bulan,
        group_sales COLLATE utf8mb4_general_ci AS GroupSales,
        '' COLLATE utf8mb4_general_ci AS SalKode,
        CONCAT('SUB TOTAL ', group_sales) COLLATE utf8mb4_general_ci AS SalNama,
        SUM(target) AS Target,
        SUM(realisasi) AS Realisasi,
        ROUND(SUM(realisasi) / NULLIF(SUM(target), 0) * 100, 2) AS Ach,
        2 AS Urut
      FROM v_omsetbysales
      WHERE tahun = ? AND bulan BETWEEN ? AND ?
      GROUP BY tahun, group_sales

      UNION ALL

      SELECT
        tahun,
        CONCAT(?, ' s.d ', ?) AS Bulan,
        'ZZZZ' COLLATE utf8mb4_general_ci AS GroupSales,
        '' COLLATE utf8mb4_general_ci AS SalKode,
        'GRAND TOTAL' COLLATE utf8mb4_general_ci AS SalNama,
        SUM(target) AS Target,
        SUM(realisasi) AS Realisasi,
        ROUND(SUM(realisasi) / NULLIF(SUM(target), 0) * 100, 2) AS Ach,
        3 AS Urut
      FROM v_omsetbysales
      WHERE tahun = ? AND bulan BETWEEN ? AND ?
      GROUP BY tahun
    ) x
    ORDER BY GroupSales, Urut, SalKode
  `;
  const bAwal = String(bulanAwal).padStart(2, "0");
  const bAkhir = String(bulanAkhir).padStart(2, "0");
  const params = [
    bAwal,
    bAkhir,
    tahun,
    bulanAwal,
    bulanAkhir,
    bAwal,
    bAkhir,
    tahun,
    bulanAwal,
    bulanAkhir,
    bAwal,
    bAkhir,
    tahun,
    bulanAwal,
    bulanAkhir,
  ];
  const [rows] = await db.query(sql, params);
  return rows;
};

// Pengganti baris "MO ALL": satu baris per MO. Target MO hanya ada di level tim,
// jadi Target/Ach dikosongkan (target tim tetap terhitung di SUB TOTAL MO). Tidak bisa dari kpi.v_mkt_omset: view itu memberi
// angka tim yang sama ke setiap MO. Batas 2026-08-06 (SPK -> SO) mengikuti view.
const getRincianMo = async (tahun, bulanAwal, bulanAkhir) => {
  const periode = (kolom) =>
    `YEAR(${kolom}) = ? AND MONTH(${kolom}) BETWEEN ? AND ?`;
  const sql = `
    SELECT s.sal_kode AS SalKode, s.sal_nama AS SalNama, SUM(x.omset) AS Realisasi
    FROM (
      SELECT spk_sal_kode AS kode, IFNULL(spk_jumlah, 0) * IFNULL(spk_harga, 0) AS omset
      FROM tspk
      WHERE spk_aktif = 'Y' AND spk_divisi IN (1, 4, 5)
        AND spk_tanggal < '2026-08-06' AND ${periode("spk_tanggal")}
      UNION ALL
      SELECT so_sal_kode, IFNULL(so_jumlah, 0) * IFNULL(so_harga, 0)
      FROM tsalesorder
      WHERE so_aktif = 'Y' AND so_divisi IN (1, 4, 5)
        AND so_tanggal >= '2026-08-06' AND ${periode("so_tanggal")}
    ) x
    JOIN tsales s ON s.sal_kode = x.kode
    WHERE s.sal_jabatan IN ('MO', 'CMO')
    GROUP BY s.sal_kode, s.sal_nama
    HAVING SUM(x.omset) <> 0
    ORDER BY Realisasi DESC
  `;
  const p = [tahun, bulanAwal, bulanAkhir];
  const [rows] = await db.query(sql, [...p, ...p]);
  return rows;
};

// ─────────────────────────────────────────────────────────
// TAB 3 — SALES PERFORMANCE
// HANYA filter tahun (tidak ikut filter periode bulan). Styling
// baris di Delphi (QUARTER/GRAND TOTAL/negative value merah)
// direplikasi via metadata nama_bulan & nilai negatif — logic
// warna dipindah ke frontend, bukan di query.
// ─────────────────────────────────────────────────────────
const getSalesPerformance = async (tahun) => {
  const sql = `
    SELECT
      tahun, kuartal, bulan, nama_bulan,
      target, aktual, acv, ly,
      ROUND(aktual / ly * 100, 2) AS yoy,
      (aktual - ly) AS growth_rupiah,
      ROUND((aktual - ly) / ly * 100, 2) AS growth_persen,
      run_target, run_aktual, run_acv, run_ly,
      ROUND(run_aktual / run_ly * 100, 2) AS run_yoy,
      (run_aktual - run_ly) AS run_growth_rupiah,
      ROUND((run_aktual - run_ly) / run_ly * 100, 2) AS run_growth_persen,
      run_proyeksi,
      ROUND(aktual / run_proyeksi * 100, 2) AS persen_proyeksi
    FROM v_yoy
    WHERE tahun = ?
  `;
  const [rows] = await db.query(sql, [tahun]);
  return rows;
};

// ─────────────────────────────────────────────────────────
// TAB 4 — PROYEKSI
// Auto-generate 12 baris bulan (1-12) untuk tahun terpilih kalau
// belum ada di tproyeksi (replikasi INSERT IGNORE + WITH RECURSIVE
// Delphi). ⚠️ ASUMSI: tproyeksi punya UNIQUE KEY (py_tahun, py_bulan)
// supaya INSERT IGNORE tidak duplikat — perlu diverifikasi struktur
// tabelnya; kalau tidak ada unique key, INSERT IGNORE akan tetap
// insert baris duplikat setiap refresh.
// ─────────────────────────────────────────────────────────
const getProyeksi = async (tahun) => {
  const insertSql = `
    INSERT IGNORE INTO tproyeksi (py_tahun, py_bulan, py_sales)
    WITH RECURSIVE Bulan AS (
      SELECT 1 AS Bulan
      UNION ALL
      SELECT Bulan + 1 FROM Bulan WHERE Bulan < 12
    )
    SELECT ? AS Tahun, Bulan, 0 FROM Bulan
  `;
  await db.query(insertSql, [tahun]);

  const [rows] = await db.query(
    `SELECT * FROM tproyeksi WHERE py_tahun = ? ORDER BY py_bulan`,
    [tahun],
  );
  return rows;
};

// ─────────────────────────────────────────────────────────
// UPDATE PROYEKSI — inline edit per baris (replikasi
// cxGridDBBandedColumn18PropertiesEditValueChanged -> ApplyUpdates)
// ─────────────────────────────────────────────────────────
const updateProyeksi = async (tahun, bulan, pySales) => {
  if (!tahun || !bulan) throw new Error("Tahun dan bulan wajib diisi.");
  await db.query(
    `UPDATE tproyeksi SET py_sales = ? WHERE py_tahun = ? AND py_bulan = ?`,
    [Number(pySales) || 0, tahun, bulan],
  );
  return { tahun, bulan, py_sales: Number(pySales) || 0 };
};

// ─────────────────────────────────────────────────────────
// TAB 5 — NEW CUSTOMER: customer yang order pertamanya (seumur data) jatuh di
// periode filter, beserta semua ordernya di bulan pertama itu.
// SPK sampai 2026-08-05, lalu SO (batas yang sama dengan view omset).
// ─────────────────────────────────────────────────────────
const getNewCustomer = async (
  tahun,
  bulanAwal,
  bulanAkhir,
  canLihatCus = false,
) => {
  const order = `
    SELECT spk_cus_kode AS cus, spk_tanggal AS tgl, spk_nomor AS nomor, spk_nama AS nama,
      spk_sal_kode AS sales, user_create AS pembuat,
      IFNULL(spk_jumlah, 0) * IFNULL(spk_harga, 0) AS nominal
    FROM tspk
    WHERE spk_aktif = 'Y' AND spk_divisi IN (1, 4, 5) AND spk_tanggal < '2026-08-06'
    UNION ALL
    SELECT so_cus_kode, so_tanggal, so_nomor, so_nama, so_sal_kode, user_create,
      IFNULL(so_jumlah, 0) * IFNULL(so_harga, 0)
    FROM tsalesorder
    WHERE so_aktif = 'Y' AND so_divisi IN (1, 4, 5) AND so_tanggal >= '2026-08-06'
  `;
  const sql = `
    SELECT o.cus AS CusKode, c.cus_nama AS CusNama,
      DATE_FORMAT(o.tgl, '%Y-%m-%d') AS Tanggal, o.nomor AS Nomor, o.nama AS NamaSo,
      o.nominal AS Nominal,
      IFNULL(s.sal_nama, o.sales) AS Sales,
      IFNULL(u.user_nama, o.pembuat) AS Pembuat
    FROM (
      SELECT cus, MIN(tgl) AS pertama FROM (${order}) a
      WHERE IFNULL(cus, '') <> '' GROUP BY cus
      HAVING YEAR(pertama) = ? AND MONTH(pertama) BETWEEN ? AND ?
    ) f
    JOIN (${order}) o ON o.cus = f.cus
      AND o.tgl < LAST_DAY(f.pertama) + INTERVAL 1 DAY
    LEFT JOIN tcustomer c ON c.cus_kode = o.cus
    LEFT JOIN tsales s ON s.sal_kode = o.sales
    LEFT JOIN tuser u ON u.user_kode = o.pembuat
    ORDER BY o.tgl, o.nomor
  `;
  const [rows] = await db.query(sql, [tahun, bulanAwal, bulanAkhir]);

  const perCustomer = new Map();
  for (const { CusKode, CusNama, ...so } of rows) {
    let c = perCustomer.get(CusKode);
    if (!c) {
      // baris pertama = order pertama (sudah urut tanggal, nomor)
      c = {
        CusKode,
        CusNama: canLihatCus ? CusNama || CusKode : "",
        ...so,
        JmlSo: 0,
        TotalBulan: 0,
        Detail: [],
      };
      perCustomer.set(CusKode, c);
    }
    c.JmlSo += 1;
    c.TotalBulan += Number(so.Nominal) || 0;
    c.Detail.push(so);
  }
  return [...perCustomer.values()];
};

// ─────────────────────────────────────────────────────────
// GABUNGAN — sesuai perilaku btnTampilClick Delphi: load ke-4
// dataset sekaligus dalam satu request.
// ─────────────────────────────────────────────────────────
const getBrowse = async (tahun, bulanAwal, bulanAkhir, canLihatCus = false) => {
  const [byDivisi, bySales, salesPerformance, proyeksi, newCustomer] = await Promise.all([
    getByDivisi(tahun, bulanAwal, bulanAkhir),
    getBySales(tahun, bulanAwal, bulanAkhir),
    getSalesPerformance(tahun),
    getProyeksi(tahun),
    getNewCustomer(tahun, bulanAwal, bulanAkhir, canLihatCus),
  ]);
  // Hanya untuk halaman laporan; getBySales tetap memakai "MO ALL" (dipakai dashboard).
  const iMo = bySales.findIndex((r) => r.SalKode === "MO" && r.Urut == 1);
  if (iMo >= 0) {
    const { tahun: thn, Bulan, GroupSales } = bySales[iMo];
    const rincian = await getRincianMo(tahun, bulanAwal, bulanAkhir);
    if (rincian.length) bySales.splice(
      iMo,
      1,
      ...rincian.map((r) => ({
        ...r,
        tahun: thn,
        Bulan,
        GroupSales,
        Target: null,
        Ach: null,
        Urut: 1,
      })),
    );
  }
  return { byDivisi, bySales, salesPerformance, proyeksi, newCustomer };
};

module.exports = {
  getBrowse,
  getByDivisi,
  getBySales,
  getSalesPerformance,
  getProyeksi,
  updateProyeksi,
};
