const db = require("../../config/database");
const { kategoriDari, urutanKategori } = require("./rekapKategori");
const {
  petaRekeningSupplier,
  petaRekeningVoucher,
  infoRekening,
  ambilPettyCashBanyak,
  pckDiPjt,
  TIPE_PCK,
} = require("./rekapPembayaranFormService");

const buildWhere = (startDate, endDate) => {
  const where = [];
  const params = [];
  if (startDate) {
    where.push("h.rkb_tanggal >= ?");
    params.push(startDate);
  }
  if (endDate) {
    where.push("h.rkb_tanggal <= ?");
    params.push(endDate);
  }
  return {
    sql: where.length ? `WHERE ${where.join(" AND ")}` : "",
    params,
  };
};

// Status tampil untuk browse (turunan, tidak disimpan):
// BATAL | AKTIF (belum ada yang diajukan) | SEBAGIAN | DIAJUKAN (semua baris).
// Baris dianggap terpakai bila: voucher-nya sudah ada di bayar_debet_detail
// (PJT, atau realisasi voucher bila vou_link kosong, sama seperti kolom
// Status Bayar di detail), atau petty cash-nya sudah jadi ptd_trs di PJT.
// Baris tagihan yang belum jadi voucher dihitung belum terpakai.
const tambahStatusTampil = async (rows) => {
  const aktif = rows.filter((r) => r.status === "AKTIF").map((r) => r.nomor);
  if (!aktif.length) {
    return rows.map((r) => ({ ...r, statusTampil: r.status }));
  }

  const [dtl] = await db.query(
    `SELECT rkbd_nomor AS nomor, rkbd_tipe AS tipe, rkbd_nota AS nota,
            IFNULL(rkbd_vou_nomor, '') AS vou
     FROM trekap_bayar_dtl
     WHERE rkbd_nomor IN (?)`,
    [aktif],
  );

  const daftarVou = [...new Set(dtl.map((d) => d.vou).filter(Boolean))];
  const daftarPck = [
    ...new Set(dtl.filter((d) => d.tipe === TIPE_PCK).map((d) => d.nota)),
  ];
  const [bayar] = daftarVou.length
    ? await db.query(
        `SELECT DISTINCT vou_nomor FROM bayar_debet_detail
         WHERE vou_nomor IN (?)`,
        [daftarVou],
      )
    : [[]];
  const vouTerpakai = new Set(bayar.map((b) => b.vou_nomor));
  const pckTerpakai = daftarPck.length ? await pckDiPjt(daftarPck) : new Map();

  const hitung = new Map();
  for (const d of dtl) {
    const h = hitung.get(d.nomor) || { total: 0, pakai: 0 };
    h.total += 1;
    const pakai =
      d.tipe === TIPE_PCK
        ? pckTerpakai.has(d.nota)
        : d.vou !== "" && vouTerpakai.has(d.vou);
    if (pakai) h.pakai += 1;
    hitung.set(d.nomor, h);
  }

  return rows.map((r) => {
    if (r.status !== "AKTIF") return { ...r, statusTampil: r.status };
    const h = hitung.get(r.nomor);
    const statusTampil =
      !h || h.pakai === 0
        ? "AKTIF"
        : h.pakai === h.total
          ? "DIAJUKAN"
          : "SEBAGIAN";
    return { ...r, statusTampil };
  });
};

const getBrowse = async (startDate, endDate) => {
  const { sql, params } = buildWhere(startDate, endDate);
  const [rows] = await db.query(
    `SELECT h.rkb_nomor AS nomor,
            DATE_FORMAT(h.rkb_tanggal, '%Y-%m-%d') AS tanggal,
            IFNULL(d.sup, 0) AS jumlahSupplier,
            IFNULL(d.jml, 0) AS jumlahTransaksi,
            IFNULL(d.total, 0) AS totalNominal,
            h.rkb_status AS status,
            h.rkb_keterangan AS keterangan,
            h.rkb_alasan_batal AS alasanBatal,
            h.user_create AS userCreate
     FROM trekap_bayar_hdr h
     LEFT JOIN (
       SELECT rkbd_nomor,
              SUM(rkbd_nominal) AS total,
              COUNT(*) AS jml,
              COUNT(DISTINCT NULLIF(rkbd_sup_kode, '')) AS sup
       FROM trekap_bayar_dtl
       GROUP BY rkbd_nomor
     ) d ON d.rkbd_nomor = h.rkb_nomor
     ${sql}
     ORDER BY h.rkb_tanggal DESC, h.rkb_nomor DESC`,
    params,
  );
  return tambahStatusTampil(rows);
};

