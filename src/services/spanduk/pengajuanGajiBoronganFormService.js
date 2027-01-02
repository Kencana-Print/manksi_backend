const db = require("../../config/database");
const hitung = require("./pengajuanGajiBoronganHitung");
const {
  adalahSuperadmin,
  bolehLihatSemuaCabang,
  cabangUser,
  norm,
} = require("./lhk/lhkCommon");

// ============================================================
// Pengajuan Gaji Borongan (menu 2005) — FORM SERVICE
//  - satu pengajuan = empat periode Upah Borongan FINAL (satu per divisi)
//  - angka disalin (snapshot) saat simpan dan disegarkan saat diajukan
//  - DRAFT -> MENUNGGU -> DISETUJUI -> DIKIRIM (+ BATAL)
//  - penyetuju = Manager Produksi P02 menurut data HRD
// Catatan transaksi: kunci baris periode (FOR UPDATE) dilakukan SEBELUM
// pembacaan biasa, supaya angka yang dibaca adalah data terbaru.
// ============================================================

const T = {
  hdr: "tupah_pengajuan",
  dtl: "tupah_pengajuan_dtl",
  periode: "tupah_periode",
  orang: "tupah_periode_orang",
  potongan: "tupah_periode_potongan",
};

const CABANG = "P02";
// Penyetuju: karyawan aktif HRD dengan departemen, jabatan, cabang ini
const PENYETUJUI = { dep: "PRD3", jab: "MGR", pab: "P02" };
const REGEX_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

const galat = (pesan, status = 400) => {
  const e = new Error(pesan);
  e.statusCode = status;
  return e;
};

// ── Akses ───────────────────────────────────────────────────────────────────

const bolehCabang = (pabKode, user, tulis) => {
  if (adalahSuperadmin(user)) {
    return true;
  }
  if (!tulis && bolehLihatSemuaCabang(user)) {
    return true;
  }
  return norm(pabKode) === cabangUser(user);
};

const pastikanCabang = (pabKode, user, tulis) => {
  if (!bolehCabang(pabKode, user, tulis)) {
    throw galat("Data ini bukan milik cabang Anda", 403);
  }
};

const nikUser = async (q, user) => {
  const [[u]] = await q.query(
    `SELECT user_nik AS nik, user_nama AS nama FROM tuser WHERE user_kode = ?`,
    [user.kode],
  );
  return { nik: String(u?.nik || "").trim(), namaUser: u?.nama || "" };
};

// Nama terang dari HRD lewat NIK akun; gagal = user_nama
const identitas = async (q, user) => {
  const { nik, namaUser } = await nikUser(q, user);
  let nama = "";
  if (nik) {
    const [[k]] = await q.query(
      `SELECT kar_nama AS nama FROM hrd2.tkaryawan
       WHERE kar_nik = ? ORDER BY kar_status_aktif DESC LIMIT 1`,
      [nik],
    );
    nama = String(k?.nama || "").trim();
  }
  return {
    nik,
    nama: (nama || String(namaUser || user.nama || "").trim()).slice(0, 100),
  };
};

// Manager Produksi P02 menurut HRD (tanpa JOIN lintas skema)
const cariPenyetuju = async (q, user) => {
  const { nik } = await nikUser(q, user);
  if (!nik) {
    return null;
  }
  const [[k]] = await q.query(
    `SELECT kar_nik AS nik, kar_nama AS nama FROM hrd2.tkaryawan
     WHERE kar_nik = ? AND kar_status_aktif = 1
       AND UPPER(TRIM(kar_dep_kode)) = ? AND UPPER(TRIM(kar_jab_kode)) = ?
       AND UPPER(TRIM(kar_pab_kode)) = ? LIMIT 1`,
    [nik, PENYETUJUI.dep, PENYETUJUI.jab, PENYETUJUI.pab],
  );
  return k ? { nik: String(k.nik).trim(), nama: String(k.nama).trim() } : null;
};

const pastikanPenyetuju = async (q, user) => {
  const p = await cariPenyetuju(q, user);
  if (!p) {
    throw galat(
      "Hanya Manager Produksi P02 (menurut data HRD) yang bisa menyetujui atau menolak",
      403,
    );
  }
  return p;
};

