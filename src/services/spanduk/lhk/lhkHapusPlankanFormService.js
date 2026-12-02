const db = require("../../../config/database");
const {
  teks,
  round2,
  parseTanggal,
  norm,
  adalahSuperadmin,
  cabangUser,
  MAKS_ANGKA,
  bolehPotongStok,
} = require("./lhkCommon");
const {
  T,
  galat,
  cekTutupBuku,
  filterCabang,
  pastikanLhkDiCabang,
  pastikanBelumDipakai,
  ambilInfoSpk,
  periksaSumber,
  pastikanPabrik,
} = require("./lhkHapusPlankanShared");
const {
  siapkanBahan,
  validasiBahan,
  KODE_BAHAN_HP,
  MAKS_KODE_LOKASI_STOK,
} = require("./lhkAfdrukShared");
const { pastikanRantaiLhk } = require("./lhkGerbangRantai");

const PREFIX_NOMOR = "LHK-HP";
const NOMOR_LOCK = "lhk_hapusplangkan_nomor";
const MAKS_KETERANGAN = 200; // lhpd_keterangan varchar(200)
const MAKS_INT = 2147483647; // int(11)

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
// Bahan = pemakaian per LHK (bukan per SPK/MAP), boleh kosong. Hanya lima bahan
// HP (KODE_BAHAN_HP); memotong stok per Lokasi.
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

  const bukanHp = bahan
    .map((b) => b.kode)
    .filter((k) => !KODE_BAHAN_HP.includes(k));
  if (bukanHp.length > 0) {
    throw galat(
      `Bahan ${bukanHp.join(", ")} dicatat di LHK Afdruk, bukan di LHK Hapus Plankan`,
    );
  }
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

      const qty = bilangan(p.Qty, `Baris ${n}: Qty ukuran ${u}`);
      if (qty > 0) {
        plangkan.push({ key, ukuran: u, qty });
        jPlangkan += qty;
      }
    }
    if (jPlangkan <= 0) {
      throw galat(`Baris ${n}: isi minimal satu Qty plangkan`);
    }
    if (jPlangkan > MAKS_INT) {
      throw galat(`Baris ${n}: jumlah plangkan terlalu besar`);
    }

    const ket = teks(d.Keterangan);
    if (ket.length > MAKS_KETERANGAN) {
      throw galat(
        `Baris ${n}: keterangan maksimal ${MAKS_KETERANGAN} karakter`,
      );
    }

    return { spk, plangkan, jPlangkan, ket };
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
};

// SPK/MAP hanya boleh dibuatkan LHK Hapus Plankan bila:
//  - belum pernah dibuatkan LHK HP, dan
//  - belum di-repeat SPK aktif yang lebih baru / belum direvisi MAP lain.
// Baris yang sudah ada di LHK ini sendiri (mode ubah) dikecualikan, supaya
// LHK lama tetap bisa diubah walau SPK penerusnya baru muncul belakangan.
const pastikanSpkBolehHp = async (q, daftarSpk, nomorLhk = "") => {
  const daftar = [...new Set(daftarSpk.map(teks).filter(Boolean))];
  if (daftar.length === 0) {
    return;
  }

  const kecuali = new Set();
  if (nomorLhk) {
    const [ada] = await q.query(
      `SELECT lhpd_spk_nomor AS spk FROM ${T.dtl} WHERE lhpd_lhp_nomor = ?`,
      [nomorLhk],
    );
    ada.forEach((r) => kecuali.add(norm(r.spk)));
  }
  const dicek = daftar.filter((s) => !kecuali.has(norm(s)));
  if (dicek.length === 0) {
    return;
  }

  const [sudah] = await q.query(
    `SELECT lhpd_spk_nomor AS spk, MIN(lhpd_lhp_nomor) AS lhk
     FROM ${T.dtl}
     WHERE lhpd_spk_nomor IN (?)
     GROUP BY lhpd_spk_nomor`,
    [dicek],
  );
  if (sudah.length > 0) {
    throw galat(
      `SPK/MAP ${sudah[0].spk} sudah pernah dibuatkan LHK Hapus Plankan (${sudah[0].lhk})`,
    );
  }

  const [diulang] = await q.query(
    `SELECT o.spk_nomor AS lama, MIN(n.spk_nomor) AS baru
     FROM ${T.spk} o
     JOIN ${T.spk} n
       ON n.spk_nomor <> o.spk_nomor
      AND n.spk_aktif = 'Y'
      AND IFNULL(n.spk_cmo, '') <> ''
      AND IFNULL(n.spk_repeat, '') <> ''
      AND IFNULL(n.spk_so_ref, '') <> n.spk_repeat
      AND (n.spk_repeat = o.spk_nomor OR n.spk_repeat = o.spk_so_ref)
     WHERE o.spk_nomor IN (?)
     GROUP BY o.spk_nomor`,
    [dicek],
  );
  if (diulang.length > 0) {
    throw galat(
      `SPK ${diulang[0].lama} sudah di-repeat oleh SPK ${diulang[0].baru}. Gunakan SPK terbaru.`,
    );
  }

  const [direvisi] = await q.query(
    `SELECT mspk_referensi AS lama, MIN(mspk_nomor) AS baru
     FROM ${T.memoSpk}
     WHERE mspk_referensi IN (?) AND IFNULL(mspk_cmo, '') <> ''
     GROUP BY mspk_referensi`,
    [dicek],
  );
  if (direvisi.length > 0) {
    throw galat(
      `MAP ${direvisi[0].lama} sudah direvisi oleh MAP ${direvisi[0].baru}. Gunakan MAP terbaru.`,
    );
  }
};

