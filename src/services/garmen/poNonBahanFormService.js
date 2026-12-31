const db = require("../../config/database");
const tutupBukuService = require("../tutupBukuService");
const {
  refreshTahapMinta,
  refreshTahapDariPr,
} = require("./tahapMintaService");

const KECAB_PO_DEFAULT = { P02: "P04" };
// Aset selalu masuk gudang P04, apa pun cabang peminta
const KECAB_ASET = "P04";
const resolveKecab = (cabMinta, jenis) =>
  jenis === "ASET" ? KECAB_ASET : KECAB_PO_DEFAULT[cabMinta] || cabMinta || "";
const GUDANG_GARMEN = ["P02", "P04"]; // gudang penerima BPB; Tujuan Turun lain hanya referensi supplier
const MAX_KET_PO = 200; // harus sama dengan panjang kolom tgarmenpo_dtl.pod_ket

const JENIS_PEKERJAAN = "PEKERJAAN";
const JENIS_PO = [
  "ACCESORIES",
  "OBAT",
  "SPAREPART",
  "ATK/RTK",
  "ASET",
  JENIS_PEKERJAAN,
];
const PREFIX_PO = {
  ACCESORIES: "POA",
  OBAT: "POO",
  SPAREPART: "POS",
  "ATK/RTK": "POK",
  ASET: "POI",
  [JENIS_PEKERJAAN]: "POP",
};
// Jenis yang hanya boleh dilihat/diproses bagian tertentu (daftar bagian di bawah)
const JENIS_TERBATAS = ["ASET", JENIS_PEKERJAAN];
const MAX_URAIAN_PEKERJAAN = 100; // sama dengan panjang kolom tgarmenpo_dtl.pod_namaext
// Boleh melihat PO Aset (browse)
const BAGIAN_PO_ASET_LIHAT = [
  "GA",
  "EDP",
  "FINANCE",
  "AUDIT",
  "DIREKSI",
  "PEMBELIAN",
  "PURCHASING",
];
// Boleh membuat/mengubah PO Aset.
const BAGIAN_PO_ASET_PROSES = ["PEMBELIAN", "FINANCE", "GA"];

// Kurs PO OBAT (USD): yang boleh mengubah kurs = bagian di bawah ini atau pembuat PO
const BAGIAN_KURS_SUPER = ["EDP", "AUDIT", "DIREKSI"];
const bolehUbahKurs = (user, userBuat) =>
  BAGIAN_KURS_SUPER.includes(String(user?.bagian || "").toUpperCase()) ||
  (!!user?.kode && String(user.kode) === String(userBuat || ""));
// Harga rupiah per satuan = harga USD x kurs, dibulatkan 2 desimal (seperti tagihan supplier)
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const hargaRupiahDariUsd = (usd, kurs) => round2(Number(usd) * Number(kurs));

// --- HELPER UNTUK MENGHITUNG QTY BPB & QTY SUDAH PO (1:1 Logic Delphi) ---
const getQtyBpb = async (poNomor, brgKode, conn) => {
  const [rows] = await conn.query(
    `SELECT IFNULL(SUM(d.bpbd_jumlah), 0) AS jml FROM tgarmenbpb_hdr h 
     INNER JOIN tgarmenbpb_dtl d ON d.bpbd_nomor = h.bpb_nomor 
     WHERE h.bpb_po_nomor = ? AND d.bpbd_brg_kode = ?`,
    [poNomor, brgKode],
  );
  return Number(rows[0]?.jml || 0);
};

// Bagi total (mis. qty BPB) ke baris-baris menurut urutan; baris terakhir menampung
// sisa/kelebihan, jadi PO satu baris hasilnya sama dengan perhitungan lama.
const alokasiFifo = (jumlahList, total) => {
  let sisa = Number(total) || 0;
  return jumlahList.map((jml, i) => {
    const last = i === jumlahList.length - 1;
    const a = last ? sisa : Math.min(Number(jml) || 0, sisa);
    sisa -= a;
    return a;
  });
};

const getQtySudah = async (poNomor, mbNomor, brgKode, conn) => {
  // PO belum CLOSE: qty yang di-PO-kan
  const [r1] = await conn.query(
    `SELECT IFNULL(SUM(d.pod_jumlah), 0) AS jml
     FROM tgarmenpo_hdr h
     INNER JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
     WHERE h.po_status NOT LIKE "%CLOSE%" AND h.po_nomor <> ?
       AND d.pod_brg_kode = ? AND d.pod_mb_nomor = ?`,
    [poNomor, brgKode, mbNomor],
  );

  // PO CLOSE: yang dihitung qty BPB-nya, dialokasikan FIFO ke baris-baris
  // kode yang sama di PO itu (BPB hanya tercatat per PO + kode)
  const [lines] = await conn.query(
    `SELECT d.pod_nomor, d.pod_mb_nomor, d.pod_jumlah
     FROM tgarmenpo_hdr h
     INNER JOIN tgarmenpo_dtl d ON d.pod_nomor = h.po_nomor
     WHERE h.po_status LIKE "%CLOSE%" AND h.po_nomor <> ?
       AND d.pod_brg_kode = ?
       AND h.po_nomor IN (
         SELECT x.pod_nomor FROM tgarmenpo_dtl x
         WHERE x.pod_mb_nomor = ? AND x.pod_brg_kode = ?
       )
     ORDER BY d.pod_nomor, d.pod_nourut`,
    [poNomor, brgKode, mbNomor, brgKode],
  );

  let closed = 0;
  if (lines.length) {
    const poList = [...new Set(lines.map((l) => l.pod_nomor))];
    const [bpb] = await conn.query(
      `SELECT j.bpb_po_nomor AS po, SUM(i.bpbd_jumlah) AS jml
       FROM tgarmenbpb_hdr j
       INNER JOIN tgarmenbpb_dtl i ON i.bpbd_nomor = j.bpb_nomor
       WHERE i.bpbd_brg_kode = ? AND j.bpb_po_nomor IN (?)
       GROUP BY j.bpb_po_nomor`,
      [brgKode, poList],
    );
    const diterima = new Map(bpb.map((b) => [b.po, Number(b.jml) || 0]));
    for (const po of poList) {
      const baris = lines.filter((l) => l.pod_nomor === po);
      const alok = alokasiFifo(
        baris.map((l) => l.pod_jumlah),
        diterima.get(po) || 0,
      );
      baris.forEach((l, i) => {
        if (l.pod_mb_nomor === mbNomor) closed += alok[i];
      });
    }
  }
  return Number(r1[0]?.jml || 0) + closed;
};

