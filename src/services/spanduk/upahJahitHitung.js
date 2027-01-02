// Mesin hitung Upah Borongan Jahit: fungsi murni (tanpa akses database).
// Aturan dari Excel GAJI JAHIT (sheet TARIF, LAP HARIAN JAHIT, FORM GAJI):
//  - upah per orang = qty jahit orang itu per SPK x tarif per pcs (tanpa pool)
//  - tarif per pcs = tarif pokok (menurut panjang) + tarif tambahan (menurut
//    meter jahit tambahan) + jumlah tali x tarif tali
//  - tarif pokok: panjang < 1 m memakai tarif tetap (parameter); panjang >= 1 m
//    harus PERSIS ada di tabel pokok. Tarif tambahan: baris terbesar yang <= meter
//  - Minggu/libur nasional: tarif per pcs x pengali libur (master, sementara 1,5)
//  - lembur: Sabtu, Minggu, dan libur nasional memakai pengali libur (x3),
//    ditentukan dari tanggal, bukan dari flag HRD
//  - uang makan dan premi memakai aturan yang sama dengan Cetak dan Quiring
//  - karyawan baru (upah harian tetap) belum dihitung; hanya diberi peringatan
const {
  daftarTanggal,
  masaKerjaBulan,
  statusKaryawan,
  premiMasaKerja,
  buatCekPremi,
  himpunanLibur,
  round2,
} = require("./upahCetakHitung");

const JENIS_HASIL_JAHIT = ["TALI", "PANJANG_KURANG_1", "HARIAN_BARU"];

const EPS = 0.0005;

const hariSabtu = (tgl) => new Date(`${tgl}T00:00:00Z`).getUTCDay() === 6;

const tarifHasil = (tarif) => {
  const peta = {};
  for (const j of JENIS_HASIL_JAHIT) {
    const r = (tarif.hasil || []).find((x) => x.jenis === j);
    peta[j] = r ? r.tarif : null;
  }
  return peta;
};

const tabel = (tarif, jenis) =>
  (tarif.jahit || [])
    .filter((r) => r.jenis === jenis)
    .sort((a, b) => a.dari - b.dari);

/**
 * Gabung sumber menjadi satu baris per (tanggal, SPK, NIK). SPK yang sama di
 * dua LHK pada hari yang sama dijumlahkan qty-nya; meter tambahan dan tali
 * diambil dari LHK pertama.
 */
const gabungBaris = (sumber) => {
  const peta = new Map();
  for (const s of sumber) {
    const kunci = `${s.tanggal}|${s.spk}|${s.nik}`;
    if (!peta.has(kunci)) {
      peta.set(kunci, {
        tanggal: s.tanggal,
        spk: s.spk,
        nik: s.nik,
        lhk: new Set(),
        qty: 0,
        panjang: s.panjang ?? null,
        lebar: s.lebar ?? null,
        tambahM: Number(s.tambahM) || 0,
        tambahTali: Number(s.tambahTali) || 0,
      });
    }
    const b = peta.get(kunci);
    b.lhk.add(s.lhk);
    b.qty += Number(s.qty) || 0;
  }
  return [...peta.values()].sort(
    (a, b) =>
      a.tanggal.localeCompare(b.tanggal) ||
      a.spk.localeCompare(b.spk) ||
      a.nik.localeCompare(b.nik),
  );
};

// Tarif per pcs satu baris; null pada komponen yang tidak ditemukan
const cariTarif = (b, tarif, t, pokok, tambah) => {
  const catatan = [];
  let tarifPokok = null;
  if (b.panjang === null || !(b.panjang > 0)) {
    catatan.push("Panjang SPK kosong");
  } else if (b.panjang < 1) {
    tarifPokok = t.PANJANG_KURANG_1;
    if (tarifPokok === null) {
      catatan.push("Tarif panjang < 1 m belum diisi");
    }
  } else {
    const r = pokok.find((x) => Math.abs(x.dari - b.panjang) < EPS);
    if (r) {
      tarifPokok = r.tarif;
    } else {
      catatan.push(`Panjang ${b.panjang} m tidak ada di tabel tarif pokok`);
    }
  }

  let tarifTambah = 0;
  if (b.tambahM > 0) {
    const kandidat = tambah.filter((x) => x.dari <= b.tambahM + EPS);
    if (kandidat.length > 0) {
      tarifTambah = kandidat[kandidat.length - 1].tarif;
    } else {
      tarifTambah = null;
      catatan.push(
        `Jahit tambahan ${b.tambahM} m tidak ada di tabel tarif tambahan`,
      );
    }
  }

  let tarifTali = 0;
  if (b.tambahTali > 0) {
    if (t.TALI === null) {
      tarifTali = null;
      catatan.push("Tarif tali belum diisi");
    } else {
      tarifTali = round2(b.tambahTali * t.TALI);
    }
  }
  return { tarifPokok, tarifTambah, tarifTali, catatan };
};