const getBrowseDetail = async (startDate, endDate, user) => {
  const { sql, params } = buildWhere(startDate, endDate);
  const [rows] = await db.query(
    `SELECT h.rkb_nomor AS nomor,
            DATE_FORMAT(h.rkb_tanggal, '%Y-%m-%d') AS tanggal,
            h.rkb_status AS status,
            d.rkbd_nourut AS noUrut,
            d.rkbd_sup_kode AS kodeSupplier,
            IFNULL(s.sup_nama, '') AS namaSupplier,
            d.rkbd_bulan_tagihan AS bulanTagihan,
            d.rkbd_tipe AS tipe,
            d.rkbd_nota AS nota,
            DATE_FORMAT(d.rkbd_tgl_nota, '%Y-%m-%d') AS tglNota,
            d.rkbd_nilai_nota AS nilaiNota,
            d.rkbd_nominal AS nominal,
            DATE_FORMAT(d.rkbd_tgl_rencana, '%Y-%m-%d') AS tglRencana,
            d.rkbd_faktur_pajak AS fakturPajak,
            d.rkbd_invoice AS invoice,
            d.rkbd_keterangan AS keterangan,
            IFNULL(d.rkbd_vou_nomor, '') AS vouNomor
     FROM trekap_bayar_hdr h
     INNER JOIN trekap_bayar_dtl d ON d.rkbd_nomor = h.rkb_nomor
     LEFT JOIN tsupplier s ON s.sup_kode = d.rkbd_sup_kode
     ${sql}
     ORDER BY h.rkb_tanggal DESC, h.rkb_nomor DESC, d.rkbd_nourut`,
    params,
  );
  // Status bayar per voucher: nomor PJT, atau "-" bila dibayar lewat realisasi
  // voucher (bayar_debet_detail tanpa vou_link)
  const vouRows = [...new Set(rows.map((r) => r.vouNomor).filter(Boolean))];
  const petaPjt = new Map();
  if (vouRows.length) {
    const [pj] = await db.query(
      `SELECT vou_nomor, vou_link FROM bayar_debet_detail
       WHERE vou_nomor IN (?)`,
      [vouRows],
    );
    for (const p of pj) petaPjt.set(p.vou_nomor, p.vou_link || "-");
  }
  // Baris petty cash (PCK) tidak punya supplier: tampilkan nama store, dan
  // status PJT dibaca dari ptd_trs
  const pckNota = [
    ...new Set(rows.filter((r) => r.tipe === TIPE_PCK).map((r) => r.nota)),
  ];
  const [petaVouRek, petaPck, petaPckPjt] = await Promise.all([
    petaRekeningVoucher(vouRows, user),
    ambilPettyCashBanyak(pckNota),
    pckDiPjt(pckNota),
  ]);
  const petaRek = await petaRekeningSupplier(
    rows
      .filter((r) => {
        const vk = String(r.vouNomor || "")
          .trim()
          .toUpperCase();
        return !(vk && petaVouRek.has(vk));
      })
      .map((r) => r.kodeSupplier),
    user,
  );
  return rows.map((r) => {
    const vk = String(r.vouNomor || "")
      .trim()
      .toUpperCase();
    const rek =
      vk && petaVouRek.has(vk)
        ? petaVouRek.get(vk)
        : infoRekening(petaRek, r.kodeSupplier);
    const pck =
      r.tipe === TIPE_PCK ? petaPck.get(String(r.nota).toUpperCase()) : null;
    return {
      ...r,
      namaSupplier: pck ? pck.namaStore || pck.store : r.namaSupplier,
      ...rek,
      kategori: kategoriDari(r.tipe),
      kategoriUrut: urutanKategori(r.tipe),
      pjtNomor: r.vouNomor
        ? petaPjt.get(r.vouNomor) || ""
        : pck
          ? petaPckPjt.get(r.nota) || ""
          : "",
    };
  });
};

