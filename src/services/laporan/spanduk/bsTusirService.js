const db = require("../../../config/database");
const { validasiPeriode } = require("../../spanduk/lhk/lhkCommon");
const { T } = require("../../spanduk/lhk/lhkBsShared");

const dua = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Dokumen LHK BS hasil migrasi dari tabel BS lama dibuat oleh user ini. Datanya
// sudah ada di tabel lama (lengkap dengan kain, harga, dan meter), jadi sisi
// LHK BS baru melewatinya agar tidak terhitung dua kali.
const PEMBUAT_MIGRASI = "MIGRASI";

const JENIS_BS = [
  "Quiring",
  "Cetak",
  "Bahan",
  "Jahit",
  "Lipat",
  "Kantor",
  "Tusir",
  "Cuci",
];

// Laporan BS & Tusir (port ufrmLap_Bstusir) menggabung dua sumber:
//  1. tabel BS spanduk lama (tbs_spanduk_hdr/dtl): kain, harga, dan meter
//     tersimpan di baris;
//  2. LHK BS baru (tlhk_bs_hdr/dtl) yang diinput lewat web: meter dihitung
//     jumlah BS x panjang SPK, kain dan harga salinan dari baris LHK BS.
// Dua query terpisah lalu digabung di sini (bukan UNION) supaya perbedaan
// collation antar tabel tidak menjadi masalah.
const ambilBarisLama = async (tglAwal, tglAkhir, gudang) => {
  const params = [tglAwal, tglAkhir];
  let sqlGudang = "";
  if (gudang) {
    sqlGudang = "AND h.bs_gdg_prod = ?";
    params.push(gudang);
  }

  const [rows] = await db.query(
    `
    SELECT
      h.bs_nomor                                   AS Nomor,
      h.bs_gdg_prod                                AS Gudang,
      DATE_FORMAT(h.bs_tanggal, '%Y-%m-%d')        AS Tanggal,
      s.spk_nama                                   AS Nama_Order,
      d.bsd_panjang                                AS Panjang,
      d.bsd_lebar                                  AS Lebar,
      d.bsd_spk_nomor                              AS No_SPK,
      IFNULL(s.spk_jumlah, 0)                      AS Pcs_Order,
      IFNULL(d.bsd_bs_kantor, 0)                   AS Pcs_Kantor,
      IFNULL(d.bsd_bs_cetak, 0)                    AS Pcs_Cetak,
      IFNULL(d.bsd_bs_tusir, 0)                    AS Pcs_Tusir,
      IFNULL(d.bsd_bs_cuci, 0)                     AS Pcs_Cuci,
      d.bsd_kode_kain                              AS Kode_Kain,
      IFNULL(s.spk_jumlah, 0) * IFNULL(d.bsd_panjang, 0) AS Meter_Order,
      IFNULL(d.bsd_bs_kantor_m, 0)                 AS Meter_Kantor,
      IFNULL(d.bsd_bs_cetak_m, 0)                  AS Meter_Cetak,
      IFNULL(d.bsd_bs_tusir_m, 0)                  AS Meter_Tusir,
      IFNULL(d.bsd_bs_cuci_m, 0)                   AS Meter_Cuci,
      IFNULL(d.bsd_harga, 0)                       AS Harga_Meter
    FROM tbs_spanduk_dtl d
    INNER JOIN tbs_spanduk_hdr h ON h.bs_nomor = d.bsd_bs_nomor
    LEFT JOIN tspk s             ON s.spk_nomor = d.bsd_spk_nomor
    WHERE h.bs_tanggal >= ?
      AND h.bs_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
      ${sqlGudang}
    ORDER BY h.bs_tanggal, h.bs_nomor, d.bsd_nourut
    `,
    params,
  );

  return rows.map((r) => {
    const baris = {
      ...r,
      Pcs_Quiring: 0,
      Pcs_Bahan: 0,
      Pcs_Jahit: 0,
      Pcs_Lipat: 0,
      Meter_Quiring: 0,
      Meter_Bahan: 0,
      Meter_Jahit: 0,
      Meter_Lipat: 0,
    };
    baris.Tagihan = dua(r.Meter_Cetak) * dua(r.Harga_Meter);
    return baris;
  });
};

