// services/gudang/koreksiFgService.js
const db = require("../../config/database");

const JENIS_FILTER = ["SEMUA", "KOLI", "OPNAME"];
const STATUS_FILTER = ["SEMUA", "DRAFT", "DISETUJUI", "BATAL"];

const num = (v) => (v === null || v === undefined ? 0 : Number(v));

// Browse dokumen Koreksi FG (menu 575): satu baris per dokumen KFG.
// Ringkasan dihitung langsung dari detail dan koli, bukan disimpan di header.
const getBrowse = async (
  tglAwal,
  tglAkhir,
  jenis = "SEMUA",
  status = "SEMUA",
) => {
  const params = [tglAwal, tglAkhir];
  let filter = "";

  if (jenis !== "SEMUA") {
    filter += " AND h.kfg_jenis = ?";
    params.push(jenis);
  }
  if (status !== "SEMUA") {
    filter += " AND h.kfg_status = ?";
    params.push(status);
  }

  const [rows] = await db.query(
    `SELECT
        h.kfg_nomor AS Nomor,
        DATE_FORMAT(h.kfg_tanggal, '%Y-%m-%d') AS Tanggal,
        h.kfg_jenis AS Jenis,
        h.kfg_status AS Status,
        h.kfg_keterangan AS Keterangan,
        COALESCE(u.user_nama, h.user_create) AS UserNama,
        COALESCE(us.user_nama, h.user_setuju) AS UserSetuju,
        h.tgl_setuju AS TglSetuju,
        COALESCE(ub.user_nama, h.user_batal) AS UserBatal,
        h.tgl_batal AS TglBatal,
        h.kfg_alasan_batal AS AlasanBatal,
        (SELECT COUNT(*) FROM tkoreksi_fg_koli k
          WHERE k.kfk_kfg_nomor = h.kfg_nomor) AS JumlahKoli,
        (SELECT COUNT(DISTINCT d.kfd_spk_nomor) FROM tkoreksi_fg_dtl d
          WHERE d.kfd_kfg_nomor = h.kfg_nomor) AS JumlahSpk,
        (SELECT COUNT(*) FROM tkoreksi_fg_dtl d
          WHERE d.kfd_kfg_nomor = h.kfg_nomor) AS JumlahBaris,
        (SELECT IFNULL(SUM(CASE WHEN d.kfd_pcs > 0 THEN d.kfd_pcs ELSE 0 END), 0)
           FROM tkoreksi_fg_dtl d
          WHERE d.kfd_kfg_nomor = h.kfg_nomor) AS PcsMasuk,
        (SELECT IFNULL(SUM(CASE WHEN d.kfd_pcs < 0 THEN -d.kfd_pcs ELSE 0 END), 0)
           FROM tkoreksi_fg_dtl d
          WHERE d.kfd_kfg_nomor = h.kfg_nomor) AS PcsKeluar,
        (SELECT IFNULL(SUM(d.kfd_pcs * d.kfd_hpp), 0) FROM tkoreksi_fg_dtl d
          WHERE d.kfd_kfg_nomor = h.kfg_nomor) AS Nilai
     FROM tkoreksi_fg_hdr h
     LEFT JOIN tuser u  ON u.user_kode  = h.user_create
     LEFT JOIN tuser us ON us.user_kode = h.user_setuju
     LEFT JOIN tuser ub ON ub.user_kode = h.user_batal
     WHERE h.kfg_tanggal >= ? AND h.kfg_tanggal <= ?
       ${filter}
     ORDER BY h.kfg_tanggal DESC, h.kfg_nomor DESC`,
    params,
  );

  return rows.map((r) => ({
    ...r,
    JumlahKoli: num(r.JumlahKoli),
    JumlahSpk: num(r.JumlahSpk),
    JumlahBaris: num(r.JumlahBaris),
    PcsMasuk: num(r.PcsMasuk),
    PcsKeluar: num(r.PcsKeluar),
    Nilai: num(r.Nilai),
  }));
};

// Detail satu dokumen: baris SPK + size dan koli yang terkena.
const getDetail = async (nomor) => {
  const [baris] = await db.query(
    `SELECT
        d.kfd_spk_nomor AS SpkNomor,
        d.kfd_size AS Size,
        d.kfd_stok_sebelum AS StokSebelum,
        d.kfd_pcs AS Pcs,
        d.kfd_hpp AS Hpp,
        (d.kfd_pcs * d.kfd_hpp) AS Nilai,
        d.kfd_alasan AS Alasan
     FROM tkoreksi_fg_dtl d
     WHERE d.kfd_kfg_nomor = ?
     ORDER BY d.kfd_spk_nomor, d.kfd_size`,
    [nomor],
  );

  const [koli] = await db.query(
    `SELECT
        k.kfk_koli_id AS KoliId,
        k.kfk_spk_nomor AS SpkNomor,
        k.kfk_status_lama AS StatusLama,
        k.kfk_status_baru AS StatusBaru
     FROM tkoreksi_fg_koli k
     WHERE k.kfk_kfg_nomor = ?
     ORDER BY k.kfk_spk_nomor, k.kfk_koli_id`,
    [nomor],
  );

  return {
    baris: baris.map((r) => ({
      ...r,
      StokSebelum: r.StokSebelum === null ? null : num(r.StokSebelum),
      Pcs: num(r.Pcs),
      Hpp: num(r.Hpp),
      Nilai: num(r.Nilai),
    })),
    koli,
  };
};

module.exports = { JENIS_FILTER, STATUS_FILTER, getBrowse, getDetail };
