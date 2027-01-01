const db = require("../../../config/database");
const {
  galat,
  teks,
  norm,
  parseTanggal,
  adalahSuperadmin,
  cabangUser,
  bolehPotongStok,
} = require("./lhkCommon");
const {
  T,
  sqlLewatBatas,
  cekTutupBuku,
  pastikanPabrik,
} = require("./lhkTintaShared");
const { ambilHargaBerlaku } = require("../daftar/hargaObatService");
const {
  KODE_OBAT_PROOF,
  BARIS_RESEP_PROOF,
  RESEP_TANPA_MASTER,
  SATUAN_RESEP,
} = require("./lhkProofResep");

const PREFIX_NOMOR = "LHK-T";
const NOMOR_LOCK = "lhk_tinta_nomor";
const MAKS_QTY = 9999999999.9999; // decimal(14,4)
const MAKS_LOKASI_STOK = 3; // mst_cab char(3)
const JUMLAH_KOLOM_RESEP = 10; // sama dengan jumlah kolom warna LHK Proof (U1..U10)

// Tabel Proof dan matriks resep (milik Tinta)
const TP = {
  proofHdr: "tlhk_proof_hdr",
  proofDtl: "tlhk_proof_dtl",
  resepWarna: "tlhk_tinta_resep_warna",
  resepIsi: "tlhk_tinta_resep_isi",
};

// Master obat = tgarmen_brg jenis OBAT kategori SPANDUK
const JENIS_OBAT = "OBAT";
const KTG_SPANDUK = "SPANDUK";

// Sama dengan LHK Proof: total dalam satuan master (KG atau LITER);
// 1 ons = 0,1 dan 1 gram = 0,001
const FAKTOR_ONS = 0.1;
const FAKTOR_GRAM = 0.001;

const upper = (v) =>
  String(v ?? "")
    .trim()
    .toUpperCase();
const round4 = (n) => Math.round(n * 10000) / 10000;

// --- util ---
// Kosong dianggap 0; maks 4 desimal
const angkaInput = (v, label) => {
  const s = teks(v);
  if (s === "") {
    return 0;
  }
  if (!/^\d+(\.\d{1,4})?$/.test(s)) {
    throw galat(
      `${label} harus angka 0 atau lebih (maks 4 desimal, desimal pakai titik)`,
    );
  }
  return Number(s);
};

// Lokasi dikunci ke cabang user (kecuali superadmin)
const pastikanLokasiUser = (pabrik, user) => {
  if (adalahSuperadmin(user)) {
    return;
  }
  const cab = cabangUser(user);
  if (norm(pabrik) !== cab) {
    throw galat(`Lokasi harus sesuai cabang Anda (${cab})`, "forbidden");
  }
};

// LHK Tinta yang sudah ada: milik cabang user (kecuali superadmin)
const pastikanTintaDiCabang = (pabrik, user) => {
  if (!adalahSuperadmin(user) && norm(pabrik) !== cabangUser(user)) {
    throw galat("LHK Tinta ini bukan milik cabang Anda", "forbidden");
  }
};

// mst_cab char(3): kode lokasi lebih panjang membuat trigger stok gagal
const pastikanLokasiStok = (pabrik, potongStok) => {
  if (potongStok && pabrik.length > MAKS_LOKASI_STOK) {
    throw galat(
      `Kode lokasi maksimal ${MAKS_LOKASI_STOK} karakter bila ada pemakaian obat`,
    );
  }
};

// Urutan baris mengikuti daftar tetap
const urutDaftar = (kode) => {
  const i = KODE_OBAT_PROOF.indexOf(kode);
  return i < 0 ? KODE_OBAT_PROOF.length : i;
};

// --- validasi payload ---
// Resep: Body.Resep_Matriks = { Baris: [{ Kode, Qty: [gram per kolom warna] }] }.
// Kolom warna tidak dikirim klien: diturunkan dari LHK Proof. Hanya sel > 0 dipakai.
const siapkanResepBaris = (body, modeProof) => {
  const baris = Array.isArray(body?.Resep_Matriks?.Baris)
    ? body.Resep_Matriks.Baris
    : [];
  const sudah = new Set();
  const hasil = [];
  baris.forEach((b, i) => {
    const kode = upper(b?.Kode);
    if (!BARIS_RESEP_PROOF.includes(kode)) {
      throw galat(
        `Resep baris ${i + 1}: ${kode || "(kosong)"} tidak ada dalam daftar resep`,
      );
    }
    if (sudah.has(kode)) {
      throw galat(`Resep baris ${i + 1}: ${kode} muncul lebih dari sekali`);
    }
    sudah.add(kode);
    const qty = (Array.isArray(b.Qty) ? b.Qty : []).map((v, k) => {
      const label = `Resep ${kode} kolom ${k + 1}`;
      const n = round4(angkaInput(v, label));
      if (n > MAKS_QTY) {
        throw galat(`${label}: jumlah terlalu besar`);
      }
      return n;
    });
    if (qty.some((n) => n > 0)) {
      hasil.push({ kode, qty });
    }
  });
  if (hasil.length > 0 && !modeProof) {
    throw galat("Resep hanya untuk LHK Tinta yang merujuk LHK Proof");
  }
  return hasil;
};

// Ringkasan per SPK/MAP (rumus Excel LPO): Pembuatan dan Sisa diinput (satu angka,
// kg/ltr). AIR = Pembuatan dikurangi jumlah semua obat, jadi tidak disimpan dan
// tidak dikirim klien. Tiap SPK/MAP yang punya obat wajib punya Pembuatan > 0.
const siapkanRingkasan = (body, bahan) => {
  const daftar = Array.isArray(body?.Ringkasan) ? body.Ringkasan : [];
  const peta = new Map();
  daftar.forEach((r, i) => {
    const label = `Ringkasan ${i + 1}`;
    const spk = norm(r?.Nomor_SPK);
    if (!spk) {
      throw galat(`${label}: nomor SPK/MAP wajib diisi`);
    }
    if (peta.has(spk)) {
      throw galat(`${label}: SPK/MAP ${spk} muncul lebih dari sekali`);
    }
    const pembuatan = round4(angkaInput(r?.Pembuatan, `${label}: Pembuatan`));
    const sisa = round4(angkaInput(r?.Sisa, `${label}: Sisa`));
    if (pembuatan > MAKS_QTY || sisa > MAKS_QTY) {
      throw galat(`${label}: jumlah terlalu besar`);
    }
    peta.set(spk, { spk, pembuatan, sisa });
  });

  const hasil = [];
  for (const spk of new Set(bahan.map((b) => b.spk))) {
    const r = peta.get(spk);
    if (!r || r.pembuatan <= 0) {
      throw galat(`SPK/MAP ${spk}: Pembuatan wajib diisi`);
    }
    const jumlahObat = round4(
      bahan.filter((b) => b.spk === spk).reduce((a, b) => a + b.qty, 0),
    );
    if (jumlahObat > r.pembuatan) {
      throw galat(
        `SPK/MAP ${spk}: jumlah obat (${jumlahObat}) melebihi Pembuatan (${r.pembuatan}), AIR menjadi minus`,
      );
    }
    if (r.sisa > r.pembuatan) {
      throw galat(`SPK/MAP ${spk}: Sisa melebihi Pembuatan`);
    }
    hasil.push(r);
  }
  const asing = [...peta.keys()].find((k) => !hasil.some((h) => h.spk === k));
  if (asing) {
    throw galat(`Ringkasan SPK/MAP ${asing}: tidak punya pemakaian obat`);
  }
  return hasil;
};

