const { galat, fmtTgl, TANGGAL_MULAI_MUTASI } = require("./lhkCommon");
const {
  getLini,
  namaLini,
  liniSebelumnya,
  spkPunyaLhk,
  spkSudahSelesai,
  spkLamaMp13,
  ringkasDaftar,
} = require("./lhkLini");

const TABEL_SPK = "tspk";

// Gate Pemakaian Bahan: LHK sesudah Cetak tidak bisa dibuat bila ada hari Cetak
// SPK itu yang belum punya dokumen Pemakaian Bahan (diinput H+1).
const LINI_BUTUH_PEMAKAIAN = ["QUIRING", "JAHIT", "LIPAT", "KOLI"];
// Hanya hari Cetak mulai tanggal ini yang dituntut; sebelumnya dibebaskan.
const TANGGAL_MULAI_GATE_PEMAKAIAN = "2026-12-14";
// Saklar gate Pemakaian Bahan. false = tidak dicek (dilepas sementara 15 Des 2026).
const GATE_PEMAKAIAN_AKTIF = false;

// Hari Cetak yang sudah lewat (sebelum hari ini) harus sudah punya PMB.
// Cetak hari ini belum dituntut.
const pastikanPemakaianBahan = async (q, daftarSpk) => {
  if (!GATE_PEMAKAIAN_AKTIF || daftarSpk.length === 0) {
    return;
  }
  const [cetak] = await q.query(
    `SELECT DISTINCT d.lcd_spk_nomor AS spk,
            DATE_FORMAT(h.lch_tanggal, '%Y-%m-%d') AS tgl
     FROM tlhk_cetak_dtl d
     JOIN tlhk_cetak_hdr h ON h.lch_nomor = d.lcd_lch_nomor
     WHERE d.lcd_spk_nomor IN (?)
       AND h.lch_tanggal >= ? AND h.lch_tanggal < CURDATE()`,
    [daftarSpk, TANGGAL_MULAI_GATE_PEMAKAIAN],
  );
  if (cetak.length === 0) {
    return;
  }
  const [pmb] = await q.query(
    `SELECT DISTINCT c.lcd_spk_nomor AS spk,
            DATE_FORMAT(p.pmb_tanggal, '%Y-%m-%d') AS tgl
     FROM tpemakaian_bahan_hdr p
     JOIN tlhk_cetak_dtl c ON c.lcd_lch_nomor = p.pmb_lhk_nomor
     WHERE c.lcd_spk_nomor IN (?) AND p.pmb_tanggal >= ?`,
    [daftarSpk, TANGGAL_MULAI_GATE_PEMAKAIAN],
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

// SPK/MAP hanya boleh masuk LHK suatu lini bila sudah punya LHK di lini
// tepat sebelumnya (rantai MAP dan SPK berbeda: lihat RANTAI di lhkLini).
// Dikecualikan: lini pertama rantai, dan SPK/MAP lama (MP-13).
// Dipanggil di dalam transaksi (q = koneksi). nomorLhk diisi saat ubah:
// hanya SPK/MAP yang baru ditambahkan ke LHK itu yang diperiksa.
const pastikanRantaiLhk = async (
  q,
  { kodeLini, daftarSpk, nomorLhk = null },
) => {
  const lini = getLini(kodeLini);

  let kandidat = [...new Set(daftarSpk.map((n) => String(n).trim()))].filter(
    Boolean,
  );

  if (nomorLhk) {
    const [lama] = await q.query(
      `SELECT ${lini.kolom.spkDtl} AS spk
       FROM ${lini.S.T.dtl} WHERE ${lini.kolom.nomorDtl} = ?`,
      [nomorLhk],
    );
    const adaLama = new Set(lama.map((r) => String(r.spk).toUpperCase()));
    kandidat = kandidat.filter((n) => !adaLama.has(n.toUpperCase()));
  }
  if (kandidat.length === 0) {
    return;
  }

  // Yang ada di tspk = SPK, selebihnya MAP (sumbernya sudah divalidasi form)
  const [spkRows] = await q.query(
    `SELECT spk_nomor FROM ${TABEL_SPK} WHERE spk_nomor IN (?)`,
    [kandidat],
  );
  const adaSpk = new Set(spkRows.map((r) => String(r.spk_nomor).toUpperCase()));
  if (LINI_BUTUH_PEMAKAIAN.includes(kodeLini)) {
    await pastikanPemakaianBahan(
      q,
      kandidat.filter((n) => adaSpk.has(n.toUpperCase())),
    );
  }

  // Kelompokkan per lini sebelumnya (MAP dan SPK bisa beda)
  const perLini = new Map();
  for (const n of kandidat) {
    const sebelum = liniSebelumnya(
      kodeLini,
      adaSpk.has(n.toUpperCase()) ? "SPK" : "MAP",
    );
    if (!sebelum) {
      continue;
    }
    if (!perLini.has(sebelum)) {
      perLini.set(sebelum, []);
    }
    perLini.get(sebelum).push(n);
  }
  if (perLini.size === 0) {
    return;
  }

  const lama = await spkLamaMp13(
    q,
    [...perLini.values()].flat(),
    TANGGAL_MULAI_MUTASI,
  );

  for (const [kodeSebelum, daftar] of perLini) {
    const perlu = daftar.filter((n) => !lama.has(n.toUpperCase()));
    if (perlu.length === 0) {
      continue;
    }
    const nama = namaLini(kodeSebelum);

    const ada = await spkPunyaLhk(q, kodeSebelum, perlu);
    const belum = perlu.filter((n) => !ada.has(n.toUpperCase()));
    if (belum.length > 0) {
      throw galat(
        `SPK/MAP ${ringkasDaftar(belum)} belum punya LHK ${nama}. ` +
          `Buat LHK ${nama} terlebih dahulu.`,
      );
    }

    const selesai = await spkSudahSelesai(q, kodeSebelum, perlu);
    const belumSelesai = perlu.filter((n) => !selesai.has(n.toUpperCase()));
    if (belumSelesai.length > 0) {
      throw galat(
        `LHK ${nama} untuk SPK/MAP ${ringkasDaftar(belumSelesai)} belum DONE. ` +
          `Selesaikan LHK ${nama} terlebih dahulu.`,
      );
    }
  }
};

// Gate di luar LHK (mis. BAST MAP): MAP wajib sudah punya LHK di lini tertentu.
// MAP lama (MP-13) dikecualikan, sama seperti gate rantai.
const pastikanMapPunyaLhk = async (q, { kodeLini, nomor }) => {
  const no = String(nomor).trim();
  const lama = await spkLamaMp13(q, [no], TANGGAL_MULAI_MUTASI);
  if (lama.has(no.toUpperCase())) {
    return;
  }
  const ada = await spkPunyaLhk(q, kodeLini, [no]);
  if (!ada.has(no.toUpperCase())) {
    const nama = namaLini(kodeLini);
    throw galat(
      `MAP ${no} belum punya LHK ${nama}. Buat LHK ${nama} terlebih dahulu.`,
    );
  }
};

// Gate di luar LHK (mis. STBJ Spanduk): daftar SPK/MAP yang BELUM punya LHK di
// lini tertentu. Tidak melempar error supaya pemanggil bisa memilih peringatan
// atau blokir. SPK/MAP lama (MP-13) dikecualikan, sama seperti gate rantai.
const spkTanpaLhk = async (q, { kodeLini, daftar }) => {
  const kandidat = [...new Set(daftar.map((n) => String(n).trim()))].filter(
    Boolean,
  );
  if (kandidat.length === 0) {
    return [];
  }
  const lama = await spkLamaMp13(q, kandidat, TANGGAL_MULAI_MUTASI);
  const perlu = kandidat.filter((n) => !lama.has(n.toUpperCase()));
  if (perlu.length === 0) {
    return [];
  }
  const ada = await spkPunyaLhk(q, kodeLini, perlu);
  return perlu.filter((n) => !ada.has(n.toUpperCase()));
};

module.exports = { pastikanRantaiLhk, pastikanMapPunyaLhk, spkTanpaLhk };
