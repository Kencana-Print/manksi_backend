const db = require("../../config/database");

// Form Cetak Barcode Bahan (cetak ulang barcode bahan; ref Delphi
// ufrmBcdBahan). Tabel: tbahan_bcd_hdr / tbahan_bcd_dtl.
// Sumber barcode: tbahan_barcode_dtl (hasil Pembuatan Barcode Bahan).
// Dokumen ini hanya mencatat barcode mana yang dicetak ulang dan berapa
// lembar stikernya (bcd_jumlah), tidak menyentuh stok.

const KUNCI_CETAK_BARCODE = "cetak_barcode_bahan";

const hariIniLokal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const tanggalValid = (t) =>
  /^\d{4}-\d{2}-\d{2}$/.test(String(t || "")) &&
  !isNaN(new Date(`${t}T00:00:00`).getTime());

const cabangTerbatas = (userCabang) => !!userCabang && userCabang !== "HO-";

// ─────────────────────────────────────────────────────────
// DEFAULT FORM (mode Baru) — replikasi refreshdata + FormCreate:
// cabang dikunci ke cabang user bila user punya cabang.
// ─────────────────────────────────────────────────────────
const getDefaultForm = async (userCabang) => ({
  tanggal: hariIniLokal(),
  cabang: cabangTerbatas(userCabang) ? userCabang : "",
  cabangLocked: cabangTerbatas(userCabang),
});

// ─────────────────────────────────────────────────────────
// NOMOR — replikasi getmaxnomor: BCD.yymm + 5 digit urut (tanpa
// titik setelah yymm), mis. BCD.261200001.
// ─────────────────────────────────────────────────────────
const generateNomor = async (conn, tanggal) => {
  const prefix = `BCD.${tanggal.slice(2, 4)}${tanggal.slice(5, 7)}`;
  const [[row]] = await conn.query(
    `SELECT IFNULL(MAX(RIGHT(bch_nomor, 5)), 0) AS maxNum
       FROM tbahan_bcd_hdr WHERE LEFT(bch_nomor, 8) = ?`,
    [prefix],
  );
  return `${prefix}${String(Number(row.maxNum) + 1).padStart(5, "0")}`;
};

// ─────────────────────────────────────────────────────────
// Stok berjalan per barcode (replikasi subquery tmasterstok_barcode).
// Satu query untuk banyak barcode, bukan subquery per baris.
// ─────────────────────────────────────────────────────────
const ambilStok = async (conn, daftarBarcode) => {
  const peta = new Map();
  if (daftarBarcode.length === 0) return peta;
  const [rows] = await conn.query(
    `SELECT m.mst_brg_kode AS barcode,
            SUM(m.mst_stok_in - m.mst_stok_out) AS stok
       FROM tmasterstok_barcode m
      WHERE m.mst_aktif = 'Y' AND m.mst_brg_kode IN (?)
      GROUP BY m.mst_brg_kode`,
    [daftarBarcode],
  );
  for (const r of rows) peta.set(r.barcode, Number(r.stok) || 0);
  return peta;
};

// Bentuk baris yang dipakai grid dan cetak stiker. PO/supplier/tgl datang
// mengikuti aturan stiker Pembuatan Barcode Bahan (getSingleBarcodeCetak):
// dokumen opname memakai PO manual + supplier + tgl kedatangan, selain itu
// PO dari BPB.
const bentukBaris = (r, stokMap, jumlah) => {
  const opname = r.opname === "Y";
  return {
    kode: r.kode,
    kodex: r.kode,
    barcode: r.barcode,
    nama: r.nama || "",
    satuan: r.satuan || "",
    jumlah,
    jmlTerima: Number(r.jmlTerima) || 0,
    stok: stokMap.get(r.barcode) || 0,
    barNomor: r.barNomor || "",
    bpb: r.bpb || "",
    po: opname ? r.poManual || "" : r.poBpb || "",
    supKode: opname ? r.supKode || "" : "",
    tanggal: opname ? r.tglDatang || "" : r.tanggalBarcode || "",
  };
};

const KOLOM_SUMBER = `
  d.bard_kode AS kode, d.bard_barcode AS barcode,
  b.bhn_name AS nama, b.bhn_satuan AS satuan, d.bard_jumlah AS jmlTerima,
  h.bar_nomor AS barNomor, IFNULL(h.bar_bpb, '') AS bpb,
  h.bar_opname AS opname, IFNULL(h.bar_po_manual, '') AS poManual,
  IFNULL(p.bpb_po_nomor, '') AS poBpb, IFNULL(h.bar_sup_kode, '') AS supKode,
  DATE_FORMAT(h.bar_tgl_datang, '%Y-%m-%d') AS tglDatang,
  DATE_FORMAT(h.bar_tanggal, '%Y-%m-%d') AS tanggalBarcode`;