// Rumus Excel LPO: Persen = jumlah / Pembuatan; Sisa obat = Persen x Sisa SPK;
// Aktual pakai = jumlah - Sisa obat. Tidak disimpan, dihitung tiap dibaca.
const round6 = (n) => Math.round(n * 1000000) / 1000000;
const hitungObat = (jumlah, pembuatan, sisa) => {
  const persen = pembuatan > 0 ? jumlah / pembuatan : 0;
  const sisaObat = persen * sisa;
  return {
    Persen: round6(persen),
    Sisa_Obat: round6(sisaObat),
    Aktual: round6(jumlah - sisaObat),
  };
};

// Body: { Tanggal, Kode_Pabrik, Nomor_Proof | Nomor_Cetak,
//         Bahan: [{ Kode_Bahan, Kg, Ons, Gram }],
//         Ringkasan: [{ Nomor_SPK, Pembuatan, Sisa }],
//         Resep_Matriks: { Baris: [{ Kode, Qty: [...] }] } }
// Rujukan: tepat satu dari Nomor_Proof (sampel/MAP) atau Nomor_Cetak (massal).
const siapkanData = (body = {}) => {
  const tanggal = parseTanggal(body.Tanggal);

  const pabrik = teks(body.Kode_Pabrik);
  if (!pabrik) {
    throw galat("Lokasi wajib diisi");
  }
  if (pabrik.length > 10) {
    throw galat("Kode lokasi maksimal 10 karakter");
  }

  const nomorCetak = teks(body.Nomor_Cetak);
  const nomorProof = teks(body.Nomor_Proof);
  if (!nomorCetak && !nomorProof) {
    throw galat(
      "Isi salah satu: Nomor LHK Proof (sampel/MAP) atau Nomor LHK Cetak (produksi massal)",
    );
  }
  if (nomorCetak && nomorProof) {
    throw galat(
      "Pilih salah satu rujukan: LHK Proof atau LHK Cetak, jangan keduanya",
    );
  }
  if (nomorCetak.length > 20) {
    throw galat("Nomor LHK Cetak maksimal 20 karakter");
  }
  if (nomorProof.length > 20) {
    throw galat("Nomor LHK Proof maksimal 20 karakter");
  }

  const daftar = Array.isArray(body.Bahan) ? body.Bahan : [];
  if (daftar.length === 0) {
    throw galat("Minimal satu pemakaian obat harus diisi");
  }

  const sudah = new Set();
  const bahan = daftar
    .map((t, i) => {
      const label = `Bahan ${i + 1}`;
      const kode = upper(t?.Kode_Bahan);
      if (!kode) {
        throw galat(`${label}: bahan wajib dipilih`);
      }
      if (kode.length > 20) {
        throw galat(`${label}: kode bahan maksimal 20 karakter`);
      }
      const qty = round4(
        angkaInput(t?.Kg, `${label}: KG/LTR`) +
          angkaInput(t?.Ons, `${label}: Ons`) * FAKTOR_ONS +
          angkaInput(t?.Gram, `${label}: Gram`) * FAKTOR_GRAM,
      );
      if (qty > MAKS_QTY) {
        throw galat(`${label}: jumlah terlalu besar`);
      }
      if (qty === 0) {
        return null; // baris kosong dibuang, seperti LHK Proof
      }
      const spk = norm(t?.Nomor_SPK);
      if (!spk) {
        throw galat(`${label}: nomor SPK/MAP wajib diisi`);
      }
      if (spk.length > 20) {
        throw galat(`${label}: nomor SPK/MAP maksimal 20 karakter`);
      }
      const kunci = `${spk}|${kode}`;
      if (sudah.has(kunci)) {
        throw galat(`${label}: bahan ${kode} sudah ada untuk SPK/MAP ${spk}`);
      }
      sudah.add(kunci);
      return { spk, kode, qty };
    })
    .filter(Boolean);

  if (bahan.length === 0) {
    throw galat("Minimal satu pemakaian obat harus diisi");
  }
  const resep = siapkanResepBaris(body, nomorProof !== "");
  const ringkasan = siapkanRingkasan(body, bahan);
  return { tanggal, pabrik, nomorCetak, nomorProof, bahan, resep, ringkasan };
};

// LHK Cetak harus ada, milik cabang user, selokasi, dan tidak lebih baru dari
// tanggal Tinta. LHK Tinta baru ditolak bila LHK Cetak-nya pasif (menunggu
// atau ditolak approval); LHK Tinta yang sudah ada tetap bisa diubah.
// [KONFIRMASI] aturan pasif = default Claude 9 Nov (PRD #169).
const pastikanCetak = async (q, data, user, baru = false) => {
  const [rows] = await q.query(
    `SELECT DATE_FORMAT(lch_tanggal, '%Y-%m-%d') AS tgl,
            lch_pab_kode AS pabrik,
            lch_apv_status AS apv
     FROM ${T.cetakHdr} WHERE lch_nomor = ?`,
    [data.nomorCetak],
  );
  if (rows.length === 0) {
    throw galat(`LHK Cetak ${data.nomorCetak} tidak ditemukan`);
  }
  const c = rows[0];
  if (!adalahSuperadmin(user) && norm(c.pabrik) !== cabangUser(user)) {
    throw galat("LHK Cetak ini bukan milik cabang Anda", "forbidden");
  }
  if (norm(c.pabrik) !== norm(data.pabrik)) {
    throw galat(`Lokasi harus sama dengan lokasi LHK Cetak (${c.pabrik})`);
  }
  if (c.tgl && data.tanggal < c.tgl) {
    throw galat(
      `Tanggal tidak boleh lebih awal dari tanggal LHK Cetak (${c.tgl})`,
    );
  }
  if (baru && !["", "Y"].includes(String(c.apv ?? "").trim())) {
    throw galat(
      `LHK Cetak ${data.nomorCetak} belum disetujui (menunggu atau ditolak approval)`,
    );
  }
};

