const db = require("../../../config/database");

// Tanggal migrasi format SPK — sebelum tanggal ini, SO masih punya
// turunan SPK PPIC lama (via tspk.spk_so_ref). Sesudahnya, skema
// penomoran berubah sehingga kolom SPK tidak lagi relevan/diisi.
const SPK_LEGACY_CUTOFF = "2026-08-06";

// ─────────────────────────────────────────────────────────
// Helper — bangun klausa WHERE + params, sumber SO = UNION
// tsalesorder (baru) + tspk legacy (spk_is_so=1, pre-migrasi).
// Kolom di-alias jadi spk_* seragam, sama pola dengan
// salesOrderService.getBrowseList — supaya SELECT/WHERE di bawah
// tidak perlu tahu asal barisnya dari tabel mana.
// ─────────────────────────────────────────────────────────
const key = (v) =>
  String(v || "")
    .trimEnd()
    .toUpperCase();

const fetchMaster = async (query, canLihatCus) => {
  const today = new Date().toISOString().substring(0, 10);
  const { divisi = "0", status = "0" } = query;
  const pakaiDivisi = divisi && divisi !== "0";

  const filter = [
    query.startDate || today,
    query.endDate || today,
    `${query.customerKode || ""}%`,
    `${query.perushKode || ""}%`,
    `${query.salesKode || ""}%`,
    ...(pakaiDivisi ? [divisi] : []),
  ];
  const where = (p) => `
    ${p}_aktif = 'Y'
    AND ${p}_tanggal >= ? AND ${p}_tanggal <= CONCAT(?, ' 23:59:59')
    AND ${p}_cus_kode LIKE ?
    AND ${p}_perush_kode LIKE ?
    AND ${p}_sal_kode LIKE ?
    ${pakaiDivisi ? `AND ${p}_divisi = ?` : ""}`;

  const [rows] = await db.query(
    `SELECT s.spk_nomor AS Nomor,
            DATE_FORMAT(s.spk_tanggal, '%Y-%m-%d') AS Tanggal,
            v.divisi AS Divisi,
            ${canLihatCus ? "c.cus_nama" : "''"} AS NamaCustomer,
            s.spk_nama AS Nama, s.spk_ukuran AS Ukuran, s.spk_jo_kode AS Jenis,
            s.spk_jumlah AS Jumlah, s.spk_prasj AS Prasj,
            DATE_FORMAT(s.spk_dateline, '%Y-%m-%d') AS Dateline,
            s.spk_nomor_po AS NomorPO
     FROM (
       SELECT spk_nomor, spk_tanggal, spk_divisi, spk_cus_kode, spk_nama,
              spk_ukuran, spk_jo_kode, spk_jumlah, spk_prasj, spk_dateline,
              spk_nomor_po
       FROM tspk
       WHERE (spk_is_so = 1
              OR (spk_is_so = 0 AND (spk_so_ref IS NULL OR spk_so_ref = '')))
         AND ${where("spk")}
       UNION ALL
       SELECT so_nomor, so_tanggal, so_divisi, so_cus_kode, so_nama,
              so_ukuran, so_jo_kode, so_jumlah, 0, so_dateline, so_nomor_po
       FROM tsalesorder
       WHERE ${where("so")}
     ) s
     INNER JOIN tcustomer c ON c.cus_kode = s.spk_cus_kode
     LEFT JOIN tdivisi v ON v.kode = s.spk_divisi
     ORDER BY s.spk_tanggal`,
    [...filter, ...filter],
  );

  const nomorList = rows.map((r) => r.Nomor);
  const { ppicToSo, ppicNomorList } = await getPpicMapForSoList(nomorList);
  const targets = [...new Set([...nomorList, ...ppicNomorList])];

  const indukDari = {};
  const spkBySo = {};
  for (const [ppic, so] of Object.entries(ppicToSo)) {
    indukDari[key(ppic)] = key(so);
    (spkBySo[key(so)] ||= []).push(ppic);
  }

  const kirim = {};
  if (targets.length) {
    const [sj] = await db.query(
      `SELECT d.sjd_spk_nomor AS Nomor, SUM(d.sjd_jumlah) AS total
       FROM tsj_dtl d
       INNER JOIN tsj_hdr h ON h.sj_nomor = d.sjd_sj_nomor
       WHERE h.sj_approve <> 2 AND d.sjd_spk_nomor IN (?)
       GROUP BY d.sjd_spk_nomor`,
      [targets],
    );
    for (const r of sj) {
      const so = indukDari[key(r.Nomor)] || key(r.Nomor);
      kirim[so] = (kirim[so] || 0) + Number(r.total);
    }
  }

  const master = rows
    .map((r) => ({
      ...r,
      Kirim: kirim[key(r.Nomor)] || 0,
      Spk: (spkBySo[key(r.Nomor)] || []).join(", "),
    }))
    .filter((r) => {
      if (status !== "1" && status !== "2") return true;
      if (r.Jumlah === null) return false;
      const kurang = Number(r.Jumlah) > r.Kirim;
      return status === "1" ? kurang : !kurang;
    });

  return { master, ppicToSo, ppicNomorList };
};

// ─────────────────────────────────────────────────────────
// BROWSE — buat tabel di layar (master doang, tanpa detail)
// ─────────────────────────────────────────────────────────
const getBrowseList = async (query, canLihatCus = false) =>
  (await fetchMaster(query, canLihatCus)).master;