const muatHeader = async (
  q,
  id,
  user,
  { kunci = false, tulis = true } = {},
) => {
  const idNum = Number(id);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    throw galat("Id tidak valid");
  }
  const [[h]] = await q.query(
    `SELECT upg_id AS id, upg_nomor AS nomor, upg_pab_kode AS pab,
            DATE_FORMAT(upg_tanggal, '%Y-%m-%d') AS tanggal,
            DATE_FORMAT(upg_tgl_awal, '%Y-%m-%d') AS tglAwal,
            DATE_FORMAT(upg_tgl_akhir, '%Y-%m-%d') AS tglAkhir,
            upg_status AS status, upg_keterangan AS keterangan,
            upg_adm_nik AS admNik, upg_adm_nama AS admNama,
            DATE_FORMAT(upg_diajukan_date, '%Y-%m-%d %H:%i:%s') AS diajukanDate,
            upg_mgr_nik AS mgrNik, upg_mgr_nama AS mgrNama,
            DATE_FORMAT(upg_mgr_date, '%Y-%m-%d %H:%i:%s') AS mgrDate,
            upg_tolak_alasan AS tolakAlasan,
            upg_kirim_user AS kirimUser,
            DATE_FORMAT(upg_kirim_date, '%Y-%m-%d %H:%i:%s') AS kirimDate,
            upg_batal_user AS batalUser,
            DATE_FORMAT(upg_batal_date, '%Y-%m-%d %H:%i:%s') AS batalDate,
            upg_batal_alasan AS batalAlasan,
            upg_total_jumlah * 1e0 AS tJumlah, upg_total_lain * 1e0 AS tLain,
            upg_total_kantor * 1e0 AS tKantor, upg_total_bpjs * 1e0 AS tBpjs,
            upg_total_diterima * 1e0 AS tDiterima,
            upg_total_pembulatan * 1e0 AS tPembulatan,
            upg_total_kas_bs * 1e0 AS tKasBs,
            upg_total_transfer * 1e0 AS tTransfer
     FROM ${T.hdr} WHERE upg_id = ? ${kunci ? "FOR UPDATE" : ""}`,
    [idNum],
  );
  if (!h) {
    throw galat("Pengajuan tidak ditemukan", 404);
  }
  pastikanCabang(h.pab, user, tulis);
  return h;
};

const jalankanTransaksi = async (fn) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const hasil = await fn(conn);
    await conn.commit();
    return hasil;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
};

// ── Input ───────────────────────────────────────────────────────────────────

const cekTanggal = (v, nama) => {
  if (!REGEX_TANGGAL.test(String(v))) {
    throw galat(`${nama} tidak valid (format YYYY-MM-DD)`);
  }
  return String(v);
};

const bacaInput = (body) => {
  const periode = {};
  for (const d of hitung.DIVISI) {
    const v = body?.periode?.[d];
    if (v === undefined || v === null || v === "" || v === 0) {
      continue;
    }
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) {
      throw galat(`Periode ${hitung.LABEL_DIVISI[d]} tidak valid`);
    }
    periode[d] = n;
  }
  if (Object.keys(periode).length === 0) {
    throw galat("Pilih minimal satu periode Upah Borongan");
  }
  const ids = Object.values(periode);
  if (new Set(ids).size !== ids.length) {
    throw galat("Periode yang sama tidak boleh dipakai dua kali");
  }
  return {
    periode,
    tanggal:
      body?.tanggal === undefined ||
      body?.tanggal === null ||
      body?.tanggal === ""
        ? null
        : cekTanggal(body.tanggal, "Tanggal"),
    keterangan: String(body?.keterangan || "")
      .trim()
      .slice(0, 200),
  };
};

// ── Sumber data ─────────────────────────────────────────────────────────────

// Kunci baris periode urut naik (hindari deadlock) sebelum membaca apa pun
const kunciPeriode = async (conn, ids) => {
  const urut = [...ids].sort((a, b) => a - b);
  await conn.query(
    `SELECT upr_id FROM ${T.periode} WHERE upr_id IN (?) ORDER BY upr_id FOR UPDATE`,
    [urut],
  );
};