// LHK Proof harus ada, milik cabang user, selokasi, tidak lebih baru dari
// tanggal Tinta, dan belum dipakai LHK Tinta lain (1 Proof : 1 Tinta).
// nomorTinta = LHK Tinta yang sedang diubah (dikecualikan dari cek pemakaian).
// Dipanggil di dalam lock penomoran (create), jadi cek pemakaian aman balapan.
// [KONFIRMASI] aturan tanggal mengikuti LHK Cetak.
const pastikanProof = async (q, data, user, nomorTinta = "") => {
  const [rows] = await q.query(
    `SELECT DATE_FORMAT(lpr_tanggal, '%Y-%m-%d') AS tgl,
            lpr_pab_kode AS pabrik
     FROM ${TP.proofHdr} WHERE lpr_nomor = ?`,
    [data.nomorProof],
  );
  if (rows.length === 0) {
    throw galat(`LHK Proof ${data.nomorProof} tidak ditemukan`);
  }
  const p = rows[0];
  if (!adalahSuperadmin(user) && norm(p.pabrik) !== cabangUser(user)) {
    throw galat("LHK Proof ini bukan milik cabang Anda", "forbidden");
  }
  if (norm(p.pabrik) !== norm(data.pabrik)) {
    throw galat(`Lokasi harus sama dengan lokasi LHK Proof (${p.pabrik})`);
  }
  if (p.tgl && data.tanggal < p.tgl) {
    throw galat(
      `Tanggal tidak boleh lebih awal dari tanggal LHK Proof (${p.tgl})`,
    );
  }
  const [pakai] = await q.query(
    `SELECT lnt_nomor FROM ${T.hdr}
     WHERE lnt_lpr_nomor = ? AND lnt_nomor <> ? LIMIT 1`,
    [data.nomorProof, teks(nomorTinta)],
  );
  if (pakai.length > 0) {
    throw galat(
      `LHK Proof ${data.nomorProof} sudah dipakai LHK Tinta ${pakai[0].lnt_nomor}`,
    );
  }
};

// Kolom warna matriks resep = warna unik (tanpa beda huruf besar/kecil) di
// seluruh baris LHK Proof, urut nomor SPK/MAP lalu U1..U10. Lebih dari 10 ditolak.
const ambilKolomWarna = async (q, nomorProof) => {
  const [rows] = await q.query(
    `SELECT lprd_u1 AS u1, lprd_u2 AS u2, lprd_u3 AS u3, lprd_u4 AS u4,
            lprd_u5 AS u5, lprd_u6 AS u6, lprd_u7 AS u7, lprd_u8 AS u8,
            lprd_u9 AS u9, lprd_u10 AS u10
     FROM ${TP.proofDtl} WHERE lprd_lpr_nomor = ?
     ORDER BY lprd_spk_nomor`,
    [nomorProof],
  );
  const sudah = new Set();
  const kolom = [];
  for (const r of rows) {
    for (let i = 1; i <= 10; i += 1) {
      const nama = teks(r[`u${i}`]);
      if (nama && !sudah.has(nama.toUpperCase())) {
        sudah.add(nama.toUpperCase());
        kolom.push(nama);
      }
    }
  }
  if (kolom.length > JUMLAH_KOLOM_RESEP) {
    throw galat(
      `LHK Proof ${nomorProof} punya ${kolom.length} warna berbeda, maksimal ${JUMLAH_KOLOM_RESEP} untuk matriks resep`,
    );
  }
  return kolom;
};

// Sel resep > 0 -> [kode, kolom(1..n), qty]; kolom di luar warna Proof ditolak
const susunIsiResep = (kolom, resep) => {
  const isi = [];
  for (const b of resep) {
    b.qty.forEach((n, k) => {
      if (n <= 0) {
        return;
      }
      if (k >= kolom.length) {
        throw galat(
          `Resep ${b.kode} kolom ${k + 1}: LHK Proof hanya punya ${kolom.length} warna`,
        );
      }
      isi.push([b.kode, k + 1, n]);
    });
  }
  return isi;
};

// Master per kode, semua jenis (untuk mendeteksi kode ganda antar jenis)
const bacaMaster = async (q, daftarKode) => {
  const peta = new Map();
  if (daftarKode.length === 0) {
    return peta;
  }
  const [rows] = await q.query(
    `SELECT brg_kode, brg_nama, brg_satuan, brg_aktif, brg_ktg, brg_jenis
     FROM ${T.garmenBrg} WHERE brg_kode IN (?)`,
    [daftarKode],
  );
  for (const r of rows) {
    const k = upper(r.brg_kode);
    peta.set(k, [...(peta.get(k) ?? []), r]);
  }
  return peta;
};

// Stok per Lokasi; pemakaian LHK itu sendiri (nomor) dikecualikan supaya
// peringatan stok kurang tidak menghitungnya dua kali. null bila lokasi kosong.
const ambilStok = async (q, daftarKode, cab, nomor) => {
  if (!cab || daftarKode.length === 0) {
    return null;
  }
  const [rows] = await q.query(
    `SELECT mst_brg_kode AS kode,
            SUM(IFNULL(mst_stok_in, 0) - IFNULL(mst_stok_out, 0)) AS stok
     FROM ${T.stokObat}
     WHERE mst_aktif = 'Y' AND mst_cab = ? AND mst_brg_kode IN (?)
       AND IFNULL(mst_noreferensi, '') <> ?
     GROUP BY mst_brg_kode`,
    [cab, daftarKode, teks(nomor)],
  );
  return new Map(rows.map((r) => [upper(r.kode), Number(r.stok) || 0]));
};

// Tiap obat harus milik SPK/MAP yang ada di rujukan (LHK Proof/Cetak), dan
// tiap SPK/MAP di rujukan wajib punya minimal satu baris obat.
const pastikanBahanPerSpk = async (q, data) => {
  const modeProof = data.nomorProof !== "";
  const detail = modeProof
    ? await ambilDetailProof(q, data.nomorProof)
    : await ambilDetailCetak(q, data.nomorCetak);
  const rujukan = modeProof
    ? `LHK Proof ${data.nomorProof}`
    : `LHK Cetak ${data.nomorCetak}`;

  const daftar = new Set(detail.map((d) => norm(d.Nomor_SPK)));
  const asing = data.bahan.find((b) => !daftar.has(b.spk));
  if (asing) {
    throw galat(`SPK/MAP ${asing.spk} tidak ada di ${rujukan}`);
  }
  const terisi = new Set(data.bahan.map((b) => b.spk));
  const kosong = [...daftar].filter((s) => !terisi.has(s));
  if (kosong.length > 0) {
    throw galat(
      `SPK/MAP ${kosong.slice(0, 5).join(", ")}: minimal satu pemakaian obat harus diisi`,
    );
  }
};

