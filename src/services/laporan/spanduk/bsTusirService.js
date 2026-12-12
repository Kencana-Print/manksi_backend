const db = require("../../../config/database");
const { validasiPeriode } = require("../../spanduk/lhk/lhkCommon");

const dua = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Laporan BS & Tusir (port ufrmLap_Bstusir). Sumber: tabel BS spanduk lama
// (tbs_spanduk_hdr/dtl), karena kolom meter, harga, kain, dan sisa cetak
// hanya ada di sana.
const getLaporanBsTusir = async (tglAwal, tglAkhir, gudang) => {
  validasiPeriode(tglAwal, tglAkhir);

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
      IFNULL(d.bsd_sisa_cetak, 0)                  AS Pcs_Sisa,
      IFNULL(d.bsd_bs_kantor, 0)                   AS Pcs_Kantor,
      IFNULL(d.bsd_bs_cetak, 0)                    AS Pcs_Cetak,
      IFNULL(d.bsd_bs_tusir, 0)                    AS Pcs_Tusir,
      IFNULL(d.bsd_bs_cuci, 0)                     AS Pcs_Cuci,
      d.bsd_kode_kain                              AS Kode_Kain,
      IFNULL(s.spk_jumlah, 0) * IFNULL(d.bsd_panjang, 0) AS Meter_Order,
      IFNULL(d.bsd_sisa_cetak_m, 0)                AS Meter_Sisa,
      IFNULL(d.bsd_bs_kantor_m, 0)                 AS Meter_Kantor,
      IFNULL(d.bsd_bs_cetak_m, 0)                  AS Meter_Cetak,
      IFNULL(d.bsd_bs_tusir_m, 0)                  AS Meter_Tusir,
      IFNULL(d.bsd_bs_cuci_m, 0)                   AS Meter_Cuci,
      IFNULL(d.bsd_harga, 0)                       AS Harga_Meter,
      IFNULL(d.bsd_bs_cetak_m, 0) * IFNULL(d.bsd_harga, 0) AS Tagihan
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

  return rows.map((r) => ({
    ...r,
    Panjang: dua(r.Panjang),
    Lebar: dua(r.Lebar),
    Pcs_Order: dua(r.Pcs_Order),
    Pcs_Sisa: dua(r.Pcs_Sisa),
    Pcs_Kantor: dua(r.Pcs_Kantor),
    Pcs_Cetak: dua(r.Pcs_Cetak),
    Pcs_Tusir: dua(r.Pcs_Tusir),
    Pcs_Cuci: dua(r.Pcs_Cuci),
    Meter_Order: dua(r.Meter_Order),
    Meter_Sisa: dua(r.Meter_Sisa),
    Meter_Kantor: dua(r.Meter_Kantor),
    Meter_Cetak: dua(r.Meter_Cetak),
    Meter_Tusir: dua(r.Meter_Tusir),
    Meter_Cuci: dua(r.Meter_Cuci),
    Harga_Meter: dua(r.Harga_Meter),
    Tagihan: dua(r.Tagihan),
  }));
};

module.exports = { getLaporanBsTusir };