// Muat satu periode FINAL P02 dan hitung barisnya
const muatBaris = async (q, divisi, uprId, exceptId) => {
  const label = hitung.LABEL_DIVISI[divisi];
  const [[p]] = await q.query(
    `SELECT upr_id AS id, upr_nomor AS nomor, upr_divisi AS divisi,
            upr_pab_kode AS pab, upr_status AS status,
            DATE_FORMAT(upr_tgl_awal, '%Y-%m-%d') AS tglAwal,
            DATE_FORMAT(upr_tgl_akhir, '%Y-%m-%d') AS tglAkhir
     FROM ${T.periode} WHERE upr_id = ?`,
    [uprId],
  );
  if (!p) {
    throw galat(`${label}: periode tidak ditemukan`, 404);
  }
  if (p.divisi !== divisi || norm(p.pab) !== CABANG) {
    throw galat(
      `${label}: periode ${p.nomor} bukan milik divisi ini di ${CABANG}`,
    );
  }
  if (p.status !== "FINAL") {
    throw galat(
      `${label}: periode ${p.nomor} berstatus ${p.status}, harus FINAL`,
      409,
    );
  }
  const [[pakai]] = await q.query(
    `SELECT g.upg_nomor AS nomor FROM ${T.dtl} d
     JOIN ${T.hdr} g ON g.upg_id = d.ugd_upg_id
     WHERE d.ugd_upr_id = ? AND g.upg_status <> 'BATAL' AND g.upg_id <> ?
     LIMIT 1`,
    [uprId, exceptId || 0],
  );
  if (pakai) {
    throw galat(
      `${label}: periode ${p.nomor} sudah dipakai pengajuan ${pakai.nomor}`,
      409,
    );
  }
  const [[tot]] = await q.query(
    `SELECT IFNULL(SUM(upo_total_bruto), 0) * 1e0 AS jumlah,
            IFNULL(SUM(upo_netto), 0) * 1e0 AS netto
     FROM ${T.orang} WHERE upo_upr_id = ?`,
    [uprId],
  );
  const [pot] = await q.query(
    `SELECT upp_jenis AS jenis, SUM(upp_nominal) * 1e0 AS nominal
     FROM ${T.potongan} WHERE upp_upr_id = ? GROUP BY upp_jenis`,
    [uprId],
  );
  const b = hitung.hitungBaris({
    jumlah: tot.jumlah,
    potongan: pot.map((x) => ({
      jenis: String(x.jenis || "").trim(),
      nominal: x.nominal,
    })),
  });
  return {
    divisi,
    uprId: p.id,
    uprNomor: p.nomor,
    tglAwal: p.tglAwal,
    tglAkhir: p.tglAkhir,
    ...b,
    netto: Number(tot.netto),
  };
};

// Bangun semua baris + daftar alasan yang menahan "Ajukan"
const bentukBaris = async (q, periode, exceptId) => {
  const baris = [];
  const masalah = [];
  for (const d of hitung.DIVISI) {
    if (!periode[d]) {
      masalah.push(
        `${hitung.LABEL_DIVISI[d]}: belum ada periode Upah Borongan FINAL yang dipilih`,
      );
      continue;
    }
    const b = await muatBaris(q, d, periode[d], exceptId);
    masalah.push(...hitung.periksaBaris(d, b, b.netto));
    baris.push(b);
  }
  return { baris, masalah };
};

// ── Tulis ───────────────────────────────────────────────────────────────────

const tulisBaris = async (conn, id, baris) => {
  await conn.query(`DELETE FROM ${T.dtl} WHERE ugd_upg_id = ?`, [id]);
  await conn.query(
    `INSERT INTO ${T.dtl}
       (ugd_upg_id, ugd_divisi, ugd_upr_id, ugd_upr_nomor, ugd_tgl_awal,
        ugd_tgl_akhir, ugd_jumlah, ugd_lain, ugd_kantor, ugd_bpjs,
        ugd_diterima, ugd_pembulatan, ugd_kas_bs, ugd_transfer)
     VALUES ?`,
    [
      baris.map((b) => [
        id,
        b.divisi,
        b.uprId,
        b.uprNomor,
        b.tglAwal,
        b.tglAkhir,
        b.jumlah,
        b.lain,
        b.kantor,
        b.bpjs,
        b.diterima,
        b.pembulatan,
        b.kasBs,
        b.transfer,
      ]),
    ],
  );
  const t = hitung.jumlahkan(baris);
  const awal = baris.map((b) => b.tglAwal).sort()[0];
  const akhir = baris
    .map((b) => b.tglAkhir)
    .sort()
    .slice(-1)[0];
  return { t, awal, akhir };
};

