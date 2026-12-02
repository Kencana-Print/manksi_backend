const db = require("../../config/database");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const sharp = require("sharp");
const {
  galat,
  teks,
  norm,
  adalahSuperadmin,
  cabangUser,
} = require("./lhk/lhkCommon");
const { pastikanMapPunyaLhk } = require("./lhk/lhkGerbangRantai");

const T = {
  memo: "tmemospk",
  bast: "tkesesuaianmap",
  master: "tkesesuaian",
  bahan: "tkesesuaianmap_komponen",
  lock: "tkesesuaianmap_lock",
  barang: "tbarang_new",
  garmenBrg: "tgarmen_brg",
  stokObat: "tmasterstok_obat",
  putus: "tkesesuaianmap_keputusan",
  proof: "tkesesuaianmap_proof",
};

const DIVISI_SPANDUK = 1;
const KTG_BAHAN_UTAMA = "1";
// Kode tjenisbarang untuk "jenis bahan baku". Diisi setelah dikonfirmasi;
// selama kosong, filter jenis tidak dipakai.
const JENIS_BAHAN_BAKU = [];
// Urutan tampil: Bahan, Warna, Gambar, Desain Font, Desain Gambar, Finishing, Ukuran
const KESESUAIAN_SPANDUK = [11, 12, 5, 13, 14, 7, 10];
const KODE_SESUAI_BAHAN = 11; // keterangannya = daftar bahan terpilih
const HARI_BATAS_ON_PROGRESS = 6;
const BATAS_HARI_BAST = 3; // hanya warning, tidak memblokir
// Hari kerja = selisih hari kalender dikurangi jumlah hari Minggu di (a, b]
const hariKerjaSql = (a, b) =>
  `(DATEDIFF(${b}, ${a}) - (FLOOR((DATEDIFF(${b}, ${a}) + WEEKDAY(${a}) + 1) / 7) - FLOOR((WEEKDAY(${a}) + 1) / 7)))`;
const MAKS_KETERANGAN = 200;
const MAKS_JUMLAH = 99999999.99;
const KEPUTUSAN_VALID = ["LANJUT", "ULANG"];

// ── util ──
const angkaTidakNegatif = (v, label) => {
  if (v === null || v === undefined || teks(v) === "") return 0;
  const s = teks(v);
  if (!/^\d+(\.\d+)?$/.test(s)) {
    throw galat(`${label} harus angka tidak negatif (desimal pakai titik)`);
  }
  const n = Number(s);
  if (n > MAKS_JUMLAH) throw galat(`${label} terlalu besar`);
  return n;
};

const filterJenis = () =>
  JENIS_BAHAN_BAKU.length ? ` AND b.brg_jenis IN (?)` : "";
const paramJenis = () => (JENIS_BAHAN_BAKU.length ? [JENIS_BAHAN_BAKU] : []);

// Ambil MAP + semua guard: ada, divisi 1, sudah CMO, cabang sama (non-superadmin)
const ambilMap = async (conn, nomor, user, kunci = false) => {
  const [[m]] = await conn.query(
    `SELECT m.mspk_nomor, m.mspk_divisi, m.mspk_cab, m.mspk_cmo, m.mspk_nama,
            m.mspk_nama2, m.mspk_ukuran, m.mspk_kain, m.mspk_finishing,
            m.mspk_keterangan, m.mspk_kendala, m.mspk_jumlah_jadi, m.mspk_tipe,
            DATE_FORMAT(m.mspk_tanggal, '%Y-%m-%d') AS mspk_tanggal,
            DATE_FORMAT(m.date_create, '%Y-%m-%d') AS tgl_buat_map,
            ${hariKerjaSql(
              "DATE(m.date_create)",
              `IFNULL((SELECT DATE(MIN(s.date_create)) FROM ${T.bast} s WHERE s.mspk_nomor = m.mspk_nomor), CURDATE())`,
            )} AS hari_pembuatan,
            (SELECT j.jo_nama FROM tjenisorder j
              WHERE j.jo_kode = m.MSpk_jo_kode AND j.jo_divisi = m.mspk_divisi
              LIMIT 1) AS jenis_order,
            (SELECT GROUP_CONCAT(DISTINCT d.lprd_lpr_nomor
                      ORDER BY d.lprd_lpr_nomor SEPARATOR ', ')
               FROM tlhk_proof_dtl d
              WHERE d.lprd_spk_nomor = m.mspk_nomor) AS nomor_lhk_proof
       FROM ${T.memo} m WHERE m.mspk_nomor = ? ${kunci ? "FOR UPDATE" : ""}`,
    [nomor],
  );
  if (!m) throw galat(`MAP ${nomor} tidak ditemukan`, "notFound");
  if (Number(m.mspk_divisi) !== DIVISI_SPANDUK) {
    throw galat(`MAP ${nomor} bukan divisi Spanduk`, "forbidden");
  }
  if (teks(m.mspk_cmo) === "") {
    throw galat(`MAP ${nomor} belum disetujui CMO`);
  }
  if (!adalahSuperadmin(user) && norm(m.mspk_cab) !== cabangUser(user)) {
    throw galat(`MAP ${nomor} milik cabang lain`, "forbidden");
  }
  m.batas_hari = BATAS_HARI_BAST;
  m.terlambat = Number(m.hari_pembuatan) > BATAS_HARI_BAST ? 1 : 0;
  return m;
};

