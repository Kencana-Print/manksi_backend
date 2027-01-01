const db = require("../../../config/database");
const {
  galat,
  teks,
  norm,
  round2,
  parseTanggal,
  adalahSuperadmin,
  cabangUser,
  MAKS_ANGKA,
  bolehPotongStok,
} = require("./lhkCommon");
const {
  T,
  KTG_BAHAN,
  KODE_BAHAN_HP,
  MAKS_KODE_LOKASI_STOK,
  siapkanBahan,
  validasiBahan,
  cekTutupBuku,
  pastikanLhkDiCabang,
  pastikanBelumDipakai,
  ambilInfoSpk,
  periksaSumber,
  pastikanPabrik,
} = require("./lhkAfdrukShared");
const { pastikanRantaiLhk } = require("./lhkGerbangRantai");

const PREFIX_NOMOR = "LHK-A";
const NOMOR_LOCK = "lhk_afdruk_nomor";
const MAKS_INT = 2147483647; // int(11)
const MAKS_KETERANGAN = 200; // lad_keterangan varchar(200)

// --- util angka ---
const bilangan = (v, label) => {
  if (v === null || v === undefined || teks(v) === "") {
    return 0;
  }
  const s = teks(v);
  if (!/^\d+$/.test(s)) {
    throw galat(`${label} harus bilangan bulat tidak negatif`);
  }
  const n = Number(s);
  if (n > MAKS_INT) {
    throw galat(`${label} terlalu besar`);
  }
  return n;
};

// Kunci pembanding ukuran (double 2 desimal) tanpa risiko selisih float
const kunciUkuran = (u) => Math.round(Number(u) * 100);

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

// --- validasi payload ---
// Body: { Tanggal, Kode_Pabrik, Bahan: [{ Kode_Bahan, Qty }],
//         Detail: [{ Nomor_SPK, Keterangan, Plangkan: [{ Ukuran, Qty }] }] }
// Bahan pemakaian per LHK (bukan per SPK/MAP), boleh kosong.
// J Plangkan tidak diterima dari client: dihitung = jumlah Qty semua ukuran.
const siapkanData = (body = {}) => {
  const tanggal = parseTanggal(body.Tanggal);

  const pabrik = teks(body.Kode_Pabrik);
  if (!pabrik) {
    throw galat("Lokasi wajib diisi");
  }
  if (pabrik.length > 10) {
    throw galat("Kode lokasi maksimal 10 karakter");
  }

  const bahan = siapkanBahan(body.Bahan);

  if (bahan.length > 0 && pabrik.length > MAKS_KODE_LOKASI_STOK) {
    throw galat(
      `Kode lokasi maksimal ${MAKS_KODE_LOKASI_STOK} karakter bila ada pemakaian bahan`,
    );
  }

  const detail = Array.isArray(body.Detail) ? body.Detail : [];
  if (detail.length === 0) {
    throw galat("Minimal satu baris SPK/MAP harus diisi");
  }

  const sudah = new Set();
  const baris = detail.map((d, i) => {
    const n = i + 1;
    const spk = teks(d?.Nomor_SPK);
    if (!spk) {
      throw galat(`Baris ${n}: nomor SPK/MAP wajib diisi`);
    }
    if (spk.length > 20) {
      throw galat(`Baris ${n}: nomor SPK/MAP maksimal 20 karakter`);
    }
    if (sudah.has(spk)) {
      throw galat(`Baris ${n}: SPK/MAP ${spk} sudah ada di baris lain`);
    }
    sudah.add(spk);

    const daftar = Array.isArray(d.Plangkan) ? d.Plangkan : [];
    const ukuranSudah = new Set();
    const plangkan = [];
    let jPlangkan = 0;
    let jPlangkanBs = 0;
    for (const p of daftar) {
      const u = teks(p?.Ukuran);
      if (!/^\d+(\.\d+)?$/.test(u)) {
        throw galat(`Baris ${n}: ukuran plangkan tidak valid`);
      }
      const key = kunciUkuran(u);
      if (ukuranSudah.has(key)) {
        throw galat(`Baris ${n}: ukuran ${u} muncul lebih dari sekali`);
      }
      ukuranSudah.add(key);

      const qty = bilangan(p.Qty, `Baris ${n}: Qty baik ukuran ${u}`);
      const qtyBs = bilangan(p.Qty_BS, `Baris ${n}: Qty BS ukuran ${u}`);
      if (qty > 0 || qtyBs > 0) {
        plangkan.push({ key, ukuran: u, qty, qtyBs });
        jPlangkan += qty;
        jPlangkanBs += qtyBs;
      }
    }
    if (jPlangkan > MAKS_INT || jPlangkanBs > MAKS_INT) {
      throw galat(`Baris ${n}: jumlah plangkan terlalu besar`);
    }

    const ket = teks(d.Keterangan);
    if (ket.length > MAKS_KETERANGAN) {
      throw galat(
        `Baris ${n}: keterangan maksimal ${MAKS_KETERANGAN} karakter`,
      );
    }

    return { spk, plangkan, jPlangkan, jPlangkanBs, ket };
  });

  return { tanggal, pabrik, bahan, baris };
};

