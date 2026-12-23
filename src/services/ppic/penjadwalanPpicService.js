const db = require("../../config/database");
const { getStatusBahanByRef } = require("./statusBahanMkbHelper");

// ── Komitmen Kirim Kaosan (P04, divisi 3) ──
const KAOSAN_CAB = "P04";
const KAOSAN_DIVISI = 3;
const KAOSAN_MULAI = "2026-12-07"; // Senin pertama header Kaosan; sebelum ini = "SO Lama"
const KAOSAN_LAMA_DARI = "2025-01-01"; // batas bawah dateline SO/SPK lama
const KAOSAN_GUDANG_STBJ = "WH003";
const sqlCmoApproved = (alias, prefix) =>
  `(NULLIF(TRIM(${alias}.${prefix}_cmo), '') IS NOT NULL)`;

const isHeaderKaosan = (cab, divisi) =>
  cab === KAOSAN_CAB && Number(divisi) === KAOSAN_DIVISI;

const hariIniJakarta = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });

const geserHari = (ymd, n) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const selisihHari = (a, b) =>
  Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000,
  );

// Sabtu penutup minggu (Senin-Sabtu) dari tanggal tersebut
const sabtuMinggu = (ymd) => {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay(); // 0 = Minggu
  return geserHari(ymd, dow === 0 ? -1 : 6 - dow);
};

