// services/laporan/spanduk/stokBarangJadiService.js
// Laporan Stok Barang Jadi Spanduk: port dari Delphi ufrmBrowsebrgjadi.
// Stok dihitung per SPK (bukan dari ledger tmasterstok_jadi, yang untuk WH002/WH-010
// tidak bermakna): J STOCK = total STBJ − SJ yang sudah approve (sj_approve = 1).
const db = require("../../../config/database");
const { validasiPeriode } = require("../../spanduk/lhk/lhkCommon");

const DIVISI = [1, 5]; // Spanduk dan MMT, sama dengan Delphi

const angka = (v) => Number(v) || 0;

async function getStokBarangJadi(tglAwal, tglAkhir, canLihatCus = false) {
  validasiPeriode(tglAwal, tglAkhir);

  const namaCus = canLihatCus ? "c.cus_nama" : `""`;

  // Batas periode dipakai bersama di subquery supaya agregasi STBJ/SJ hanya
  // menyentuh SPK yang tampil (Delphi mengagregasi semua SPK).
  const periode = `sp.spk_divisi IN (?) AND sp.spk_tanggal >= ? AND sp.spk_tanggal < DATE_ADD(?, INTERVAL 1 DAY)`;
  const pPeriode = [DIVISI, tglAwal, tglAkhir];

  const [rows] = await db.query(
    `SELECT s.spk_nomor AS Nomor_SPK,
            DATE_FORMAT(s.spk_tanggal, '%Y-%m-%d') AS Tanggal,
            DATE_FORMAT(s.spk_dateline, '%Y-%m-%d') AS Deadline,
            dv.divisi AS Divisi,
            s.spk_cus_kode AS Kode_Customer,
            ${namaCus} AS Nama_Customer,
            s.spk_nama AS Nama_Produk,
            s.spk_jo_kode AS Kode_Jenis_Order,
            jo.jo_nama AS Nama_Jenis_Order,
            IF(s.spk_jumlah_kirim >= s.spk_jumlah, 'Closed', 'Open') AS Status,
            s.spk_ukuran AS Ukuran,
            s.spk_kain AS Kain,
            s.spk_finishing AS Finishing,
            IFNULL(s.spk_jumlah, 0) AS Jml_Order,
            DATE_FORMAT(i.tgl_masuk, '%Y-%m-%d') AS Tanggal_Masuk,
            IFNULL(i.p1, 0) AS P1,
            IFNULL(i.p2, 0) AS P2,
            IFNULL(i.mmt, 0) AS MMT,
            IFNULL(i.jadi, 0) AS Jml_Jadi,
            IFNULL(o.kirim, 0) AS Jml_Kirim,
            IFNULL(i.jadi, 0) - IFNULL(o.kirim, 0) AS Jml_Stok,
            DATE_FORMAT(o.last_kirim, '%Y-%m-%d') AS Last_Kirim
       FROM tspk s
       LEFT JOIN tcustomer c ON c.cus_kode = s.spk_cus_kode
       LEFT JOIN tjenisorder jo
              ON jo.jo_kode = s.spk_jo_kode AND jo.jo_divisi = s.spk_divisi
       LEFT JOIN tdivisi dv ON dv.kode = s.spk_divisi
       LEFT JOIN (
         SELECT d.sjd_spk_nomor AS spk,
                MAX(h.sj_tanggal) AS last_kirim,
                SUM(IFNULL(d.sjd_jumlah, 0)) AS kirim
           FROM tsj_dtl d
           JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
           JOIN tspk sp ON sp.spk_nomor = d.sjd_spk_nomor AND ${periode}
          WHERE h.sj_divisi IN (?) AND h.sj_approve = 1
          GROUP BY d.sjd_spk_nomor
       ) o ON o.spk = s.spk_nomor
       LEFT JOIN (
         SELECT d.stbjd_spk_nomor AS spk,
                MIN(h.stbj_tanggal) AS tgl_masuk,
                SUM(IFNULL(d.stbjd_jumlah, 0)) AS jadi,
                SUM(CASE WHEN h.stbj_gdg_kode = 'WH001' THEN IFNULL(d.stbjd_jumlah, 0) ELSE 0 END) AS p1,
                SUM(CASE WHEN h.stbj_gdg_kode = 'WH002' THEN IFNULL(d.stbjd_jumlah, 0) ELSE 0 END) AS p2,
                SUM(CASE WHEN h.stbj_gdg_kode = 'WH-010' THEN IFNULL(d.stbjd_jumlah, 0) ELSE 0 END) AS mmt
           FROM tstbj_hdr h
           JOIN tstbj_dtl d ON d.stbjd_stbj_nomor = h.stbj_nomor
           JOIN tspk sp ON sp.spk_nomor = d.stbjd_spk_nomor AND ${periode}
          GROUP BY d.stbjd_spk_nomor
       ) i ON i.spk = s.spk_nomor
      WHERE s.spk_divisi IN (?)
        AND s.spk_tanggal >= ? AND s.spk_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
      ORDER BY s.spk_tanggal, s.spk_nomor`,
    [
      ...pPeriode, // subquery SJ
      DIVISI, // sj_divisi
      ...pPeriode, // subquery STBJ
      DIVISI, // spk_divisi utama
      tglAwal,
      tglAkhir,
    ],
  );

  const kolomAngka = [
    "Jml_Order",
    "P1",
    "P2",
    "MMT",
    "Jml_Jadi",
    "Jml_Kirim",
    "Jml_Stok",
  ];
  return rows.map((r) => {
    const o = { ...r };
    for (const k of kolomAngka) o[k] = angka(r[k]);
    return o;
  });
}

module.exports = { getStokBarangJadi };