/**
 * @param {object} p
 *  tarif: { hdr, hasil: [{jenis, tarif}], jahit: [{jenis, dari, tarif}],
 *           premi, status } (angka sudah Number)
 *  tglAwal, tglAkhir: 'YYYY-MM-DD'
 *  hariLibur: Set tanggal libur HRD (Minggu ditambahkan di sini)
 *  sumber: [{ tanggal, lhk, spk, nik, qty, panjang, lebar, tambahM, tambahTali }]
 *  karyawan: Map nik -> { nama, rekening, tglMasuk, sistemGaji }
 *  scan: Set `${nik}|${tanggal}`
 *  lembur: Map `${nik}|${tanggal}` -> { biasa, libur } (jam penuh, flag HRD diabaikan)
 *  pengecualian: Map nik -> { status, tglNaik }
 */
const hitungJahit = (p) => {
  const { tarif, tglAwal, tglAkhir } = p;
  const peringatan = [];
  const tanggalList = daftarTanggal(tglAwal, tglAkhir);
  const liburSet = himpunanLibur(tanggalList, p.hariLibur);
  const t = tarifHasil(tarif);
  const pokok = tabel(tarif, "POKOK");
  const tambah = tabel(tarif, "TAMBAHAN");

  if (pokok.length === 0) {
    peringatan.push("Tabel tarif pokok Jahit kosong di master tarif");
  }
  if (tanggalList.length !== 7) {
    peringatan.push(
      `Periode ${tanggalList.length} hari (normalnya 7 hari kerja). ` +
        (tarif.hdr.minHadirPremi > 0
          ? `Premi tetap butuh hadir minimal ${tarif.hdr.minHadirPremi} hari.`
          : `Premi butuh hadir di semua hari kerja efektif.`),
    );
  }

  // Siapa yang dibayar: tercatat di LHK Jahit dan Karyawan Borongan
  const semuaNikLhk = new Set(p.sumber.map((s) => s.nik));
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
    const st = statusKaryawan(tarif, p.pengecualian.get(nik), bulan, tglAwal);
    if (st.status !== "LAMA") {
      peringatan.push(
        `${k.nama} (${nik}) berstatus ${st.status}: upah harian karyawan baru Jahit ` +
          `belum dihitung, dibayar seperti karyawan lama`,
      );
    }
    infoOrang.set(nik, {
      ...st,
      status: "LAMA",
      faktorBorong: 1,
      faktorSubsidi: 0,
    });
  }

  // Baris per (tanggal, SPK, orang) dengan tarif per pcs
  const baris = [];
  const adaCatatan = new Set();
  for (const b of gabungBaris(p.sumber)) {
    if (!dibayar.has(b.nik)) {
      continue;
    }
    const nama = p.karyawan.get(b.nik).nama;
    const c = cariTarif(b, tarif, t, pokok, tambah);
    const lengkap =
      c.tarifPokok !== null && c.tarifTambah !== null && c.tarifTali !== null;
    const faktor = liburSet.has(b.tanggal) ? tarif.hdr.pengaliPoolLibur : 1;
    const dasar = lengkap ? c.tarifPokok + c.tarifTambah + c.tarifTali : 0;
    const tarifPcs = round2(dasar * faktor);
    const catatan = [...c.catatan];
    if (!lengkap && b.qty > 0) {
      catatan.push("baris tidak dibayar");
    }
    for (const msg of b.qty > 0 ? c.catatan : []) {
      const kunci = `${b.tanggal}|${b.spk}|${msg}`;
      if (!adaCatatan.has(kunci)) {
        adaCatatan.add(kunci);
        peringatan.push(`${b.tanggal} / ${b.spk}: ${msg}, baris tidak dibayar`);
      }
    }
    baris.push({
      tanggal: b.tanggal,
      lhk: [...b.lhk].join(", "),
      spk: b.spk,
      nik: b.nik,
      nama,
      qty: b.qty,
      panjang: b.panjang,
      lebar: b.lebar,
      tambahM: b.tambahM,
      tambahTali: b.tambahTali,
      tarifPokok: c.tarifPokok ?? 0,
      tarifTambah: c.tarifTambah ?? 0,
      tarifTali: c.tarifTali ?? 0,
      faktor,
      tarif: tarifPcs,
      nilai: round2(b.qty * tarifPcs),
      catatan: catatan.join("; "),
    });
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
    const lemburLiburHari = libur || hariSabtu(tgl);
    const barisHari = baris.filter((b) => b.tanggal === tgl);
    const nikLhk = [...new Set(barisHari.map((b) => b.nik))];
    const hadir = nikLhk.filter((n) => p.scan.has(`${n}|${tgl}`));
    for (const n of nikLhk) {
      const tt = total.get(n);
      tt.borong += barisHari
        .filter((b) => b.nik === n)
        .reduce((a, b) => a + b.nilai, 0);
      if (!p.scan.has(`${n}|${tgl}`)) {
        tt.tanpaScan.push(tgl);
      }
    }
    for (const n of hadir) {
      total.get(n).hadir += 1;
    }

    const pool = round2(barisHari.reduce((a, b) => a + b.nilai, 0));
    hari.push({
      tanggal: tgl,
      libur: libur ? 1 : 0,
      totalMeter: barisHari.reduce((a, b) => a + b.qty, 0),
      pengali: libur ? tarif.hdr.pengaliPoolLibur : 1,
      pool,
      jmlHadir: hadir.length,
      perOrang: hadir.length > 0 ? round2(pool / hadir.length) : 0,
    });

    for (const n of dibayar) {
      const ada = nikLhk.includes(n);
      const lem = p.lembur.get(`${n}|${tgl}`) || { biasa: 0, libur: 0 };
      const jamLembur = lem.biasa + lem.libur;
      if (!ada && jamLembur === 0) {
        continue;
      }
      const makan =
        jamLembur >= tarif.hdr.minJamLemburMakan && jamLembur > 0 ? 1 : 0;
      const tt = total.get(n);
      if (lemburLiburHari) {
        tt.jamLibur += jamLembur;
      } else {
        tt.jamBiasa += jamLembur;
      }
      tt.hariMakan += makan;
      hariOrang.push({
        nik: n,
        tanggal: tgl,
        adaLhk: ada ? 1 : 0,
        adaScan: p.scan.has(`${n}|${tgl}`) ? 1 : 0,
        hadir: hadir.includes(n) ? 1 : 0,
        libur: libur ? 1 : 0,
        lemburJam: lemburLiburHari ? 0 : jamLembur,
        lemburLibur: lemburLiburHari ? jamLembur : 0,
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
    const upahBorong = Math.round(tt.borong);
    const upahLembur = round2(
      tt.jamBiasa * tarif.hdr.lemburPerJam +
        tt.jamLibur * tarif.hdr.lemburPerJam * tarif.hdr.lemburPengaliLibur,
    );
    const uangMakan = round2(tt.hariMakan * tarif.hdr.uangMakan);
    const bruto = round2(upahBorong + upahLembur + uangMakan + premi);

    const catatan = [];
    if (tt.tanpaScan.length > 0) {
      catatan.push(`Ada di LHK tanpa scan: ${tt.tanpaScan.join(", ")}`);
      peringatan.push(
        `${k.nama} (${nik}) ada di LHK tanpa scan pada ${tt.tanpaScan.join(", ")}; ` +
          `hasil jahit tetap dibayar, hari itu tidak dihitung hadir`,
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
      upahBorong,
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
    totalMeter: baris.reduce((a, b) => a + b.qty, 0),
    bonusPool: 0,
    bonusSelisihMeter: 0,
    baris,
    hari,
    hariOrang,
    orang,
    peringatan,
  };
};

module.exports = { JENIS_HASIL_JAHIT, gabungBaris, hitungJahit };
