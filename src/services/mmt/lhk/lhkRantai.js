// Rantai LHK Mesin Cetak per barcode roll, diurutkan menurut urutan CREATE LHK.
// Ambil bahan LHK pertama = saldo awal roll (stok tanpa LHK rantai ini);
// ambil bahan LHK berikutnya = sisa LHK sebelumnya.
// Meter terpakai tiap LHK (ambil - sisa) tidak berubah, hanya digeser.
//
// Hanya LHK yang disimpan/dihapus dan LHK SESUDAHNYA yang dihitung ulang.
// LHK sebelumnya dipakai apa adanya (sisanya jadi ambil bahan LHK berikutnya),
// sehingga riwayat lama yang sudah tidak konsisten tidak ikut tertulis ulang
// dan tidak memblokir penyimpanan.

const r2 = (n) => Math.round(n * 100) / 100;

/**
 * @param {{nomor:string, status:string, ambil:number, sisaAkhir:number}[]} daftar urut create
 * @param {number|null} awal saldo awal roll; null = pakai ambil LHK pertama apa adanya
 * @param {number} mulai indeks LHK pertama yang dihitung ulang
 * @param {string|null} nomorDisimpan LHK yang sedang disimpan; sisa negatif pada LHK ini ditolak
 * @returns {{rencana: object[], peringatan: string[]}} rencana hanya berisi LHK yang bergeser
 */
const hitungRantai = (daftar, awal, mulai = 0, nomorDisimpan = null) => {
  const rencana = [];
  const peringatan = [];
  let sisaSebelumnya = mulai > 0 ? daftar[mulai - 1].sisaAkhir : null;

  for (let i = mulai; i < daftar.length; i++) {
    const item = daftar[i];
    const terpakai = r2(item.ambil - item.sisaAkhir);
    const ambilBaru = i === 0 ? (awal ?? item.ambil) : sisaSebelumnya;

    // Data LHK sebelumnya sudah tidak konsisten: jangan ditebak, hentikan rantai di sini.
    if (ambilBaru < -0.005) {
      peringatan.push(
        `LHK ${item.nomor} dan sesudahnya tidak dihitung ulang: sisa LHK sebelumnya negatif (${r2(ambilBaru)} m).`,
      );
      break;
    }

    const sisaBaru = r2(ambilBaru - terpakai);

    if (sisaBaru < -0.005) {
      const pesan = `Sisa bahan LHK ${item.nomor} menjadi ${sisaBaru} m (ambil ${ambilBaru} m, terpakai ${terpakai} m). Periksa meter cetak LHK yang memakai roll ini.`;
      if (item.nomor === nomorDisimpan) throw new Error(pesan);
      peringatan.push(`LHK ${item.nomor} dan sesudahnya tidak dihitung ulang. ${pesan}`);
      break;
    }

    const delta = r2(ambilBaru - item.ambil);
    if (Math.abs(delta) >= 0.005) {
      rencana.push({
        nomor: item.nomor,
        status: item.status,
        ambilBaru: r2(ambilBaru),
        sisaBaru,
        delta,
      });
    }
    sisaSebelumnya = sisaBaru;
  }

  return { rencana, peringatan };
};

// Snapshot LHK sebelum ditulis ulang oleh rantai, format sama dengan log EDIT.
const catatRiwayat = async (conn, nomor, userAction) => {
  const [[hdr]] = await conn.query(`SELECT * FROM tlhk_mesin_hdr WHERE lnomor = ?`, [nomor]);
  const [details] = await conn.query(`SELECT * FROM tlhk_mesin_dtl WHERE ld_lnomor = ?`, [nomor]);
  const [stock] = await conn.query(`SELECT * FROM tmasterstok_mmt WHERE mst_noreferensi = ?`, [nomor]);
  await conn.query(
    `INSERT INTO tlhk_history_log (lhl_nomor_lhk, lhl_action, lhl_data_old, lhl_user_action, lhl_date_action)
     VALUES (?, 'REKON', ?, ?, NOW())`,
    [nomor, JSON.stringify({ header: hdr, details, stock }), userAction],
  );
};

/**
 * Hitung ulang rantai LHK Mesin untuk satu barcode, mulai dari LHK `dari`, di dalam transaksi `conn`.
 * Mengubah detail LHK dan baris tmasterstok_mmt LHK yang sudah POSTED; LHK selain
 * `nomorDisimpan` yang ditulis ulang dicatat di tlhk_history_log (aksi REKON).
 * Melempar error bila sisa LHK `nomorDisimpan` menjadi negatif (pemanggil harus rollback).
 *
 * @param dari nomor LHK, atau {tgl, nomor} bila LHK itu sudah dihapus
 * @returns {{diubah:number, peringatan:string[]}}
 */