// Ukuran harus ada di master; nilai yang disimpan = nilai master
const validasiUkuran = async (q, baris) => {
  const [master] = await q.query(`SELECT up_uraian AS ukuran FROM ${T.ukuran}`);
  const peta = new Map(
    master.map((m) => [kunciUkuran(m.ukuran), Number(m.ukuran)]),
  );
  baris.forEach((b, i) => {
    for (const p of b.plangkan) {
      if (!peta.has(p.key)) {
        throw galat(`Baris ${i + 1}: ukuran ${p.ukuran} tidak ada di master`);
      }
      p.nilai = peta.get(p.key);
    }
  });
};

const validasiSumberBaris = async (q, baris, user) => {
  const peta = await ambilInfoSpk(
    q,
    baris.map((b) => b.spk),
  );
  for (const b of baris) {
    periksaSumber(peta.get(b.spk), b.spk, user);
  }
  return peta;
};

// SPK turunan MAP (spk_memo terisi) yang bukan repeat tidak boleh di-Afdruk
// lewat nomor SPK-nya: Afdruk dilakukan lewat nomor MAP. SPK lama (tanpa
// memo) dan repeat boleh. daftarKecuali: baris yang sudah ada di LHK ini.
const pastikanSpkBolehAfdruk = async (
  q,
  daftarSpk,
  daftarKecuali = new Set(),
) => {
  const target = daftarSpk.filter((s) => !daftarKecuali.has(norm(s)));
  if (target.length === 0) {
    return;
  }
  const [rows] = await q.query(
    `SELECT spk_nomor AS spk
     FROM ${T.spk}
     WHERE spk_nomor IN (?)
       AND IFNULL(spk_memo, '') <> ''
       AND IFNULL(spk_repeat, '') = ''`,
    [target],
  );
  if (rows.length > 0) {
    throw galat(
      `SPK ${rows.map((r) => r.spk).join(", ")} berasal dari MAP dan bukan repeat. Gunakan nomor MAP-nya`,
    );
  }
};

