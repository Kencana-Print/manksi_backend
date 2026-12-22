const db = require("../config/database");
const { hitungTahapMinta } = require("../services/garmen/tahapMintaService");

// Pemakaian (dari folder manksi_backend):
//   node src/scripts/backfillTahapMinta.js                -> lihat saja (dry-run)
//   node src/scripts/backfillTahapMinta.js --tahun=2026   -> batasi tahun
//   node src/scripts/backfillTahapMinta.js --apply        -> tulis min_tahap (min_close tidak disentuh)
const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const tahunArg = args.find((a) => a.startsWith("--tahun="));
const TAHUN = tahunArg ? Number(tahunArg.split("=")[1]) : 0;

const run = async () => {
  const [rows] = await db.query(
    `SELECT min_nomor, min_tahap FROM tgarmenminta_hdr
      ${TAHUN ? "WHERE YEAR(min_tanggal) = ?" : ""}
      ORDER BY min_nomor`,
    TAHUN ? [TAHUN] : [],
  );

  const beda = [];
  const perTahap = {};
  for (const r of rows) {
    const t = await hitungTahapMinta(db, r.min_nomor);
    if (t === null) continue;
    perTahap[t] = (perTahap[t] || 0) + 1;
    if (t !== (r.min_tahap || "")) {
      beda.push({
        min_nomor: r.min_nomor,
        lama: r.min_tahap || "(kosong)",
        baru: t,
      });
    }
  }

  console.log(`Total Minta diperiksa: ${rows.length}`);
  console.log("Hasil hitung per tahap:", perTahap);
  console.log(`Berbeda dengan isi kolom: ${beda.length}`);
  console.table(beda.slice(0, 50));

  if (!APPLY) {
    console.log(
      "DRY-RUN: tidak ada data yang diubah. Tambah --apply untuk menulis.",
    );
  } else {
    // Kelompokkan per tahap, update per 500 nomor: jauh lebih sedikit round-trip
    const perTahapNomor = {};
    for (const b of beda) {
      if (!perTahapNomor[b.baru]) perTahapNomor[b.baru] = [];
      perTahapNomor[b.baru].push(b.min_nomor);
    }
    let n = 0;
    for (const [tahap, nomorList] of Object.entries(perTahapNomor)) {
      for (let i = 0; i < nomorList.length; i += 500) {
        const [res] = await db.query(
          `UPDATE tgarmenminta_hdr SET min_tahap = ? WHERE min_nomor IN (?)`,
          [tahap, nomorList.slice(i, i + 500)],
        );
        n += res.affectedRows;
      }
    }
    console.log(`Di-update: ${n}`);
  }

  await db.end();
};

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
