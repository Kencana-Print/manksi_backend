const db = require("../../config/database");
const {
  adalahSuperadmin,
  bolehLihatSemuaCabang,
  cabangUser,
  norm,
} = require("./lhk/lhkCommon");

const T = {
  hdr: "tupah_periode",
  lhkPeriode: "tupah_periode_lhk",
  orang: "tupah_periode_orang",
  hari: "tupah_periode_hari",
  potongan: "tupah_periode_potongan",
  cetakHari: "tupah_cetak_hari",
  cetakDtl: "tupah_cetak_dtl",
  quiringDtl: "tupah_quiring_dtl",
  jahitDtl: "tupah_jahit_dtl",
  lipatDtl: "tupah_lipat_dtl",
  lhkCetak: "tlhk_cetak_hdr",
};

const DIVISI = ["CETAK", "QUIRING", "JAHIT", "LIPAT"];
const REGEX_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

const galat = (pesan, status = 400) => {
  const e = new Error(pesan);
  e.statusCode = status;
  return e;
};

const cekFilter = (tglAwal, tglAkhir, divisi) => {
  if (!REGEX_TANGGAL.test(String(tglAwal || ""))) {
    throw galat("Tanggal awal tidak valid (format YYYY-MM-DD)");
  }
  if (!REGEX_TANGGAL.test(String(tglAkhir || ""))) {
    throw galat("Tanggal akhir tidak valid (format YYYY-MM-DD)");
  }
  if (tglAwal > tglAkhir) {
    throw galat("Tanggal awal tidak boleh lebih besar dari tanggal akhir");
  }
  const div = norm(divisi);
  if (div && !DIVISI.includes(div)) {
    throw galat("Divisi tidak dikenal");
  }
  return div;
};

// Non-superadmin hanya melihat periode pabriknya (alias h = tupah_periode).
// Finance dan superadmin melihat semua cabang.
const filterCabang = (user) => {
  if (bolehLihatSemuaCabang(user)) {
    return { sql: "", params: [] };
  }
  return {
    sql: "AND UPPER(TRIM(h.upr_pab_kode)) = ?",
    params: [cabangUser(user)],
  };
};

// Periode yang beririsan dengan rentang tanggal filter
const kondisiPeriode = (tglAwal, tglAkhir, div, user) => {
  const cab = filterCabang(user);
  const params = [tglAkhir, tglAwal];
  let sql = "WHERE h.upr_tgl_awal <= ? AND h.upr_tgl_akhir >= ?";
  if (div) {
    sql += " AND h.upr_divisi = ?";
    params.push(div);
  }
  sql += ` ${cab.sql}`;
  params.push(...cab.params);
  return { sql, params };
};

// PerluHitungUlang = ada LHK di periode yang diubah sesudah periode terakhir
// dihitung (hanya Cetak; periode FINAL tidak pernah ditandai).
const getList = async (tglAwal, tglAkhir, user, divisi) => {
  const div = cekFilter(tglAwal, tglAkhir, divisi);
  const w = kondisiPeriode(tglAwal, tglAkhir, div, user);
  const [rows] = await db.query(
    `SELECT h.upr_id AS Id,
            h.upr_nomor AS Nomor,
            h.upr_divisi AS Divisi,
            h.upr_pab_kode AS Cabang,
            DATE_FORMAT(h.upr_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(h.upr_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            h.upr_status AS Status,
            h.upr_hari_kerja AS HariKerja,
            (SELECT COUNT(*) FROM ${T.orang} o
              WHERE o.upo_upr_id = h.upr_id) AS JmlOrang,
            (SELECT COUNT(*) FROM ${T.lhkPeriode} l
              WHERE l.upl_upr_id = h.upr_id) AS JmlLhk,
            h.upr_total_meter * 1e0 AS TotalMeter,
            h.upr_total_bruto * 1e0 AS TotalBruto,
            h.upr_total_potongan * 1e0 AS TotalPotongan,
            h.upr_total_netto * 1e0 AS TotalNetto,
            h.upr_keterangan AS Keterangan,
            h.upr_user_create AS UserCreate,
            DATE_FORMAT(h.upr_date_create, '%Y-%m-%d %H:%i:%s') AS DateCreate,
            DATE_FORMAT(h.upr_dihitung_date, '%Y-%m-%d %H:%i:%s') AS DihitungDate,
            DATE_FORMAT(h.upr_final_date, '%Y-%m-%d %H:%i:%s') AS FinalDate,
            CASE WHEN h.upr_divisi = 'CETAK'
                  AND h.upr_status <> 'FINAL'
                  AND h.upr_dihitung_date IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM ${T.lhkPeriode} l
                    JOIN ${T.lhkCetak} c ON c.lch_nomor = l.upl_lhk_nomor
                    WHERE l.upl_upr_id = h.upr_id
                      AND c.lch_date_modified > h.upr_dihitung_date)
                 THEN 1 ELSE 0 END AS PerluHitungUlang
     FROM ${T.hdr} h
     ${w.sql}
     ORDER BY h.upr_tgl_awal DESC, h.upr_id DESC`,
    w.params,
  );
  return rows;
};