const simpanTotal = async (conn, id, ringkas, user) => {
  const { t, awal, akhir } = ringkas;
  await conn.query(
    `UPDATE ${T.hdr} SET upg_tgl_awal = ?, upg_tgl_akhir = ?,
            upg_total_jumlah = ?, upg_total_lain = ?, upg_total_kantor = ?,
            upg_total_bpjs = ?, upg_total_diterima = ?,
            upg_total_pembulatan = ?, upg_total_kas_bs = ?,
            upg_total_transfer = ?,
            upg_user_modified = ?, upg_date_modified = NOW()
     WHERE upg_id = ?`,
    [
      awal,
      akhir,
      t.jumlah,
      t.lain,
      t.kantor,
      t.bpjs,
      t.diterima,
      t.pembulatan,
      t.kasBs,
      t.transfer,
      user.kode,
      id,
    ],
  );
};

const buatNomor = async (conn, tanggal) => {
  const prefix = `PGB-${tanggal.slice(2, 4)}${tanggal.slice(5, 7)}-`;
  const [[r]] = await conn.query(
    `SELECT IFNULL(MAX(CAST(SUBSTRING(upg_nomor, ?) AS UNSIGNED)), 0) AS maks
     FROM ${T.hdr} WHERE upg_nomor LIKE ?`,
    [prefix.length + 1, `${prefix}%`],
  );
  return `${prefix}${String(Number(r.maks) + 1).padStart(3, "0")}`;
};

// ── Detail ──────────────────────────────────────────────────────────────────

const petakanBaris = (b) => ({
  Divisi: b.divisi,
  Label: hitung.LABEL_DIVISI[b.divisi],
  UprId: b.uprId,
  UprNomor: b.uprNomor,
  TglAwal: b.tglAwal,
  TglAkhir: b.tglAkhir,
  Jumlah: b.jumlah,
  Lain: b.lain,
  Kantor: b.kantor,
  Bpjs: b.bpjs,
  Diterima: b.diterima,
  Pembulatan: b.pembulatan,
  KasBs: b.kasBs,
  Transfer: b.transfer,
  Keterangan: b.keterangan || "DITRANSFER",
});

const petakanTotal = (t) => ({
  Jumlah: t.jumlah,
  Lain: t.lain,
  Kantor: t.kantor,
  Bpjs: t.bpjs,
  Diterima: t.diterima,
  Pembulatan: t.pembulatan,
  KasBs: t.kasBs,
  Transfer: t.transfer,
});

const muatBarisTersimpan = async (q, id) => {
  const [rows] = await q.query(
    `SELECT ugd_divisi AS divisi, ugd_upr_id AS uprId, ugd_upr_nomor AS uprNomor,
            DATE_FORMAT(ugd_tgl_awal, '%Y-%m-%d') AS tglAwal,
            DATE_FORMAT(ugd_tgl_akhir, '%Y-%m-%d') AS tglAkhir,
            ugd_jumlah * 1e0 AS jumlah, ugd_lain * 1e0 AS lain,
            ugd_kantor * 1e0 AS kantor, ugd_bpjs * 1e0 AS bpjs,
            ugd_diterima * 1e0 AS diterima, ugd_pembulatan * 1e0 AS pembulatan,
            ugd_kas_bs * 1e0 AS kasBs, ugd_transfer * 1e0 AS transfer,
            ugd_keterangan AS keterangan
     FROM ${T.dtl} WHERE ugd_upg_id = ?
     ORDER BY FIELD(ugd_divisi, 'CETAK', 'JAHIT', 'LIPAT', 'QUIRING')`,
    [id],
  );
  return rows;
};

