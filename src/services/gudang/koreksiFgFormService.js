const db = require("../../config/database");
const {
  GUDANG_FG,
  FG_MULAI,
} = require("../garmen/cetakBarcodeKoliFormService");

// ============================================================
// KOREKSI FG (menu 575) — FORM SERVICE
// Dokumen KFG: DRAFT -> DISETUJUI (atau BATAL).
//  - KOLI   : koli hilang/rusak (status koli jadi HILANG/RUSAK) + pcs keluar
//  - OPNAME : selisih pcs per SPK + size (tanpa koli), boleh + atau -
// Ledger tmasterstok_jadi (GFG01) HANYA ditulis saat DISETUJUI, acuan = nomor KFG.
// Batal dokumen DISETUJUI = hapus baris ledger berdasarkan acuan + koli dikembalikan.
// kfd_pcs bertanda: + = stok_in, - = stok_out (nilai ledger tidak pernah negatif).
// ============================================================

const JENIS = ["KOLI", "OPNAME"];
const STATUS_KOLI_BARU = ["HILANG", "RUSAK"];
const TOLERANSI = 0.001;

const hariIni = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// tabel berkolasi latin1: karakter di luar latin1 diganti "?"
const bersih = (s, max) =>
  String(s || "")
    .replace(/[^\u0000-ÿ]/g, "?")
    .trim()
    .slice(0, max);

const num = (v) => (v === null || v === undefined ? 0 : Number(v));
const kunci = (spk, size) =>
  `${String(spk).trim().toUpperCase()}|${String(size).trim().toUpperCase()}`;

