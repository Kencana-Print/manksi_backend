// Satuan hitung harga bahan MMT (tbarang_mmt.brg_satuan_harga):
//   M2   -> total = qty * (panjang * lebar) * harga
//   ROLL -> total = qty * harga
//   PCS  -> total = qty * harga
// Nilai selain tiga di atas dianggap belum diisi.
const SATUAN_HARGA = ["M2", "ROLL", "PCS"];

const normalizeSatuanHarga = (v) => {
  const s = String(v ?? "")
    .trim()
    .toUpperCase();
  return SATUAN_HARGA.includes(s) ? s : "";
};

// Hanya bagian FINANCE dan ADMIN yang boleh mengubah satuan harga yang sudah terisi.
// Hanya bagian EDP dan FINANCE (dari login) yang boleh mengubah satuan harga yang sudah terisi.
const BAGIAN_UBAH_SATUAN_HARGA = ["EDP", "FINANCE"];
const bolehUbahSatuanHarga = (user) =>
  BAGIAN_UBAH_SATUAN_HARGA.includes(String(user?.bagian || "").toUpperCase());

const hitungTotalBaris = ({ satuanHarga, qty, m2, harga, diskon }) => {
  const q = Number(qty) || 0;
  const luas = Number(m2) || 0;
  const faktor = normalizeSatuanHarga(satuanHarga) === "M2" ? luas : 1;
  return q * faktor * (Number(harga) || 0) * (1 - (Number(diskon) || 0) / 100);
};

module.exports = {
  SATUAN_HARGA,
  normalizeSatuanHarga,
  bolehUbahSatuanHarga,
  hitungTotalBaris,
};