const getDetail = async (id, user) => {
  const h = await muatHeader(db, id, user, { tulis: false });
  const baris = await muatBarisTersimpan(db, h.id);
  const tulisOk = bolehCabang(h.pab, user, true);
  const penyetuju =
    h.status === "MENUNGGU" ? await cariPenyetuju(db, user) : null;
  const super_ = adalahSuperadmin(user);

  return {
    Id: h.id,
    Nomor: h.nomor,
    Cabang: h.pab,
    Tanggal: h.tanggal,
    TglAwal: h.tglAwal,
    TglAkhir: h.tglAkhir,
    Status: h.status,
    Keterangan: h.keterangan,
    AdmProduksi: h.admNama,
    DiajukanDate: h.diajukanDate,
    Manager: h.mgrNama,
    TglSetuju: h.mgrDate,
    TolakAlasan: h.tolakAlasan,
    TglKirim: h.kirimDate,
    BatalAlasan: h.batalAlasan,
    TglBatal: h.batalDate,
    Total: petakanTotal({
      jumlah: h.tJumlah,
      lain: h.tLain,
      kantor: h.tKantor,
      bpjs: h.tBpjs,
      diterima: h.tDiterima,
      pembulatan: h.tPembulatan,
      kasBs: h.tKasBs,
      transfer: h.tTransfer,
    }),
    Baris: baris.map(petakanBaris),
    Peringatan: [],
    Boleh: {
      Ubah: tulisOk && h.status === "DRAFT",
      Ajukan: tulisOk && h.status === "DRAFT",
      Tarik: tulisOk && h.status === "MENUNGGU",
      Setujui:
        h.status === "MENUNGGU" &&
        !!penyetuju &&
        penyetuju.nik !== String(h.admNik || "").trim(),
      Kirim: tulisOk && h.status === "DISETUJUI",
      Batal: super_ && ["DISETUJUI", "DIKIRIM"].includes(h.status),
    },
  };
};

// ── Daftar periode yang bisa dipilih ────────────────────────────────────────

const periodeFinal = async (exceptId) => {
  const [rows] = await db.query(
    `SELECT p.upr_id AS Id, p.upr_nomor AS Nomor, p.upr_divisi AS Divisi,
            DATE_FORMAT(p.upr_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(p.upr_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            (SELECT g.upg_nomor FROM ${T.dtl} d
               JOIN ${T.hdr} g ON g.upg_id = d.ugd_upg_id
              WHERE d.ugd_upr_id = p.upr_id AND g.upg_status <> 'BATAL'
                AND g.upg_id <> ?
              LIMIT 1) AS TerpakaiOleh
     FROM ${T.periode} p
     WHERE p.upr_pab_kode = ? AND p.upr_status = 'FINAL'
       AND p.upr_divisi IN ('CETAK', 'JAHIT', 'LIPAT', 'QUIRING')
     ORDER BY p.upr_tgl_awal DESC, p.upr_id DESC
     LIMIT 120`,
    [Number(exceptId) || 0, CABANG],
  );
  return rows;
};

// ── Simpan ──────────────────────────────────────────────────────────────────

const bentukRespons = (h, baris, masalah, extra = {}) => {
  const t = hitung.jumlahkan(baris);
  return {
    Id: h.id || 0,
    Nomor: h.nomor || "",
    Cabang: CABANG,
    Tanggal: h.tanggal,
    TglAwal: baris.map((b) => b.tglAwal).sort()[0] || "",
    TglAkhir:
      baris
        .map((b) => b.tglAkhir)
        .sort()
        .slice(-1)[0] || "",
    Status: h.status || "DRAFT",
    Keterangan: h.keterangan || "",
    Total: petakanTotal(t),
    Baris: baris.map(petakanBaris),
    Peringatan: masalah,
    ...extra,
  };
};

// Pratinjau tanpa menulis (form baru tampil angka sebelum disimpan)
const pratinjau = async (body, user) => {
  pastikanCabang(CABANG, user, true);
  const input = bacaInput(body);
  const { baris, masalah } = await bentukBaris(
    db,
    input.periode,
    Number(body?.id) || 0,
  );
  const [[hari]] = await db.query(
    "SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS t",
  );
  return bentukRespons(
    { tanggal: input.tanggal || hari.t, keterangan: input.keterangan },
    baris,
    masalah,
  );
};

