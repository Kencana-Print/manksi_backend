const fs = require("fs");
const db = require("../../config/database");
const { APPROVER_PLAFON } = require("./approvalService");

// Kode jenis di tnotif_outbox (diisi trigger) -> menu approval + judul.
// `approver` hanya untuk plafon: penerima harus ada di APPROVER_PLAFON[approver].
const JENIS_APPROVAL = {
  PIUTANG: { menuId: 256, judul: "Piutang > 90 Hari" },
  HARGA0: { menuId: 257, judul: "SPK Harga 0" },
  PRIORITAS: { menuId: 258, judul: "SPK Klien Prioritas" },
  UBAH: { menuId: 259, judul: "Perubahan Data" },
  TUTUPBUKU: { menuId: 259, judul: "Perubahan Data" },
  INVOICE: { menuId: 259, judul: "Perubahan Data" },
  INVBLMSJ: { menuId: 260, judul: "Invoice Belum Buat SJ" },
  HAPUS: { menuId: 261, judul: "Hapus Data" },
  BATALSPK: { menuId: 262, judul: "Pembatalan SPK/SO" },
  PENDING_MANAGER: { menuId: 263, judul: "Plafon Customer", approver: "MM" },
  PENDING_DIREKSI: {
    menuId: 264,
    judul: "Plafon Customer (Direksi)",
    approver: "DIREKTUR",
  },
  GANTI: { menuId: 265, judul: "Ganti Qty & Jenis Kain" },
  NOPLAN: { menuId: 266, judul: "Mutasi Tanpa Planning" },
  CETAKULANG: { menuId: 267, judul: "SPK Cetak Ulang" },
  NOPO: { menuId: 268, judul: "SO Tanpa Nomor PO" },
  BEDABAHAN: { menuId: 269, judul: "Realisasi Beda Bahan" },
};

const POLL_MS = 1500;
const KADALUARSA_MENIT = 5; // baris lebih tua dari ini dilewati (mis. backlog saat backend baru nyala)
const BATCH = 20;
const RETENSI_OUTBOX_HARI = 14;
const RETENSI_PERANGKAT_HARI = 90;
const TOKEN_MATI = [
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
];

let messaging = null;
const getMessaging = () => {
  if (messaging) return messaging;
  const path = process.env.FCM_SERVICE_ACCOUNT_PATH;
  if (!path) return null;
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getMessaging: ambilMessaging } = require("firebase-admin/messaging");
  const cred = JSON.parse(fs.readFileSync(path, "utf8"));
  const app = initializeApp({ credential: cert(cred) });
  messaging = ambilMessaging(app);
  return messaging;
};

// Penerima = pemegang hak EDIT di menu approval itu, akun PRIBADI & aktif
// (0 = aktif), bukan ADMIN/DEVELOPER. Plafon dibatasi lagi ke APPROVER_PLAFON.
const cariPerangkat = async (cfg) => {
  const [rows] = await db.query(
    `SELECT DISTINCT d.nd_token, d.nd_user
     FROM thakuser h
     INNER JOIN tuser u ON u.user_kode = h.hak_user_kode
     INNER JOIN tnotif_device d ON d.nd_user = h.hak_user_kode
     WHERE h.hak_men_id = ? AND h.hak_men_edit = 'Y'
       AND u.user_aktif = 0 AND u.user_tipe_akun = 'PRIBADI'
       AND UPPER(h.hak_user_kode) <> 'DEVELOPER'`,
    [cfg.menuId],
  );
  if (!cfg.approver) return rows;
  const boleh = APPROVER_PLAFON[cfg.approver] || [];
  return rows.filter((r) =>
    boleh.includes(String(r.nd_user).trim().toUpperCase()),
  );
};

// Mengembalikan status akhir baris: 'Y' terkirim/tak ada penerima, 'X' dilewati.
const kirim = async (baris) => {
  const cfg = JENIS_APPROVAL[baris.nob_jenis];
  const fcm = getMessaging();
  if (!cfg || !fcm) return "X";

  const perangkat = await cariPerangkat(cfg);
  if (perangkat.length === 0) {
    console.log(
      `[notif] ${baris.nob_jenis} ${baris.nob_nomor}: tidak ada penerima`,
    );
    return "Y";
  }

  const mati = [];
  for (let i = 0; i < perangkat.length; i += 500) {
    const potong = perangkat.slice(i, i + 500);
    const res = await fcm.sendEachForMulticast({
      tokens: potong.map((p) => p.nd_token),
      // Sengaja generik: tanpa nama customer / nominal.
      notification: {
        title: `Pengajuan baru: ${cfg.judul}`,
        body: baris.nob_nomor,
      },
      data: {
        menuId: String(cfg.menuId),
        jenis: baris.nob_jenis,
        nomor: baris.nob_nomor,
      },
      android: { priority: "high", notification: { channelId: "approval" } },
    });
    console.log(
      `[notif] ${baris.nob_jenis} ${baris.nob_nomor}: berhasil ${res.successCount}, gagal ${res.failureCount}`,
    );
    res.responses.forEach((r) => {
      if (!r.success) console.error("[notif] gagal kirim:", r.error?.code);
    });
    res.responses.forEach((r, idx) => {
      if (!r.success && TOKEN_MATI.includes(r.error?.code)) {
        mati.push(potong[idx].nd_token);
      }
    });
  }
  if (mati.length) {
    await db.query(`DELETE FROM tnotif_device WHERE nd_token IN (?)`, [mati]);
  }
  return "Y";
};