// ─────────────────────────────────────────────
// NOMOR — KFG.{yymm}{00001}
// ─────────────────────────────────────────────
const buatNomorKfg = async (conn, tanggal) => {
  const d = new Date(tanggal);
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const prefix = `KFG.${yy}${mm}`; // 8 karakter
  const [rows] = await conn.query(
    `SELECT IFNULL(MAX(RIGHT(kfg_nomor, 5)), 0) AS jumlah
     FROM tkoreksi_fg_hdr
     WHERE LEFT(kfg_nomor, 8) = ?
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

const barisLog = (id, aksi, hasil, alasan, user, perangkat) => [
  bersih(id, 50),
  aksi,
  hasil,
  bersih(alasan, 200),
  bersih(user, 30),
  bersih(perangkat, 100),
];

// ─────────────────────────────────────────────
// DATA DASAR
// ─────────────────────────────────────────────

// Stok ledger GFG01 per SPK + size → Map(kunci → {spk,size,stok})
const stokLedger = async (q, spkList) => {
  if (!spkList.length) return new Map();
  const [rows] = await q.query(
    `SELECT mst_brg_kode AS spk, mst_size AS size,
            SUM(IFNULL(mst_stok_in, 0) - IFNULL(mst_stok_out, 0)) AS stok
     FROM tmasterstok_jadi
     WHERE mst_gdg_kode = ? AND mst_brg_kode IN (?)
     GROUP BY mst_brg_kode, mst_size`,
    [GUDANG_FG, spkList],
  );
  return new Map(
    rows.map((r) => [kunci(r.spk, r.size), { ...r, stok: num(r.stok) }]),
  );
};

// Pcs yang sudah dipesan SJ GFG01 yang belum di-approve → Map(kunci → pcs)
const reservasiSj = async (q, spkList) => {
  if (!spkList.length) return new Map();
  const [rows] = await q.query(
    `SELECT d.sjd_spk_nomor AS spk, d.sjd_ukuran AS size, SUM(d.sjd_jumlah) AS pcs
     FROM tsj_dtl d
     INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
     WHERE h.sj_gdg_kode = ? AND h.sj_approve = 0 AND d.sjd_spk_nomor IN (?)
     GROUP BY d.sjd_spk_nomor, d.sjd_ukuran`,
    [GUDANG_FG, spkList],
  );
  return new Map(rows.map((r) => [kunci(r.spk, r.size), num(r.pcs)]));
};

const hppSnapshot = async (q, spkList) => {
  if (!spkList.length) return new Map();
  const [rows] = await q.query(
    `SELECT brg_kode, brg_hpp FROM tbarang WHERE brg_kode IN (?)`,
    [spkList],
  );
  return new Map(
    rows.map((r) => [String(r.brg_kode).toUpperCase(), num(r.brg_hpp)]),
  );
};

// Syarat koli boleh dikoreksi. Kembalikan alasan penolakan atau null.
// kfgAbaikan = nomor KFG yang sedang disimpan/disetujui (tidak dihitung "dokumen lain").
const alasanKoliTolak = async (q, k, kfgAbaikan) => {
  if (!k) return "Koli tidak ditemukan.";
  if (k.koli_status !== "DITERIMA_FG")
    return `Koli ${k.koli_id} berstatus ${k.koli_status}, bukan DITERIMA_FG.`;

  const [[trm]] = await q.query(
    `SELECT ktr_status FROM tkoli_terima_hdr WHERE ktr_nomor = ?`,
    [k.koli_ktr_nomor],
  );
  if (!trm || trm.ktr_status !== "SELESAI")
    return `Koli ${k.koli_id}: dokumen terima ${k.koli_ktr_nomor || "-"} belum SELESAI (stok belum masuk Gudang FG).`;

  const [sc] = await q.query(
    `SELECT ssc_sj_nomor FROM tsj_scan WHERE ssc_koli_id = ? LIMIT 1`,
    [k.koli_id],
  );
  if (sc.length)
    return `Koli ${k.koli_id} sudah di-scan muat pada SJ ${sc[0].ssc_sj_nomor}.`;

  const [lain] = await q.query(
    `SELECT h.kfg_nomor
     FROM tkoreksi_fg_koli kk
     INNER JOIN tkoreksi_fg_hdr h ON h.kfg_nomor = kk.kfk_kfg_nomor
     WHERE kk.kfk_koli_id = ? AND h.kfg_status IN ('DRAFT','DISETUJUI')
       AND h.kfg_nomor <> ?
     LIMIT 1`,
    [k.koli_id, kfgAbaikan || ""],
  );
  if (lain.length)
    return `Koli ${k.koli_id} sudah ada di dokumen koreksi ${lain[0].kfg_nomor}.`;
  return null;
};

const ambilHdrKunci = async (conn, nomor) => {
  const [r] = await conn.query(
    `SELECT * FROM tkoreksi_fg_hdr WHERE kfg_nomor = ? FOR UPDATE`,
    [nomor],
  );
  if (!r.length) throw new Error(`Dokumen ${nomor} tidak ditemukan.`);
  return r[0];
};

// Kunci tspk (urut) lalu tkoli (urut) — serial terhadap approve SJ & koreksi lain.
const kunciBarisTerkait = async (conn, spkList, koliIds) => {
  if (spkList.length)
    await conn.query(
      `SELECT spk_nomor FROM tspk WHERE spk_nomor IN (?) ORDER BY spk_nomor FOR UPDATE`,
      [[...spkList].sort()],
    );
  if (!koliIds.length) return [];
  const [rows] = await conn.query(
    `SELECT koli_id, koli_spk_nomor, koli_status, koli_ktr_nomor
     FROM tkoli WHERE koli_id IN (?) ORDER BY koli_id FOR UPDATE`,
    [koliIds],
  );
  return rows;
};

// ─────────────────────────────────────────────
// LOOKUP
// ─────────────────────────────────────────────

// SPK yang punya ledger GFG01 (stok > 0 bila hanya yang ada stok).
const cariSpk = async ({ q = "", page = 1, limit = 50 }) => {
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(200, Math.max(1, Number(limit) || 50));
  const like = `%${String(q).trim()}%`;
  const [rows] = await db.query(
    `SELECT m.mst_brg_kode AS spk, s.spk_nama AS nama,
            SUM(IFNULL(m.mst_stok_in, 0) - IFNULL(m.mst_stok_out, 0)) AS stok
     FROM tmasterstok_jadi m
     LEFT JOIN tspk s ON s.spk_nomor = m.mst_brg_kode
     WHERE m.mst_gdg_kode = ?
       AND (m.mst_brg_kode LIKE ? OR IFNULL(s.spk_nama, '') LIKE ?)
     GROUP BY m.mst_brg_kode, s.spk_nama
     ORDER BY m.mst_brg_kode DESC
     LIMIT ? OFFSET ?`,
    [GUDANG_FG, like, like, l, (p - 1) * l],
  );
  const [[t]] = await db.query(
    `SELECT COUNT(DISTINCT m.mst_brg_kode) AS total
     FROM tmasterstok_jadi m
     LEFT JOIN tspk s ON s.spk_nomor = m.mst_brg_kode
     WHERE m.mst_gdg_kode = ?
       AND (m.mst_brg_kode LIKE ? OR IFNULL(s.spk_nama, '') LIKE ?)`,
    [GUDANG_FG, like, like],
  );
  return {
    items: rows.map((r) => ({ spk: r.spk, nama: r.nama, stok: num(r.stok) })),
    total: num(t.total),
  };
};

// Stok per size satu SPK + pesanan SJ + HPP (untuk grid pcs).
const stokSpk = async (spkNomor) => {
  const spk = String(spkNomor || "").trim();
  if (!spk) throw new Error("SPK wajib diisi.");
  const stok = await stokLedger(db, [spk]);
  const resv = await reservasiSj(db, [spk]);
  const hpp = await hppSnapshot(db, [spk]);
  const [[s]] = await db.query(
    `SELECT spk_nama FROM tspk WHERE spk_nomor = ?`,
    [spk],
  );
  return {
    spk,
    nama: s ? s.spk_nama : null,
    hpp: hpp.get(spk.toUpperCase()) || 0,
    size: [...stok.values()]
      .map((r) => ({
        size: r.size,
        stok: r.stok,
        dipesanSj: resv.get(kunci(spk, r.size)) || 0,
      }))
      .sort((a, b) => String(a.size).localeCompare(String(b.size))),
  };
};

// Koli yang boleh dikoreksi (opsional filter SPK / teks). kfgNomor = dokumen yang sedang diedit.
const koliTersedia = async ({ spk = "", q = "", kfgNomor = "" }) => {
  const params = [FG_MULAI, kfgNomor];
  let filter = "";
  if (String(spk).trim()) {
    filter += " AND k.koli_spk_nomor = ?";
    params.push(String(spk).trim());
  }
  if (String(q).trim()) {
    filter += " AND (k.koli_id LIKE ? OR k.koli_stbj_nomor LIKE ?)";
    params.push(`%${String(q).trim()}%`, `%${String(q).trim()}%`);
  }
  const [rows] = await db.query(
    `SELECT k.koli_id AS koliId, k.koli_spk_nomor AS spk, k.koli_urut AS urut,
            k.koli_stbj_nomor AS stbj, k.koli_ktr_nomor AS ktrNomor
     FROM tkoli k
     INNER JOIN tkoli_terima_hdr t
             ON t.ktr_nomor = k.koli_ktr_nomor AND t.ktr_status = 'SELESAI'
     WHERE k.koli_status = 'DITERIMA_FG'
       AND t.ktr_tanggal >= ?
       AND NOT EXISTS (SELECT 1 FROM tsj_scan s WHERE s.ssc_koli_id = k.koli_id)
       AND NOT EXISTS (
         SELECT 1 FROM tkoreksi_fg_koli kk
         INNER JOIN tkoreksi_fg_hdr h ON h.kfg_nomor = kk.kfk_kfg_nomor
         WHERE kk.kfk_koli_id = k.koli_id AND h.kfg_status IN ('DRAFT','DISETUJUI')
           AND h.kfg_nomor <> ?)
       ${filter}
     ORDER BY k.koli_spk_nomor, k.koli_urut
     LIMIT 500`,
    params,
  );
  return rows;
};

// ─────────────────────────────────────────────
// MUAT DOKUMEN
// ─────────────────────────────────────────────
const muat = async ({ nomor }) => {
  const kfg = String(nomor || "").trim();
  if (!kfg) throw new Error("Nomor dokumen wajib diisi.");
  const [h] = await db.query(
    `SELECT kfg_nomor AS nomor, DATE_FORMAT(kfg_tanggal, '%Y-%m-%d') AS tanggal,
            kfg_jenis AS jenis, kfg_status AS status, kfg_keterangan AS keterangan,
            user_create AS userCreate, user_setuju AS userSetuju,
            tgl_setuju AS tglSetuju, user_batal AS userBatal, tgl_batal AS tglBatal,
            kfg_alasan_batal AS alasanBatal
     FROM tkoreksi_fg_hdr WHERE kfg_nomor = ?`,
    [kfg],
  );
  if (!h.length) throw new Error(`Dokumen ${kfg} tidak ditemukan.`);

  const [dtl] = await db.query(
    `SELECT d.kfd_spk_nomor AS spk, s.spk_nama AS nama, d.kfd_size AS size,
            d.kfd_stok_sebelum AS stokSebelum, d.kfd_pcs AS pcs,
            d.kfd_hpp AS hpp, d.kfd_alasan AS alasan
     FROM tkoreksi_fg_dtl d
     LEFT JOIN tspk s ON s.spk_nomor = d.kfd_spk_nomor
     WHERE d.kfd_kfg_nomor = ?
     ORDER BY d.kfd_spk_nomor, d.kfd_size`,
    [kfg],
  );
  const [koli] = await db.query(
    `SELECT kk.kfk_koli_id AS koliId, kk.kfk_spk_nomor AS spk,
            k.koli_urut AS urut, kk.kfk_status_lama AS statusLama,
            kk.kfk_status_baru AS statusBaru, k.koli_status AS statusSekarang
     FROM tkoreksi_fg_koli kk
     LEFT JOIN tkoli k ON k.koli_id = kk.kfk_koli_id
     WHERE kk.kfk_kfg_nomor = ?
     ORDER BY kk.kfk_spk_nomor, k.koli_urut`,
    [kfg],
  );

  // Selama DRAFT: stok & pesanan SJ ditampilkan live (belum tersimpan di detail)
  const dok = h[0];
  let live = [];
  if (dok.status === "DRAFT" && dtl.length) {
    const spkList = [...new Set(dtl.map((d) => d.spk))];
    const stok = await stokLedger(db, spkList);
    const resv = await reservasiSj(db, spkList);
    live = dtl.map((d) => ({
      spk: d.spk,
      size: d.size,
      stok: stok.has(kunci(d.spk, d.size))
        ? stok.get(kunci(d.spk, d.size)).stok
        : null,
      dipesanSj: resv.get(kunci(d.spk, d.size)) || 0,
    }));
  }
  return {
    dokumen: dok,
    detail: dtl.map((d) => ({
      ...d,
      stokSebelum: d.stokSebelum === null ? null : num(d.stokSebelum),
      pcs: num(d.pcs),
      hpp: num(d.hpp),
    })),
    koli,
    live,
  };
};

// ─────────────────────────────────────────────
// SIMPAN (baru / ubah) — hanya saat DRAFT. Ledger belum disentuh.
// payload: { nomor?, jenis, keterangan, detail:[{spk,size,pcs,alasan}], koli:[{koliId,status}] }
// ─────────────────────────────────────────────
const normalisasi = (payload) => {
  const jenis = String(payload.jenis || "").toUpperCase();
  if (!JENIS.includes(jenis)) throw new Error("Jenis koreksi tidak valid.");
  const keterangan = bersih(payload.keterangan, 200);
  if (keterangan.length < 5)
    throw new Error("Keterangan wajib diisi (minimal 5 karakter).");

  const detail = [];
  const sudah = new Set();
  for (const d of payload.detail || []) {
    const spk = String(d.spk || "").trim();
    const size = String(d.size || "").trim();
    const pcs = Number(d.pcs);
    if (!spk || !size)
      throw new Error("SPK dan size wajib diisi pada setiap baris.");
    if (!Number.isFinite(pcs) || Math.abs(pcs) < TOLERANSI)
      throw new Error(`Pcs ${spk} ${size} harus diisi dan tidak boleh 0.`);
    if (jenis === "KOLI" && pcs > 0)
      throw new Error(
        `Koreksi koli hanya mengurangi stok (pcs ${spk} ${size} harus negatif).`,
      );
    const k = kunci(spk, size);
    if (sudah.has(k)) throw new Error(`Baris ${spk} ${size} dobel.`);
    sudah.add(k);
    detail.push({ spk, size, pcs, alasan: bersih(d.alasan, 200) });
  }
  if (!detail.length) throw new Error("Detail koreksi belum diisi.");
  if (jenis === "OPNAME" && detail.some((d) => d.alasan.length < 5))
    throw new Error(
      "Alasan setiap baris opname wajib diisi (minimal 5 karakter).",
    );

  const koli = [];
  const idSudah = new Set();
  for (const k of payload.koli || []) {
    const koliId = String(k.koliId || "").trim();
    const status = String(k.status || "").toUpperCase();
    if (!koliId) continue;
    if (!STATUS_KOLI_BARU.includes(status))
      throw new Error(`Status koli ${koliId} harus HILANG atau RUSAK.`);
    if (idSudah.has(koliId)) throw new Error(`Koli ${koliId} dobel.`);
    idSudah.add(koliId);
    koli.push({ koliId, status });
  }
  if (jenis === "OPNAME" && koli.length)
    throw new Error("Koreksi opname tidak memakai koli.");
  if (jenis === "KOLI" && !koli.length)
    throw new Error("Pilih minimal satu koli.");
  return { jenis, keterangan, detail, koli };
};

// Pastikan setiap SPK koli terwakili di detail (pcs keluar > 0) dan sebaliknya.
const cekKeselarasanKoli = (jenis, detail, koliRows) => {
  if (jenis !== "KOLI") return;
  const spkKoli = new Set(
    koliRows.map((k) => String(k.koli_spk_nomor).toUpperCase()),
  );
  const spkDtl = new Set(detail.map((d) => String(d.spk).toUpperCase()));
  for (const s of spkKoli)
    if (!spkDtl.has(s))
      throw new Error(
        `SPK ${s} punya koli terpilih tapi belum ada pcs keluar.`,
      );
  for (const s of spkDtl)
    if (!spkKoli.has(s))
      throw new Error(`SPK ${s} ada di detail tapi tidak ada koli terpilih.`);
};

const simpan = async (payload, user, perangkat = "") => {
  const data = normalisasi(payload);
  const nomorLama = String(payload.nomor || "").trim();

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    let nomor = nomorLama;
    if (nomorLama) {
      const hdr = await ambilHdrKunci(conn, nomorLama);
      if (hdr.kfg_status !== "DRAFT")
        throw new Error(
          `Dokumen ${nomorLama} berstatus ${hdr.kfg_status}, tidak bisa diubah.`,
        );
      if (hdr.kfg_jenis !== data.jenis)
        throw new Error("Jenis dokumen tidak bisa diubah.");
      await conn.query(
        `UPDATE tkoreksi_fg_hdr
         SET kfg_keterangan = ?, user_edit = ?, date_edit = NOW()
         WHERE kfg_nomor = ?`,
        [data.keterangan, bersih(user.kode, 30), nomorLama],
      );
      await conn.query(`DELETE FROM tkoreksi_fg_dtl WHERE kfd_kfg_nomor = ?`, [
        nomorLama,
      ]);
      await conn.query(`DELETE FROM tkoreksi_fg_koli WHERE kfk_kfg_nomor = ?`, [
        nomorLama,
      ]);
    } else {
      nomor = await buatNomorKfg(conn, hariIni());
      await conn.query(
        `INSERT INTO tkoreksi_fg_hdr
           (kfg_nomor, kfg_tanggal, kfg_jenis, kfg_status, kfg_keterangan, user_create)
         VALUES (?, ?, ?, 'DRAFT', ?, ?)`,
        [nomor, hariIni(), data.jenis, data.keterangan, bersih(user.kode, 30)],
      );
    }

    // Koli: validasi awal (divalidasi ulang saat disetujui)
    let koliRows = [];
    if (data.koli.length) {
      const ids = data.koli.map((k) => k.koliId);
      koliRows = await kunciBarisTerkait(conn, [], ids);
      if (koliRows.length !== ids.length)
        throw new Error("Sebagian koli tidak ditemukan.");
      for (const k of koliRows) {
        const tolak = await alasanKoliTolak(conn, k, nomor);
        if (tolak) throw new Error(tolak);
      }
      await conn.query(
        `INSERT INTO tkoreksi_fg_koli
           (kfk_kfg_nomor, kfk_koli_id, kfk_spk_nomor, kfk_status_lama, kfk_status_baru)
         VALUES ?`,
        [
          data.koli.map((k) => {
            const r = koliRows.find((x) => x.koli_id === k.koliId);
            return [nomor, k.koliId, r.koli_spk_nomor, r.koli_status, k.status];
          }),
        ],
      );
    }
    cekKeselarasanKoli(data.jenis, data.detail, koliRows);

    // Size harus sudah ada di ledger GFG01 (dipilih, bukan diketik bebas)
    const spkList = [...new Set(data.detail.map((d) => d.spk))];
    const stok = await stokLedger(conn, spkList);
    for (const d of data.detail) {
      if (!stok.has(kunci(d.spk, d.size)))
        throw new Error(
          `${d.spk} size ${d.size} tidak ada di ledger Gudang FG (SPK legacy atau belum diterima).`,
        );
    }

    await conn.query(
      `INSERT INTO tkoreksi_fg_dtl
         (kfd_kfg_nomor, kfd_spk_nomor, kfd_size, kfd_pcs, kfd_alasan)
       VALUES ?`,
      [data.detail.map((d) => [nomor, d.spk, d.size, d.pcs, d.alasan])],
    );

    await conn.commit();
    return { nomor, status: "DRAFT" };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────
// SETUJUI — validasi ulang di bawah kunci, tulis ledger, ubah status koli.
// ─────────────────────────────────────────────
const setujui = async ({ nomor }, user, perangkat = "") => {
  const kfg = String(nomor || "").trim();
  if (!kfg) throw new Error("Nomor dokumen wajib diisi.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hdr = await ambilHdrKunci(conn, kfg);
    if (hdr.kfg_status !== "DRAFT")
      throw new Error(
        `Dokumen ${kfg} berstatus ${hdr.kfg_status}, tidak bisa disetujui.`,
      );

    const [dtl] = await conn.query(
      `SELECT kfd_spk_nomor AS spk, kfd_size AS size, kfd_pcs AS pcs, kfd_alasan AS alasan
       FROM tkoreksi_fg_dtl WHERE kfd_kfg_nomor = ? ORDER BY kfd_spk_nomor, kfd_size`,
      [kfg],
    );
    const [koli] = await conn.query(
      `SELECT kfk_koli_id AS koliId, kfk_status_lama AS lama, kfk_status_baru AS baru
       FROM tkoreksi_fg_koli WHERE kfk_kfg_nomor = ? ORDER BY kfk_koli_id`,
      [kfg],
    );
    if (!dtl.length) throw new Error("Dokumen tidak punya detail.");
    if (hdr.kfg_jenis === "KOLI" && !koli.length)
      throw new Error("Dokumen koli tidak punya koli.");

    const spkList = [...new Set(dtl.map((d) => d.spk))];
    const koliRows = await kunciBarisTerkait(
      conn,
      spkList,
      koli.map((k) => k.koliId),
    );
    if (koliRows.length !== koli.length)
      throw new Error("Sebagian koli tidak ditemukan.");
    for (const k of koliRows) {
      const tolak = await alasanKoliTolak(conn, k, kfg);
      if (tolak) throw new Error(tolak);
    }
    cekKeselarasanKoli(hdr.kfg_jenis, dtl, koliRows);

    // Stok & pesanan SJ dibaca SETELAH kunci tspk
    const stok = await stokLedger(conn, spkList);
    const resv = await reservasiSj(conn, spkList);
    const hpp = await hppSnapshot(conn, spkList);

    const ledger = [];
    const tgl = hariIni();
    for (const d of dtl) {
      const k = kunci(d.spk, d.size);
      const row = stok.get(k);
      if (!row)
        throw new Error(
          `${d.spk} size ${d.size} tidak ada di ledger Gudang FG.`,
        );
      const pcs = num(d.pcs);
      const sesudah = row.stok + pcs;
      if (pcs < 0) {
        const dipesan = resv.get(k) || 0;
        if (sesudah < -TOLERANSI)
          throw new Error(
            `Stok ${d.spk} ${d.size} tidak cukup: stok ${row.stok}, dikurangi ${-pcs}.`,
          );
        if (sesudah < dipesan - TOLERANSI)
          throw new Error(
            `Stok ${d.spk} ${d.size} sisa ${sesudah} kurang dari pesanan SJ belum approve (${dipesan}).`,
          );
      }
      await conn.query(
        `UPDATE tkoreksi_fg_dtl SET kfd_stok_sebelum = ?, kfd_hpp = ?
         WHERE kfd_kfg_nomor = ? AND kfd_spk_nomor = ? AND kfd_size = ?`,
        [
          row.stok,
          hpp.get(String(d.spk).toUpperCase()) || 0,
          kfg,
          d.spk,
          d.size,
        ],
      );
      // size ledger dipakai apa adanya (row.size) agar grup SUM tidak terpecah
      ledger.push([
        GUDANG_FG,
        d.spk,
        row.size,
        pcs > 0 ? pcs : 0,
        pcs < 0 ? -pcs : 0,
        kfg,
        tgl,
      ]);
    }
    await conn.query(
      `INSERT INTO tmasterstok_jadi
         (mst_gdg_kode, mst_brg_kode, mst_size, mst_stok_in, mst_stok_out, mst_noreferensi, mst_tanggal)
       VALUES ?`,
      [ledger],
    );

    for (const k of koli) {
      const [r] = await conn.query(
        `UPDATE tkoli SET koli_status = ?
         WHERE koli_id = ? AND koli_status = 'DITERIMA_FG'`,
        [k.baru, k.koliId],
      );
      if (r.affectedRows !== 1)
        throw new Error(
          `Status koli ${k.koliId} berubah saat diproses. Ulangi.`,
        );
    }
    if (koli.length)
      await tulisLog(
        conn,
        koli.map((k) =>
          barisLog(
            k.koliId,
            "KOR_FG",
            "OK",
            `${kfg} ${k.baru}`,
            user.kode,
            perangkat,
          ),
        ),
      );

    await conn.query(
      `UPDATE tkoreksi_fg_hdr
       SET kfg_status = 'DISETUJUI', user_setuju = ?, tgl_setuju = NOW()
       WHERE kfg_nomor = ?`,
      [bersih(user.kode, 30), kfg],
    );
    await conn.commit();
    return {
      nomor: kfg,
      status: "DISETUJUI",
      baris: dtl.length,
      koli: koli.length,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────
// BATAL — DRAFT: tandai BATAL. DISETUJUI: hapus ledger berdasarkan acuan,
// kembalikan koli ke status lama (hanya bila masih berstatus baru).
// ─────────────────────────────────────────────
const batal = async ({ nomor, alasan }, user, perangkat = "") => {
  const kfg = String(nomor || "").trim();
  const sebab = bersih(alasan, 200);
  if (!kfg) throw new Error("Nomor dokumen wajib diisi.");
  if (sebab.length < 5)
    throw new Error("Alasan wajib diisi (minimal 5 karakter).");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hdr = await ambilHdrKunci(conn, kfg);
    if (hdr.kfg_status === "BATAL")
      throw new Error(`Dokumen ${kfg} sudah BATAL.`);

    if (hdr.kfg_status === "DISETUJUI") {
      const [dtl] = await conn.query(
        `SELECT kfd_spk_nomor AS spk, kfd_size AS size, kfd_pcs AS pcs
         FROM tkoreksi_fg_dtl WHERE kfd_kfg_nomor = ?`,
        [kfg],
      );
      const [koli] = await conn.query(
        `SELECT kfk_koli_id AS koliId, kfk_status_lama AS lama, kfk_status_baru AS baru
         FROM tkoreksi_fg_koli WHERE kfk_kfg_nomor = ? ORDER BY kfk_koli_id`,
        [kfg],
      );
      const spkList = [...new Set(dtl.map((d) => d.spk))];
      await kunciBarisTerkait(
        conn,
        spkList,
        koli.map((k) => k.koliId),
      );

      // Membalik pcs POSITIF (opname lebih) mengurangi stok → jaga tidak minus / < pesanan SJ
      const stok = await stokLedger(conn, spkList);
      const resv = await reservasiSj(conn, spkList);
      for (const d of dtl) {
        const pcs = num(d.pcs);
        if (pcs <= 0) continue;
        const k = kunci(d.spk, d.size);
        const sisa = (stok.get(k) ? stok.get(k).stok : 0) - pcs;
        if (sisa < -TOLERANSI)
          throw new Error(
            `Tidak bisa dibatalkan: stok ${d.spk} ${d.size} sudah terpakai (sisa akan ${sisa}).`,
          );
        if (sisa < (resv.get(k) || 0) - TOLERANSI)
          throw new Error(
            `Tidak bisa dibatalkan: stok ${d.spk} ${d.size} dipesan SJ belum approve.`,
          );
      }

      const [del] = await conn.query(
        `DELETE FROM tmasterstok_jadi WHERE mst_noreferensi = ? AND mst_gdg_kode = ?`,
        [kfg, GUDANG_FG],
      );
      if (del.affectedRows !== dtl.length)
        throw new Error(
          `Baris ledger ${kfg} tidak sesuai (ada ${del.affectedRows}, seharusnya ${dtl.length}). Dibatalkan.`,
        );

      for (const k of koli) {
        const [r] = await conn.query(
          `UPDATE tkoli SET koli_status = ? WHERE koli_id = ? AND koli_status = ?`,
          [k.lama, k.koliId, k.baru],
        );
        if (r.affectedRows !== 1)
          throw new Error(
            `Status koli ${k.koliId} sudah berubah, tidak bisa dikembalikan.`,
          );
      }
      if (koli.length)
        await tulisLog(
          conn,
          koli.map((k) =>
            barisLog(
              k.koliId,
              "BALIK_KOR",
              "OK",
              `${kfg}: ${sebab}`,
              user.kode,
              perangkat,
            ),
          ),
        );
    }

    await conn.query(
      `UPDATE tkoreksi_fg_hdr
       SET kfg_status = 'BATAL', user_batal = ?, tgl_batal = NOW(), kfg_alasan_batal = ?
       WHERE kfg_nomor = ?`,
      [bersih(user.kode, 30), sebab, kfg],
    );
    await conn.commit();
    return { nomor: kfg, status: "BATAL", dariStatus: hdr.kfg_status };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = {
  cariSpk,
  stokSpk,
  koliTersedia,
  muat,
  simpan,
  setujui,
  batal,
};