const create = async (body, user) => {
  pastikanCabang(CABANG, user, true);
  const input = bacaInput(body);
  try {
    return await jalankanTransaksi(async (conn) => {
      await kunciPeriode(conn, Object.values(input.periode));
      const { baris, masalah } = await bentukBaris(conn, input.periode, 0);
      const [[hari]] = await conn.query(
        "SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS t",
      );
      const tanggal = input.tanggal || hari.t;
      const nomor = await buatNomor(conn, tanggal);
      const adm = await identitas(conn, user);
      const ringkas0 = hitung.jumlahkan(baris);
      const awal = baris.map((b) => b.tglAwal).sort()[0];
      const akhir = baris
        .map((b) => b.tglAkhir)
        .sort()
        .slice(-1)[0];
      const [ins] = await conn.query(
        `INSERT INTO ${T.hdr}
           (upg_nomor, upg_pab_kode, upg_tanggal, upg_tgl_awal, upg_tgl_akhir,
            upg_status, upg_keterangan, upg_adm_nik, upg_adm_nama,
            upg_user_create, upg_date_create, upg_user_modified, upg_date_modified)
         VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, NOW(), ?, NOW())`,
        [
          nomor,
          CABANG,
          tanggal,
          awal,
          akhir,
          input.keterangan,
          adm.nik,
          adm.nama,
          user.kode,
          user.kode,
        ],
      );
      const ringkas = await tulisBaris(conn, ins.insertId, baris);
      await simpanTotal(conn, ins.insertId, ringkas, user);
      return {
        Id: ins.insertId,
        Nomor: nomor,
        Total: petakanTotal(ringkas0),
        Peringatan: masalah,
      };
    });
  } catch (e) {
    if (e && e.code === "ER_DUP_ENTRY") {
      throw galat(
        "Nomor pengajuan bentrok dengan input lain, ulangi simpan",
        409,
      );
    }
    throw e;
  }
};

const update = async (id, body, user) => {
  const input = bacaInput(body);
  return jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true });
    if (h.status !== "DRAFT") {
      throw galat(
        `Pengajuan ${h.nomor} berstatus ${h.status}, hanya DRAFT yang bisa diubah`,
        409,
      );
    }
    await kunciPeriode(conn, Object.values(input.periode));
    const { baris, masalah } = await bentukBaris(conn, input.periode, h.id);
    const ringkas = await tulisBaris(conn, h.id, baris);
    await simpanTotal(conn, h.id, ringkas, user);
    await conn.query(
      `UPDATE ${T.hdr} SET upg_keterangan = ?, upg_tanggal = ? WHERE upg_id = ?`,
      [input.keterangan, input.tanggal || h.tanggal, h.id],
    );
    return { Id: h.id, Nomor: h.nomor, Peringatan: masalah };
  });
};

// ── Aksi status ─────────────────────────────────────────────────────────────

const ajukan = async (id, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true });
    if (h.status !== "DRAFT") {
      throw galat(
        `Pengajuan ${h.nomor} berstatus ${h.status}, hanya DRAFT yang bisa diajukan`,
        409,
      );
    }
    const [tersimpan] = await conn.query(
      `SELECT ugd_divisi AS divisi, ugd_upr_id AS uprId FROM ${T.dtl}
       WHERE ugd_upg_id = ?`,
      [h.id],
    );
    const periode = {};
    for (const x of tersimpan) {
      periode[x.divisi] = x.uprId;
    }
    if (Object.keys(periode).length > 0) {
      await kunciPeriode(conn, Object.values(periode));
    }
    // Segarkan angka dari periode FINAL saat ini, lalu semua syarat diperiksa
    const { baris, masalah } = await bentukBaris(conn, periode, h.id);
    if (masalah.length > 0) {
      throw galat(`Belum bisa diajukan: ${masalah.join("; ")}`, 409);
    }
    const ringkas = await tulisBaris(conn, h.id, baris);
    await simpanTotal(conn, h.id, ringkas, user);
    const adm = await identitas(conn, user);
    await conn.query(
      `UPDATE ${T.hdr} SET upg_status = 'MENUNGGU', upg_adm_nik = ?,
              upg_adm_nama = ?, upg_diajukan_date = NOW(), upg_tolak_alasan = ''
       WHERE upg_id = ?`,
      [adm.nik, adm.nama, h.id],
    );
    return { Id: h.id, Nomor: h.nomor, Status: "MENUNGGU" };
  });