// Qty plangkan per ukuran dari LHK Hapus Plankan TERAKHIR yang memuat MAP tsb
// (tanggal terbaru, nomor terbesar bila tanggal sama). HP sebelumnya tidak
// dijumlahkan: itu revisi memo sebelum MAP rev terbit.
// Mengembalikan Map norm(spk) -> Map kunciUkuran -> qty
const ambilPlangkanHp = async (q, daftarSpk) => {
  const hasil = new Map();
  if (daftarSpk.length === 0) {
    return hasil;
  }
  const [rows] = await q.query(
    `SELECT d.lhpd2_spk_nomor AS spk, d.lhpd2_up_kode AS ukuran,
            SUM(d.lhpd2_qty) AS qty
     FROM ${T.hpDtl2} d
     JOIN ${T.hpHdr} h ON h.lhp_nomor = d.lhpd2_lhp_nomor
     WHERE d.lhpd2_spk_nomor IN (?)
       AND NOT EXISTS (
         SELECT 1
         FROM ${T.hpDtl2} e
         JOIN ${T.hpHdr} h2 ON h2.lhp_nomor = e.lhpd2_lhp_nomor
         WHERE e.lhpd2_spk_nomor = d.lhpd2_spk_nomor
           AND (h2.lhp_tanggal > h.lhp_tanggal
                OR (h2.lhp_tanggal = h.lhp_tanggal
                    AND h2.lhp_nomor > h.lhp_nomor))
       )
     GROUP BY d.lhpd2_spk_nomor, d.lhpd2_up_kode`,
    [daftarSpk],
  );
  for (const r of rows) {
    const qty = Number(r.qty) || 0;
    if (qty <= 0) {
      continue;
    }
    const spk = norm(r.spk);
    if (!hasil.has(spk)) {
      hasil.set(spk, new Map());
    }
    hasil.get(spk).set(kunciUkuran(r.ukuran), qty);
  }
  return hasil;
};

// SPK/MAP yang sudah punya baris di LHK Afdruk mana pun. Dipakai melepas
// kunci HP: LHK Afdruk ke-2 dst untuk nomor yang sama (revisi memo) diisi
// manual, supaya qty HP tidak terhitung dua kali.
const ambilSudahAfdruk = async (q, daftarSpk) => {
  const hasil = new Set();
  if (daftarSpk.length === 0) {
    return hasil;
  }
  const [rows] = await q.query(
    `SELECT DISTINCT lad_spk_nomor AS spk
     FROM ${T.dtl}
     WHERE lad_spk_nomor IN (?)`,
    [daftarSpk],
  );
  rows.forEach((r) => hasil.add(norm(r.spk)));
  return hasil;
};

// Baris yang HP-nya punya data per ukuran: qty Baik = Qty HP - BS (BS dari
// client, tidak dibatasi HP; Baik tidak negatif). Ukuran yang tidak ada di HP
// tetap membawa BS dari client. Tanpa data HP isian client dipakai apa adanya.
// Nomor yang sudah punya Afdruk di LHK lain (LHK ke-2 dst, revisi memo) tidak
// dikunci: isian client dipakai apa adanya.
// daftarKecuali: baris yang sudah ada di LHK ini (mode ubah), dibiarkan.
const terapkanKunciHp = async (q, baris, daftarKecuali = new Set()) => {
  const calon = baris.filter((b) => !daftarKecuali.has(norm(b.spk)));
  const sudahAfdruk = await ambilSudahAfdruk(
    q,
    calon.map((b) => b.spk),
  );
  const target = calon.filter((b) => !sudahAfdruk.has(norm(b.spk)));
  const peta = await ambilPlangkanHp(
    q,
    target.map((b) => b.spk),
  );
  for (const b of target) {
    const dariHp = peta.get(norm(b.spk));
    if (!dariHp) {
      continue;
    }
    const bsClient = new Map(b.plangkan.map((p) => [p.key, p.qtyBs]));
    const hasil = [];
    for (const [key, qtyHp] of dariHp.entries()) {
      const qtyBs = bsClient.get(key) ?? 0;
      hasil.push({
        key,
        ukuran: String(key / 100),
        qty: Math.max(0, qtyHp - qtyBs),
        qtyBs,
      });
    }
    for (const [key, qtyBs] of bsClient.entries()) {
      if (!dariHp.has(key) && qtyBs > 0) {
        hasil.push({ key, ukuran: String(key / 100), qty: 0, qtyBs });
      }
    }
    b.plangkan = hasil;
    b.jPlangkan = hasil.reduce((a, p) => a + p.qty, 0);
    b.jPlangkanBs = hasil.reduce((a, p) => a + p.qtyBs, 0);
  }
};

