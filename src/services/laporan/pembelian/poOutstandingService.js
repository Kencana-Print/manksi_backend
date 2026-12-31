const db = require("../../../config/database");
const { BAGIAN_PO_ASET_LIHAT } = require("../../garmen/poNonBahanFormService");
const {
  getBrowseDetail: getDetailPoBahan,
} = require("../gudang-garmen/poBahanVsBpbService");

// PO Bahan yang masuk laporan: 0/3 Bahan, 4 Lain-lain, 5 Spanduk.
// Greige (1) dan Celup (2) dikeluarkan: BPB Celup dibuat otomatis saat PO dibuat
// dan menempel ke nomor PO Greige, jadi tidak bisa dibandingkan dengan jalur biasa.
const JENIS_PO_BAHAN = [0, 3, 4, 5];
const FORMAT_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;
const SEP = "||"; // pemisah antar supplier hasil GROUP_CONCAT
const SEP_KODE = "::"; // pemisah kode dan nama supplier

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const labelJenisBahan = (j) =>
  ({ 4: "Rekap Belanja", 5: "Spanduk" })[Number(j)] || "Bahan";

// PO Aset hanya terlihat oleh bagian yang sama dengan browse PO Non Bahan
const bolehLihatAset = (user) =>
  BAGIAN_PO_ASET_LIHAT.includes(String(user?.bagian || "").toUpperCase());

const bacaFilter = (filter, user) => {
  const startDate = String(filter.startDate || "").trim();
  const endDate = String(filter.endDate || "").trim();
  if (startDate && !FORMAT_TANGGAL.test(startDate))
    throw httpError(400, "Format tanggal awal harus YYYY-MM-DD.");
  if (endDate && !FORMAT_TANGGAL.test(endDate))
    throw httpError(400, "Format tanggal akhir harus YYYY-MM-DD.");
  const search = String(filter.search || "").trim();
  return {
    startDate,
    endDate,
    supKode: String(filter.supKode || "").trim(),
    like: search ? `%${search}%` : "",
    bolehAset: bolehLihatAset(user),
  };
};

// ── Rapikan baris per (PO, kode) menjadi satu baris header per PO ──
// QtyTerima dibatasi maksimal QtyPo per kode (kelebihan terima satu barang tidak
// menutup kekurangan barang lain), sehingga Sisa = QtyPo - QtyTerima selalu pas
// dengan jumlah sisa per kode di detail. PO masuk laporan bila ada kode yang masih
// punya sisa; kriteria pencarian dinilai di level PO (cocok di salah satu barang).
const susunHeader = (rows, { tipe, labelJenis }) => {
  const peta = new Map();
  for (const r of rows) {
    let h = peta.get(r.Nomor);
    if (!h) {
      h = {
        Jenis: labelJenis(r.JenisKode),
        Nomor: r.Nomor,
        Tanggal: r.Tanggal,
        Umur: Number(r.Umur) || 0,
        Cabang: r.Cabang || "",
        sup: new Map(),
        QtyPo: 0,
        QtyTerima: 0,
        TglJanji: null,
        Telat: false,
        adaSisa: false,
        cocok: false,
      };
      peta.set(r.Nomor, h);
    }
    const qtyPo = Number(r.QtyPo) || 0;
    const terima = Number(r.QtyTerima) || 0;
    h.QtyPo += qtyPo;
    h.QtyTerima += Math.min(terima, qtyPo);
    if (Number(r.Cocok) === 1) h.cocok = true;

    for (const s of String(r.Sup || "").split(SEP)) {
      const [kode, ...nama] = s.split(SEP_KODE);
      if (kode && !h.sup.has(kode)) h.sup.set(kode, nama.join(SEP_KODE));
    }

    // Janji kirim = tanggal janji paling awal di antara barang yang masih ada sisa
    if (r4(qtyPo - terima) > 0) {
      h.adaSisa = true;
      if (r.TglJanji && (!h.TglJanji || r.TglJanji < h.TglJanji))
        h.TglJanji = r.TglJanji;
      if (Number(r.Telat) === 1) h.Telat = true;
    }
  }

  return [...peta.values()]
    .filter((h) => h.adaSisa && h.cocok)
    .map((h) => {
      const n = h.sup.size;
      const [kodeSup, namaSup] =
        n === 1 ? [...h.sup.entries()][0] : ["", n > 1 ? `${n} supplier` : ""];
      const qtyPo = r4(h.QtyPo);
      const qtyTerima = r4(h.QtyTerima);
      return {
        Tipe: tipe,
        Jenis: h.Jenis,
        Nomor: h.Nomor,
        Tanggal: h.Tanggal,
        Umur: h.Umur,
        KodeSupplier: kodeSup,
        Supplier: namaSup,
        QtyPo: qtyPo,
        QtyTerima: qtyTerima,
        Sisa: r4(qtyPo - qtyTerima),
        TglJanji: h.TglJanji,
        Telat: h.Telat,
        Cabang: h.Cabang,
      };
    });
};

