const db = require("../../../config/database");
const {
  galat,
  teks,
  norm,
  round2,
  parseTanggal,
  adalahSuperadmin,
  cabangUser,
  bilangan,
  MAKS_INT,
  MAKS_ANGKA,
} = require("./lhkCommon");
const {
  T,
  cekTutupBuku,
  pastikanLhkDiCabang,
  pastikanBelumDipakai,
  ambilInfoSpk,
  periksaSumber,
  pastikanPabrik,
} = require("./lhkProofShared");

const PREFIX_NOMOR = "LHK-PR";
const NOMOR_LOCK = "lhk_proof_nomor";
const LOKASI_J_PLANGKAN_MANUAL = "MT1"; // hanya MT1 boleh isi J Plangkan manual
const JUMLAH_U = 10;
const MAKS_U = 40; // varchar(40)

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
// Body: { Tanggal, Kode_Pabrik, Detail: [{ Nomor_SPK, J_Plangkan, J_Proof,
//         U1..U7, Plangkan: [{ Ukuran, Qty }] }] }
// J_Plangkan dari client hanya dipakai bila Lokasi MT1; selain itu dihitung
// server = jumlah Qty semua ukuran.
const siapkanData = (body = {}) => {
  const tanggal = parseTanggal(body.Tanggal);

  const pabrik = teks(body.Kode_Pabrik);
  if (!pabrik) {
    throw galat("Lokasi wajib diisi");
  }
  if (pabrik.length > 10) {
    throw galat("Kode lokasi maksimal 10 karakter");
  }
  const manual = norm(pabrik) === LOKASI_J_PLANGKAN_MANUAL;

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
    let jumlahQty = 0;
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
        jumlahQty += qty;
      }
    }
    if (jumlahQty > MAKS_INT) {
      throw galat(`Baris ${n}: jumlah plangkan terlalu besar`);
    }

    const jPlangkan = manual
      ? bilangan(d.J_Plangkan, `Baris ${n}: J Plangkan`)
      : jumlahQty;

    const warna = [];
    for (let k = 1; k <= JUMLAH_U; k += 1) {
      const v = teks(d[`U${k}`]);
      if (v.length > MAKS_U) {
        throw galat(`Baris ${n}: U${k} maksimal ${MAKS_U} karakter`);
      }
      warna.push(v);
    }

    return {
      spk,
      plangkan,
      jPlangkan,
      jProof: bilangan(d.J_Proof, `Baris ${n}: J Proof`),
      warna,
    };
  });

  // Actual dan Resep sudah pindah ke LHK Pemakaian Obat (Tinta): tolak kiriman
  // berisi supaya klien lama tidak kehilangan data tanpa sadar.
  const resepTerisi =
    (Array.isArray(body.Resep) ? body.Resep : []).some((r) =>
      [r?.Kg, r?.Ons, r?.Gram].some((v) => Number(teks(v)) > 0),
    ) ||
    (Array.isArray(body.Resep_Matriks?.Kolom)
      ? body.Resep_Matriks.Kolom
      : []
    ).some((n) => teks(n) !== "");
  if (resepTerisi) {
    throw galat(
      "Pemakaian obat (Actual) dan Resep sudah dipindah ke LHK Pemakaian Obat. Isi di sana dengan merujuk nomor LHK Proof ini",
    );
  }

  return { tanggal, pabrik, baris };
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

// Nomor LHK Desain (tlhkdesign.ld_nomor) per SPK/MAP, hanya baca. SPK
// dihubungkan ke MAP asalnya lewat tspk.spk_memo. LHK Desain lama tanpa
// nomor dilewati. Mengembalikan Map nomor -> [nomor LHK-D, urut].
const ambilNomorDesain = async (q, daftarSpk) => {
  const nomor = [...new Set(daftarSpk.map((s) => norm(s)))];
  const hasil = new Map(nomor.map((n) => [n, []]));
  if (nomor.length === 0) {
    return hasil;
  }
  const [memo] = await q.query(
    `SELECT spk_nomor AS spk, spk_memo AS memo FROM ${T.spk}
     WHERE spk_nomor IN (?) AND IFNULL(spk_memo, '') <> ''`,
    [nomor],
  );
  const asal = new Map(memo.map((r) => [norm(r.spk), norm(r.memo)]));
  const kunci = [...new Set([...nomor, ...asal.values()])];
  const [rows] = await q.query(
    `SELECT DISTINCT ld_spk AS spk, ld_nomor AS nomor FROM ${T.desain}
     WHERE IFNULL(ld_nomor, '') <> '' AND ld_spk IN (?)`,
    [kunci],
  );
  const peta = new Map();
  for (const r of rows) {
    const k = norm(r.spk);
    if (!peta.has(k)) {
      peta.set(k, new Set());
    }
    peta.get(k).add(String(r.nomor));
  }
  for (const n of nomor) {
    const semua = new Set([
      ...(peta.get(n) ?? []),
      ...(peta.get(asal.get(n)) ?? []),
    ]);
    hasil.set(n, [...semua].sort());
  }
  return hasil;
};

