const { galat, adalahSuperadmin, fmtTgl } = require("./lhkCommon");
const {
  DAFTAR_LINI,
  namaLini,
  liniBerikutnyaSemua,
  spkPunyaLhk,
  ringkasDaftar,
} = require("./lhkLini");

const TABEL_SPK = "tspk";

// Pemakai di luar rantai LHK: lini -> tabel lain yang merujuk SPK/MAP-nya.
// LHK lini itu terkunci bila salah satu SPK/MAP di dalamnya ada di tabel tersebut.
const PEMAKAI_NON_LHK = {
  PROOF: {
    tabel: "tkesesuaianmap",
    kolom: "mspk_nomor",
    nama: "BAST MAP",
  },
};

// Lini yang mengunci LHK-nya di luar urutan rantai. Hapus Plankan bukan syarat
// Afdruk, tetapi plangkan-nya disalin ke Afdruk saat simpan, jadi LHK Hapus
// Plankan tidak boleh diubah/dihapus setelah MAP-nya punya LHK Afdruk.
const KUNCI_TAMBAHAN = {
  MAP: { HAPUS_PLANKAN: ["AFDRUK"] },
  SPK: { HAPUS_PLANKAN: ["AFDRUK"] },
};

// Gate Pemakaian Bahan: LHK sesudah Cetak (Quiring, Jahit, Lipat, Koli) tidak
// bisa dibuat bila ada hari Cetak SPK itu yang belum punya Pemakaian Bahan.
// Hari Cetak mulai tanggal ini yang dihitung; sebelumnya dibebaskan.
const TANGGAL_MULAI_GATE_PEMAKAIAN = "2026-12-14";

// Pemakaian Bahan diinput H+1: hari Cetak yang sudah lewat (sebelum hari ini)
// harus sudah punya dokumen Pemakaian Bahan. Hari ini sendiri belum dituntut.
// Hanya untuk LHK baru; superadmin dibebaskan.
const pastikanPemakaianBahanSudahDiinput = async (q, { daftarSpk, user }) => {
  if (adalahSuperadmin(user)) {
    return;
  }
  const spk = [...new Set(daftarSpk.map((n) => String(n).trim()))].filter(
    Boolean,
  );
  if (spk.length === 0) {
    return;
  }

  const [cetak] = await q.query(
    `SELECT DISTINCT d.lcd_spk_nomor AS spk,
            DATE_FORMAT(h.lch_tanggal, '%Y-%m-%d') AS tgl
     FROM tlhk_cetak_dtl d
     JOIN tlhk_cetak_hdr h ON h.lch_nomor = d.lcd_lch_nomor
     WHERE d.lcd_spk_nomor IN (?)
       AND h.lch_tanggal >= ? AND h.lch_tanggal < CURDATE()`,
    [spk, TANGGAL_MULAI_GATE_PEMAKAIAN],
  );
  if (cetak.length === 0) {
    return;
  }

  const [pmb] = await q.query(
    `SELECT pmb_spk_nomor AS spk, DATE_FORMAT(pmb_tanggal, '%Y-%m-%d') AS tgl
     FROM tpemakaian_bahan_hdr
     WHERE pmb_spk_nomor IN (?) AND pmb_tanggal >= ?`,
    [spk, TANGGAL_MULAI_GATE_PEMAKAIAN],
  );
  const sudah = new Set(pmb.map((r) => `${r.spk}|${r.tgl}`));

  const kurang = cetak
    .filter((r) => !sudah.has(`${r.spk}|${r.tgl}`))
    .sort((a, b) => a.spk.localeCompare(b.spk) || a.tgl.localeCompare(b.tgl))
    .map((r) => `${r.spk} (${fmtTgl(r.tgl)})`);
  if (kurang.length > 0) {
    throw galat(
      `Pemakaian Bahan belum diinput: ${ringkasDaftar(kurang)}. ` +
        `Input dulu di menu Pemakaian Bahan (H+1 dari tanggal Cetak).`,
    );
  }
};

