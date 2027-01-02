const { daftarTanggal, hariMinggu, round2 } = require("./upahCetakHitung");

const hariSabtu = (tanggal) => {
  const [y, m, d] = tanggal.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 6;
};

// Dibulatkan ke atas per Rp 100 (ROUNDUP(x,-2) di Excel)
const naik100 = (n) => Math.ceil(round2(n) / 100) * 100;

// Tier terbesar yang minimalnya <= output; di bawah tier terendah = 0%
const cariPersen = (tier, output) => {
  let persen = 0;
  let min = -1;
  for (const t of tier) {
    if (Number(t.min) <= output && Number(t.min) > min) {
      min = Number(t.min);
      persen = Number(t.persen);
    }
  }
  return persen;
};

// Insentif SPV Cetak per periode.
//  hariCetak: [{tanggal, meter, biaya}] dari tupah_cetak_hari (periode Cetak)
//  scan: Set tanggal yang ada scan absensi SPV
//  hariLibur: Set tanggal libur nasional (Minggu dicek di sini)
//  sabtuLibur: true untuk karyawan gaji bulanan (Sabtu libur; bila masuk =
//    lembur, bukan hari kerja sehingga tidak pernah dikurangkan)
// Hari kerja (bukan Minggu/Sabtu bulanan/libur) tanpa scan = tidak masuk: meter dan biaya
// hari itu dikurangkan dari dasar hitung (ketentuan 1a di sheet tarif).
const hitungInsentifSpv = ({
  tglAwal,
  tglAkhir,
  tarif,
  pengali,
  hariCetak,
  scan,
  hariLibur,
  sabtuLibur = false,
  potKoperasi = 0,
}) => {
  const peringatan = [];
  const perTanggal = new Map(hariCetak.map((x) => [x.tanggal, x]));
  const hari = [];
  const tidakMasuk = [];
  const tanpaData = [];

  for (const tanggal of daftarTanggal(tglAwal, tglAkhir)) {
    const libur =
      hariMinggu(tanggal) ||
      (sabtuLibur && hariSabtu(tanggal)) ||
      hariLibur.has(tanggal);
    const hadir = scan.has(tanggal);
    const c = perTanggal.get(tanggal);
    const kurang = !libur && !hadir;
    if (kurang) {
      tidakMasuk.push(tanggal);
    }
    if (!c && !libur) {
      tanpaData.push(tanggal);
    }
    hari.push({
      tanggal,
      libur: libur ? 1 : 0,
      hadir: hadir ? 1 : 0,
      kurang: kurang ? 1 : 0,
      meter: round2(c ? Number(c.meter) : 0),
      biaya: round2(c ? Number(c.biaya) : 0),
    });
  }

  if (tidakMasuk.length > 0) {
    peringatan.push(
      `SPV tidak ada scan absensi pada ${tidakMasuk.join(", ")}: meter dan biaya cetak hari itu dikurangkan`,
    );
  }
  if (tanpaData.length > 0) {
    peringatan.push(
      `Tidak ada data periode Cetak pada ${tanpaData.join(", ")}: dihitung 0. Buat atau hitung periode Upah Borongan Cetak untuk tanggal itu`,
    );
  }

  const total = (f) => round2(hari.reduce((s, x) => s + x[f], 0));
  const totalMeter = total("meter");
  const totalBiaya = total("biaya");
  const meterKurang = round2(
    hari.filter((x) => x.kurang).reduce((s, x) => s + x.meter, 0),
  );
  const biayaKurang = round2(
    hari.filter((x) => x.kurang).reduce((s, x) => s + x.biaya, 0),
  );
  const outputMeter = round2(totalMeter - meterKurang);
  const dasarBiaya = round2(totalBiaya - biayaKurang);
  const persen = cariPersen(tarif, outputMeter);
  const insentif = (dasarBiaya * persen * pengali) / 100;
  const pembulatan = naik100(insentif);

  if (outputMeter > 0 && persen === 0) {
    peringatan.push(
      "Output di bawah tier terendah: insentif 0 (persen tier belum dikonfirmasi admin produksi)",
    );
  }
  const terima = round2(pembulatan - potKoperasi);
  if (terima < 0) {
    peringatan.push("Potongan koperasi melebihi insentif");
  }

  return {
    hari,
    totalMeter,
    meterKurang,
    outputMeter,
    totalBiaya,
    biayaKurang,
    dasarBiaya,
    persen,
    pengali,
    insentif: Math.round(insentif * 10000) / 10000,
    pembulatan,
    potKoperasi,
    terima,
    tanpaData,
    tidakMasuk,
    peringatan,
  };
};

module.exports = { hitungInsentifSpv, cariPersen, naik100 };
