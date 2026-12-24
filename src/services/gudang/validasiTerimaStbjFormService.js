const db = require("../../config/database");
// GUDANG_FG dan FG_MULAI (go-live fase 2) satu sumber dengan aturan SJ
const {
  GUDANG_FG,
  FG_MULAI,
} = require("../garmen/cetakBarcodeKoliFormService");

// ============================================================
// VALIDASI TERIMA STBJ (menu 573) — FORM SERVICE
// Satu dokumen Terima FG (TFG) per STBJ (UNIQUE ktr_kch_nomor).
// Scan hanya divalidasi (tanpa ubah status); status koli baru berubah
// saat simpan, dalam satu transaksi. Fase 1: stok belum bergerak.
// ============================================================

// Gudang jadi yang diterima Gudang FG terpusat (T43; fase 2: garmen dan spanduk).
// MMT/P05 sengaja belum masuk.
const GUDANG_TERIMA = {
  GJ001: "P04",
  GJ002: "P01",
  WH002: "P02",
};
// Garmen: stok gudang jadi dicatat benar di ledger, jadi mutasi = keluar dari
// gudang asal + masuk ke FG. Spanduk: ledger WH002 tidak bermakna (saldo
// negatif, tanpa pemasukan), jadi hanya sisi masuk ke FG.
const GUDANG_DUA_SISI = ["GJ001", "GJ002"];
const TOLERANSI_PCS = 0.001;

const hariIni = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// tkoli_log berkolasi latin1: karakter di luar latin1 diganti "?"
const bersih = (s, max) =>
  String(s || "")
    .replace(/[^\u0000-\u00FF]/g, "?")
    .trim()
    .slice(0, max);

const sama = (a, b) => Math.abs(Number(a) - Number(b)) < TOLERANSI_PCS;

// ─────────────────────────────────────────────
// NOMOR — TFG.{yymm}{00001}
// ─────────────────────────────────────────────
const buatNomorTfg = async (conn, tanggal) => {
  const d = new Date(tanggal);
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const prefix = `TFG.${yy}${mm}`; // 8 karakter
  const [rows] = await conn.query(
    `SELECT IFNULL(MAX(RIGHT(ktr_nomor, 5)), 0) AS jumlah
     FROM tkoli_terima_hdr
     WHERE LEFT(ktr_nomor, 8) = ?
     FOR UPDATE`,
    [prefix],
  );
  return `${prefix}${String(Number(rows[0].jumlah) + 1).padStart(5, "0")}`;
};

const tulisLog = (q, rows) =>
  q.query(
    `INSERT INTO tkoli_log
       (log_koli_id, log_aksi, log_hasil, log_alasan, log_user, log_perangkat)
     VALUES ?`,
    [rows],
  );

// Pcs STBJ saat ini per SPK (live)
const pcsStbjPerSpk = async (q, stbjNomor) => {
  const [rows] = await q.query(
    `SELECT stbjd_spk_nomor AS spk, SUM(stbjd_jumlah) AS pcs
     FROM tstbj_dtl WHERE stbjd_stbj_nomor = ?
     GROUP BY stbjd_spk_nomor`,
    [stbjNomor],
  );
  return new Map(rows.map((r) => [r.spk, Number(r.pcs) || 0]));
};