const pastikanBukanBahanHp = (bahan, kodeAda = new Set()) => {
  const salah = bahan
    .map((b) => String(b.kode).toUpperCase())
    .filter((k) => KODE_BAHAN_HP.includes(k) && !kodeAda.has(k));
  if (salah.length > 0) {
    throw galat(
      `Bahan ${salah.join(", ")} dicatat di LHK Hapus Plankan, bukan di LHK Afdruk`,
    );
  }
};

// Hapus lalu isi ulang. DELETE memicu trigger yang membalik stok, INSERT
// (potongStok = true) memicu trigger yang memotong. Satuan disalin dari master.
// Header harus sudah ditulis/di-update sebelum fungsi ini dipanggil: trigger
// membaca tanggal dan lokasi dari tlhk_afdruk_hdr.
const simpanBahan = async (conn, nomor, bahan, peta, potongStok) => {
  await conn.query(`DELETE FROM ${T.bahan} WHERE lab_lah_nomor = ?`, [nomor]);
  if (bahan.length === 0) {
    return;
  }
  await conn.query(
    `INSERT INTO ${T.bahan}
       (lab_lah_nomor, lab_brg_kode, lab_qty, lab_satuan, lab_nourut,
        lab_potong_stok)
     VALUES ?`,
    [
      bahan.map((b, i) => {
        const m = peta.get(b.kode);
        return [
          nomor,
          m.brg_kode,
          b.qty,
          m.brg_satuan,
          i + 1,
          potongStok ? 1 : 0,
        ];
      }),
    ],
  );
};

const getBahanLhk = async (q, nomor) => {
  const [rows] = await q.query(
    `SELECT a.lab_brg_kode AS Kode_Bahan,
            IF(IFNULL(b.brg_note, '') = '', b.brg_nama,
               CONCAT(b.brg_nama, ' - ', b.brg_note)) AS Nama_Bahan,
            IFNULL(a.lab_satuan, b.brg_satuan) AS Satuan,
            a.lab_qty AS Qty
     FROM ${T.bahan} a
     LEFT JOIN ${T.garmenBrg} b ON b.brg_kode = a.lab_brg_kode
     WHERE a.lab_lah_nomor = ?
     ORDER BY a.lab_nourut`,
    [nomor],
  );
  return rows.map((r) => ({
    Kode_Bahan: String(r.Kode_Bahan),
    Nama_Bahan: r.Nama_Bahan,
    Satuan: r.Satuan,
    Qty: Number(r.Qty),
  }));
};

// Stok per lokasi (mst_cab). Pemakaian LHK itu sendiri (mst_noreferensi =
// nomor) tidak dihitung, supaya peringatan stok kurang saat ubah LHK tidak
// menghitung ganda. Tabel stok dipilih dari brg_jenis lewat CASE (bukan
// membandingkan kolom jenis hasil UNION: menghindari galat collation 1267).
const stokSub = (tabel) => `(
  SELECT mst_brg_kode AS kode, SUM(mst_stok_in - mst_stok_out) AS stok
  FROM ${tabel}
  WHERE mst_aktif = 'Y' AND mst_cab = ?
    AND (? = '' OR mst_noreferensi <> ?)
  GROUP BY mst_brg_kode
)`;

