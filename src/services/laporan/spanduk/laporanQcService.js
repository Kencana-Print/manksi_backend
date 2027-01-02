const db = require("../../../config/database");
const {
  galat,
  bolehLihatSemuaCabang,
  cabangUser,
} = require("../../spanduk/lhk/lhkCommon");
const { ambilNamaSpk } = require("../../spanduk/inputQcService");

// Laporan Quality Control Spanduk P02 (pengganti ufrmlapqc Delphi).
// Satu baris per SPK/MAP x butir penilaian, kolom H1..H31 untuk satu bulan.
//
// Aturan (keputusan user 2 Jan 2027):
//  - Periode harus di bulan dan tahun yang sama (seperti Delphi).
//  - Nilai satu sel (SPK, butir, tanggal) = RATA-RATA bila ada lebih dari satu
//    penilaian (Delphi menjumlah, sehingga double-save terhitung dua kali).
//  - Jumlah = jumlah sel; Rata = rata-rata sel yang ada (0 ikut dihitung,
//    seperti Delphi; butir 1-7 tidak pernah 0).
//  - Nilai SPK = rata-rata sel bernilai > 0 pada butir selain Komplain, hanya
//    dalam periode laporan. Komplain tidak ikut (Delphi memasukkannya).
//  - Komplain = butir ber-Nilai Standar 0 di master (keparahan, sementara).
//  - Target = Nilai Standar dari master (Delphi: 4 untuk semua butir).
//  - Non-superadmin hanya melihat penilaian cabangnya (seperti browse).
const T = {
  hdr: "tqc_head",
  dtl: "tqc_det",
  master: "tqc_ms_nilai",
};
const DIVISI_SPANDUK = 1;
const REGEX_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

const bulat2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

const cekPeriode = (tglAwal, tglAkhir) => {
  if (!REGEX_TANGGAL.test(String(tglAwal || ""))) {
    throw galat("Tanggal awal tidak valid (format YYYY-MM-DD)", "badRequest");
  }
  if (!REGEX_TANGGAL.test(String(tglAkhir || ""))) {
    throw galat("Tanggal akhir tidak valid (format YYYY-MM-DD)", "badRequest");
  }
  if (tglAwal > tglAkhir) {
    throw galat(
      "Tanggal awal tidak boleh lebih besar dari tanggal akhir",
      "badRequest",
    );
  }
  if (tglAwal.slice(0, 7) !== tglAkhir.slice(0, 7)) {
    throw galat("Periode harus di bulan dan tahun yang sama", "badRequest");
  }
};

const jumlahHariBulan = (tgl) => {
  const [y, m] = tgl.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

const rataRata = (daftar) =>
  daftar.length === 0
    ? 0
    : bulat2(daftar.reduce((a, b) => a + b, 0) / daftar.length);

const getLaporan = async (tglAwal, tglAkhir, user) => {
  cekPeriode(tglAwal, tglAkhir);

  let sqlCabang = "";
  const paramCabang = [];
  if (!bolehLihatSemuaCabang(user)) {
    sqlCabang = "AND UPPER(TRIM(h.th_gdg_kode)) = ?";
    paramCabang.push(cabangUser(user));
  }

  const [sel] = await db.query(
    `SELECT h.th_spk_nomor AS Nomor_SPK,
            d.td_no AS No_Butir,
            d.TD_NAMA AS Butir,
            DAY(h.th_tanggal) AS Hari,
            AVG(d.td_nilai) * 1e0 AS Nilai
     FROM ${T.hdr} h
     JOIN ${T.dtl} d ON d.TD_TH_NOMOR = h.th_nomor
     WHERE h.th_tanggal BETWEEN ? AND ?
     ${sqlCabang}
     GROUP BY h.th_spk_nomor, d.td_no, d.TD_NAMA, DAY(h.th_tanggal)`,
    [tglAwal, tglAkhir, ...paramCabang],
  );

  const [master] = await db.query(
    `SELECT \`no\` AS No, target AS Target
     FROM ${T.master} WHERE divisi = ?`,
    [DIVISI_SPANDUK],
  );
  const target = new Map(master.map((m) => [Number(m.No), Number(m.Target)]));

  const namaSpk = await ambilNamaSpk(sel.map((r) => r.Nomor_SPK));
  const hariBulan = jumlahHariBulan(tglAwal);

  // Kelompokkan: SPK -> butir -> sel per hari
  const perSpk = new Map();
  const perButir = new Map();
  for (const r of sel) {
    const no = Number(r.No_Butir);
    const nilai = Number(r.Nilai);
    const hari = Number(r.Hari);

    if (!perSpk.has(r.Nomor_SPK)) perSpk.set(r.Nomor_SPK, new Map());
    const butirSpk = perSpk.get(r.Nomor_SPK);
    const kunci = `${no}|${r.Butir}`;
    if (!butirSpk.has(kunci)) {
      butirSpk.set(kunci, { No: no, Butir: r.Butir, hari: new Map() });
    }
    butirSpk.get(kunci).hari.set(hari, nilai);

    if (!perButir.has(no)) perButir.set(no, { Butir: r.Butir, sel: [] });
    perButir.get(no).sel.push(nilai);
  }

  const adalahKomplain = (no) => target.get(no) === 0;

  const baris = [];
  const urutSpk = [...perSpk.keys()].sort();
  for (const spk of urutSpk) {
    const butirSpk = [...perSpk.get(spk).values()].sort((a, b) => a.No - b.No);

    const untukNilai = [];
    butirSpk.forEach((b) => {
      if (!adalahKomplain(b.No)) {
        b.hari.forEach((v) => {
          if (v > 0) untukNilai.push(v);
        });
      }
    });
    const nilaiSpk = rataRata(untukNilai);

    for (const b of butirSpk) {
      const nilaiHari = [...b.hari.values()];
      const row = {
        Nomor_SPK: spk,
        Nama_SPK: namaSpk.get(spk) ?? "",
        No_Butir: b.No,
        Butir: `${b.No}. ${b.Butir}`,
        Target: target.has(b.No) ? target.get(b.No) : null,
        Komplain: adalahKomplain(b.No),
        Jumlah: bulat2(nilaiHari.reduce((a, c) => a + c, 0)),
        Rata: rataRata(nilaiHari),
        Nilai_SPK: nilaiSpk,
      };
      for (let h = 1; h <= 31; h += 1) {
        row[`H${h}`] = b.hari.has(h) ? bulat2(b.hari.get(h)) : null;
      }
      baris.push(row);
    }
  }

  const ringkasan = [...perButir.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([no, v]) => ({
      No_Butir: no,
      Butir: v.Butir,
      Target: target.has(no) ? target.get(no) : null,
      Komplain: adalahKomplain(no),
      Rata: rataRata(v.sel),
      Jumlah_Sel: v.sel.length,
    }));

  return {
    Periode: { TglAwal: tglAwal, TglAkhir: tglAkhir, JumlahHari: hariBulan },
    Jumlah_SPK: urutSpk.length,
    Baris: baris,
    Ringkasan: ringkasan,
  };
};

module.exports = { getLaporan };