// ─────────────────────────────────────────────────────────
// Ambil peta SO Nomor -> SPK PPIC turunan(nya). SJ mereferensikan
// SPK PPIC turunan (sjd_spk_nomor), BUKAN nomor SO langsung — beda
// dari Invoice yang langsung pakai nomor SO (invd_spk_nomor).
// 1 SO idealnya cuma punya 1 turunan, tapi query ini toleran kalau
// suatu saat ada lebih dari 1.
// ─────────────────────────────────────────────────────────
const getPpicMapForSoList = async (soNomorList) => {
  if (!soNomorList.length) return { ppicToSo: {}, ppicNomorList: [] };
  const [rows] = await db.query(
    `SELECT spk_so_ref AS SoNomor, spk_nomor AS PpicNomor
     FROM tspk WHERE spk_so_ref IN (?) AND spk_is_so = 0`,
    [soNomorList],
  );
  const ppicToSo = {};
  const ppicNomorList = [];
  for (const r of rows) {
    ppicToSo[r.PpicNomor] = r.SoNomor;
    ppicNomorList.push(r.PpicNomor);
  }
  return { ppicToSo, ppicNomorList };
};

// ─────────────────────────────────────────────────────────
// EXPORT — master + 2 list detail independen (SJ & Invoice), semua
// sekaligus dalam 1 request biar gak N+1 query per baris SO.
// ─────────────────────────────────────────────────────────
const getExportData = async (query, canLihatCus = false) => {
  const { master, ppicToSo, ppicNomorList } = await fetchMaster(
    query,
    canLihatCus,
  );

  if (master.length === 0) {
    return { master: [], sjDetails: [], invDetails: [] };
  }

  const nomorList = master.map((m) => m.Nomor);
  const targetNomorList = Array.from(new Set([...nomorList, ...ppicNomorList]));

  let sjDetails = [];
  if (targetNomorList.length > 0) {
    const sjSql = `
      SELECT
        d.sjd_spk_nomor AS PpicNomor,
        h.sj_nomor AS NomorSJ,
        DATE_FORMAT(h.sj_tanggal, '%Y-%m-%d') AS TanggalSJ,
        g.gdg_nama AS Gudang,
        d.sjd_ukuran AS Ukuran,
        d.sjd_jumlah AS Jumlah,
        h.sj_alamat_customer AS Alamat,
        h.sj_kota_customer AS Kota
      FROM tsj_hdr h
      INNER JOIN tgudang g ON g.gdg_kode = h.sj_gdg_kode
      INNER JOIN tsj_dtl d ON d.sjd_sj_nomor = h.sj_nomor
      WHERE h.sj_approve <> 2
        AND d.sjd_spk_nomor IN (?)
      ORDER BY d.sjd_spk_nomor, h.sj_tanggal
    `;
    const [rows] = await db.query(sjSql, [targetNomorList]);

    sjDetails = rows.map((r) => ({
      ...r,
      SpkNomor: ppicToSo[r.PpicNomor] || r.PpicNomor,
    }));
  }

  // Invoice tetap langsung — invd_spk_nomor sudah nunjuk ke SO.
  const invSql = `
    SELECT
      d.invd_spk_nomor AS SpkNomor,
      h.inv_nomor AS NomorInv,
      DATE_FORMAT(h.inv_tanggal, '%Y-%m-%d') AS TanggalInv,
      h.inv_keterangan AS Keterangan,
      d.invd_jumlah AS Jumlah,
      d.invd_harga AS Harga
    FROM tinv_hdr h
    INNER JOIN tinv_dtl d ON d.invd_inv_nomor = h.inv_nomor
    WHERE h.inv_status_otomatis = 0
      AND d.invd_spk_nomor IN (?)
    ORDER BY d.invd_spk_nomor
  `;
  const [invDetails] = await db.query(invSql, [nomorList]);

  return { master, sjDetails, invDetails };
};

// ─────────────────────────────────────────────────────────
// DETAIL PER-NOMOR — dipanggil on-demand saat row di-expand.
// Sama logic seperti getExportData, difilter 1 nomor SO doang.
// ─────────────────────────────────────────────────────────
const getDetailByNomor = async (nomor) => {
  const { ppicNomorList } = await getPpicMapForSoList([nomor]);

  // Combined targets: cari yang langsung pakai nomor SO ATAU via PPIC turunan
  const targets = Array.from(new Set([nomor, ...ppicNomorList]));

  const sjSql = `
    SELECT
      h.sj_nomor AS NomorSJ,
      DATE_FORMAT(h.sj_tanggal, '%Y-%m-%d') AS TanggalSJ,
      g.gdg_nama AS Gudang,
      d.sjd_ukuran AS Ukuran,
      d.sjd_jumlah AS Jumlah,
      h.sj_alamat_customer AS Alamat,
      h.sj_kota_customer AS Kota
    FROM tsj_hdr h
    INNER JOIN tgudang g ON g.gdg_kode = h.sj_gdg_kode
    INNER JOIN tsj_dtl d ON d.sjd_sj_nomor = h.sj_nomor
    WHERE h.sj_approve <> 2
      AND d.sjd_spk_nomor IN (?)
    ORDER BY h.sj_tanggal
  `;
  const [sjDetails] = await db.query(sjSql, [targets]);

  const invSql = `
    SELECT
      h.inv_nomor AS NomorInv,
      DATE_FORMAT(h.inv_tanggal, '%Y-%m-%d') AS TanggalInv,
      h.inv_keterangan AS Keterangan,
      d.invd_jumlah AS Jumlah,
      d.invd_harga AS Harga
    FROM tinv_hdr h
    INNER JOIN tinv_dtl d ON d.invd_inv_nomor = h.inv_nomor
    WHERE h.inv_status_otomatis = 0
      AND d.invd_spk_nomor = ?
  `;
  const [invDetails] = await db.query(invSql, [nomor]);

  return { sjDetails, invDetails };
};

module.exports = {
  getBrowseList,
  getExportData,
  getDetailByNomor,
};