// Stok hanya dihitung bila Lokasi dikirim (form). Tanpa Lokasi (browse, untuk
// judul kolom) Stok = null dan tabel stok tidak disentuh. Non-superadmin selalu
// memakai cabangnya sendiri, apa pun isi parameter pabrik.
const getLookupBahan = async (search, user, pabrik, nomor) => {
  let cab = "";
  if (norm(pabrik) !== "") {
    cab = adalahSuperadmin(user) ? norm(pabrik) : cabangUser(user);
  }
  const no = teks(nomor);
  const kata = teks(search);

  let kolomStok = "NULL";
  let joinStok = "";
  // urutan params mengikuti urutan ? di SQL: empat subquery stok dulu
  const params = [];
  if (cab) {
    kolomStok = `IFNULL(CASE b.brg_jenis
              WHEN 'OBAT' THEN so.stok
              WHEN 'ACCESORIES' THEN sa.stok
              WHEN 'SPAREPART' THEN ss.stok
              ELSE sk.stok
            END, 0)`;
    joinStok = `
     LEFT JOIN ${stokSub(T.stokObat)} so ON so.kode = b.brg_kode
     LEFT JOIN ${stokSub(T.stokAcc)} sa ON sa.kode = b.brg_kode
     LEFT JOIN ${stokSub(T.stokSparepart)} ss ON ss.kode = b.brg_kode
     LEFT JOIN ${stokSub(T.stokAtk)} sk ON sk.kode = b.brg_kode`;
    for (let i = 0; i < 4; i += 1) {
      params.push(cab, no, no);
    }
  }

  const kondisi = ["b.brg_ktg = ?", "b.brg_aktif = 'Y'"];
  params.push(KTG_BAHAN);
  if (kata) {
    kondisi.push("(b.brg_nama LIKE ? OR b.brg_kode LIKE ?)");
    params.push(`%${kata}%`, `%${kata}%`);
  }

  const [rows] = await db.query(
    `SELECT b.brg_kode AS Kode,
            IF(IFNULL(b.brg_note, '') = '', b.brg_nama,
               CONCAT(b.brg_nama, ' - ', b.brg_note)) AS Nama,
            b.brg_satuan AS Satuan,
            ${kolomStok} AS Stok
     FROM ${T.garmenBrg} b${joinStok}
     WHERE ${kondisi.join(" AND ")}
     ORDER BY b.brg_nama
     LIMIT 500`,
    params,
  );
  return rows.map((r) => ({
    Kode: String(r.Kode),
    Nama: r.Nama,
    Satuan: r.Satuan,
    Stok: r.Stok === null ? null : round2(Number(r.Stok)),
  }));
};

// J Meter = jumlah (ukuran x Qty) seluruh ukuran pada Detail Plangkan.
// Dihitung dari data yang sama dengan yang disimpan di dtl2, jadi tidak ada
// nilai lama yang perlu dipertahankan. Dipanggil setelah validasiUkuran
// (p.nilai sudah terisi dari master).
const hitungJumlahMeter = (baris) =>
  baris.map((b) => {
    const jumlahMeter = round2(
      b.plangkan.reduce((a, p) => a + p.nilai * p.qty, 0),
    );
    const jumlahMeterBs = round2(
      b.plangkan.reduce((a, p) => a + p.nilai * p.qtyBs, 0),
    );
    if (jumlahMeter > MAKS_ANGKA || jumlahMeterBs > MAKS_ANGKA) {
      throw galat(`SPK/MAP ${b.spk}: J Meter terlalu besar`);
    }
    return { ...b, jumlahMeter, jumlahMeterBs };
  });

// Hapus semua detail + Detail Plangkan LHK, lalu isi ulang.
// Menghapus dtl2 per nomor (bukan per SPK) supaya SPK yang dibuang ikut bersih
// dan nomor yang dipakai ulang tidak mewarisi baris sisa.
const simpanDetail = async (conn, nomor, baris) => {
  await conn.query(`DELETE FROM ${T.dtl2} WHERE lad2_lah_nomor = ?`, [nomor]);
  await conn.query(`DELETE FROM ${T.dtl} WHERE lad_lah_nomor = ?`, [nomor]);

  const valuesDtl = baris.map((b) => [
    nomor,
    b.spk,
    b.jPlangkan,
    b.jPlangkanBs,
    b.jumlahMeter,
    b.jumlahMeterBs,
    b.ket,
  ]);
  await conn.query(
    `INSERT INTO ${T.dtl}
       (lad_lah_nomor, lad_spk_nomor, lad_j_plangkan, lad_j_plangkan_bs,
        lad_jumlahmeter, lad_jumlahmeter_bs, lad_keterangan)
     VALUES ?`,
    [valuesDtl],
  );

  const valuesDtl2 = [];
  for (const b of baris) {
    for (const p of b.plangkan) {
      valuesDtl2.push([nomor, b.spk, p.nilai, p.qty, p.qtyBs]);
    }
  }
  if (valuesDtl2.length > 0) {
    await conn.query(
      `INSERT INTO ${T.dtl2}
         (lad2_lah_nomor, lad2_spk_nomor, lad2_up_kode, lad2_qty, lad2_qty_bs)
       VALUES ?`,
      [valuesDtl2],
    );
  }
};

