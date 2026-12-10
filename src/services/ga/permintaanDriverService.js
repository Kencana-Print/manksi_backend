const pool = require("../../config/database");

/**
 * Service untuk Permintaan Driver (bsmcabang.tpermintaandriver & bsmcabang.tpermintaandriver_dtl)
 * Rujukan logic dari Delphi 7:
 * - ufrmBrowsePermintaanDriver.pas
 * - ufrmPermintaanDriver.pas
 */

// ── Helper Tanggal (Zona WIB) ──────────────────────────────────────────
const getWIBDateStr = (date = new Date()) => {
  const d = new Date(date.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const addDaysStr = (dateStr, days) => {
  const [y, m, d] = String(dateStr).slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
};

// Jam sekarang menurut SERVER (WIB), format HH:mm:ss
const getWIBTimeStr = (date = new Date()) => {
  const d = new Date(date.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
};

// Tentukan tanggal kerja (pd_tglkerja).
// Mendukung payload baru (tglKerja) dan payload lama (hariKerja: "Besok").
const resolveTglKerja = ({ tanggal, tglKerja, hariKerja }) => {
  const tgl = tanggal ? String(tanggal).slice(0, 10) : getWIBDateStr();
  if (tglKerja) return String(tglKerja).slice(0, 10);
  if (hariKerja === "Besok") return addDaysStr(tgl, 1);
  return tgl;
};

// Error dengan HTTP status (dibaca controller lewat err.statusCode)
const notFound = (message) => {
  const err = new Error(message);
  err.statusCode = 404;
  return err;
};

const forbidden = (message) => {
  const err = new Error(message);
  err.statusCode = 403;
  return err;
};

// Validasi tanggal kerja: hanya boleh hari ini (H) s.d. H+7 berdasarkan tanggal SERVER (WIB)
const getAllowedTglKerjaRange = () => {
  const today = getWIBDateStr();
  return { today, minTgl: today, maxTgl: addDaysStr(today, 7), nowTime: getWIBTimeStr() };
};

const validateTglKerja = (tglKerja) => {
  const tgl = tglKerja ? String(tglKerja).slice(0, 10) : "";
  if (!tgl) throw new Error("Tanggal permintaan wajib diisi.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) {
    throw new Error("Format tanggal permintaan tidak valid.");
  }
  const { today, maxTgl } = getAllowedTglKerjaRange();
  if (tgl < today || tgl > maxTgl) {
    throw new Error(
      `Tanggal permintaan hanya boleh antara hari ini (${today}) s.d. H+7 (${maxTgl}).`,
    );
  }
  return tgl;
};

// ── GET BROWSE ─────────────────────────────────────────────────────────
const getBrowse = async ({ tglAwal, tglAkhir }) => {
  const query = `
    SELECT 
      a.pd_nomor AS Nomor,
      DATE_FORMAT(a.pd_tanggal, '%Y-%m-%d') AS Tanggal,
      IFNULL(a.pd_jamminta, '') AS Jam_Minta,
      IFNULL(a.pd_userpeminta, '') AS Peminta,
      IFNULL(a.pd_pengambilan, '') AS Pengambilan,
      IFNULL(a.pd_customer, '') AS Customer,
      IFNULL(a.pd_pic, '') AS PIC,
      IFNULL(a.pd_uraian, '') AS Uraian,
      IFNULL(a.pd_status, 'Tidak') AS Status,
      IFNULL(a.pd_tipejadwal, 'Terjadwal') AS Tipe,
      DATE_FORMAT(a.pd_tglkerja, '%Y-%m-%d') AS TglKerja,
      IFNULL(a.pd_jamkerja, '') AS JamKerja,
      CASE IFNULL(a.pd_isclosed, 0)
        WHEN 0 THEN 'Belum'
        WHEN 2 THEN 'Proses'
        WHEN 1 THEN 'Close'
        WHEN 4 THEN 'Batal'
        ELSE ''
      END AS IsClosed,
      a.pd_isclosed,
      a.pd_iscancel,
      IFNULL(a.pd_driver, '') AS Driver,
      IF(a.pd_tanggal <> a.pd_tglkerja,
        IF(DATEDIFF(a.pd_tglkerja, a.pd_tanggal) = 1, 'Jadwal Besok',
          CONCAT('Jadwal H+', DATEDIFF(a.pd_tglkerja, a.pd_tanggal))),
        ''
      ) AS Hari_Kerja,
      IFNULL(a.pd_noteubah, '') AS Keterangan_Ubah,
      IFNULL(a.pd_notedriver, '') AS Keterangan_Driver,
      IFNULL(a.pd_notebatal, '') AS Alasan_Batal,
      IFNULL(DATE_FORMAT(a.pd_notedriver_time, '%Y-%m-%d %H:%i:%s'), '') AS Jam_Ket_Driver,
      -- Tanggal kerja = hari ini (tanggal server WIB) -> tidak bisa diubah
      IF(DATE(IFNULL(a.pd_tglkerja, a.pd_tanggal)) = ?, 1, 0) AS TglKerjaHariIni
    FROM bsmcabang.tpermintaandriver a
    WHERE a.pd_tanggal BETWEEN ? AND ?
    ORDER BY a.pd_nomor DESC
  `;

  const [rows] = await pool.query(query, [getWIBDateStr(), tglAwal, tglAkhir]);
  return rows;
};

// ── GET DETAIL PER NOMOR (untuk expandable row) ────────────────────────
const getDetail = async (nomor) => {
  const query = `
    SELECT 
      pdd_nomor AS Nomor,
      pdd_nourut AS No_urut,
      IFNULL(pdd_spk, '') AS SPK,
      IFNULL(pdd_ket, '') AS Keterangan,
      IFNULL(pdd_penerima, '') AS Penerima
    FROM bsmcabang.tpermintaandriver_dtl
    WHERE pdd_nomor = ?
    ORDER BY pdd_nourut ASC
  `;

  const [rows] = await pool.query(query, [nomor]);
  return rows;
};

// ── GET BY ID (Header + Detail untuk Form Edit) ────────────────────────
const getById = async (nomor) => {
  const [headerRows] = await pool.query(
    `SELECT 
      pd_nomor AS nomor,
      DATE_FORMAT(pd_tanggal, '%Y-%m-%d') AS tanggal,
      IFNULL(pd_jamminta, '') AS jamMinta,
      IFNULL(pd_userpeminta, '') AS userPeminta,
      IFNULL(pd_pengambilan, '') AS pengambilan,
      IFNULL(pd_customer, '') AS customer,
      IFNULL(pd_pic, '') AS pic,
      IFNULL(pd_uraian, '') AS uraian,
      IFNULL(pd_status, 'Tidak') AS status,
      IFNULL(pd_tipejadwal, 'Terjadwal') AS tipeJadwal,
      DATE_FORMAT(pd_tglkerja, '%Y-%m-%d') AS tglKerja,
      IFNULL(pd_jamkerja, '') AS jamKerja,
      pd_isclosed AS isClosed,
      pd_iscancel AS isCancel,
      IFNULL(pd_driver, '') AS driver,
      IFNULL(pd_noteubah, '') AS noteUbah,
      IF(DATE(IFNULL(pd_tglkerja, pd_tanggal)) = ?, 1, 0) AS tglKerjaHariIni
    FROM bsmcabang.tpermintaandriver
    WHERE pd_nomor = ?`,
    [getWIBDateStr(), nomor],
  );

  if (!headerRows.length) {
    throw notFound(
      `Data Permintaan Driver dengan nomor ${nomor} tidak ditemukan.`,
    );
  }

  const header = headerRows[0];
  const items = await getDetail(nomor);

  return {
    ...header,
    items,
  };
};

// ── GENERATE NOMOR OTOMATIS ────────────────────────────────────────────
// Format Delphi: MND.YYYYMM.XXXX
const generateNomor = async (tanggal, conn = null) => {
  const db = conn || pool;
  const d = new Date(tanggal || new Date());
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const prefix = `MND.${year}${month}.`;

  const [rows] = await db.query(
    `SELECT IFNULL(MAX(CAST(RIGHT(pd_nomor, 4) AS UNSIGNED)), 0) AS max_num 
     FROM bsmcabang.tpermintaandriver 
     WHERE pd_nomor LIKE ?`,
    [`${prefix}%`],
  );

  const maxVal = Number(rows[0]?.max_num || 0);
  const nextNum = maxVal + 1;
  return `${prefix}${String(nextNum).padStart(4, "0")}`;
};

// ── SEARCH SPK / MEMO SPK / SO (Direct Input SPK) ─────────────────────
// Saat input SPK dan enter: tidak mengecek kondisi aktif atau close.
// Yang penting nomor ada di database bisa lanjut.
// (Untuk popup bantuan F1 menggunakan lookupService yang tetap memvalidasi aktif dan close)
const searchSpk = async (keyword = "") => {
  const kw = (keyword || "").trim();
  const term = `%${kw}%`;
  const query = `
    SELECT * FROM (
      SELECT spk_nomor AS Nomor, spk_nama AS Nama, 'SPK' AS Tipe 
      FROM tspk 
      WHERE (spk_nomor LIKE ? OR spk_nama LIKE ?)
      UNION ALL
      SELECT mspk_nomor AS Nomor, mspk_nama AS Nama, 'MEMO' AS Tipe 
      FROM tmemospk 
      WHERE (mspk_nomor LIKE ? OR mspk_nama LIKE ?)
      UNION ALL
      SELECT so_nomor AS Nomor, so_nama AS Nama, 'SO' AS Tipe
      FROM tsalesorder
      WHERE (so_nomor LIKE ? OR so_nama LIKE ?)
    ) x
    ORDER BY (Nomor = ?) DESC, (Nomor LIKE ?) DESC, Nomor DESC
    LIMIT 50
  `;

  const [rows] = await pool.query(query, [
    term,
    term,
    term,
    term,
    term,
    term,
    kw,
    `${kw}%`,
  ]);
  return rows;
};

// ── SIMPAN DATA (CREATE) ───────────────────────────────────────────────
const create = async (payload, userKode) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const {
      jamMinta,
      tipeJadwal = "Terjadwal",
      customer,
      pengambilan,
      pic,
      uraian = "",
      jamKerja,
      status = "Tidak",
      hariKerja = "Hari Ini", // payload lama: "Hari Ini" atau "Besok"
      tglKerja, // payload baru: tanggal kerja (YYYY-MM-DD)
      items = [],
    } = payload;

    if (!customer?.trim()) throw new Error("Customer wajib diisi.");
    if (!pengambilan?.trim()) throw new Error("Pengambilan wajib diisi.");
    if (!pic?.trim()) throw new Error("PIC wajib diisi.");
    if (!jamKerja?.trim()) throw new Error("Estimasi jam kerja wajib diisi.");

    // Tanggal permintaan (pd_tanggal) SELALU dari server, bukan dari device user
    const tanggalFinal = getWIBDateStr();

    // Hitung & validasi tanggal kerja (kolom pd_tglkerja): H s.d. H+7
    const tglKerjaFinal = validateTglKerja(
      resolveTglKerja({ tanggal: tanggalFinal, tglKerja, hariKerja }),
    );

    // Auto-generate nomor
    const nomor = await generateNomor(tanggalFinal, conn);

    // Hitung jam minta aktual jika belum disediakan
    const nowTime = jamMinta || new Date().toTimeString().split(" ")[0]; // HH:mm:ss

    // Simpan Header ke bsmcabang.tpermintaandriver
    await conn.query(
      `INSERT INTO bsmcabang.tpermintaandriver (
        pd_nomor, pd_tanggal, pd_tipejadwal, pd_customer, pd_pengambilan, pd_pic,
        pd_uraian, pd_jamkerja, pd_status, pd_jamminta, pd_userpeminta, pd_tglkerja,
        pd_isclosed, pd_iscancel
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
      [
        nomor,
        tanggalFinal,
        tipeJadwal,
        customer.trim(),
        pengambilan.trim(),
        pic.trim(),
        uraian.trim(),
        jamKerja.trim(),
        status,
        nowTime,
        (userKode || "").toUpperCase(),
        tglKerjaFinal,
      ],
    );

    // Simpan Detail ke bsmcabang.tpermintaandriver_dtl
    let nourut = 1;
    for (const item of items) {
      const ket = (item.keterangan || item.ket || "").trim();
      const spk = (item.spk || item.SPK || "").trim();
      const penerima = (item.penerima || "").trim();

      if (ket !== "" || spk !== "") {
        await conn.query(
          `INSERT INTO bsmcabang.tpermintaandriver_dtl (
            pdd_nomor, pdd_nourut, pdd_spk, pdd_ket, pdd_penerima
          ) VALUES (?, ?, ?, ?, ?)`,
          [nomor, nourut, spk, ket, penerima],
        );
        nourut++;
      }
    }

    await conn.commit();
    return { nomor };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── UPDATE DATA (EDIT) ─────────────────────────────────────────────────
const update = async (nomor, payload, userKode, isAdmin = false) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // Cek apakah data ada, status pengerjaan, dan apakah sudah pernah diubah
    const [existing] = await conn.query(
      `SELECT pd_nomor, pd_userpeminta, pd_isclosed, pd_iscancel,
              IFNULL(pd_noteubah, '') AS pd_noteubah,
              DATE_FORMAT(IFNULL(pd_tglkerja, pd_tanggal), '%Y-%m-%d') AS tgl_kerja
       FROM bsmcabang.tpermintaandriver
       WHERE pd_nomor = ? FOR UPDATE`,
      [nomor],
    );

    if (!existing.length) {
      throw notFound(`Data ${nomor} tidak ditemukan.`);
    }

    // Aturan Ubah: hanya status pengerjaan "Belum" (pd_isclosed = 0)
    // dan belum pernah diubah (pd_noteubah kosong). Perubahan hanya boleh 1x.
    // Tanggal kerja (pd_tglkerja) = hari ini juga tidak boleh diubah.
    const row = existing[0];
    const isClosed = Number(row.pd_isclosed ?? 0);
    if (isClosed === 1) {
      throw new Error(
        "Permintaan driver ini sudah selesai (close), tidak dapat diubah.",
      );
    }
    if (isClosed === 4) {
      throw new Error(
        "Permintaan driver ini sudah dibatalkan, tidak dapat diubah.",
      );
    }
    if (isClosed !== 0) {
      throw new Error(
        "Permintaan driver ini sedang diproses, tidak dapat diubah.",
      );
    }
    if (String(row.pd_noteubah).trim() !== "") {
      throw new Error(
        "Permintaan driver ini sudah pernah diubah, tidak dapat diubah lagi.",
      );
    }
    // Tanggal kerja = hari ini (tanggal server WIB) -> tidak boleh diubah
    if (row.tgl_kerja === getWIBDateStr()) {
      throw new Error(
        "Tanggal kerja permintaan driver ini adalah hari ini, tidak dapat diubah.",
      );
    }

    // Validasi kepemilikan: HANYA peminta sendiri (tanpa pengecualian admin).
    // Peminta kosong juga ditolak.
    const peminta = String(row.pd_userpeminta || "").trim().toUpperCase();
    const user = String(userKode || "").trim().toUpperCase();
    if (!peminta || !user || peminta !== user) {
      throw forbidden(
        "Anda hanya bisa mengubah permintaan driver milik Anda sendiri.",
      );
    }

    const {
      tipeJadwal = "Terjadwal",
      customer,
      pengambilan,
      pic,
      uraian = "",
      jamKerja,
      status = "Tidak",
      hariKerja = "Hari Ini",
      tglKerja,
      noteUbah = "",
      items = [],
    } = payload;

    if (!customer?.trim()) throw new Error("Customer wajib diisi.");
    if (!pengambilan?.trim()) throw new Error("Pengambilan wajib diisi.");
    if (!pic?.trim()) throw new Error("PIC wajib diisi.");
    if (!jamKerja?.trim()) throw new Error("Estimasi jam kerja wajib diisi.");
    if (!String(noteUbah).trim()) {
      throw new Error("Alasan Ubah Data wajib diisi.");
    }
    if (String(noteUbah).trim().length > 100) {
      throw new Error("Alasan Ubah Data maksimal 100 karakter.");
    }

    // Hitung & validasi tanggal kerja (kolom pd_tglkerja): H s.d. H+7
    // pd_tanggal (tanggal permintaan) TIDAK diubah: tetap tanggal saat dibuat.
    const tglKerjaFinal = validateTglKerja(
      resolveTglKerja({ tanggal: getWIBDateStr(), tglKerja, hariKerja }),
    );

    // Update Header
    await conn.query(
      `UPDATE bsmcabang.tpermintaandriver SET
        pd_tipejadwal = ?,
        pd_customer = ?,
        pd_pengambilan = ?,
        pd_pic = ?,
        pd_uraian = ?,
        pd_jamkerja = ?,
        pd_status = ?,
        pd_tglkerja = ?,
        pd_noteubah = ?
      WHERE pd_nomor = ?`,
      [
        tipeJadwal,
        customer.trim(),
        pengambilan.trim(),
        pic.trim(),
        uraian.trim(),
        jamKerja.trim(),
        status,
        tglKerjaFinal,
        String(noteUbah).trim(),
        nomor,
      ],
    );

    // Replace Details
    await conn.query(
      `DELETE FROM bsmcabang.tpermintaandriver_dtl WHERE pdd_nomor = ?`,
      [nomor],
    );

    let nourut = 1;
    for (const item of items) {
      const ket = (item.keterangan || item.ket || "").trim();
      const spk = (item.spk || item.SPK || "").trim();
      const penerima = (item.penerima || "").trim();

      if (ket !== "" || spk !== "") {
        await conn.query(
          `INSERT INTO bsmcabang.tpermintaandriver_dtl (
            pdd_nomor, pdd_nourut, pdd_spk, pdd_ket, pdd_penerima
          ) VALUES (?, ?, ?, ?, ?)`,
          [nomor, nourut, spk, ket, penerima],
        );
        nourut++;
      }
    }

    await conn.commit();
    return { nomor };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── HAPUS / BATALKAN (DELETE) ──────────────────────────────────────────
const deleteData = async (nomor, userKode, isAdmin = false, alasanBatal = "") => {
  // Alasan Batal wajib diisi, maks 100 karakter (kolom pd_notebatal varchar(100))
  const alasan = String(alasanBatal ?? "").trim();
  if (!alasan) {
    throw new Error("Alasan Batal wajib diisi.");
  }
  if (alasan.length > 100) {
    throw new Error("Alasan Batal maksimal 100 karakter.");
  }

  const [existing] = await pool.query(
    `SELECT pd_nomor, pd_userpeminta, pd_isclosed 
     FROM bsmcabang.tpermintaandriver 
     WHERE pd_nomor = ?`,
    [nomor],
  );

  if (!existing.length) {
    throw notFound(`Data ${nomor} tidak ditemukan.`);
  }

  const row = existing[0];

  // Aturan Batal: HANYA peminta sendiri (tanpa pengecualian admin)
  // dan HANYA jika status pengerjaan Belum (pd_isclosed = 0 / NULL).
  const peminta = String(row.pd_userpeminta || "").trim().toUpperCase();
  const user = String(userKode || "").trim().toUpperCase();
  if (!peminta || !user || peminta !== user) {
    throw forbidden(
      "Anda hanya bisa membatalkan permintaan driver milik Anda sendiri.",
    );
  }

  const isClosed = Number(row.pd_isclosed ?? 0);
  if (isClosed === 1) {
    throw new Error("Permintaan driver ini sudah close, tidak bisa dibatalkan.");
  }
  if (isClosed === 2) {
    throw new Error(
      "Permintaan driver ini sedang diproses, tidak bisa dibatalkan.",
    );
  }
  if (isClosed === 4) {
    throw new Error("Permintaan driver ini sudah dibatalkan.");
  }
  if (isClosed !== 0) {
    throw new Error("Status permintaan driver ini tidak bisa dibatalkan.");
  }

  // Update bersyarat: jika status berubah di antara cek & update
  // (mis. GA memproses), update tidak terjadi.
  const [result] = await pool.query(
    `UPDATE bsmcabang.tpermintaandriver
        SET pd_isclosed = 4, pd_notebatal = ?
     WHERE pd_nomor = ? AND IFNULL(pd_isclosed, 0) = 0
       AND UPPER(TRIM(pd_userpeminta)) = ?`,
    [alasan, nomor, user],
  );
  if (!result.affectedRows) {
    throw new Error(
      "Status permintaan driver ini baru saja berubah, tidak bisa dibatalkan. Silakan refresh data.",
    );
  }

  return { success: true };
};

module.exports = {
  getBrowse,
  getDetail,
  getById,
  generateNomor,
  searchSpk,
  getAllowedTglKerjaRange,
  create,
  update,
  deleteData,
};
