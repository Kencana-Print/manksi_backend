const db = require("../../config/database");
const {
  galat: galatDasar,
  teks,
  norm,
  adalahSuperadmin,
  cabangUser,
} = require("./lhk/lhkCommon");

const T = {
  hdr: "tqc_head",
  dtl: "tqc_det",
  master: "tqc_ms_nilai",
  spk: "tspk",
  memoSpk: "tmemospk",
};

const DIVISI_SPANDUK = 1;
const PREFIX_NOMOR = "NL-QC";
const NOMOR_LOCK = "MANKSI_NL_QC_NOMOR";
const REGEX_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

// Skala nilai butir: 1 sampai 4 kelipatan 0,5. Butir dengan Nilai Standar 0
// (saat ini Komplain, dinilai sebagai keparahan) boleh bernilai 0 = tidak ada.
const NILAI_MIN = 1;
const NILAI_MAKS = 4;
const NILAI_LANGKAH = 0.5;

// jenis: badRequest (400) | forbidden (403) | notFound (404) | conflict (409)
const galat = (pesan, jenis = "badRequest") => galatDasar(pesan, jenis);

const bentukNilaiUtama = (m) => {
  const standar = Number(m.NilaiStandar);
  return {
    No: Number(m.No),
    Nama: m.Nama,
    NilaiStandar: standar,
    BolehNol: standar === 0,
  };
};

// ── Master butir (divisi Spanduk) ──
const ambilMasterButir = async (q) => {
  const [rows] = await q.query(
    `SELECT \`no\` AS No, nama AS Nama, target * 1e0 AS NilaiStandar
     FROM ${T.master}
     WHERE divisi = ?
     ORDER BY \`no\`, kode`,
    [DIVISI_SPANDUK],
  );
  return rows.map(bentukNilaiUtama);
};

// ── Validasi ──
const bacaTanggal = (v) => {
  const s = teks(v);
  if (!REGEX_TANGGAL.test(s)) {
    throw galat("Tanggal tidak valid (format YYYY-MM-DD).");
  }
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    throw galat("Tanggal tidak valid.");
  }
  const sekarang = new Date();
  const hariIni = new Date(
    sekarang.getFullYear(),
    sekarang.getMonth(),
    sekarang.getDate(),
  );
  if (dt > hariIni) {
    throw galat("Tanggal penilaian tidak boleh lebih dari hari ini.");
  }
  return s;
};

const bacaNilai = (v, butir) => {
  const s = teks(v).replace(",", ".");
  if (s === "" || !/^\d+(\.\d+)?$/.test(s)) {
    throw galat(`Nilai butir "${butir.Nama}" harus diisi dengan angka.`);
  }
  const n = Number(s);
  if (n === 0) {
    if (butir.BolehNol) return 0;
    throw galat(
      `Nilai butir "${butir.Nama}" tidak boleh 0 (skala ${NILAI_MIN} - ${NILAI_MAKS}).`,
    );
  }
  const kelipatan = Math.round(n / NILAI_LANGKAH) * NILAI_LANGKAH;
  if (n < NILAI_MIN || n > NILAI_MAKS || Math.abs(n - kelipatan) > 1e-9) {
    throw galat(
      `Nilai butir "${butir.Nama}" harus ${NILAI_MIN} - ${NILAI_MAKS} kelipatan ${String(NILAI_LANGKAH).replace(".", ",")}.`,
    );
  }
  return n;
};

// Setiap butir master harus ada tepat satu kali; nama selalu dari master
const siapkanButir = (butirInput, master) => {
  if (!Array.isArray(butirInput)) throw galat("Nilai butir wajib diisi.");
  const peta = new Map();
  for (const b of butirInput) {
    const no = Number(b?.no);
    if (!Number.isInteger(no)) throw galat("Nomor butir tidak valid.");
    if (peta.has(no)) throw galat(`Butir nomor ${no} terkirim dua kali.`);
    peta.set(no, b.nilai);
  }
  const noMaster = new Set(master.map((m) => m.No));
  for (const no of peta.keys()) {
    if (!noMaster.has(no)) throw galat(`Butir nomor ${no} tidak dikenal.`);
  }
  return master.map((m) => {
    if (!peta.has(m.No)) {
      throw galat(`Nilai butir "${m.Nama}" belum diisi.`);
    }
    return { no: m.No, nama: m.Nama, nilai: bacaNilai(peta.get(m.No), m) };
  });
};

// ── SPK / MAP ──
// Lookup frontend (filterMode lhk-design) sudah menyaring SPK dan MAP divisi 1
// aktif ber-CMO; server memeriksa ulang dan mengambil cabang dari SPK itu.
const ambilSpk = async (q, nomor) => {
  const [rows] = await q.query(
    `SELECT x.nomor, x.nama, x.cab, x.divisi, x.aktif, x.cmo
     FROM (
       SELECT spk_nomor AS nomor, spk_nama AS nama, spk_cab AS cab,
              spk_divisi AS divisi, spk_aktif AS aktif, spk_cmo AS cmo
       FROM ${T.spk} WHERE spk_nomor = ?
       UNION ALL
       SELECT mspk_nomor, mspk_nama, mspk_cab, mspk_divisi, 'Y', mspk_cmo
       FROM ${T.memoSpk} WHERE mspk_nomor = ?
     ) x
     LIMIT 1`,
    [nomor, nomor],
  );
  return rows[0] ?? null;
};