// --- STATUS PENERIMAAN (BPB) UNTUK PO MULTI-PERMINTAAN ---
// Alokasi qty BPB sebuah PO ke tiap barisnya (FIFO per kode, baris terakhir
// menampung kelebihan). excludeBpb = BPB yang sedang diedit (diabaikan).
const getAlokasiBpbPo = async (poNomor, conn, excludeBpb = "") => {
  const [lines] = await conn.query(
    `SELECT pod_mb_nomor AS mbNomor, pod_brg_kode AS kode, pod_jumlah AS jumlah
     FROM tgarmenpo_dtl WHERE pod_nomor = ? ORDER BY pod_nourut`,
    [poNomor],
  );
  const [bpb] = await conn.query(
    `SELECT i.bpbd_brg_kode AS kode, SUM(i.bpbd_jumlah) AS jml
     FROM tgarmenbpb_hdr j
     INNER JOIN tgarmenbpb_dtl i ON i.bpbd_nomor = j.bpb_nomor
     WHERE j.bpb_po_nomor = ? AND j.bpb_nomor <> ?
     GROUP BY i.bpbd_brg_kode`,
    [poNomor, excludeBpb],
  );
  const diterima = new Map(bpb.map((b) => [b.kode, Number(b.jml) || 0]));

  const hasil = [];
  for (const kode of [...new Set(lines.map((l) => l.kode))]) {
    const baris = lines.filter((l) => l.kode === kode);
    const alok = alokasiFifo(
      baris.map((l) => l.jumlah),
      diterima.get(kode) || 0,
    );
    baris.forEach((l, i) =>
      hasil.push({
        mbNomor: l.mbNomor,
        kode,
        jumlah: Number(l.jumlah) || 0,
        terima: alok[i],
      }),
    );
  }
  return hasil;
};

// Status PO dihitung per KODE (bukan per baris), supaya kode kembar dari
// permintaan berbeda tidak dihitung ganda.
const hitungStatusPo = async (poNomor, conn) => {
  const [[st]] = await conn.query(
    `SELECT IFNULL(SUM(x.minta), 0) AS minta,
            IFNULL(SUM(LEAST(x.minta, x.bpb)), 0) AS terima
     FROM (
       SELECT SUM(d.pod_jumlah) AS minta,
              IFNULL((
                SELECT SUM(i.bpbd_jumlah)
                FROM tgarmenbpb_dtl i
                INNER JOIN tgarmenbpb_hdr j ON j.bpb_nomor = i.bpbd_nomor
                WHERE j.bpb_po_nomor = d.pod_nomor
                  AND i.bpbd_brg_kode = d.pod_brg_kode
              ), 0) AS bpb
       FROM tgarmenpo_dtl d
       WHERE d.pod_nomor = ?
       GROUP BY d.pod_nomor, d.pod_brg_kode
     ) x`,
    [poNomor],
  );
  const minta = Number(st.minta || 0);
  const terima = Number(st.terima || 0);
  let status = "PROSES";
  if (terima >= minta) status = "CLOSE";
  else if (terima === 0) status = "";
  return { minta, terima, status };
};

// Qty yang sudah diterima untuk satu permintaan, per kode:
// BPB langsung dari permintaan + BPB lewat PO (dialokasikan ke baris ber-pod_mb_nomor itu).
const getQtyBpbPerMinta = async (mbNomor, conn, excludeBpb = "") => {
  const peta = new Map();
  const tambah = (kode, jml) =>
    peta.set(kode, (peta.get(kode) || 0) + (Number(jml) || 0));

  const [langsung] = await conn.query(
    `SELECT d.bpbd_brg_kode AS kode, SUM(d.bpbd_jumlah) AS jml
     FROM tgarmenbpb_hdr h
     INNER JOIN tgarmenbpb_dtl d ON d.bpbd_nomor = h.bpb_nomor
     WHERE h.bpb_mb_nomor = ? AND IFNULL(h.bpb_po_nomor, '') = ''
       AND h.bpb_nomor <> ?
     GROUP BY d.bpbd_brg_kode`,
    [mbNomor, excludeBpb],
  );
  langsung.forEach((r) => tambah(r.kode, r.jml));

  const [pos] = await conn.query(
    `SELECT DISTINCT pod_nomor FROM tgarmenpo_dtl WHERE pod_mb_nomor = ?`,
    [mbNomor],
  );
  for (const p of pos) {
    const alok = await getAlokasiBpbPo(p.pod_nomor, conn, excludeBpb);
    alok
      .filter((a) => a.mbNomor === mbNomor)
      .forEach((a) => tambah(a.kode, a.terima));
  }
  return peta;
};

// Total minta vs terima sebuah permintaan (rumus lama: BPB + MSO, masing-masing dibatasi qty minta)
const hitungTerimaMinta = async (mbNomor, conn) => {
  const peta = await getQtyBpbPerMinta(mbNomor, conn);
  const [rows] = await conn.query(
    `SELECT d.mbd_brg_kode AS kode, d.mbd_jumlah AS po,
            IFNULL((
              SELECT SUM(i.msod_jumlah)
              FROM tgarmenmso_dtl i
              INNER JOIN tgarmenmso_hdr j
                ON j.mso_nomor = i.msod_nomor AND j.mso_msi_nomor <> ""
              WHERE i.msod_mb_nomor = d.mbd_nomor AND i.msod_brg_kode = d.mbd_brg_kode
            ), 0) AS mso
     FROM tgarmenmintabeli_dtl d
     WHERE d.mbd_nomor = ?`,
    [mbNomor],
  );
  let po = 0;
  let terima = 0;
  for (const r of rows) {
    const qPo = Number(r.po) || 0;
    po += qPo;
    terima +=
      Math.min(Number(peta.get(r.kode)) || 0, qPo) +
      Math.min(Number(r.mso) || 0, qPo);
  }
  return { po, terima };
};

// Dipanggil setelah BPB disimpan/dihapus: perbarui status PO dan SEMUA permintaan di PO itu.
// bolehKosong=true (saat hapus BPB): permintaan yang terima 0 boleh kembali ke "" bila
// tidak ada PO yang memakainya; kalau masih ada di PO statusnya PROSES.
// Permintaan berstatus DICLOSE tidak ditimpa.
const refreshStatusBpb = async (
  conn,
  { poNomor = "", mbNomor = "", bolehKosong = false },
) => {
  const mbSet = new Set();
  if (mbNomor) mbSet.add(mbNomor);

  if (poNomor) {
    const { status } = await hitungStatusPo(poNomor, conn);
    await conn.query(`UPDATE tgarmenpo_hdr SET po_status=? WHERE po_nomor=?`, [
      status,
      poNomor,
    ]);
    const [mbs] = await conn.query(
      `SELECT DISTINCT pod_mb_nomor FROM tgarmenpo_dtl
       WHERE pod_nomor = ? AND pod_mb_nomor <> ''`,
      [poNomor],
    );
    mbs.forEach((r) => mbSet.add(r.pod_mb_nomor));
  }

  for (const mb of mbSet) {
    const { po, terima } = await hitungTerimaMinta(mb, conn);
    let st = "PROSES";
    if (terima >= po) st = "CLOSE";
    else if (terima === 0 && bolehKosong) {
      const [[ada]] = await conn.query(
        `SELECT EXISTS(SELECT 1 FROM tgarmenpo_dtl WHERE pod_mb_nomor = ?) AS ada`,
        [mb],
      );
      st = Number(ada.ada) ? "PROSES" : "";
    }
    await conn.query(
      `UPDATE tgarmenmintabeli_hdr SET mb_status=?
       WHERE mb_nomor=? AND mb_status <> 'DICLOSE'`,
      [st, mb],
    );
  }
  await refreshTahapDariPr(conn, [...mbSet]);
};