// Geser tanggal YYYY-MM-DD sebanyak n bulan kalender (clamp ke akhir bulan)
const geserBulan = (ymd, n) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const maxHari = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, maxHari)).padStart(2, "0")}`;
};

const isSpkLama2025 = (r) =>
  r.Sumber === "SPK" && String(r.Tanggal || "").startsWith("2025-");

// Poin 5 & Poin 7: bypass langsung ke KONSELING tanpa menunggu planning/reschedule
const isBypassKonseling = (r, hari) => {
  if (isSpkLama2025(r) && r.SisaKurang >= 50) return "SPK_2025_GE_50";
  const tglSpk = r.TglSpk || (r.Sumber === "SPK" ? r.Tanggal : null);
  if (
    tglSpk &&
    String(tglSpk).startsWith("2026-") &&
    tglSpk < geserBulan(hari, -6)
  ) {
    return "SPK_2026_OVER_6M";
  }
  return null;
};

// Status diturunkan dari tanggal + Qty Jadi, tidak disimpan.
// Lewat TglPlanning tanpa reschedule TETAP di PERLU_RESCHEDULE.
const tentukanStatusKaosan = (r, hari) => {
  if (r.Closed || r.QtyJadi >= r.QtyPesan) return "SELESAI";
  if (isBypassKonseling(r, hari)) return "KONSELING";
  if (r.Lama) return "SO_LAMA";
  if (!r.TglPlanning) return "BELUM_PLANNING";
  if (r.TglReschedule) return r.TglReschedule < hari ? "KONSELING" : "BERJALAN";
  return r.TglPlanning >= hari ? "BERJALAN" : "PERLU_RESCHEDULE";
};

// Kolom khusus tab DC: Pareto 5 besar (30 hari, semua cabang) + Stok Riil DC.
// Dipanggil hanya untuk baris yang dikembalikan ke frontend.
const tambahkanKolomDc = async (rows, hari) => {
  const kunci = (kode, ukuran) =>
    `${String(kode).trim()}|${String(ukuran || "")
      .trim()
      .toUpperCase()}`;

  // Item (kode + ukuran) milik tiap baris: SO dari tsalesorder_kaosan, SPK lama dari tspk_dc
  const item = {}; // nomor -> { kunci: { kode, ukuran, qtyOrder } }
  const tambah = (nomor, kode, ukuran, qty) => {
    if (!kode) return;
    const k = kunci(kode, ukuran);
    const per = (item[nomor] = item[nomor] || {});
    per[k] = per[k] || {
      kode: String(kode).trim(),
      ukuran: String(ukuran || "").trim(),
      qtyOrder: 0,
    };
    per[k].qtyOrder += Number(qty) || 0;
  };
  const soNomor = rows.filter((r) => r.Sumber === "SO").map((r) => r.Nomor);
  const spkNomor = rows.filter((r) => r.Sumber === "SPK").map((r) => r.Nomor);
  if (soNomor.length) {
    const [a] = await db.query(
      `SELECT sok_so_nomor AS nomor, sok_kode AS kode, sok_ukuran AS ukuran, sok_qtyorder AS qty
       FROM tsalesorder_kaosan WHERE sok_so_nomor IN (?)`,
      [soNomor],
    );
    a.forEach((x) => tambah(x.nomor, x.kode, x.ukuran, x.qty));
  }
  if (spkNomor.length) {
    const [b] = await db.query(
      `SELECT spkd_nomor AS nomor, spkd_kode AS kode, spkd_ukuran AS ukuran, spkd_qtyorder AS qty
       FROM tspk_dc WHERE spkd_nomor IN (?)`,
      [spkNomor],
    );
    b.forEach((x) => tambah(x.nomor, x.kode, x.ukuran, x.qty));
  }

  // Pareto: 5 kode barang terlaris 30 hari terakhir, semua cabang retail
  const [paretoRows] = await db.query(
    `SELECT a.brg_kode AS kode,
            MAX(TRIM(CONCAT(a.brg_jeniskaos, " ", a.brg_tipe, " ", a.brg_lengan, " ",
                            a.brg_jeniskain, " ", a.brg_warna))) AS nama,
            SUM(d.invd_jumlah) AS qty
     FROM retail.tinv_hdr h
     INNER JOIN retail.tinv_dtl d ON d.invd_inv_nomor = h.inv_nomor
     INNER JOIN retail.tbarangdc a ON a.brg_kode = d.invd_kode
     WHERE h.inv_sts_pro = 0 AND h.inv_tanggal BETWEEN ? AND ?
       AND a.brg_logstok = 'Y' AND a.brg_kode <> '2500053'
     GROUP BY a.brg_kode
     ORDER BY qty DESC, a.brg_kode ASC
     LIMIT 5`,
    [geserHari(hari, -30), hari],
  );
  const pareto = paretoRows.map((p) => ({
    kode: p.kode,
    nama: p.nama || "",
    qty: Number(p.qty) || 0,
  }));
  const top5 = new Set(pareto.map((p) => p.kode));

  // Stok KDC (mst_aktif = 'Y') dikurangi packing list beredar (belum jadi Surat Jalan)
  const kodeSemua = [
    ...new Set(
      Object.values(item).flatMap((per) =>
        Object.values(per).map((i) => i.kode),
      ),
    ),
  ];
  const stok = {};
  const beredar = {};
  if (kodeSemua.length) {
    const [st] = await db.query(
      `SELECT mst_brg_kode AS kode, mst_ukuran AS ukuran,
              SUM(mst_stok_in - mst_stok_out) AS qty
       FROM retail.tmasterstok
       WHERE mst_cab = 'KDC' AND mst_aktif = 'Y' AND mst_brg_kode IN (?)
       GROUP BY mst_brg_kode, mst_ukuran`,
      [kodeSemua],
    );
    st.forEach((x) => (stok[kunci(x.kode, x.ukuran)] = Number(x.qty) || 0));

    const [pl] = await db.query(
      `SELECT d.pld_kode AS kode, d.pld_ukuran AS ukuran, SUM(d.pld_jumlah) AS qty
       FROM retail.tpacking_list_dtl d
       INNER JOIN retail.tpacking_list_hdr h ON h.pl_nomor = d.pld_nomor
       WHERE h.pl_status = 'O' AND IFNULL(h.pl_sj_nomor, '') = ''
         AND d.pld_kode IN (?)
       GROUP BY d.pld_kode, d.pld_ukuran`,
      [kodeSemua],
    );
    pl.forEach((x) => (beredar[kunci(x.kode, x.ukuran)] = Number(x.qty) || 0));
  }

  // Warna dan bahan kain dari master barang DC
  const info = {};
  if (kodeSemua.length) {
    const [br] = await db.query(
      `SELECT brg_kode AS kode, brg_warna AS warna, brg_jeniskain AS bahan
       FROM retail.tbarangdc WHERE brg_kode IN (?)`,
      [kodeSemua],
    );
    br.forEach((x) => (info[String(x.kode).trim()] = x));
  }

  for (const r of rows) {
    const daftar = Object.entries(item[r.Nomor] || {}).map(([k, i]) => {
      const s = stok[k] || 0;
      const b = beredar[k] || 0;
      return {
        ...i,
        warna: info[i.kode]?.warna || "",
        bahan: info[i.kode]?.bahan || "",
        stok: s,
        beredar: b,
        riil: Math.max(s - b, 0),
        pareto: top5.has(i.kode),
      };
    });
    r.ItemDc = daftar;
    r.StokRiilDc = daftar.reduce((t, i) => t + i.riil, 0);
    r.Pareto = daftar.some((i) => i.pareto);
  }
  return pareto;
};

// Kapasitas minggu Kaosan (master kapasitas divisi 3) dan beban gabungan
// Retail + DC. Beban = rencana x SMV Kaosan: baris aktif yang sudah punya
// tanggal planning + baris yang di-reschedule keluar (snapshot kes_rencana,
// beku). Baris tanpa SMV tidak dihitung (dilaporkan di tanpaSmvPcs).
// Gagal tidak boleh menggagalkan browse.
const hitungKapasitasKaosan = async (periode) => {
  const hasil = {};
  if (!periode.length) return hasil;
  try {
    // require di dalam fungsi untuk menghindari circular import antar service
    const {
      getPencariKapasitas,
    } = require("../master/kapasitasMingguanService");
    const cari = await getPencariKapasitas(KAOSAN_DIVISI);

    const [smvRows] = await db.query(
      `SELECT smv_jo_kode AS jo, smv_menit AS menit
       FROM tsmv_jenisorder
       WHERE smv_cab = ? AND smv_divisi = ?`,
      [KAOSAN_CAB, KAOSAN_DIVISI],
    );
    const smv = {};
    for (const r of smvRows) {
      smv[String(r.jo).toUpperCase()] =
        r.menit === null ? null : Number(r.menit);
    }

    const nomorList = periode.map((p) => p.nomor);
    const [aktif] = await db.query(
      `SELECT d.pjwd_pjw_nomor AS nomor,
              UPPER(COALESCE(so.so_jo_kode, spkl.spk_jo_kode)) AS jo,
              SUM(d.pjwd_rencana) AS rencana
       FROM tpenjadwalan_ppic_dtl d
       LEFT JOIN tsalesorder so ON so.so_nomor = d.pjwd_so_nomor
       LEFT JOIN tspk spkl
         ON so.so_nomor IS NULL
         AND spkl.spk_nomor = CONVERT(d.pjwd_so_nomor USING latin1)
       WHERE d.pjwd_pjw_nomor IN (?)
         AND d.pjwd_tipe <> 'MAP' AND d.pjwd_so_nomor IS NOT NULL
         AND COALESCE(d.pjwd_tgl_planning, d.pjwd_tgl_kesepakatan) IS NOT NULL
         AND (
           (so.so_nomor IS NOT NULL AND ${sqlCmoApproved("so", "so")})
           OR (so.so_nomor IS NULL AND spkl.spk_nomor IS NOT NULL AND ${sqlCmoApproved("spkl", "spk")})
         )
       GROUP BY d.pjwd_pjw_nomor, jo`,
      [nomorList],
    );
    const [keluar] = await db.query(
      `SELECT l.kes_header_asal AS nomor,
              UPPER(COALESCE(so.so_jo_kode, spkl.spk_jo_kode)) AS jo,
              SUM(COALESCE(l.kes_rencana, 0)) AS rencana
       FROM tpenjadwalan_ppic_kes_log l
       INNER JOIN (
         SELECT MAX(l2.kes_id) AS max_id
         FROM tpenjadwalan_ppic_kes_log l2
         WHERE l2.kes_jenis IN ('RESCHEDULE', 'UBAH_RESCHEDULE')
           AND l2.kes_header_asal IS NOT NULL
           AND l2.kes_header_tujuan IS NOT NULL
           AND l2.kes_header_asal <> l2.kes_header_tujuan
         GROUP BY l2.kes_header_asal, l2.kes_so_nomor
       ) latest ON latest.max_id = l.kes_id
       INNER JOIN tpenjadwalan_ppic_dtl d ON d.pjwd_id = l.kes_pjwd_id
       LEFT JOIN tsalesorder so ON so.so_nomor = d.pjwd_so_nomor
       LEFT JOIN tspk spkl
         ON so.so_nomor IS NULL
         AND spkl.spk_nomor = CONVERT(d.pjwd_so_nomor USING latin1)
       WHERE l.kes_header_asal IN (?)
         AND l.kes_header_asal <> d.pjwd_pjw_nomor
         AND d.pjwd_tipe <> 'MAP' AND d.pjwd_so_nomor IS NOT NULL
         AND (
           (so.so_nomor IS NOT NULL AND ${sqlCmoApproved("so", "so")})
           OR (so.so_nomor IS NULL AND spkl.spk_nomor IS NOT NULL AND ${sqlCmoApproved("spkl", "spk")})
         )
       GROUP BY l.kes_header_asal, jo`,
      [nomorList],
    );

    const beban = {};
    for (const n of nomorList) beban[n] = { menit: 0, tanpaSmv: 0 };
    for (const r of [...aktif, ...keluar]) {
      if (!beban[r.nomor]) continue;
      const pcs = Number(r.rencana) || 0;
      const menit = r.jo ? smv[r.jo] : null;
      if (menit === null || menit === undefined) beban[r.nomor].tanpaSmv += pcs;
      else beban[r.nomor].menit += pcs * menit;
    }

    for (const p of periode) {
      const k = cari(p.tgl1);
      const kapasitas = k ? Number(k.KapasitasMenit) : 0;
      const b = beban[p.nomor];
      // SMV kosong semua -> persen tidak bermakna (bukan 0%)
      const adaSmv = b.menit > 0 || b.tanpaSmv === 0;
      hasil[p.nomor] = {
        kapasitasMenit: kapasitas > 0 ? kapasitas : null,
        bebanMenit: Math.round(b.menit * 100) / 100,
        persen:
          kapasitas > 0 && adaSmv
            ? Math.round((b.menit / kapasitas) * 1000) / 10
            : null,
        tanpaSmvPcs: b.tanpaSmv,
      };
    }
  } catch (e) {
    console.error("Kapasitas Komitmen Kirim Kaosan gagal:", e.message);
  }
  return hasil;
};

const getKaosanBrowse = async ({
  tab = "DC",
  sub = "SEMUA",
  startDate = null,
  endDate = null,
  page = null,
  limit = null,
} = {}) => {
  const tabUp = String(tab).toUpperCase();
  if (!["RETAIL", "DC"].includes(tabUp)) throw new Error("Tab tidak dikenal.");
  const isRetail = tabUp === "RETAIL" ? 1 : 0;
  const hari = hariIniJakarta();

  // 1) Baris yang sudah ada di header mingguan Kaosan
  const [inHdr] = await db.query(
    `SELECT d.pjwd_id AS PjwdId, h.pjw_nomor AS PjwNomor,
            DATE_FORMAT(h.pjw_tgl1, '%Y-%m-%d') AS PjwTgl1,
            DATE_FORMAT(h.pjw_tgl2, '%Y-%m-%d') AS PjwTgl2,
            d.pjwd_so_nomor AS Nomor,
            IF(so.so_nomor IS NOT NULL, 'SO', 'SPK') AS Sumber,
            COALESCE(so.so_nama, spkl.spk_nama, '') AS Nama,
            DATE_FORMAT(COALESCE(so.so_tanggal, spkl.spk_tanggal), '%Y-%m-%d') AS Tanggal,
            DATE_FORMAT(COALESCE(so.so_dateline, spkl.spk_dateline), '%Y-%m-%d') AS Dateline,
            DATE_FORMAT(COALESCE(spkso.spk_tanggal, spkl.spk_tanggal), '%Y-%m-%d') AS TglSpk,
            COALESCE(so.so_jumlah, spkl.spk_jumlah, 0) AS QtyPesan,
            COALESCE(spkso.spk_nomor, spkl.spk_nomor) AS SpkRef,
            IFNULL(so.so_close, 0) AS SoClose,
            IFNULL(COALESCE(spkso.spk_close, spkl.spk_close), 0) AS SpkClose,
            NULLIF(DATE_FORMAT(COALESCE(spkso.spk_tanggal_closed, spkl.spk_tanggal_closed), '%Y-%m-%d'), '0000-00-00') AS TglClosedSpk,
            d.pjwd_rencana AS Rencana,
            IFNULL(d.pjwd_qty_jadi_awal, 0) AS QtyJadiAwal,
            DATE_FORMAT(COALESCE(d.pjwd_tgl_planning, d.pjwd_tgl_kesepakatan), '%Y-%m-%d') AS TglPlanning,
            DATE_FORMAT(d.pjwd_tgl_reschedule, '%Y-%m-%d') AS TglReschedule,
            NULLIF(LEFT(TRIM(COALESCE(so.so_invdc, spkl.spk_invdc)), 3), '') AS AsalStoreKode,
            g.gdg_nama AS AsalStoreNama
     FROM tpenjadwalan_ppic_dtl d
     INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
     LEFT JOIN tsalesorder so ON so.so_nomor = d.pjwd_so_nomor
     LEFT JOIN tspk spkso
       ON so.so_nomor IS NOT NULL
       AND spkso.spk_so_ref = CONVERT(d.pjwd_so_nomor USING latin1)
     LEFT JOIN tspk spkl
       ON so.so_nomor IS NULL
       AND spkl.spk_nomor = CONVERT(d.pjwd_so_nomor USING latin1)
     LEFT JOIN retail.tgudang g
       ON g.gdg_kode = NULLIF(LEFT(TRIM(COALESCE(so.so_invdc, spkl.spk_invdc)), 3), '')
     WHERE h.pjw_cab = ? AND h.pjw_divisi = ?
       AND d.pjwd_tipe <> 'MAP' AND d.pjwd_so_nomor IS NOT NULL
       AND (IF(IFNULL(COALESCE(so.so_invdc, spkl.spk_invdc), '') <> '', 1, 0)) = ?
      AND (
         (so.so_nomor IS NOT NULL AND ${sqlCmoApproved("so", "so")})
         OR (so.so_nomor IS NULL AND spkl.spk_nomor IS NOT NULL AND ${sqlCmoApproved("spkl", "spk")})
       )`,
    [KAOSAN_CAB, KAOSAN_DIVISI, isRetail],
  );

  const filterClosedPeriode = Boolean(startDate && endDate);

  // 1b) Baris riwayat yang di-reschedule keluar dari periode asal
  const [reschKeluar] = await db.query(
    `SELECT d.pjwd_id AS PjwdId,
          l.kes_header_asal AS PjwNomor,
          DATE_FORMAT(ha.pjw_tgl1, '%Y-%m-%d') AS PjwTgl1,
          DATE_FORMAT(ha.pjw_tgl2, '%Y-%m-%d') AS PjwTgl2,
          l.kes_header_tujuan AS HeaderTujuan,
          DATE_FORMAT(ht.pjw_tgl1, '%Y-%m-%d') AS PjwTgl1Tujuan,
          DATE_FORMAT(ht.pjw_tgl2, '%Y-%m-%d') AS PjwTgl2Tujuan,
          l.kes_alasan AS AlasanReschedule,
          d.pjwd_so_nomor AS Nomor,
          IF(so.so_nomor IS NOT NULL, 'SO', 'SPK') AS Sumber,
          COALESCE(so.so_nama, spkl.spk_nama, '') AS Nama,
          DATE_FORMAT(COALESCE(so.so_tanggal, spkl.spk_tanggal), '%Y-%m-%d') AS Tanggal,
          DATE_FORMAT(COALESCE(so.so_dateline, spkl.spk_dateline), '%Y-%m-%d') AS Dateline,
          DATE_FORMAT(COALESCE(spkso.spk_tanggal, spkl.spk_tanggal), '%Y-%m-%d') AS TglSpk,
          COALESCE(so.so_jumlah, spkl.spk_jumlah, 0) AS QtyPesan,
          COALESCE(spkso.spk_nomor, spkl.spk_nomor) AS SpkRef,
          0 AS SoClose,
          0 AS SpkClose,
          NULL AS TglClosedSpk,
          COALESCE(l.kes_rencana, 0) AS Rencana,
          COALESCE(l.kes_qty_jadi_awal, 0) AS QtyJadiAwal,
          COALESCE(l.kes_qty_jadi, 0) AS QtyJadiSnapshot,
          DATE_FORMAT(l.kes_tgl_planning, '%Y-%m-%d') AS TglPlanning,
          DATE_FORMAT(l.kes_tgl_baru, '%Y-%m-%d') AS TglReschedule,
          NULLIF(LEFT(TRIM(COALESCE(so.so_invdc, spkl.spk_invdc)), 3), '') AS AsalStoreKode,
          g.gdg_nama AS AsalStoreNama
   FROM tpenjadwalan_ppic_kes_log l
   INNER JOIN (
     SELECT MAX(l2.kes_id) AS max_id
     FROM tpenjadwalan_ppic_kes_log l2
     WHERE l2.kes_jenis IN ('RESCHEDULE', 'UBAH_RESCHEDULE')
       AND l2.kes_header_asal IS NOT NULL
       AND l2.kes_header_tujuan IS NOT NULL
       AND l2.kes_header_asal <> l2.kes_header_tujuan
     GROUP BY l2.kes_header_asal, l2.kes_so_nomor
   ) latest ON latest.max_id = l.kes_id
   INNER JOIN tpenjadwalan_ppic_dtl d ON d.pjwd_id = l.kes_pjwd_id
   INNER JOIN tpenjadwalan_ppic_hdr ha ON ha.pjw_nomor = l.kes_header_asal
   LEFT JOIN tpenjadwalan_ppic_hdr ht ON ht.pjw_nomor = l.kes_header_tujuan
   LEFT JOIN tsalesorder so ON so.so_nomor = d.pjwd_so_nomor
   LEFT JOIN tspk spkso
     ON so.so_nomor IS NOT NULL
     AND spkso.spk_so_ref = CONVERT(d.pjwd_so_nomor USING latin1)
   LEFT JOIN tspk spkl
     ON so.so_nomor IS NULL
     AND spkl.spk_nomor = CONVERT(d.pjwd_so_nomor USING latin1)
   LEFT JOIN retail.tgudang g
     ON g.gdg_kode = NULLIF(LEFT(TRIM(COALESCE(so.so_invdc, spkl.spk_invdc)), 3), '')
   WHERE ha.pjw_cab = ? AND ha.pjw_divisi = ?
     AND l.kes_header_asal <> d.pjwd_pjw_nomor
     AND d.pjwd_tipe <> 'MAP' AND d.pjwd_so_nomor IS NOT NULL
     AND (IF(IFNULL(COALESCE(so.so_invdc, spkl.spk_invdc), '') <> '', 1, 0)) = ?
     AND (
       (so.so_nomor IS NOT NULL AND ${sqlCmoApproved("so", "so")})
       OR (so.so_nomor IS NULL AND spkl.spk_nomor IS NOT NULL AND ${sqlCmoApproved("spkl", "spk")})
     )`,
    [KAOSAN_CAB, KAOSAN_DIVISI, isRetail],
  );

  // 2) SO lama
  const [soLama] = await db.query(
    `SELECT so.so_nomor AS Nomor, 'SO' AS Sumber, so.so_nama AS Nama,
            DATE_FORMAT(so.so_tanggal, '%Y-%m-%d') AS Tanggal,
            DATE_FORMAT(so.so_dateline, '%Y-%m-%d') AS Dateline,
            DATE_FORMAT(spk.spk_tanggal, '%Y-%m-%d') AS TglSpk,
            so.so_jumlah AS QtyPesan, spk.spk_nomor AS SpkRef,
            IFNULL(so.so_close, 0) AS SoClose,
            IFNULL(spk.spk_close, 0) AS SpkClose,
            NULLIF(DATE_FORMAT(spk.spk_tanggal_closed, '%Y-%m-%d'), '0000-00-00') AS TglClosedSpk,
            NULLIF(LEFT(TRIM(so.so_invdc), 3), '') AS AsalStoreKode,
              g.gdg_nama AS AsalStoreNama
     FROM tsalesorder so
     LEFT JOIN tspk spk ON spk.spk_so_ref = CONVERT(so.so_nomor USING latin1)
     LEFT JOIN retail.tgudang g
         ON g.gdg_kode = NULLIF(LEFT(TRIM(so.so_invdc), 3), '')
     WHERE so.so_cab = ? AND so.so_divisi = ? AND so.so_aktif = 'Y'
       AND so.so_dateline >= ? AND so.so_dateline < ?
       AND (IF(IFNULL(so.so_invdc, '') <> '', 1, 0)) = ?
       AND (
         (IFNULL(so.so_close, 0) = 0
           AND IFNULL(spk.spk_close, 0) = 0
           AND (spk.spk_tanggal_closed IS NULL OR spk.spk_tanggal_closed = '0000-00-00'))
         ${
           filterClosedPeriode
             ? `OR (COALESCE(NULLIF(spk.spk_tanggal_closed, '0000-00-00'), so.so_dateline) BETWEEN ? AND ?)`
             : ""
         }
       )
       AND ${sqlCmoApproved("so", "so")}
       AND NOT EXISTS (
         SELECT 1 FROM tpenjadwalan_ppic_dtl x WHERE x.pjwd_so_nomor = so.so_nomor)`,
    [
      KAOSAN_CAB,
      KAOSAN_DIVISI,
      KAOSAN_LAMA_DARI,
      KAOSAN_MULAI,
      isRetail,
      ...(filterClosedPeriode ? [startDate, endDate] : []),
    ],
  );

  // 3) SPK lama (tanpa SO, tanpa prefix "SPK-")
  const [spkLama] = await db.query(
    `SELECT p.spk_nomor AS Nomor, 'SPK' AS Sumber, p.spk_nama AS Nama,
            DATE_FORMAT(p.spk_tanggal, '%Y-%m-%d') AS Tanggal,
            DATE_FORMAT(p.spk_dateline, '%Y-%m-%d') AS Dateline,
            DATE_FORMAT(p.spk_tanggal, '%Y-%m-%d') AS TglSpk,
            p.spk_jumlah AS QtyPesan, p.spk_nomor AS SpkRef,
            0 AS SoClose,
            IFNULL(p.spk_close, 0) AS SpkClose,
            NULLIF(DATE_FORMAT(p.spk_tanggal_closed, '%Y-%m-%d'), '0000-00-00') AS TglClosedSpk,
            NULLIF(LEFT(TRIM(p.spk_invdc), 3), '') AS AsalStoreKode,
              g.gdg_nama AS AsalStoreNama
     FROM tspk p
     LEFT JOIN retail.tgudang g
         ON g.gdg_kode = NULLIF(LEFT(TRIM(p.spk_invdc), 3), '')
     WHERE LEFT(p.spk_nomor, 4) <> 'SPK-'
       AND EXISTS (SELECT 1 FROM tspk_dc c WHERE c.spkd_nomor = p.spk_nomor)
       AND p.spk_dateline >= ? AND p.spk_dateline < ?
       AND (IF(IFNULL(p.spk_invdc, '') <> '', 1, 0)) = ?
       AND (
         (IFNULL(p.spk_close, 0) = 0
           AND (p.spk_tanggal_closed IS NULL OR p.spk_tanggal_closed = '0000-00-00'))
         ${
           filterClosedPeriode
             ? `OR (COALESCE(NULLIF(p.spk_tanggal_closed, '0000-00-00'), p.spk_dateline) BETWEEN ? AND ?)`
             : ""
         }
       )
       AND ${sqlCmoApproved("p", "spk")}
       AND NOT EXISTS (
         SELECT 1 FROM tpenjadwalan_ppic_dtl x
         WHERE x.pjwd_so_nomor = CONVERT(p.spk_nomor USING utf8mb4))`,
    [
      KAOSAN_LAMA_DARI,
      KAOSAN_MULAI,
      isRetail,
      ...(filterClosedPeriode ? [startDate, endDate] : []),
    ],
  );

  // Satu SO satu SPK; buang duplikat bila ada SPK ganda pada satu baris detail
  const unik = new Map();
  for (const r of inHdr) if (!unik.has(r.PjwdId)) unik.set(r.PjwdId, r);

  const unikResch = new Map();
  for (const r of reschKeluar) {
    const key = `${r.PjwdId}|${r.PjwNomor}`;
    if (!unikResch.has(key)) unikResch.set(key, r);
  }

  const rows = [
    ...[...unik.values()].map((r) => ({
      ...r,
      Lama: false,
      IsRescheduleKeluar: false,
      RowKey: `${r.PjwdId}|${r.PjwNomor}`,
    })),
    ...[...unikResch.values()].map((r) => ({
      ...r,
      Lama: false,
      IsRescheduleKeluar: true,
      RowKey: `RS|${r.PjwdId}|${r.PjwNomor}`,
    })),
    ...soLama.map((r) => ({
      ...r,
      Lama: true,
      IsRescheduleKeluar: false,
      RowKey: `LAMA|${r.Nomor}`,
    })),
    ...spkLama.map((r) => ({
      ...r,
      Lama: true,
      IsRescheduleKeluar: false,
      RowKey: `LAMA|${r.Nomor}`,
    })),
  ];

  // 4) Qty Jadi: kumulatif STBJ gudang WH003 per SPK
  const refs = [
    ...new Set(
      rows
        .filter((r) => !r.IsRescheduleKeluar && r.SpkRef)
        .map((r) => r.SpkRef),
    ),
  ];
  const stbj = {};
  if (refs.length) {
    const [stbjRows] = await db.query(
      `SELECT td.stbjd_spk_nomor AS ref, SUM(td.stbjd_jumlah) AS jadi,
              DATE_FORMAT(MAX(th.stbj_tanggal), '%Y-%m-%d') AS tglTerakhir
       FROM tstbj_dtl td
       INNER JOIN tstbj_hdr th ON th.stbj_nomor = td.stbjd_stbj_nomor
       WHERE th.stbj_gdg_kode = ? AND td.stbjd_spk_nomor IN (?)
       GROUP BY td.stbjd_spk_nomor`,
      [KAOSAN_GUDANG_STBJ, refs],
    );
    stbjRows.forEach((r) => (stbj[r.ref] = r));
  }

  // 5) Snapshot konseling (bila sudah ada) + jumlah catatan (ikut ambil r.Lama untuk bypass poin 5 & 7)
  const nomorSemua = [
    ...new Set(rows.filter((r) => !r.IsRescheduleKeluar).map((r) => r.Nomor)),
  ];
  const konseling = {};
  if (nomorSemua.length) {
    const [kRows] = await db.query(
      `SELECT k.pkn_so_nomor AS nomor,
              DATE_FORMAT(k.pkn_tgl_masuk, '%Y-%m-%d') AS tglMasuk,
              k.pkn_qty_jadi AS qtyJadi, k.pkn_umur_so_hari AS umurSo,
              k.pkn_status AS status,
              DATE_FORMAT(k.pkn_tgl_close, '%Y-%m-%d') AS tglClose,
              (SELECT COUNT(*) FROM tpenjadwalan_ppic_konseling_cat c
               WHERE c.pkc_pkn_id = k.pkn_id) AS jmlCatatan
       FROM tpenjadwalan_ppic_konseling k
       WHERE k.pkn_so_nomor IN (?)`,
      [nomorSemua],
    );
    kRows.forEach((r) => (konseling[r.nomor] = r));
  }

  // 6) Hitung kolom turunan
  for (const r of rows) {
    const j = stbj[r.SpkRef];
    r.QtyPesan = Number(r.QtyPesan) || 0;
    r.QtyJadi = r.IsRescheduleKeluar
      ? Number(r.QtyJadiSnapshot) || 0
      : Number(j?.jadi) || 0;
    r.SisaKurang = Math.max(r.QtyPesan - r.QtyJadi, 0);
    r.Rencana = Number(r.Rencana) || 0;
    r.QtyJadiAwal = Number(r.QtyJadiAwal) || 0;
    r.QtySelesaiMinggu =
      !r.Lama && r.Rencana > 0
        ? Math.min(r.Rencana, Math.max(r.QtyJadi - r.QtyJadiAwal, 0))
        : 0;
    r.PersenCapaian =
      !r.Lama && r.Rencana > 0
        ? Math.round((r.QtySelesaiMinggu / r.Rencana) * 1000) / 10
        : 0;
    r.Closed = r.IsRescheduleKeluar
      ? false
      : Number(r.SoClose) === 1 || Number(r.SpkClose) === 1 || !!r.TglClosedSpk;
    r.StatusProgres =
      r.QtyJadi <= 0
        ? "BELUM_MULAI"
        : r.QtyJadi >= r.QtyPesan
          ? "SELESAI"
          : "SEBAGIAN";
    delete r.SoClose;
    delete r.SpkClose;
    delete r.QtyJadiSnapshot;

    if (r.IsRescheduleKeluar) {
      r.AlasanKonseling = null;
      r.BisaAjukanClose = false;
      r.Status = "DI_RESCHEDULE";
      r.AdaKonseling = false;
      continue;
    }

    const alasanBypass =
      !r.Closed && r.QtyJadi < r.QtyPesan ? isBypassKonseling(r, hari) : null;
    r.AlasanKonseling = alasanBypass;
    r.BisaAjukanClose =
      isSpkLama2025(r) &&
      !r.Closed &&
      r.QtyJadi < r.QtyPesan &&
      r.SisaKurang < 50;

    r.Status = tentukanStatusKaosan(r, hari);
    if (r.Status === "KONSELING" && !r.AlasanKonseling && r.TglReschedule) {
      r.AlasanKonseling = "RESCHEDULE_LEWAT";
    }

    const k = konseling[r.Nomor];
    r.AdaKonseling = !!k;
    if (r.Status === "KONSELING" || k) {
      const masuk =
        k?.tglMasuk ||
        (r.TglReschedule && r.TglReschedule < hari && !alasanBypass
          ? geserHari(r.TglReschedule, 1)
          : hari);
      const akhir =
        k?.tglClose || (r.Status === "SELESAI" ? j?.tglTerakhir || hari : hari);
      r.Konseling = {
        TglMasuk: masuk,
        QtyJadiMasuk: k ? Number(k.qtyJadi) : r.QtyJadi,
        UmurSoMasuk: k
          ? Number(k.umurSo)
          : r.Tanggal
            ? Math.max(selisihHari(r.Tanggal, masuk), 0)
            : 0,
        UmurKonseling: Math.max(selisihHari(masuk, akhir), 0),
        Status:
          k?.status === "CLOSE"
            ? "CLOSE"
            : r.Status === "SELESAI"
              ? "SELESAI"
              : "OPEN",
        TglClose: k?.tglClose || null,
        JumlahCatatan: Number(k?.jmlCatatan) || 0,
        Snapshot: !!k,
      };
    }
  }

  // 7) Keanggotaan sub-tab
  const dalamPeriode = (r) =>
    (!startDate || r.PjwTgl1 >= startDate) &&
    (!endDate || r.PjwTgl1 <= endDate);
  const dalamPeriodeSelesai = (r) => {
    const tgl = r.Lama ? r.TglClosedSpk || r.Dateline : r.PjwTgl1;
    return (!startDate || tgl >= startDate) && (!endDate || tgl <= endDate);
  };
  const anggota = {
    SEMUA: (r) => !r.Lama && dalamPeriode(r),
    BELUM_PLANNING: (r) =>
      !r.Lama && r.Status === "BELUM_PLANNING" && dalamPeriode(r),
    PERLU_RESCHEDULE: (r) =>
      !r.Lama && r.Status === "PERLU_RESCHEDULE" && dalamPeriode(r),
    MONITORING_KONSELING: (r) => r.Status === "KONSELING" || r.AdaKonseling,
    MONITORING_PLANNING: (r) =>
      !r.Lama &&
      dalamPeriode(r) &&
      (r.Status === "BERJALAN" ||
        r.Status === "PERLU_RESCHEDULE" ||
        (r.Status === "SELESAI" && !!r.TglPlanning) ||
        r.Status === "DI_RESCHEDULE"),
    SELESAI: (r) => r.Status === "SELESAI" && dalamPeriodeSelesai(r),
    SO_LAMA: (r) => r.Lama && r.Status === "SO_LAMA" && !r.Closed,
  };
  if (!anggota[sub]) throw new Error("Sub-tab tidak dikenal.");

  const counts = {};
  for (const [k, fn] of Object.entries(anggota))
    counts[k] = rows.filter(fn).length;

  const urut = (a, b) =>
    String(a.PjwTgl1 || a.Dateline).localeCompare(
      String(b.PjwTgl1 || b.Dateline),
    ) ||
    String(a.Tanggal).localeCompare(String(b.Tanggal)) ||
    String(a.Nomor).localeCompare(String(b.Nomor));

  const hasilSemua = rows.filter(anggota[sub]).sort(urut);

  let hasil = hasilSemua;
  let groups = [];
  let totalGroups = 0;

  if (sub === "MONITORING_PLANNING") {
    // Total target & capaian per minggu dihitung dari semua baris planned di header tsb
    // (termasuk yang sudah selesai/close) agar % minggu tidak turun saat SO rampung.
    const rekapMinggu = new Map();
    for (const r of rows) {
      if (
        r.Lama ||
        !r.PjwNomor ||
        (!r.TglPlanning && r.Status !== "DI_RESCHEDULE")
      )
        continue;
      const g = rekapMinggu.get(r.PjwNomor) || {
        totalRencana: 0,
        totalSelesaiMinggu: 0,
        totalQtyJadiAwal: 0,
      };
      g.totalRencana += r.Rencana;
      g.totalSelesaiMinggu += r.QtySelesaiMinggu;
      g.totalQtyJadiAwal += r.QtyJadiAwal;
      rekapMinggu.set(r.PjwNomor, g);
    }

    const mapGroup = new Map();
    for (const r of hasilSemua) {
      if (!mapGroup.has(r.PjwNomor)) {
        const rekap = rekapMinggu.get(r.PjwNomor) || {
          totalRencana: 0,
          totalSelesaiMinggu: 0,
          totalQtyJadiAwal: 0,
        };
        mapGroup.set(r.PjwNomor, {
          PjwNomor: r.PjwNomor,
          PjwTgl1: r.PjwTgl1,
          PjwTgl2: r.PjwTgl2,
          JumlahItem: 0,
          JumlahBerjalan: 0,
          JumlahPerluReschedule: 0,
          JumlahSelesai: 0,
          JumlahDiReschedule: 0,
          TotalPesan: 0,
          TotalRencana: rekap.totalRencana,
          TotalQtyJadiAwal: rekap.totalQtyJadiAwal,
          TotalSelesaiMinggu: rekap.totalSelesaiMinggu,
          TotalQtyJadi: 0,
          TotalSisa: 0,
          PersenCapaian:
            rekap.totalRencana > 0
              ? Math.round(
                  (rekap.totalSelesaiMinggu / rekap.totalRencana) * 1000,
                ) / 10
              : 0,
          Items: [],
        });
      }
      const g = mapGroup.get(r.PjwNomor);
      g.JumlahItem += 1;
      if (r.Status === "BERJALAN") g.JumlahBerjalan += 1;
      if (r.Status === "PERLU_RESCHEDULE") g.JumlahPerluReschedule += 1;
      if (r.Status === "SELESAI") g.JumlahSelesai += 1;
      if (r.Status === "DI_RESCHEDULE") g.JumlahDiReschedule += 1;
      g.TotalPesan += r.QtyPesan;
      g.TotalQtyJadi += r.QtyJadi;
      g.TotalSisa += r.SisaKurang;
      g.Items.push(r);
    }

    const semuaGroup = [...mapGroup.values()];
    totalGroups = semuaGroup.length;
    const p = Number(page);
    const l = Number(limit);
    groups = p > 0 && l > 0 ? semuaGroup.slice((p - 1) * l, p * l) : semuaGroup;
    hasil = groups.flatMap((g) => g.Items);

    // Kapasitas per minggu (gabungan Retail + DC); hanya grup yang dikembalikan
    const kap = await hitungKapasitasKaosan(
      groups.map((g) => ({ nomor: g.PjwNomor, tgl1: g.PjwTgl1 })),
    );
    for (const g of groups) {
      const k = kap[g.PjwNomor];
      g.KapasitasMenit = k?.kapasitasMenit ?? null;
      g.BebanMenit = k?.bebanMenit ?? null;
      g.KapasitasPersen = k?.persen ?? null;
      g.KapasitasTanpaSmv = k?.tanpaSmvPcs ?? 0;
    }
  }

  // Status Bahan (Realisasi > Permintaan > MKB), sama dengan Komitmen Kirim
  // Garmen. Hanya baris yang dikembalikan; baris DI_RESCHEDULE (snapshot
  // beku) dikosongkan. Gagal tidak boleh menggagalkan browse.
  try {
    const refs = [
      ...new Set(
        hasil
          .filter((r) => !r.IsRescheduleKeluar && r.Nomor)
          .map((r) => r.Nomor),
      ),
    ];
    const sb = await getStatusBahanByRef(refs);
    for (const r of hasil) {
      const x = r.IsRescheduleKeluar ? null : sb[r.Nomor];
      r.StatusBahan = x?.StatusBahan || "";
      r.EstimasiKedatangan = x?.EstimasiKedatangan || "";
    }
  } catch (e) {
    console.error("Status Bahan Komitmen Kirim Kaosan gagal:", e.message);
  }

  const pareto = isRetail ? [] : await tambahkanKolomDc(hasil, hari);

  return {
    Hari: hari,
    Counts: counts,
    Pareto: pareto,
    Rows: hasil,
    ...(sub === "MONITORING_PLANNING"
      ? { Groups: groups, TotalGroups: totalGroups }
      : {}),
  };
};

// Baris tab MAP/Sampel yang MAP-nya sudah jadi SO (atau yang sudah punya
// nomor SO) dihapus dari Komitmen Kirim, bukan di-upgrade jadi baris SO.
// Hanya periode Open: periode Close dibiarkan supaya Pencapaian yang sudah
// dilaporkan tidak bergeser. Best-effort, tidak boleh menggagalkan pemanggil.
const purgeMapJadiSo = async (pjwNomor = null) => {
  try {
    const params = [];
    let sql = `DELETE d FROM tpenjadwalan_ppic_dtl d
       INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
       WHERE d.pjwd_tipe = 'MAP' AND h.pjw_close = 'N'
         AND (d.pjwd_so_nomor IS NOT NULL
              OR (d.pjwd_map_nomor IS NOT NULL AND EXISTS (
                    SELECT 1 FROM tsalesorder s
                    WHERE s.so_memo = d.pjwd_map_nomor AND s.so_aktif = 'Y')))`;
    if (pjwNomor) {
      sql += ` AND d.pjwd_pjw_nomor = ?`;
      params.push(pjwNomor);
    }
    await db.query(sql, params);
  } catch (e) {
    console.error("Gagal membersihkan baris MAP yang sudah jadi SO:", e);
  }
};

// Baris tab SO yang asalnya MAP dan MAP-nya sudah jadi SO: Rencana masih qty MAP.
// Sekali saja, saat berubah jadi SO: nomor SO ditulis ke pjwd_so_nomor (sekaligus
// penanda "sudah di-rebase" supaya tidak terulang) dan Rencana diganti Kurang SO.
// Baris yang sudah punya pecahan Kesepakatan atau Realisasi manual dilewati agar
// kerja PPIC tidak hilang.
// Bila SO tersebut sudah punya baris sendiri di periode ini (UNIQUE uq_pjwd_so),
// baris MAP-nya dihapus (digabung ke baris SO yang sudah ada), supaya SO yang sama
// tidak tampil dua kali dan Realisasi/Kesepakatannya tidak terhitung dobel.
const rebaseRencanaMapJadiSo = async (pjwNomor) => {
  try {
    const [rows] = await db.query(
      `SELECT d.pjwd_id, s.so_nomor,
              GREATEST(s.so_jumlah - IFNULL(s.so_jumlah_kirim, 0), 0) AS kurang,
              d.pjwd_qty_kesepakatan, d.pjwd_tgl_kesepakatan,
              d.pjwd_ket_rencana, d.pjwd_ket_kesepakatan,
              d.pjwd_status_permintaan, d.pjwd_realisasi_manual
       FROM tpenjadwalan_ppic_dtl d
       INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
       INNER JOIN tsalesorder s
         ON s.so_memo = d.pjwd_map_nomor AND s.so_aktif = 'Y'
         AND s.so_nomor = (
           SELECT MIN(x.so_nomor) FROM tsalesorder x
           WHERE x.so_memo = d.pjwd_map_nomor AND x.so_aktif = 'Y')
       WHERE d.pjwd_pjw_nomor = ? AND h.pjw_close = 'N'
         AND d.pjwd_tipe <> 'MAP'
         AND d.pjwd_so_nomor IS NULL AND d.pjwd_map_nomor IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM tpenjadwalan_ppic_kesepakatan k
           WHERE k.pjwk_pjwd_id = d.pjwd_id)`,
      [pjwNomor],
    );

    for (const r of rows) {
      const [[ada]] = await db.query(
        `SELECT pjwd_id, pjwd_qty_kesepakatan, pjwd_status_permintaan,
                (SELECT COUNT(*) FROM tpenjadwalan_ppic_kesepakatan k
                  WHERE k.pjwk_pjwd_id = pjwd_id) AS n_kes
         FROM tpenjadwalan_ppic_dtl
         WHERE pjwd_pjw_nomor = ? AND pjwd_so_nomor = ?
         LIMIT 1`,
        [pjwNomor, r.so_nomor],
      );

      if (!ada) {
        await db.query(
          `UPDATE tpenjadwalan_ppic_dtl
           SET pjwd_so_nomor = ?, pjwd_rencana = ?,
               pjwd_status_permintaan =
                 IF(pjwd_status_permintaan = 'NECESSARY', 'NECESSARY', 'CLOSE')
           WHERE pjwd_id = ?`,
          [r.so_nomor, Number(r.kurang) || 0, r.pjwd_id],
        );
        continue;
      }

      // SO sudah punya baris: gabung, jangan hapus kalau ada Realisasi manual
      if (Number(r.pjwd_realisasi_manual) > 0) continue;

      // Pindahkan Kesepakatan baris MAP bila baris SO belum punya dan tanpa pecahan
      if (
        r.pjwd_qty_kesepakatan != null &&
        ada.pjwd_qty_kesepakatan == null &&
        Number(ada.n_kes) === 0
      ) {
        await db.query(
          `UPDATE tpenjadwalan_ppic_dtl
           SET pjwd_qty_kesepakatan = ?, pjwd_tgl_kesepakatan = ?
           WHERE pjwd_id = ?`,
          [r.pjwd_qty_kesepakatan, r.pjwd_tgl_kesepakatan, ada.pjwd_id],
        );
      }
      // Status NECESSARY tidak boleh hilang
      if (r.pjwd_status_permintaan === "NECESSARY") {
        await db.query(
          `UPDATE tpenjadwalan_ppic_dtl
           SET pjwd_status_permintaan = 'NECESSARY' WHERE pjwd_id = ?`,
          [ada.pjwd_id],
        );
      }
      // Catatan di baris MAP dipindah ke baris SO bila catatan baris SO kosong
      if (r.pjwd_ket_rencana || r.pjwd_ket_kesepakatan) {
        await db.query(
          `UPDATE tpenjadwalan_ppic_dtl
           SET pjwd_ket_rencana =
                 IF(IFNULL(pjwd_ket_rencana, '') = '', ?, pjwd_ket_rencana),
               pjwd_ket_kesepakatan =
                 IF(IFNULL(pjwd_ket_kesepakatan, '') = '', ?, pjwd_ket_kesepakatan)
           WHERE pjwd_id = ?`,
          [r.pjwd_ket_rencana || "", r.pjwd_ket_kesepakatan || "", ada.pjwd_id],
        );
      }
      await db.query(`DELETE FROM tpenjadwalan_ppic_dtl WHERE pjwd_id = ?`, [
        r.pjwd_id,
      ]);
    }
  } catch (e) {
    console.error("Gagal rebase Rencana baris MAP yang sudah jadi SO:", e);
  }
};

// ── Browse header (list periode) ──
const getBrowse = async (startDate, endDate, cabang = "", divisi = "") => {
  await purgeMapJadiSo();
  let query = `SELECT
       h.pjw_nomor AS Nomor,
       DATE_FORMAT(h.pjw_tgl1, '%Y-%m-%d') AS TglAwal,
       DATE_FORMAT(h.pjw_tgl2, '%Y-%m-%d') AS TglAkhir,
       h.pjw_cab AS Cabang,
       h.pjw_divisi AS Divisi,
       h.pjw_close AS Close,
       h.pjw_keterangan AS Keterangan,
       SUM(CASE WHEN d.pjwd_id IS NOT NULL AND d.pjwd_tipe <> 'MAP' THEN 1 ELSE 0 END) AS JumlahSO,
       SUM(CASE WHEN d.pjwd_id IS NOT NULL AND d.pjwd_tipe = 'MAP' THEN 1 ELSE 0 END) AS JumlahMap
     FROM tpenjadwalan_ppic_hdr h
     LEFT JOIN tpenjadwalan_ppic_dtl d ON d.pjwd_pjw_nomor = h.pjw_nomor
     WHERE h.pjw_tgl1 BETWEEN ? AND ?`;
  const params = [startDate, endDate];

  if (cabang) {
    query += ` AND h.pjw_cab = ?`;
    params.push(cabang);
  }
  if (divisi !== "" && divisi != null) {
    query += ` AND h.pjw_divisi = ?`;
    params.push(divisi);
  }

  query += ` GROUP BY h.pjw_nomor, h.pjw_tgl1, h.pjw_tgl2, h.pjw_cab, h.pjw_divisi, h.pjw_close, h.pjw_keterangan
     ORDER BY h.pjw_tgl1 ASC, h.pjw_cab ASC, h.pjw_nomor ASC`;

  const [rows] = await db.query(query, params);

  // require di dalam fungsi untuk menghindari circular import antar service
  const { getKapasitasBrowse } = require("./penjadwalanPpicFormService");
  // Kaosan tidak memakai kapasitas
  const kap = await getKapasitasBrowse(
    rows.filter((r) => !isHeaderKaosan(r.Cabang, r.Divisi)),
  );
  return rows.map((r) => ({
    ...r,
    KapasitasMenit: kap[r.Nomor]?.kapasitasMenit ?? null,
    TotalMenitOrder: kap[r.Nomor]?.bebanMenit ?? null,
    KapasitasPersen: kap[r.Nomor]?.persen ?? null,
    KapasitasTanpaSmv: kap[r.Nomor]?.tanpaSmvPcs ?? 0,
  }));
};

// ── Detail (dipakai expand di Browse — read only, gabung data live SO) ──
const getDetail = async (nomor) => {
  const [[hdr]] = await db.query(
    `SELECT DATE_FORMAT(pjw_tgl1,'%Y-%m-%d') AS t1,
            DATE_FORMAT(pjw_tgl2,'%Y-%m-%d') AS t2, pjw_cab, pjw_divisi
     FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor = ?`,
    [nomor],
  );
  if (!hdr) return [];

  await purgeMapJadiSo(nomor);
  await rebaseRencanaMapJadiSo(nomor);

  const [rows] = await db.query(
    `SELECT
       d.pjwd_id AS PjwdId,
       d.pjwd_tipe AS PjwdTipe,
       COALESCE(d.pjwd_so_nomor, sm.so_nomor) AS Nomor,
       COALESCE(so.so_spk_ref, d.pjwd_so_nomor, sm.so_nomor) AS EffRef,
       d.pjwd_pro_nomor AS NomorPraOrder,
       IF(sm.so_nomor IS NOT NULL, NULL, d.pjwd_map_nomor) AS NomorMap,
       IF(d.pjwd_so_nomor IS NOT NULL, NULL, d.pjwd_mh_nomor) AS NomorMh,
       IF(d.pjwd_so_nomor IS NOT NULL, NULL, d.pjwd_pen_nomor) AS NomorPen,
       IF(d.pjwd_so_nomor IS NOT NULL, NULL, d.pjwd_pen_id) AS PenId,
       CASE
         WHEN d.pjwd_so_nomor IS NOT NULL THEN 'SO'
         WHEN sm.so_nomor IS NOT NULL THEN 'SO'
         WHEN d.pjwd_map_nomor IS NOT NULL THEN 'MAP'
         WHEN d.pjwd_mh_nomor IS NOT NULL THEN 'PERMINTAAN HARGA'
         WHEN d.pjwd_pen_nomor IS NOT NULL THEN 'PENAWARAN'
         WHEN d.pjwd_pro_nomor IS NOT NULL THEN 'PRA ORDER'
         ELSE 'MANUAL'
       END AS Sumber,
       COALESCE(so.so_nama, sp.spk_nama, mp.mspk_nama, mh.mh_nama,
                pend.pend_nama_barang, pro.pro_nama_pekerjaan, d.pjwd_nama_manual) AS Nama,
       COALESCE(DATE_FORMAT(COALESCE(so.so_tanggal, sp.spk_tanggal),'%Y-%m-%d'),
                DATE_FORMAT(mp.mspk_tanggal,'%Y-%m-%d'),
                DATE_FORMAT(pro.pro_tanggal,'%Y-%m-%d')) AS Tanggal,
       COALESCE(so.so_panjang, sp.spk_panjang, mp.mspk_panjang, mh.mh_panjang,
                pend.pend_panjang, d.pjwd_panjang_manual, 0) AS Panjang,
       COALESCE(so.so_lebar, sp.spk_lebar, mp.mspk_lebar, mh.mh_lebar,
                pend.pend_lebar, d.pjwd_lebar_manual, 0) AS Lebar,
       CASE
         WHEN d.pjwd_tipe = 'MAP' THEN IFNULL(d.pjwd_pesan_manual, 0)
         ELSE COALESCE(so.so_jumlah, sp.spk_jumlah, pro.pro_qty_rencana, d.pjwd_pesan_manual, 0)
       END AS Pesan,
       CASE
         WHEN d.pjwd_tipe = 'MAP' AND d.pjwd_map_nomor IS NOT NULL THEN IFNULL((
           SELECT SUM(sm1.sjd_jumlah) FROM tsj_dtl_memo sm1
           WHERE sm1.sjd_mspk_nomor = CONVERT(d.pjwd_map_nomor USING latin1)
         ), 0)
         WHEN d.pjwd_tipe = 'MAP' THEN IFNULL(d.pjwd_kirim_manual, 0)
         ELSE IFNULL(COALESCE(so.so_jumlah_kirim, sp.spk_jumlah_kirim), 0)
       END AS Kirim,
       CASE
         WHEN d.pjwd_tipe = 'MAP' AND d.pjwd_map_nomor IS NOT NULL THEN GREATEST(
           IFNULL(d.pjwd_pesan_manual, 0) - IFNULL((
             SELECT SUM(sm2.sjd_jumlah) FROM tsj_dtl_memo sm2
             WHERE sm2.sjd_mspk_nomor = CONVERT(d.pjwd_map_nomor USING latin1)
           ), 0), 0)
         WHEN d.pjwd_tipe = 'MAP' THEN GREATEST(IFNULL(d.pjwd_pesan_manual,0) - IFNULL(d.pjwd_kirim_manual,0), 0)
         ELSE COALESCE(
           COALESCE(so.so_jumlah, sp.spk_jumlah)
             - IFNULL(COALESCE(so.so_jumlah_kirim, sp.spk_jumlah_kirim), 0),
           pro.pro_qty_rencana,
           (IFNULL(d.pjwd_pesan_manual,0) - IFNULL(d.pjwd_kirim_manual,0)))
       END AS Kurang,
       d.pjwd_rencana AS Rencana,
       d.pjwd_ket_rencana AS KetRencana,
       -- Realisasi: cabang MAP & manual tetap di SQL; sisanya NULL, diisi dari agregat di JS
       CASE
         WHEN d.pjwd_tipe = 'MAP' AND d.pjwd_map_nomor IS NOT NULL THEN IFNULL((
           SELECT mb.mspk_jumlah_jadi FROM tmemospk mb
           WHERE mb.mspk_nomor = CONVERT(d.pjwd_map_nomor USING latin1)
             AND EXISTS (
               SELECT 1 FROM tkesesuaianmap kb
               WHERE kb.mspk_nomor = mb.mspk_nomor
                 AND (kb.date_create IS NULL
                      OR kb.date_create < DATE_ADD(h.pjw_tgl2, INTERVAL 1 DAY)))
         ), 0)
         WHEN COALESCE(d.pjwd_so_nomor, sm.so_nomor) IS NULL
           AND d.pjwd_map_nomor IS NULL AND d.pjwd_pro_nomor IS NULL
         THEN IFNULL(d.pjwd_realisasi_manual, 0)
         ELSE NULL
       END AS Realisasi,
       DATE_FORMAT(d.pjwd_tgl_permintaan_kirim, '%Y-%m-%d') AS PermintaanKirim,
       d.pjwd_status_permintaan AS StatusPermintaan,
       DATE_FORMAT(d.pjwd_tgl_kesepakatan, '%Y-%m-%d') AS Kesepakatan,
       d.pjwd_qty_kesepakatan AS QtyKesepakatan,
       d.pjwd_ket_kesepakatan AS KetKesepakatan,
       COALESCE(so.so_jo_kode, sp.spk_jo_kode, mp.MSpk_jo_kode) AS JenisOrder,
       pro.pro_status_ppic AS StatusPpicPraOrder
     FROM tpenjadwalan_ppic_dtl d
     INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
     LEFT JOIN tsalesorder sm
       ON sm.so_memo = d.pjwd_map_nomor
       AND sm.so_aktif = 'Y'
       AND d.pjwd_so_nomor IS NULL
       AND sm.so_nomor = (
         SELECT MIN(x.so_nomor) FROM tsalesorder x
         WHERE x.so_memo = d.pjwd_map_nomor AND x.so_aktif = 'Y')
     LEFT JOIN tsalesorder so
       ON so.so_nomor = COALESCE(d.pjwd_so_nomor, sm.so_nomor)
     LEFT JOIN tspk sp
       ON sp.spk_nomor = CONVERT(COALESCE(d.pjwd_so_nomor, sm.so_nomor) USING latin1)
       AND sp.spk_is_so = 0
       AND so.so_nomor IS NULL
     LEFT JOIN tmemospk mp
       ON mp.mspk_nomor = CONVERT(d.pjwd_map_nomor USING latin1)
       AND sm.so_nomor IS NULL
     LEFT JOIN tpraorder_hdr pro ON pro.pro_nomor = d.pjwd_pro_nomor
     LEFT JOIN tmintaharga mh
       ON mh.mh_nomor = CONVERT(d.pjwd_mh_nomor USING latin1)
     LEFT JOIN tpenawaran_dtl pend
       ON pend.pend_pen_nomor = CONVERT(d.pjwd_pen_nomor USING latin1)
       AND pend.pend_id = d.pjwd_pen_id
     WHERE d.pjwd_pjw_nomor = ?
     ORDER BY Tanggal ASC`,
    [nomor],
  );

  // ── Realisasi SO/SPK: 2 query agregat, terbatas pada nomor yang tampil ──
  // Lalu = STBJ sebelum tgl awal periode yang belum terkirim, dihitung
  //        per tgl awal periode (STBJ sebelum - SJ sebelum).
  // Ini  = STBJ di dalam periode (tidak dikurangi kirim).
  const refs = [
    ...new Set(
      rows.filter((r) => r.Realisasi === null && r.EffRef).map((r) => r.EffRef),
    ),
  ];
  const stbj = {};
  const sj = {};
  if (refs.length) {
    const [stbjRows] = await db.query(
      `SELECT td.stbjd_spk_nomor AS ref,
              SUM(IF(th.stbj_tanggal < ?, td.stbjd_jumlah, 0)) AS beforeQty,
              SUM(IF(th.stbj_tanggal >= ?
                     AND th.stbj_tanggal < DATE_ADD(?, INTERVAL 1 DAY),
                     td.stbjd_jumlah, 0)) AS inRange
       FROM tstbj_dtl td
       INNER JOIN tstbj_hdr th ON th.stbj_nomor = td.stbjd_stbj_nomor
       WHERE td.stbjd_spk_nomor IN (?)
       GROUP BY td.stbjd_spk_nomor`,
      [hdr.t1, hdr.t1, hdr.t2, refs],
    );
    stbjRows.forEach((r) => (stbj[r.ref] = r));

    const [sjRows] = await db.query(
      `SELECT sd.sjd_spk_nomor AS ref,
              SUM(IF(sh.sj_tanggal BETWEEN ? AND ?, sd.sjd_jumlah, 0)) AS inRange,
              SUM(IF(sh.sj_tanggal < ?, sd.sjd_jumlah, 0)) AS beforeQty
       FROM tsj_dtl sd
       INNER JOIN tsj_hdr sh ON sh.sj_nomor = sd.sjd_sj_nomor
       WHERE sd.sjd_spk_nomor IN (?) AND sh.sj_approve <> 2
       GROUP BY sd.sjd_spk_nomor`,
      [hdr.t1, hdr.t2, hdr.t1, refs],
    );
    sjRows.forEach((r) => (sj[r.ref] = r));
  }

  // P02 (spanduk) dan P05 (MMT) tidak memakai STBJ: realisasi = SJ periode
  const isP02 = ["P02", "P05"].includes(hdr.pjw_cab);
  for (const r of rows) {
    if (r.Realisasi === null) {
      const s = stbj[r.EffRef];
      const j = sj[r.EffRef];
      if (isP02) {
        r.RealisasiLalu = 0;
        r.RealisasiIni = Number(j?.inRange) || 0;
      } else {
        const stbjLalu = Number(s?.beforeQty) || 0;
        const terkirimSebelum = Number(j?.beforeQty) || 0;
        r.RealisasiLalu = Math.max(stbjLalu - terkirimSebelum, 0);
        r.RealisasiIni = Number(s?.inRange) || 0;
      }
    } else {
      // MAP & baris manual: nilai lama masuk kolom minggu ini
      r.RealisasiLalu = 0;
      r.RealisasiIni = Number(r.Realisasi) || 0;
    }
    // Realisasi tetap ada = RealisasiIni supaya frontend lama tidak pecah.
    r.Realisasi = r.RealisasiIni;
    r.SpkRef = r.EffRef || null;
    delete r.EffRef;
  }

  const breakdown = await getKesepakatanBreakdown(rows.map((r) => r.PjwdId));
  for (const r of rows) r.KesepakatanBd = breakdown[r.PjwdId] || [];

  // Status Bahan: hanya workshop Garmen (P01/P04), bukan header Kaosan.
  // Baris tanpa SO/MAP (Pra Order, Permintaan Harga, Penawaran, Manual) kosong.
  if (
    ["P01", "P04"].includes(hdr.pjw_cab) &&
    !isHeaderKaosan(hdr.pjw_cab, hdr.pjw_divisi)
  ) {
    try {
      const sb = await getStatusBahanByRef(
        rows.map((r) => r.Nomor || r.NomorMap),
      );
      for (const r of rows) {
        const x = sb[r.Nomor || r.NomorMap];
        r.StatusBahan = x?.StatusBahan || "";
        r.EstimasiKedatangan = x?.EstimasiKedatangan || "";
      }
    } catch (e) {
      console.error(`Status Bahan Komitmen Kirim ${nomor} gagal:`, e.message);
    }
  }

  return rows;
};

const toggleClose = async (nomor, isClose) => {
  const [rows] = await db.query(
    `SELECT pjw_close, pjw_cab, pjw_divisi FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor = ?`,
    [nomor],
  );
  if (!rows.length) throw new Error("Data tidak ditemukan.");
  if (isHeaderKaosan(rows[0].pjw_cab, rows[0].pjw_divisi))
    throw new Error(
      "Periode Komitmen Kirim Kaosan tidak dapat di-Close atau di-Open.",
    );
  if (isClose && rows[0].pjw_close === "Y")
    throw new Error("Periode ini sudah Close.");
  if (!isClose && rows[0].pjw_close === "N")
    throw new Error("Periode ini sudah Open.");

  // Bersihkan dulu selagi periode masih Open, supaya kondisi saat Close
  // sudah tanpa baris MAP yang jadi SO.
  if (isClose) await purgeMapJadiSo(nomor);

  await db.query(
    `UPDATE tpenjadwalan_ppic_hdr SET pjw_close = ? WHERE pjw_nomor = ?`,
    [isClose ? "Y" : "N", nomor],
  );
};

const deleteData = async (nomor) => {
  const [[hdr]] = await db.query(
    `SELECT pjw_cab, pjw_divisi FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor = ?`,
    [nomor],
  );
  if (hdr && isHeaderKaosan(hdr.pjw_cab, hdr.pjw_divisi))
    throw new Error("Periode Komitmen Kirim Kaosan tidak dapat dihapus.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `DELETE FROM tpenjadwalan_ppic_dtl WHERE pjwd_pjw_nomor = ?`,
      [nomor],
    );
    await conn.query(`DELETE FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor = ?`, [
      nomor,
    ]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

const getPencapaian = async (nomor) => {
  const detailRows = await getDetail(nomor);

  const soRows = detailRows.filter((d) => d.PjwdTipe !== "MAP");
  const mapRows = detailRows.filter((d) => d.PjwdTipe === "MAP");

  const sumRencana = (rows) =>
    rows.reduce((s, d) => s + (Number(d.Rencana) || 0), 0);
  const sumRealisasi = (rows) =>
    rows.reduce((s, d) => s + (Number(d.RealisasiIni) || 0), 0);

  const [rows] = await db.query(
    `SELECT pjwp_id AS Id, pjwp_tipe AS Tipe, pjwp_kategori AS Kategori,
            pjwp_keterangan AS Keterangan, pjwp_pcs AS Pcs, pjwp_group AS Group_
     FROM tpenjadwalan_ppic_pencapaian
     WHERE pjwp_pjw_nomor = ?
     ORDER BY pjwp_tipe, pjwp_urutan ASC, pjwp_id ASC`,
    [nomor],
  );

  const soPencapaian = rows.filter((r) => r.Group_ !== "MAP");
  const mapPencapaian = rows.filter((r) => r.Group_ === "MAP");

  return {
    So: {
      Rencana: sumRencana(soRows),
      Realisasi: sumRealisasi(soRows),
      TidakTercapai: soPencapaian.filter((r) => r.Tipe === "KURANG"),
      Tambahan: soPencapaian.filter((r) => r.Tipe === "TAMBAHAN"),
    },
    Map: {
      Rencana: sumRencana(mapRows),
      Realisasi: sumRealisasi(mapRows),
      TidakTercapai: mapPencapaian.filter((r) => r.Tipe === "KURANG"),
      Tambahan: mapPencapaian.filter((r) => r.Tipe === "TAMBAHAN"),
    },
  };
};

// Replace-all — paling simpel untuk list yang bisa ditambah/hapus bebas dari UI
const savePencapaian = async (
  nomor,
  tidakTercapai = [],
  tambahan = [],
  group = null,
) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `DELETE FROM tpenjadwalan_ppic_pencapaian WHERE pjwp_pjw_nomor = ? AND ${
        group ? "pjwp_group = ?" : "pjwp_group IS NULL"
      }`,
      group ? [nomor, group] : [nomor],
    );

    const allRows = [
      ...tidakTercapai.map((r, i) => ({ ...r, tipe: "KURANG", urutan: i })),
      ...tambahan.map((r, i) => ({ ...r, tipe: "TAMBAHAN", urutan: i })),
    ];

    for (const r of allRows) {
      await conn.query(
        `INSERT INTO tpenjadwalan_ppic_pencapaian
           (pjwp_pjw_nomor, pjwp_tipe, pjwp_group, pjwp_kategori, pjwp_keterangan, pjwp_pcs, pjwp_urutan)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          nomor,
          r.tipe,
          group || null,
          r.kategori,
          r.keterangan || null,
          Number(r.pcs) || 0,
          r.urutan,
        ],
      );
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── Notifikasi MAP baru masuk Komitmen Kirim — per USER. Baris yang
// belum ada catatan "sudah dibaca" oleh user ini di
// tpenjadwalan_ppic_notif_read akan tampil, terlepas apakah user lain
// sudah pernah melihatnya atau belum.
const getUnnotifiedMap = async (userKode) => {
  const [rows] = await db.query(
    `SELECT
       d.pjwd_id AS PjwdId,
       d.pjwd_map_nomor AS MapNomor,
       h.pjw_nomor AS PjwNomor,
       DATE_FORMAT(h.pjw_tgl1, '%Y-%m-%d') AS PjwTgl1,
       DATE_FORMAT(h.pjw_tgl2, '%Y-%m-%d') AS PjwTgl2,
       h.pjw_cab AS Cab,
       m.mspk_nama AS Nama
     FROM tpenjadwalan_ppic_dtl d
     INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
     LEFT JOIN tmemospk m ON m.mspk_nomor = d.pjwd_map_nomor
     WHERE d.pjwd_tipe = 'MAP'
       AND NOT EXISTS (
         SELECT 1 FROM tpenjadwalan_ppic_notif_read r
         WHERE r.pjwd_id = d.pjwd_id AND r.user_kode = ?
       )
     ORDER BY h.pjw_nomor, d.pjwd_id`,
    [userKode],
  );

  const byPeriode = {};
  for (const r of rows) {
    if (!byPeriode[r.PjwNomor]) {
      byPeriode[r.PjwNomor] = {
        pjwNomor: r.PjwNomor,
        tgl1: r.PjwTgl1,
        tgl2: r.PjwTgl2,
        cab: r.Cab,
        items: [],
      };
    }
    byPeriode[r.PjwNomor].items.push({
      pjwdId: r.PjwdId,
      mapNomor: r.MapNomor,
      nama: r.Nama,
    });
  }
  return Object.values(byPeriode);
};

