// Mesin hitung Upah Borongan Cetak: fungsi murni (tanpa akses database) supaya
// aturan PRD-Upah-Borongan.md bagian 3 bisa diuji dengan angka.
// Seluruh tarif datang dari snapshot tarif yang disimpan di periode.

// Lebar bahan (meter) sampai batas ini memakai tabel lebar terkecil di tarif,
// di atasnya tabel lebar terbesar (PRD #361 butir 4: <= 1 -> 0,90; > 1 -> 1,15).
const BATAS_LEBAR_KECIL_M = 1;

const DETIK_SEHARI = 86400;

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Dibulatkan ke bawah per Rp 1.000 (epsilon menahan galat pecahan biner)
const lantai1000 = (n) => Math.floor((n + 1e-6) / 1000) * 1000;

// Angka dari kolom yang bisa berupa teks berkoma desimal ("1,15")
const bacaAngka = (v) => {
  if (v === null || v === undefined) {
    return null;
  }
  const s = String(v).trim().replace(",", ".");
  if (s === "") {
    return null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const tambahHari = (tgl, n) => {
  const [y, m, d] = tgl.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
};

const daftarTanggal = (awal, akhir) => {
  const hasil = [];
  for (let t = awal; t <= akhir; t = tambahHari(t, 1)) {
    hasil.push(t);
  }
  return hasil;
};

const hariMinggu = (tgl) => {
  const [y, m, d] = tgl.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
};

// Jam penuh (dibulatkan ke bawah); lembur lewat tengah malam ditambah 24 jam
const jamPenuh = (detikMulai, detikAkhir) => {
  let selisih = Number(detikAkhir) - Number(detikMulai);
  if (!Number.isFinite(selisih)) {
    return 0;
  }
  if (selisih < 0) {
    selisih += DETIK_SEHARI;
  }
  return Math.floor(selisih / 3600);
};

// Selisih bulan kalender penuh dari tglMasuk sampai tglAcuan (YYYY-MM-DD)
const masaKerjaBulan = (tglMasuk, tglAcuan) => {
  if (!tglMasuk) {
    return 0;
  }
  const [y1, m1, d1] = tglMasuk.split("-").map(Number);
  const [y2, m2, d2] = tglAcuan.split("-").map(Number);
  let bulan = (y2 - y1) * 12 + (m2 - m1);
  if (d2 < d1) {
    bulan -= 1;
  }
  return Math.max(0, bulan);
};

// ── Tarif per baris LHK ─────────────────────────────────────────────────────

const kelasLebarTarif = (tarif, lebar) => {
  const daftar = [...new Set(tarif.plangkan.map((r) => r.lebar))].sort(
    (a, b) => a - b,
  );
  if (daftar.length === 0) {
    return null;
  }
  return lebar <= BATAS_LEBAR_KECIL_M ? daftar[0] : daftar[daftar.length - 1];
};

/**
 * Satu baris LHK: meter, tarif, nilai. Baris yang tarifnya tidak bisa
 * ditentukan tetap ikut total meter, nilainya 0, dan diberi catatan.
 */
const hitungBarisDasar = (b, tarif, lajur) => {
  const panjang = bacaAngka(b.panjang);
  const lebar = bacaAngka(b.lebar);
  const jumlahOrder = bacaAngka(b.jumlahOrder);
  const qtyCetak = Number(b.qtyCetak) || 0;
  const plangkan = Number(b.qtyPlangkan) || 0;

  const hasil = {
    tanggal: b.tanggal,
    lhk: b.lhk,
    spk: b.spk,
    qtyCetak,
    panjang,
    jumlahOrder,
    plangkan,
    lebar,
    kelasLebar: null,
    meter: 0,
    tarifDasar: 0,
    pendek: 0,
    tarif: 0,
    nilai: 0,
    catatan: "",
  };

  if (panjang === null || panjang <= 0) {
    hasil.catatan = "Panjang SPK/MAP kosong";
    return hasil;
  }
  hasil.meter = round2((panjang * qtyCetak) / lajur);

  if (lebar === null || lebar <= 0) {
    hasil.catatan = "Lebar bahan SPK/MAP kosong";
    return hasil;
  }
  const kelas = kelasLebarTarif(tarif, lebar * lajur);
  hasil.kelasLebar = kelas;
  const baris = tarif.plangkan.find(
    (r) => r.lebar === kelas && r.jumlah === plangkan,
  );
  if (!baris) {
    hasil.catatan = `Tarif plangkan ${plangkan} lebar ${kelas} tidak ada`;
    return hasil;
  }

  hasil.tarifDasar = baris.tarif;
  if (jumlahOrder === null || jumlahOrder <= 0) {
    hasil.catatan = "Jumlah order kosong, tarif order pendek tidak dicek";
  } else if ((panjang * jumlahOrder) / lajur < tarif.hdr.ambangPendekM) {
    hasil.pendek = 1;
  }
  hasil.tarif = hasil.pendek
    ? round2(baris.tarif * tarif.hdr.faktorPendek)
    : baris.tarif;
  hasil.nilai = round2(hasil.meter * hasil.tarif);
  return hasil;
};

/**
 * Lajur (UMBUL 0,55 dicetak 2 lajur di plangkan 1,15): meter, order pendek
 * dan kelas tarif dihitung per lajur. Qty dan plangkan tetap apa adanya.
 */
const hitungBaris = (b, tarif) => {
  const lajur = Math.max(Number(b.lajur) || 1, 1);
  const hasil = hitungBarisDasar(b, tarif, lajur);
  if (lajur > 1) {
    hasil.catatan = [hasil.catatan, `Lajur ${lajur}: meter dan order ÷${lajur}`]
      .filter(Boolean)
      .join("; ");
  }
  return hasil;
};

// ── Status karyawan baru ────────────────────────────────────────────────────

/**
 * Status dan faktor borong/subsidi pada tanggal acuan. Tanpa baris pengecualian
 * = LAMA. Tanggal naik <= acuan = LAMA. Bulan di luar tabel status = LAMA.
 */
const statusKaryawan = (tarif, pengecualian, bulanKerja, tglAcuan) => {
  const lama = {
    status: "LAMA",
    faktorBorong: 1,
    faktorSubsidi: 0,
    bulanKerja,
  };
  if (!pengecualian) {
    return lama;
  }
  if (pengecualian.tglNaik && pengecualian.tglNaik <= tglAcuan) {
    return lama;
  }
  const baris = tarif.status.find(
    (r) => r.status === pengecualian.status && r.bulan === bulanKerja + 1,
  );
  if (!baris) {
    return lama;
  }
  return {
    status: pengecualian.status,
    faktorBorong: baris.tarif,
    faktorSubsidi: baris.subsidi,
    bulanKerja,
  };
};

const premiMasaKerja = (tarif, bulanKerja) => {
  const tahun = Math.floor(bulanKerja / 12);
  let premi = 0;
  for (const t of tarif.premi) {
    if (t.tahunMulai <= tahun) {
      premi = t.premi;
    }
  }
  return premi;
};

// Bonus bertingkat atas selisih di atas target (tier: dariM naik, baris 1 = 0)
const hitungBonusPool = (tarif, totalMeter) => {
  const selisih = Math.max(0, totalMeter - tarif.hdr.targetM);
  const tier = [...tarif.bonus].sort((a, b) => a.dariM - b.dariM);
  let pool = 0;
  tier.forEach((t, i) => {
    const batasAtas = i + 1 < tier.length ? tier[i + 1].dariM : Infinity;
    const porsi = Math.max(0, Math.min(selisih, batasAtas) - t.dariM);
    pool += porsi * t.tarif;
  });
  return { selisih: round2(selisih), pool: round2(pool) };
};

// Syarat premi, dipakai Cetak dan Quiring.
//  - minHadirPremi > 0: hari hadir = hari ber-scan + hari libur (Minggu/libur
//    HRD, dihitung hadir walau tanpa scan), dibandingkan dengan angka itu.
//  - minHadirPremi = 0: wajib hadir (scan) di SEMUA hari kerja efektif, yaitu
//    hari bukan libur yang punya scan minimal satu orang di periode itu. Hari
//    tanpa seorang pun scan (pabrik tutup) bukan hari kerja.
// Mengembalikan fungsi (nik) => { hari, wajib, berhak }.
const buatCekPremi = ({ tarif, tanggalList, liburSet, scan, niks }) => {
  const min = tarif.hdr.minHadirPremi;
  if (min > 0) {
    return (nik) => {
      const hari = tanggalList.filter(
        (t) => liburSet.has(t) || scan.has(`${nik}|${t}`),
      ).length;
      return { hari, wajib: min, berhak: hari >= min };
    };
  }
  const efektif = tanggalList.filter(
    (t) => !liburSet.has(t) && [...niks].some((n) => scan.has(`${n}|${t}`)),
  );
  return (nik) => {
    const hari = efektif.filter((t) => scan.has(`${nik}|${t}`)).length;
    return {
      hari,
      wajib: efektif.length,
      berhak: efektif.length > 0 && hari === efektif.length,
    };
  };
};

// Himpunan tanggal libur dalam periode: Minggu + libur HRD
const himpunanLibur = (tanggalList, hariLibur) =>
  new Set(tanggalList.filter((t) => hariMinggu(t) || hariLibur.has(t)));

// ── Hitung seluruh periode ──────────────────────────────────────────────────

/**
 * @param {object} p
 *  tarif: { hdr, plangkan, bonus, status, premi } (angka sudah Number)
 *  tglAwal, tglAkhir: 'YYYY-MM-DD'
 *  hariLibur: Set tanggal libur HRD (Minggu ditambahkan di sini)
 *  baris: [{ tanggal, lhk, spk, qtyCetak, qtyPlangkan, panjang, lebar, jumlahOrder }]
 *  orangLhk: Map tanggal -> Set nik (yang tercatat di LHK hari itu)
 *  karyawan: Map nik -> { nama, rekening, tglMasuk, sistemGaji }
 *  scan: Set `${nik}|${tanggal}` yang punya scan valid di absensi
 *  lembur: Map `${nik}|${tanggal}` -> { biasa, libur } (jam penuh)
 *  pengecualian: Map nik -> { status, tglNaik }
 */
const hitungCetak = (p) => {
  const { tarif, tglAwal, tglAkhir } = p;
  const peringatan = [];
  const tanggalList = daftarTanggal(tglAwal, tglAkhir);

  if (tanggalList.length !== 7) {
    peringatan.push(
      `Periode ${tanggalList.length} hari (normalnya 7 hari kerja). ` +
        (tarif.hdr.minHadirPremi > 0
          ? `Premi tetap butuh hadir minimal ${tarif.hdr.minHadirPremi} hari.`
          : `Premi butuh hadir di semua hari kerja efektif.`),
    );
  }
  const liburSet = himpunanLibur(tanggalList, p.hariLibur);

  const baris = p.baris.map((b) => hitungBaris(b, tarif));
  for (const b of baris) {
    if (b.catatan) {
      peringatan.push(`LHK ${b.lhk} / ${b.spk}: ${b.catatan}`);
    }
  }
  const totalMeter = round2(baris.reduce((a, b) => a + b.meter, 0));

  // Siapa yang dibayar: tercatat di LHK dan Karyawan Borongan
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

  // Faktor per orang (status dievaluasi pada tanggal awal periode)
  const infoOrang = new Map();
  for (const nik of dibayar) {
    const k = p.karyawan.get(nik);
    const bulan = masaKerjaBulan(k.tglMasuk, tglAwal);
    const st = statusKaryawan(tarif, p.pengecualian.get(nik), bulan, tglAwal);
    if (!k.tglMasuk) {
      peringatan.push(
        `${k.nama} (${nik}) tanggal masuk kosong di HRD, masa kerja dianggap 0`,
      );
    }
    if (st.status !== "LAMA") {
      peringatan.push(
        `${k.nama} (${nik}) status ${st.status} ${Math.round(st.faktorBorong * 100)}%: ` +
          `cara hitung subsidi belum diputuskan, subsidi diisi 0`,
      );
    }
    infoOrang.set(nik, st);
  }

  // Akumulator per orang
  const total = new Map();
  for (const nik of dibayar) {
    total.set(nik, {
      hadir: 0,
      borong: 0,
      sisa: 0,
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
    const meterHari = round2(barisHari.reduce((a, b) => a + b.meter, 0));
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
    const basis = jmlHadir > 0 ? pool / jmlHadir : 0;
    let terbayar = 0;
    const bayarOrang = new Map();
    for (const n of hadir) {
      const v = lantai1000(infoOrang.get(n).faktorBorong * basis);
      bayarOrang.set(n, v);
      terbayar += v;
    }
    const sisaPool = Math.max(0, pool - terbayar);
    for (const n of hadir) {
      const t = total.get(n);
      t.hadir += 1;
      t.borong += bayarOrang.get(n);
      // satu putaran, seperti Excel
      t.sisa += lantai1000(
        infoOrang.get(n).faktorBorong * (sisaPool / jmlHadir),
      );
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
      perOrang: jmlHadir > 0 ? lantai1000(basis) : 0,
    });

    // Rincian harian per orang (LHK, scan, lembur, uang makan)
    for (const n of dibayar) {
      const ada = nikLhk.includes(n);
      const lem = p.lembur.get(`${n}|${tgl}`) || { biasa: 0, libur: 0 };
      if (!ada && lem.biasa + lem.libur === 0) {
        continue;
      }
      const makan =
        lem.biasa + lem.libur >= tarif.hdr.minJamLemburMakan &&
        lem.biasa + lem.libur > 0
          ? 1
          : 0;
      const t = total.get(n);
      t.jamBiasa += lem.biasa;
      t.jamLibur += lem.libur;
      t.hariMakan += makan;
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

  // Bonus target: pool dibagi proporsional upah borong
  const bonus = hitungBonusPool(tarif, totalMeter);
  const totalBorong = [...total.values()].reduce((a, t) => a + t.borong, 0);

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
    const t = total.get(nik);
    const premiTarif = premiMasaKerja(tarif, st.bulanKerja);
    // Premi: hari hadir dari absensi seluruh periode, termasuk hari tanpa LHK;
    // hari libur dihitung hadir (lihat buatCekPremi). Pembagian pool harian
    // tetap hanya LHK + scan.
    const cek = cekPremi(nik);
    const berhakPremi = cek.berhak ? 1 : 0;
    const premi = berhakPremi ? premiTarif : 0;
    const bonusOrang =
      totalBorong > 0 ? Math.round((bonus.pool * t.borong) / totalBorong) : 0;
    const upahLembur = round2(
      t.jamBiasa * tarif.hdr.lemburPerJam +
        t.jamLibur * tarif.hdr.lemburPerJam * tarif.hdr.lemburPengaliLibur,
    );
    const uangMakan = round2(t.hariMakan * tarif.hdr.uangMakan);
    const bruto = round2(
      t.borong + t.sisa + 0 + bonusOrang + upahLembur + uangMakan + premi,
    );

    const catatan = [];
    if (t.tanpaScan.length > 0) {
      catatan.push(`Ada di LHK tanpa scan: ${t.tanpaScan.join(", ")}`);
      peringatan.push(
        `${k.nama} (${nik}) ada di LHK tanpa scan pada ${t.tanpaScan.join(", ")}, hari itu tidak dibayar`,
      );
    }
    if (berhakPremi && t.hadir < cek.wajib) {
      catatan.push(
        `Premi dari absensi ${cek.hari} hari (hadir LHK ${t.hadir} hari)`,
      );
    }
    if (t.hadir === 0) {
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
      hariHadir: t.hadir,
      premiBerhak: berhakPremi,
      upahBorong: round2(t.borong),
      upahSisa: round2(t.sisa),
      upahSubsidi: 0,
      bonus: bonusOrang,
      lemburJamBiasa: t.jamBiasa,
      lemburJamLibur: t.jamLibur,
      upahLembur,
      hariUangMakan: t.hariMakan,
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
    bonusPool: bonus.pool,
    bonusSelisihMeter: bonus.selisih,
    baris,
    hari,
    hariOrang,
    orang,
    peringatan,
  };
};

module.exports = {
  BATAS_LEBAR_KECIL_M,
  bacaAngka,
  daftarTanggal,
  hariMinggu,
  jamPenuh,
  masaKerjaBulan,
  lantai1000,
  hitungBaris,
  statusKaryawan,
  premiMasaKerja,
  hitungBonusPool,
  hitungCetak,
  buatCekPremi,
  himpunanLibur,
  round2,
};