// Rekap tidak boleh dibatalkan/dihapus bila ada baris transaksi yang sudah
// jadi voucher, atau baris voucher (VOU) yang sudah masuk pembayaran. Baris
// VOU yang belum dipakai tidak menghalangi.
const assertRekapBebas = async (conn, nomor) => {
  const [[pakai]] = await conn.query(
    `SELECT COUNT(*) AS n FROM trekap_bayar_dtl
     WHERE rkbd_nomor = ? AND rkbd_vou_nomor <> '' AND rkbd_tipe <> 'VOU'`,
    [nomor],
  );
  if (Number(pakai.n) > 0) {
    throw new Error(
      "Rekap ini sudah dipakai di Voucher Pembayaran. Hapus voucher terkait dahulu.",
    );
  }
  const [vou] = await conn.query(
    `SELECT rkbd_vou_nomor AS vou FROM trekap_bayar_dtl
     WHERE rkbd_nomor = ? AND rkbd_tipe = 'VOU'`,
    [nomor],
  );
  if (!vou.length) return;
  const [bayar] = await conn.query(
    `SELECT vou_nomor, vou_link FROM bayar_debet_detail
     WHERE vou_nomor IN (?) LIMIT 1`,
    [vou.map((r) => r.vou)],
  );
  if (bayar.length) {
    throw new Error(
      `Voucher ${bayar[0].vou_nomor} di rekap ini sudah dibayar/diajukan${bayar[0].vou_link ? ` (${bayar[0].vou_link})` : ""}. Rekap tidak bisa dibatalkan atau dihapus.`,
    );
  }
};

const batalData = async (nomor, alasan, userKode) => {
  const alasanBersih = String(alasan || "").trim();
  if (!alasanBersih) {
    throw new Error("Alasan batal wajib diisi.");
  }
  const [[hdr]] = await db.query(
    `SELECT rkb_status FROM trekap_bayar_hdr WHERE rkb_nomor = ?`,
    [nomor],
  );
  if (!hdr) {
    throw new Error("Rekap pembayaran tidak ditemukan.");
  }
  if (hdr.rkb_status !== "AKTIF") {
    throw new Error("Rekap pembayaran sudah dibatalkan.");
  }
  await assertRekapBebas(db, nomor);
  const [result] = await db.query(
    `UPDATE trekap_bayar_hdr
     SET rkb_status = 'BATAL',
         rkb_alasan_batal = ?,
         user_modified = ?,
         date_modified = NOW()
     WHERE rkb_nomor = ? AND rkb_status = 'AKTIF'`,
    [alasanBersih.slice(0, 200), userKode, nomor],
  );
  if (result.affectedRows === 0) {
    throw new Error("Rekap pembayaran gagal dibatalkan, silakan muat ulang.");
  }
};

const deleteData = async (nomor) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[hdr]] = await conn.query(
      `SELECT rkb_status FROM trekap_bayar_hdr WHERE rkb_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) {
      throw new Error("Rekap pembayaran tidak ditemukan.");
    }
    if (hdr.rkb_status !== "AKTIF") {
      throw new Error("Rekap yang sudah dibatalkan tidak dapat dihapus.");
    }
    await assertRekapBebas(conn, nomor);
    await conn.query(`DELETE FROM trekap_bayar_dtl WHERE rkbd_nomor = ?`, [
      nomor,
    ]);
    await conn.query(`DELETE FROM trekap_bayar_hdr WHERE rkb_nomor = ?`, [
      nomor,
    ]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

module.exports = { getBrowse, getBrowseDetail, batalData, deleteData };
