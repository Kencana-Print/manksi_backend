const {
  galat,
  cekTutupBuku,
  buatPembantuLhk,
  pastikanTidakTerkunciUpahDivisi,
} = require("./lhkCommon");

const T = {
  hdr: "tlhk_koli_hdr",
  dtl: "tlhk_koli_dtl",
  pabrik: "tpabrik",
  spk: "tspk",
  memoSpk: "tmemospk",
  unit: "tlhk_koli_unit",
};

// Belum ada pemakai LHK (kunci rantai lewat registry lhkLini)
const TABEL_PEMAKAI_LHK = [];

const pembantu = buatPembantuLhk({
  T,
  kolomNomorHdr: "lkh_nomor",
  kolomNomorDtl: "lkd_lkh_nomor",
  kolomSpkDtl: "lkd_spk_nomor",
  tabelPemakai: TABEL_PEMAKAI_LHK,
});

// LHK Koli ikut periode Upah Borongan Quiring (sumber colly)
const pastikanTidakTerkunciUpah = (q, nomor) =>
  pastikanTidakTerkunciUpahDivisi(q, nomor, "QUIRING");

module.exports = {
  T,
  galat,
  cekTutupBuku,
  pastikanTidakTerkunciUpah,
  filterCabang: pembantu.filterCabang,
  pastikanLhkDiCabang: pembantu.pastikanLhkDiCabang,
  pastikanBelumDipakai: pembantu.pastikanBelumDipakai,
  ambilInfoSpk: pembantu.ambilInfoSpk,
  periksaSumber: pembantu.periksaSumber,
  pastikanPabrik: pembantu.pastikanPabrik,
};
