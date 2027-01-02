// Mesin hitung Upah Borongan Quiring: fungsi murni (tanpa akses database).
// Aturan dari Excel GAJI CUIRING (sheet TARIF, LHK FINISHING, DAY):
//  - nilai baris = oven(pcs) x tarif OVEN + jemuran(m) x tarif JEMURAN
//                  + potong tambahan(m) x tarif POTONG_TAMBAHAN
//                  + colly(pcs) x tarif COLLY
//  - pool harian = jumlah nilai baris hari itu (x pengali bila Minggu/libur),
//    dibagi rata ke orang yang tercatat di LHK Quiring dan ber-scan hari itu
//  - tanpa plangkan, target bonus, faktor pendek, dan pembulatan Rp 1.000:
//    Excel membagi angka apa adanya (100.396,8)
//  - lembur, uang makan, premi memakai aturan yang sama dengan Cetak
const {
  daftarTanggal,
  masaKerjaBulan,
  statusKaryawan,
  premiMasaKerja,
  buatCekPremi,
  himpunanLibur,
  round2,
} = require("./upahCetakHitung");

const JENIS_HASIL = ["OVEN", "JEMURAN", "POTONG_TAMBAHAN", "COLLY"];

// Selisih jemuran vs oven x panjang di atas ini (meter) diberi peringatan
const TOLERANSI_JEMURAN_M = 0.5;

const tarifHasil = (tarif) => {
  const peta = {};
  for (const j of JENIS_HASIL) {
    const r = (tarif.hasil || []).find((x) => x.jenis === j);
    peta[j] = r ? r.tarif : null;
  }
  return peta;
};

/**
 * Gabung sumber (LHK Quiring: oven/jemuran/potong; LHK Koli: colly) menjadi
 * satu baris per (tanggal, SPK). SPK yang sama di dua LHK Quiring pada hari
 * yang sama dijumlahkan.
 */
const gabungBaris = (sumber) => {
  const peta = new Map();
  for (const s of sumber) {
    const kunci = `${s.tanggal}|${s.spk}`;
    if (!peta.has(kunci)) {
      peta.set(kunci, {
        tanggal: s.tanggal,
        spk: s.spk,
        lhkQuiring: new Set(),
        lhkKoli: new Set(),
        panjang: s.panjang ?? null,
        oven: 0,
        jemuran: 0,
        potong: 0,
        colly: 0,
      });
    }
    const b = peta.get(kunci);
    if (s.sumber === "KOLI") {
      b.lhkKoli.add(s.lhk);
    } else {
      b.lhkQuiring.add(s.lhk);
    }
    b.oven += Number(s.oven) || 0;
    b.jemuran += Number(s.jemuran) || 0;
    b.potong += Number(s.potong) || 0;
    b.colly += Number(s.colly) || 0;
    if (b.panjang === null && s.panjang !== undefined) {
      b.panjang = s.panjang;
    }
  }
  return [...peta.values()].sort(
    (a, b) => a.tanggal.localeCompare(b.tanggal) || a.spk.localeCompare(b.spk),
  );
};

const hitungBarisQuiring = (b, t) => {
  const catatan = [];
  const nilaiOven = round2(b.oven * (t.OVEN ?? 0));
  const nilaiJemuran = round2(b.jemuran * (t.JEMURAN ?? 0));
  const nilaiPotong = round2(b.potong * (t.POTONG_TAMBAHAN ?? 0));
  const nilaiColly = round2(b.colly * (t.COLLY ?? 0));
  if (
    b.panjang !== null &&
    b.panjang > 0 &&
    Math.abs(b.oven * b.panjang - b.jemuran) > TOLERANSI_JEMURAN_M &&
    b.oven > 0 &&
    b.jemuran > 0
  ) {
    catatan.push(
      `Jemuran ${b.jemuran} m tidak sama dengan oven ${b.oven} x panjang ${b.panjang}`,
    );
  }
  if (b.colly > 0 && b.lhkKoli.size === 0) {
    catatan.push("Colly tanpa LHK Koli");
  }
  return {
    ...b,
    lhkQuiring: [...b.lhkQuiring].join(", "),
    lhkKoli: [...b.lhkKoli].join(", "),
    nilaiOven,
    nilaiJemuran,
    nilaiPotong,
    nilaiColly,
    nilai: round2(nilaiOven + nilaiJemuran + nilaiPotong + nilaiColly),
    catatan: catatan.join("; "),
  };
};