// --- AMBIL DETAIL FORM UNTUK EDIT ---
const getDetailForm = async (nomor, user) => {
  const conn = await db.getConnection();
  try {
    const qHdr = `
      SELECT h.*, DATE_FORMAT(h.po_tanggal, '%Y-%m-%d') AS po_tanggal,
             s.sup_nama, s.sup_alamat, s.sup_kota,
             t.pab_nama AS tujuan_nama, t.pab_alamat AS tujuan_alamat
      FROM tgarmenpo_hdr h
      LEFT JOIN tsupplier s ON s.sup_kode = h.po_sup_kode
      LEFT JOIN tpabrik t ON t.pab_kode = h.po_tujuan_turun
      WHERE h.po_nomor = ?
    `;
    const [hdrRows] = await conn.query(qHdr, [nomor]);
    if (hdrRows.length === 0) throw new Error("Nomor tersebut belum ada.");
    const header = hdrRows[0];
    header.po_ppn = Number(header.po_ppn) || 0;
    header.po_direksi = Number(header.po_direksi) || 0;
    header.po_kurs = Number(header.po_kurs) || 0;
    header.bolehUbahKurs = bolehUbahKurs(user, header.user_create) ? 1 : 0;

    // Cek Status Kunci Periode & PIN (cekClose Delphi)
    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    const tglPO = new Date(header.po_tanggal);
    header.isTutupBuku = false;

    const [pinRows] = await conn.query(
      `SELECT pin_urut, pin_acc, pin_dipakai FROM tspk_pin5 WHERE pin_trs="PO GARMEN" AND pin_nomor=? ORDER BY pin_urut DESC LIMIT 1`,
      [nomor],
    );
    let pinStatus = "";
    let pinUrut = 0;
    if (pinRows.length > 0) {
      pinUrut = pinRows[0].pin_urut;
      pinStatus =
        pinRows[0].pin_acc === "" && pinRows[0].pin_dipakai === ""
          ? "WAIT"
          : pinRows[0].pin_acc === "Y" && pinRows[0].pin_dipakai === ""
            ? "ACC"
            : pinRows[0].pin_acc === "N"
              ? "TOLAK"
              : "MINTA";
    } else if (zdtClose && tglPO < zdtClose) {
      pinStatus = "MINTA";
    }

    if (zdtClose && tglPO < zdtClose && pinStatus !== "ACC") {
      header.isTutupBuku = true;
    }
    header.pin_status = pinStatus;
    header.pin_urut = pinUrut;

    // Baris detail = baris yang ada di PO ini (tiap baris membawa nomor permintaannya)
    // d.harga TETAP mentah/ungated: dipakai ulang saat SAVE; gating ada di kolom grid frontend.
    const qDtl = `
      SELECT
        d.pod_mb_nomor AS mbNomor,
        d.pod_brg_kode AS Kode,
        IF(b.brg_note="", b.brg_nama, CONCAT(b.brg_nama, " - ", b.brg_note)) AS Nama,
        b.brg_satuan AS Satuan,
        d.pod_ket AS ket,
        d.pod_kegunaan AS kegunaan,
        d.pod_namaext AS namaExt,
        IFNULL(m.mbd_jumlah, 0) AS minta,
        d.pod_jumlah AS jumlah,
        d.pod_harga AS harga,
        d.pod_satuan_ext AS satuanExt,
        d.pod_qty_ext AS qtyExt,
        d.pod_harga_ext AS hargaExt,
        d.pod_harga_usd AS hargaUsd
      FROM tgarmenpo_dtl d
      LEFT JOIN tgarmenmintabeli_dtl m
        ON m.mbd_nomor = d.pod_mb_nomor AND m.mbd_brg_kode = d.pod_brg_kode
      LEFT JOIN tgarmen_brg b ON b.brg_kode = d.pod_brg_kode
      WHERE d.pod_nomor = ?
      ORDER BY d.pod_nourut ASC
    `;
    const [dtlRows] = await conn.query(qDtl, [nomor]);

    for (const d of dtlRows) {
      d.qtyExt = Number(d.qtyExt) || 0;
      d.hargaExt = Number(d.hargaExt) || 0;
      d.hargaUsd = Number(d.hargaUsd) || 0;
      if (header.po_direksi) {
        d.sudah = 0;
        d.belum = 0;
        continue;
      }
      d.sudah = await getQtySudah(nomor, d.mbNomor, d.Kode, conn);
      d.belum = Number(d.minta || 0) - d.sudah;
    }

    // BPB tercatat per PO + kode: bagi FIFO ke baris-baris kode yang sama
    header.hasBpb = false;
    for (const kode of [...new Set(dtlRows.map((d) => d.Kode))]) {
      const baris = dtlRows.filter((d) => d.Kode === kode);
      const alok = alokasiFifo(
        baris.map((d) => d.jumlah),
        await getQtyBpb(nomor, kode, conn),
      );
      baris.forEach((d, i) => {
        d.bpb = alok[i];
        if (d.bpb > 0) header.hasBpb = true; // Kunci input supplier jika ada BPB
      });
    }

    return { header, detail: dtlRows };
  } finally {
    conn.release();
  }
};

// --- LOAD DATA BERDASARKAN NO PERMINTAAN (Delphi: edtMintaExit) ---
// Hanya mengembalikan item yang masih punya sisa belum-PO.
const getPermintaanDetail = async (mbNomor, poNomor = "") => {
  const qDtl = `
    SELECT d.mbd_nomor AS mbNomor, d.mbd_brg_kode AS Kode,
           IF(b.brg_note="", b.brg_nama, CONCAT(b.brg_nama, " - ", b.brg_note)) AS Nama,
           b.brg_satuan AS Satuan, d.mbd_ket AS ket, d.mbd_kegunaan AS kegunaan, d.mbd_jumlah AS minta,
           h.mb_cab AS cab, h.mb_jenis AS jenis, h.mb_status AS status,
           h.mb_tujuan_turun AS tujuanTurun,
           DATE_FORMAT(h.mb_tanggal, '%Y-%m-%d') AS tglminta
    FROM tgarmenmintabeli_dtl d
    INNER JOIN tgarmenmintabeli_hdr h ON h.mb_nomor = d.mbd_nomor
    LEFT JOIN tgarmen_brg b ON b.brg_kode = d.mbd_brg_kode
    WHERE d.mbd_nomor = ? ORDER BY d.mbd_nourut
  `;
  const [rows] = await db.query(qDtl, [mbNomor]);
  if (rows.length === 0) throw new Error("No. Permintaan tersebut tidak ada.");
  if (["CLOSE", "DICLOSE"].includes(String(rows[0].status || "").trim())) {
    throw new Error("No. Permintaan tsb sudah di-close.");
  }

  const hasil = [];
  for (const r of rows) {
    const sudah = await getQtySudah(poNomor, mbNomor, r.Kode, db);
    const belum = Number(r.minta || 0) - sudah;
    if (belum <= 0) continue;
    hasil.push({
      ...r,
      namaExt: r.Nama, // default dari master, boleh diedit di form
      sudah,
      belum,
      jumlah: belum,
      harga: null, // sebelumnya 0; null = belum diisi
      total: 0,
      bpb: 0,
      kecab: resolveKecab(r.cab, r.jenis),
    });
  }
  if (hasil.length === 0) {
    throw new Error("Semua item permintaan tsb sudah di-PO-kan.");
  }
  return hasil;
};

