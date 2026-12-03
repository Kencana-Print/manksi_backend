const {
  galat,
  teks,
  norm,
  adalahSuperadmin,
  cabangUser,
  cekTutupBuku,
  buatPembantuLhk,
} = require("./lhkCommon");

const T = {
  hdr: "tlhkdesign",
  // Nomor LHK = nomor SPK/MAP (ld_spk). Header dipakai juga sebagai "dtl" untuk
  // scoping cabang, supaya LHK tanpa baris komponen tetap terlihat oleh cabangnya.
  dtl: "tlhkdesign",
  komponen: "tlhkdesign_komponen",
  status: "tlhkdesign_status",
  spk: "tspk",
  memoSpk: "tmemospk",
};

// Tabel dipakai bersama LHK Design lain; 'P' = Proof (Spanduk)
const TIPE = "P";

// Mutasi Produksi dicabut: tidak ada modul yang merujuk LHK Design
const TABEL_PEMAKAI_LHK = [];

// Snapshot log ubah: header LHK Design tipe ini + komponennya
const ambilSnapshotDesign = async (q, nomor) => {
  const [hdr] = await q.query(
    `SELECT * FROM ${T.hdr} WHERE ld_spk = ? AND ld_tipe = ?`,
    [nomor, TIPE],
  );
  const [komponen] = await q.query(
    `SELECT * FROM ${T.komponen} WHERE ldk_spk = ? AND ldk_tipe = ?`,
    [nomor, TIPE],
  );
  return { hdr, komponen };
};

const {
  filterCabang,
  pastikanLhkDiCabang,
  pastikanBelumDipakai,
  ambilInfoSpk,
  periksaSumber,
} = buatPembantuLhk({
  T,
  kolomNomorHdr: "ld_spk",
  kolomNomorDtl: "ld_spk",
  kolomSpkDtl: "ld_spk",
  tabelPemakai: TABEL_PEMAKAI_LHK,
  ambilSnapshot: ambilSnapshotDesign,
});

module.exports = {
  T,
  TIPE,
  galat,
  teks,
  norm,
  adalahSuperadmin,
  cabangUser,
  cekTutupBuku,
  filterCabang,
  pastikanLhkDiCabang,
  pastikanBelumDipakai,
  ambilInfoSpk,
  periksaSumber,
};