/**
 * @param {object} p
 *  tarif: { hdr, hasil: [{jenis, tarif}], premi, status: [] } (angka sudah Number)
 *  tglAwal, tglAkhir: 'YYYY-MM-DD'
 *  hariLibur: Set tanggal libur HRD (Minggu ditambahkan di sini)
 *  sumber: [{ tanggal, spk, sumber: 'QUIRING'|'KOLI', lhk, panjang,
 *             oven, jemuran, potong, colly }]
 *  orangLhk: Map tanggal -> Set nik (tercatat di LHK Quiring hari itu)
 *  karyawan: Map nik -> { nama, rekening, tglMasuk, sistemGaji }
 *  scan: Set `${nik}|${tanggal}`
 *  lembur: Map `${nik}|${tanggal}` -> { biasa, libur }
 *  pengecualian: Map nik -> { status, tglNaik }
 */
const hitungQuiring = (p) => {
  const { tarif, tglAwal, tglAkhir } = p;
  const peringatan = [];
  const tanggalList = daftarTanggal(tglAwal, tglAkhir);
  const liburSet = himpunanLibur(tanggalList, p.hariLibur);
  const t = tarifHasil(tarif);

  for (const j of JENIS_HASIL) {
    if (t[j] === null) {
      peringatan.push(`Tarif ${j} belum diisi di master tarif, dihitung 0`);
    }
  }
  if (tanggalList.length !== 7) {
    peringatan.push(
      `Periode ${tanggalList.length} hari (normalnya 7 hari kerja). ` +
        (tarif.hdr.minHadirPremi > 0
          ? `Premi tetap butuh hadir minimal ${tarif.hdr.minHadirPremi} hari.`
          : `Premi butuh hadir di semua hari kerja efektif.`),
    );
  }

  const baris = gabungBaris(p.sumber).map((b) => hitungBarisQuiring(b, t));
  for (const b of baris) {
    if (b.catatan) {
      peringatan.push(`${b.tanggal} / ${b.spk}: ${b.catatan}`);
    }
  }
  const totalMeter = round2(baris.reduce((a, b) => a + b.jemuran, 0));

  // Siapa yang dibayar: tercatat di LHK Quiring dan Karyawan Borongan
  const semuaNikLhk = new Set();
  for (const set of p.orangLhk.values()) {
    set.forEach((n) => semuaNikLhk.add(n));
  }
  const dibayar = new Set();
  for (const nik of semuaNikLhk) {
    const k = p.karyawan.get(nik);
    if (!k) {
      peringatan.push(`NIK ${nik} ada di LHK tetapi tidak ditemukan di HRD`);
    } else if (String(k.sistemGaji || "").toUpperCase() !== "BORONGAN") {
      peringatan.push(
        `${k.nama} (${nik}) ada di LHK tetapi sistem gajinya bukan Borongan, tidak dibayar`,
      );
    } else {
      dibayar.add(nik);
    }
  }

  const infoOrang = new Map();
  for (const nik of dibayar) {
    const k = p.karyawan.get(nik);
    const bulan = masaKerjaBulan(k.tglMasuk, tglAwal);
    if (!k.tglMasuk) {
      peringatan.push(
        `${k.nama} (${nik}) tanggal masuk kosong di HRD, masa kerja dianggap 0`,
      );
    }
    // Quiring belum punya tabel status karyawan baru: semua dihitung LAMA
    infoOrang.set(
      nik,
      statusKaryawan(tarif, p.pengecualian.get(nik), bulan, tglAwal),
    );
  }

  const total = new Map();
  for (const nik of dibayar) {
    total.set(nik, {
      hadir: 0,
      borong: 0,
      jamBiasa: 0,
      jamLibur: 0,
      hariMakan: 0,
      tanpaScan: [],
    });
  }

  const hari = [];
  const hariOrang = [];
  for (const tgl of tanggalList) {
    const libur = liburSet.has(tgl);
    const pengali = libur ? tarif.hdr.pengaliPoolLibur : 1;
    const barisHari = baris.filter((b) => b.tanggal === tgl);
    const meterHari = round2(barisHari.reduce((a, b) => a + b.jemuran, 0));
    const pool = round2(barisHari.reduce((a, b) => a + b.nilai, 0) * pengali);

    const nikLhk = [...(p.orangLhk.get(tgl) || [])].filter((n) =>
      dibayar.has(n),
    );
    const hadir = nikLhk.filter((n) => p.scan.has(`${n}|${tgl}`));
    for (const n of nikLhk) {
      if (!p.scan.has(`${n}|${tgl}`)) {
        total.get(n).tanpaScan.push(tgl);
      }
    }

    const jmlHadir = hadir.length;
    const perOrang = jmlHadir > 0 ? round2(pool / jmlHadir) : 0;
    for (const n of hadir) {
      const tt = total.get(n);
      tt.hadir += 1;
      tt.borong += perOrang;
    }
    if (pool > 0 && jmlHadir === 0) {
      peringatan.push(
        `${tgl}: pool Rp ${Math.round(pool)} tidak terbagi, tidak ada orang hadir`,
      );
    }

    hari.push({
      tanggal: tgl,
      libur: libur ? 1 : 0,
      totalMeter: meterHari,
      pengali,
      pool,
      jmlHadir,
      perOrang,
    });

    for (const n of dibayar) {
      const ada = nikLhk.includes(n);
      const lem = p.lembur.get(`${n}|${tgl}`) || { biasa: 0, libur: 0 };
      if (!ada && lem.biasa + lem.libur === 0) {
        continue;
      }
      const jamLembur = lem.biasa + lem.libur;
      const makan =
        jamLembur >= tarif.hdr.minJamLemburMakan && jamLembur > 0 ? 1 : 0;
      const tt = total.get(n);
      tt.jamBiasa += lem.biasa;
      tt.jamLibur += lem.libur;
      tt.hariMakan += makan;
      hariOrang.push({
        nik: n,
        tanggal: tgl,
        adaLhk: ada ? 1 : 0,
        adaScan: p.scan.has(`${n}|${tgl}`) ? 1 : 0,
        hadir: hadir.includes(n) ? 1 : 0,
        libur: libur ? 1 : 0,
        lemburJam: lem.biasa,
        lemburLibur: lem.libur,
        uangMakan: makan,
      });
    }
  }

  const cekPremi = buatCekPremi({
    tarif,
    tanggalList,
    liburSet,
    scan: p.scan,
    niks: dibayar,
  });

  const orang = [];
  for (const nik of dibayar) {
    const k = p.karyawan.get(nik);
    const st = infoOrang.get(nik);
    const tt = total.get(nik);
    const premiTarif = premiMasaKerja(tarif, st.bulanKerja);
    const cek = cekPremi(nik);
    const berhakPremi = cek.berhak ? 1 : 0;
    const premi = berhakPremi ? premiTarif : 0;
    const upahLembur = round2(
      tt.jamBiasa * tarif.hdr.lemburPerJam +
        tt.jamLibur * tarif.hdr.lemburPerJam * tarif.hdr.lemburPengaliLibur,
    );
    const uangMakan = round2(tt.hariMakan * tarif.hdr.uangMakan);
    const bruto = round2(tt.borong + upahLembur + uangMakan + premi);

    const catatan = [];
    if (tt.tanpaScan.length > 0) {
      catatan.push(`Ada di LHK tanpa scan: ${tt.tanpaScan.join(", ")}`);
      peringatan.push(
        `${k.nama} (${nik}) ada di LHK tanpa scan pada ${tt.tanpaScan.join(", ")}, hari itu tidak dibayar`,
      );
    }
    if (berhakPremi && tt.hadir < cek.wajib) {
      catatan.push(
        `Premi dari absensi ${cek.hari} hari (hadir LHK ${tt.hadir} hari)`,
      );
    }
    if (tt.hadir === 0) {
      peringatan.push(`${k.nama} (${nik}) tidak punya hari hadir sama sekali`);
    }

    orang.push({
      nik,
      nama: k.nama,
      rekening: k.rekening || "",
      tglMasuk: k.tglMasuk || null,
      statusBaru: st.status,
      faktorBorong: st.faktorBorong,
      faktorSubsidi: st.faktorSubsidi,
      masaKerjaBulan: st.bulanKerja,
      hariHadir: tt.hadir,
      premiBerhak: berhakPremi,
      upahBorong: round2(tt.borong),
      upahSisa: 0,
      upahSubsidi: 0,
      bonus: 0,
      lemburJamBiasa: tt.jamBiasa,
      lemburJamLibur: tt.jamLibur,
      upahLembur,
      hariUangMakan: tt.hariMakan,
      uangMakan,
      premiTarif,
      premi,
      totalBruto: bruto,
      catatan: catatan.join("; "),
    });
  }
  orang.sort((a, b) => a.nama.localeCompare(b.nama));

  return {
    hariKerja: tanggalList.length,
    totalMeter,
    bonusPool: 0,
    bonusSelisihMeter: 0,
    baris,
    hari,
    hariOrang,
    orang,
    peringatan,
  };
};

module.exports = { JENIS_HASIL, gabungBaris, hitungQuiring };