// --- SIMPAN / UPDATE PO DATA ---
const saveData = async (payload, user) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    let {
      isEdit,
      po_nomor,
      po_tanggal,
      po_ket,
      po_sup_kode,
      po_jenis,
      po_ppn,
      po_disc_tipe,
      po_disc_nilai,
      po_tujuan_turun,
      po_direksi,
      po_mata_uang,
      po_kurs,
      detail,
    } = payload;
    detail = Array.isArray(detail) ? detail : [];
    const tglPO = new Date(po_tanggal);

    if (!isEdit && !JENIS_PO.includes(po_jenis)) {
      throw new Error("Jenis PO tidak dikenal.");
    }

    // 1. Validasi Awal & Tutup Buku
    if (!po_sup_kode || po_sup_kode.trim() === "")
      throw new Error("Supplier harus di isi. Tidak bisa disimpan.");

    const ppnHeader = Number(po_ppn || 0);
    if (!(ppnHeader >= 0 && ppnHeader <= 100))
      throw new Error("PPN harus antara 0 sampai 100.");

    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    let pinStatus = "";
    let pinUrut = 0;
    let bukaKunciPin = false; // PO terkunci tapi dibuka sekali oleh pengajuan ubah yang di-ACC
    let supLama = "";
    let mataUangLama = "IDR";
    let kursLama = 0;
    let invKursLama = "";
    let userBuat = "";
    let adaBpb = false;
    let mbLama = new Set(); // permintaan yang sudah ada di PO ini (mode edit)
    let direksi = Number(po_direksi) === 1;

    if (isEdit) {
      const [[cur]] = await conn.query(
        `SELECT po_status, po_jenis, po_tanggal, po_direksi, po_sup_kode,
                po_mata_uang, po_kurs, po_kurs_inv_nomor, user_create
         FROM tgarmenpo_hdr WHERE po_nomor = ? FOR UPDATE`,
        [po_nomor],
      );
      if (!cur) throw new Error("Nomor tersebut belum ada.");

      // Voucher tidak bisa dibuka lewat pengajuan ubah: PON langsung atau BPG milik BPB PO ini
      const [[cekVoucher]] = await conn.query(
        `SELECT
           (SELECT COUNT(*) FROM tvoucher_dtl
             WHERE voud_nota = ? AND voud_type = 'PON')
         + (SELECT COUNT(*) FROM tvoucher_dtl v
             INNER JOIN tgarmenbpb_hdr b ON b.bpb_nomor = v.voud_nota
             WHERE v.voud_type = 'BPG' AND b.bpb_po_nomor = ?) AS total`,
        [po_nomor, po_nomor],
      );
      if (Number(cekVoucher.total) > 0) {
        throw new Error(
          "PO tsb sudah dibuatkan Voucher Pembayaran. Tidak bisa disimpan.",
        );
      }

      const [pinRows] = await conn.query(
        `SELECT pin_urut, pin_acc, pin_dipakai FROM tspk_pin5 WHERE pin_trs="PO GARMEN" AND pin_nomor=? ORDER BY pin_urut DESC LIMIT 1`,
        [po_nomor],
      );
      if (pinRows.length > 0) {
        pinUrut = pinRows[0].pin_urut;
        pinStatus =
          pinRows[0].pin_acc === "" && pinRows[0].pin_dipakai === ""
            ? "WAIT"
            : pinRows[0].pin_acc === "Y" && pinRows[0].pin_dipakai === ""
              ? "ACC"
              : "MINTA";
      }

      const [[cekBpb]] = await conn.query(
        `SELECT COUNT(*) AS total FROM tgarmenbpb_hdr WHERE bpb_po_nomor = ?`,
        [po_nomor],
      );
      const statusPo = String(cur.po_status || "").trim();
      const alasanKunci = [];
      if (zdtClose && new Date(cur.po_tanggal) < zdtClose)
        alasanKunci.push("periode sudah diclose");
      if (Number(cekBpb.total) > 0) alasanKunci.push("sudah ada BPB");
      if (statusPo !== "") alasanKunci.push(`status ${statusPo}`);

      if (alasanKunci.length && pinStatus !== "ACC") {
        throw new Error(
          `PO terkunci (${alasanKunci.join(", ")}). Ajukan "Pengajuan Ubah" dari browse PO dan minta ACC di Tools > Approve Perubahan Data.`,
        );
      }
      // Pembatasan "isi baris saja" hanya untuk PO yang terkunci karena BPB/status.
      // Pengajuan tutup buku murni (tanpa BPB) tetap membuka form seperti sebelumnya.
      bukaKunciPin =
        (Number(cekBpb.total) > 0 || statusPo !== "") && pinStatus === "ACC";

      po_jenis = cur.po_jenis;
      direksi = Number(cur.po_direksi) === 1; // terkunci setelah simpan
      supLama = String(cur.po_sup_kode || "");
      mataUangLama = String(cur.po_mata_uang || "IDR").toUpperCase();
      kursLama = Number(cur.po_kurs) || 0;
      invKursLama = String(cur.po_kurs_inv_nomor || "");
      userBuat = String(cur.user_create || "");
      adaBpb = Number(cekBpb.total) > 0;

      const [lama] = await conn.query(
        `SELECT DISTINCT pod_mb_nomor FROM tgarmenpo_dtl WHERE pod_nomor = ?`,
        [po_nomor],
      );
      mbLama = new Set(lama.map((r) => r.pod_mb_nomor).filter(Boolean));
    }

    if (zdtClose && tglPO < zdtClose && pinStatus !== "ACC") {
      throw new Error(
        "Anda tidak boleh input di tanggal periode yg sudah diclose.",
      );
    }

    // Dicek SETELAH po_jenis diambil dari database (mode edit), bukan dari payload
    if (
      JENIS_TERBATAS.includes(po_jenis) &&
      !BAGIAN_PO_ASET_PROSES.includes(String(user.bagian || "").toUpperCase())
    ) {
      throw new Error(
        `PO ${po_jenis === "ASET" ? "Aset" : "Pekerjaan"} hanya untuk bagian Pembelian, Finance, atau GA.`,
      );
    }

    // PO Pekerjaan: tanpa permintaan pembelian (selalu bertanda Permintaan Direksi),
    // tanpa Tujuan Penurunan dan cabang tujuan. Penerimaan tidak lewat BPB.
    const pekerjaan = po_jenis === JENIS_PEKERJAAN;
    if (pekerjaan) {
      direksi = true;
      po_tujuan_turun = "";
    } else {
      if (!po_tujuan_turun) {
        throw new Error("Tujuan Penurunan Bahan wajib dipilih.");
      }
      // Aturan sama dengan lookupService.getCabangPabrik type "po-tujuan-turun"
      const [[tujuan]] = await conn.query(
        `SELECT pab_kode FROM tpabrik
         WHERE pab_kode = ?
           AND (pab_kode IN ('HO-', 'P01', 'P02', 'P04') OR pab_kode REGEXP '^K[0-9]{2}$')`,
        [po_tujuan_turun],
      );
      if (!tujuan) throw new Error("Tujuan Penurunan Bahan tidak valid.");
    }

    // Mata uang: USD hanya untuk PO OBAT. Mode edit: mata uang tidak bisa diganti.
    const mataUang = isEdit
      ? mataUangLama
      : String(po_mata_uang || "IDR").toUpperCase();
    if (mataUang !== "IDR" && mataUang !== "USD")
      throw new Error("Mata uang tidak dikenal.");
    if (mataUang === "USD" && po_jenis !== "OBAT")
      throw new Error("Mata uang USD hanya untuk PO jenis OBAT.");
    const kurs = mataUang === "USD" ? Number(po_kurs) || 0 : 0;
    if (mataUang === "USD" && !(kurs > 0))
      throw new Error("Kurs harus diisi untuk PO bermata uang USD.");
    if (isEdit && mataUang === "USD" && Math.abs(kurs - kursLama) > 1e-9) {
      if (adaBpb)
        throw new Error("Kurs tidak bisa diubah: PO sudah punya BPB.");
      if (invKursLama !== "")
        throw new Error(
          `Kurs sudah disesuaikan dengan tagihan ${invKursLama}. Ubah lewat tombol Sesuaikan Kurs Tagihan.`,
        );
      if (!bolehUbahKurs(user, userBuat))
        throw new Error(
          "Hanya pembuat PO atau bagian EDP, AUDIT, DIREKSI yang boleh mengubah kurs.",
        );
    }

    // 2. Tarik / Ganti Nomor Baru Jika Mode Create
    if (!isEdit) {
      const year = tglPO.getFullYear().toString();
      const cjenis = PREFIX_PO[po_jenis];
      const searchPrefix = cjenis + year;
      const [[maxRow]] = await conn.query(
        `SELECT IFNULL(MAX(CAST(RIGHT(po_nomor, 5) AS UNSIGNED)), 0) AS max_val FROM tgarmenpo_hdr WHERE LEFT(po_nomor, 7) = ? FOR UPDATE`,
        [searchPrefix],
      );
      po_nomor =
        searchPrefix +
        String(parseInt(maxRow.max_val, 10) + 1).padStart(5, "0");
    }

    // 3. Validasi detail grid (tiap baris membawa nomor permintaannya)
    const baris = pekerjaan
      ? detail.filter(
          (d) =>
            String(d.Nama || "").trim() !== "" ||
            Number(d.jumlah) ||
            Number(d.harga) ||
            String(d.satuan || "").trim() !== "",
        )
      : detail.filter((d) => d.Nama && Number(d.jumlah || 0) !== 0);

    // PO Pekerjaan: barang free text (belum ada master). Pemetaan ke kolom yang ada:
    // Uraian -> pod_namaext, VOL -> pod_jumlah + pod_qty_ext, SAT -> pod_satuan_ext,
    // HARGA -> pod_harga_ext (harga satuan = harga external karena VOL sama).
    // Kode baris dibuat server (PKJ001, PKJ002, ...) supaya kunci unik detail tetap terpenuhi.
    if (pekerjaan) {
      baris.forEach((d, i) => {
        const no = i + 1;
        const uraian = String(d.Nama || "").trim();
        if (!uraian) throw new Error(`Baris ${no}: Uraian harus diisi.`);
        if (uraian.length > MAX_URAIAN_PEKERJAAN) {
          throw new Error(
            `Baris ${no}: Uraian terlalu panjang (maks. ${MAX_URAIAN_PEKERJAAN} karakter, sekarang ${uraian.length}). Sisanya tulis di Keterangan.`,
          );
        }
        const vol = Math.round(Number(d.jumlah) * 10000) / 10000;
        if (!(vol > 0)) throw new Error(`Baris ${no}: VOL harus lebih dari 0.`);
        const sat = String(d.satuan || "").trim();
        if (!sat) throw new Error(`Baris ${no}: SAT harus diisi.`);
        if (sat.length > 30) {
          throw new Error(`Baris ${no}: SAT maksimal 30 karakter.`);
        }
        const hargaRaw = d.harga;
        if (
          hargaRaw === null ||
          hargaRaw === undefined ||
          hargaRaw === "" ||
          !Number.isFinite(Number(hargaRaw)) ||
          Number(hargaRaw) < 0
        ) {
          throw new Error(
            `Baris ${no}: HARGA harus diisi (isi 0 bila gratis).`,
          );
        }
        d.Kode = `PKJ${String(no).padStart(3, "0")}`;
        d.mbNomor = "";
        d.namaExt = uraian;
        d.jumlah = vol;
        d.qtyExt = vol;
        d.satuanExt = sat;
        d.hargaExt = Number(hargaRaw);
      });
    }
    const totalQty = baris.reduce((s, d) => s + Number(d.jumlah || 0), 0);
    if (!baris.length || totalQty === 0)
      throw new Error("Jumlah kosong semua, belum bisa disimpan.");

    const kunci = new Set();
    const perMb = new Map(); // nomor permintaan -> daftar kode (kosong untuk PO direksi)
    const hargaPerKode = new Map(); // kode sama dalam satu PO harus satu harga
    for (const d of baris) {
      if (direksi) {
        if (d.mbNomor)
          throw new Error(
            "PO permintaan direksi tidak boleh berisi baris dari permintaan pembelian.",
          );
        d.mbNomor = "";
      } else if (!d.mbNomor) {
        throw new Error(
          `Barang ${d.Kode} tidak punya No. Permintaan. Panggil ulang permintaannya.`,
        );
      }
      // PO USD: harga rupiah selalu dihitung server dari harga USD x kurs
      // (harga yang dikirim client untuk baris ini diabaikan)
      if (mataUang === "USD") {
        const usd = Number(d.hargaUsd);
        if (
          d.hargaUsd === "" ||
          d.hargaUsd == null ||
          !Number.isFinite(usd) ||
          usd < 0
        )
          throw new Error(
            `Barang ${d.Kode}: harga USD harus diisi (isi 0 untuk barang gratis).`,
          );
        if (Math.abs(usd * 100 - Math.round(usd * 100)) > 1e-6)
          throw new Error(`Barang ${d.Kode}: harga USD maksimal 2 desimal.`);
        d.hargaUsd = usd;
        const rp = hargaRupiahDariUsd(usd, kurs);
        if (String(d.satuanExt || "").trim() !== "" || Number(d.qtyExt) > 0)
          d.hargaExt = rp;
        else d.harga = rp;
      } else {
        d.hargaUsd = 0;
      }
      const satuanExt = String(d.satuanExt || "")
        .trim()
        .slice(0, 30);
      const qtyExt = Number(d.qtyExt) || 0;
      const hargaExtRaw = Number(d.hargaExt);
      const pakaiExt =
        satuanExt !== "" ||
        qtyExt > 0 ||
        (Number.isFinite(hargaExtRaw) && hargaExtRaw > 0);

      let harga;
      let tandaHarga;
      if (pakaiExt) {
        if (
          !satuanExt ||
          !(qtyExt > 0) ||
          !Number.isFinite(hargaExtRaw) ||
          hargaExtRaw < 0
        ) {
          throw new Error(
            `Barang ${d.Kode}: satuan, qty, dan harga external harus diisi semua (harga 0 untuk barang gratis).`,
          );
        }
        d.satuanExt = satuanExt;
        d.qtyExt = Math.round(qtyExt * 10000) / 10000;
        d.hargaExt = Math.round(hargaExtRaw * 10000) / 10000;
        // Harga per satuan master diturunkan dari total external
        harga =
          Math.round(((d.qtyExt * d.hargaExt) / Number(d.jumlah)) * 1e6) / 1e6;
        tandaHarga = `${satuanExt.toUpperCase()}|${d.hargaExt}`;
      } else {
        const hargaRaw = d.harga;
        if (
          hargaRaw === null ||
          hargaRaw === undefined ||
          hargaRaw === "" ||
          !Number.isFinite(Number(hargaRaw)) ||
          Number(hargaRaw) < 0
        ) {
          throw new Error("Harga harus di isi (isi 0 untuk barang gratis).");
        }
        harga = Math.round(Number(hargaRaw) * 10000) / 10000;
        d.satuanExt = "";
        d.qtyExt = 0;
        d.hargaExt = 0;
        tandaHarga = String(harga);
      }
      d.harga = harga;
      if (hargaPerKode.has(d.Kode) && hargaPerKode.get(d.Kode) !== tandaHarga) {
        throw new Error(
          `Barang ${d.Kode} punya harga berbeda di PO yang sama. Samakan harga untuk kode yang sama.`,
        );
      }
      hargaPerKode.set(d.Kode, tandaHarga);
      const ket = String(d.ket || "").trim();
      if (ket.length > MAX_KET_PO) {
        throw new Error(
          `Spesifikasi barang ${d.Kode} terlalu panjang (maks. ${MAX_KET_PO} karakter, sekarang ${ket.length}).`,
        );
      }
      d.ket = ket;
      const k = `${d.mbNomor}|${d.Kode}`;
      if (kunci.has(k))
        throw new Error(
          direksi
            ? `Barang ${d.Kode} ganda di PO ini.`
            : `Barang ${d.Kode} ganda untuk permintaan ${d.mbNomor}.`,
        );
      kunci.add(k);
      if (!direksi) {
        if (!perMb.has(d.mbNomor)) perMb.set(d.mbNomor, []);
        perMb.get(d.mbNomor).push(d.Kode);
      }
    }

    // Diskon header (Rp atau %), dihitung sebelum PPN.
    // Dicek SETELAH loop di atas, karena d.harga baru final di sana (baris satuan external).
    const discTipe = po_disc_tipe === "P" ? "P" : "N";
    const discNilai = Number(po_disc_nilai) || 0;
    if (discNilai < 0) throw new Error("Diskon tidak boleh negatif.");
    if (discTipe === "P" && discNilai > 100)
      throw new Error("Diskon persen harus antara 0 sampai 100.");
    if (discTipe === "N") {
      const subtotalPo = baris.reduce(
        (s, d) => s + Number(d.jumlah || 0) * Number(d.harga || 0),
        0,
      );
      if (discNilai > Math.round(subtotalPo * 100) / 100)
        throw new Error("Diskon melebihi subtotal PO.");
    }

    // 3b. Tiap permintaan: ada, sejenis dengan PO, barang berasal dari permintaan itu,
    // belum di-close (kecuali yang memang sudah ada di PO ini), dan satu cabang tujuan
    let po_kecab = "";
    for (const [mbNomor, kodes] of perMb) {
      const [[mb]] = await conn.query(
        `SELECT mb_cab, mb_jenis, mb_status FROM tgarmenmintabeli_hdr WHERE mb_nomor = ?`,
        [mbNomor],
      );
      if (!mb) throw new Error(`No. Permintaan ${mbNomor} tidak ada.`);
      if ((po_jenis === "ASET") !== (mb.mb_jenis === "ASET")) {
        throw new Error(
          "Jenis PO tidak sama dengan jenis Permintaan Pembelian.",
        );
      }
      if (
        !mbLama.has(mbNomor) &&
        ["CLOSE", "DICLOSE"].includes(String(mb.mb_status || "").trim())
      ) {
        throw new Error(`No. Permintaan ${mbNomor} sudah di-close.`);
      }

      const [src] = await conn.query(
        `SELECT DISTINCT d.mbd_brg_kode
         FROM tgarmenmintabeli_dtl d
         INNER JOIN tgarmen_brg b ON b.brg_kode = d.mbd_brg_kode
         WHERE d.mbd_nomor = ? AND d.mbd_brg_kode IN (?) AND b.brg_jenis = ?`,
        [mbNomor, kodes, po_jenis],
      );
      if (src.length !== kodes.length) {
        throw new Error(
          `Ada barang yang bukan dari permintaan ${mbNomor} atau beda jenis dengan PO.`,
        );
      }

      // Cabang tujuan ditentukan server dari cabang peminta, bukan dari payload
      const kecab = resolveKecab(mb.mb_cab, po_jenis);
      if (po_kecab && kecab !== po_kecab) {
        throw new Error(
          "Permintaan dengan cabang tujuan berbeda tidak bisa digabung dalam satu PO.",
        );
      }
      po_kecab = kecab;
    }

    // 3c. PO permintaan direksi: barang harus ada di master dan sejenis dengan PO;
    // cabang penerima: Tujuan Turun bila gudang garmen (P02/P04), selain itu dan Aset selalu P04
    if (pekerjaan) {
      po_kecab = ""; // tidak ada cabang tujuan
    } else if (direksi) {
      const kodeUnik = [...new Set(baris.map((d) => d.Kode))];
      const [brg] = await conn.query(
        `SELECT brg_kode FROM tgarmen_brg WHERE brg_kode IN (?) AND brg_jenis = ?`,
        [kodeUnik, po_jenis],
      );
      if (brg.length !== kodeUnik.length) {
        throw new Error(
          "Ada barang yang tidak dikenal atau beda jenis dengan PO.",
        );
      }
      po_kecab =
        po_jenis !== "ASET" && GUDANG_GARMEN.includes(po_tujuan_turun)
          ? po_tujuan_turun
          : KECAB_ASET;
    }
    const mbList = [...perMb.keys()];
    const po_mb_nomor = mbList[0] || ""; // PO direksi: kosong
    // PO yang dibuka lewat pengajuan ubah: hanya isi baris yang boleh berubah
    if (bukaKunciPin) {
      if (String(po_sup_kode) !== supLama) {
        throw new Error(
          "Supplier tidak boleh diubah pada PO yang dibuka lewat pengajuan ubah.",
        );
      }
      const baru = mbList.filter((m) => m && !mbLama.has(m));
      if (baru.length) {
        throw new Error(
          `Tidak boleh menambah permintaan baru pada PO yang dibuka lewat pengajuan ubah (${baru.join(", ")}).`,
        );
      }
    }

    // Kode yang tetap ada di PO tidak boleh dikurangi di bawah qty yang sudah diterima BPB.
    // Kode yang dihapus seluruhnya (barang salah diganti) tetap boleh.
    if (bukaKunciPin) {
      const [bpbKode] = await conn.query(
        `SELECT i.bpbd_brg_kode AS kode, SUM(i.bpbd_jumlah) AS jml
         FROM tgarmenbpb_hdr j
         INNER JOIN tgarmenbpb_dtl i ON i.bpbd_nomor = j.bpb_nomor
         WHERE j.bpb_po_nomor = ?
         GROUP BY i.bpbd_brg_kode`,
        [po_nomor],
      );
      const qtyBaru = new Map();
      for (const d of baris) {
        qtyBaru.set(d.Kode, (qtyBaru.get(d.Kode) || 0) + Number(d.jumlah));
      }
      for (const b of bpbKode) {
        const q = qtyBaru.get(b.kode);
        if (q !== undefined && q + 1e-9 < Number(b.jml)) {
          throw new Error(
            `Barang ${b.kode}: qty PO (${q}) lebih kecil dari qty yang sudah diterima BPB (${Number(b.jml)}).`,
          );
        }
      }
    }

    // 4. Eksekusi Header Upsert
    if (isEdit) {
      await conn.query(
        `UPDATE tgarmenpo_hdr SET po_tanggal=?, po_mb_nomor=?, po_kecab=?, po_tujuan_turun=?, po_ppn=?, po_disc_tipe=?, po_disc_nilai=?, po_ket=?, po_sup_kode=?, po_kurs=?, date_modified=NOW(), user_modified=? WHERE po_nomor=?`,
        [
          po_tanggal,
          po_mb_nomor,
          po_kecab,
          po_tujuan_turun,
          ppnHeader,
          discTipe,
          discNilai,
          po_ket || "",
          po_sup_kode,
          kurs,
          user.kode,
          po_nomor,
        ],
      );
    } else {
      await conn.query(
        `INSERT INTO tgarmenpo_hdr (po_jenis, po_nomor, po_tanggal, po_mb_nomor, po_cab, po_kecab, po_tujuan_turun, po_direksi, po_ppn, po_disc_tipe, po_disc_nilai, po_sup_kode, po_bagian, po_ket, po_mata_uang, po_kurs, date_create, user_create) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [
          po_jenis,
          po_nomor,
          po_tanggal,
          po_mb_nomor,
          user.cabang || "HO-",
          po_kecab,
          po_tujuan_turun,
          direksi ? 1 : 0,
          ppnHeader,
          discTipe,
          discNilai,
          po_sup_kode,
          user.bagian || "",
          po_ket || "",
          mataUang,
          kurs,
          user.kode,
        ],
      );
    }

    // 5. Eksekusi Detail Grid (pod_ppn diisi sama dengan PPN header agar
    // cetak/voucher/uang muka yang membaca per baris tidak berubah)
    await conn.query("DELETE FROM tgarmenpo_dtl WHERE pod_nomor = ?", [
      po_nomor,
    ]);
    let nourut = 0;
    for (const d of baris) {
      nourut++;
      await conn.query(
        `INSERT INTO tgarmenpo_dtl (pod_nomor, pod_mb_nomor, pod_brg_kode, pod_namaext, pod_jumlah, pod_harga, pod_ppn, pod_ket, pod_kegunaan, pod_nourut, pod_satuan_ext, pod_qty_ext, pod_harga_ext, pod_harga_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          po_nomor,
          d.mbNomor,
          d.Kode,
          String(d.namaExt || "")
            .trim()
            .slice(0, 100),
          Number(d.jumlah),
          Number(d.harga),
          ppnHeader,
          d.ket || "",
          d.kegunaan || "",
          nourut,
          d.satuanExt || "",
          Number(d.qtyExt) || 0,
          Number(d.hargaExt) || 0,
          Number(d.hargaUsd) || 0,
        ],
      );
    }

    // Update Status Permintaan & PIN
    if (mbList.length) {
      await conn.query(
        `UPDATE tgarmenmintabeli_hdr SET mb_status=IF(mb_status="","PROSES",mb_status) WHERE mb_nomor IN (?)`,
        [mbList],
      );
    }
    // Permintaan yang dilepas dari PO ini dan tidak dipakai PO lain: kembalikan status
    for (const mbNomor of mbLama) {
      if (perMb.has(mbNomor)) continue;
      await conn.query(
        `UPDATE tgarmenmintabeli_hdr SET mb_status=""
         WHERE mb_nomor=? AND mb_status="PROSES"
           AND NOT EXISTS (SELECT 1 FROM tgarmenpo_dtl WHERE pod_mb_nomor = ?)`,
        [mbNomor, mbNomor],
      );
    }
    // Tahap Permintaan Barang: PR yang masuk PO ini dan PR yang dilepas darinya
    await refreshTahapDariPr(conn, [...mbList, ...mbLama]);
    if (isEdit && pinStatus === "ACC") {
      await conn.query(
        `UPDATE tspk_pin5 SET pin_dipakai="Y" WHERE pin_trs="PO GARMEN" AND pin_nomor=? AND pin_urut=?`,
        [po_nomor, pinUrut],
      );
    }

    // PO dibuka lewat pengajuan ubah: hitung ulang status PO dan permintaannya dari BPB per kode
    if (bukaKunciPin) {
      await refreshStatusBpb(conn, { poNomor: po_nomor, bolehKosong: true });
    }

    await conn.commit();
    return { po_nomor };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// --- SESUAIKAN KURS DENGAN TAGIHAN SUPPLIER (PO OBAT USD, sebelum BPB) ---
