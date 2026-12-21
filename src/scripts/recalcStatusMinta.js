const db = require("../config/database");
const {
  hitungStatusMinta,
} = require("../services/garmen/realisasiBahanService");

// Pemakaian (jalankan dari folder manksi_backend):
//   node src/scripts/recalcStatusMinta.js --tahun=2026           -> lihat saja (dry-run)
//   node src/scripts/recalcStatusMinta.js --tahun=2026 --apply   -> update min_close=1
//   tambah --semua untuk ikut ONPROSES yang tidak ada realisasi beda bahan
const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const SEMUA = args.includes("--semua");
const tahunArg = args.find((a) => a.startsWith("--tahun="));
const TAHUN = tahunArg ? tahunArg.split("=")[1] : "";

const run = async () => {
  if (typeof hitungStatusMinta !== "function") {
    console.error(
      "hitungStatusMinta belum ada di realisasiBahanService.js / belum di-export.",
    );
    process.exit(1);
  }

  // Kandidat: ONPROSES (2) saja. DICLOSE manual (9) dan CLOSE (1) tidak disentuh.
  // Beda bahan = ada realisasi aktif dengan alasan beda terisi,
  // atau bahan fisik berbeda dari bahan yang diminta.
  const kondisiBeda = SEMUA
    ? ""
    : `AND (
         EXISTS (SELECT 1 FROM tproduksiminta_hdr ph
                 WHERE ph.promin_minta = h.min_nomor AND ph.promin_aktif = 'Y'
                   AND IFNULL(ph.promin_alasan_beda, '') <> '')
         OR EXISTS (SELECT 1 FROM tproduksiminta_hdr ph
                    INNER JOIN tproduksiminta_dtl pd ON pd.promind_promin_nomor = ph.promin_nomor
                    WHERE ph.promin_minta = h.min_nomor AND ph.promin_aktif = 'Y'
                      AND IFNULL(pd.promind_kodem, '') <> ''
                      AND pd.promind_kodem <> pd.promind_bhn_kode)
       )`;

  const [rows] = await db.query(
    `SELECT h.min_nomor, h.min_spk_nomor, h.min_ket
     FROM tmintabahan_hdr h
     WHERE h.min_close = 2
       ${TAHUN ? "AND h.min_nomor LIKE ?" : ""}
       ${kondisiBeda}
     ORDER BY h.min_nomor`,
    TAHUN ? [`MIN${TAHUN}.%`] : [],
  );

  console.log(
    `Kandidat ONPROSES${SEMUA ? "" : " (ada realisasi beda bahan)"}${TAHUN ? `, tahun ${TAHUN}` : ""}: ${rows.length}`,
  );

  const jadiClose = [];
  for (const r of rows) {
    const status = await hitungStatusMinta(db, r.min_nomor);
    if (status === 1) jadiClose.push(r);
  }

  console.log(`Seharusnya CLOSE menurut aturan baru: ${jadiClose.length}`);
  const perKet = {};
  for (const r of jadiClose) {
    const ket = String(r.min_ket || "").toUpperCase();
    const k = ket.includes("BARU") ? "BARU" : ket || "(kosong)";
    perKet[k] = (perKet[k] || 0) + 1;
  }
  console.log("Rincian per keterangan:", perKet);
  console.table(jadiClose);

  if (!APPLY) {
    console.log(
      "DRY-RUN: tidak ada data yang diubah. Tambah --apply untuk menjalankan.",
    );
  } else if (jadiClose.length > 0) {
    const [res] = await db.query(
      `UPDATE tmintabahan_hdr SET min_close = 1
       WHERE min_close = 2 AND min_nomor IN (?)`,
      [jadiClose.map((r) => r.min_nomor)],
    );
    console.log(`Di-update jadi CLOSE: ${res.affectedRows}`);
  }

  await db.end();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
