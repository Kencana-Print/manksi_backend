const db = require("../../../config/database");
const { validasiPeriode } = require("../../spanduk/lhk/lhkCommon");
const { UKURAN } = require("./monitoringAfdrukService");

const dua = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Lima bahan Hapus Plangkan (kode master tgarmen_brg prod). Sama dengan SLOT_BAHAN_HP
// di lhkAbdrukBahan.ts / lhkHapusPlankanService; ubah bersama.
const SLOT_BAHAN_HP = [
  { alias: "Rinso", kode: "AK260272" },
  { alias: "Porstek", kode: "S0007" },
  { alias: "M46", kode: "S0045" },
  { alias: "Kaporit", kode: "S0003" },
  { alias: "Caustik", kode: "S0001" },
];

// Semua nilai di bawah berasal dari konstanta, bukan input user
const SQL_PIVOT_UKURAN = UKURAN.map(
  (u) =>
    `SUM(CASE WHEN ROUND(lhpd2_up_kode * 100) = ${Math.round(u.nilai * 100)} THEN lhpd2_qty ELSE 0 END) AS ${u.alias}`,
).join(",\n        ");

const SQL_KOLOM_UKURAN = UKURAN.map(
  (u) => `IFNULL(u.${u.alias}, 0) AS ${u.alias}`,
).join(",\n      ");

const SQL_PIVOT_BAHAN = SLOT_BAHAN_HP.map(
  (s) => `SUM(CASE WHEN lhb_brg_kode = ? THEN lhb_qty END) * 1e0 AS ${s.alias}`,
).join(",\n        ");

const SQL_KOLOM_BAHAN = SLOT_BAHAN_HP.map(
  (s) => `IFNULL(bhn.${s.alias}, 0) AS ${s.alias}`,
).join(",\n      ");

const getMonitoringHapusPlangkan = async (tglAwal, tglAkhir) => {
  validasiPeriode(tglAwal, tglAkhir);

  const [rows] = await db.query(
    `
    SELECT
      ELT(WEEKDAY(h.lhp_tanggal) + 1,
          'Senin','Selasa','Rabu','Kamis','Jumat','Sabtu','Minggu')   AS Hari,
      DATE_FORMAT(h.lhp_tanggal, '%Y-%m-%d')                           AS Tanggal,
      h.lhp_nomor                                                      AS Nomor_LHK,
      x.spk_nama                                                       AS Nama,
      x.spk_panjang                                                    AS Panjang,
      x.spk_lebar                                                      AS Lebar,
      d.lhpd_spk_nomor                                                 AS Nomor,
      CONCAT(h.lhp_nomor, '|', d.lhpd_spk_nomor)                       AS Kunci,
      ${SQL_KOLOM_UKURAN},
      IFNULL(d.lhpd_jml_plangkan, 0)                                   AS J_Plangkan,
      ROUND(IFNULL(d.lhpd_jml_plangkan, 0) * IFNULL(x.spk_panjang, 0), 2) AS J_Meter,
      IFNULL(u.Jumlah_Meter, IFNULL(d.lhpd_jumlahmeter, 0))            AS Jumlah_Meter,
      ${SQL_KOLOM_BAHAN},
      d.lhpd_keterangan                                                AS Keterangan
    FROM tlhk_hapusplangkan_hdr h
    INNER JOIN tlhk_hapusplangkan_dtl d ON d.lhpd_lhp_nomor = h.lhp_nomor
    LEFT JOIN (
      SELECT spk_nomor, spk_nama,
             IFNULL(spk_panjang, 0) AS spk_panjang,
             IFNULL(spk_lebar, 0)   AS spk_lebar
      FROM tspk
      UNION ALL
      SELECT mspk_nomor, mspk_nama,
             IFNULL(mspk_panjang, 0),
             IFNULL(mspk_lebar, 0)
      FROM tmemospk
    ) x ON x.spk_nomor = d.lhpd_spk_nomor
    LEFT JOIN (
      SELECT lhpd2_lhp_nomor, lhpd2_spk_nomor,
        ${SQL_PIVOT_UKURAN},
        SUM(lhpd2_up_kode * lhpd2_qty) AS Jumlah_Meter
      FROM tlhk_hapusplangkan_dtl_2
      GROUP BY lhpd2_lhp_nomor, lhpd2_spk_nomor
    ) u ON u.lhpd2_lhp_nomor = d.lhpd_lhp_nomor AND u.lhpd2_spk_nomor = d.lhpd_spk_nomor
    LEFT JOIN (
      SELECT lhb_lhp_nomor,
        ${SQL_PIVOT_BAHAN}
      FROM tlhk_hapusplangkan_bahan
      GROUP BY lhb_lhp_nomor
    ) bhn ON bhn.lhb_lhp_nomor = h.lhp_nomor
    WHERE h.lhp_tanggal >= ?
      AND h.lhp_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
    ORDER BY h.lhp_tanggal, h.lhp_nomor, d.lhpd_spk_nomor
    `,
    [...SLOT_BAHAN_HP.map((s) => s.kode), tglAwal, tglAkhir],
  );

  // Bahan bersifat per LHK: hanya baris pertama tiap LHK yang membawa nilainya,
  // supaya total footer tidak berlipat (pola Monitoring Afdruk)
  const sudahAda = new Set();
  return rows.map((r) => {
    const pertama = !sudahAda.has(r.Nomor_LHK);
    sudahAda.add(r.Nomor_LHK);

    const hasil = {
      ...r,
      J_Plangkan: Number(r.J_Plangkan) || 0,
      J_Meter: dua(r.J_Meter),
      Jumlah_Meter: dua(r.Jumlah_Meter),
    };
    for (const u of UKURAN) {
      hasil[u.alias] = Number(r[u.alias]) || 0;
    }
    for (const s of SLOT_BAHAN_HP) {
      hasil[s.alias] = pertama ? dua(r[s.alias]) : 0;
    }
    return hasil;
  });
};

module.exports = { getMonitoringHapusPlangkan };