// Obat harus di daftar tetap, tunggal di master, jenis OBAT kategori SPANDUK,
// dan aktif. Obat yang sudah tercatat di LHK ini (sudahAda) tetap boleh walau
// belakangan dinonaktifkan atau keluar dari daftar. Hasil: baris siap simpan.
const validasiBahan = async (q, bahan, sudahAda = new Set()) => {
  const master = await bacaMaster(q, [...new Set(bahan.map((b) => b.kode))]);
  return bahan
    .map((b, i) => {
      const label = `Bahan ${i + 1}`;
      if (!KODE_OBAT_PROOF.includes(b.kode) && !sudahAda.has(b.kode)) {
        throw galat(
          `${label}: bahan ${b.kode} tidak ada dalam daftar pemakaian obat`,
        );
      }
      const baris = master.get(b.kode) ?? [];
      if (baris.length === 0) {
        throw galat(`${label}: ${b.kode} tidak ada di master barang`);
      }
      if (baris.length > 1) {
        throw galat(
          `${label}: kode ${b.kode} ada di lebih dari satu jenis barang, hubungi admin master`,
        );
      }
      const m = baris[0];
      if (
        upper(m.brg_jenis) !== JENIS_OBAT ||
        upper(m.brg_ktg) !== KTG_SPANDUK
      ) {
        throw galat(`${label}: ${b.kode} bukan obat spanduk`);
      }
      if (upper(m.brg_aktif) !== "Y" && !sudahAda.has(b.kode)) {
        throw galat(`${label}: bahan ${b.kode} sudah tidak aktif`);
      }
      return {
        spk: b.spk,
        kode: b.kode,
        qty: b.qty,
        satuan: String(m.brg_satuan ?? "").trim() || null,
      };
    })
    .sort(
      (a, b) =>
        a.spk.localeCompare(b.spk) || urutDaftar(a.kode) - urutDaftar(b.kode),
    );
};

// Hapus lalu isi ulang. Trigger membalik stok saat DELETE dan memotong saat
// INSERT, jadi header harus sudah ditulis/di-update sebelum fungsi ini.
// ltb_qty_input/ltb_satuan_input tidak dipakai lagi (input = KG/Ons/Gram),
// diisi salinan total dan satuan master supaya kolom lama tetap valid.
const simpanBahan = async (conn, nomor, hasil, potongStok) => {
  await conn.query(`DELETE FROM ${T.bahan} WHERE ltb_lnt_nomor = ?`, [nomor]);
  await conn.query(
    `INSERT INTO ${T.bahan}
       (ltb_lnt_nomor, ltb_spk_nomor, ltb_brg_kode, ltb_qty_input,
        ltb_satuan_input, ltb_qty, ltb_satuan, ltb_nourut, ltb_potong_stok)
     VALUES ?`,
    [
      hasil.map((h, i) => [
        nomor,
        h.spk,
        h.kode,
        h.qty,
        h.satuan ?? "",
        h.qty,
        h.satuan,
        i + 1,
        potongStok ? 1 : 0,
      ]),
    ],
  );
};

// Hapus lalu isi ulang Pembuatan dan Sisa per SPK/MAP. Tidak menyentuh stok.
const simpanRingkasan = async (conn, nomor, ringkasan) => {
  await conn.query(`DELETE FROM ${T.ringkasan} WHERE lts_lnt_nomor = ?`, [
    nomor,
  ]);
  if (ringkasan.length > 0) {
    await conn.query(
      `INSERT INTO ${T.ringkasan}
         (lts_lnt_nomor, lts_spk_nomor, lts_pembuatan, lts_sisa)
       VALUES ?`,
      [ringkasan.map((r) => [nomor, r.spk, r.pembuatan, r.sisa])],
    );
  }
};

// Hapus lalu isi ulang matriks resep: nama warna (salinan dari Proof) dan gram
// per sel. isi = hasil susunIsiResep. Tidak menyentuh stok.
const simpanMatriksResep = async (conn, nomor, kolom, isi) => {
  await conn.query(`DELETE FROM ${TP.resepIsi} WHERE lti_lnt_nomor = ?`, [
    nomor,
  ]);
  await conn.query(`DELETE FROM ${TP.resepWarna} WHERE ltw_lnt_nomor = ?`, [
    nomor,
  ]);
  if (kolom.length > 0) {
    await conn.query(
      `INSERT INTO ${TP.resepWarna} (ltw_lnt_nomor, ltw_kolom, ltw_nama)
       VALUES ?`,
      [kolom.map((nama, i) => [nomor, i + 1, nama])],
    );
  }
  if (isi.length > 0) {
    await conn.query(
      `INSERT INTO ${TP.resepIsi}
         (lti_lnt_nomor, lti_brg_kode, lti_kolom, lti_qty)
       VALUES ?`,
      [isi.map(([kode, k, qty]) => [nomor, kode, k, qty])],
    );
  }
};

// Matriks resep tersimpan. Terkunci = sudah ada isi (sel > 0): kiriman klien
// berikutnya diabaikan; untuk mengubah, hapus LHK Tinta lalu buat ulang.
const ambilMatriksResep = async (q, nomor) => {
  const [warna] = await q.query(
    `SELECT ltw_nama AS nama FROM ${TP.resepWarna}
     WHERE ltw_lnt_nomor = ? ORDER BY ltw_kolom`,
    [nomor],
  );
  const [isi] = await q.query(
    `SELECT lti_brg_kode AS kode, lti_kolom AS kolom, lti_qty AS qty
     FROM ${TP.resepIsi} WHERE lti_lnt_nomor = ?`,
    [nomor],
  );
  const Kolom = warna.map((w) => String(w.nama));
  const nilai = new Map();
  for (const r of isi) {
    const kode = upper(r.kode);
    if (!nilai.has(kode)) {
      nilai.set(kode, Array(Kolom.length).fill(0));
    }
    const idx = Number(r.kolom) - 1;
    if (idx >= 0 && idx < Kolom.length) {
      nilai.get(kode)[idx] = Number(r.qty) || 0;
    }
  }
  const master = await bacaMaster(
    q,
    BARIS_RESEP_PROOF.filter((k) => !RESEP_TANPA_MASTER[k]),
  );
  const kodeBaris = [
    ...BARIS_RESEP_PROOF,
    ...[...nilai.keys()].filter((k) => !BARIS_RESEP_PROOF.includes(k)),
  ];
  const Baris = kodeBaris.map((kode) => {
    const tanpaMaster = RESEP_TANPA_MASTER[kode];
    const m = master.get(kode)?.[0];
    return {
      Kode: kode,
      Nama: tanpaMaster?.nama ?? String(m?.brg_nama ?? kode).trim(),
      Satuan: tanpaMaster?.satuan ?? SATUAN_RESEP,
      Qty: nilai.get(kode) ?? Array(Kolom.length).fill(0),
    };
  });
  return { Kolom, Baris, Terkunci: isi.length > 0 };
};