const rekonRantai = async (conn, barcode, dari, userAction = "SYSTEM", nomorDisimpan = null) => {
  const kosong = { diubah: 0, peringatan: [] };
  if (!barcode) return kosong;

  const [hdr] = await conn.query(
    `SELECT lnomor, lstatus, lgdg_prod, ldate_create FROM tlhk_mesin_hdr
     WHERE lbarcode_roll = ? ORDER BY ldate_create, lnomor FOR UPDATE`,
    [barcode],
  );
  if (hdr.length === 0) return kosong;

  let kunci = dari;
  if (typeof dari === "string") {
    const baris = hdr.find((h) => h.lnomor === dari);
    if (!baris) return kosong;
    kunci = { tgl: baris.ldate_create, nomor: dari };
  }

  const nomors = hdr.map((h) => h.lnomor);
  const [dtl] = await conn.query(
    `SELECT ld_lnomor, ld_ambilbahan, ld_sisameter FROM tlhk_mesin_dtl
     WHERE ld_lnomor IN (?) ORDER BY ld_lnomor, ld_urut + 0`,
    [nomors],
  );

  const daftar = hdr
    .map((h) => {
      const baris = dtl.filter((d) => d.ld_lnomor === h.lnomor);
      if (baris.length === 0) return null;
      return {
        nomor: h.lnomor,
        status: h.lstatus,
        tgl: h.ldate_create,
        ambil: Math.max(...baris.map((d) => Number(d.ld_ambilbahan) || 0)),
        sisaAkhir: Number(baris[baris.length - 1].ld_sisameter) || 0,
      };
    })
    .filter(Boolean);

  const mulai = daftar.findIndex(
    (x) => x.tgl > kunci.tgl || (x.tgl.getTime() === new Date(kunci.tgl).getTime() && x.nomor >= kunci.nomor),
  );
  if (mulai === -1) return kosong;

  // Saldo awal roll = stok barcode di gudang produksi tanpa baris LHK rantai ini.
  // Hanya dipakai bila LHK pertama ikut dihitung ulang.
  // shortcut: dokumen lain (mis. LHK tekstil) pada barcode yang sama ikut mengurangi saldo awal, upgrade jika roll dipakai lintas jenis LHK.
  let awal = null;
  if (mulai === 0) {
    const [[stok]] = await conn.query(
      `SELECT ROUND(SUM(mst_stok_in * mst_panjang) - SUM(mst_stok_out * mst_panjang), 2) AS saldo
       FROM tmasterstok_mmt
       WHERE mst_barcode = ? AND mst_gdg_kode = ? AND mst_noreferensi NOT IN (?)`,
      [barcode, hdr[0].lgdg_prod || "GPM", nomors],
    );
    awal = stok && stok.saldo !== null && Number(stok.saldo) > 0 ? Number(stok.saldo) : null;
  }

  const { rencana, peringatan } = hitungRantai(daftar, awal, mulai, nomorDisimpan);
  if (peringatan.length) console.warn("[rekonRantai]", barcode, peringatan.join(" | "));

  for (const p of rencana) {
    if (p.nomor !== nomorDisimpan) await catatRiwayat(conn, p.nomor, userAction);

    await conn.query(
      `UPDATE tlhk_mesin_dtl
       SET ld_ambilbahan = ROUND(ld_ambilbahan + ?, 2), ld_sisameter = ROUND(ld_sisameter + ?, 2)
       WHERE ld_lnomor = ?`,
      [p.delta, p.delta, p.nomor],
    );

    if (p.status !== "POSTED") continue;

    // Stok: baris keluar = ambil bahan, baris masuk = sisa roll (barcode sama, bukan afal).
    await conn.query(
      `UPDATE tmasterstok_mmt SET mst_panjang = ?
       WHERE mst_noreferensi = ? AND mst_barcode = ? AND mst_stok_out = 1`,
      [p.ambilBaru, p.nomor, barcode],
    );
    const [masuk] = await conn.query(
      `SELECT id FROM tmasterstok_mmt
       WHERE mst_noreferensi = ? AND mst_barcode = ? AND mst_stok_in = 1`,
      [p.nomor, barcode],
    );

    if (p.sisaBaru > 0.005) {
      if (masuk.length > 0) {
        await conn.query(
          `UPDATE tmasterstok_mmt SET mst_panjang = ?, mst_kategori = IF(? >= 3 AND mst_lebar >= 0.5, 'RETUR', 'SCRAP')
           WHERE id = ?`,
          [p.sisaBaru, p.sisaBaru, masuk[0].id],
        );
      } else {
        await conn.query(
          `INSERT INTO tmasterstok_mmt
             (mst_brg_kode, mst_gdg_kode, mst_barcode, mst_stok_in, mst_stok_out, mst_panjang,
              mst_lebar, mst_spk_nomor, mst_noreferensi, mst_satuan_harga, mst_hargabeli,
              mst_tanggal, mst_kategori)
           SELECT mst_brg_kode, mst_gdg_kode, mst_barcode, 1, 0, ?,
                  mst_lebar, mst_spk_nomor, mst_noreferensi, mst_satuan_harga, mst_hargabeli,
                  mst_tanggal, IF(? >= 3 AND mst_lebar >= 0.5, 'RETUR', 'SCRAP')
           FROM tmasterstok_mmt
           WHERE mst_noreferensi = ? AND mst_barcode = ? AND mst_stok_out = 1
           LIMIT 1`,
          [p.sisaBaru, p.sisaBaru, p.nomor, barcode],
        );
      }
    } else if (masuk.length > 0) {
      await conn.query(`DELETE FROM tmasterstok_mmt WHERE id IN (?)`, [
        masuk.map((m) => m.id),
      ]);
    }
  }

  return { diubah: rencana.length, peringatan };
};

