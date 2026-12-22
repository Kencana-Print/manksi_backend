const TAHAP = {
  OPEN: "OPEN",
  SEBAGIAN: "SEBAGIAN", // realisasi sebagian dari stok, tanpa PR
  PR: "PR",
  PC: "PC",
  PO: "PO",
  BPB: "BPB",
  CLOSE: "CLOSE",
  DICLOSE: "DICLOSE",
};

// Satu-satunya tempat aturan tahap. Urutan: CLOSE/DICLOSE (dari min_close) > BPB > PO > PC > PR
// > SEBAGIAN > OPEN. Tahap terjauh yang menang; PO dan PC sejajar (jika keduanya ada, PO).
const hitungTahapMinta = async (conn, mintaNomor) => {
  const [[h]] = await conn.query(
    `SELECT min_close FROM tgarmenminta_hdr WHERE min_nomor = ?`,
    [mintaNomor],
  );
  if (!h) return null;
  const minClose = Number(h.min_close);
  if (minClose === 9) return TAHAP.DICLOSE;
  if (minClose === 1) return TAHAP.CLOSE;

  const [prs] = await conn.query(
    `SELECT mb_nomor FROM tgarmenmintabeli_hdr WHERE mb_minta_nomor = ?`,
    [mintaNomor],
  );
  const mb = prs.map((r) => r.mb_nomor);

  if (mb.length > 0) {
    // lazy require: hindari circular import dengan modul Uang Muka
    const {
      SQL_PUM_PEGANG_ITEM,
    } = require("../pembelian/pengajuanUangMukaService");

    const [[bpb]] = await conn.query(
      `SELECT (
         EXISTS(SELECT 1 FROM tgarmenbpb_hdr WHERE bpb_mb_nomor IN (?))
         OR EXISTS(SELECT 1 FROM tgarmenbpb_hdr
                    WHERE bpb_po_nomor IN (
                      SELECT pod_nomor FROM tgarmenpo_dtl WHERE pod_mb_nomor IN (?)))
       ) AS ada`,
      [mb, mb],
    );
    if (Number(bpb.ada)) return TAHAP.BPB;

    const [[po]] = await conn.query(
      `SELECT EXISTS(SELECT 1 FROM tgarmenpo_dtl WHERE pod_mb_nomor IN (?)) AS ada`,
      [mb],
    );
    if (Number(po.ada)) return TAHAP.PO;

    const [[pc]] = await conn.query(
      `SELECT (
         EXISTS(SELECT 1 FROM tpengajuan_uang_muka_dtl pd
                 JOIN tpengajuan_uang_muka_hdr ph ON ph.pum_nomor = pd.pumd_pum_nomor
                WHERE pd.pumd_sumber = 'PERMINTAAN_PEMBELIAN'
                  AND pd.pumd_nomor_sumber IN (?)
                  AND ${SQL_PUM_PEGANG_ITEM})
         OR EXISTS(SELECT 1 FROM finance.tkasbonitem
                    WHERE bond_ref_tipe = 'PERMINTAAN_PEMBELIAN'
                      AND bond_ref_nomor IN (?))
       ) AS ada`,
      [mb, mb],
    );
    if (Number(pc.ada)) return TAHAP.PC;

    return TAHAP.PR;
  }

  const [[re]] = await conn.query(
    `SELECT EXISTS(SELECT 1 FROM tgarmenrealisasi_hdr WHERE re_minta = ?) AS ada`,
    [mintaNomor],
  );
  return Number(re.ada) ? TAHAP.SEBAGIAN : TAHAP.OPEN;
};

const refreshTahapMinta = async (conn, mintaNomor) => {
  if (!mintaNomor) return null;
  const tahap = await hitungTahapMinta(conn, mintaNomor);
  if (tahap === null) return null;
  await conn.query(
    `UPDATE tgarmenminta_hdr SET min_tahap = ? WHERE min_nomor = ? AND min_tahap <> ?`,
    [tahap, mintaNomor, tahap],
  );
  return tahap;
};

// Dari daftar nomor PR (Permintaan Pembelian) cari Minta-nya, lalu hitung ulang.
const refreshTahapDariPr = async (conn, mbNomorList) => {
  const list = [...new Set((mbNomorList || []).filter(Boolean))];
  if (list.length === 0) return;
  const [rows] = await conn.query(
    `SELECT DISTINCT mb_minta_nomor AS nomor FROM tgarmenmintabeli_hdr
      WHERE mb_nomor IN (?) AND mb_minta_nomor <> ''`,
    [list],
  );
  for (const r of rows) await refreshTahapMinta(conn, r.nomor);
};

// Dari nomor PUM (Pengajuan/Penyerahan/Uang Muka) cari PR yang dipegangnya, lalu hitung ulang tahap Minta.
const refreshTahapDariPum = async (conn, pumNomor) => {
  if (!pumNomor) return;
  const [rows] = await conn.query(
    `SELECT DISTINCT pumd_nomor_sumber AS nomor
       FROM tpengajuan_uang_muka_dtl
      WHERE pumd_pum_nomor = ? AND pumd_sumber = 'PERMINTAAN_PEMBELIAN'`,
    [pumNomor],
  );
  await refreshTahapDariPr(
    conn,
    rows.map((r) => r.nomor),
  );
};

module.exports = {
  TAHAP,
  hitungTahapMinta,
  refreshTahapMinta,
  refreshTahapDariPr,
  refreshTahapDariPum,
};