const JOIN_SUMBER = `
  JOIN tbahan_barcode_hdr h ON h.bar_nomor = d.bard_nomor
  LEFT JOIN tbahan b ON b.bhn_kode = d.bard_kode
  LEFT JOIN tbpb_hdr p ON p.bpb_nomor = h.bar_bpb`;

// ─────────────────────────────────────────────────────────
// LOOKUP NO. PEMBUATAN BARCODE (F1 di edtNoBar)
// ─────────────────────────────────────────────────────────
const lookupPembuatan = async (query) => {
  const q = String(query.q || "").trim();
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
  const params = [];
  let sql = `
    SELECT c.bar_nomor AS nomor,
           DATE_FORMAT(c.bar_tanggal, '%Y-%m-%d') AS tanggal,
           IFNULL(c.bar_bpb, '') AS bpb,
           DATE_FORMAT(h.bpb_tanggal, '%Y-%m-%d') AS tglBpb,
           IFNULL(NULLIF(s.sup_nama, ''), IFNULL(s2.sup_nama, '')) AS supplier
      FROM tbahan_barcode_hdr c
      LEFT JOIN tbpb_hdr h ON h.bpb_nomor = c.bar_bpb
      LEFT JOIN tsupplier s ON s.sup_kode = h.bpb_sup_kode
      LEFT JOIN tsupplier s2 ON s2.sup_kode = c.bar_sup_kode`;
  if (q) {
    sql += ` WHERE (c.bar_nomor LIKE ? OR c.bar_bpb LIKE ?
                    OR s.sup_nama LIKE ? OR s2.sup_nama LIKE ?)`;
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  sql += ` ORDER BY c.date_create DESC LIMIT ?`;
  params.push(limit);
  const [rows] = await db.query(sql, params);
  return rows;
};

// ─────────────────────────────────────────────────────────
// SUMBER DARI NO. PEMBUATAN BARCODE — replikasi edtNoBarExit.
// Kalau nomor ini sudah punya dokumen cetak, balikkan existingNomor
// (form pindah ke mode Ubah). Kalau belum, semua barcode dokumen
// pembuatan jadi baris dengan jumlah stiker 1.
// ─────────────────────────────────────────────────────────
const getSumberPembuatan = async (barNomor) => {
  const nomorSumber = String(barNomor || "").trim();
  if (!nomorSumber) throw new Error("No. Pembuatan Barcode wajib diisi.");

  const [[ada]] = await db.query(
    `SELECT bch_nomor FROM tbahan_bcd_hdr WHERE bch_bar_nomor = ? LIMIT 1`,
    [nomorSumber],
  );
  if (ada) return { existingNomor: ada.bch_nomor };

  const [[hdr]] = await db.query(
    `SELECT bar_nomor, DATE_FORMAT(bar_tanggal, '%Y-%m-%d') AS tanggal
       FROM tbahan_barcode_hdr WHERE bar_nomor = ?`,
    [nomorSumber],
  );
  if (!hdr) throw new Error("No. Pembuatan Barcode tsb belum ada.");

  const [rows] = await db.query(
    `SELECT ${KOLOM_SUMBER}
       FROM tbahan_barcode_dtl d ${JOIN_SUMBER}
      WHERE d.bard_nomor = ?
      ORDER BY d.bard_barcode`,
    [nomorSumber],
  );
  if (rows.length === 0)
    throw new Error("Dokumen pembuatan barcode tsb belum punya barcode.");

  const stokMap = await ambilStok(
    db,
    rows.map((r) => r.barcode),
  );
  return {
    barNomor: hdr.bar_nomor,
    tanggalBarcode: hdr.tanggal,
    rows: rows.map((r) => bentukBaris(r, stokMap, 1)),
  };
};

// ─────────────────────────────────────────────────────────
// BARCODE PER KODE BAHAN — replikasi loadbrg (F1 di kolom Kode).
// Validasi kode bahan dulu, lalu daftar barcode miliknya untuk dipilih.
// Berpaging (page/limit, maks 100 per halaman) karena satu bahan bisa
// punya ribuan roll; urut dari barcode terbaru, saring dengan q.
// ─────────────────────────────────────────────────────────
const lookupBarcodeBahan = async (kode, query) => {
  const kodeBahan = String(kode || "").trim();
  const [[bhn]] = await db.query(
    `SELECT bhn_kode FROM tbahan WHERE bhn_aktif = 0 AND bhn_kode = ?`,
    [kodeBahan],
  );
  if (!bhn) throw new Error("Kode bahan tsb belum ada.");

  const q = String(query.q || "").trim();
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
  const page = Math.max(Number(query.page) || 1, 1);

  let where = `WHERE d.bard_kode = ?`;
  const params = [kodeBahan];
  if (q) {
    where += ` AND d.bard_barcode LIKE ?`;
    params.push(`%${q}%`);
  }

  const [[tot]] = await db.query(
    `SELECT COUNT(*) AS total
       FROM tbahan_barcode_dtl d
       JOIN tbahan_barcode_hdr h ON h.bar_nomor = d.bard_nomor
     ${where}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT ${KOLOM_SUMBER}
       FROM tbahan_barcode_dtl d ${JOIN_SUMBER}
     ${where}
      ORDER BY d.bard_barcode DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit],
  );
  const stokMap = await ambilStok(
    db,
    rows.map((r) => r.barcode),
  );
  return {
    items: rows.map((r) => bentukBaris(r, stokMap, 0)),
    total: Number(tot.total) || 0,
  };
};

// ─────────────────────────────────────────────────────────
// GET FORM DATA (mode Ubah) — replikasi loaddataall.
// ⚠️ Delphi hanya memuat BARIS PERTAMA (tidak ada while loop), lalu
// simpan menghapus detail dan mengisi ulang dari grid, jadi baris lain
// hilang. Di sini semua baris dimuat.
// ─────────────────────────────────────────────────────────
const getFormData = async (nomor) => {
  const [[header]] = await db.query(
    `SELECT h.bch_nomor AS nomor,
            DATE_FORMAT(h.bch_tanggal, '%Y-%m-%d') AS tanggal,
            h.bch_cab AS cabang, IFNULL(h.bch_bar_nomor, '') AS barNomor,
            DATE_FORMAT(j.bar_tanggal, '%Y-%m-%d') AS tanggalBarcode
       FROM tbahan_bcd_hdr h
       LEFT JOIN tbahan_barcode_hdr j ON j.bar_nomor = h.bch_bar_nomor
      WHERE h.bch_nomor = ?`,
    [nomor],
  );
  if (!header) throw new Error("Nomor tersebut belum ada.");

  const [rows] = await db.query(
    `SELECT x.bcd_jumlah AS jumlahCetak, x.bcd_kode AS kodeCetak,
            x.bcd_barcode AS barcodeCetak,
            ${KOLOM_SUMBER}
       FROM tbahan_bcd_dtl x
       LEFT JOIN tbahan_barcode_dtl d ON d.bard_barcode = x.bcd_barcode
       LEFT JOIN tbahan_barcode_hdr h ON h.bar_nomor = d.bard_nomor
       LEFT JOIN tbahan b ON b.bhn_kode = x.bcd_kode
       LEFT JOIN tbpb_hdr p ON p.bpb_nomor = h.bar_bpb
      WHERE x.bcd_nomor = ?
      ORDER BY x.bcd_nourut`,
    [nomor],
  );

  const stokMap = await ambilStok(
    db,
    rows.map((r) => r.barcodeCetak),
  );
  return {
    header,
    rows: rows.map((r) =>
      bentukBaris(
        { ...r, kode: r.kodeCetak, barcode: r.barcodeCetak },
        stokMap,
        Number(r.jumlahCetak) || 0,
      ),
    ),
  };
};

// ─────────────────────────────────────────────────────────
// Validasi + normalisasi baris. Kode bahan diambil dari DB (tbahan_barcode_dtl),
// bukan dari kiriman klien.
// ─────────────────────────────────────────────────────────
const siapkanBaris = async (conn, rowsInput) => {
  const dipakai = (rowsInput || []).filter((r) => Number(r.jumlah) > 0);
  if (dipakai.length === 0)
    throw new Error("Isi Jumlah untuk mencetak barcode.");

  const daftar = [];
  const lihat = new Set();
  for (const r of dipakai) {
    const barcode = String(r.barcode || "").trim();
    if (!barcode) throw new Error("Barcode kosong.");
    if (!Number.isInteger(Number(r.jumlah)))
      throw new Error(`Jumlah stiker barcode ${barcode} harus bilangan bulat.`);
    if (lihat.has(barcode))
      throw new Error(`Barcode ${barcode} diinput lebih dari sekali.`);
    lihat.add(barcode);
    daftar.push({ barcode, jumlah: Number(r.jumlah) });
  }

  const [ada] = await conn.query(
    `SELECT bard_barcode, bard_kode FROM tbahan_barcode_dtl
      WHERE bard_barcode IN (?)`,
    [daftar.map((r) => r.barcode)],
  );
  const kodeBarcode = new Map(ada.map((r) => [r.bard_barcode, r.bard_kode]));
  for (const r of daftar) {
    if (!kodeBarcode.has(r.barcode))
      throw new Error(
        `Barcode ${r.barcode} tidak ditemukan di data pembuatan barcode.`,
      );
    r.kode = kodeBarcode.get(r.barcode);
  }
  return daftar;
};

const isiDetail = async (conn, nomor, daftar) => {
  let i = 1;
  for (const r of daftar) {
    await conn.query(
      `INSERT INTO tbahan_bcd_dtl
        (bcd_nomor, bcd_kode, bcd_barcode, bcd_jumlah, bcd_nourut)
       VALUES (?, ?, ?, ?, ?)`,
      [nomor, r.kode, r.barcode, r.jumlah, i],
    );
    i++;
  }
};

// ─────────────────────────────────────────────────────────
// CREATE — replikasi simpandata cabang INSERT. Nomor dokumen diambil
// dari MAX+1, jadi simpan diserialisasi dengan kunci agar tidak
// bertabrakan dengan simpan lain.
// ─────────────────────────────────────────────────────────
const create = async (payload, userKode, userCabang) => {
  const kunci = await db.getConnection();
  try {
    const [[l]] = await kunci.query(`SELECT GET_LOCK(?, 15) AS ok`, [
      KUNCI_CETAK_BARCODE,
    ]);
    if (Number(l.ok) !== 1)
      throw new Error(
        "Sedang ada proses simpan cetak barcode lain. Coba simpan lagi sebentar lagi.",
      );
    return await createTanpaKunci(payload, userKode, userCabang);
  } finally {
    await kunci
      .query(`DO RELEASE_LOCK(?)`, [KUNCI_CETAK_BARCODE])
      .catch(() => {});
    kunci.release();
  }
};

const createTanpaKunci = async (payload, userKode, userCabang) => {
  const tanggal = String(payload.tanggal || "").trim();
  if (!tanggalValid(tanggal)) throw new Error("Tanggal tidak valid.");

  // Cabang user terkunci seperti cbcab di Delphi; HO/kosong memilih sendiri.
  const cabang = cabangTerbatas(userCabang)
    ? userCabang
    : String(payload.cabang || "").trim();
  if (!cabang) throw new Error("Cabang wajib dipilih.");

  const barNomor = String(payload.barNomor || "").trim();

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    if (barNomor) {
      const [[src]] = await conn.query(
        `SELECT bar_nomor FROM tbahan_barcode_hdr WHERE bar_nomor = ?`,
        [barNomor],
      );
      if (!src) throw new Error("No. Pembuatan Barcode tsb belum ada.");
      const [[sudah]] = await conn.query(
        `SELECT bch_nomor FROM tbahan_bcd_hdr WHERE bch_bar_nomor = ? LIMIT 1`,
        [barNomor],
      );
      if (sudah)
        throw new Error(
          `No. Pembuatan Barcode ini sudah punya dokumen cetak ${sudah.bch_nomor}. Gunakan mode Ubah.`,
        );
    }

    const daftar = await siapkanBaris(conn, payload.rows);
    const nomor = await generateNomor(conn, tanggal);

    await conn.query(
      `INSERT INTO tbahan_bcd_hdr
        (bch_nomor, bch_tanggal, bch_bar_nomor, bch_cab, user_create, date_create)
       VALUES (?, ?, ?, ?, ?, NOW())`,
      [nomor, tanggal, barNomor, cabang, userKode],
    );
    await isiDetail(conn, nomor, daftar);

    await conn.commit();
    return { nomor };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// ─────────────────────────────────────────────────────────
// UPDATE — replikasi simpandata cabang UPDATE: hanya tanggal header
// yang berubah (No. Pembuatan dan cabang terkunci), detail diganti.
// ─────────────────────────────────────────────────────────
const update = async (nomor, payload, userKode) => {
  const tanggal = String(payload.tanggal || "").trim();
  if (!tanggalValid(tanggal)) throw new Error("Tanggal tidak valid.");

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[lama]] = await conn.query(
      `SELECT bch_nomor FROM tbahan_bcd_hdr WHERE bch_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!lama) throw new Error("Data tidak ditemukan.");

    const daftar = await siapkanBaris(conn, payload.rows);

    await conn.query(
      `UPDATE tbahan_bcd_hdr
          SET bch_tanggal = ?, user_modified = ?, date_modified = NOW()
        WHERE bch_nomor = ?`,
      [tanggal, userKode, nomor],
    );
    await conn.query(`DELETE FROM tbahan_bcd_dtl WHERE bcd_nomor = ?`, [nomor]);
    await isiDetail(conn, nomor, daftar);

    await conn.commit();
    return { nomor };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

module.exports = {
  getDefaultForm,
  lookupPembuatan,
  getSumberPembuatan,
  lookupBarcodeBahan,
  getFormData,
  create,
  update,
};