// ── PO Bahan (tpo_hdr / tpo_dtl): satu baris per (PO, kode) ──────────
const ambilBahan = async ({ startDate, endDate, supKode, like }) => {
  const cocok = like
    ? `(h.po_nomor LIKE ? OR d.pod_bhn_kode LIKE ? OR IFNULL(b.bhn_name, '') LIKE ?)`
    : `1`;
  const params = like ? [like, like, like] : [];
  const where = ["h.po_jenis IN (?)", "IFNULL(h.po_close, 0) <> 1"];
  params.push(JENIS_PO_BAHAN);

  if (startDate) {
    where.push("h.po_tanggal >= ?");
    params.push(startDate);
  }
  if (endDate) {
    where.push("h.po_tanggal < DATE_ADD(?, INTERVAL 1 DAY)");
    params.push(endDate);
  }
  if (supKode) {
    where.push("(h.po_sup_kode = ? OR d.pod_sup_kode = ?)");
    params.push(supKode, supKode);
  }

  const [rows] = await db.query(
    `SELECT
       h.po_nomor AS Nomor,
       h.po_jenis AS JenisKode,
       DATE_FORMAT(h.po_tanggal, '%Y-%m-%d') AS Tanggal,
       DATEDIFF(CURDATE(), h.po_tanggal) AS Umur,
       '' AS Cabang,
       d.pod_bhn_kode AS Kode,
       GROUP_CONCAT(DISTINCT CONCAT(s.sup_kode, '${SEP_KODE}', IFNULL(s.sup_nama, ''))
                    ORDER BY s.sup_kode SEPARATOR '${SEP}') AS Sup,
       SUM(d.pod_jumlah) AS QtyPo,
       IFNULL(MAX(r.terima), 0) AS QtyTerima,
       DATE_FORMAT(MAX(j.tgl), '%Y-%m-%d') AS TglJanji,
       IFNULL(MAX(j.tgl) < CURDATE(), 0) AS Telat,
       MAX(${cocok}) AS Cocok
     FROM tpo_hdr h
     INNER JOIN tpo_dtl d
       ON d.pod_po_nomor = h.po_nomor AND d.pod_bhn_kode <> ''
     LEFT JOIN tbahan b ON b.bhn_kode = d.pod_bhn_kode
     LEFT JOIN tsupplier s
       ON s.sup_kode = IF(IFNULL(d.pod_sup_kode, '') <> '', d.pod_sup_kode, h.po_sup_kode)
     LEFT JOIN (
       SELECT bh.bpb_po_nomor AS po, bd.bpbd_bhn_kode AS kode,
              SUM(bd.bpbd_jumlah) AS terima
       FROM tbpb_hdr bh
       INNER JOIN tbpb_dtl bd ON bd.bpbd_bpb_nomor = bh.bpb_nomor
       WHERE IFNULL(bh.bpb_po_nomor, '') <> ''
       GROUP BY bh.bpb_po_nomor, bd.bpbd_bhn_kode
     ) r ON r.po = h.po_nomor AND r.kode = d.pod_bhn_kode
     LEFT JOIN (
       SELECT pod2_nomor, pod2_bhn_kode, MAX(pod2_tanggal) AS tgl
       FROM tpo_dtl2
       GROUP BY pod2_nomor, pod2_bhn_kode
     ) j ON j.pod2_nomor = h.po_nomor AND j.pod2_bhn_kode = d.pod_bhn_kode
     WHERE ${where.join(" AND ")}
     GROUP BY h.po_nomor, h.po_tanggal, h.po_jenis, d.pod_bhn_kode`,
    params,
  );
  return susunHeader(rows, { tipe: "BAHAN", labelJenis: labelJenisBahan });
};