// ── Tandai sudah dilihat OLEH USER INI — insert baris per pjwd_id,
// aman dipanggil berulang (duplicate key diabaikan).
const markMapNotified = async (pjwdIds, userKode) => {
  if (!Array.isArray(pjwdIds) || pjwdIds.length === 0) return;
  const values = pjwdIds.map((id) => [id, userKode]);
  await db.query(
    `INSERT IGNORE INTO tpenjadwalan_ppic_notif_read (pjwd_id, user_kode) VALUES ?`,
    [values],
  );
};

// Riwayat kirim aktual (semua SJ) untuk satu SPK
const getRiwayatKirim = async (spkRef) => {
  if (!spkRef) return [];
  const [rows] = await db.query(
    `SELECT sh.sj_nomor AS Nomor,
            DATE_FORMAT(sh.sj_tanggal, '%Y-%m-%d') AS Tanggal,
            sd.sjd_jumlah AS Qty
     FROM tsj_dtl sd
     INNER JOIN tsj_hdr sh ON sh.sj_nomor = sd.sjd_sj_nomor
     WHERE sd.sjd_spk_nomor = ? AND sh.sj_approve <> 2
     ORDER BY sh.sj_tanggal, sh.sj_nomor`,
    [spkRef],
  );
  return rows.map((r) => ({ ...r, Qty: Number(r.Qty) || 0 }));
};

