const db = require("../../config/database");
const { galat, bolehLihatSemuaCabang, cabangUser } = require("./lhk/lhkCommon");

const T = {
  hdr: "tqc_head",
  dtl: "tqc_det",
  spk: "tspk",
  memoSpk: "tmemospk",
};

const REGEX_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

const cekPeriode = (tglAwal, tglAkhir) => {
  if (!REGEX_TANGGAL.test(String(tglAwal || ""))) {
    throw galat("Tanggal awal tidak valid (format YYYY-MM-DD)", "badRequest");
  }
  if (!REGEX_TANGGAL.test(String(tglAkhir || ""))) {
    throw galat("Tanggal akhir tidak valid (format YYYY-MM-DD)", "badRequest");
  }
  if (tglAwal > tglAkhir) {
    throw galat(
      "Tanggal awal tidak boleh lebih besar dari tanggal akhir",
      "badRequest",
    );
  }
};

// th_gdg_kode menyimpan kode cabang/pabrik (P02 dst). Non-superadmin hanya
// melihat penilaian cabangnya (alias h = tqc_head).
const filterCabang = (user) => {
  if (bolehLihatSemuaCabang(user)) {
    return { sql: "", params: [] };
  }
  return {
    sql: "AND UPPER(TRIM(h.th_gdg_kode)) = ?",
    params: [cabangUser(user)],
  };
};

// Nama SPK/MAP diambil lewat query terpisah (bukan JOIN) supaya tidak
// bergantung pada collation tabel tqc_* yang berbeda dari tspk/tmemospk.
const ambilNamaSpk = async (nomorList) => {
  const unik = [...new Set(nomorList.filter(Boolean))];
  const peta = new Map();
  if (unik.length === 0) return peta;

  const [spk] = await db.query(
    `SELECT spk_nomor AS nomor, spk_nama AS nama
     FROM ${T.spk} WHERE spk_nomor IN (?)`,
    [unik],
  );
  spk.forEach((r) => peta.set(r.nomor, r.nama));

  const sisa = unik.filter((n) => !peta.has(n));
  if (sisa.length > 0) {
    const [memo] = await db.query(
      `SELECT mspk_nomor AS nomor, mspk_nama AS nama
       FROM ${T.memoSpk} WHERE mspk_nomor IN (?)`,
      [sisa],
    );
    memo.forEach((r) => peta.set(r.nomor, r.nama));
  }
  return peta;
};

// Browse: satu baris per penilaian QC (head) pada periode.
//  Jumlah_Butir   = jumlah baris butir yang tersimpan
//  Jumlah_Dinilai = butir dengan nilai > 0
//  Ganda          = 'Y' bila ada penilaian lain untuk SPK + tanggal + cabang
//                   yang sama (double-save di sistem lama)
const getBrowse = async (tglAwal, tglAkhir, user) => {
  cekPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user);

  const [rows] = await db.query(
    `SELECT h.th_nomor AS Nomor,
            DATE_FORMAT(h.th_tanggal, '%Y-%m-%d') AS Tanggal,
            h.th_spk_nomor AS Nomor_SPK,
            UPPER(TRIM(h.th_gdg_kode)) AS Cabang,
            IFNULL(a.jml_butir, 0) AS Jumlah_Butir,
            IFNULL(a.jml_dinilai, 0) AS Jumlah_Dinilai,
            IF(g.jml > 1, 'Y', 'N') AS Ganda,
            h.user_create AS User_Input,
            DATE_FORMAT(h.date_create, '%Y-%m-%d %H:%i') AS Tgl_Input,
            h.user_modified AS User_Ubah,
            DATE_FORMAT(h.date_modified, '%Y-%m-%d %H:%i') AS Tgl_Ubah
     FROM ${T.hdr} h
     LEFT JOIN (
       SELECT d.TD_TH_NOMOR AS nomor,
              COUNT(*) AS jml_butir,
              SUM(d.td_nilai > 0) AS jml_dinilai
       FROM ${T.dtl} d
       JOIN ${T.hdr} hh ON hh.th_nomor = d.TD_TH_NOMOR
                       AND hh.th_tanggal BETWEEN ? AND ?
       GROUP BY d.TD_TH_NOMOR
     ) a ON a.nomor = h.th_nomor
     LEFT JOIN (
       SELECT th_spk_nomor AS spk, th_tanggal AS tgl,
              UPPER(TRIM(th_gdg_kode)) AS cab, COUNT(*) AS jml
       FROM ${T.hdr}
       WHERE th_tanggal BETWEEN ? AND ?
       GROUP BY th_spk_nomor, th_tanggal, UPPER(TRIM(th_gdg_kode))
     ) g ON g.spk = h.th_spk_nomor
        AND g.tgl = h.th_tanggal
        AND g.cab = UPPER(TRIM(h.th_gdg_kode))
     WHERE h.th_tanggal BETWEEN ? AND ?
     ${cab.sql}
     ORDER BY h.th_tanggal DESC, h.th_nomor DESC`,
    [tglAwal, tglAkhir, tglAwal, tglAkhir, tglAwal, tglAkhir, ...cab.params],
  );

  const nama = await ambilNamaSpk(rows.map((r) => r.Nomor_SPK));
  return rows.map((r) => ({
    ...r,
    Nama_SPK: nama.get(r.Nomor_SPK) ?? "",
    Jumlah_Butir: Number(r.Jumlah_Butir),
    Jumlah_Dinilai: Number(r.Jumlah_Dinilai),
  }));
};

// Detail untuk export: satu baris per (penilaian, butir) pada periode
const getDetail = async (tglAwal, tglAkhir, user) => {
  cekPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user);

  const [rows] = await db.query(
    `SELECT h.th_nomor AS Nomor,
            DATE_FORMAT(h.th_tanggal, '%Y-%m-%d') AS Tanggal,
            h.th_spk_nomor AS Nomor_SPK,
            UPPER(TRIM(h.th_gdg_kode)) AS Cabang,
            d.td_no AS No_Butir,
            d.TD_NAMA AS Butir,
            d.td_nilai * 1e0 AS Nilai
     FROM ${T.hdr} h
     JOIN ${T.dtl} d ON d.TD_TH_NOMOR = h.th_nomor
     WHERE h.th_tanggal BETWEEN ? AND ?
     ${cab.sql}
     ORDER BY h.th_tanggal DESC, h.th_nomor DESC, d.td_no`,
    [tglAwal, tglAkhir, ...cab.params],
  );

  const nama = await ambilNamaSpk(rows.map((r) => r.Nomor_SPK));
  return rows.map((r) => ({
    ...r,
    Nama_SPK: nama.get(r.Nomor_SPK) ?? "",
    No_Butir: Number(r.No_Butir),
    Nilai: Number(r.Nilai),
  }));
};

module.exports = { getBrowse, getDetail, ambilNamaSpk };