const periksaSpkBaru = async (q, nomor, user) => {
  if (!nomor) throw galat("Nomor SPK/MAP wajib diisi.");
  const spk = await ambilSpk(q, nomor);
  if (!spk) throw galat(`SPK/MAP ${nomor} tidak ditemukan.`, "notFound");
  if (Number(spk.divisi) !== DIVISI_SPANDUK) {
    throw galat(`SPK/MAP ${nomor} bukan divisi Spanduk.`);
  }
  if (spk.aktif !== "Y" || teks(spk.cmo) === "") {
    throw galat(`SPK/MAP ${nomor} belum aktif atau belum ber-CMO.`);
  }
  const cab = norm(spk.cab);
  if (!adalahSuperadmin(user)) {
    const cabUser = cabangUser(user);
    if (cab && cab !== cabUser) {
      throw galat(
        `SPK/MAP ${nomor} berasal dari cabang ${cab}, bukan cabang Anda (${cabUser}).`,
        "forbidden",
      );
    }
    return { ...spk, gudang: cabUser };
  }
  if (!cab) throw galat(`Cabang SPK/MAP ${nomor} tidak terdeteksi.`);
  return { ...spk, gudang: cab };
};

// ── Akses dan kembar ──
// Non-superadmin hanya boleh menyentuh penilaian cabangnya
const periksaAkses = (hdr, user) => {
  if (adalahSuperadmin(user)) return;
  if (norm(hdr.gudang) !== cabangUser(user)) {
    throw galat(
      `Penilaian ${hdr.nomor} milik cabang ${norm(hdr.gudang) || "-"}, bukan cabang Anda.`,
      "forbidden",
    );
  }
};

const pastikanTidakKembar = async (
  conn,
  spk,
  tanggal,
  gudang,
  nomorSendiri,
) => {
  const [rows] = await conn.query(
    `SELECT th_nomor AS nomor FROM ${T.hdr}
     WHERE th_spk_nomor = ? AND th_tanggal = ?
       AND UPPER(TRIM(th_gdg_kode)) = ? AND th_nomor <> ?
     LIMIT 1`,
    [spk, tanggal, gudang, nomorSendiri],
  );
  if (rows.length > 0) {
    throw galat(
      `SPK/MAP ${spk} sudah dinilai pada tanggal ini (${rows[0].nomor}). ` +
        `Ubah penilaian itu, atau pakai tanggal lain.`,
      "conflict",
    );
  }
};

const ambilHeadBaris = async (q, nomor, kunci) => {
  const [rows] = await q.query(
    `SELECT th_nomor AS nomor,
            DATE_FORMAT(th_tanggal, '%Y-%m-%d') AS tanggal,
            th_spk_nomor AS spk,
            UPPER(TRIM(th_gdg_kode)) AS gudang
     FROM ${T.hdr} WHERE th_nomor = ? ${kunci ? "FOR UPDATE" : ""}`,
    [nomor],
  );
  if (rows.length === 0) {
    throw galat("Penilaian QC tidak ditemukan.", "notFound");
  }
  return rows[0];
};

// ── Baca ──
/** Isian awal form baru: daftar butir master, nilai kosong. */
const getBaru = async () => {
  const butir = await ambilMasterButir(db);
  return {
    Nomor: "",
    Tanggal: null,
    Nomor_SPK: "",
    Nama_SPK: "",
    Cabang: "",
    Skala: { Min: NILAI_MIN, Maks: NILAI_MAKS, Langkah: NILAI_LANGKAH },
    Butir: butir.map((b) => ({ ...b, Nilai: null })),
  };
};

const getDetail = async (nomorInput, user) => {
  const nomor = teks(nomorInput);
  const hdr = await ambilHeadBaris(db, nomor, false);
  periksaAkses(hdr, user);

  const master = await ambilMasterButir(db);
  const [det] = await db.query(
    `SELECT td_no AS no, td_nilai * 1e0 AS nilai
     FROM ${T.dtl} WHERE TD_TH_NOMOR = ?`,
    [nomor],
  );
  const nilai = new Map(det.map((d) => [Number(d.no), Number(d.nilai)]));
  const spk = await ambilSpk(db, hdr.spk);

  return {
    Nomor: hdr.nomor,
    Tanggal: hdr.tanggal,
    Nomor_SPK: hdr.spk,
    Nama_SPK: spk?.nama ?? "",
    Cabang: hdr.gudang,
    Skala: { Min: NILAI_MIN, Maks: NILAI_MAKS, Langkah: NILAI_LANGKAH },
    // Butir master yang belum punya nilai (ditambah setelah penilaian ini
    // dibuat) tampil kosong dan wajib diisi saat disimpan.
    Butir: master.map((b) => ({ ...b, Nilai: nilai.get(b.No) ?? null })),
  };
};

