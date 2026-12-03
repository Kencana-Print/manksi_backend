const db = require("../../config/database");

/**
 * Progress LHK sebuah Maklon.
 * excludeCab+excludeTanggal: abaikan LHK DTF pada cab+tanggal tsb.
 * excludeLhk: abaikan LHK Cetak dengan nomor tsb (saat mengedit LHK sendiri).
 */
const getProgress = async (
  mklNomor,
  {
    conn = db,
    excludeCab = null,
    excludeTanggal = null,
    excludeLhk = null,
  } = {},
) => {
  const [[r]] = await conn.query(
    `SELECT IFNULL(SUM(j.mkldj_estimasi_qty), 0) AS rencana
     FROM tmaklon_dtl d
     INNER JOIN tmaklon_dtl_jadi j ON j.mkldj_mkld_id = d.mkld_id
     WHERE d.mkld_mkl_nomor = ?`,
    [mklNomor],
  );
  const [[k]] = await conn.query(
    `SELECT IFNULL(SUM(mkld_qty_sudah_kirim), 0) AS totalKirim
     FROM tmaklon_dtl WHERE mkld_mkl_nomor = ?`,
    [mklNomor],
  );

  const syarat = [];
  const exclParams = [];
  if (excludeCab && excludeTanggal) {
    syarat.push("NOT (dm.lini = 'DTF' AND dm.cab = ? AND dm.tanggal = ?)");
    exclParams.push(excludeCab, excludeTanggal);
  }
  if (excludeLhk) {
    syarat.push("NOT (dm.lini = 'CETAK' AND dm.lhk_nomor = ?)");
    exclParams.push(excludeLhk);
  }
  const excl = syarat.length ? `AND ${syarat.join(" AND ")}` : "";

  const [[h]] = await conn.query(
    `SELECT IFNULL(SUM(dh.dmh_qty_hasil + dh.dmh_bs_afval), 0) AS hasil
     FROM tdtf_maklon dm
     INNER JOIN tdtf_maklon_hasil dh ON dh.dmh_dtf_maklon_id = dm.id
     WHERE dm.mkl_nomor = ? ${excl}`,
    [mklNomor, ...exclParams],
  );
  const [[m]] = await conn.query(
    `SELECT IFNULL(SUM(dm.qty_masuk), 0) AS masuk
     FROM tdtf_maklon dm
     WHERE dm.mkl_nomor = ? ${excl}`,
    [mklNomor, ...exclParams],
  );

  const rencana = Number(r.rencana) || 0;
  const hasil = Number(h.hasil) || 0;
  const masuk = Number(m.masuk) || 0;
  const totalKirim = Number(k.totalKirim) || 0;
  return {
    rencana,
    hasil,
    sisaHasil: Math.max(rencana - hasil, 0),
    masuk,
    totalKirim,
    sisaPolos: Math.max(totalKirim - masuk, 0),
    selesai: rencana > 0 && hasil >= rencana,
  };
};

module.exports = { getProgress };