// Daftar baris resep (urutan tetap) untuk form baru yang belum punya matriks
const ambilBarisResepKosong = async (q) => {
  const master = await bacaMaster(
    q,
    BARIS_RESEP_PROOF.filter((k) => !RESEP_TANPA_MASTER[k]),
  );
  return BARIS_RESEP_PROOF.map((kode) => {
    const tanpaMaster = RESEP_TANPA_MASTER[kode];
    const m = master.get(kode)?.[0];
    return {
      Kode: kode,
      Nama: tanpaMaster?.nama ?? String(m?.brg_nama ?? kode).trim(),
      Satuan: tanpaMaster?.satuan ?? SATUAN_RESEP,
    };
  });
};

// LHK-T.yymm.NNNN, dipanggil di dalam lock + transaksi
const buatNomor = async (conn, tanggalStr) => {
  const yymm = tanggalStr.slice(2, 4) + tanggalStr.slice(5, 7);
  const prefix = `${PREFIX_NOMOR}.${yymm}.`;
  const [rows] = await conn.query(
    `SELECT MAX(CAST(RIGHT(lnt_nomor, 4) AS UNSIGNED)) AS mx
     FROM ${T.hdr} WHERE lnt_nomor LIKE ?`,
    [`${prefix}%`],
  );
  const next = (Number(rows[0]?.mx) || 0) + 1;
  if (next > 9999) {
    throw galat("Nomor LHK bulan ini sudah mencapai batas (9999)");
  }
  return `${prefix}${String(next).padStart(4, "0")}`;
};

// SPK/MAP di dalam satu LHK Cetak (read-only di form Tinta)
const ambilDetailCetak = async (q, nomorCetak) => {
  const [rows] = await q.query(
    `SELECT d.lcd_spk_nomor AS Nomor_SPK,
            x.spk_nama AS Nama_SPK,
            x.spk_jumlah AS Jumlah_Order,
            x.spk_panjang AS Panjang,
            x.spk_lebar AS Lebar
     FROM ${T.cetakDtl} d
     LEFT JOIN (
       SELECT spk_nomor, spk_nama, spk_jumlah,
              IFNULL(spk_panjang, 0) AS spk_panjang,
              IFNULL(spk_lebar, 0) AS spk_lebar
       FROM ${T.spk}
       UNION ALL
       SELECT mspk_nomor, mspk_nama, mspk_jumlah,
              IFNULL(mspk_panjang, 0), IFNULL(mspk_lebar, 0)
       FROM ${T.memoSpk}
     ) x ON x.spk_nomor = d.lcd_spk_nomor
     WHERE d.lcd_lch_nomor = ?
     ORDER BY d.lcd_spk_nomor`,
    [nomorCetak],
  );
  return rows;
};

// SPK/MAP di dalam satu LHK Proof (read-only di form Tinta)
const ambilDetailProof = async (q, nomorProof) => {
  const [rows] = await q.query(
    `SELECT d.lprd_spk_nomor AS Nomor_SPK,
            x.spk_nama AS Nama_SPK,
            x.spk_jumlah AS Jumlah_Order,
            x.spk_panjang AS Panjang,
            x.spk_lebar AS Lebar
     FROM ${TP.proofDtl} d
     LEFT JOIN (
       SELECT spk_nomor, spk_nama, spk_jumlah,
              IFNULL(spk_panjang, 0) AS spk_panjang,
              IFNULL(spk_lebar, 0) AS spk_lebar
       FROM ${T.spk}
       UNION ALL
       SELECT mspk_nomor, mspk_nama, mspk_jumlah,
              IFNULL(mspk_panjang, 0), IFNULL(mspk_lebar, 0)
       FROM ${T.memoSpk}
     ) x ON x.spk_nomor = d.lprd_spk_nomor
     WHERE d.lprd_lpr_nomor = ?
     ORDER BY d.lprd_spk_nomor`,
    [nomorProof],
  );
  return rows;
};

// --- LOAD ---
const getLhkTintaById = async (nomor, user) => {
  const no = teks(nomor);
  const [hdr] = await db.query(
    `SELECT h.lnt_nomor AS Nomor,
            DATE_FORMAT(h.lnt_tanggal, '%Y-%m-%d') AS Tanggal,
            h.lnt_pab_kode AS Kode_Pabrik,
            p.pab_nama AS Nama_Pabrik,
            h.lnt_lch_nomor AS Nomor_Cetak,
            DATE_FORMAT(c.lch_tanggal, '%Y-%m-%d') AS Tanggal_Cetak,
            h.lnt_lpr_nomor AS Nomor_Proof,
            DATE_FORMAT(pr.lpr_tanggal, '%Y-%m-%d') AS Tanggal_Proof
     FROM ${T.hdr} h
     LEFT JOIN ${T.pabrik} p ON p.pab_kode = h.lnt_pab_kode
     LEFT JOIN ${T.cetakHdr} c ON c.lch_nomor = h.lnt_lch_nomor
     LEFT JOIN ${TP.proofHdr} pr ON pr.lpr_nomor = h.lnt_lpr_nomor
     WHERE h.lnt_nomor = ?`,
    [no],
  );
  if (hdr.length === 0) {
    throw galat("Data LHK Tinta tidak ditemukan", "notFound");
  }
  pastikanTintaDiCabang(hdr[0].Kode_Pabrik, user);

  const modeProof = teks(hdr[0].Nomor_Proof) !== "";
  const Detail = modeProof
    ? await ambilDetailProof(db, hdr[0].Nomor_Proof)
    : await ambilDetailCetak(db, hdr[0].Nomor_Cetak);

  // Nama jatuh ke kode bila master tak ketemu (LHK lama sebelum remap)
  const [bahan] = await db.query(
    `SELECT b.ltb_spk_nomor AS Nomor_SPK,
            b.ltb_brg_kode AS Kode_Bahan,
            IFNULL(m.brg_nama, b.ltb_brg_kode) AS Nama_Bahan,
            IFNULL(b.ltb_satuan, m.brg_satuan) AS Satuan,
            b.ltb_qty AS Qty
     FROM ${T.bahan} b
     LEFT JOIN ${T.garmenBrg} m
       ON m.brg_kode = b.ltb_brg_kode AND m.brg_jenis = '${JENIS_OBAT}'
     WHERE b.ltb_lnt_nomor = ?
     ORDER BY b.ltb_spk_nomor, b.ltb_nourut`,
    [no],
  );

  const [tersimpan] = await db.query(
    `SELECT lts_spk_nomor AS Nomor_SPK, lts_pembuatan AS Pembuatan,
            lts_sisa AS Sisa
     FROM ${T.ringkasan} WHERE lts_lnt_nomor = ?`,
    [no],
  );
  const petaRingkasan = new Map(
    tersimpan.map((r) => [
      upper(r.Nomor_SPK),
      { Pembuatan: Number(r.Pembuatan), Sisa: Number(r.Sisa) },
    ]),
  );
  const nilaiSpk = (spk) => petaRingkasan.get(spk) ?? { Pembuatan: 0, Sisa: 0 };

  // Baris obat + Persen/Sisa_Obat/Aktual per SPK/MAP (LHK lama tanpa ringkasan: Pembuatan 0)
  const daftarBahan = bahan.map((r) => {
    const spk = upper(r.Nomor_SPK);
    const { Pembuatan, Sisa } = nilaiSpk(spk);
    return {
      Nomor_SPK: spk,
      Kode_Bahan: upper(r.Kode_Bahan),
      Nama_Bahan: String(r.Nama_Bahan ?? "").trim(),
      Satuan: r.Satuan,
      Qty: Number(r.Qty),
      ...hitungObat(Number(r.Qty), Pembuatan, Sisa),
    };
  });

  // Footer per SPK/MAP: Pembuatan, Sisa, Aktual pakai; AIR = Pembuatan - jumlah obat
  const ringkasanSpk = [...new Set(daftarBahan.map((b) => b.Nomor_SPK))].map(
    (spk) => {
      const { Pembuatan, Sisa } = nilaiSpk(spk);
      const jumlahObat = round4(
        daftarBahan
          .filter((b) => b.Nomor_SPK === spk)
          .reduce((a, b) => a + b.Qty, 0),
      );
      const air = Pembuatan > 0 ? round4(Pembuatan - jumlahObat) : 0;
      return {
        Nomor_SPK: spk,
        Pembuatan,
        Sisa,
        Aktual: round6(Pembuatan - Sisa),
        Jumlah_Obat: jumlahObat,
        Air: { Qty: air, ...hitungObat(air, Pembuatan, Sisa) },
      };
    },
  );

  return {
    ...hdr[0],
    Jenis: modeProof ? "PROOF" : "CETAK",
    Detail,
    Resep_Matriks: modeProof ? await ambilMatriksResep(db, no) : null,
    Bahan: daftarBahan,
    Ringkasan: ringkasanSpk,
  };
};