// Breakdown jadwal sepakat untuk banyak baris sekaligus: { pjwd_id: [{Tanggal, Qty}] }
const getKesepakatanBreakdown = async (pjwdIds) => {
  if (!pjwdIds || !pjwdIds.length) return {};
  const [rows] = await db.query(
    `SELECT pjwk_pjwd_id AS Id,
            DATE_FORMAT(pjwk_tgl, '%Y-%m-%d') AS Tanggal,
            pjwk_qty AS Qty
     FROM tpenjadwalan_ppic_kesepakatan
     WHERE pjwk_pjwd_id IN (?)
     ORDER BY pjwk_tgl, pjwk_id`,
    [pjwdIds],
  );
  const hasil = {};
  for (const r of rows) {
    (hasil[r.Id] = hasil[r.Id] || []).push({
      Tanggal: r.Tanggal,
      Qty: Number(r.Qty) || 0,
    });
  }
  return hasil;
};

// ── Notifikasi SO yang masuk otomatis (berdasarkan dateline) ──
// Hanya baris yang di-auto-push (log sumber AUTO), di periode Open,
// 14 hari terakhir, dan belum dibaca user ini.
const getUnnotifiedSo = async (userKode) => {
  const [rows] = await db.query(
    `SELECT d.pjwd_id AS pjwdId, d.pjwd_so_nomor AS soNomor, s.so_nama AS nama,
            DATE_FORMAT(d.pjwd_tgl_permintaan_kirim, '%Y-%m-%d') AS dateline,
            d.pjwd_rencana AS rencana,
            h.pjw_nomor AS pjwNomor, h.pjw_cab AS cab,
            DATE_FORMAT(h.pjw_tgl1, '%Y-%m-%d') AS tgl1,
            DATE_FORMAT(h.pjw_tgl2, '%Y-%m-%d') AS tgl2
     FROM tpenjadwalan_ppic_dtl d
     INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
     INNER JOIN tpenjadwalan_ppic_so_log l
       ON l.pso_so_nomor = d.pjwd_so_nomor AND l.pso_sumber = 'AUTO'
     LEFT JOIN tsalesorder s ON s.so_nomor = d.pjwd_so_nomor
     WHERE d.pjwd_tipe = 'SO' AND h.pjw_close = 'N'
       AND l.pso_tgl >= DATE_SUB(NOW(), INTERVAL 14 DAY)
       AND NOT EXISTS (
         SELECT 1 FROM tpenjadwalan_ppic_notif_so_read r
         WHERE r.nsr_pjwd_id = d.pjwd_id AND r.nsr_user = ?
       )
     ORDER BY h.pjw_tgl1, h.pjw_cab, h.pjw_nomor, d.pjwd_so_nomor`,
    [userKode],
  );

  const perPeriode = new Map();
  for (const r of rows) {
    if (!perPeriode.has(r.pjwNomor)) {
      perPeriode.set(r.pjwNomor, {
        pjwNomor: r.pjwNomor,
        cab: r.cab,
        tgl1: r.tgl1,
        tgl2: r.tgl2,
        items: [],
      });
    }
    perPeriode.get(r.pjwNomor).items.push({
      pjwdId: r.pjwdId,
      soNomor: r.soNomor,
      nama: r.nama || "",
      dateline: r.dateline,
      rencana: Number(r.rencana) || 0,
    });
  }
  return [...perPeriode.values()];
};

const markSoNotified = async (pjwdIds, userKode) => {
  const ids = (Array.isArray(pjwdIds) ? pjwdIds : [])
    .map(Number)
    .filter((n) => n > 0);
  if (!ids.length) return;
  await db.query(
    `INSERT IGNORE INTO tpenjadwalan_ppic_notif_so_read (nsr_pjwd_id, nsr_user)
     VALUES ?`,
    [ids.map((id) => [id, userKode])],
  );
};

module.exports = {
  getBrowse,
  getKaosanBrowse,
  getDetail,
  toggleClose,
  deleteData,
  getPencapaian,
  savePencapaian,
  getUnnotifiedMap,
  markMapNotified,
  getRiwayatKirim,
  getUnnotifiedSo,
  markSoNotified,
};
