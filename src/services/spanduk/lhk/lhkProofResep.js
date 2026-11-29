// Daftar bahan Resep & Actual LHK Proof (urutan = urutan di Excel rekap).
// Belum ada di master, tambahkan kodenya di sini setelah didaftarkan:
// Binder 1880, Binder 2925, ASSUCHLYR, M8, Softener, AIR
const KODE_RESEP = [
  10602, // Binder 60/70
  10632, // Regoprint
  10627, // Thickener PTF
  10619, // Emulsifier
  10604, // Black (BLACK CK)
  10608, // Blue 3787/TGN
  10643, // Yellow 3235
  10630, // Red 4406
  10626, // Pink KP
  10640, // Violet KP
  10621, // Green FBX
  10620, // Fixator
  10638, // SMT (LITER)
  10641, // Violet LK-1
  10628, // Red FFG
  10659, // Aljimat EPL
  10668, // Rubber White E-1000
];

// Obat pemakaian LHK Proof dan LHK Pemakaian Obat: kode master tgarmen_brg
// (kategori SPANDUK, jenis OBAT), urutan = urutan di Excel rekap.
// Binder 60/70 dan Binder 1880 diganti ASUCRYL E-CH (S0013); pigmen mengikuti
// resep (Black 9109 menggantikan Black CK, Red 4406-KP tidak dipakai).
// Belum ada di master: Binder 2925, M8, Softener.
const KODE_OBAT_PROOF = [
  "S0013", // ASUCRYL E-CH (pengganti Binder 60/70 dan Binder 1880)
  "S0057", // Regoprint PT-C
  "S0050", // Thickener PTF 8287 Taxa
  "S0038", // Emulsifier
  "S0019", // Black 9109
  "S0024", // Blue 3787/TGN
  "S0091", // Yellow 3235
  "S0049", // Pink KP
  "S0087", // Violet KP
  "S0040", // Green FBX
  "S0039", // Fixator
  "S0070", // SMT (LITER)
  "S0088", // Violet LK-1
  "S0054", // Red FFG-K
  "S0079", // Aljimat EPL
  "S0058", // Rubber White E-1000
];

// Baris form resep (matriks bahan x kolom warna), urutan tampil mengikuti Excel.
// Satuan resep: GRAM untuk bahan, LITER untuk AIR.
const BARIS_RESEP_PROOF = [
  "S0019", // Black 9109
  "S0024", // Blue 3787/TGN
  "S0091", // Yellow 3235
  "S0049", // Pink KP
  "S0087", // Violet KP
  "S0040", // Green FBX
  "S0088", // Violet LK-1
  "S0054", // Red FFG-K
  "AIR",
  "S0058", // Rubber White E-1000
];

// Hanya pencatatan: belum ada di master dan tanpa stok
const RESEP_TANPA_MASTER = { AIR: { nama: "AIR", satuan: "LITER" } };
const SATUAN_RESEP = "GRAM";

// Penjaga saat load: setiap baris resep harus ada di daftar obat atau tanpa master
for (const kode of BARIS_RESEP_PROOF) {
  if (!KODE_OBAT_PROOF.includes(kode) && !RESEP_TANPA_MASTER[kode]) {
    throw new Error(`lhkProofResep: ${kode} tidak ada di KODE_OBAT_PROOF`);
  }
}

module.exports = {
  KODE_RESEP,
  KODE_OBAT_PROOF,
  BARIS_RESEP_PROOF,
  RESEP_TANPA_MASTER,
  SATUAN_RESEP,
};
