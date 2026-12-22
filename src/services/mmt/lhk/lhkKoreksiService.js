// Jejak koreksi LHK Cetak (Mesin) <-> LHK Approval Cetak.
// Tidak ada sinkron diam-diam: setiap perubahan yang membuat angka kedua sisi berbeda
// dicatat (siapa, kapan, alasan). Status hanya penanda: BELUM = LHK Mesin berubah setelah masuk
// approval, SELESAI = admin sudah menarik ulang LHK itu ke approval (atau operator mengembalikannya).
const pool = require("../../../config/database");

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Tabel dibuat lewat migrasi manual; sebelum ada, pencatatan dilewati agar simpan LHK tetap jalan.
let tabelAda = false;
const adaTabelLog = async (q) => {
  if (tabelAda) return true;
  const [r] = await q.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name = 'tlhk_koreksi_log' LIMIT 1`,
  );
  tabelAda = r.length > 0;
  return tabelAda;
};

const galatAlasan = (message, perubahan) =>
  Object.assign(new Error(message), {
    status: 409,
    code: "ALASAN_KOREKSI",
    perubahan,
  });

const cekAlasan = (alasan, perubahan, pesan) => {
  const ket = String(alasan || "").trim();
  if (!ket) throw galatAlasan(pesan, perubahan);
  if (ket.length > 255) throw new Error("Alasan maksimal 255 karakter.");
  return ket;
};

const qtyApprovalPerSpk = async (q, nomorMesin) => {
  const [rows] = await q.query(
    `SELECT c.lcd_lch_nomor AS approval, TRIM(c.lcd_spk_nomor) AS spk,
            SUM(IFNULL(c.lcd_qty_cetak, 0)) AS qty
     FROM tlhk_cetakmmt_dtl c WHERE c.lcd_lnomor = ?
     GROUP BY c.lcd_lch_nomor, TRIM(c.lcd_spk_nomor)`,
    [nomorMesin],
  );
  return rows.map((r) => ({ approval: r.approval, spk: r.spk, qty: Number(r.qty) || 0 }));
};

const simpanLog = (q, l) =>
  q.query(
    `INSERT INTO tlhk_koreksi_log
       (lkl_sisi, lkl_aksi, lkl_lhk_mesin, lkl_lhk_approval, lkl_spk,
        lkl_qty_lama, lkl_qty_baru, lkl_alasan, lkl_user, lkl_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [l.sisi, l.aksi, l.lhkMesin, l.approval || null, l.spk, l.lama, l.baru, l.alasan, l.user, l.status || "SELESAI"],
  );

/**
 * Dipanggil saat LHK Mesin diedit/dihapus. Bila LHK itu sudah dipakai LHK Approval dan
 * qty-nya jadi berbeda, alasan wajib dan koreksi dicatat (status BELUM = menunggu admin).
 * detailsBaru: baris form LHK Mesin (nomor_spk, cetak1..7); abaikan untuk aksi HAPUS.
 */
const catatKoreksiMesin = async (conn, { nomor, aksi, detailsBaru = [], alasan, user }) => {
  if (!(await adaTabelLog(conn))) return;
  const approval = await qtyApprovalPerSpk(conn, nomor);
  if (!approval.length) return;

  const baru = {};
  if (aksi === "EDIT") {
    for (const d of detailsBaru) {
      const spk = String(d.nomor_spk || "").trim();
      const qty = [1, 2, 3, 4, 5, 6, 7].reduce((t, i) => t + (Number(d[`cetak${i}`]) || 0), 0);
      baru[spk] = (baru[spk] || 0) + qty;
    }
  }
  const perubahan = approval
    .map((a) => ({ approval: a.approval, spk: a.spk, qtyLama: a.qty, qtyBaru: r2(baru[a.spk] || 0) }))
    .filter((p) => r2(p.qtyLama) !== p.qtyBaru);
  // Operator mengembalikan qty ke nilai approval: koreksi yang menunggu tidak relevan lagi.
  if (aksi === "EDIT") {
    for (const a of approval) {
      if (r2(a.qty) !== r2(baru[a.spk] || 0)) continue;
      await conn.query(
        `UPDATE tlhk_koreksi_log
         SET lkl_status = 'SELESAI', lkl_tl_user = ?, lkl_tl_tgl = NOW(),
             lkl_tl_ket = 'LHK Mesin dikembalikan sama dengan approval'
         WHERE lkl_lhk_mesin = ? AND lkl_spk = ? AND lkl_status = 'BELUM'`,
        [user, nomor, a.spk],
      );
    }
  }
  if (!perubahan.length) return;

  const ket = cekAlasan(
    alasan,
    perubahan,
    `LHK ${nomor} sudah dipakai LHK Approval Cetak. Isi alasan perubahan agar admin dapat menyesuaikan approval.`,
  );
  for (const p of perubahan) {
    await simpanLog(conn, {
      sisi: "MESIN", aksi, lhkMesin: nomor, approval: p.approval, spk: p.spk,
      lama: p.qtyLama, baru: p.qtyBaru, alasan: ket, user, status: "BELUM",
    });
  }
};

/**
 * Dipanggil saat LHK Approval disimpan. oldMap: "lhkMesin|spk" -> qty approval sebelum edit
 * (kosong pada dokumen baru). Hanya baris baru/berubah yang qty-nya beda dari LHK Mesin
 * yang butuh alasan; baris yang disamakan menutup koreksi BELUM yang menunggu.
 */
const catatKoreksiApproval = async (conn, { nomorApproval, details, oldMap = {}, alasan, user }) => {
  if (!(await adaTabelLog(conn))) return;

  const baru = {};
  for (const d of details) {
    const lhk = String(d.lhkmesin || d.lcd_lnomor || "").trim();
    const spk = String(d.spk_nomor || d.Nomor_SPK || "").trim();
    if (!lhk || !spk) continue;
    baru[`${lhk}|${spk}`] = (baru[`${lhk}|${spk}`] || 0) + (Number(d.jumlah_cetak) || 0);
  }
  const lhkList = [...new Set(Object.keys(baru).map((k) => k.split("|")[0]))];
  if (!lhkList.length) return;

  const [mesin] = await conn.query(
    `SELECT d.ld_lnomor AS lhk, TRIM(d.ld_spk_nomor) AS spk, SUM(IFNULL(d.ld_total_qtycetak, 0)) AS qty
     FROM tlhk_mesin_dtl d WHERE d.ld_lnomor IN (?) GROUP BY d.ld_lnomor, TRIM(d.ld_spk_nomor)`,
    [lhkList],
  );
  const mesinMap = {};
  for (const m of mesin) mesinMap[`${m.lhk}|${m.spk}`] = Number(m.qty) || 0;

  const berbeda = [];
  const disamakan = [];
  for (const [kunci, qtyBaru] of Object.entries(baru)) {
    if (!(kunci in mesinMap)) continue;
    const berubah = !(kunci in oldMap) || r2(oldMap[kunci]) !== r2(qtyBaru);
    if (!berubah) continue;
    const [lhk, spk] = kunci.split("|");
    if (r2(mesinMap[kunci]) !== r2(qtyBaru)) {
      berbeda.push({
        approval: nomorApproval, lhk, spk,
        qtyLama: kunci in oldMap ? r2(oldMap[kunci]) : r2(mesinMap[kunci]),
        qtyBaru: r2(qtyBaru), qtyMesin: r2(mesinMap[kunci]),
      });
    } else {
      disamakan.push({ lhk, spk });
    }
  }

  if (berbeda.length) {
    const ket = cekAlasan(
      alasan,
      berbeda.map((b) => ({ approval: b.approval, spk: b.spk, qtyLama: b.qtyMesin, qtyBaru: b.qtyBaru })),
      "Qty approval berbeda dari LHK Mesin. Isi alasan agar operator mengetahui penyesuaian ini.",
    );
    for (const b of berbeda) {
      await simpanLog(conn, {
        sisi: "APPROVAL", aksi: "EDIT", lhkMesin: b.lhk, approval: b.approval, spk: b.spk,
        lama: b.qtyLama, baru: b.qtyBaru, alasan: ket, user,
      });
    }
  }
  // Admin sudah menarik ulang LHK ini ke approval: penanda BELUM selesai, entah qty disamakan atau sengaja berbeda (alasan tercatat).
  const ditangani = [
    ...disamakan.map((d) => ({ ...d, ket: "Disamakan lewat edit approval" })),
    ...berbeda.map((b) => ({ lhk: b.lhk, spk: b.spk, ket: "Approval diedit admin, qty berbeda dari LHK Mesin" })),
  ];
  for (const h of ditangani) {
    await conn.query(
      `UPDATE tlhk_koreksi_log
       SET lkl_status = 'SELESAI', lkl_tl_user = ?, lkl_tl_tgl = NOW(), lkl_tl_ket = ?
       WHERE lkl_lhk_mesin = ? AND lkl_spk = ? AND lkl_status = 'BELUM'`,
      [user, h.ket, h.lhk, h.spk],
    );
  }
};

// Riwayat koreksi satu SPK, dipakai dialog Lacak.
const getRiwayatSpk = async (spk) => {
  if (!(await adaTabelLog(pool))) return [];
  const [rows] = await pool.query(
    `SELECT lkl_id AS id, lkl_sisi AS sisi, lkl_aksi AS aksi, lkl_lhk_mesin AS lhkMesin,
            lkl_lhk_approval AS approval, lkl_spk AS spk, lkl_qty_lama AS qtyLama,
            lkl_qty_baru AS qtyBaru, lkl_alasan AS alasan, lkl_user AS user,
            DATE_FORMAT(lkl_tgl, '%Y-%m-%d %H:%i') AS tgl, lkl_status AS status,
            lkl_tl_user AS tlUser, DATE_FORMAT(lkl_tl_tgl, '%Y-%m-%d %H:%i') AS tlTgl, lkl_tl_ket AS tlKet
     FROM tlhk_koreksi_log WHERE lkl_spk = ? ORDER BY lkl_tgl, lkl_id`,
    [spk],
  );
  return rows.map((r) => ({ ...r, qtyLama: Number(r.qtyLama), qtyBaru: Number(r.qtyBaru) }));
};

module.exports = {
  catatKoreksiMesin,
  catatKoreksiApproval,
  getRiwayatSpk,
  qtyApprovalPerSpk,
  adaTabelLog,
};
