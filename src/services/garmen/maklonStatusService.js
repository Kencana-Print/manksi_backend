// Hitung ulang status Maklon dari kondisi data aktual (bukan disimpan
// manual di titik aksi) — supaya status selalu konsisten walau ada
// aksi susulan/dibatalkan di titik mana pun. Dipanggil dalam transaksi
// yang sama (pakai conn) setiap kali ada perubahan di: SJ Keluar,
// LHK (tdtf_maklon), SJ Hasil Maklon, atau Terima Hasil Maklon.
const recomputeStatus = async (conn, mklNomor) => {
  const [dtlRows] = await conn.query(
    `SELECT mkld_qty_kirim, mkld_qty_sudah_kirim, mkld_qty_terima, mkld_qty_bs
     FROM tmaklon_dtl WHERE mkld_mkl_nomor = ? COLLATE utf8mb4_general_ci`,
    [mklNomor],
  );
  if (!dtlRows.length) return;

  const totalRows = dtlRows.length;
  const sentFullCount = dtlRows.filter(
    (r) => Number(r.mkld_qty_sudah_kirim) >= Number(r.mkld_qty_kirim),
  ).length;
  const sentAnyCount = dtlRows.filter(
    (r) => Number(r.mkld_qty_sudah_kirim) > 0,
  ).length;
  const receivedFullCount = dtlRows.filter(
    (r) =>
      Number(r.mkld_qty_terima) + Number(r.mkld_qty_bs) >=
      Number(r.mkld_qty_kirim),
  ).length;
  const receivedAnyCount = dtlRows.filter(
    (r) => Number(r.mkld_qty_terima) + Number(r.mkld_qty_bs) > 0,
  ).length;

  // "DTF selesai" = bahan polos yang sudah punya minimal 1 item hasil.
  // COUNT DISTINCT kode_polos tidak terpengaruh walau satu LHK punya banyak hasil.
  const [[dtfRow]] = await conn.query(
    `SELECT COUNT(DISTINCT dm.kode_polos) AS cnt
     FROM tdtf_maklon dm
     INNER JOIN tdtf_maklon_hasil dh ON dh.dmh_dtf_maklon_id = dm.id
     WHERE dm.mkl_nomor = ? COLLATE utf8mb4_general_ci
       AND dh.dmh_kode_hasil IS NOT NULL AND dh.dmh_kode_hasil <> ''`,
    [mklNomor],
  );
  const dtfDoneCount = Number(dtfRow.cnt);

  // P05 Mesin Cetak MMT hasil
  const [[mesinRow]] = await conn.query(
    `SELECT COUNT(*) AS cnt
     FROM tlhk_mesin_dtl
     WHERE TRIM(ld_spk_nomor) = ? COLLATE utf8mb4_general_ci AND ld_total_qtycetak > 0`,
    [mklNomor],
  );
  const mesinDoneCount = Number(mesinRow?.cnt || 0);

  // P02 Cetak Spanduk hasil
  const [[spandukRow]] = await conn.query(
    `SELECT COUNT(*) AS cnt
     FROM tlhk_cetak_dtl
     WHERE TRIM(lcd_spk_nomor) = ? COLLATE utf8mb4_general_ci AND lcd_qty_cetak > 0`,
    [mklNomor],
  );
  const spandukDoneCount = Number(spandukRow?.cnt || 0);

  const [[sjRow]] = await conn.query(
    `SELECT COUNT(*) AS cnt FROM tsj_maklon_hdr WHERE sjm_mkl_nomor = ? COLLATE utf8mb4_general_ci`,
    [mklNomor],
  );
  const sjExists = Number(sjRow.cnt) > 0;

  let status;
  if (receivedFullCount === totalRows) status = "SELESAI";
  else if (receivedAnyCount > 0) status = "DITERIMA SEBAGIAN";
  else if (sjExists) status = "OTW GUDANG";
  else if (dtfDoneCount >= totalRows || mesinDoneCount > 0 || spandukDoneCount > 0) status = "SELESAI DTF";
  else if (sentFullCount === totalRows) status = "DIKIRIM";
  else if (sentAnyCount > 0) status = "SEBAGIAN DIKIRIM";
  else status = "DRAFT";

  await conn.query(
    `UPDATE tmaklon_hdr SET
       mkl_status = ?,
       mkl_tgl_kirim = IF(mkl_tgl_kirim IS NULL AND ? >= 1, NOW(), mkl_tgl_kirim),
       mkl_tgl_selesai_dtf = IF(mkl_tgl_selesai_dtf IS NULL AND (? >= ? OR ? > 0 OR ? > 0), NOW(), mkl_tgl_selesai_dtf),
       mkl_tgl_otw_gudang = IF(mkl_tgl_otw_gudang IS NULL AND ?, NOW(), mkl_tgl_otw_gudang),
       mkl_tgl_selesai = IF(mkl_tgl_selesai IS NULL AND ? = ?, NOW(), mkl_tgl_selesai)
     WHERE mkl_nomor = ? COLLATE utf8mb4_general_ci`,
    [
      status,
      sentFullCount,
      dtfDoneCount,
      totalRows,
      mesinDoneCount,
      spandukDoneCount,
      sjExists ? 1 : 0,
      receivedFullCount,
      totalRows,
      mklNomor,
    ],
  );

  return status;
};

module.exports = { recomputeStatus };