// Ada BAST On Progress di cabang ini yang sudah lewat 6 hari (hanya MAP Spanduk)
const cekBatasOnProgress = async (conn, cab) => {
  const [rows] = await conn.query(
    `SELECT l.map FROM ${T.lock} l
       INNER JOIN ${T.memo} m ON m.mspk_nomor = l.map
      WHERE l.apv = "N" AND l.cab = ? AND m.mspk_divisi = ?
        AND l.tgl <= DATE_SUB(CURDATE(), INTERVAL ${HARI_BATAS_ON_PROGRESS} DAY)
      ORDER BY l.tgl LIMIT 1`,
    [cab, DIVISI_SPANDUK],
  );
  return rows.length
    ? `BAST MAP ${rows[0].map} masih On Progress lebih dari ${HARI_BATAS_ON_PROGRESS} hari. ` +
        `Selesaikan dulu supaya bisa membuat BAST MAP yang baru.`
    : "";
};

// ── LOOKUP ──
const getLookupMap = async (search, user) => {
  const params = [DIVISI_SPANDUK];
  let where = `m.mspk_divisi = ? AND m.mspk_cmo <> ""
    AND NOT EXISTS (SELECT 1 FROM ${T.bast} s WHERE s.mspk_nomor = m.mspk_nomor)`;
  if (!adalahSuperadmin(user)) {
    where += ` AND m.mspk_cab = ?`;
    params.push(cabangUser(user));
  }
  const kata = teks(search);
  if (kata) {
    where += ` AND (m.mspk_nomor LIKE ? OR m.mspk_nama LIKE ? OR m.mspk_nama2 LIKE ?)`;
    const like = `%${kata}%`;
    params.push(like, like, like);
  }
  const [rows] = await db.query(
    `SELECT m.mspk_nomor AS Nomor,
            DATE_FORMAT(m.mspk_tanggal, '%Y-%m-%d') AS Tanggal,
            m.mspk_nama AS NamaPekerjaan, m.mspk_nama2 AS NamaExt,
            m.mspk_ukuran AS Ukuran
       FROM ${T.memo} m
      WHERE ${where}
    ORDER BY m.mspk_tanggal DESC, m.mspk_nomor DESC`,
    params,
  );
  return rows;
};

const getLookupBahan = async (search) => {
  const params = [DIVISI_SPANDUK, KTG_BAHAN_UTAMA, ...paramJenis()];
  let where = `b.brg_divisi = ? AND b.brg_ktg_kode = ? AND b.brg_isaktif = 1${filterJenis()}`;
  const kata = teks(search);
  if (kata) {
    where += ` AND (b.brg_nama LIKE ? OR b.brg_kode LIKE ?)`;
    const like = `%${kata}%`;
    params.push(like, like);
  }
  const [rows] = await db.query(
    `SELECT b.brg_kode AS Kode, b.brg_nama AS Nama, b.brg_satuan AS Satuan, b.brg_lebar AS Lebar
       FROM ${T.barang} b
      WHERE ${where}
      ORDER BY b.brg_nama, b.brg_lebar`,
    params,
  );
  return rows;
};