let sibuk = false;
const proses = async () => {
  if (sibuk) return;
  sibuk = true;
  try {
    await db.query(
      `UPDATE tnotif_outbox SET nob_status = 'X', nob_tgl_proses = NOW()
       WHERE nob_status = 'N' AND nob_tgl < DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
      [KADALUARSA_MENIT],
    );
    const [baris] = await db.query(
      `SELECT * FROM tnotif_outbox WHERE nob_status = 'N' ORDER BY nob_id LIMIT ?`,
      [BATCH],
    );
    for (const b of baris) {
      // Klaim per baris: aman kalau suatu saat backend jalan lebih dari satu proses.
      const [klaim] = await db.query(
        `UPDATE tnotif_outbox SET nob_status = 'P', nob_tgl_proses = NOW()
         WHERE nob_id = ? AND nob_status = 'N'`,
        [b.nob_id],
      );
      if (klaim.affectedRows !== 1) continue;
      let hasil = "X";
      try {
        hasil = await kirim(b);
      } catch (e) {
        console.error(`[notif] gagal kirim #${b.nob_id}:`, e.message);
      }
      await db.query(
        `UPDATE tnotif_outbox SET nob_status = ? WHERE nob_id = ?`,
        [hasil, b.nob_id],
      );
    }
  } catch (e) {
    console.error("[notif] proses outbox gagal:", e.message);
  } finally {
    sibuk = false;
  }
};

const bersihkan = async () => {
  try {
    await db.query(
      `DELETE FROM tnotif_outbox
       WHERE nob_status IN ('Y', 'X') AND nob_tgl < DATE_SUB(NOW(), INTERVAL ? DAY)`,
      [RETENSI_OUTBOX_HARI],
    );
    await db.query(
      `DELETE FROM tnotif_device WHERE nd_tgl_aktif < DATE_SUB(NOW(), INTERVAL ? DAY)`,
      [RETENSI_PERANGKAT_HARI],
    );
  } catch (e) {
    console.error("[notif] bersih-bersih gagal:", e.message);
  }
};

const mulaiPengirim = () => {
  if (!process.env.FCM_SERVICE_ACCOUNT_PATH) {
    console.warn(
      "[notif] FCM_SERVICE_ACCOUNT_PATH belum diset, pengirim tidak aktif.",
    );
    return;
  }
  try {
    getMessaging();
  } catch (e) {
    console.error("[notif] gagal inisialisasi Firebase:", e.message);
    return;
  }
  setInterval(proses, POLL_MS);
  setInterval(bersihkan, 60 * 60 * 1000);
  console.log("[notif] pengirim notifikasi approval aktif");
};

const daftarPerangkat = async (userKode, token) => {
  const t = String(token || "").trim();
  if (!t || t.length > 255) throw new Error("Token perangkat tidak valid.");
  const [rows] = await db.query(
    `SELECT user_tipe_akun FROM tuser WHERE user_kode = ?`,
    [userKode],
  );
  if (!rows.length || rows[0].user_tipe_akun !== "PRIBADI") {
    throw new Error("Notifikasi hanya untuk akun pribadi.");
  }
  // Token milik satu instalasi: kalau user lain login di perangkat yang sama,
  // token berpindah ke user itu.
  await db.query(
    `INSERT INTO tnotif_device (nd_token, nd_user) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE nd_user = VALUES(nd_user), nd_tgl_aktif = NOW()`,
    [t, userKode],
  );
};

const hapusPerangkat = async (userKode, token) => {
  await db.query(
    `DELETE FROM tnotif_device WHERE nd_token = ? AND nd_user = ?`,
    [String(token || "").trim(), userKode],
  );
};

module.exports = { mulaiPengirim, daftarPerangkat, hapusPerangkat };