// Turunan LHK: SPK/MAP di LHK ini yang sudah punya LHK di lini berikutnya (atau
// pemakai non-LHK). Mengembalikan daftar temuan, tidak melempar error. Dipakai
// kunci hapus (di bawah) dan log ubah. Lini dikenali dari tabel + kolom nomor
// detail yang sama dengan yang dipakai buatPembantuLhk.
const cariTurunanRantai = async (q, { tabelDtl, kolomNomorDtl, nomor }) => {
  const lini = DAFTAR_LINI.find(
    (l) => l.S.T.dtl === tabelDtl && l.kolom.nomorDtl === kolomNomorDtl,
  );
  if (!lini) {
    return { kodeLini: null, temuan: [] };
  }

  const [isi] = await q.query(
    `SELECT DISTINCT d.${lini.kolom.spkDtl} AS spk
     FROM ${lini.S.T.dtl} d
     WHERE d.${lini.kolom.nomorDtl} = ?${
       lini.filterDtl ? ` AND ${lini.filterDtl}` : ""
     }`,
    [nomor],
  );
  const daftar = isi.map((r) => String(r.spk).trim()).filter(Boolean);
  if (daftar.length === 0) {
    return { kodeLini: lini.kode, temuan: [] };
  }

  // Yang ada di tspk = SPK, selebihnya MAP (sama seperti gate pembuatan)
  const [spkRows] = await q.query(
    `SELECT spk_nomor FROM ${TABEL_SPK} WHERE spk_nomor IN (?)`,
    [daftar],
  );
  const adaSpk = new Set(spkRows.map((r) => String(r.spk_nomor).toUpperCase()));

  const perBerikut = new Map();
  for (const n of daftar) {
    const jenis = adaSpk.has(n.toUpperCase()) ? "SPK" : "MAP";
    const berikutnya = [
      ...liniBerikutnyaSemua(lini.kode, jenis),
      ...(KUNCI_TAMBAHAN[jenis]?.[lini.kode] ?? []),
    ];
    for (const berikut of berikutnya) {
      if (!perBerikut.has(berikut)) {
        perBerikut.set(berikut, []);
      }
      perBerikut.get(berikut).push(n);
    }
  }

  const temuan = [];
  for (const [kodeBerikut, daftarBerikut] of perBerikut) {
    const ada = await spkPunyaLhk(q, kodeBerikut, daftarBerikut);
    const terkunci = daftarBerikut.filter((n) => ada.has(n.toUpperCase()));
    if (terkunci.length > 0) {
      temuan.push(
        `SPK/MAP ${ringkasDaftar(terkunci)} sudah punya LHK ${namaLini(kodeBerikut)}`,
      );
    }
  }

  const pemakai = PEMAKAI_NON_LHK[lini.kode];
  if (pemakai) {
    const [rows] = await q.query(
      `SELECT DISTINCT ${pemakai.kolom} AS nomor
       FROM ${pemakai.tabel}
       WHERE ${pemakai.kolom} IN (?)`,
      [daftar],
    );
    if (rows.length > 0) {
      temuan.push(
        `MAP ${ringkasDaftar(rows.map((r) => String(r.nomor)))} sudah punya ${pemakai.nama}`,
      );
    }
  }

  return { kodeLini: lini.kode, temuan };
};

// Kunci HAPUS (pengganti MP-6/MP-14): LHK tidak boleh dihapus bila salah satu
// SPK/MAP di dalamnya sudah punya LHK di lini berikutnya. Mengubah LHK tidak
// dikunci lagi; perubahannya dicatat di tlhk_log_ubah (lihat lhkCommon).
// Superadmin dibebaskan.
const pastikanTidakTerkunciRantai = async (
  q,
  { tabelDtl, kolomNomorDtl, nomor, user },
) => {
  if (adalahSuperadmin(user)) {
    return;
  }
  const { temuan } = await cariTurunanRantai(q, {
    tabelDtl,
    kolomNomorDtl,
    nomor,
  });
  if (temuan.length > 0) {
    throw galat(`LHK ${nomor} tidak bisa dihapus: ${temuan[0]}.`);
  }
};

module.exports = {
  pastikanTidakTerkunciRantai,
  cariTurunanRantai,
  pastikanPemakaianBahanSudahDiinput,
  TANGGAL_MULAI_GATE_PEMAKAIAN,
};