// ── DETAIL / DATA FORM ── (BAST baru: sudahAda=false, checklist default)
const getFormData = async (nomor, user) => {
  const map = await ambilMap(db, nomor, user);

  const [[ada]] = await db.query(
    `SELECT COUNT(*) AS n FROM ${T.bast} WHERE mspk_nomor = ?`,
    [nomor],
  );
  const sudahAda = Number(ada.n) > 0;
  if (!sudahAda) {
    await pastikanMapPunyaLhk(db, {
      kodeLini: "PROOF",
      nomor: map.mspk_nomor,
    });
  }

  const [checklist] = await db.query(
    `SELECT s.kode_sesuai AS no, s.nama_sesuai AS kesesuaian,
            IFNULL(a.status, "N") AS status, IFNULL(a.keterangan, "-") AS keterangan,
            a.user_create, a.date_create, a.user_modify, a.date_modify
       FROM ${T.master} s
       LEFT JOIN ${T.bast} a ON a.kode_sesuai = s.kode_sesuai AND a.mspk_nomor = ?
      WHERE s.kode_sesuai IN (?)
      ORDER BY FIELD(s.kode_sesuai, ${KESESUAIAN_SPANDUK.join(",")})`,
    [nomor, KESESUAIAN_SPANDUK],
  );
  if (checklist.length !== KESESUAIAN_SPANDUK.length) {
    throw new Error("Master kesesuaian (tkesesuaian) tidak lengkap.");
  }

  const [bahan] = await db.query(
    `SELECT k.kode AS Kode, b.brg_nama AS Nama, b.brg_satuan AS Satuan, b.brg_lebar AS Lebar
       FROM ${T.bahan} k
       LEFT JOIN ${T.barang} b ON b.brg_kode = k.kode
      WHERE k.nomor = ? ORDER BY k.no_urut`,
    [nomor],
  );

  const [[lock]] = await db.query(
    `SELECT map, DATE_FORMAT(tgl, '%Y-%m-%d') AS tgl, cab, apv, approved, alasan
       FROM ${T.lock} WHERE map = ?`,
    [nomor],
  );

  const peringatan = sudahAda
    ? ""
    : await cekBatasOnProgress(db, norm(map.mspk_cab));

  return {
    header: map,
    sudahAda,
    checklist,
    bahan,
    lock: lock || null,
    peringatan,
  };
};

// ── VALIDASI PAYLOAD ──
const siapkanData = (p) => {
  const jumlah = angkaTidakNegatif(p?.jumlahJadi, "Jumlah");
  if (!(jumlah > 0)) throw galat("Jumlah harus lebih dari 0");
  const kendala = teks(p?.kendala);
  const tipe = teks(p?.tipe);

  if (!Array.isArray(p?.checklist)) throw galat("Data kesesuaian tidak valid");
  const peta = new Map();
  for (const c of p.checklist) {
    const no = Number(c?.no);
    if (!KESESUAIAN_SPANDUK.includes(no)) {
      throw galat(`Kesesuaian ${c?.no} tidak termasuk kesesuaian Spanduk`);
    }
    if (peta.has(no)) throw galat(`Kesesuaian ${no} terkirim ganda`);
    const status = norm(c.status);
    if (!["Y", "N"].includes(status)) {
      throw galat(`Status kesesuaian ${no} harus Y atau N`);
    }
    const ket = teks(c.keterangan) || "-";
    if (ket.length > MAKS_KETERANGAN) {
      throw galat(
        `Keterangan kesesuaian ${no} maksimal ${MAKS_KETERANGAN} karakter`,
      );
    }
    peta.set(no, { no, status, keterangan: ket });
  }
  if (peta.size !== KESESUAIAN_SPANDUK.length) {
    throw galat("Seluruh kesesuaian wajib dikirim");
  }
  const checklist = KESESUAIAN_SPANDUK.map((no) => peta.get(no));

  const bahanIn = Array.isArray(p?.bahan) ? p.bahan : [];
  const kodeBahan = [];
  for (const b of bahanIn) {
    const kode = teks(b?.kode);
    if (!kode) continue;
    if (kodeBahan.includes(kode)) throw galat(`Bahan ${kode} terpilih ganda`);
    kodeBahan.push(kode);
  }

  // Tanpa properti lock di payload: lock tidak disentuh sama sekali
  const lock =
    p?.lock === undefined || p?.lock === null
      ? null
      : {
          aktif: p.lock.aktif === true,
          approved: p.lock.approved === true,
          alasan: teks(p.lock.alasan).slice(0, 100),
        };

  return { jumlah, kendala, tipe, checklist, kodeBahan, lock };
};