// ─────────────────────────────────────────────
// HITUNG ULANG STATUS DOKUMEN (PROSES / SELESAI). Panggil di dalam transaksi.
// SELESAI bila semua koli aktif STBJ diterima di dokumen ini. Pcs fisik
// OPSIONAL (hanya untuk melaporkan selisih): kosong = pcs mengikuti STBJ.
// Bila sebuah SPK sudah dilaporkan, snapshot harus = pcs STBJ saat ini dan
// selisihnya harus beralasan.
// ─────────────────────────────────────────────
const hitungStatus = async (conn, hdr) => {
  const [koli] = await conn.query(
    `SELECT koli_spk_nomor AS spk,
            COUNT(*) AS aktif,
            SUM(koli_status = 'DITERIMA_FG' AND koli_ktr_nomor = ?) AS diterima
     FROM tkoli
     WHERE koli_kch_nomor = ? AND koli_status NOT IN ('VOID','HILANG','RUSAK')
     GROUP BY koli_spk_nomor`,
    [hdr.ktr_nomor, hdr.ktr_kch_nomor],
  );
  const [dtl] = await conn.query(
    `SELECT ktd_spk_nomor AS spk, ktd_pcs_stbj, ktd_pcs_fisik, ktd_alasan
     FROM tkoli_terima_dtl WHERE ktd_ktr_nomor = ?`,
    [hdr.ktr_nomor],
  );
  const dtlMap = new Map(dtl.map((d) => [d.spk, d]));
  const live = await pcsStbjPerSpk(conn, hdr.ktr_stbj_nomor);

  let selesai = koli.length > 0;
  for (const k of koli) {
    if (Number(k.diterima) !== Number(k.aktif)) {
      selesai = false;
      break;
    }
    const d = dtlMap.get(k.spk);
    if (d && d.ktd_pcs_fisik !== null) {
      const pcsLive = live.get(k.spk) || 0;
      if (!sama(d.ktd_pcs_stbj, pcsLive)) {
        selesai = false;
        break;
      }
      if (
        !sama(d.ktd_pcs_fisik, pcsLive) &&
        !String(d.ktd_alasan || "").trim()
      ) {
        selesai = false;
        break;
      }
    }
  }

  await conn.query(
    `UPDATE tkoli_terima_hdr
     SET ktr_status = ?, ktr_tgl_selesai = ${selesai ? "IFNULL(ktr_tgl_selesai, NOW())" : "NULL"}
     WHERE ktr_nomor = ?`,
    [selesai ? "SELESAI" : "PROSES", hdr.ktr_nomor],
  );
  return selesai ? "SELESAI" : "PROSES";
};

// ─────────────────────────────────────────────
// MUTASI STOK KE GUDANG FG (ledger tmasterstok_jadi). Panggil di dalam
// transaksi, SETELAH hitungStatus. Idempoten: acuan ledger = nomor TFG.
//  - SELESAI & belum ada baris → catat per SPK + size (qty = STBJ)
//  - bukan SELESAI & ada baris → hapus (pembalikan)
// Gudang asal dibaca dari tstbj_hdr (bukan dari dokumen).
// ─────────────────────────────────────────────
const balikStokFg = async (conn, ktrNomor) => {
  const [[hl]] = await conn.query(
    `SELECT COUNT(*) AS n FROM tkoli
     WHERE koli_ktr_nomor = ? AND koli_status IN ('HILANG','RUSAK')`,
    [ktrNomor],
  );
  if (Number(hl.n) > 0) {
    throw new Error(
      `Dokumen ${ktrNomor} punya koli HILANG/RUSAK. Batalkan dokumen Koreksi FG terkait lebih dulu.`,
    );
  }
  const [r] = await conn.query(
    `DELETE FROM tmasterstok_jadi
     WHERE mst_noreferensi = ? AND mst_gdg_kode IN (?)`,
    [ktrNomor, [GUDANG_FG, ...Object.keys(GUDANG_TERIMA)]],
  );
  return r.affectedRows;
};

