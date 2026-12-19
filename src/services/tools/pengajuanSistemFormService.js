const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pool = require("../../config/database");
const browseService = require("./pengajuanSistemService");

const {
  BAGIAN_EDP,
  JENIS_LIST,
  TAHAP_EDP_LIST,
  hitungStatusHeader,
  getActor,
  getDetail,
} = browseService;

const MAX_FILES_PER_ITEM = 5;
const MAX_FILE_BYTES = 3 * 1024 * 1024; // 3 MB per file (sesuai PRD; sesuaikan jika butuh lebih besar)
const LAMPIRAN_ROOT = path.resolve(process.cwd(), "public", "images", "cabang");

const BATAL_ALLOWED_STATUS = new Set(["DRAFT", "DIAJUKAN", "DITINDAKLANJUTI"]);
const EDP_ALLOWED_STATUS = new Set(["DITINDAKLANJUTI", "PROGRESS"]);
const EDP_UPLOAD_ALLOWED_STATUS = new Set([
  "DITINDAKLANJUTI",
  "PROGRESS",
  "SELESAI",
]);

const createHttpError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const normUpper = (v) =>
  String(v || "")
    .trim()
    .toUpperCase();
const trimOrNull = (v) => {
  const s = String(v ?? "").trim();
  return s === "" ? null : s;
};
const pad2 = (n) => String(n).padStart(2, "0");

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

const isValidDate = (v) =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

// Terima format 'YYYY-MM-DDTHH:mm' (datetime-local) atau 'YYYY-MM-DD HH:mm(:ss)'
const normalizeDateTime = (v) => {
  const raw = String(v ?? "").trim();
  if (!raw) return null;
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!m) {
    throw createHttpError(
      400,
      `Format waktu kejadian tidak valid: "${raw}". Gunakan YYYY-MM-DD HH:mm.`,
    );
  }
  return `${m[1]} ${m[2]}:${m[3] || "00"}`;
};

const validateMaxLen = (value, max, label) => {
  if (value && value.length > max) {
    throw createHttpError(400, `${label} maksimal ${max} karakter.`);
  }
};

// Deteksi tipe gambar asli dari magic bytes (mencegah spoof MIME / rename ekstensi)
const detectImageType = (filePath) => {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    if (
      bytesRead >= 3 &&
      buf[0] === 0xff &&
      buf[1] === 0xd8 &&
      buf[2] === 0xff
    ) {
      return { ext: "jpg", mime: "image/jpeg" };
    }
    if (
      bytesRead >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return { ext: "png", mime: "image/png" };
    }
    if (
      bytesRead >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    ) {
      return { ext: "webp", mime: "image/webp" };
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
};

const moveFileSafe = async (src, dest) => {
  try {
    await fs.promises.rename(src, dest);
  } catch (err) {
    if (err.code === "EXDEV") {
      await fs.promises.copyFile(src, dest);
      await fs.promises.unlink(src);
      return;
    }
    throw err;
  }
};

const unlinkIgnoreMissing = async (filePath) => {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.error(
        "[pengajuan-sistem] Gagal hapus file:",
        filePath,
        err.message,
      );
    }
  }
};

const resolveStoredPathSafe = (relPath) => {
  const cleanRel = String(relPath || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  const abs = path.resolve(process.cwd(), "public", cleanRel);
  if (!abs.startsWith(LAMPIRAN_ROOT + path.sep)) return null;
  return abs;
};

const sanitizeCabangDir = (cabang) =>
  String(cabang || "UMUM")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "") || "UMUM";

const sanitizeNamaAsli = (name) =>
  path.basename(String(name || "gambar")).slice(0, 255);

// ── Helper DB ─────────────────────────────────────────────────────────────
const writeLog = async (
  conn,
  { nomor, dtlId = null, aksi, dari = null, ke = null, catatan = null, actor },
) => {
  await conn.query(
    `INSERT INTO tpengajuan_sistem_log
       (log_nomor, log_dtl_id, log_aksi, log_status_dari, log_status_ke,
        log_catatan, log_user_kode, log_user_nama, log_created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [nomor, dtlId, aksi, dari, ke, catatan, actor.kode, actor.nama],
  );
};

const syncStatusHeader = async (conn, nomor, userKode) => {
  const [rows] = await conn.query(
    `SELECT pjsd_status_item FROM tpengajuan_sistem_dtl WHERE pjsd_nomor = ?`,
    [nomor],
  );
  const nextStatus = hitungStatusHeader(rows.map((r) => r.pjsd_status_item));
  await conn.query(
    `UPDATE tpengajuan_sistem_hdr
     SET pjs_status = ?, user_modified = ?, date_modified = NOW()
     WHERE pjs_nomor = ?`,
    [nextStatus, userKode, nomor],
  );
  return nextStatus;
};

const getNextNomor = async (conn, tanggalStr) => {
  const periode = `${tanggalStr.slice(2, 4)}${tanggalStr.slice(5, 7)}`; // YYMM
  await conn.query(
    `INSERT INTO tpengajuan_sistem_counter (pjs_periode, pjs_last_no)
     VALUES (?, 0)
     ON DUPLICATE KEY UPDATE pjs_periode = VALUES(pjs_periode)`,
    [periode],
  );
  const [rows] = await conn.query(
    `SELECT pjs_last_no FROM tpengajuan_sistem_counter
     WHERE pjs_periode = ? FOR UPDATE`,
    [periode],
  );
  const nextNo = Number(rows[0].pjs_last_no) + 1;
  if (nextNo > 9999) {
    throw createHttpError(
      400,
      `Nomor urut periode ${periode} sudah mencapai batas 9999.`,
    );
  }
  await conn.query(
    `UPDATE tpengajuan_sistem_counter SET pjs_last_no = ? WHERE pjs_periode = ?`,
    [nextNo, periode],
  );
  return `PJS.${periode}.${String(nextNo).padStart(4, "0")}`;
};

const lockHeader = async (conn, nomor) => {
  const [rows] = await conn.query(
    `SELECT * FROM tpengajuan_sistem_hdr WHERE pjs_nomor = ? FOR UPDATE`,
    [nomor],
  );
  if (!rows.length) {
    throw createHttpError(404, `Pengajuan ${nomor} tidak ditemukan.`);
  }
  return rows[0];
};

const sanitizeDetailPayload = (rawItems) => {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw createHttpError(400, "Minimal harus ada 1 poin pengajuan.");
  }

  const seenIds = new Set();
  return rawItems.map((it, idx) => {
    const label = `Baris #${idx + 1}`;
    const id = it?.id ? Number(it.id) : null;
    if (id !== null) {
      if (!Number.isInteger(id) || id <= 0) {
        throw createHttpError(400, `${label}: ID detail tidak valid.`);
      }
      if (seenIds.has(id)) {
        throw createHttpError(400, `${label}: ID detail duplikat.`);
      }
      seenIds.add(id);
    }

    const judul = String(it?.judul || "").trim();
    const modul = String(it?.modul || "").trim();
    const isi = String(it?.isi || "").trim();
    if (!judul)
      throw createHttpError(400, `${label}: Judul singkat wajib diisi.`);
    if (!modul)
      throw createHttpError(
        400,
        `${label}: Modul / menu terdampak wajib diisi.`,
      );
    if (!isi)
      throw createHttpError(400, `${label}: Isi pengajuan wajib diisi.`);

    validateMaxLen(judul, 100, `${label} (Judul)`);
    validateMaxLen(modul, 100, `${label} (Modul)`);

    const noRefTransaksi = trimOrNull(it?.noRefTransaksi);
    validateMaxLen(noRefTransaksi, 100, `${label} (No. Ref Transaksi)`);

    const targetTglRaw = trimOrNull(it?.targetTgl);
    if (targetTglRaw && !isValidDate(targetTglRaw)) {
      throw createHttpError(
        400,
        `${label}: Format target tanggal tidak valid (YYYY-MM-DD).`,
      );
    }

    const keparahanRaw = normUpper(it?.keparahanUser || "NORMAL");
    const keparahanUser = KEPARAHAN_LIST.includes(keparahanRaw)
      ? keparahanRaw
      : "NORMAL";

    return {
      id,
      judul,
      modul,
      isi,
      noRefTransaksi,
      harapanManfaat: trimOrNull(it?.harapanManfaat),
      waktuKejadian: normalizeDateTime(it?.waktuKejadian),
      targetTgl: targetTglRaw,
    };
  });
};