// J Meter = jumlah (ukuran x Qty) seluruh ukuran. Dipanggil setelah
// validasiUkuran (p.nilai sudah terisi dari master).
const hitungJumlahMeter = (baris) =>
  baris.map((b) => {
    const jumlahMeter = round2(
      b.plangkan.reduce((a, p) => a + p.nilai * p.qty, 0),
    );
    if (jumlahMeter > MAKS_ANGKA) {
      throw galat(`SPK/MAP ${b.spk}: J Meter terlalu besar`);
    }
    return { ...b, jumlahMeter };
  });

// Hapus semua detail + Detail Plangkan LHK, lalu isi ulang. Kolom bahan lama
// (lhpd_rinso..caustik) dan lhpd_ukuran tidak ditulis: kembali ke default 0.
const simpanDetail = async (conn, nomor, baris) => {
  await conn.query(`DELETE FROM ${T.dtl2} WHERE lhpd2_lhp_nomor = ?`, [nomor]);
  await conn.query(`DELETE FROM ${T.dtl} WHERE lhpd_lhp_nomor = ?`, [nomor]);

  await conn.query(
    `INSERT INTO ${T.dtl}
       (lhpd_lhp_nomor, lhpd_spk_nomor, lhpd_jml_plangkan, lhpd_jumlahmeter,
        lhpd_keterangan, lhpd_nourut)
     VALUES ?`,
    [
      baris.map((b, i) => [
        nomor,
        b.spk,
        b.jPlangkan,
        b.jumlahMeter,
        b.ket,
        i + 1,
      ]),
    ],
  );

  const valuesDtl2 = [];
  for (const b of baris) {
    for (const p of b.plangkan) {
      valuesDtl2.push([nomor, b.spk, p.nilai, p.qty]);
    }
  }
  await conn.query(
    `INSERT INTO ${T.dtl2}
       (lhpd2_lhp_nomor, lhpd2_spk_nomor, lhpd2_up_kode, lhpd2_qty)
     VALUES ?`,
    [valuesDtl2],
  );
};