// LHK-A.yymm.NNNN, dipanggil di dalam lock + transaksi
const buatNomor = async (conn, tanggalStr) => {
  const yymm = tanggalStr.slice(2, 4) + tanggalStr.slice(5, 7);
  const prefix = `${PREFIX_NOMOR}.${yymm}.`;
  const [rows] = await conn.query(
    `SELECT MAX(CAST(RIGHT(lah_nomor, 4) AS UNSIGNED)) AS mx
     FROM ${T.hdr} WHERE lah_nomor LIKE ?`,
    [`${prefix}%`],
  );
  const next = (Number(rows[0]?.mx) || 0) + 1;
  if (next > 9999) {
    throw galat("Nomor LHK bulan ini sudah mencapai batas (9999)");
  }
  return `${prefix}${String(next).padStart(4, "0")}`;
};

// --- Lookup ukuran plangkan (master 15 ukuran) ---
const getLookupUkuran = async () => {
  const [rows] = await db.query(
    `SELECT up_kode AS Kode, up_uraian AS Ukuran
     FROM ${T.ukuran} ORDER BY up_kode`,
  );
  return rows.map((r) => ({ Kode: r.Kode, Ukuran: Number(r.Ukuran) }));
};

// --- LOAD ---
const getLhkAfdrukById = async (nomor, user) => {
  const no = teks(nomor);
  const [hdr] = await db.query(
    `SELECT h.lah_nomor AS Nomor,
            DATE_FORMAT(h.lah_tanggal, '%Y-%m-%d') AS Tanggal,
            h.lah_pab_kode AS Kode_Pabrik,
            p.pab_nama AS Nama_Pabrik
     FROM ${T.hdr} h
     LEFT JOIN ${T.pabrik} p ON p.pab_kode = h.lah_pab_kode
     WHERE h.lah_nomor = ?`,
    [no],
  );
  if (hdr.length === 0) {
    throw galat("Data LHK Afdruk tidak ditemukan", "notFound");
  }
  await pastikanLhkDiCabang(db, no, user);

  const [detail] = await db.query(
    `SELECT d.lad_spk_nomor AS Nomor_SPK,
            x.spk_nama AS Nama_SPK,
            x.spk_jumlah AS Jumlah_Order,
            x.spk_panjang AS Panjang,
            x.spk_lebar AS Lebar,
            d.lad_keterangan AS Keterangan
     FROM ${T.dtl} d
     LEFT JOIN (
       SELECT spk_nomor, spk_nama, spk_jumlah,
              IFNULL(spk_panjang, 0) AS spk_panjang,
              IFNULL(spk_lebar, 0) AS spk_lebar
       FROM ${T.spk}
       UNION ALL
       SELECT mspk_nomor, mspk_nama, mspk_jumlah,
              IFNULL(mspk_panjang, 0), IFNULL(mspk_lebar, 0)
       FROM ${T.memoSpk}
     ) x ON x.spk_nomor = d.lad_spk_nomor
     WHERE d.lad_lah_nomor = ?
     ORDER BY d.lad_spk_nomor`,
    [no],
  );

  const [qtyRows] = await db.query(
    `SELECT lad2_spk_nomor AS spk, lad2_up_kode AS ukuran,
            lad2_qty AS qty, lad2_qty_bs AS qtyBs
     FROM ${T.dtl2} WHERE lad2_lah_nomor = ?`,
    [no],
  );
  const peta = new Map(
    qtyRows.map((r) => [
      `${norm(r.spk)}|${kunciUkuran(r.ukuran)}`,
      { qty: Number(r.qty), bs: Number(r.qtyBs) },
    ]),
  );
  const ukuran = await getLookupUkuran();

  const Detail = detail.map((d) => {
    const Plangkan = ukuran.map((u) => {
      const v = peta.get(`${norm(d.Nomor_SPK)}|${kunciUkuran(u.Ukuran)}`);
      return { Ukuran: u.Ukuran, Qty: v?.qty ?? 0, Qty_BS: v?.bs ?? 0 };
    });
    return {
      ...d,
      J_Plangkan: Plangkan.reduce((a, p) => a + p.Qty, 0),
      J_Plangkan_BS: Plangkan.reduce((a, p) => a + p.Qty_BS, 0),
      Jumlah_Meter: round2(Plangkan.reduce((a, p) => a + p.Ukuran * p.Qty, 0)),
      Jumlah_Meter_BS: round2(
        Plangkan.reduce((a, p) => a + p.Ukuran * p.Qty_BS, 0),
      ),
      Plangkan,
    };
  });

  const Bahan = await getBahanLhk(db, no);
  return { ...hdr[0], Bahan, Detail };
};