// Qty plangkan per ukuran dari semua LHK Afdruk yang memuat SPK/MAP tsb (dijumlahkan).
// Mengembalikan Map spk -> Map kunciUkuran -> qty
const ambilPlangkanAfdruk = async (q, daftarSpk) => {
  const hasil = new Map();
  if (daftarSpk.length === 0) {
    return hasil;
  }
  const [rows] = await q.query(
    `SELECT lad2_spk_nomor AS spk, lad2_up_kode AS ukuran,
            SUM(lad2_qty) AS qty
     FROM ${T.afdrukDtl2}
     WHERE lad2_spk_nomor IN (?)
     GROUP BY lad2_spk_nomor, lad2_up_kode`,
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

// Baris yang Afdruk-nya punya data: qty ditimpa dari Afdruk (terkunci).
// daftarKecuali: SPK yang dibiarkan apa adanya (mode ubah, baris lama).
const terapkanKunciAfdruk = async (q, baris, daftarKecuali = new Set()) => {
  const target = baris.filter((b) => !daftarKecuali.has(norm(b.spk)));
  const peta = await ambilPlangkanAfdruk(
    q,
    target.map((b) => b.spk),
  );
  for (const b of target) {
    const dariAfdruk = peta.get(norm(b.spk));
    if (!dariAfdruk) {
      continue;
    }
    b.plangkan = [...dariAfdruk.entries()].map(([key, qty]) => ({
      key,
      ukuran: String(key / 100),
      qty,
    }));
    b.jPlangkan = [...dariAfdruk.values()].reduce((a, v) => a + v, 0);
  }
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

// J Meter = jumlah (ukuran x Qty) seluruh ukuran pada Detail Plangkan, yang
// sudah terkunci dari Afdruk (Afdruk dari Hapus Plankan), jadi satu sumber.
// Dipanggil setelah validasiUkuran (p.nilai terisi dari master).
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

// Hapus semua detail + dtl_2 LHK per nomor, lalu isi ulang.
const simpanDetail = async (conn, nomor, baris) => {
  await conn.query(`DELETE FROM ${T.dtl2} WHERE lprd2_lpr_nomor = ?`, [nomor]);
  await conn.query(`DELETE FROM ${T.dtl} WHERE lprd_lpr_nomor = ?`, [nomor]);

  const valuesDtl = baris.map((b) => [
    nomor,
    b.spk,
    b.jPlangkan,
    b.jProof,
    b.jumlahMeter,
    ...b.warna,
  ]);
  await conn.query(
    `INSERT INTO ${T.dtl}
       (lprd_lpr_nomor, lprd_spk_nomor, lprd_j_plangkan, lprd_j_proof,
        lprd_j_meter,
        lprd_u1, lprd_u2, lprd_u3, lprd_u4, lprd_u5, lprd_u6, lprd_u7,
        lprd_u8, lprd_u9, lprd_u10)
     VALUES ?`,
    [valuesDtl],
  );

  const valuesDtl2 = [];
  for (const b of baris) {
    for (const p of b.plangkan) {
      valuesDtl2.push([nomor, b.spk, p.nilai, p.qty]);
    }
  }
  if (valuesDtl2.length > 0) {
    await conn.query(
      `INSERT INTO ${T.dtl2}
         (lprd2_lpr_nomor, lprd2_spk_nomor, lprd2_up_kode, lprd2_qty)
       VALUES ?`,
      [valuesDtl2],
    );
  }
};

// LHK-PR.yymm.NNNN, dipanggil di dalam lock + transaksi
const buatNomor = async (conn, tanggalStr) => {
  const yymm = tanggalStr.slice(2, 4) + tanggalStr.slice(5, 7);
  const prefix = `${PREFIX_NOMOR}.${yymm}.`;
  const [rows] = await conn.query(
    `SELECT MAX(CAST(RIGHT(lpr_nomor, 4) AS UNSIGNED)) AS mx
     FROM ${T.hdr} WHERE lpr_nomor LIKE ?`,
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
const getLhkProofById = async (nomor, user) => {
  const no = teks(nomor);
  const [hdr] = await db.query(
    `SELECT h.lpr_nomor AS Nomor,
            DATE_FORMAT(h.lpr_tanggal, '%Y-%m-%d') AS Tanggal,
            h.lpr_pab_kode AS Kode_Pabrik,
            p.pab_nama AS Nama_Pabrik
     FROM ${T.hdr} h
     LEFT JOIN ${T.pabrik} p ON p.pab_kode = h.lpr_pab_kode
     WHERE h.lpr_nomor = ?`,
    [no],
  );
  if (hdr.length === 0) {
    throw galat("Data LHK Proof tidak ditemukan", "notFound");
  }
  await pastikanLhkDiCabang(db, no, user);

  const [detail] = await db.query(
    `SELECT d.lprd_spk_nomor AS Nomor_SPK,
            x.spk_nama AS Nama_SPK,
            x.spk_jumlah AS Jumlah_Order,
            x.spk_panjang AS Panjang,
            x.spk_lebar AS Lebar,
            d.lprd_j_plangkan AS J_Plangkan,
            d.lprd_j_proof AS J_Proof,
            d.lprd_u1 AS U1, d.lprd_u2 AS U2, d.lprd_u3 AS U3,
            d.lprd_u4 AS U4, d.lprd_u5 AS U5, d.lprd_u6 AS U6,
            d.lprd_u7 AS U7, d.lprd_u8 AS U8, d.lprd_u9 AS U9,
            d.lprd_u10 AS U10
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
     ) x ON x.spk_nomor = d.lprd_spk_nomor
     WHERE d.lprd_lpr_nomor = ?
     ORDER BY d.lprd_spk_nomor`,
    [no],
  );

  const [qtyRows] = await db.query(
    `SELECT lprd2_spk_nomor AS spk, lprd2_up_kode AS ukuran, lprd2_qty AS qty
     FROM ${T.dtl2} WHERE lprd2_lpr_nomor = ?`,
    [no],
  );
  const peta = new Map(
    qtyRows.map((r) => [
      `${norm(r.spk)}|${kunciUkuran(r.ukuran)}`,
      Number(r.qty),
    ]),
  );
  const ukuran = await getLookupUkuran();
  const desain = await ambilNomorDesain(
    db,
    detail.map((d) => d.Nomor_SPK),
  );

  const Detail = detail.map((d) => {
    const Plangkan = ukuran.map((u) => ({
      Ukuran: u.Ukuran,
      Qty: peta.get(`${norm(d.Nomor_SPK)}|${kunciUkuran(u.Ukuran)}`) ?? 0,
    }));
    return {
      ...d,
      Jumlah_Meter: round2(Plangkan.reduce((a, p) => a + p.Ukuran * p.Qty, 0)),
      Plangkan,
      Nomor_LHK_Desain: desain.get(norm(d.Nomor_SPK)) ?? [],
    };
  });

  return { ...hdr[0], Detail };
};

// --- Info SPK/MAP untuk mengisi baris ---
const getInfoSpk = async (nomor, user) => {
  const no = teks(nomor);
  const peta = await ambilInfoSpk(db, [no]);
  const info = peta.get(no);
  periksaSumber(info, no, user);
  const afdruk = (await ambilPlangkanAfdruk(db, [info.nomor])).get(
    norm(info.nomor),
  );
  const ukuran = await getLookupUkuran();
  return {
    Nomor_SPK: info.nomor,
    Nama_SPK: info.nama,
    Jumlah_Order: info.jumlah,
    Panjang: info.panjang,
    Lebar: info.lebar,
    Terkunci: !!afdruk,
    Plangkan: ukuran.map((u) => ({
      Ukuran: u.Ukuran,
      Qty: afdruk?.get(kunciUkuran(u.Ukuran)) ?? 0,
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
const createLhkProof = async (body, user) => {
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
    await terapkanKunciAfdruk(conn, data.baris);
    await validasiUkuran(conn, data.baris);
    const baris = hitungJumlahMeter(data.baris);

    const nomor = await buatNomor(conn, data.tanggal);
    try {
      await conn.query(
        `INSERT INTO ${T.hdr}
           (lpr_nomor, lpr_tanggal, lpr_pab_kode, lpr_date_create, lpr_user_create)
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
const updateLhkProof = async (nomor, body, user) => {
  const no = teks(nomor);
  const data = siapkanData(body);
  pastikanLokasiUser(data.pabrik, user);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [lama] = await conn.query(
      `SELECT DATE_FORMAT(lpr_tanggal, '%Y-%m-%d') AS tgl
       FROM ${T.hdr} WHERE lpr_nomor = ? FOR UPDATE`,
      [no],
    );
    if (lama.length === 0) {
      throw galat("Data LHK Proof tidak ditemukan", "notFound");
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
    const [spkLama] = await conn.query(
      `SELECT lprd_spk_nomor AS spk FROM ${T.dtl} WHERE lprd_lpr_nomor = ?`,
      [no],
    );
    await terapkanKunciAfdruk(
      conn,
      data.baris,
      new Set(spkLama.map((r) => norm(r.spk))),
    );
    await validasiUkuran(conn, data.baris);
    const baris = hitungJumlahMeter(data.baris);

    await conn.query(
      `UPDATE ${T.hdr}
       SET lpr_tanggal = ?, lpr_pab_kode = ?,
           lpr_date_modified = CURDATE(), lpr_user_modified = ?
       WHERE lpr_nomor = ?`,
      [data.tanggal, data.pabrik, user?.kode ?? null, no],
    );
    await simpanDetail(conn, no, baris);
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
  getLhkProofById,
  getInfoSpk,
  getLookupPabrik,
  getLookupUkuran,
  createLhkProof,
  updateLhkProof,
};