const sesuaikanKursTagihan = async (nomor, payload, user) => {
  const kursBaru = Number(payload?.kurs);
  const noInv = String(payload?.noInvoice || "")
    .trim()
    .slice(0, 50);
  const tglInv = payload?.tglInvoice || null;
  const totalTagihan =
    payload?.totalTagihan === "" || payload?.totalTagihan == null
      ? null
      : Number(payload.totalTagihan);
  const konfirmasi = payload?.konfirmasiSelisih === true;

  if (!(kursBaru > 0)) throw new Error("Kurs tagihan harus diisi.");
  if (!noInv) throw new Error("Nomor invoice supplier wajib diisi.");
  if (!tglInv) throw new Error("Tanggal invoice supplier wajib diisi.");
  if (totalTagihan !== null && !Number.isFinite(totalTagihan))
    throw new Error("Total tagihan tidak valid.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[hdr]] = await conn.query(
      `SELECT po_jenis, po_status, po_tanggal, po_mata_uang, po_kurs,
              po_disc_tipe, po_disc_nilai, user_create
       FROM tgarmenpo_hdr WHERE po_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) throw new Error("Nomor tersebut belum ada.");
    if (hdr.po_jenis !== "OBAT" || hdr.po_mata_uang !== "USD")
      throw new Error("Hanya untuk PO OBAT bermata uang USD.");
    if (!bolehUbahKurs(user, hdr.user_create))
      throw new Error(
        "Hanya pembuat PO atau bagian EDP, AUDIT, DIREKSI yang boleh menyesuaikan kurs.",
      );

    const zdtClose = await tutupBukuService.getTanggalTutupBuku();
    if (zdtClose && new Date(hdr.po_tanggal) < zdtClose)
      throw new Error("Periode PO sudah diclose.");
    if (String(hdr.po_status || "").trim() !== "")
      throw new Error(`PO berstatus ${String(hdr.po_status).trim()}.`);

    const [[cek]] = await conn.query(
      `SELECT
         (SELECT COUNT(*) FROM tgarmenbpb_hdr WHERE bpb_po_nomor = ?) AS bpb,
         (SELECT COUNT(*) FROM tvoucher_dtl
           WHERE voud_nota = ? AND voud_type = 'PON') AS voucher`,
      [nomor, nomor],
    );
    if (Number(cek.bpb) > 0)
      throw new Error("PO sudah punya BPB. Kurs tidak bisa disesuaikan.");
    if (Number(cek.voucher) > 0)
      throw new Error("PO sudah dibuatkan Voucher Pembayaran.");

    const [rows] = await conn.query(
      `SELECT pod_nourut, pod_jumlah, pod_harga, pod_harga_usd,
              pod_satuan_ext, pod_qty_ext, pod_harga_ext
       FROM tgarmenpo_dtl WHERE pod_nomor = ? ORDER BY pod_nourut`,
      [nomor],
    );
    if (!rows.length) throw new Error("PO tidak punya detail.");

    let subLama = 0;
    let subBaru = 0;
    const baru = rows.map((r) => {
      const jumlah = Number(r.pod_jumlah) || 0;
      const rp = hargaRupiahDariUsd(r.pod_harga_usd, kursBaru);
      const pakaiExt =
        String(r.pod_satuan_ext || "").trim() !== "" ||
        Number(r.pod_qty_ext) > 0;
      const hargaExt = pakaiExt ? rp : Number(r.pod_harga_ext) || 0;
      const harga = pakaiExt
        ? Math.round(((Number(r.pod_qty_ext) * hargaExt) / jumlah) * 1e6) / 1e6
        : rp;
      subLama += jumlah * (Number(r.pod_harga) || 0);
      subBaru += jumlah * harga;
      return { nourut: r.pod_nourut, harga, hargaExt };
    });

    const net = (sub) => {
      const nilai = Number(hdr.po_disc_nilai) || 0;
      const disc = hdr.po_disc_tipe === "P" ? (sub * nilai) / 100 : nilai;
      return round2(sub - disc);
    };
    const dppLama = net(subLama);
    const dppBaru = net(subBaru);

    // Cocokkan dengan total tagihan (DPP). Selisih > Rp 1 harus dikonfirmasi user.
    if (totalTagihan !== null) {
      const selisih = round2(dppBaru - totalTagihan);
      if (Math.abs(selisih) > 1 && !konfirmasi) {
        await conn.rollback();
        return { perluKonfirmasi: true, dppBaru, totalTagihan, selisih };
      }
    }

    for (const b of baru) {
      await conn.query(
        `UPDATE tgarmenpo_dtl SET pod_harga = ?, pod_harga_ext = ?
         WHERE pod_nomor = ? AND pod_nourut = ?`,
        [b.harga, b.hargaExt, nomor, b.nourut],
      );
    }
    await conn.query(
      `UPDATE tgarmenpo_hdr
       SET po_kurs = ?, po_kurs_inv_nomor = ?, po_kurs_inv_tgl = ?,
           date_modified = NOW(), user_modified = ?
       WHERE po_nomor = ?`,
      [kursBaru, noInv, tglInv, user.kode, nomor],
    );
    await conn.query(
      `INSERT INTO tgarmenpo_kurs_log
         (pkl_po_nomor, pkl_kurs_lama, pkl_kurs_baru, pkl_dpp_lama, pkl_dpp_baru,
          pkl_inv_nomor, pkl_inv_tgl, pkl_total_tagihan, pkl_user, pkl_tgl)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        nomor,
        Number(hdr.po_kurs) || 0,
        kursBaru,
        dppLama,
        dppBaru,
        noInv,
        tglInv,
        totalTagihan,
        user.kode,
      ],
    );

    await conn.commit();
    return {
      po_nomor: nomor,
      kursLama: Number(hdr.po_kurs) || 0,
      kursBaru,
      dppLama,
      dppBaru,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

const getSupplierByKode = async (kode) => {
  const [rows] = await db.query(
    `SELECT sup_kode AS Kode, sup_nama AS Nama, sup_alamat AS Alamat, sup_kota AS Kota
     FROM tsupplier WHERE sup_kode = ? LIMIT 1`,
    [kode],
  );
  if (rows.length === 0) throw new Error("Supplier tidak ditemukan.");
  return rows[0];
};

module.exports = {
  getDetailForm,
  getPermintaanDetail,
  saveData,
  sesuaikanKursTagihan,
  getSupplierByKode,
  refreshStatusBpb,
  getQtyBpbPerMinta,
  BAGIAN_PO_ASET_LIHAT,
  JENIS_TERBATAS,
  KECAB_ASET,
};