// --- Info LHK Cetak untuk mengisi form (SPK/MAP di dalamnya) ---
// Lewat_Batas = hari ini sudah lewat h+7 dari tanggal LHK Cetak (hanya penanda)
const getInfoCetak = async (nomor, user) => {
  const no = teks(nomor);
  const [rows] = await db.query(
    `SELECT c.lch_nomor AS Nomor,
            DATE_FORMAT(c.lch_tanggal, '%Y-%m-%d') AS Tanggal,
            c.lch_pab_kode AS Kode_Pabrik,
            p.pab_nama AS Nama_Pabrik,
            c.lch_apv_status AS Apv_Status,
            ${sqlLewatBatas("c")} AS Lewat_Batas
     FROM ${T.cetakHdr} c
     LEFT JOIN ${T.pabrik} p ON p.pab_kode = c.lch_pab_kode
     WHERE c.lch_nomor = ?`,
    [no],
  );
  if (rows.length === 0) {
    throw galat(`LHK Cetak ${no} tidak ditemukan`, "notFound");
  }
  if (
    !adalahSuperadmin(user) &&
    norm(rows[0].Kode_Pabrik) !== cabangUser(user)
  ) {
    throw galat("LHK Cetak ini bukan milik cabang Anda", "forbidden");
  }
  return {
    ...rows[0],
    Lewat_Batas: Number(rows[0].Lewat_Batas),
    Detail: await ambilDetailCetak(db, no),
  };
};

// --- Lookup LHK Cetak berhalaman (non-superadmin hanya cabangnya sendiri) ---
// LHK Cetak pasif tidak ditawarkan ([KONFIRMASI], lihat pastikanCetak)
const getLookupCetak = async (keyword, page, limit, user) => {
  const kata = teks(keyword);
  const limitNum = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), 100);
  const halaman = Math.max(Math.floor(Number(page)) || 1, 1);
  const offset = (halaman - 1) * limitNum;

  const kondisi = ["c.lch_apv_status IN ('', 'Y')"];
  const params = [];
  if (kata) {
    kondisi.push(
      `(c.lch_nomor LIKE ? OR EXISTS (
         SELECT 1 FROM ${T.cetakDtl} x
         WHERE x.lcd_lch_nomor = c.lch_nomor AND x.lcd_spk_nomor LIKE ?))`,
    );
    params.push(`%${kata}%`, `%${kata}%`);
  }
  if (!adalahSuperadmin(user)) {
    kondisi.push("c.lch_pab_kode = ?");
    params.push(cabangUser(user));
  }
  const where = `WHERE ${kondisi.join(" AND ")}`;

  const [hitung] = await db.query(
    `SELECT COUNT(*) AS total FROM ${T.cetakHdr} c ${where}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT c.lch_nomor AS Nomor,
            DATE_FORMAT(c.lch_tanggal, '%Y-%m-%d') AS Tanggal,
            c.lch_pab_kode AS Kode_Pabrik,
            (SELECT COUNT(*) FROM ${T.cetakDtl} d
              WHERE d.lcd_lch_nomor = c.lch_nomor) AS Jml_SPK,
            (SELECT GROUP_CONCAT(d.lcd_spk_nomor ORDER BY d.lcd_spk_nomor
                                 SEPARATOR ', ')
               FROM ${T.cetakDtl} d
              WHERE d.lcd_lch_nomor = c.lch_nomor) AS Daftar_SPK
     FROM ${T.cetakHdr} c
     ${where}
     ORDER BY c.lch_tanggal DESC, c.lch_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );
  return { items: rows, total: Number(hitung[0].total) };
};

// --- Info LHK Proof untuk mengisi form: SPK/MAP di dalamnya dan kolom warna
// matriks resep. Nomor_Tinta terisi bila Proof ini sudah dipakai LHK Tinta.
const getInfoProof = async (nomor, user) => {
  const no = teks(nomor);
  const [rows] = await db.query(
    `SELECT h.lpr_nomor AS Nomor,
            DATE_FORMAT(h.lpr_tanggal, '%Y-%m-%d') AS Tanggal,
            h.lpr_pab_kode AS Kode_Pabrik,
            p.pab_nama AS Nama_Pabrik,
            (SELECT MIN(t.lnt_nomor) FROM ${T.hdr} t
              WHERE t.lnt_lpr_nomor = h.lpr_nomor) AS Nomor_Tinta
     FROM ${TP.proofHdr} h
     LEFT JOIN ${T.pabrik} p ON p.pab_kode = h.lpr_pab_kode
     WHERE h.lpr_nomor = ?`,
    [no],
  );
  if (rows.length === 0) {
    throw galat(`LHK Proof ${no} tidak ditemukan`, "notFound");
  }
  if (
    !adalahSuperadmin(user) &&
    norm(rows[0].Kode_Pabrik) !== cabangUser(user)
  ) {
    throw galat("LHK Proof ini bukan milik cabang Anda", "forbidden");
  }
  return {
    ...rows[0],
    Detail: await ambilDetailProof(db, no),
    Kolom_Warna: await ambilKolomWarna(db, no),
    Resep_Baris: await ambilBarisResepKosong(db),
  };
};

// --- Lookup LHK Proof berhalaman (non-superadmin hanya cabangnya sendiri).
// Proof yang sudah dipakai LHK Tinta tidak ditawarkan (1 Proof : 1 Tinta).
const getLookupProof = async (keyword, page, limit, user) => {
  const kata = teks(keyword);
  const limitNum = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), 100);
  const halaman = Math.max(Math.floor(Number(page)) || 1, 1);
  const offset = (halaman - 1) * limitNum;

  const kondisi = [
    `NOT EXISTS (SELECT 1 FROM ${T.hdr} t WHERE t.lnt_lpr_nomor = h.lpr_nomor)`,
  ];
  const params = [];
  if (kata) {
    kondisi.push(
      `(h.lpr_nomor LIKE ? OR EXISTS (
         SELECT 1 FROM ${TP.proofDtl} x
         WHERE x.lprd_lpr_nomor = h.lpr_nomor AND x.lprd_spk_nomor LIKE ?))`,
    );
    params.push(`%${kata}%`, `%${kata}%`);
  }
  if (!adalahSuperadmin(user)) {
    kondisi.push("h.lpr_pab_kode = ?");
    params.push(cabangUser(user));
  }
  const where = `WHERE ${kondisi.join(" AND ")}`;

  const [hitung] = await db.query(
    `SELECT COUNT(*) AS total FROM ${TP.proofHdr} h ${where}`,
    params,
  );
  const [rows] = await db.query(
    `SELECT h.lpr_nomor AS Nomor,
            DATE_FORMAT(h.lpr_tanggal, '%Y-%m-%d') AS Tanggal,
            h.lpr_pab_kode AS Kode_Pabrik,
            (SELECT COUNT(*) FROM ${TP.proofDtl} d
              WHERE d.lprd_lpr_nomor = h.lpr_nomor) AS Jml_SPK,
            (SELECT GROUP_CONCAT(d.lprd_spk_nomor ORDER BY d.lprd_spk_nomor
                                 SEPARATOR ', ')
               FROM ${TP.proofDtl} d
              WHERE d.lprd_lpr_nomor = h.lpr_nomor) AS Daftar_SPK
     FROM ${TP.proofHdr} h
     ${where}
     ORDER BY h.lpr_tanggal DESC, h.lpr_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, limitNum, offset],
  );
  return { items: rows, total: Number(hitung[0].total) };
};