// --- Info SPK/MAP untuk mengisi baris ---
const getInfoSpk = async (nomor, user) => {
  const no = teks(nomor);
  const peta = await ambilInfoSpk(db, [no]);
  const info = peta.get(no);
  periksaSumber(info, no, user);
  await pastikanSpkBolehAfdruk(db, [info.nomor]);
  // Cek rantai saat nomor di-Enter / dipilih, supaya penolakan muncul sebelum
  // Simpan. Cek di createLhkAfdruk / updateLhkAfdruk tetap berjalan.
  await pastikanRantaiLhk(db, { kodeLini: "AFDRUK", daftarSpk: [no] });
  // Nomor yang sudah punya Afdruk di LHK lain (revisi memo): tanpa kunci HP,
  // qty diisi manual
  const sudahAfdruk = await ambilSudahAfdruk(db, [info.nomor]);
  const hp = sudahAfdruk.has(norm(info.nomor))
    ? undefined
    : (await ambilPlangkanHp(db, [info.nomor])).get(norm(info.nomor));
  const ukuran = await getLookupUkuran();
  return {
    Nomor_SPK: info.nomor,
    Nama_SPK: info.nama,
    Jumlah_Order: info.jumlah,
    Panjang: info.panjang,
    Lebar: info.lebar,
    Terkunci: !!hp,
    Plangkan: ukuran.map((u) => ({
      Ukuran: u.Ukuran,
      Qty: hp?.get(kunciUkuran(u.Ukuran)) ?? 0,
      Qty_BS: 0,
    })),
  };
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

// --- CREATE ---
const createLhkAfdruk = async (body, user) => {
  const data = siapkanData(body);
  pastikanLokasiUser(data.pabrik, user);
  pastikanBukanBahanHp(data.bahan);
  await cekTutupBuku(data.tanggal);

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
    await validasiSumberBaris(conn, data.baris, user);
    await pastikanSpkBolehAfdruk(
      conn,
      data.baris.map((b) => b.spk),
    );
    await pastikanRantaiLhk(conn, {
      kodeLini: "AFDRUK",
      daftarSpk: data.baris.map((b) => b.spk),
    });
    await terapkanKunciHp(conn, data.baris);
    await validasiUkuran(conn, data.baris);
    const baris = hitungJumlahMeter(data.baris);
    const petaBahan = await validasiBahan(conn, data.bahan);

    const nomor = await buatNomor(conn, data.tanggal);
    try {
      await conn.query(
        `INSERT INTO ${T.hdr}
           (lah_nomor, lah_tanggal, lah_pab_kode, lah_date_create, lah_user_create)
         VALUES (?, ?, ?, CURDATE(), ?)`,
        [nomor, data.tanggal, data.pabrik, user?.kode ?? null],
      );
    } catch (e) {
      // Aplikasi desktop tidak memakai lock penomoran ini
      if (e.code === "ER_DUP_ENTRY") {
        throw galat(
          `Nomor ${nomor} sudah dipakai input lain (mungkin dari aplikasi desktop). Silakan simpan ulang.`,
        );
      }
      throw e;
    }
    await simpanDetail(conn, nomor, baris);
    await simpanBahan(
      conn,
      nomor,
      data.bahan,
      petaBahan,
      bolehPotongStok(data.tanggal, false),
    );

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
const updateLhkAfdruk = async (nomor, body, user) => {
  const no = teks(nomor);
  const data = siapkanData(body);
  pastikanLokasiUser(data.pabrik, user);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [lama] = await conn.query(
      `SELECT DATE_FORMAT(lah_tanggal, '%Y-%m-%d') AS tgl
       FROM ${T.hdr} WHERE lah_nomor = ? FOR UPDATE`,
      [no],
    );
    if (lama.length === 0) {
      throw galat("Data LHK Afdruk tidak ditemukan", "notFound");
    }

    // tutup buku: tanggal lama dan tanggal baru sama-sama dicek
    if (lama[0].tgl) {
      await cekTutupBuku(lama[0].tgl);
    }
    await cekTutupBuku(data.tanggal);

    await pastikanLhkDiCabang(conn, no, user);
    const catat = await pastikanBelumDipakai(conn, no, user, {
      ubah: true,
    });
    await pastikanPabrik(conn, data.pabrik);
    await validasiSumberBaris(conn, data.baris, user);
    await pastikanRantaiLhk(conn, {
      kodeLini: "AFDRUK",
      daftarSpk: data.baris.map((b) => b.spk),
      nomorLhk: no,
    });
    const [spkLama] = await conn.query(
      `SELECT lad_spk_nomor AS spk FROM ${T.dtl} WHERE lad_lah_nomor = ?`,
      [no],
    );
    const sudahAda = new Set(spkLama.map((r) => norm(r.spk)));
    await pastikanSpkBolehAfdruk(
      conn,
      data.baris.map((b) => b.spk),
      sudahAda,
    );
    await terapkanKunciHp(conn, data.baris, sudahAda);
    await validasiUkuran(conn, data.baris);
    const baris = hitungJumlahMeter(data.baris);

    const [bahanAda] = await conn.query(
      `SELECT lab_brg_kode AS kode, lab_potong_stok AS potong
       FROM ${T.bahan} WHERE lab_lah_nomor = ?`,
      [no],
    );
    // LHK lama (baris bahan bertanda 0) tetap tidak memotong stok saat diubah
    const lhkLama = bahanAda.some((r) => Number(r.potong) === 0);
    pastikanBukanBahanHp(
      data.bahan,
      new Set(bahanAda.map((r) => String(r.kode).toUpperCase())),
    );
    const petaBahan = await validasiBahan(
      conn,
      data.bahan,
      new Set(bahanAda.map((r) => String(r.kode).toUpperCase())),
    );

    await conn.query(
      `UPDATE ${T.hdr}
       SET lah_tanggal = ?, lah_pab_kode = ?,
           lah_date_modified = CURDATE(), lah_user_modified = ?
       WHERE lah_nomor = ?`,
      [data.tanggal, data.pabrik, user?.kode ?? null, no],
    );
    await simpanDetail(conn, no, baris);
    await simpanBahan(
      conn,
      no,
      data.bahan,
      petaBahan,
      bolehPotongStok(data.tanggal, lhkLama),
    );
    await catat.selesai();

    await conn.commit();
    return no;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
};

module.exports = {
  getLhkAfdrukById,
  getInfoSpk,
  getLookupPabrik,
  getLookupUkuran,
  getLookupBahan,
  createLhkAfdruk,
  updateLhkAfdruk,
};
