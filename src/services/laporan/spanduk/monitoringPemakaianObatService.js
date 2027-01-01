const db = require("../../../config/database");
const { validasiPeriode } = require("../../spanduk/lhk/lhkCommon");
const { KODE_OBAT_PROOF } = require("../../spanduk/lhk/lhkProofResep");
const {
  ambilHargaBanyakBulan,
  hitungBiayaSpk,
} = require("../../spanduk/daftar/hargaObatService");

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
// Pembuatan, AIR, Sisa, Aktual pakai per SPK/MAP mengikuti form LHK Pemakaian Obat.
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
      x.spk_jumlah                                                     AS Jumlah,
      CONCAT(h.lnt_nomor, '|', o.ltb_spk_nomor)                        AS Kunci,
      ${SQL_KOLOM_OBAT},
      IFNULL(o.Jumlah_Obat, 0)                                         AS Jumlah_Obat,
      IFNULL(s.lts_pembuatan, 0)                                       AS Pembuatan,
      IFNULL(s.lts_sisa, 0)                                            AS Sisa,
      IFNULL(o.Lainnya, '')                                            AS Lainnya
    FROM tlhk_tinta_hdr h
    INNER JOIN (
      SELECT ltb_lnt_nomor, ltb_spk_nomor,
        ${SQL_PIVOT_OBAT},
        SUM(ltb_qty) * 1e0 AS Jumlah_Obat,
        GROUP_CONCAT(
          CASE WHEN ltb_brg_kode NOT IN (?)
               THEN CONCAT(ltb_brg_kode, ': ', ltb_qty) END
          ORDER BY ltb_nourut SEPARATOR ', ') AS Lainnya
      FROM tlhk_tinta_bahan
      GROUP BY ltb_lnt_nomor, ltb_spk_nomor
    ) o ON o.ltb_lnt_nomor = h.lnt_nomor
    LEFT JOIN tlhk_tinta_spk s
      ON s.lts_lnt_nomor = o.ltb_lnt_nomor AND s.lts_spk_nomor = o.ltb_spk_nomor
    LEFT JOIN (
      SELECT spk_nomor, spk_nama,
             IFNULL(spk_panjang, 0) AS spk_panjang,
             IFNULL(spk_lebar, 0)   AS spk_lebar,
             IFNULL(spk_jumlah, 0)  AS spk_jumlah
      FROM tspk
      UNION ALL
      SELECT mspk_nomor, mspk_nama,
             IFNULL(mspk_panjang, 0),
             IFNULL(mspk_lebar, 0),
             IFNULL(mspk_jumlah, 0)
      FROM tmemospk
    ) x ON x.spk_nomor = o.ltb_spk_nomor
    WHERE h.lnt_tanggal >= ?
      AND h.lnt_tanggal < DATE_ADD(?, INTERVAL 1 DAY)
    ORDER BY h.lnt_tanggal, h.lnt_nomor, o.ltb_spk_nomor
    `,
    [...KODE_OBAT_PROOF, KODE_OBAT_PROOF, tglAwal, tglAkhir],
  );

  const hargaBulan = await ambilHargaBanyakBulan(
    db,
    rows.map((r) => String(r.Tanggal).slice(0, 7)),
  );

  const baris = rows.map((r) => {
    const hasil = { ...r };
    for (const k of kolom) {
      hasil[k.alias] = empat(r[k.alias]);
    }
    // Pembuatan dan Sisa tersimpan; AIR = Pembuatan - jumlah semua obat
    // (0 bila Pembuatan belum diisi, mis. LHK lama); Aktual = Pembuatan - Sisa
    const pembuatan = empat(r.Pembuatan);
    const sisa = empat(r.Sisa);
    hasil.Pembuatan = pembuatan;
    hasil.Sisa = sisa;
    hasil.Air = pembuatan > 0 ? empat(pembuatan - Number(r.Jumlah_Obat)) : 0;
    hasil.Aktual = empat(pembuatan - sisa);
    delete hasil.Jumlah_Obat;

    // Biaya pemakaian (rumus Excel LPO): Harga x Aktual pakai per obat, AIR ikut.
    // Aktual tiap obat = jumlah x (1 - Sisa/Pembuatan); bila Pembuatan kosong
    // (LHK lama) Aktual = jumlah. Lainnya (obat di luar daftar) tanpa harga.
    const faktor = pembuatan > 0 ? 1 - sisa / pembuatan : 1;
    const bulan = String(r.Tanggal).slice(0, 7);
    const biaya = hitungBiayaSpk({
      baris: [
        ...kolom.map((k) => ({
          Kode: k.kode,
          Aktual: Number(r[k.alias]) * faktor,
        })),
        { Kode: "AIR", Aktual: hasil.Air * faktor },
      ],
      hargaMap: hargaBulan.get(bulan),
      bulan,
      jumlah: r.Jumlah,
      panjang: r.Panjang,
    });
    hasil.Biaya_Total = biaya.Jumlah_Biaya;
    hasil.Biaya_Per_M = biaya.Biaya_Per_M;
    hasil.Harga_Kurang = biaya.Harga_Kurang + (r.Lainnya ? 1 : 0);
    hasil.Harga_Lama = biaya.Harga_Lama;
    hasil.Ket_Harga =
      hasil.Harga_Kurang > 0
        ? "Harga belum lengkap"
        : hasil.Harga_Lama
          ? "Pakai harga bulan lalu"
          : "";
    return hasil;
  });

  return { Kolom: kolom, Baris: baris };
};

module.exports = { getMonitoringPemakaianObat };