const sinkronStokFg = async (conn, hdr, status) => {
  const ktrNomor = hdr.ktr_nomor;
  const [[ada]] = await conn.query(
    `SELECT COUNT(*) AS n FROM tmasterstok_jadi
     WHERE mst_noreferensi = ? AND mst_gdg_kode = ?`,
    [ktrNomor, GUDANG_FG],
  );
  const sudahCatat = Number(ada.n) > 0;

  if (status !== "SELESAI") {
    if (sudahCatat) await balikStokFg(conn, ktrNomor);
    return { dicatat: false, dibalik: sudahCatat };
  }
  if (sudahCatat) return { dicatat: true, dibalik: false }; // sudah ada

  const [[h]] = await conn.query(
    `SELECT stbj_gdg_kode AS gdg FROM tstbj_hdr WHERE stbj_nomor = ?`,
    [hdr.ktr_stbj_nomor],
  );
  if (!h || !GUDANG_TERIMA[h.gdg]) {
    throw new Error("Gudang asal STBJ di luar cakupan Gudang FG.");
  }
  // size dipakai apa adanya dari STBJ (sama dengan yang dipakai trigger STBJ)
  const [baris] = await conn.query(
    `SELECT stbjd_spk_nomor AS spk, stbjd_size AS size, SUM(stbjd_jumlah) AS qty
     FROM tstbj_dtl WHERE stbjd_stbj_nomor = ?
     GROUP BY stbjd_spk_nomor, stbjd_size
     HAVING SUM(stbjd_jumlah) > 0`,
    [hdr.ktr_stbj_nomor],
  );
  if (!baris.length) return { dicatat: false, dibalik: false };

  // SPK legacy dilewati: punya STBJ bertanggal sebelum go-live fase 2
  const [lama] = await conn.query(
    `SELECT DISTINCT d.stbjd_spk_nomor AS spk
     FROM tstbj_dtl d
     INNER JOIN tstbj_hdr x ON x.stbj_nomor = d.stbjd_stbj_nomor
     WHERE d.stbjd_spk_nomor IN (?) AND x.stbj_tanggal < ?`,
    [[...new Set(baris.map((b) => b.spk))], FG_MULAI],
  );
  const legacy = new Set(lama.map((r) => String(r.spk).toUpperCase()));
  const baru = baris.filter((b) => !legacy.has(String(b.spk).toUpperCase()));
  if (!baru.length) return { dicatat: false, dibalik: false };
  baris.length = 0;
  baris.push(...baru);

  const tgl = hariIni();
  const masuk = baris.map((b) => [
    GUDANG_FG,
    b.spk,
    b.size,
    Number(b.qty),
    ktrNomor,
    tgl,
  ]);
  await conn.query(
    `INSERT INTO tmasterstok_jadi
       (mst_gdg_kode, mst_brg_kode, mst_size, mst_stok_in, mst_noreferensi, mst_tanggal)
     VALUES ?`,
    [masuk],
  );
  if (GUDANG_DUA_SISI.includes(h.gdg)) {
    const keluar = baris.map((b) => [
      h.gdg,
      b.spk,
      b.size,
      Number(b.qty),
      ktrNomor,
      tgl,
    ]);
    await conn.query(
      `INSERT INTO tmasterstok_jadi
         (mst_gdg_kode, mst_brg_kode, mst_size, mst_stok_out, mst_noreferensi, mst_tanggal)
       VALUES ?`,
      [keluar],
    );
  }
  return { dicatat: true, dibalik: false };
};

const ambilHdrKunci = async (conn, ktrNomor) => {
  const [rows] = await conn.query(
    `SELECT * FROM tkoli_terima_hdr WHERE ktr_nomor = ? FOR UPDATE`,
    [ktrNomor],
  );
  if (!rows.length) throw new Error("Dokumen Terima FG tidak ditemukan.");
  return rows[0];
};

// ─────────────────────────────────────────────
// DAFTAR STBJ MENUNGGU (untuk StbjSearchModal): {items, total}
// STBJ cakupan yang masih punya koli DIBUAT dan belum terikat dokumen.
// ─────────────────────────────────────────────
const searchStbjMenunggu = async ({ q = "", page = 1, limit = 50 }) => {
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(200, Math.max(1, Number(limit) || 50));
  const like = `%${String(q).trim()}%`;

  const whereSql = `h.stbj_gdg_kode IN (?)
    AND EXISTS (SELECT 1 FROM tkoli k
                WHERE k.koli_stbj_nomor = h.stbj_nomor
                  AND k.koli_status = 'DIBUAT' AND k.koli_ktr_nomor IS NULL)
    AND (h.stbj_nomor LIKE ?
         OR IFNULL(h.stbj_keterangan, '') LIKE ?
         OR EXISTS (SELECT 1 FROM tstbj_dtl x
                    WHERE x.stbjd_stbj_nomor = h.stbj_nomor AND x.stbjd_spk_nomor LIKE ?))`;
  const params = [Object.keys(GUDANG_TERIMA), like, like, like];

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM tstbj_hdr h WHERE ${whereSql}`,
    params,
  );
  const [rows] = await db.query(
    `SELECT
       h.stbj_nomor AS Nomor,
       DATE_FORMAT(h.stbj_tanggal, '%Y-%m-%d') AS Tanggal,
       h.stbj_gdg_kode AS Gudang,
       g.gdg_nama AS GudangNama,
       h.stbj_keterangan AS Keterangan,
       (SELECT COUNT(DISTINCT d.stbjd_spk_nomor) FROM tstbj_dtl d
         WHERE d.stbjd_stbj_nomor = h.stbj_nomor) AS JumlahSpk,
       (SELECT IFNULL(SUM(d.stbjd_koli), 0) FROM tstbj_dtl d
         WHERE d.stbjd_stbj_nomor = h.stbj_nomor) AS TotalKoli,
       (SELECT COUNT(*) FROM tkoli k
         WHERE k.koli_stbj_nomor = h.stbj_nomor AND k.koli_status <> 'VOID') AS KoliQr
     FROM tstbj_hdr h
     LEFT JOIN tgudang g ON g.gdg_kode = h.stbj_gdg_kode
     WHERE ${whereSql}
     ORDER BY h.stbj_tanggal DESC, h.stbj_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, l, (p - 1) * l],
  );
  return {
    items: rows.map((r) => ({
      ...r,
      JumlahSpk: Number(r.JumlahSpk) || 0,
      TotalKoli: Number(r.TotalKoli) || 0,
      KoliQr: Number(r.KoliQr) || 0,
    })),
    total: Number(total) || 0,
  };
};