// Hapus lalu isi ulang bahan LHK. DELETE memicu trigger yang membalik stok,
// INSERT (potongStok = true) memicu trigger yang memotong. Satuan disalin dari
// master. Header harus sudah ditulis/di-update sebelum fungsi ini dipanggil:
// trigger membaca tanggal dan lokasi dari tlhk_hapusplangkan_hdr.
const simpanBahan = async (conn, nomor, bahan, peta, potongStok) => {
  await conn.query(`DELETE FROM ${T.bahan} WHERE lhb_lhp_nomor = ?`, [nomor]);
  if (bahan.length === 0) {
    return;
  }
  await conn.query(
    `INSERT INTO ${T.bahan}
       (lhb_lhp_nomor, lhb_brg_kode, lhb_qty, lhb_satuan, lhb_nourut,
        lhb_potong_stok)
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
    `SELECT a.lhb_brg_kode AS Kode_Bahan,
            IF(IFNULL(b.brg_note, '') = '', b.brg_nama,
               CONCAT(b.brg_nama, ' - ', b.brg_note)) AS Nama_Bahan,
            IFNULL(a.lhb_satuan, b.brg_satuan) AS Satuan,
            a.lhb_qty AS Qty
     FROM ${T.bahan} a
     LEFT JOIN ${T.garmenBrg} b ON b.brg_kode = a.lhb_brg_kode
     WHERE a.lhb_lhp_nomor = ?
     ORDER BY a.lhb_nourut`,
    [nomor],
  );
  return rows.map((r) => ({
    Kode_Bahan: String(r.Kode_Bahan),
    Nama_Bahan: r.Nama_Bahan,
    Satuan: r.Satuan,
    Qty: Number(r.Qty),
  }));
};

// LHK-HP.yymm.NNNN, dipanggil di dalam lock + transaksi
const buatNomor = async (conn, tanggalStr) => {
  const yymm = tanggalStr.slice(2, 4) + tanggalStr.slice(5, 7);
  const prefix = `${PREFIX_NOMOR}.${yymm}.`;
  const [rows] = await conn.query(
    `SELECT MAX(CAST(RIGHT(lhp_nomor, 4) AS UNSIGNED)) AS mx
     FROM ${T.hdr} WHERE lhp_nomor LIKE ?`,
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
const getLhkHapusPlankanById = async (nomor, user) => {
  const no = teks(nomor);
  const [hdr] = await db.query(
    `SELECT h.lhp_nomor AS Nomor,
            DATE_FORMAT(h.lhp_tanggal, '%Y-%m-%d') AS Tanggal,
            h.lhp_pab_kode AS Kode_Pabrik,
            p.pab_nama AS Nama_Pabrik
     FROM ${T.hdr} h
     LEFT JOIN ${T.pabrik} p ON p.pab_kode = h.lhp_pab_kode
     WHERE h.lhp_nomor = ?`,
    [no],
  );
  if (hdr.length === 0) {
    throw galat("Data LHK Hapus Plankan tidak ditemukan", "notFound");
  }
  await pastikanLhkDiCabang(db, no, user);

  const [detail] = await db.query(
    `SELECT d.lhpd_spk_nomor AS Nomor_SPK,
            x.spk_nama AS Nama_SPK,
            x.spk_jumlah AS Jumlah_Order,
            x.spk_panjang AS Panjang,
            x.spk_lebar AS Lebar,
            d.lhpd_keterangan AS Keterangan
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
     ) x ON x.spk_nomor = d.lhpd_spk_nomor
     WHERE d.lhpd_lhp_nomor = ?
     ORDER BY d.lhpd_nourut, d.lhpd_spk_nomor`,
    [no],
  );

  const [qtyRows] = await db.query(
    `SELECT lhpd2_spk_nomor AS spk, lhpd2_up_kode AS ukuran, lhpd2_qty AS qty
     FROM ${T.dtl2} WHERE lhpd2_lhp_nomor = ?`,
    [no],
  );
  const peta = new Map(
    qtyRows.map((r) => [
      `${norm(r.spk)}|${kunciUkuran(r.ukuran)}`,
      Number(r.qty),
    ]),
  );
  const ukuran = await getLookupUkuran();

  const Detail = detail.map((d) => {
    const Plangkan = ukuran.map((u) => ({
      Ukuran: u.Ukuran,
      Qty: peta.get(`${norm(d.Nomor_SPK)}|${kunciUkuran(u.Ukuran)}`) ?? 0,
    }));
    return {
      ...d,
      J_Plangkan: Plangkan.reduce((a, p) => a + p.Qty, 0),
      Jumlah_Meter: round2(Plangkan.reduce((a, p) => a + p.Ukuran * p.Qty, 0)),
      Plangkan,
    };
  });

  const Bahan = await getBahanLhk(db, no);
  return { ...hdr[0], Bahan, Detail };
};

// --- Info SPK/MAP untuk mengisi baris (nama, jumlah, panjang, lebar) ---
const getInfoSpk = async (nomor, user) => {
  const no = teks(nomor);
  const peta = await ambilInfoSpk(db, [no]);
  const info = peta.get(no);
  periksaSumber(info, no, user);
  await pastikanSpkBolehHp(db, [no]);
  await pastikanRantaiLhk(db, { kodeLini: "HAPUS_PLANKAN", daftarSpk: [no] });
  return {
    Nomor_SPK: info.nomor,
    Nama_SPK: info.nama,
    Jumlah_Order: info.jumlah,
    Panjang: info.panjang,
    Lebar: info.lebar,
  };
};

// Non-superadmin hanya cabangnya sendiri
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
const createLhkHapusPlankan = async (body, user) => {
  const data = siapkanData(body);
  pastikanLokasiUser(data.pabrik, user);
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
    await pastikanSpkBolehHp(
      conn,
      data.baris.map((b) => b.spk),
    );
    await pastikanRantaiLhk(conn, {
      kodeLini: "HAPUS_PLANKAN",
      daftarSpk: data.baris.map((b) => b.spk),
    });
    await validasiUkuran(conn, data.baris);
    const baris = hitungJumlahMeter(data.baris);
    const petaBahan = await validasiBahan(conn, data.bahan);

    const nomor = await buatNomor(conn, data.tanggal);
    try {
      await conn.query(
        `INSERT INTO ${T.hdr}
           (lhp_nomor, lhp_tanggal, lhp_pab_kode, lhp_date_create, lhp_user_create)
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
const updateLhkHapusPlankan = async (nomor, body, user) => {
  const no = teks(nomor);
  const data = siapkanData(body);
  pastikanLokasiUser(data.pabrik, user);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [lama] = await conn.query(
      `SELECT DATE_FORMAT(lhp_tanggal, '%Y-%m-%d') AS tgl
       FROM ${T.hdr} WHERE lhp_nomor = ? FOR UPDATE`,
      [no],
    );
    if (lama.length === 0) {
      throw galat("Data LHK Hapus Plankan tidak ditemukan", "notFound");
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
    await pastikanSpkBolehHp(
      conn,
      data.baris.map((b) => b.spk),
      no,
    );
    await pastikanRantaiLhk(conn, {
      kodeLini: "HAPUS_PLANKAN",
      daftarSpk: data.baris.map((b) => b.spk),
      nomorLhk: no,
    });

    await validasiUkuran(conn, data.baris);
    const baris = hitungJumlahMeter(data.baris);
    const [bahanAda] = await conn.query(
      `SELECT lhb_brg_kode AS kode FROM ${T.bahan} WHERE lhb_lhp_nomor = ?`,
      [no],
    );
    const petaBahan = await validasiBahan(
      conn,
      data.bahan,
      new Set(bahanAda.map((r) => String(r.kode).toUpperCase())),
    );

    await conn.query(
      `UPDATE ${T.hdr}
       SET lhp_tanggal = ?, lhp_pab_kode = ?,
           lhp_date_modified = CURDATE(), lhp_user_modified = ?
       WHERE lhp_nomor = ?`,
      [data.tanggal, data.pabrik, user?.kode ?? null, no],
    );
    await simpanDetail(conn, no, baris);
    // LHK lama ikut memotong saat diubah (keputusan 1 Des), jadi lhkLama = false
    await simpanBahan(
      conn,
      no,
      data.bahan,
      petaBahan,
      bolehPotongStok(data.tanggal, false),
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
  getLhkHapusPlankanById,
  getInfoSpk,
  getLookupPabrik,
  getLookupUkuran,
  createLhkHapusPlankan,
  updateLhkHapusPlankan,
};