const periksaBahan = async (conn, kodeBahan) => {
  if (!kodeBahan.length) return;
  const [rows] = await conn.query(
    `SELECT b.brg_kode FROM ${T.barang} b
      WHERE b.brg_kode IN (?) AND b.brg_divisi = ? AND b.brg_ktg_kode = ?${filterJenis()}`,
    [kodeBahan, DIVISI_SPANDUK, KTG_BAHAN_UTAMA, ...paramJenis()],
  );
  const ada = new Set(rows.map((r) => String(r.brg_kode)));
  const hilang = kodeBahan.filter((k) => !ada.has(k));
  if (hilang.length) {
    throw galat(
      `Bahan tidak valid (bukan bahan baku utama Spanduk): ${hilang.join(", ")}`,
    );
  }
};

// ── SIMPAN (create / update) ──
const simpan = async (mode, nomorUrl, payload, user) => {
  const nomor = teks(mode === "create" ? payload?.nomor : nomorUrl);
  if (!nomor) throw galat("Nomor MAP wajib diisi");
  const d = siapkanData(payload);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const map = await ambilMap(conn, nomor, user, true);
    if (mode === "update") {
      const [serah] = await conn.query(
        `SELECT mmkd_nomor FROM tmutasi_marketing_spanduk_dtl
         WHERE mmkd_mspk_nomor = ? LIMIT 1`,
        [nomor],
      );
      if (serah.length > 0) {
        throw galat(
          `BAST tidak bisa diubah: MAP sudah diserahkan ke marketing (${serah[0].mmkd_nomor})`,
        );
      }
    }
    const [[ada]] = await conn.query(
      `SELECT COUNT(*) AS n FROM ${T.bast} WHERE mspk_nomor = ?`,
      [nomor],
    );
    const sudahAda = Number(ada.n) > 0;

    if (mode === "create") {
      if (sudahAda)
        throw galat(`MAP ${nomor} sudah memiliki BAST. Gunakan ubah.`);
      const pesan = await cekBatasOnProgress(conn, norm(map.mspk_cab));
      if (pesan) throw galat(pesan);
      await pastikanMapPunyaLhk(conn, {
        kodeLini: "PROOF",
        nomor: map.mspk_nomor,
      });
    } else if (!sudahAda) {
      throw galat(`BAST untuk MAP ${nomor} tidak ditemukan`, "notFound");
    }

    await periksaBahan(conn, d.kodeBahan);

    // Keterangan baris Bahan = nama bahan terpilih (dibuat server)
    const baris = d.checklist.find((c) => c.no === KODE_SESUAI_BAHAN);
    if (baris) {
      if (d.kodeBahan.length > 0) {
        const [nm] = await conn.query(
          `SELECT brg_kode, brg_nama FROM ${T.barang} WHERE brg_kode IN (?)`,
          [d.kodeBahan],
        );
        const peta = new Map(
          nm.map((r) => [String(r.brg_kode), String(r.brg_nama ?? "").trim()]),
        );
        baris.keterangan = d.kodeBahan
          .map((k) => peta.get(k) ?? k)
          .join(", ")
          .slice(0, MAKS_KETERANGAN);
      } else {
        baris.keterangan = "-";
      }
    }

    // 1. Header MAP
    await conn.query(
      `UPDATE ${T.memo}
          SET mspk_jumlah_jadi = ?, mspk_kendala = ?, mspk_bastnew = 1
        WHERE mspk_nomor = ?`,
      [d.jumlah, d.kendala, nomor],
    );

    // Status lama dibaca sebelum di-upsert: keputusan hanya gugur bila status berubah
    const [lama] = await conn.query(
      `SELECT kode_sesuai, status FROM ${T.bast}
        WHERE mspk_nomor = ? AND kode_sesuai IN (?)`,
      [nomor, KESESUAIAN_SPANDUK],
    );
    const statusLama = new Map(
      lama.map((r) => [Number(r.kode_sesuai), norm(r.status)]),
    );

    // 2. Kesesuaian (upsert; user_create/date_create tidak ditimpa)
    for (const c of d.checklist) {
      await conn.query(
        `INSERT INTO ${T.bast}
           (mspk_nomor, kode_sesuai, status, keterangan, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           status = VALUES(status), keterangan = VALUES(keterangan),
           user_modify = ?, date_modify = NOW()`,
        [nomor, c.no, c.status, c.keterangan, user.kode, user.kode],
      );
    }

    // Keputusan didasarkan pada status kesesuaian: gugur hanya bila ada yang berubah
    if (mode === "update") {
      const statusBerubah = d.checklist.some(
        (c) => statusLama.get(c.no) !== c.status,
      );
      if (statusBerubah) {
        await conn.query(`DELETE FROM ${T.putus} WHERE map = ?`, [nomor]);
      }
    }

    // 3. Bahan (hapus lalu isi ulang; komponen/warna/babaran tidak dipakai Spanduk)
    await conn.query(`DELETE FROM ${T.bahan} WHERE nomor = ?`, [nomor]);
    for (let i = 0; i < d.kodeBahan.length; i++) {
      await conn.query(
        `INSERT INTO ${T.bahan}
           (nomor, kode, komponen, warna, babaran, babarank, no_urut, date_create)
         VALUES (?, ?, "", "", 0, 0, ?, NOW())`,
        [nomor, d.kodeBahan[i], i + 1],
      );
    }

    // 4. Lock / On Progress (hanya jika dikirim; aturannya belum diputuskan)
    if (d.lock) {
      const cabLock = norm(map.mspk_cab);
      if (d.lock.aktif && !d.lock.approved) {
        await conn.query(
          `INSERT INTO ${T.lock} (map, tgl, cab) VALUES (?, CURDATE(), ?)
           ON DUPLICATE KEY UPDATE apv = "N"`,
          [nomor, cabLock],
        );
      } else if (d.lock.approved) {
        const [r] = await conn.query(
          `UPDATE ${T.lock} SET apv = "Y", alasan = ?, approved = ? WHERE map = ?`,
          [d.lock.alasan, user.kode, nomor],
        );
        if (!r.affectedRows) {
          throw galat("BAST belum On Progress, tidak ada yang bisa di-approve");
        }
      } else {
        await conn.query(
          `UPDATE ${T.lock} SET apv = "Y", alasan = "", approved = "" WHERE map = ?`,
          [nomor],
        );
      }
    }

    await conn.commit();
    return nomor;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

const create = (payload, user) => simpan("create", null, payload, user);
const update = (nomor, payload, user) => simpan("update", nomor, payload, user);

// ── DATA CETAK ──
const getPrintData = async (nomor, user) => {
  const map = await ambilMap(db, nomor, user);

  const [details] = await db.query(
    `SELECT a.kode_sesuai AS no, s.nama_sesuai AS kesesuaian,
            a.status, a.keterangan
       FROM ${T.bast} a
       INNER JOIN ${T.master} s ON s.kode_sesuai = a.kode_sesuai
      WHERE a.mspk_nomor = ? AND a.kode_sesuai IN (?)
      ORDER BY FIELD(a.kode_sesuai, ${KESESUAIAN_SPANDUK.join(",")})`,
    [nomor, KESESUAIAN_SPANDUK],
  );
  if (details.length === 0) {
    throw galat(`MAP ${nomor} belum memiliki BAST`, "notFound");
  }

  return { header: map, details };
};

// ── KEPUTUSAN BAST N (lanjut / produksi ulang) ──
const setKeputusan = async (nomorUrl, payload, user) => {
  const nomor = teks(nomorUrl);
  const keputusan = norm(payload?.keputusan);
  const alasan = teks(payload?.alasan);
  if (!KEPUTUSAN_VALID.includes(keputusan)) {
    throw galat("Keputusan harus LANJUT atau ULANG");
  }
  if (!alasan) throw galat("Alasan wajib diisi");
  if (alasan.length > 200) throw galat("Alasan maksimal 200 karakter");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await ambilMap(conn, nomor, user, true);

    const [[ada]] = await conn.query(
      `SELECT COUNT(*) AS n FROM ${T.bast}
        WHERE mspk_nomor = ? AND kode_sesuai IN (?)`,
      [nomor, KESESUAIAN_SPANDUK],
    );
    if (!Number(ada.n)) {
      throw galat(`MAP ${nomor} belum memiliki BAST`);
    }
    const [serah] = await conn.query(
      `SELECT mmkd_nomor FROM tmutasi_marketing_spanduk_dtl
       WHERE mmkd_mspk_nomor = ? LIMIT 1`,
      [nomor],
    );
    if (serah.length > 0) {
      throw galat(`MAP sudah diserahkan ke marketing (${serah[0].mmkd_nomor})`);
    }

    await conn.query(
      `INSERT INTO ${T.putus} (map, keputusan, alasan, user_putus, tgl_putus)
       VALUES (?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE keputusan = VALUES(keputusan),
         alasan = VALUES(alasan), user_putus = VALUES(user_putus),
         tgl_putus = VALUES(tgl_putus)`,
      [nomor, keputusan, alasan, user.kode],
    );
    await conn.commit();
    return nomor;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// ── GAMBAR PROOF ──
const PROOF_DIR = path.join(
  process.cwd(),
  "public",
  "uploads",
  "bast-map-proof",
);
const PROOF_URL = "/uploads/bast-map-proof";
const MAKS_PROOF = 10;
const PROOF_SISI_MAKS = 1600;
const PROOF_KUALITAS = 80;

// Nomor MAP sudah divalidasi ambilMap; sanitasi ini hanya jaring pengaman nama folder
const folderProof = (nomor) => {
  const f = String(nomor).replace(/[^A-Za-z0-9._-]/g, "_");
  if (!f || /^\.+$/.test(f)) throw galat("Nomor MAP tidak valid");
  return f;
};

const hapusFileDiam = (p) => {
  try {
    fs.unlinkSync(p);
  } catch {
    // file sudah tidak ada
  }
};

// multer membaca nama file sebagai latin1; kembalikan ke UTF-8 bila memang UTF-8
const namaAsli = (n) => {
  const mentah = path.basename(String(n ?? "").replace(/\\/g, "/"));
  const utf8 = Buffer.from(mentah, "latin1").toString("utf8");
  return (utf8.includes("\uFFFD") ? mentah : utf8).slice(0, 255) || "proof.jpg";
};

// Decode ulang + kecilkan + JPEG: file palsu gagal di sini, EXIF/GPS terbuang
const olahGambar = async (file) => {
  try {
    return await sharp(file.path, { failOn: "error" })
      .rotate()
      .resize({
        width: PROOF_SISI_MAKS,
        height: PROOF_SISI_MAKS,
        fit: "inside",
        withoutEnlargement: true,
      })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: PROOF_KUALITAS, mozjpeg: true })
      .toBuffer();
  } catch {
    throw galat(
      `File "${namaAsli(file.originalname)}" bukan gambar yang valid`,
    );
  }
};