module.exports = { hitungRantai, rekonRantai };

// Self-check: node src/services/mmt/lhk/lhkRantai.js
if (require.main === module) {
  const assert = require("assert");
  const ringkas = (r) => r.rencana.map((x) => [x.nomor, x.ambilBaru, x.sisaBaru]);

  // Kasus asli: 0200 di-POST lebih dulu (ambil 70, sisa 40.4), 0195 menyusul (ambil 40.4, sisa 16.08).
  // Urut create: 0195, 0200. Saldo awal roll 70.
  const kasusAsli = [
    { nomor: "0195", status: "POSTED", ambil: 40.4, sisaAkhir: 16.08 },
    { nomor: "0200", status: "POSTED", ambil: 70, sisaAkhir: 40.4 },
  ];
  assert.deepStrictEqual(ringkas(hitungRantai(kasusAsli, 70, 0, "0195")), [
    ["0195", 70, 45.68],
    ["0200", 45.68, 16.08],
  ]);

  // Mulai dari LHK kedua: LHK pertama tidak disentuh, sisanya (45.68) jadi ambil bahan LHK kedua.
  assert.deepStrictEqual(
    ringkas(
      hitungRantai(
        [
          { nomor: "A", status: "POSTED", ambil: 70, sisaAkhir: 45.68 },
          { nomor: "B", status: "POSTED", ambil: 70, sisaAkhir: 40.4 },
        ],
        null,
        1,
        "B",
      ),
    ),
    [["B", 45.68, 16.08]],
  );

  // Sudah konsisten: tidak ada perubahan (idempoten).
  assert.deepStrictEqual(
    hitungRantai(
      [
        { nomor: "0195", status: "POSTED", ambil: 70, sisaAkhir: 45.68 },
        { nomor: "0200", status: "POSTED", ambil: 45.68, sisaAkhir: 16.08 },
      ],
      70,
    ),
    { rencana: [], peringatan: [] },
  );

  // Draft ikut digeser, tanpa saldo awal LHK pertama dipakai apa adanya.
  assert.deepStrictEqual(
    ringkas(
      hitungRantai(
        [
          { nomor: "A", status: "POSTED", ambil: 50, sisaAkhir: 30 },
          { nomor: "B", status: "DRAFT", ambil: 50, sisaAkhir: 40 },
        ],
        null,
      ),
    ),
    [["B", 30, 20]],
  );

  // Sisa negatif pada LHK yang disimpan ditolak.
  const negatif = [
    { nomor: "A", status: "POSTED", ambil: 20, sisaAkhir: 5 },
    { nomor: "B", status: "POSTED", ambil: 20, sisaAkhir: 0 },
  ];
  assert.throws(() => hitungRantai(negatif, null, 0, "B"), /menjadi -15/);

  // Sisa negatif pada LHK lain: tidak melempar, rantai berhenti dengan peringatan.
  const lain = hitungRantai(negatif, null, 0, "A");
  assert.deepStrictEqual(lain.rencana, []);
  assert.strictEqual(lain.peringatan.length, 1);

  // Sisa LHK sebelumnya negatif (data lama rusak): berhenti dengan peringatan, tidak melempar.
  const rusak = hitungRantai(
    [
      { nomor: "A", status: "POSTED", ambil: 16.08, sisaAkhir: -14.82 },
      { nomor: "B", status: "POSTED", ambil: 10, sisaAkhir: 2 },
    ],
    null,
    1,
    "B",
  );
  assert.deepStrictEqual(rusak.rencana, []);
  assert.strictEqual(rusak.peringatan.length, 1);

  console.log("lhkRantai OK");
}
