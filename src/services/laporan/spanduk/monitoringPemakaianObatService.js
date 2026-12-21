const db = require("../../../config/database");
const { validasiPeriode } = require("../../spanduk/lhk/lhkCommon");
const { KODE_OBAT_PROOF } = require("../../spanduk/lhk/lhkProofResep");

const empat = (n) => Math.round((Number(n) || 0) * 10000) / 10000;

// Kolom obat = daftar tetap LHK Pemakaian Obat (KODE_OBAT_PROOF), satu kolom
// per obat. Alias dibuat dari kode (hanya huruf/angka dari konstanta, bukan
// input user). Nama dan satuan dibaca dari master tgarmen_brg.
const aliasObat = (kode) => `O_${kode}`;

const SQL_PIVOT_OBAT = KODE_OBAT_PROOF.map(
  (k) =>
    `SUM(CASE WHEN ltb_brg_kode = ? THEN ltb_qty END) * 1e0 AS ${aliasObat(k)}`,
).join(",\n        ");

const SQL_KOLOM_OBAT = KODE_OBAT_PROOF.map(
  (k) => `IFNULL(o.${aliasObat(k)}, 0) AS ${aliasObat(k)}`,
).join(",\n      ");

const ambilKolomObat = async () => {
  const [rows] = await db.query(
    `SELECT brg_kode, brg_nama, brg_satuan
     FROM tgarmen_brg
     WHERE brg_kode IN (?) AND brg_jenis = 'OBAT' AND brg_ktg = 'SPANDUK'`,
    [KODE_OBAT_PROOF],
  );
  const peta = new Map(
    rows.map((r) => [String(r.brg_kode).trim().toUpperCase(), r]),
  );
  return KODE_OBAT_PROOF.map((kode) => {
    const m = peta.get(kode);
    return {
      alias: aliasObat(kode),
      kode,
      nama: String(m?.brg_nama ?? kode).trim(),
      satuan: String(m?.brg_satuan ?? "").trim(),
    };
  });
};

// Satu baris = satu SPK/MAP pada satu LHK Pemakaian Obat. Jumlah per obat
// dalam satuan master (KG atau LITER), jadi tidak ada total lintas obat.
// Obat di luar daftar tetap (mis. sudah dinonaktifkan) masuk kolom Lainnya.
const getMonitoringPemakaianObat = async (tglAwal, tglAkhir) => {
  validasiPeriode(tglAwal, tglAkhir);

  const kolom = await ambilKolomObat();

  const [rows] = await db.query(
    `
    SELECT
      ELT(WEEKDAY(h.lnt_tanggal) + 1,
          'Senin','Selasa','Rabu','Kamis','Jumat','Sabtu','Minggu')   AS Hari,
      DATE_FORMAT(h.lnt_tanggal, '%Y-%m-%d')                           AS Tanggal,
      h.lnt_nomor                                                      AS Nomor_LHK,
      IF(IFNULL(h.lnt_lpr_nomor, '') <> '', 'Sampel/MAP', 'Massal')    AS Jenis,
      IF(IFNULL(h.lnt_lpr_nomor, '') <> '', h.lnt_lpr_nomor, h.lnt_lch_nomor) AS Rujukan,
      o.ltb_spk_nomor                                                  AS Nomor,
      x.spk_nama                                                       AS Nama,
      x.spk_panjang                                                    AS Panjang,
      x.spk_lebar                                                      AS Lebar,
      CONCAT(h.lnt_nomor, '|', o.ltb_spk_nomor)                        AS Kunci,
      ${SQL_KOLOM_OBAT},
      IFNULL(o.Lainnya, '')                                            AS Lainnya
    FROM tlhk_tinta_hdr h
    INNER JOIN (
      SELECT ltb_lnt_nomor, ltb_spk_nomor,
        ${SQL_PIVOT_OBAT},
        GROUP_CONCAT(
          CASE WHEN ltb_brg_kode NOT IN (?)
               THEN CONCAT(ltb_brg_kode, ': ', ltb_qty) END
          ORDER BY ltb_nourut SEPARATOR ', ') AS Lainnya
      FROM tlhk_tinta_bahan
      GROUP BY ltb_lnt_nomor, ltb_spk_nomor
    ) o ON o.ltb_lnt_nomor = h.lnt_nomor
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
    ) x ON x.spk_nomor = o.ltb_spk_nomor
    WHERE h.lnt_tanggal >= ?
      AND h.lnt_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
    ORDER BY h.lnt_tanggal, h.lnt_nomor, o.ltb_spk_nomor
    `,
    [...KODE_OBAT_PROOF, KODE_OBAT_PROOF, tglAwal, tglAkhir],
  );

  const baris = rows.map((r) => {
    const hasil = { ...r };
    for (const k of kolom) {
      hasil[k.alias] = empat(r[k.alias]);
    }
    return hasil;
  });

  return { Kolom: kolom, Baris: baris };
};

module.exports = { getMonitoringPemakaianObat };
