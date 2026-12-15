// User yang boleh ACC, sama dengan sistem MMT lama.
const ACC_MMT = {
  PERMINTAAN_PEMBELIAN: ["EKAMMT", "PARJO"],
  PR_SPV: ["EKAMMT"],
  PR_MANAGER: ["FADLY"],
};

const bolehAcc = (jenis, kode) =>
  Boolean(ACC_MMT[jenis]?.includes(String(kode || "").trim().toUpperCase()));

module.exports = { bolehAcc };
