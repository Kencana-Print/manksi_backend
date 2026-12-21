// Pengaman panjang/lebar roll: form tidak boleh menentukan sendiri.
// - panjang keluar tidak boleh melebihi sisa roll di gudang asal
// - lebar mengikuti lebar masuk terbaru roll itu di gudang asal
// Hanya untuk baris roll (qty = 1) yang saldonya di gudang itu masih >= 1 roll.
const TOL_PANJANG = 0.01;
const TOL_LEBAR = 0.001;
const bersih = (b) => String(b || "").replace(/\t/g, "").trim();

const saldoBarcode = async (conn, barcodes, gudang) => {
  const hasil = new Map();
  if (!barcodes.length) return hasil;
  const [rows] = await conn.query(
    `SELECT TRIM(REPLACE(mst_barcode, '\t', '')) AS bc,
            SUM(mst_stok_in - mst_stok_out) AS qty,
            SUM((mst_stok_in - mst_stok_out) * mst_panjang) AS sisa
     FROM tmasterstok_mmt
     WHERE TRIM(REPLACE(mst_barcode, '\t', '')) IN (?) AND mst_gdg_kode = ?
     GROUP BY 1`,
    [barcodes, gudang],
  );
  for (const r of rows) hasil.set(r.bc, { qty: Number(r.qty), sisa: Number(r.sisa) });
  // Lebar roll = lebar baris masuk TERBARU di gudang ini. Bukan lebar pertama: sisa potongan
  // bisa sah punya lebar baru (data menunjukkan barcode dengan lebar 0.32 dan 3.2).
  const [lb] = await conn.query(
    `SELECT TRIM(REPLACE(mst_barcode, '\t', '')) AS bc, mst_lebar AS lebar
     FROM tmasterstok_mmt
     WHERE TRIM(REPLACE(mst_barcode, '\t', '')) IN (?) AND mst_gdg_kode = ? AND mst_stok_in > 0 AND mst_lebar > 0
     ORDER BY mst_tanggal DESC, id DESC`,
    [barcodes, gudang],
  );
  for (const r of lb) {
    const s = hasil.get(r.bc);
    if (s && s.lebar === undefined) s.lebar = Number(r.lebar);
  }
  return hasil;
};

// items: [{ barcode, qty, panjang, lebar }] — lebar dikoreksi langsung di item.
// Lempar Error bila panjang melebihi sisa roll.
const jagaPanjangLebar = async (conn, items, gudang) => {
  const daftar = (items || []).filter((i) => bersih(i.barcode));
  const saldo = await saldoBarcode(conn, [...new Set(daftar.map((i) => bersih(i.barcode)))], gudang);
  for (const i of daftar) {
    const bc = bersih(i.barcode);
    const s = saldo.get(bc);
    if (!s || Number(i.qty) !== 1 || s.qty < 1) continue;
    const panjang = Number(i.panjang) || 0;
    if (panjang > s.sisa + TOL_PANJANG) {
      throw new Error(
        `Barcode ${bc}: panjang ${panjang} melebihi sisa roll di gudang ${gudang} (${Math.round(s.sisa * 100) / 100}). Periksa panjang yang diambil.`,
      );
    }
    if (s.lebar > 0 && Math.abs((Number(i.lebar) || 0) - s.lebar) > TOL_LEBAR) i.lebar = s.lebar;
  }
};

module.exports = { jagaPanjangLebar };

// Self-check: node src/services/mmt/bahan-baku-produksi/stokBarcodeGuard.js
if (require.main === module) {
  const assert = require("assert");
  const conn = {
    query: async (sql) =>
      sql.includes("SUM(mst_stok_in - mst_stok_out) AS qty")
        ? [[{ bc: "B1", qty: 1, sisa: 356.8 }]]
        : [[{ bc: "B1", lebar: 1.6 }]],
  };
  (async () => {
    const ok = { barcode: "B1\t", qty: 1, panjang: 356.8, lebar: 3 };
    await jagaPanjangLebar(conn, [ok], "WH-16");
    assert.strictEqual(ok.lebar, 1.6); // lebar dikoreksi
    await assert.rejects(
      jagaPanjangLebar(conn, [{ barcode: "B1", qty: 1, panjang: 400, lebar: 1.6 }], "WH-16"),
      /melebihi sisa roll/,
    );
    await jagaPanjangLebar(conn, [{ barcode: "B1", qty: 10, panjang: 400, lebar: 1.6 }], "WH-16"); // bukan roll: lolos
    console.log("ok");
  })();
}