// ─────────────────────────────────────────────
// MUAT FORM — dokumen (bila ada) + STBJ + ringkasan per SPK + daftar koli.
// Parameter: ktrNomor ATAU stbjNomor.
// ─────────────────────────────────────────────
const muat = async ({ ktrNomor, stbjNomor }) => {
  let hdr = null;
  if (ktrNomor) {
    const [r] = await db.query(
      `SELECT * FROM tkoli_terima_hdr WHERE ktr_nomor = ?`,
      [ktrNomor],
    );
    if (!r.length) throw new Error("Dokumen Terima FG tidak ditemukan.");
    hdr = r[0];
    stbjNomor = hdr.ktr_stbj_nomor;
  }
  if (!stbjNomor) throw new Error("Nomor STBJ atau nomor dokumen wajib diisi.");

  const [[stbj]] = await db.query(
    `SELECT h.stbj_nomor AS nomor,
            DATE_FORMAT(h.stbj_tanggal, '%Y-%m-%d') AS tanggal,
            h.stbj_gdg_kode AS gudang, g.gdg_nama AS gudangNama,
            h.stbj_keterangan AS keterangan
     FROM tstbj_hdr h
     LEFT JOIN tgudang g ON g.gdg_kode = h.stbj_gdg_kode
     WHERE h.stbj_nomor = ?`,
    [stbjNomor],
  );
  if (!stbj) throw new Error("STBJ tidak ditemukan.");
  if (!GUDANG_TERIMA[stbj.gudang]) {
    throw new Error("STBJ ini di luar cakupan penerimaan Gudang FG.");
  }

  const [[cbk]] = await db.query(
    `SELECT kch_nomor FROM tkoli_cetak_hdr WHERE kch_stbj_nomor = ?`,
    [stbjNomor],
  );
  if (!cbk) throw new Error("STBJ ini belum punya koli (dokumen CBK).");

  if (!hdr) {
    const [r] = await db.query(
      `SELECT * FROM tkoli_terima_hdr WHERE ktr_kch_nomor = ?`,
      [cbk.kch_nomor],
    );
    hdr = r[0] || null;
  }
  const ktr = hdr ? hdr.ktr_nomor : null;

  const [koli] = await db.query(
    `SELECT k.koli_id AS koliId, k.koli_spk_nomor AS spk, k.koli_urut AS urut,
            k.koli_status AS status, k.koli_ktr_nomor AS ktrNomor,
            k.koli_user_terima AS userTerima,
            DATE_FORMAT(k.koli_tgl_terima, '%Y-%m-%d %H:%i:%s') AS tglTerima
     FROM tkoli k
     WHERE k.koli_kch_nomor = ?
     ORDER BY k.koli_spk_nomor, k.koli_urut`,
    [cbk.kch_nomor],
  );

  const [dtl] = ktr
    ? await db.query(
        `SELECT ktd_spk_nomor AS spk, ktd_pcs_stbj AS pcsSnapshot,
                ktd_pcs_fisik AS pcsFisik, ktd_alasan AS alasan
         FROM tkoli_terima_dtl WHERE ktd_ktr_nomor = ?`,
        [ktr],
      )
    : [[]];
  const dtlMap = new Map(dtl.map((d) => [d.spk, d]));
  const live = await pcsStbjPerSpk(db, stbjNomor);

  const spkMap = new Map();
  for (const k of koli) {
    if (!spkMap.has(k.spk)) {
      spkMap.set(k.spk, {
        spk: k.spk,
        koliAktif: 0,
        koliDiterima: 0,
        koliVoid: 0,
      });
    }
    const s = spkMap.get(k.spk);
    if (["VOID", "HILANG", "RUSAK"].includes(k.status)) s.koliVoid += 1;
    else {
      s.koliAktif += 1;
      if (k.status === "DITERIMA_FG" && k.ktrNomor === ktr) s.koliDiterima += 1;
    }
  }
  const spk = [...spkMap.values()].map((s) => {
    const d = dtlMap.get(s.spk);
    const pcsStbj = live.get(s.spk) || 0;
    let statusPcs = "BELUM_ISI";
    if (d && d.pcsFisik !== null) {
      if (!sama(d.pcsSnapshot, pcsStbj)) statusPcs = "STBJ_BERUBAH";
      else statusPcs = sama(d.pcsFisik, pcsStbj) ? "SESUAI" : "SELISIH";
    }
    return {
      ...s,
      pcsStbj,
      pcsFisik: d && d.pcsFisik !== null ? Number(d.pcsFisik) : null,
      alasan: d ? d.alasan : null,
      statusPcs,
      bisaIsiPcs: s.koliAktif > 0 && s.koliDiterima === s.koliAktif,
    };
  });

  let userTerimaNama = {};
  const kode = [...new Set(koli.map((k) => k.userTerima).filter(Boolean))];
  if (kode.length) {
    const [u] = await db.query(
      `SELECT user_kode, user_nama FROM tuser WHERE user_kode IN (?)`,
      [kode],
    );
    userTerimaNama = Object.fromEntries(
      u.map((x) => [x.user_kode, x.user_nama]),
    );
  }

  return {
    dokumen: hdr
      ? {
          nomor: hdr.ktr_nomor,
          tanggal: hdr.ktr_tanggal,
          status: hdr.ktr_status,
          cab: hdr.ktr_cab,
          keterangan: hdr.ktr_keterangan,
        }
      : null,
    stbj,
    cbk: cbk.kch_nomor,
    spk,
    koli: koli.map((k) => ({
      ...k,
      userTerimaNama: userTerimaNama[k.userTerima] || k.userTerima || null,
    })),
  };
};