// Satu baris per orang per periode (untuk Export Detail). Rekening tidak
// diikutkan; itu hanya untuk slip dan payroll.
const getDetail = async (tglAwal, tglAkhir, user, divisi) => {
  const div = cekFilter(tglAwal, tglAkhir, divisi);
  const w = kondisiPeriode(tglAwal, tglAkhir, div, user);
  const [rows] = await db.query(
    `SELECT h.upr_nomor AS Nomor,
            h.upr_divisi AS Divisi,
            DATE_FORMAT(h.upr_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(h.upr_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            h.upr_status AS Status,
            o.upo_nik AS Nik,
            o.upo_nama AS Nama,
            o.upo_status_baru AS StatusKaryawan,
            o.upo_hari_hadir AS HariHadir,
            o.upo_upah_borong * 1e0 AS UpahBorong,
            o.upo_upah_sisa * 1e0 AS UpahSisa,
            o.upo_upah_subsidi * 1e0 AS UpahSubsidi,
            o.upo_bonus * 1e0 AS Bonus,
            o.upo_lembur_jam_biasa AS LemburJamBiasa,
            o.upo_lembur_jam_libur AS LemburJamLibur,
            o.upo_upah_lembur * 1e0 AS UpahLembur,
            o.upo_uang_makan * 1e0 AS UangMakan,
            o.upo_premi * 1e0 AS Premi,
            o.upo_total_bruto * 1e0 AS TotalBruto,
            o.upo_total_potongan * 1e0 AS TotalPotongan,
            o.upo_netto * 1e0 AS Netto,
            o.upo_catatan AS Catatan
     FROM ${T.hdr} h
     JOIN ${T.orang} o ON o.upo_upr_id = h.upr_id
     ${w.sql}
     ORDER BY h.upr_tgl_awal DESC, h.upr_id DESC, o.upo_nama`,
    w.params,
  );
  return rows;
};

// Hapus hanya periode DRAFT. Anak tabel dihapus dalam satu transaksi (tanpa FK);
// menghapus baris tupah_periode_lhk otomatis membebaskan LHK-nya.
const remove = async (id, user) => {
  const idPeriode = Number(id);
  if (!Number.isInteger(idPeriode) || idPeriode <= 0) {
    throw galat("Id periode tidak valid");
  }
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[hdr]] = await conn.query(
      `SELECT upr_nomor, upr_status, upr_pab_kode
       FROM ${T.hdr} WHERE upr_id = ? FOR UPDATE`,
      [idPeriode],
    );
    if (!hdr) {
      throw galat("Periode tidak ditemukan", 404);
    }
    if (
      !adalahSuperadmin(user) &&
      norm(hdr.upr_pab_kode) !== cabangUser(user)
    ) {
      throw galat("Periode ini bukan milik cabang Anda", 403);
    }
    if (hdr.upr_status !== "DRAFT") {
      throw galat(
        `Periode ${hdr.upr_nomor} berstatus ${hdr.upr_status}, hanya DRAFT yang bisa dihapus`,
        409,
      );
    }
    for (const [tabel, kolom] of [
      [T.potongan, "upp_upr_id"],
      [T.hari, "uph_upr_id"],
      [T.orang, "upo_upr_id"],
      [T.cetakDtl, "ucd_upr_id"],
      [T.quiringDtl, "uqd_upr_id"],
      [T.jahitDtl, "ujd_upr_id"],
      [T.lipatDtl, "uld_upr_id"],
      [T.cetakHari, "uch_upr_id"],
      [T.lhkPeriode, "upl_upr_id"],
    ]) {
      await conn.query(`DELETE FROM ${tabel} WHERE ${kolom} = ?`, [idPeriode]);
    }
    await conn.query(`DELETE FROM ${T.hdr} WHERE upr_id = ?`, [idPeriode]);
    await conn.commit();
    return { Nomor: hdr.upr_nomor };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

module.exports = { getList, getDetail, remove };