// ── 1) Lookup menu dari tmenu (pagination mengikuti format SpkSearchModal) ──
const searchMenus = async (query) => {
  const term = String(query.q ?? query.search ?? "").trim();
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const offset = (page - 1) * limit;

  const conds = ["TRIM(men_nama) <> ''"];
  const params = [];

  if (term) {
    const like = `%${term}%`;
    conds.push(`(
      CAST(men_id AS CHAR) LIKE ?
      OR men_nama LIKE ?
      OR men_menu LIKE ?
      OR men_keterangan LIKE ?
      OR IFNULL(web_route, '') LIKE ?
    )`);
    params.push(like, like, like, like, like);
  }

  const whereSql = conds.join(" AND ");

  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM tmenu WHERE ${whereSql}`,
    params,
  );

  const [rows] = await pool.query(
    `SELECT
       men_id AS id,
       TRIM(men_nama) AS nama,
       TRIM(men_menu) AS menu,
       TRIM(men_keterangan) AS keterangan,
       men_modul AS modul,
       NULLIF(TRIM(IFNULL(web_route, '')), '') AS webRoute
     FROM tmenu
     WHERE ${whereSql}
     ORDER BY men_modul ASC, men_urut ASC, men_id ASC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return {
    items: rows,
    total: Number(countRow.total || 0),
  };
};

// ── 2) Daftar PIC EDP aktif dari tuser ────────────────────────────────────
const getPicEdpList = async () => {
  const [rows] = await pool.query(
    `SELECT
       TRIM(user_kode) AS kode,
       TRIM(user_nama) AS nama,
       TRIM(user_bagian) AS bagian,
       TRIM(user_cab) AS cabang
     FROM tuser
     WHERE user_aktif = 0 AND UPPER(TRIM(user_bagian)) IN (?)
     ORDER BY user_nama ASC`,
    [BAGIAN_EDP],
  );
  return rows;
};

// ── 3) Load form lengkap + flag izin per dokumen & per item ───────────────
const getFormData = async (nomor, jwtUser) => {
  const actor = await getActor(jwtUser);
  const detail = await getDetail(nomor, jwtUser);

  const isOwner = detail.header.UserKode === actor.kode;
  const canManageDraft = actor.isAdmin || isOwner;
  const allDraft =
    detail.items.length > 0 &&
    detail.items.every((it) => it.StatusItem === "DRAFT");

  const items = detail.items.map((it) => ({
    ...it,
    BisaEdit: canManageDraft && it.StatusItem === "DRAFT",
    BisaBatal: canManageDraft && BATAL_ALLOWED_STATUS.has(it.StatusItem),
    BisaAudit: (actor.isAdmin || actor.isAudit) && it.StatusItem === "DIAJUKAN",
    BisaEdp:
      (actor.isAdmin || actor.isEdp) && EDP_ALLOWED_STATUS.has(it.StatusItem),
    BisaUploadPengaju: canManageDraft && it.StatusItem === "DRAFT",
    BisaUploadEdp:
      (actor.isAdmin || actor.isEdp) &&
      EDP_UPLOAD_ALLOWED_STATUS.has(it.StatusItem),
  }));

  return {
    ...detail,
    items,
    actor: {
      kode: actor.kode,
      nama: actor.nama,
      bagian: actor.bagian,
      cabang: actor.cabang,
      role: actor.role,
      isAdmin: actor.isAdmin,
      isAudit: actor.isAudit,
      isEdp: actor.isEdp,
    },
    permissions: {
      isOwner,
      bisaUbahJenis: canManageDraft && allDraft,
      bisaSimpanDraft: canManageDraft,
      bisaSubmit:
        canManageDraft && items.some((it) => it.StatusItem === "DRAFT"),
      bisaAudit: items.some((it) => it.BisaAudit),
      bisaEdp: items.some((it) => it.BisaEdp),
      bisaDuplikasi: true,
    },
  };
};