// ─────────────────────────────────────────────
// VALIDASI SCAN — tidak mengubah status koli. Penolakan dicatat (TOLAK).
// Return { ok: true, koli } atau { ok: false, pesan }.
// ─────────────────────────────────────────────
const validasiScan = async ({ stbjNomor, koliId }, user, perangkat = "") => {
  const id = String(koliId || "").trim();
  if (!id) throw new Error("ID koli kosong.");
  if (!stbjNomor) throw new Error("STBJ yang dibuka belum dipilih.");

  const tolak = async (pesan) => {
    await tulisLog(db, [
      [
        bersih(id, 50),
        "TOLAK",
        "TOLAK",
        bersih(pesan, 200),
        user.kode,
        bersih(perangkat, 100),
      ],
    ]);
    return { ok: false, pesan };
  };

  const [rows] = await db.query(
    `SELECT koli_id, koli_stbj_nomor, koli_spk_nomor, koli_urut, koli_status,
            koli_ktr_nomor, koli_user_terima,
            DATE_FORMAT(koli_tgl_terima, '%d-%m-%Y %H:%i') AS tgl
     FROM tkoli WHERE koli_id = ?`,
    [id],
  );
  if (!rows.length) return tolak(`ID koli ${id} tidak dikenal.`);
  const k = rows[0];

  if (k.koli_status === "VOID") return tolak(`Koli ${id} sudah di-VOID.`);
  if (["HILANG", "RUSAK"].includes(k.koli_status))
    return tolak(`Koli ${id} berstatus ${k.koli_status} (koreksi Gudang FG).`);
  if (k.koli_status === "DIMUAT") return tolak(`Koli ${id} sudah dimuat.`);
  if (k.koli_status === "DITERIMA_FG") {
    let nama = k.koli_user_terima || "";
    if (nama) {
      const [u] = await db.query(
        `SELECT user_nama FROM tuser WHERE user_kode = ?`,
        [nama],
      );
      if (u.length && u[0].user_nama) nama = u[0].user_nama;
    }
    return tolak(
      `Koli ${id} sudah diterima${nama ? ` oleh ${nama}` : ""}${k.tgl ? ` pada ${k.tgl}` : ""}` +
        `${k.koli_ktr_nomor ? ` (${k.koli_ktr_nomor})` : ""}.`,
    );
  }
  if (k.koli_stbj_nomor !== stbjNomor) {
    return tolak(
      `Koli ${id} bukan milik STBJ ${stbjNomor} (milik ${k.koli_stbj_nomor}).`,
    );
  }
  if (k.koli_status !== "DIBUAT" || k.koli_ktr_nomor) {
    return tolak(
      `Koli ${id} berstatus ${k.koli_status} dan tidak bisa diterima.`,
    );
  }
  return {
    ok: true,
    koli: { koliId: k.koli_id, spk: k.koli_spk_nomor, urut: k.koli_urut },
  };
};