const pastikanBelumDiserahkan = async (conn, nomor) => {
  const [serah] = await conn.query(
    `SELECT mmkd_nomor FROM tmutasi_marketing_spanduk_dtl
     WHERE mmkd_mspk_nomor = ? LIMIT 1`,
    [nomor],
  );
  if (serah.length > 0) {
    throw galat(
      `Gambar proof tidak bisa diubah: MAP sudah diserahkan ke marketing (${serah[0].mmkd_nomor})`,
    );
  }
};

const getProof = async (nomorUrl, user) => {
  const nomor = teks(nomorUrl);
  await ambilMap(db, nomor, user);
  const folder = folderProof(nomor);
  const [rows] = await db.query(
    `SELECT prf_id, prf_filename, prf_original_name, prf_user_upload,
            DATE_FORMAT(prf_date_upload, '%Y-%m-%d %H:%i:%s') AS prf_date_upload
       FROM ${T.proof} WHERE prf_mspk_nomor = ? ORDER BY prf_id`,
    [nomor],
  );
  return rows.map((r) => ({
    id: r.prf_id,
    filename: r.prf_filename,
    originalName: r.prf_original_name,
    url: `${PROOF_URL}/${folder}/${r.prf_filename}`,
    userUpload: r.prf_user_upload,
    dateUpload: r.prf_date_upload,
  }));
};