// ── 4) Create Draft baru (generate PJS.YYMM.XXXX) ─────────────────────────
const createDraft = async (payload, jwtUser) => {
  const actor = await getActor(jwtUser);
  const jenis = normUpper(payload?.jenis);
  if (!JENIS_LIST.includes(jenis)) {
    throw createHttpError(
      400,
      "Jenis pengajuan wajib dipilih (KOMPLAIN atau UPDATE).",
    );
  }

  const keterangan = trimOrNull(payload?.keterangan);
  const refNomor = trimOrNull(payload?.refNomor);
  validateMaxLen(refNomor, 15, "No. Referensi Pengajuan");
  const cleanItems = sanitizeDetailPayload(payload?.items);

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    if (refNomor) {
      const [refRows] = await conn.query(
        `SELECT pjs_nomor FROM tpengajuan_sistem_hdr WHERE pjs_nomor = ? LIMIT 1`,
        [refNomor],
      );
      if (!refRows.length) {
        throw createHttpError(
          400,
          `Nomor referensi ${refNomor} tidak ditemukan.`,
        );
      }
    }

    const tanggal = todayLocal();
    const nomor = await getNextNomor(conn, tanggal);

    await conn.query(
      `INSERT INTO tpengajuan_sistem_hdr
         (pjs_nomor, pjs_tanggal, pjs_jenis, pjs_status,
          pjs_user_kode, pjs_user_nama, pjs_bagian, pjs_cabang,
          pjs_keterangan, pjs_ref_nomor, user_create, date_create)
       VALUES (?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        nomor,
        tanggal,
        jenis,
        actor.kode,
        actor.nama,
        actor.bagian,
        actor.cabang,
        keterangan,
        refNomor,
        actor.kode,
      ],
    );

    for (let i = 0; i < cleanItems.length; i++) {
      const it = cleanItems[i];
      const [ins] = await conn.query(
        `INSERT INTO tpengajuan_sistem_dtl
           (pjsd_nomor, pjsd_urut, pjsd_judul, pjsd_modul, pjsd_isi,
            pjsd_no_ref_transaksi, pjsd_harapan_manfaat,
            pjsd_waktu_kejadian, pjsd_target_tgl,
            pjsd_status_item, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, NOW())`,
        [
          nomor,
          i + 1,
          it.judul,
          it.modul,
          it.isi,
          it.noRefTransaksi,
          it.harapanManfaat,
          it.waktuKejadian,
          it.targetTgl,
          actor.kode,
        ],
      );
      await writeLog(conn, {
        nomor,
        dtlId: ins.insertId,
        aksi: "CREATE",
        dari: null,
        ke: "DRAFT",
        catatan: it.judul,
        actor,
      });
    }

    await conn.commit();
    return {
      message: `Draft pengajuan ${nomor} berhasil dibuat.`,
      nomor,
      data: await getFormData(nomor, jwtUser),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── 5) Update Draft (in-place update, menjaga lampiran tidak cascade-delete)
const updateDraft = async (nomor, payload, jwtUser) => {
  const actor = await getActor(jwtUser);
  const cleanItems = sanitizeDetailPayload(payload?.items);
  const keterangan = trimOrNull(payload?.keterangan);
  const jenisInput = payload?.jenis ? normUpper(payload.jenis) : null;
  if (jenisInput && !JENIS_LIST.includes(jenisInput)) {
    throw createHttpError(400, "Jenis pengajuan tidak valid.");
  }

  const filesToDeleteAfterCommit = [];
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const hdr = await lockHeader(conn, nomor);
    if (!actor.isAdmin && hdr.pjs_user_kode !== actor.kode) {
      throw createHttpError(
        403,
        "Hanya pembuat dokumen atau Admin yang dapat mengubah draft ini.",
      );
    }

    const [existingRows] = await conn.query(
      `SELECT pjsd_id, pjsd_urut, pjsd_status_item
       FROM tpengajuan_sistem_dtl
       WHERE pjsd_nomor = ?
       ORDER BY pjsd_urut ASC`,
      [nomor],
    );

    const existingMap = new Map(
      existingRows.map((r) => [Number(r.pjsd_id), r]),
    );
    const draftRows = existingRows.filter(
      (r) => r.pjsd_status_item === "DRAFT",
    );
    const nonDraftRows = existingRows.filter(
      (r) => r.pjsd_status_item !== "DRAFT",
    );

    // Jenis hanya boleh diubah selama seluruh item masih DRAFT
    let finalJenis = hdr.pjs_jenis;
    if (jenisInput && jenisInput !== hdr.pjs_jenis) {
      if (nonDraftRows.length > 0) {
        throw createHttpError(
          400,
          "Jenis pengajuan tidak bisa diubah karena sudah ada item yang diajukan/diproses.",
        );
      }
      finalJenis = jenisInput;
    }

    // Validasi id item masuk
    const keptDraftIds = new Set();
    for (const it of cleanItems) {
      if (it.id !== null) {
        const found = existingMap.get(it.id);
        if (!found) {
          throw createHttpError(
            400,
            `Item ID ${it.id} tidak ditemukan pada ${nomor}.`,
          );
        }
        if (found.pjsd_status_item === "DRAFT") keptDraftIds.add(it.id);
      }
    }

    // Hapus item DRAFT yang dihilangkan dari payload (file fisik dihapus setelah commit)
    const deletedDraftIds = draftRows
      .map((r) => Number(r.pjsd_id))
      .filter((id) => !keptDraftIds.has(id));

    if (deletedDraftIds.length > 0) {
      const [lampRows] = await conn.query(
        `SELECT pjsl_path FROM tpengajuan_sistem_lampiran
         WHERE pjsl_nomor = ? AND pjsl_dtl_id IN (?)`,
        [nomor, deletedDraftIds],
      );
      for (const l of lampRows) filesToDeleteAfterCommit.push(l.pjsl_path);

      await conn.query(
        `DELETE FROM tpengajuan_sistem_dtl
         WHERE pjsd_nomor = ? AND pjsd_id IN (?) AND pjsd_status_item = 'DRAFT'`,
        [nomor, deletedDraftIds],
      );
    }

    // Geser sementara pjsd_urut agar tidak bentrok dengan UNIQUE KEY (pjsd_nomor, pjsd_urut)
    await conn.query(
      `UPDATE tpengajuan_sistem_dtl SET pjsd_urut = pjsd_urut + 100000 WHERE pjsd_nomor = ?`,
      [nomor],
    );

    let seq = 1;
    // Item non-DRAFT mempertahankan urutan relatif di depan (tidak dimodifikasi isinya)
    for (const r of nonDraftRows) {
      await conn.query(
        `UPDATE tpengajuan_sistem_dtl SET pjsd_urut = ? WHERE pjsd_id = ?`,
        [seq++, r.pjsd_id],
      );
    }

    // Update DRAFT lama di tempat & insert DRAFT baru
    for (const it of cleanItems) {
      if (it.id !== null) {
        const found = existingMap.get(it.id);
        if (found.pjsd_status_item !== "DRAFT") continue;

        await conn.query(
          `UPDATE tpengajuan_sistem_dtl
           SET pjsd_urut = ?, pjsd_judul = ?, pjsd_modul = ?, pjsd_isi = ?,
               pjsd_no_ref_transaksi = ?, pjsd_harapan_manfaat = ?,
               pjsd_waktu_kejadian = ?, pjsd_target_tgl = ?,
               user_modified = ?, date_modified = NOW()
           WHERE pjsd_id = ? AND pjsd_nomor = ? AND pjsd_status_item = 'DRAFT'`,
          [
            seq++,
            it.judul,
            it.modul,
            it.isi,
            it.noRefTransaksi,
            it.harapanManfaat,
            it.waktuKejadian,
            it.targetTgl,
            actor.kode,
            it.id,
            nomor,
          ],
        );
      } else {
        const [ins] = await conn.query(
          `INSERT INTO tpengajuan_sistem_dtl
             (pjsd_nomor, pjsd_urut, pjsd_judul, pjsd_modul, pjsd_isi,
              pjsd_no_ref_transaksi, pjsd_harapan_manfaat,
              pjsd_waktu_kejadian, pjsd_target_tgl,
              pjsd_status_item, user_create, date_create)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, NOW())`,
          [
            nomor,
            seq++,
            it.judul,
            it.modul,
            it.isi,
            it.noRefTransaksi,
            it.harapanManfaat,
            it.waktuKejadian,
            it.targetTgl,
            actor.kode,
          ],
        );
        await writeLog(conn, {
          nomor,
          dtlId: ins.insertId,
          aksi: "TAMBAH_ITEM",
          dari: null,
          ke: "DRAFT",
          catatan: it.judul,
          actor,
        });
      }
    }

    await conn.query(
      `UPDATE tpengajuan_sistem_hdr
       SET pjs_jenis = ?, pjs_keterangan = ?, user_modified = ?, date_modified = NOW()
       WHERE pjs_nomor = ?`,
      [finalJenis, keterangan, actor.kode, nomor],
    );

    await syncStatusHeader(conn, nomor, actor.kode);
    await writeLog(conn, {
      nomor,
      dtlId: null,
      aksi: "UPDATE_DRAFT",
      dari: hdr.pjs_status,
      ke: null,
      catatan: "Pembaruan isi draft pengajuan.",
      actor,
    });

    await conn.commit();

    // Hapus file fisik orphan setelah DB commit berhasil
    for (const rel of filesToDeleteAfterCommit) {
      await unlinkIgnoreMissing(resolveStoredPathSafe(rel));
    }

    return {
      message: `Draft pengajuan ${nomor} berhasil disimpan.`,
      nomor,
      data: await getFormData(nomor, jwtUser),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── 6) Ajukan item DRAFT ke Audit (DRAFT -> DIAJUKAN) ─────────────────────
const submitDraft = async (nomor, payload, jwtUser) => {
  const actor = await getActor(jwtUser);
  const targetIds = Array.isArray(payload?.dtlIds)
    ? payload.dtlIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : null;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const hdr = await lockHeader(conn, nomor);
    if (!actor.isAdmin && hdr.pjs_user_kode !== actor.kode) {
      throw createHttpError(
        403,
        "Hanya pembuat dokumen atau Admin yang dapat mengajukan dokumen ini.",
      );
    }

    const [draftRows] = await conn.query(
      `SELECT d.pjsd_id, d.pjsd_urut, d.pjsd_judul, d.pjsd_modul, d.pjsd_isi,
              (SELECT COUNT(*) FROM tpengajuan_sistem_lampiran l
               WHERE l.pjsl_dtl_id = d.pjsd_id AND l.pjsl_tipe = 'PENGAJU') AS jml_gambar
       FROM tpengajuan_sistem_dtl d
       WHERE d.pjsd_nomor = ? AND d.pjsd_status_item = 'DRAFT'
       ${targetIds && targetIds.length > 0 ? "AND d.pjsd_id IN (?)" : ""}
       ORDER BY d.pjsd_urut ASC`,
      targetIds && targetIds.length > 0 ? [nomor, targetIds] : [nomor],
    );

    if (!draftRows.length) {
      throw createHttpError(
        400,
        "Tidak ada item berstatus DRAFT yang bisa diajukan.",
      );
    }

    // Validasi wajib gambar untuk jenis KOMPLAIN
    for (const r of draftRows) {
      if (
        !String(r.pjsd_judul || "").trim() ||
        !String(r.pjsd_modul || "").trim() ||
        !String(r.pjsd_isi || "").trim()
      ) {
        throw createHttpError(
          400,
          `Item #${r.pjsd_urut}: Judul, modul, dan isi pengajuan harus lengkap sebelum diajukan.`,
        );
      }
      if (hdr.pjs_jenis === "KOMPLAIN" && Number(r.jml_gambar) < 1) {
        throw createHttpError(
          400,
          `Item #${r.pjsd_urut} ("${r.pjsd_judul}") wajib melampirkan minimal 1 gambar untuk jenis KOMPLAIN.`,
        );
      }
    }

    const ids = draftRows.map((r) => r.pjsd_id);
    await conn.query(
      `UPDATE tpengajuan_sistem_dtl
       SET pjsd_status_item = 'DIAJUKAN', user_modified = ?, date_modified = NOW()
       WHERE pjsd_id IN (?)`,
      [actor.kode, ids],
    );

    await conn.query(
      `UPDATE tpengajuan_sistem_hdr
       SET date_submit = COALESCE(date_submit, NOW()), user_modified = ?, date_modified = NOW()
       WHERE pjs_nomor = ?`,
      [actor.kode, nomor],
    );

    for (const r of draftRows) {
      await writeLog(conn, {
        nomor,
        dtlId: r.pjsd_id,
        aksi: "SUBMIT",
        dari: "DRAFT",
        ke: "DIAJUKAN",
        catatan: `Diajukan ke Audit (${r.pjsd_judul}).`,
        actor,
      });
    }

    await syncStatusHeader(conn, nomor, actor.kode);
    await conn.commit();

    return {
      message: `${draftRows.length} item pada ${nomor} berhasil diajukan ke Audit.`,
      data: await getFormData(nomor, jwtUser),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── 7) Batalkan 1 item (sebelum dikerjakan EDP) ───────────────────────────