// ── Simpan ──
const buatNomor = async (conn, tanggal) => {
  const prefix = `${PREFIX_NOMOR}.${tanggal.substring(2, 4)}${tanggal.substring(5, 7)}.`;
  const [rows] = await conn.query(
    `SELECT IFNULL(MAX(CAST(RIGHT(th_nomor, 4) AS UNSIGNED)), 0) AS maks
     FROM ${T.hdr} WHERE th_nomor LIKE ? FOR UPDATE`,
    [`${prefix}%`],
  );
  const next = Number(rows[0].maks) + 1;
  if (next > 9999) throw galat("Nomor penilaian QC bulan ini sudah penuh.");
  return `${prefix}${String(next).padStart(4, "0")}`;
};

const simpanDetail = async (conn, nomor, butir) => {
  await conn.query(`DELETE FROM ${T.dtl} WHERE TD_TH_NOMOR = ?`, [nomor]);
  await conn.query(
    `INSERT INTO ${T.dtl} (TD_TH_NOMOR, td_no, TD_NAMA, td_nilai) VALUES ?`,
    [butir.map((b) => [nomor, b.no, b.nama, b.nilai])],
  );
};

// Lock nomor diambil sebelum transaksi dan dipegang sampai commit, sehingga
// pembuatan nomor dan pengecekan kembar tidak saling menyalip.
const denganLock = async (fn) => {
  const conn = await db.getConnection();
  let lockDiambil = false;
  try {
    const [lock] = await conn.query("SELECT GET_LOCK(?, 10) AS ok", [
      NOMOR_LOCK,
    ]);
    if (Number(lock[0].ok) !== 1) {
      throw galat(
        "Sistem sedang menyimpan penilaian QC lain, coba lagi sebentar.",
        "conflict",
      );
    }
    lockDiambil = true;
    await conn.beginTransaction();
    const hasil = await fn(conn);
    await conn.commit();
    return hasil;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    if (lockDiambil) {
      await conn.query("SELECT RELEASE_LOCK(?)", [NOMOR_LOCK]).catch(() => {});
    }
    conn.release();
  }
};

const create = async (body, user) => {
  const tanggal = bacaTanggal(body?.tanggal);
  const nomorSpk = teks(body?.nomorSpk);

  return denganLock(async (conn) => {
    const master = await ambilMasterButir(conn);
    if (master.length === 0)
      throw galat("Master butir penilaian masih kosong.");
    const butir = siapkanButir(body?.butir, master);
    const spk = await periksaSpkBaru(conn, nomorSpk, user);
    await pastikanTidakKembar(conn, nomorSpk, tanggal, spk.gudang, "");

    const nomor = await buatNomor(conn, tanggal);
    try {
      await conn.query(
        `INSERT INTO ${T.hdr}
           (th_nomor, th_tanggal, th_divisi, th_gdg_kode, th_spk_nomor,
            user_create, date_create)
         VALUES (?, ?, ?, ?, ?, ?, NOW())`,
        [
          nomor,
          tanggal,
          DIVISI_SPANDUK,
          spk.gudang,
          nomorSpk,
          user?.kode ?? null,
        ],
      );
    } catch (e) {
      if (e.code === "ER_DUP_ENTRY") {
        throw galat(
          `Nomor ${nomor} sudah dipakai input lain. Silakan simpan ulang.`,
          "conflict",
        );
      }
      throw e;
    }
    await simpanDetail(conn, nomor, butir);
    return { Nomor: nomor };
  });
};

const update = async (nomorInput, body, user) => {
  const nomor = teks(nomorInput);
  const tanggal = bacaTanggal(body?.tanggal);

  return denganLock(async (conn) => {
    const lama = await ambilHeadBaris(conn, nomor, true);
    periksaAkses(lama, user);

    const master = await ambilMasterButir(conn);
    const butir = siapkanButir(body?.butir, master);

    // SPK/MAP tidak boleh diganti: penilaian melekat pada satu SPK
    const nomorSpk = lama.spk;
    await pastikanTidakKembar(conn, nomorSpk, tanggal, lama.gudang, nomor);

    await conn.query(
      `UPDATE ${T.hdr}
       SET th_tanggal = ?, th_divisi = ?, user_modified = ?, date_modified = NOW()
       WHERE th_nomor = ?`,
      [tanggal, DIVISI_SPANDUK, user?.kode ?? null, nomor],
    );
    await simpanDetail(conn, nomor, butir);
    return { Nomor: nomor };
  });
};

const remove = async (nomorInput, user) => {
  const nomor = teks(nomorInput);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hdr = await ambilHeadBaris(conn, nomor, true);
    periksaAkses(hdr, user);
    await conn.query(`DELETE FROM ${T.dtl} WHERE TD_TH_NOMOR = ?`, [nomor]);
    await conn.query(`DELETE FROM ${T.hdr} WHERE th_nomor = ?`, [nomor]);
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
};

module.exports = { getBaru, getDetail, create, update, remove };