// ── PO Non Bahan (tgarmenpo_hdr / tgarmenpo_dtl): satu baris per (PO, kode) ──
// Nama barang diambil lewat subquery, bukan JOIN: tgarmen_brg kuncinya (jenis, kode),
// jadi kode yang sama di dua jenis akan menggandakan SUM(pod_jumlah) kalau di-JOIN.
const ambilNonBahan = async ({
  startDate,
  endDate,
  supKode,
  like,
  bolehAset,
}) => {
  const cocok = like
    ? `(h.po_nomor LIKE ? OR d.pod_brg_kode LIKE ? OR EXISTS (
         SELECT 1 FROM tgarmen_brg b
         WHERE b.brg_kode = d.pod_brg_kode AND b.brg_nama LIKE ?))`
    : `1`;
  const params = like ? [like, like, like] : [];
  const where = ["IFNULL(h.po_status, '') NOT LIKE '%CLOSE%'"];

  if (!bolehAset) where.push("h.po_jenis <> 'ASET'");
  // PO Pekerjaan tidak diterima lewat BPB, jadi tidak ikut Outstanding
  where.push("h.po_jenis <> 'PEKERJAAN'");
  if (startDate) {
    where.push("h.po_tanggal >= ?");
    params.push(startDate);
  }
  if (endDate) {
    where.push("h.po_tanggal < DATE_ADD(?, INTERVAL 1 DAY)");
    params.push(endDate);
  }
  if (supKode) {
    where.push("h.po_sup_kode = ?");
    params.push(supKode);
  }

  const [rows] = await db.query(
    `SELECT
       h.po_nomor AS Nomor,
       h.po_jenis AS JenisKode,
       DATE_FORMAT(h.po_tanggal, '%Y-%m-%d') AS Tanggal,
       DATEDIFF(CURDATE(), h.po_tanggal) AS Umur,
       IFNULL(MAX(h.po_kecab), '') AS Cabang,
       d.pod_brg_kode AS Kode,
       CONCAT(IFNULL(MAX(h.po_sup_kode), ''), '${SEP_KODE}', IFNULL(MAX(s.sup_nama), '')) AS Sup,
       SUM(d.pod_jumlah) AS QtyPo,
       IFNULL(MAX(r.terima), 0) AS QtyTerima,
       NULL AS TglJanji,
       0 AS Telat,
       MAX(${cocok}) AS Cocok
     FROM tgarmenpo_hdr h
     INNER JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
     LEFT JOIN tsupplier s ON s.sup_kode = h.po_sup_kode
     LEFT JOIN (
       SELECT bh.bpb_po_nomor AS po, bd.bpbd_brg_kode AS kode,
              SUM(bd.bpbd_jumlah) AS terima
       FROM tgarmenbpb_hdr bh
       INNER JOIN tgarmenbpb_dtl bd ON bd.bpbd_nomor = bh.bpb_nomor
       WHERE IFNULL(bh.bpb_po_nomor, '') <> ''
       GROUP BY bh.bpb_po_nomor, bd.bpbd_brg_kode
     ) r ON r.po = h.po_nomor AND r.kode = d.pod_brg_kode
     WHERE ${where.join(" AND ")}
     GROUP BY h.po_nomor, h.po_tanggal, h.po_jenis, d.pod_brg_kode`,
    params,
  );
  return susunHeader(rows, { tipe: "NON_BAHAN", labelJenis: (j) => j });
};

// ── Header: laporan PO Outstanding ───────────────────────────────────
// filter: { startDate, endDate, jenis: ALL|BAHAN|NON_BAHAN, supKode, search }
const getPoOutstanding = async (filter = {}, user = {}) => {
  const f = bacaFilter(filter, user);
  const jenis = String(filter.jenis || "ALL").toUpperCase();

  const [bahan, nonBahan] = await Promise.all([
    jenis === "NON_BAHAN" ? [] : ambilBahan(f),
    jenis === "BAHAN" ? [] : ambilNonBahan(f),
  ]);

  return [...bahan, ...nonBahan]
    .sort(
      (a, b) =>
        a.Tanggal.localeCompare(b.Tanggal) || a.Nomor.localeCompare(b.Nomor),
    )
    .map((r, i) => ({ id: i + 1, ...r }));
};