const tarik = async (id, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true });
    if (h.status !== "MENUNGGU") {
      throw galat(
        `Pengajuan ${h.nomor} berstatus ${h.status}, hanya MENUNGGU yang bisa ditarik`,
        409,
      );
    }
    await conn.query(
      `UPDATE ${T.hdr} SET upg_status = 'DRAFT', upg_diajukan_date = NULL,
              upg_user_modified = ?, upg_date_modified = NOW()
       WHERE upg_id = ?`,
      [user.kode, h.id],
    );
    return { Id: h.id, Nomor: h.nomor, Status: "DRAFT" };
  });

const setujui = async (id, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true, tulis: false });
    if (h.status !== "MENUNGGU") {
      throw galat(
        `Pengajuan ${h.nomor} berstatus ${h.status}, hanya MENUNGGU yang bisa disetujui`,
        409,
      );
    }
    const p = await pastikanPenyetuju(conn, user);
    if (p.nik === String(h.admNik || "").trim()) {
      throw galat(
        "Pengajuan tidak boleh disetujui oleh pembuatnya sendiri",
        403,
      );
    }
    await conn.query(
      `UPDATE ${T.hdr} SET upg_status = 'DISETUJUI', upg_mgr_nik = ?,
              upg_mgr_nama = ?, upg_mgr_date = NOW(),
              upg_user_modified = ?, upg_date_modified = NOW()
       WHERE upg_id = ?`,
      [p.nik, p.nama.slice(0, 100), user.kode, h.id],
    );
    return { Id: h.id, Nomor: h.nomor, Status: "DISETUJUI", Manager: p.nama };
  });

const tolak = async (id, alasan, user) => {
  const teks = String(alasan || "").trim();
  if (!teks) {
    throw galat("Alasan penolakan wajib diisi");
  }
  return jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true, tulis: false });
    if (h.status !== "MENUNGGU") {
      throw galat(
        `Pengajuan ${h.nomor} berstatus ${h.status}, hanya MENUNGGU yang bisa ditolak`,
        409,
      );
    }
    await pastikanPenyetuju(conn, user);
    await conn.query(
      `UPDATE ${T.hdr} SET upg_status = 'DRAFT', upg_diajukan_date = NULL,
              upg_tolak_alasan = ?, upg_user_modified = ?, upg_date_modified = NOW()
       WHERE upg_id = ?`,
      [teks.slice(0, 200), user.kode, h.id],
    );
    return { Id: h.id, Nomor: h.nomor, Status: "DRAFT" };
  });
};

const kirim = async (id, user) =>
  jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true });
    if (h.status !== "DISETUJUI") {
      throw galat(
        `Pengajuan ${h.nomor} berstatus ${h.status}, hanya DISETUJUI yang bisa dikirim`,
        409,
      );
    }
    await conn.query(
      `UPDATE ${T.hdr} SET upg_status = 'DIKIRIM', upg_kirim_user = ?,
              upg_kirim_date = NOW(), upg_user_modified = ?, upg_date_modified = NOW()
       WHERE upg_id = ?`,
      [user.kode, user.kode, h.id],
    );
    return { Id: h.id, Nomor: h.nomor, Status: "DIKIRIM" };
  });

const batal = async (id, alasan, user) => {
  const teks = String(alasan || "").trim();
  if (!teks) {
    throw galat("Alasan pembatalan wajib diisi");
  }
  if (!adalahSuperadmin(user)) {
    throw galat("Pembatalan hanya bisa dilakukan oleh superadmin", 403);
  }
  return jalankanTransaksi(async (conn) => {
    const h = await muatHeader(conn, id, user, { kunci: true });
    if (!["DISETUJUI", "DIKIRIM"].includes(h.status)) {
      throw galat(
        `Pengajuan ${h.nomor} berstatus ${h.status}, hanya DISETUJUI atau DIKIRIM yang bisa dibatalkan`,
        409,
      );
    }
    await conn.query(
      `UPDATE ${T.hdr} SET upg_status = 'BATAL', upg_batal_user = ?,
              upg_batal_date = NOW(), upg_batal_alasan = ?,
              upg_user_modified = ?, upg_date_modified = NOW()
       WHERE upg_id = ?`,
      [user.kode, teks.slice(0, 200), user.kode, h.id],
    );
    return { Id: h.id, Nomor: h.nomor, Status: "BATAL" };
  });
};

module.exports = {
  periodeFinal,
  pratinjau,
  create,
  update,
  getDetail,
  ajukan,
  tarik,
  setujui,
  tolak,
  kirim,
  batal,
};