// --- Resep matriks untuk sekumpulan nomor SPK/MAP (dipakai tab Resep di form
// SPK, termasuk order repeat). Rantai: SPK/MAP -> baris LHK Proof -> LHK Tinta
// yang merujuk Proof itu -> matriks resep Tinta. LHK Tinta tanpa isi resep
// dilewati supaya penelusuran repeat bisa lanjut ke level berikutnya.
// Nomor = nomor LHK Proof (sama seperti sebelumnya), Nomor_Tinta = pemilik resep.
const getResepByKunci = async (kunci) => {
  const daftar = [
    ...new Set((kunci || []).map((k) => norm(k)).filter(Boolean)),
  ];
  if (daftar.length === 0) {
    return [];
  }
  const [rows] = await db.query(
    `SELECT t.lnt_nomor AS Nomor_Tinta,
            h.lpr_nomor AS Nomor,
            DATE_FORMAT(h.lpr_tanggal, '%Y-%m-%d') AS Tanggal,
            d.lprd_spk_nomor AS Nomor_SPK
     FROM ${TP.proofDtl} d
     JOIN ${TP.proofHdr} h ON h.lpr_nomor = d.lprd_lpr_nomor
     JOIN ${T.hdr} t ON t.lnt_lpr_nomor = h.lpr_nomor
     WHERE d.lprd_spk_nomor IN (?)
     ORDER BY h.lpr_tanggal DESC, h.lpr_nomor DESC`,
    [daftar],
  );

  const urut = [];
  const sumber = new Map();
  for (const r of rows) {
    if (!sumber.has(r.Nomor_Tinta)) {
      sumber.set(r.Nomor_Tinta, {
        Nomor: r.Nomor,
        Tanggal: r.Tanggal,
        Nomor_SPK: [],
      });
      urut.push(r.Nomor_Tinta);
    }
    sumber.get(r.Nomor_Tinta).Nomor_SPK.push(r.Nomor_SPK);
  }

  const hasil = [];
  for (const nomorTinta of urut) {
    const matriks = await ambilMatriksResep(db, nomorTinta);
    if (!matriks.Terkunci) {
      continue;
    }
    hasil.push({
      Nomor: sumber.get(nomorTinta).Nomor,
      Nomor_Tinta: nomorTinta,
      Tanggal: sumber.get(nomorTinta).Tanggal,
      Nomor_SPK: sumber.get(nomorTinta).Nomor_SPK,
      Resep_Matriks: matriks,
    });
  }
  return hasil;
};

// --- Lookup pabrik (non-superadmin hanya cabangnya sendiri) ---
const getLookupPabrik = async (search, user) => {
  const kata = teks(search);
  const kondisi = [];
  const params = [];
  if (kata) {
    kondisi.push("(pab_kode LIKE ? OR pab_nama LIKE ?)");
    params.push(`%${kata}%`, `%${kata}%`);
  }
  if (!adalahSuperadmin(user)) {
    kondisi.push("pab_kode = ?");
    params.push(cabangUser(user));
  }
  const where = kondisi.length ? `WHERE ${kondisi.join(" AND ")}` : "";
  const [rows] = await db.query(
    `SELECT pab_kode AS Kode, pab_nama AS Nama
     FROM ${T.pabrik} ${where}
     ORDER BY pab_kode`,
    params,
  );
  return rows;
};

// --- Daftar obat = baris default form: daftar tetap KODE_OBAT_PROOF (sama
// dengan LHK Proof), hanya yang aktif dan tunggal di master. Stok per Lokasi
// (non-superadmin dipaksa cabangnya sendiri); null bila lokasi kosong.
const getLookupBahan = async (user, pabrik, nomor) => {
  const cab = adalahSuperadmin(user) ? upper(pabrik) : cabangUser(user);
  const master = await bacaMaster(db, KODE_OBAT_PROOF);
  const stok = await ambilStok(db, KODE_OBAT_PROOF, cab, nomor);

  return KODE_OBAT_PROOF.flatMap((kode) => {
    const baris = master.get(kode) ?? [];
    if (baris.length !== 1) {
      return [];
    }
    const m = baris[0];
    if (
      upper(m.brg_jenis) !== JENIS_OBAT ||
      upper(m.brg_ktg) !== KTG_SPANDUK ||
      upper(m.brg_aktif) !== "Y"
    ) {
      return [];
    }
    return [
      {
        Kode: kode,
        Nama: String(m.brg_nama ?? "").trim(),
        Satuan: String(m.brg_satuan ?? "").trim(),
        Stok: stok ? (stok.get(kode) ?? 0) : null,
      },
    ];
  });
};

