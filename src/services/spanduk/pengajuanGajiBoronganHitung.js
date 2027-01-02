// ============================================================
// Pengajuan Gaji Borongan — mesin hitung murni (tanpa DB)
// Rumus mengikuti Excel "PENGAJUAN GAJI BORONGAN":
//   Diterima  = Jumlah - Lain-lain - Potongan Kantor - BPJS
//   Pembulatan = Diterima dibulatkan ke atas per Rp 100 (informasi saja)
//   Ditransfer = Diterima - Potongan Kas BS (tanpa pembulatan)
// Semua penjumlahan dilakukan dalam sen (bilangan bulat) supaya tidak
// ada selisih pecahan.
// ============================================================

// Urutan baris sama dengan Excel; QUIRING dicetak sebagai "CUIRING"
const DIVISI = ["CETAK", "JAHIT", "LIPAT", "QUIRING"];
const LABEL_DIVISI = {
  CETAK: "CETAK P2",
  JAHIT: "JAHIT P2",
  LIPAT: "LIPAT P2",
  QUIRING: "CUIRING P2",
};

// Jenis potongan Upah Borongan -> kolom pengajuan (#406)
const KOLOM_POTONGAN = {
  BPJS: "bpjs",
  KAS_BS: "kasBs",
  SALAH_TRANSFER: "kantor",
  KAS: "lain",
  CASH: "lain",
  KOPERASI: "lain",
  TABUNGAN: "lain",
  LAINNYA: "lain",
};

const sen = (n) => Math.round(Number(n || 0) * 100);

// ROUNDUP Excel per Rp 100, menjauhi nol (cocok dengan Excel untuk angka negatif)
const naik100 = (n) => {
  const s = sen(n);
  return s >= 0 ? Math.ceil(s / 10000) * 100 : -(Math.ceil(-s / 10000) * 100);
};

const hitungBaris = ({ jumlah, potongan }) => {
  const k = { lain: 0, kantor: 0, bpjs: 0, kasBs: 0 };
  const takDikenal = [];
  for (const p of potongan) {
    const kolom = KOLOM_POTONGAN[p.jenis];
    if (!kolom) {
      takDikenal.push(p.jenis);
      continue;
    }
    k[kolom] += sen(p.nominal);
  }
  const diterima = sen(jumlah) - k.lain - k.kantor - k.bpjs;
  const transfer = diterima - k.kasBs;
  return {
    jumlah: sen(jumlah) / 100,
    lain: k.lain / 100,
    kantor: k.kantor / 100,
    bpjs: k.bpjs / 100,
    diterima: diterima / 100,
    pembulatan: naik100(diterima / 100),
    kasBs: k.kasBs / 100,
    transfer: transfer / 100,
    takDikenal,
  };
};

// Total: tiap kolom dijumlah; Pembulatan = jumlah pembulatan per baris
const jumlahkan = (baris) => {
  const kolom = [
    "jumlah",
    "lain",
    "kantor",
    "bpjs",
    "diterima",
    "pembulatan",
    "kasBs",
    "transfer",
  ];
  const t = {};
  for (const c of kolom) {
    t[c] = baris.reduce((a, b) => a + sen(b[c]), 0) / 100;
  }
  return t;
};

// Alasan baris tidak boleh diajukan (kosong = lolos)
const periksaBaris = (divisi, b, netto) => {
  const label = LABEL_DIVISI[divisi];
  const masalah = [];
  if (b.takDikenal.length > 0) {
    masalah.push(
      `${label}: jenis potongan ${[...new Set(b.takDikenal)].join(", ")} belum terpetakan ke kolom pengajuan`,
    );
  }
  if (b.diterima < 0) {
    masalah.push(`${label}: upah yang diterima minus (${b.diterima})`);
  }
  if (b.transfer < 0) {
    masalah.push(`${label}: gaji yang ditransfer minus (${b.transfer})`);
  }
  if (Math.abs(sen(b.transfer) - sen(netto)) >= 1) {
    masalah.push(
      `${label}: gaji ditransfer ${b.transfer} tidak sama dengan netto Upah Borongan ${netto}`,
    );
  }
  return masalah;
};

module.exports = {
  DIVISI,
  LABEL_DIVISI,
  KOLOM_POTONGAN,
  naik100,
  hitungBaris,
  jumlahkan,
  periksaBaris,
};