const addProof = async (nomorUrl, files, user) => {
  const nomor = teks(nomorUrl);
  const daftar = Array.isArray(files) ? files : [];
  try {
    if (!nomor) throw galat("Nomor MAP wajib diisi");
    if (daftar.length === 0) throw galat("Tidak ada file yang diupload");

    // Olah dulu di luar transaksi supaya kunci baris MAP tidak ditahan lama
    const hasil = [];
    for (const f of daftar) {
      hasil.push({
        nama: namaAsli(f.originalname),
        buffer: await olahGambar(f),
      });
    }

    const conn = await db.getConnection();
    const tertulis = [];
    try {
      await conn.beginTransaction();
      await ambilMap(conn, nomor, user, true);
      await pastikanBelumDiserahkan(conn, nomor);

      const [[ada]] = await conn.query(
        `SELECT COUNT(*) AS n FROM ${T.bast} WHERE mspk_nomor = ?`,
        [nomor],
      );
      if (!Number(ada.n)) {
        throw galat("Simpan BAST dulu sebelum mengupload gambar proof");
      }
      const [[sudah]] = await conn.query(
        `SELECT COUNT(*) AS n FROM ${T.proof} WHERE prf_mspk_nomor = ?`,
        [nomor],
      );
      if (Number(sudah.n) + hasil.length > MAKS_PROOF) {
        throw galat(
          `Gambar proof maksimal ${MAKS_PROOF} per MAP (sudah ada ${sudah.n})`,
        );
      }

      const nmFolder = folderProof(nomor);
      const folder = path.join(PROOF_DIR, nmFolder);
      fs.mkdirSync(folder, { recursive: true });

      const hasilSimpan = [];
      for (const h of hasil) {
        const nmFile = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}.jpg`;
        const lokasi = path.join(folder, nmFile);
        fs.writeFileSync(lokasi, h.buffer);
        tertulis.push(lokasi);
        const [r] = await conn.query(
          `INSERT INTO ${T.proof}
             (prf_mspk_nomor, prf_filename, prf_original_name, prf_user_upload, prf_date_upload)
           VALUES (?, ?, ?, ?, NOW())`,
          [nomor, nmFile, h.nama, user.kode],
        );
        hasilSimpan.push({
          id: r.insertId,
          filename: nmFile,
          originalName: h.nama,
          url: `${PROOF_URL}/${nmFolder}/${nmFile}`,
        });
      }

      await conn.commit();
      return hasilSimpan;
    } catch (error) {
      await conn.rollback();
      tertulis.forEach(hapusFileDiam);
      throw error;
    } finally {
      conn.release();
    }
  } finally {
    daftar.forEach((f) => hapusFileDiam(f.path));
  }
};

const deleteProof = async (idUrl, user) => {
  const id = Number(idUrl);
  if (!Number.isInteger(id) || id <= 0) throw galat("ID gambar tidak valid");

  const conn = await db.getConnection();
  let lokasi = "";
  try {
    await conn.beginTransaction();
    const [[row]] = await conn.query(
      `SELECT prf_mspk_nomor, prf_filename FROM ${T.proof}
        WHERE prf_id = ? FOR UPDATE`,
      [id],
    );
    if (!row) throw galat("Gambar proof tidak ditemukan", "notFound");

    await ambilMap(conn, row.prf_mspk_nomor, user, true);
    await pastikanBelumDiserahkan(conn, row.prf_mspk_nomor);

    await conn.query(`DELETE FROM ${T.proof} WHERE prf_id = ?`, [id]);
    lokasi = path.join(
      PROOF_DIR,
      folderProof(row.prf_mspk_nomor),
      path.basename(row.prf_filename),
    );
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
  if (lokasi) hapusFileDiam(lokasi);
  return { deleted: true };
};

module.exports = {
  getLookupMap,
  getLookupBahan,
  getFormData,
  getPrintData,
  create,
  update,
  setKeputusan,
  getProof,
  addProof,
  deleteProof,
  KESESUAIAN_SPANDUK,
  BATAS_HARI_BAST,
  hariKerjaSql,
};