// --- CREATE ---
const createLhkTinta = async (body, user) => {
  const data = siapkanData(body);
  pastikanLokasiUser(data.pabrik, user);
  await cekTutupBuku(data.tanggal);
  const potongStok = bolehPotongStok(data.tanggal, false);
  pastikanLokasiStok(data.pabrik, potongStok);

  const conn = await db.getConnection();
  let lockDiambil = false;
  try {
    const [lock] = await conn.query("SELECT GET_LOCK(?, 10) AS ok", [
      NOMOR_LOCK,
    ]);
    if (Number(lock[0].ok) !== 1) {
      throw galat("Sistem sedang membuat nomor LHK lain, coba lagi sebentar");
    }
    lockDiambil = true;

    await conn.beginTransaction();
    await pastikanPabrik(conn, data.pabrik);
    const modeProof = data.nomorProof !== "";
    let kolom = [];
    let isi = [];
    if (modeProof) {
      await pastikanProof(conn, data, user);
      kolom = await ambilKolomWarna(conn, data.nomorProof);
      isi = susunIsiResep(kolom, data.resep);
    } else {
      await pastikanCetak(conn, data, user, true);
    }
    await pastikanBahanPerSpk(conn, data);
    const hasil = await validasiBahan(conn, data.bahan);

    const nomor = await buatNomor(conn, data.tanggal);
    await conn.query(
      `INSERT INTO ${T.hdr}
         (lnt_nomor, lnt_tanggal, lnt_pab_kode, lnt_lch_nomor, lnt_lpr_nomor,
          lnt_date_create, lnt_user_create)
       VALUES (?, ?, ?, ?, ?, CURDATE(), ?)`,
      [
        nomor,
        data.tanggal,
        data.pabrik,
        data.nomorCetak,
        data.nomorProof,
        user?.kode ?? null,
      ],
    );
    await simpanBahan(conn, nomor, hasil, potongStok);
    await simpanRingkasan(conn, nomor, data.ringkasan);
    if (modeProof) {
      await simpanMatriksResep(conn, nomor, kolom, isi);
    }

    await conn.commit();
    return nomor;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    if (lockDiambil) {
      await conn.query("SELECT RELEASE_LOCK(?)", [NOMOR_LOCK]).catch(() => {});
    }
    conn.release();
  }
};

// --- UPDATE ---
const updateLhkTinta = async (nomor, body, user) => {
  const no = teks(nomor);
  const data = siapkanData(body);
  pastikanLokasiUser(data.pabrik, user);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [lama] = await conn.query(
      `SELECT DATE_FORMAT(lnt_tanggal, '%Y-%m-%d') AS tgl,
              lnt_lch_nomor AS cetak,
              lnt_lpr_nomor AS proof,
              lnt_pab_kode AS pabrik
       FROM ${T.hdr} WHERE lnt_nomor = ? FOR UPDATE`,
      [no],
    );
    if (lama.length === 0) {
      throw galat("Data LHK Tinta tidak ditemukan", "notFound");
    }
    if (
      norm(lama[0].cetak) !== norm(data.nomorCetak) ||
      norm(lama[0].proof) !== norm(data.nomorProof)
    ) {
      throw galat(
        "Rujukan LHK Proof/LHK Cetak tidak bisa diubah. Hapus LHK Tinta ini lalu buat yang baru",
      );
    }

    // tutup buku: tanggal lama dan tanggal baru sama-sama dicek
    if (lama[0].tgl) {
      await cekTutupBuku(lama[0].tgl);
    }
    await cekTutupBuku(data.tanggal);

    pastikanTintaDiCabang(lama[0].pabrik, user);
    await pastikanPabrik(conn, data.pabrik);
    const modeProof = data.nomorProof !== "";
    if (modeProof) {
      await pastikanProof(conn, data, user, no);
    } else {
      await pastikanCetak(conn, data, user, false);
    }

    await pastikanBahanPerSpk(conn, data);

    const [ada] = await conn.query(
      `SELECT ltb_brg_kode AS kode, ltb_potong_stok AS potong
       FROM ${T.bahan} WHERE ltb_lnt_nomor = ?`,
      [no],
    );
    // LHK lama (ada baris bertanda tidak potong stok) tetap tidak memotong stok
    const lhkLama = ada.some((r) => Number(r.potong) === 0);
    const potongStok = bolehPotongStok(data.tanggal, lhkLama);
    pastikanLokasiStok(data.pabrik, potongStok);

    const hasil = await validasiBahan(
      conn,
      data.bahan,
      new Set(ada.map((r) => upper(r.kode))),
    );

    // header dulu: trigger stok membaca lnt_tanggal dan lnt_pab_kode
    await conn.query(
      `UPDATE ${T.hdr}
       SET lnt_tanggal = ?, lnt_pab_kode = ?,
           lnt_date_modified = CURDATE(), lnt_user_modified = ?
       WHERE lnt_nomor = ?`,
      [data.tanggal, data.pabrik, user?.kode ?? null, no],
    );
    await simpanBahan(conn, no, hasil, potongStok);
    await simpanRingkasan(conn, no, data.ringkasan);

    // Resep terkunci begitu sudah ada isinya: kiriman klien diabaikan
    if (modeProof) {
      const [[terisi]] = await conn.query(
        `SELECT COUNT(*) AS n FROM ${TP.resepIsi} WHERE lti_lnt_nomor = ?`,
        [no],
      );
      if (Number(terisi.n) === 0) {
        const kolom = await ambilKolomWarna(conn, data.nomorProof);
        await simpanMatriksResep(
          conn,
          no,
          kolom,
          susunIsiResep(kolom, data.resep),
        );
      }
    }

    await conn.commit();
    return no;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
};

// Harga obat yang berlaku untuk bulan LHK ('YYYY-MM'): per obat, harga terakhir
// dari periode <= bulan itu. Dipakai form untuk biaya pemakaian (dihitung di
// layar saat mengetik); obat tanpa harga tidak ada di daftar.
const getHargaBulan = async (bulanMentah) => {
  const bulan = teks(bulanMentah);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(bulan)) {
    throw galat("Bulan tidak valid (format YYYY-MM)");
  }
  const peta = await ambilHargaBerlaku(db, bulan);
  return {
    Bulan: bulan,
    Harga: [...peta].map(([Kode, v]) => ({
      Kode,
      Harga: v.harga,
      Periode: v.periode,
    })),
  };
};

module.exports = {
  getHargaBulan,
  getLhkTintaById,
  getInfoCetak,
  getLookupCetak,
  getInfoProof,
  getLookupProof,
  getResepByKunci,
  getLookupPabrik,
  getLookupBahan,
  createLhkTinta,
  updateLhkTinta,
};