// ─────────────────────────────────────────────
// SIMPAN — atomik. Membuat dokumen bila belum ada, atau melanjutkan yang PROSES.
// Satu koli gagal → seluruh simpan ditolak.
// ─────────────────────────────────────────────
const simpan = async (payload, user, perangkat = "") => {
  const stbjNomor = String(payload.stbjNomor || "").trim();
  const ids = [
    ...new Set(
      (payload.koliIds || []).map((x) => String(x).trim()).filter(Boolean),
    ),
  ];
  if (!stbjNomor) throw new Error("STBJ belum dipilih.");
  if (!ids.length) throw new Error("Belum ada koli yang di-scan.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[stbj]] = await conn.query(
      `SELECT stbj_nomor, stbj_gdg_kode FROM tstbj_hdr WHERE stbj_nomor = ? FOR UPDATE`,
      [stbjNomor],
    );
    if (!stbj) throw new Error("STBJ tidak ditemukan.");
    const cab = GUDANG_TERIMA[stbj.stbj_gdg_kode];
    if (!cab) throw new Error("STBJ ini di luar cakupan penerimaan Gudang FG.");

    const [[cbk]] = await conn.query(
      `SELECT kch_nomor FROM tkoli_cetak_hdr WHERE kch_stbj_nomor = ? FOR UPDATE`,
      [stbjNomor],
    );
    if (!cbk) throw new Error("STBJ ini belum punya koli (dokumen CBK).");

    const [koli] = await conn.query(
      `SELECT koli_id, koli_stbj_nomor, koli_spk_nomor, koli_status, koli_ktr_nomor
       FROM tkoli WHERE koli_id IN (?) FOR UPDATE`,
      [ids],
    );
    if (koli.length !== ids.length)
      throw new Error("Sebagian ID koli tidak ditemukan.");
    const bermasalah = koli.filter(
      (k) =>
        k.koli_stbj_nomor !== stbjNomor ||
        k.koli_status !== "DIBUAT" ||
        k.koli_ktr_nomor,
    );
    if (bermasalah.length) {
      throw new Error(
        `Simpan ditolak, koli berikut sudah berubah: ${bermasalah
          .map((k) => `${k.koli_id} (${k.koli_status})`)
          .join(", ")}. Scan ulang daftar koli.`,
      );
    }

    const [existing] = await conn.query(
      `SELECT * FROM tkoli_terima_hdr WHERE ktr_kch_nomor = ? FOR UPDATE`,
      [cbk.kch_nomor],
    );
    let hdr = existing[0];
    if (!hdr) {
      const tanggal = hariIni();
      const nomor = await buatNomorTfg(conn, tanggal);
      await conn.query(
        `INSERT INTO tkoli_terima_hdr
           (ktr_nomor, ktr_tanggal, ktr_kch_nomor, ktr_stbj_nomor, ktr_cab,
            ktr_status, ktr_keterangan, user_create)
         VALUES (?, ?, ?, ?, ?, 'PROSES', ?, ?)`,
        [
          nomor,
          tanggal,
          cbk.kch_nomor,
          stbjNomor,
          cab,
          bersih(payload.keterangan, 200) || null,
          user.kode,
        ],
      );
      hdr = {
        ktr_nomor: nomor,
        ktr_kch_nomor: cbk.kch_nomor,
        ktr_stbj_nomor: stbjNomor,
      };
    } else {
      await conn.query(
        `UPDATE tkoli_terima_hdr SET user_edit = ?, date_edit = NOW() WHERE ktr_nomor = ?`,
        [user.kode, hdr.ktr_nomor],
      );
    }

    const [upd] = await conn.query(
      `UPDATE tkoli
       SET koli_status = 'DITERIMA_FG', koli_ktr_nomor = ?,
           koli_user_terima = ?, koli_tgl_terima = NOW()
       WHERE koli_id IN (?) AND koli_status = 'DIBUAT' AND koli_ktr_nomor IS NULL`,
      [hdr.ktr_nomor, user.kode, ids],
    );
    if (upd.affectedRows !== ids.length) {
      throw new Error("Status koli berubah saat disimpan. Scan ulang.");
    }

    // Baris detail per SPK (snapshot pcs STBJ); yang sudah ada tidak ditimpa
    const live = await pcsStbjPerSpk(conn, stbjNomor);
    const spkList = [...new Set(koli.map((k) => k.koli_spk_nomor))];
    await conn.query(
      `INSERT IGNORE INTO tkoli_terima_dtl (ktd_ktr_nomor, ktd_spk_nomor, ktd_pcs_stbj)
       VALUES ?`,
      [spkList.map((s) => [hdr.ktr_nomor, s, live.get(s) || 0])],
    );

    await tulisLog(
      conn,
      ids.map((id) => [
        id,
        "TERIMA",
        "OK",
        hdr.ktr_nomor,
        user.kode,
        bersih(perangkat, 100),
      ]),
    );

    const status = await hitungStatus(conn, hdr);
    await sinkronStokFg(conn, hdr, status);
    await conn.commit();
    return { ktrNomor: hdr.ktr_nomor, status, jumlah: ids.length };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────
// PCS FISIK per SPK (opsi A). Hanya bila semua koli aktif SPK sudah diterima
// di dokumen ini. Selisih terhadap pcs STBJ saat ini wajib beralasan.
// ─────────────────────────────────────────────
const simpanPcsFisik = async (payload, user, perangkat = "") => {
  const ktrNomor = String(payload.ktrNomor || "").trim();
  const spk = String(payload.spk || "").trim();
  const pcs = Number(payload.pcsFisik);
  const alasan = bersih(payload.alasan, 200);
  if (!ktrNomor || !spk) throw new Error("Dokumen dan SPK wajib diisi.");
  if (!Number.isFinite(pcs) || pcs < 0)
    throw new Error("Pcs fisik tidak valid.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hdr = await ambilHdrKunci(conn, ktrNomor);

    const [[k]] = await conn.query(
      `SELECT COUNT(*) AS aktif,
              SUM(koli_status = 'DITERIMA_FG' AND koli_ktr_nomor = ?) AS diterima
       FROM tkoli
       WHERE koli_kch_nomor = ? AND koli_spk_nomor = ? AND koli_status NOT IN ('VOID','HILANG','RUSAK')
       FOR UPDATE`,
      [ktrNomor, hdr.ktr_kch_nomor, spk],
    );
    if (!Number(k.aktif)) throw new Error(`SPK ${spk} tidak punya koli aktif.`);
    if (Number(k.diterima) !== Number(k.aktif)) {
      throw new Error(
        `Pcs fisik SPK ${spk} baru bisa diisi setelah semua koli SPK ini diterima.`,
      );
    }

    const live = (await pcsStbjPerSpk(conn, hdr.ktr_stbj_nomor)).get(spk) || 0;
    const selisih = !sama(pcs, live);
    if (selisih && alasan.length < 5) {
      throw new Error(
        `Pcs fisik (${pcs}) berbeda dari pcs STBJ (${live}). Alasan wajib diisi (minimal 5 karakter).`,
      );
    }

    const [upd] = await conn.query(
      `UPDATE tkoli_terima_dtl
       SET ktd_pcs_fisik = ?, ktd_pcs_stbj = ?, ktd_alasan = ?
       WHERE ktd_ktr_nomor = ? AND ktd_spk_nomor = ?`,
      [pcs, live, selisih ? alasan : null, ktrNomor, spk],
    );
    if (!upd.affectedRows)
      throw new Error(`Baris SPK ${spk} tidak ada di dokumen ini.`);

    await tulisLog(conn, [
      [
        bersih(`${hdr.ktr_kch_nomor}|${spk}`, 50),
        "PCS_FISIK",
        "OK",
        bersih(
          `fisik=${pcs}; stbj=${live}${selisih ? `; ${alasan}` : ""}`,
          200,
        ),
        user.kode,
        bersih(perangkat, 100),
      ],
    ]);

    const status = await hitungStatus(conn, hdr);
    await sinkronStokFg(conn, hdr, status);
    await conn.commit();
    return { ktrNomor, spk, selisih, pcsStbj: live, status };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────
// BATAL TERIMA — lepas koli tertentu dari dokumen (salah scan). Alasan wajib.
// Pcs fisik SPK terdampak dikosongkan (syaratnya semua koli SPK diterima).
// ─────────────────────────────────────────────
const batalTerima = async (payload, user, perangkat = "") => {
  const ktrNomor = String(payload.ktrNomor || "").trim();
  const ids = [
    ...new Set(
      (payload.koliIds || []).map((x) => String(x).trim()).filter(Boolean),
    ),
  ];
  const alasan = bersih(payload.alasan, 200);
  if (!ktrNomor) throw new Error("Dokumen wajib diisi.");
  if (!ids.length) throw new Error("Pilih koli yang akan dibatalkan.");
  if (alasan.length < 5)
    throw new Error("Alasan wajib diisi (minimal 5 karakter).");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hdr = await ambilHdrKunci(conn, ktrNomor);

    const [koli] = await conn.query(
      `SELECT koli_id, koli_spk_nomor FROM tkoli
       WHERE koli_id IN (?) AND koli_ktr_nomor = ? AND koli_status = 'DITERIMA_FG'
       FOR UPDATE`,
      [ids, ktrNomor],
    );
    if (koli.length !== ids.length) {
      throw new Error(
        "Sebagian koli bukan berstatus DITERIMA_FG pada dokumen ini.",
      );
    }

    await conn.query(
      `UPDATE tkoli
       SET koli_status = 'DIBUAT', koli_ktr_nomor = NULL,
           koli_user_terima = NULL, koli_tgl_terima = NULL
       WHERE koli_id IN (?)`,
      [ids],
    );
    const spkList = [...new Set(koli.map((k) => k.koli_spk_nomor))];
    await conn.query(
      `UPDATE tkoli_terima_dtl SET ktd_pcs_fisik = NULL, ktd_alasan = NULL
       WHERE ktd_ktr_nomor = ? AND ktd_spk_nomor IN (?)`,
      [ktrNomor, spkList],
    );
    await tulisLog(
      conn,
      ids.map((id) => [
        id,
        "BATAL_TRM",
        "OK",
        alasan,
        user.kode,
        bersih(perangkat, 100),
      ]),
    );
    await conn.query(
      `UPDATE tkoli_terima_hdr SET user_edit = ?, date_edit = NOW() WHERE ktr_nomor = ?`,
      [user.kode, ktrNomor],
    );

    const status = await hitungStatus(conn, hdr);
    await sinkronStokFg(conn, hdr, status);
    await conn.commit();
    return { ktrNomor, status, jumlah: ids.length };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────
// HAPUS DOKUMEN — semua koli kembali DIBUAT, pcs fisik hilang (riwayat di log).
// ─────────────────────────────────────────────
const hapus = async (payload, user, perangkat = "") => {
  const ktrNomor = String(payload.ktrNomor || "").trim();
  const alasan = bersih(payload.alasan, 150);
  if (!ktrNomor) throw new Error("Dokumen wajib diisi.");
  if (alasan.length < 5)
    throw new Error("Alasan wajib diisi (minimal 5 karakter).");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await ambilHdrKunci(conn, ktrNomor);
    await balikStokFg(conn, ktrNomor); // stok FG dibalik sebelum dokumen hilang

    const [koli] = await conn.query(
      `SELECT koli_id FROM tkoli WHERE koli_ktr_nomor = ? FOR UPDATE`,
      [ktrNomor],
    );
    if (koli.length) {
      const ids = koli.map((k) => k.koli_id);
      await conn.query(
        `UPDATE tkoli
         SET koli_status = 'DIBUAT', koli_ktr_nomor = NULL,
             koli_user_terima = NULL, koli_tgl_terima = NULL
         WHERE koli_id IN (?) AND koli_status = 'DITERIMA_FG'`,
        [ids],
      );
      await tulisLog(
        conn,
        ids.map((id) => [
          id,
          "BATAL_TRM",
          "OK",
          bersih(`HAPUS ${ktrNomor}: ${alasan}`, 200),
          user.kode,
          bersih(perangkat, 100),
        ]),
      );
    }
    await conn.query(`DELETE FROM tkoli_terima_dtl WHERE ktd_ktr_nomor = ?`, [
      ktrNomor,
    ]);
    await conn.query(`DELETE FROM tkoli_terima_hdr WHERE ktr_nomor = ?`, [
      ktrNomor,
    ]);

    await conn.commit();
    return { ktrNomor, koliDilepas: koli.length };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = {
  GUDANG_FG,
  GUDANG_TERIMA,
  searchStbjMenunggu,
  muat,
  validasiScan,
  simpan,
  simpanPcsFisik,
  batalTerima,
  hapus,
};
