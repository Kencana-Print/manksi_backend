// Klaim Kas Kecil / Klaim ATM — konstanta bersama (form, guard, Pengajuan Transfer).

// BKK/BBK baru boleh diklaim mulai tanggal ini. Untuk UAT boleh diset lebih awal
// di environment uji; WAJIB dikembalikan ke 2026-11-01 saat rilis.
const TANGGAL_MULAI_KLAIM = "2026-11-01";

// Satu entri per akun kas yang diisi ulang lewat klaim.
//   rek    : akun kas = TUJUAN klaim (bank asal dipilih Finance di Pengajuan Transfer)
//   cabang : cabang pemilik klaim
//   sup    : supplier master yang mewakili kas itu di Pengajuan Transfer
//   jenis  : KAS_KECIL = BKK hasil penyelesaian kasbon (sumber tkasbon)
//            ATM       = BKK/BBK langsung dari jurnal (sumber tjurnal)
// Kode akun ATM harus berawalan A-112 (BBK header P01 dan BBM otomatis PJT).
const KAS_KLAIM = [
  {
    rek: "A-111103",
    cabang: "P04",
    sup: "S0000145",
    jenis: "KAS_KECIL",
    hanyaBon: true, // P04: hanya BKK ber-nomor BON
  },
  { rek: "A-112421", cabang: "P01", sup: "S0000038", jenis: "ATM" }, // PAK JOKO
  { rek: "A-112422", cabang: "P01", sup: "S0000039", jenis: "ATM" }, // PAK RATNO
  { rek: "A-112423", cabang: "P01", sup: "S0000040", jenis: "ATM" }, // MAS ILHAM
  // Laci Finance: tujuan klaim BKK Penyelesaian PD. Tanpa supplier (dibayar lewat BBK).
  // sumber memuat induk A-111101: BKK Purchasing (NISRINA) tgl 2-18 Nov 2026 masih
  // dikreditkan ke induk sebelum laci dipisah (guard induk berlaku sejak 18 Nov).
  // jugaKasbon: BKK kasbon lama pada induk ikut bisa diklaim.
  {
    rek: "A-111118",
    cabang: "P01",
    sup: "",
    jenis: "PC",
    jugaKasbon: true,
    sumber: ["A-111118", "A-111101"],
  },
  // Laci Finance P04 (CACA): tujuan klaim BKK Penyelesaian PD cabang P04.
  {
    rek: "A-111123",
    cabang: "P04",
    sup: "S0000145", // pakai nilai sup yang sudah ada di entri ini
    jenis: "PC",
    jugaKasbon: true,
    hanyaBon: true, // P04: hanya BKK ber-nomor BON; BKK manual dan Transfer Kas Petty Cash tidak bisa diklaim
    sumber: ["A-111123", "A-111103"],
  },
  {
    rek: "A-111124",
    cabang: "P04",
    sup: "S0000145",
    jenis: "KAS_KECIL",
    hanyaBon: true, // P04: hanya BKK ber-nomor BON
    sumber: ["A-111124", "A-111103"],
  },
];

const JENIS_KLAIM = ["KAS_KECIL", "ATM", "PC"];

// Jenis yang boleh dipanggil di Pengajuan Transfer. Klaim pusat (ATM, PC) hanya lewat BBK.
const JENIS_VIA_PJT = ["KAS_KECIL", "ATM", "PC"];

// Cabang pusat (token cabang bisa "HO-") diperlakukan sebagai P01.
const CABANG_PUSAT = ["P01", "HO-"];
const normCabang = (c) => {
  const x = String(c || "").trim();
  return CABANG_PUSAT.includes(x) ? "P01" : x;
};

const kasByRek = (rek) => KAS_KLAIM.find((k) => k.rek === rek) || null;
const kasPerCabang = (cabang) => KAS_KLAIM.filter((k) => k.cabang === cabang);
const cabangTerdaftar = () => [...new Set(KAS_KLAIM.map((k) => k.cabang))];
const rekPerJenis = (jenis) =>
  KAS_KLAIM.filter((k) => k.jenis === jenis).map((k) => k.rek);
// Kas terkunci (tidak boleh jadi detail BKK/BBK manual). Laci PC dikecualikan:
// pengisian laci Finance secara manual tetap sah (keputusan 12 Nov).
const semuaRekKlaim = () =>
  KAS_KLAIM.filter((k) => k.jenis !== "PC").map((k) => k.rek);
const semuaSupKlaim = () => KAS_KLAIM.map((k) => k.sup).filter(Boolean);

// Cabang klaim milik user untuk hak TULIS (buat, ubah, batal). "" bila cabang
// user tidak terdaftar. Hak BACA (browse) diatur terpisah di controller.
const cabangKlaimUser = (user) => {
  const c = normCabang(user?.cabang);
  return kasPerCabang(c).length ? c : "";
};

// Bagian (token `bagian`) dengan akses penuh: lihat semua cabang,
// buat, ubah, dan batalkan klaim cabang terdaftar mana pun.
const BAGIAN_AKSES_PENUH = ["EDP", "AUDIT", "DIREKSI"];

const aksesPenuh = (user) =>
  BAGIAN_AKSES_PENUH.includes(
    String(user?.bagian || "")
      .trim()
      .toUpperCase(),
  );

module.exports = {
  TANGGAL_MULAI_KLAIM,
  KAS_KLAIM,
  JENIS_KLAIM,
  JENIS_VIA_PJT,
  CABANG_PUSAT,
  BAGIAN_AKSES_PENUH,
  normCabang,
  kasByRek,
  kasPerCabang,
  cabangTerdaftar,
  rekPerJenis,
  semuaRekKlaim,
  semuaSupKlaim,
  cabangKlaimUser,
  aksesPenuh,
};