// ── Detail PO Non Bahan: PO dan BPB per barang ───────────────────────
// Bentuk baris disamakan dengan detail PO Bahan supaya frontend bisa berbagi kolom.
// Commit kirim dan retur belum ada di sisi Non Bahan, jadi dikosongkan.
const ambilDetailNonBahan = async (nomor, user) => {
  const [[hdr]] = await db.query(
    `SELECT po_jenis FROM tgarmenpo_hdr WHERE po_nomor = ?`,
    [nomor],
  );
  if (!hdr) return [];
  if (
    String(hdr.po_jenis || "").toUpperCase() === "ASET" &&
    !bolehLihatAset(user)
  )
    throw httpError(403, "Anda tidak berhak melihat PO Aset.");

  const [items] = await db.query(
    `SELECT d.pod_brg_kode AS Kode,
            IFNULL((SELECT IF(IFNULL(b.brg_note, '') = '', b.brg_nama,
                              CONCAT(b.brg_nama, ' - ', b.brg_note))
                    FROM tgarmen_brg b WHERE b.brg_kode = d.pod_brg_kode LIMIT 1), '') AS Nama,
            IFNULL((SELECT b.brg_satuan FROM tgarmen_brg b
                    WHERE b.brg_kode = d.pod_brg_kode LIMIT 1), '') AS Satuan,
            SUM(d.pod_jumlah) AS QtyPO
     FROM tgarmenpo_dtl d
     WHERE d.pod_nomor = ?
     GROUP BY d.pod_brg_kode
     ORDER BY d.pod_brg_kode`,
    [nomor],
  );

  const [bpbs] = await db.query(
    `SELECT bd.bpbd_brg_kode AS Kode,
            h.bpb_nomor AS NoBPB,
            DATE_FORMAT(h.bpb_tanggal, '%Y-%m-%d') AS TglBPB,
            SUM(bd.bpbd_jumlah) AS QtyBPB
     FROM tgarmenbpb_hdr h
     INNER JOIN tgarmenbpb_dtl bd ON bd.bpbd_nomor = h.bpb_nomor
     WHERE h.bpb_po_nomor = ? AND bd.bpbd_jumlah <> 0
     GROUP BY bd.bpbd_brg_kode, h.bpb_nomor, h.bpb_tanggal
     ORDER BY bd.bpbd_brg_kode, h.bpb_nomor`,
    [nomor],
  );

  const grup = new Map();
  const ensure = (kode) => {
    let g = grup.get(kode);
    if (!g) {
      g = { Kode: kode, Nama: "", Satuan: "", QtyPO: 0, bpbs: [] };
      grup.set(kode, g);
    }
    return g;
  };
  for (const it of items) {
    const g = ensure(it.Kode);
    g.Nama = it.Nama;
    g.Satuan = it.Satuan;
    g.QtyPO += Number(it.QtyPO) || 0;
  }
  // BPB untuk barang yang tidak ada di PO tetap ditampilkan supaya tidak hilang
  for (const b of bpbs) ensure(b.Kode).bpbs.push(b);

  const results = [];
  const sorted = [...grup.values()].sort((a, b) =>
    String(a.Kode).localeCompare(String(b.Kode)),
  );
  for (const g of sorted) {
    const totalBpb = g.bpbs.reduce((s, x) => s + (Number(x.QtyBPB) || 0), 0);
    const maxRows = Math.max(1, g.bpbs.length);
    for (let i = 0; i < maxRows; i++) {
      const b = g.bpbs[i];
      results.push({
        Nomor: nomor,
        Kode: g.Kode,
        Nama: g.Nama,
        Satuan: g.Satuan,
        Supplier: "",
        SPK: "",
        NamaSPK: "",
        Awal: i === 0,
        QtyPO: i === 0 ? r2(g.QtyPO) : 0,
        Sisa: i === 0 ? r2(g.QtyPO - totalBpb) : 0,
        TglCommit: null,
        QtyCommit: 0,
        NoBPB: b?.NoBPB || "",
        TglBPB: b?.TglBPB || null,
        QtyBPB: r2(b?.QtyBPB),
        NoRetur: "",
        TglRetur: null,
        QtyRetur: 0,
      });
    }
  }
  return results;
};

// ── Detail: tipe BAHAN atau NON_BAHAN ────────────────────────────────
const getPoOutstandingDetail = async (tipe, nomor, user = {}) => {
  const t = String(tipe || "").toUpperCase();
  const no = String(nomor || "").trim();
  if (!no) throw httpError(400, "Nomor PO wajib diisi.");
  if (t === "BAHAN") return getDetailPoBahan(no);
  if (t === "NON_BAHAN") return ambilDetailNonBahan(no, user);
  throw httpError(400, "Tipe PO tidak dikenal.");
};

module.exports = { getPoOutstanding, getPoOutstandingDetail };