const cancelItem = async (nomor, dtlIdRaw, payload, jwtUser) => {
  const actor = await getActor(jwtUser);
  const dtlId = Number(dtlIdRaw);
  const alasanBatal = String(payload?.alasanBatal || "").trim();
  if (!alasanBatal) {
    throw createHttpError(400, "Alasan pembatalan wajib diisi.");
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const hdr = await lockHeader(conn, nomor);
    if (!actor.isAdmin && hdr.pjs_user_kode !== actor.kode) {
      throw createHttpError(
        403,
        "Hanya pembuat dokumen atau Admin yang dapat membatalkan item ini.",
      );
    }

    const [rows] = await conn.query(
      `SELECT * FROM tpengajuan_sistem_dtl WHERE pjsd_id = ? AND pjsd_nomor = ? FOR UPDATE`,
      [dtlId, nomor],
    );
    if (!rows.length) {
      throw createHttpError(404, "Item pengajuan tidak ditemukan.");
    }
    const item = rows[0];
    if (!BATAL_ALLOWED_STATUS.has(item.pjsd_status_item)) {
      throw createHttpError(
        400,
        `Item berstatus ${item.pjsd_status_item} tidak bisa dibatalkan oleh pengaju.`,
      );
    }

    await conn.query(
      `UPDATE tpengajuan_sistem_dtl
       SET pjsd_status_item = 'BATAL',
           pjsd_alasan_batal = ?,
           pjsd_user_batal = ?,
           pjsd_tgl_batal = NOW(),
           user_modified = ?,
           date_modified = NOW()
       WHERE pjsd_id = ?`,
      [alasanBatal, actor.kode, actor.kode, dtlId],
    );

    await writeLog(conn, {
      nomor,
      dtlId,
      aksi: "BATAL",
      dari: item.pjsd_status_item,
      ke: "BATAL",
      catatan: alasanBatal,
      actor,
    });

    await syncStatusHeader(conn, nomor, actor.kode);
    await conn.commit();

    return {
      message: `Item #${item.pjsd_urut} berhasil dibatalkan.`,
      data: await getFormData(nomor, jwtUser),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── 8) Keputusan Audit (single atau batch per dokumen) ────────────────────
const auditDecisions = async (nomor, payload, jwtUser) => {
  const actor = await getActor(jwtUser);
  if (!actor.isAdmin && !actor.isAudit) {
    throw createHttpError(
      403,
      "Aksi filter pengajuan hanya bisa dilakukan oleh bagian AUDIT.",
    );
  }

  const decisions = Array.isArray(payload?.decisions) ? payload.decisions : [];
  if (!decisions.length) {
    throw createHttpError(400, "Minimal 1 keputusan item wajib dikirim.");
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const hdr = await lockHeader(conn, nomor);
    const ids = decisions.map((d) => Number(d?.dtlId));
    if (ids.some((id) => !Number.isInteger(id) || id <= 0)) {
      throw createHttpError(400, "ID item pada keputusan Audit tidak valid.");
    }

    const [rows] = await conn.query(
      `SELECT d.*,
              (SELECT COUNT(*) FROM tpengajuan_sistem_lampiran l
               WHERE l.pjsl_dtl_id = d.pjsd_id AND l.pjsl_tipe = 'PENGAJU') AS jml_gambar
       FROM tpengajuan_sistem_dtl d
       WHERE d.pjsd_nomor = ? AND d.pjsd_id IN (?) FOR UPDATE`,
      [nomor, ids],
    );
    const rowMap = new Map(rows.map((r) => [Number(r.pjsd_id), r]));

    for (const dec of decisions) {
      const dtlId = Number(dec.dtlId);
      const item = rowMap.get(dtlId);
      if (!item) {
        throw createHttpError(
          404,
          `Item ID ${dtlId} tidak ditemukan pada ${nomor}.`,
        );
      }
      if (item.pjsd_status_item !== "DIAJUKAN") {
        throw createHttpError(
          400,
          `Item #${item.pjsd_urut} berstatus ${item.pjsd_status_item}, hanya status DIAJUKAN yang bisa difilter Audit.`,
        );
      }

      const aksi = normUpper(dec.aksi);
      const catatanAudit = trimOrNull(dec.catatanAudit);

      if (aksi === "DITINDAKLANJUTI") {
        if (hdr.pjs_jenis === "KOMPLAIN" && Number(item.jml_gambar) < 1) {
          throw createHttpError(
            400,
            `Item #${item.pjsd_urut} belum memiliki lampiran gambar untuk komplain.`,
          );
        }

        await conn.query(
          `UPDATE tpengajuan_sistem_dtl
           SET pjsd_status_item = 'DITINDAKLANJUTI',
               pjsd_catatan_audit = ?,
               pjsd_alasan_tolak = NULL,
               pjsd_user_audit = ?,
               pjsd_tgl_audit = NOW(),
               user_modified = ?,
               date_modified = NOW()
           WHERE pjsd_id = ?`,
          [catatanAudit, actor.kode, actor.kode, dtlId],
        );

        await writeLog(conn, {
          nomor,
          dtlId,
          aksi: "AUDIT_TERUSKAN",
          dari: "DIAJUKAN",
          ke: "DITINDAKLANJUTI",
          catatan: catatanAudit || "Diteruskan ke EDP.",
          actor,
        });
      } else if (aksi === "DITOLAK") {
        const alasanTolak = String(dec.alasanTolak || "").trim();
        if (!alasanTolak) {
          throw createHttpError(
            400,
            `Item #${item.pjsd_urut}: Alasan penolakan wajib diisi.`,
          );
        }

        await conn.query(
          `UPDATE tpengajuan_sistem_dtl
           SET pjsd_status_item = 'DITOLAK',
               pjsd_alasan_tolak = ?,
               pjsd_catatan_audit = ?,
               pjsd_user_audit = ?,
               pjsd_tgl_audit = NOW(),
               user_modified = ?,
               date_modified = NOW()
           WHERE pjsd_id = ?`,
          [alasanTolak, catatanAudit, actor.kode, actor.kode, dtlId],
        );

        await writeLog(conn, {
          nomor,
          dtlId,
          aksi: "AUDIT_TOLAK",
          dari: "DIAJUKAN",
          ke: "DITOLAK",
          catatan: alasanTolak,
          actor,
        });
      } else {
        throw createHttpError(
          400,
          `Aksi Audit tidak valid: "${dec.aksi}". Gunakan DITINDAKLANJUTI atau DITOLAK.`,
        );
      }
    }

    await syncStatusHeader(conn, nomor, actor.kode);
    await conn.commit();

    return {
      message: `${decisions.length} keputusan Audit pada ${nomor} berhasil disimpan.`,
      data: await getFormData(nomor, jwtUser),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── 9) Update Progress / Selesai oleh EDP ─────────────────────────────────
const updateEdp = async (nomor, dtlIdRaw, payload, jwtUser) => {
  const actor = await getActor(jwtUser);
  if (!actor.isAdmin && !actor.isEdp) {
    throw createHttpError(
      403,
      "Update progress pengerjaan hanya bisa dilakukan oleh bagian EDP.",
    );
  }

  const dtlId = Number(dtlIdRaw);
  const statusTujuan = normUpper(payload?.statusTujuan);
  if (statusTujuan !== "PROGRESS" && statusTujuan !== "SELESAI") {
    throw createHttpError(
      400,
      "Status tujuan EDP harus PROGRESS atau SELESAI.",
    );
  }

  const catatanEdp = trimOrNull(payload?.catatanEdp);
  if (statusTujuan === "SELESAI" && !catatanEdp) {
    throw createHttpError(
      400,
      "Catatan penyelesaian EDP wajib diisi saat menandai SELESAI.",
    );
  }

  const tahapRaw = trimOrNull(payload?.tahapEdp);
  let tahapEdp = tahapRaw ? normUpper(tahapRaw) : null;
  if (tahapEdp && !TAHAP_EDP_LIST.includes(tahapEdp)) {
    throw createHttpError(
      400,
      `Tahap EDP tidak valid. Pilihan: ${TAHAP_EDP_LIST.join(", ")}.`,
    );
  }
  if (statusTujuan === "SELESAI" && !tahapEdp) tahapEdp = "DEPLOY";

  const estimasiSelesai = trimOrNull(payload?.estimasiSelesai);
  if (estimasiSelesai && !isValidDate(estimasiSelesai)) {
    throw createHttpError(
      400,
      "Format estimasi selesai tidak valid (YYYY-MM-DD).",
    );
  }

  let progressPct = Number(
    payload?.progressPct ?? (statusTujuan === "SELESAI" ? 100 : 0),
  );
  if (Number.isNaN(progressPct)) progressPct = 0;
  progressPct =
    statusTujuan === "SELESAI"
      ? 100
      : Math.max(0, Math.min(99, Math.round(progressPct)));

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await lockHeader(conn, nomor);
    const [rows] = await conn.query(
      `SELECT * FROM tpengajuan_sistem_dtl WHERE pjsd_id = ? AND pjsd_nomor = ? FOR UPDATE`,
      [dtlId, nomor],
    );
    if (!rows.length) {
      throw createHttpError(404, "Item pengajuan tidak ditemukan.");
    }
    const item = rows[0];
    if (!EDP_ALLOWED_STATUS.has(item.pjsd_status_item)) {
      throw createHttpError(
        400,
        `Item berstatus ${item.pjsd_status_item} tidak dapat diperbarui oleh EDP.`,
      );
    }

    // Tentukan PIC EDP (default user EDP login bila tidak dikirim)
    const picKodeInput =
      trimOrNull(payload?.picEdp) || item.pjsd_pic_edp || actor.kode;
    const [picRows] = await conn.query(
      `SELECT user_kode, user_nama FROM tuser WHERE user_kode = ? LIMIT 1`,
      [picKodeInput],
    );
    if (!picRows.length) {
      throw createHttpError(400, `PIC EDP "${picKodeInput}" tidak ditemukan.`);
    }
    const picKode = String(picRows[0].user_kode).trim();
    const picNama = String(picRows[0].user_nama).trim();

    await conn.query(
      `UPDATE tpengajuan_sistem_dtl
       SET pjsd_status_item = ?,
           pjsd_pic_edp = ?,
           pjsd_pic_edp_nama = ?,
           pjsd_progress_pct = ?,
           pjsd_tahap_edp = ?,
           pjsd_catatan_edp = ?,
           pjsd_estimasi_selesai = ?,
           pjsd_tgl_mulai = COALESCE(pjsd_tgl_mulai, NOW()),
           pjsd_tgl_selesai = IF(? = 'SELESAI', NOW(), NULL),
           user_modified = ?,
           date_modified = NOW()
       WHERE pjsd_id = ?`,
      [
        statusTujuan,
        picKode,
        picNama,
        progressPct,
        tahapEdp,
        catatanEdp,
        estimasiSelesai,
        statusTujuan,
        actor.kode,
        dtlId,
      ],
    );

    await writeLog(conn, {
      nomor,
      dtlId,
      aksi: statusTujuan === "SELESAI" ? "EDP_SELESAI" : "EDP_PROGRESS",
      dari: item.pjsd_status_item,
      ke: statusTujuan,
      catatan: catatanEdp || `Progress ${progressPct}% (${tahapEdp || "-"})`,
      actor,
    });

    await syncStatusHeader(conn, nomor, actor.kode);
    await conn.commit();

    return {
      message:
        statusTujuan === "SELESAI"
          ? `Item #${item.pjsd_urut} ditandai SELESAI.`
          : `Progress item #${item.pjsd_urut} diperbarui ke ${progressPct}%.`,
      data: await getFormData(nomor, jwtUser),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── 10) Upload multi-gambar lampiran per item ─────────────────────────────
const uploadLampiran = async (nomor, dtlIdRaw, tipeRaw, files, jwtUser) => {
  const tempFiles = Array.isArray(files) ? files : [];
  const writtenAbsPaths = [];
  let conn = null;

  try {
    if (!tempFiles.length) {
      throw createHttpError(400, "Tidak ada file gambar yang diunggah.");
    }

    const actor = await getActor(jwtUser);
    const dtlId = Number(dtlIdRaw);
    const tipe = normUpper(tipeRaw || "PENGAJU");
    if (tipe !== "PENGAJU" && tipe !== "BUKTI_EDP") {
      throw createHttpError(400, "Tipe lampiran harus PENGAJU atau BUKTI_EDP.");
    }

    // Validasi ukuran & magic bytes sebelum membuka transaksi DB
    const validated = [];
    for (const file of tempFiles) {
      if (file.size > MAX_FILE_BYTES) {
        throw createHttpError(
          400,
          `File "${file.originalname}" melebihi batas maksimal ${Math.round(
            MAX_FILE_BYTES / (1024 * 1024),
          )} MB.`,
        );
      }
      const detected = detectImageType(file.path);
      if (!detected) {
        throw createHttpError(
          400,
          `File "${file.originalname}" bukan gambar JPG, PNG, atau WEBP yang valid.`,
        );
      }
      validated.push({ file, detected });
    }

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const hdr = await lockHeader(conn, nomor);
    const [itemRows] = await conn.query(
      `SELECT * FROM tpengajuan_sistem_dtl WHERE pjsd_id = ? AND pjsd_nomor = ? FOR UPDATE`,
      [dtlId, nomor],
    );
    if (!itemRows.length) {
      throw createHttpError(404, "Item pengajuan tidak ditemukan.");
    }
    const item = itemRows[0];

    if (tipe === "PENGAJU") {
      if (!actor.isAdmin && hdr.pjs_user_kode !== actor.kode) {
        throw createHttpError(
          403,
          "Hanya pembuat dokumen atau Admin yang dapat mengunggah lampiran pengaju.",
        );
      }
      if (item.pjsd_status_item !== "DRAFT") {
        throw createHttpError(
          400,
          "Lampiran pengaju hanya dapat ditambahkan saat item berstatus DRAFT.",
        );
      }
    } else {
      if (!actor.isAdmin && !actor.isEdp) {
        throw createHttpError(
          403,
          "Hanya bagian EDP atau Admin yang dapat mengunggah bukti penyelesaian.",
        );
      }
      if (!EDP_UPLOAD_ALLOWED_STATUS.has(item.pjsd_status_item)) {
        throw createHttpError(
          400,
          `Bukti EDP tidak dapat diunggah pada status ${item.pjsd_status_item}.`,
        );
      }
    }

    const [[countRow]] = await conn.query(
      `SELECT COUNT(*) AS jml FROM tpengajuan_sistem_lampiran
       WHERE pjsl_dtl_id = ? AND pjsl_tipe = ?`,
      [dtlId, tipe],
    );
    const existingCount = Number(countRow.jml || 0);
    if (existingCount + validated.length > MAX_FILES_PER_ITEM) {
      throw createHttpError(
        400,
        `Maksimal ${MAX_FILES_PER_ITEM} gambar ${tipe} per item (sudah ada ${existingCount}).`,
      );
    }

    const safeCabang = sanitizeCabangDir(hdr.pjs_cabang);
    const targetDir = path.join(LAMPIRAN_ROOT, safeCabang, "pengajuan-sistem");
    await fs.promises.mkdir(targetDir, { recursive: true });

    const safeNomor = nomor.replace(/[^A-Z0-9_-]/gi, "-");
    const tipeSlug = tipe === "BUKTI_EDP" ? "edp" : "pengaju";

    for (const { file, detected } of validated) {
      const rand = crypto.randomBytes(4).toString("hex");
      const filename = `${safeNomor}-${dtlId}-${tipeSlug}-${Date.now()}-${rand}.${detected.ext}`;
      const destAbs = path.join(targetDir, filename);
      const relPath = `images/cabang/${safeCabang}/pengajuan-sistem/${filename}`;

      await moveFileSafe(file.path, destAbs);
      writtenAbsPaths.push(destAbs);

      await conn.query(
        `INSERT INTO tpengajuan_sistem_lampiran
           (pjsl_nomor, pjsl_dtl_id, pjsl_tipe, pjsl_nama_asli,
            pjsl_path, pjsl_mime, pjsl_size_byte, user_upload, date_upload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          nomor,
          dtlId,
          tipe,
          sanitizeNamaAsli(file.originalname),
          relPath,
          detected.mime,
          file.size,
          actor.kode,
        ],
      );
    }

    await writeLog(conn, {
      nomor,
      dtlId,
      aksi: "UPLOAD_LAMPIRAN",
      dari: item.pjsd_status_item,
      ke: item.pjsd_status_item,
      catatan: `Unggah ${validated.length} gambar (${tipe}).`,
      actor,
    });

    await conn.commit();

    return {
      message: `${validated.length} gambar berhasil diunggah.`,
      data: await getFormData(nomor, jwtUser),
    };
  } catch (err) {
    if (conn) await conn.rollback();
    for (const p of writtenAbsPaths) await unlinkIgnoreMissing(p);
    throw err;
  } finally {
    if (conn) conn.release();
    for (const f of tempFiles) await unlinkIgnoreMissing(f.path);
  }
};

// ── 11) Hapus 1 lampiran gambar ───────────────────────────────────────────
const deleteLampiran = async (nomor, lampiranIdRaw, jwtUser) => {
  const actor = await getActor(jwtUser);
  const lampiranId = Number(lampiranIdRaw);

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const hdr = await lockHeader(conn, nomor);
    const [rows] = await conn.query(
      `SELECT l.*, d.pjsd_status_item
       FROM tpengajuan_sistem_lampiran l
       JOIN tpengajuan_sistem_dtl d ON d.pjsd_id = l.pjsl_dtl_id
       WHERE l.pjsl_id = ? AND l.pjsl_nomor = ? FOR UPDATE`,
      [lampiranId, nomor],
    );
    if (!rows.length) {
      throw createHttpError(404, "Lampiran tidak ditemukan.");
    }
    const lamp = rows[0];

    if (lamp.pjsl_tipe === "PENGAJU") {
      if (!actor.isAdmin && hdr.pjs_user_kode !== actor.kode) {
        throw createHttpError(
          403,
          "Hanya pembuat dokumen atau Admin yang dapat menghapus lampiran ini.",
        );
      }
      if (lamp.pjsd_status_item !== "DRAFT") {
        throw createHttpError(
          400,
          "Lampiran tidak boleh dihapus setelah item keluar dari status DRAFT.",
        );
      }
    } else {
      if (!actor.isAdmin && !actor.isEdp) {
        throw createHttpError(
          403,
          "Hanya bagian EDP atau Admin yang dapat menghapus bukti EDP ini.",
        );
      }
      if (!EDP_UPLOAD_ALLOWED_STATUS.has(lamp.pjsd_status_item)) {
        throw createHttpError(
          400,
          `Bukti EDP tidak dapat dihapus pada status ${lamp.pjsd_status_item}.`,
        );
      }
    }

    await conn.query(
      `DELETE FROM tpengajuan_sistem_lampiran WHERE pjsl_id = ?`,
      [lampiranId],
    );

    await writeLog(conn, {
      nomor,
      dtlId: lamp.pjsl_dtl_id,
      aksi: "HAPUS_LAMPIRAN",
      dari: lamp.pjsd_status_item,
      ke: lamp.pjsd_status_item,
      catatan: `Hapus lampiran (${lamp.pjsl_tipe}): ${lamp.pjsl_nama_asli}`,
      actor,
    });

    await conn.commit();
    await unlinkIgnoreMissing(resolveStoredPathSafe(lamp.pjsl_path));

    return {
      message: "Lampiran berhasil dihapus.",
      data: await getFormData(nomor, jwtUser),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── 12) Duplikasi dokumen lama (DITOLAK/SELESAI) ke DRAFT baru ────────────
const duplicateToDraft = async (sourceNomor, jwtUser) => {
  const actor = await getActor(jwtUser);
  const src = await getDetail(sourceNomor, jwtUser);

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const tanggal = todayLocal();
    const nomorBaru = await getNextNomor(conn, tanggal);

    await conn.query(
      `INSERT INTO tpengajuan_sistem_hdr
         (pjs_nomor, pjs_tanggal, pjs_jenis, pjs_status,
          pjs_user_kode, pjs_user_nama, pjs_bagian, pjs_cabang,
          pjs_keterangan, pjs_ref_nomor, user_create, date_create)
       VALUES (?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        nomorBaru,
        tanggal,
        src.header.Jenis,
        actor.kode,
        actor.nama,
        actor.bagian,
        actor.cabang,
        src.header.Keterangan,
        sourceNomor,
        actor.kode,
      ],
    );

    for (let i = 0; i < src.items.length; i++) {
      const it = src.items[i];
      const [ins] = await conn.query(
        `INSERT INTO tpengajuan_sistem_dtl
           (pjsd_nomor, pjsd_urut, pjsd_judul, pjsd_modul, pjsd_isi,
            pjsd_no_ref_transaksi, pjsd_harapan_manfaat,
            pjsd_waktu_kejadian, pjsd_target_tgl,
            pjsd_status_item, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, NOW())`,
        [
          nomorBaru,
          i + 1,
          it.Judul,
          it.Modul,
          it.Isi,
          it.NoRefTransaksi,
          it.HarapanManfaat,
          it.WaktuKejadian
            ? normalizeDateTime(
                typeof it.WaktuKejadian === "string"
                  ? it.WaktuKejadian.replace("T", " ").slice(0, 19)
                  : `${it.WaktuKejadian.getFullYear()}-${pad2(it.WaktuKejadian.getMonth() + 1)}-${pad2(it.WaktuKejadian.getDate())} ${pad2(it.WaktuKejadian.getHours())}:${pad2(it.WaktuKejadian.getMinutes())}:${pad2(it.WaktuKejadian.getSeconds())}`,
              )
            : null,
          it.TargetTgl
            ? typeof it.TargetTgl === "string"
              ? it.TargetTgl.slice(0, 10)
              : `${it.TargetTgl.getFullYear()}-${pad2(it.TargetTgl.getMonth() + 1)}-${pad2(it.TargetTgl.getDate())}`
            : null,
          actor.kode,
        ],
      );
      await writeLog(conn, {
        nomor: nomorBaru,
        dtlId: ins.insertId,
        aksi: "DUPLIKASI",
        dari: null,
        ke: "DRAFT",
        catatan: `Salinan dari ${sourceNomor} item #${it.Urut}.`,
        actor,
      });
    }

    await conn.commit();
    return {
      message: `Draft baru ${nomorBaru} berhasil dibuat dari ${sourceNomor}. Lampiran gambar perlu diunggah ulang bila diperlukan.`,
      nomor: nomorBaru,
      data: await getFormData(nomorBaru, jwtUser),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = {
  searchMenus,
  getPicEdpList,
  getFormData,
  createDraft,
  updateDraft,
  submitDraft,
  cancelItem,
  auditDecisions,
  updateEdp,
  uploadLampiran,
  deleteLampiran,
  duplicateToDraft,
};