const ambilBarisBaru = async (tglAwal, tglAkhir, gudang) => {
  const params = [tglAwal, tglAkhir, PEMBUAT_MIGRASI];
  let sqlGudang = "";
  if (gudang) {
    sqlGudang = "AND h.lbh_pab_kode = ?";
    params.push(gudang);
  }

  const [rows] = await db.query(
    `
    SELECT
      h.lbh_nomor                                  AS Nomor,
      h.lbh_pab_kode                               AS Gudang,
      DATE_FORMAT(h.lbh_tanggal, '%Y-%m-%d')       AS Tanggal,
      x.spk_nama                                   AS Nama_Order,
      IFNULL(x.spk_panjang, 0)                     AS Panjang,
      IFNULL(x.spk_lebar, 0)                       AS Lebar,
      d.lbd_spk_nomor                              AS No_SPK,
      IFNULL(x.spk_jumlah, 0)                      AS Pcs_Order,
      d.lbd_bs_quiring                             AS Pcs_Quiring,
      d.lbd_bs_cetak                               AS Pcs_Cetak,
      d.lbd_bs_bahan                               AS Pcs_Bahan,
      d.lbd_bs_jahit                               AS Pcs_Jahit,
      d.lbd_bs_lipat                               AS Pcs_Lipat,
      d.lbd_bs_kantor                              AS Pcs_Kantor,
      d.lbd_bs_tusir                               AS Pcs_Tusir,
      d.lbd_bs_cuci                                AS Pcs_Cuci,
      d.lbd_kode_kain                              AS Kode_Kain,
      IFNULL(d.lbd_harga, 0)                       AS Harga_Meter
    FROM ${T.dtl} d
    INNER JOIN ${T.hdr} h ON h.lbh_nomor = d.lbd_lbh_nomor
    LEFT JOIN (
      SELECT spk_nomor, spk_nama, spk_jumlah,
             IFNULL(spk_panjang, 0) AS spk_panjang,
             IFNULL(spk_lebar, 0) AS spk_lebar
      FROM ${T.spk}
      UNION ALL
      SELECT mspk_nomor, mspk_nama, mspk_jumlah,
             IFNULL(mspk_panjang, 0), IFNULL(mspk_lebar, 0)
      FROM ${T.memoSpk}
    ) x ON x.spk_nomor = d.lbd_spk_nomor
    WHERE h.lbh_tanggal >= ?
      AND h.lbh_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
      AND IFNULL(h.lbh_user_create, '') <> ?
      ${sqlGudang}
    ORDER BY h.lbh_tanggal, h.lbh_nomor, d.lbd_spk_nomor
    `,
    params,
  );

  return rows.map((r) => {
    const panjang = Number(r.Panjang) || 0;
    const baris = { ...r, Meter_Order: (Number(r.Pcs_Order) || 0) * panjang };
    JENIS_BS.forEach((j) => {
      baris[`Meter_${j}`] = (Number(r[`Pcs_${j}`]) || 0) * panjang;
    });
    // Tagihan hanya dari BS Cetak (sama seperti Delphi)
    baris.Tagihan = dua(baris.Meter_Cetak) * dua(r.Harga_Meter);
    return baris;
  });
};

const bulatkan = (r) => {
  const hasil = {
    ...r,
    Panjang: dua(r.Panjang),
    Lebar: dua(r.Lebar),
    Pcs_Order: dua(r.Pcs_Order),
    Meter_Order: dua(r.Meter_Order),
    Harga_Meter: dua(r.Harga_Meter),
    Tagihan: dua(r.Tagihan),
  };
  JENIS_BS.forEach((j) => {
    hasil[`Pcs_${j}`] = dua(r[`Pcs_${j}`]);
    hasil[`Meter_${j}`] = dua(r[`Meter_${j}`]);
  });
  return hasil;
};

const getLaporanBsTusir = async (tglAwal, tglAkhir, gudang) => {
  validasiPeriode(tglAwal, tglAkhir);

  const [lama, baru] = await Promise.all([
    ambilBarisLama(tglAwal, tglAkhir, gudang),
    ambilBarisBaru(tglAwal, tglAkhir, gudang),
  ]);

  // Array.sort stabil: urutan baris di dalam satu dokumen tetap terjaga
  return [...lama, ...baru]
    .sort((a, b) =>
      a.Tanggal === b.Tanggal
        ? a.Nomor.localeCompare(b.Nomor)
        : a.Tanggal.localeCompare(b.Tanggal),
    )
    .map(bulatkan);
};

module.exports = { getLaporanBsTusir };
