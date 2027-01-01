const db = require("../../../config/database");
const {
  validasiPeriode,
  adalahSuperadmin,
  cabangUser,
} = require("./lhkCommon");
const {
  T,
  BATAS_HARI,
  TANGGAL_MULAI_OUTSTANDING,
  sqlLewatBatas,
  galat,
  filterCabang,
  cekTutupBuku,
} = require("./lhkTintaShared");

const {
  ambilHargaBanyakBulan,
  hargaBiayaBaris,
} = require("../daftar/hargaObatService");

const TP = {
  proofHdr: "tlhk_proof_hdr",
  proofDtl: "tlhk_proof_dtl",
  resepWarna: "tlhk_tinta_resep_warna",
  resepIsi: "tlhk_tinta_resep_isi",
};

// Browse: baris merah (Outstanding = 1) = LHK Cetak yang belum punya LHK
// Pemakaian Obat, tampil di atas dan tidak terikat periode, definisinya mengikuti
// lookup form (lch_pab_kode = cabang user, LHK Cetak pasif dikecualikan).
// Setelahnya satu baris per LHK Tinta pada periode. Kunci = nomor Tinta, atau
// 'CETAK:<nomor LHK Cetak>' untuk baris merah (Nomor dan Tanggal null).
// Lewat_Batas = 1 bila lewat h+7 dari tanggal LHK Cetak: pada baris Tinta
// artinya diinput lewat h+7, pada baris merah artinya hari ini sudah lewat h+7.
const getBrowseLhkTinta = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user, "h");

  const [rows] = await db.query(
    `SELECT h.lnt_nomor AS Kunci,
            h.lnt_nomor AS Nomor,
            DATE_FORMAT(h.lnt_tanggal, '%Y-%m-%d') AS Tanggal,
            h.lnt_pab_kode AS Kode_Pabrik,
            p.pab_nama AS Nama_Pabrik,
            h.lnt_lch_nomor AS Nomor_Cetak,
            DATE_FORMAT(c.lch_tanggal, '%Y-%m-%d') AS Tanggal_Cetak,
            h.lnt_lpr_nomor AS Nomor_Proof,
            DATE_FORMAT(pr.lpr_tanggal, '%Y-%m-%d') AS Tanggal_Proof,
            IF(h.lnt_lpr_nomor <> '', 'PROOF', 'CETAK') AS Jenis,
            IF(h.lnt_lpr_nomor <> '',
               (SELECT COUNT(*) FROM ${TP.proofDtl} pd
                 WHERE pd.lprd_lpr_nomor = h.lnt_lpr_nomor),
               (SELECT COUNT(*) FROM ${T.cetakDtl} cd
                 WHERE cd.lcd_lch_nomor = h.lnt_lch_nomor)) AS Jml_SPK,
            (SELECT COUNT(*) FROM ${T.bahan} b
              WHERE b.ltb_lnt_nomor = h.lnt_nomor) AS Jml_Bahan,
            0 AS Outstanding,
            IFNULL(IF(h.lnt_date_create >
                 DATE_ADD(c.lch_tanggal, INTERVAL ${BATAS_HARI} DAY), 1, 0), 0)
              AS Lewat_Batas
     FROM ${T.hdr} h
     LEFT JOIN ${T.pabrik} p ON p.pab_kode = h.lnt_pab_kode
     LEFT JOIN ${T.cetakHdr} c ON c.lch_nomor = h.lnt_lch_nomor
     LEFT JOIN ${TP.proofHdr} pr ON pr.lpr_nomor = h.lnt_lpr_nomor
     WHERE h.lnt_tanggal BETWEEN ? AND ?
     ${cab.sql}
     ORDER BY h.lnt_tanggal DESC, h.lnt_nomor DESC`,
    [tglAwal, tglAkhir, ...cab.params],
  );

  const kondisiOut = [
    "c.lch_tanggal >= ?",
    "c.lch_apv_status IN ('', 'Y')",
    `NOT EXISTS (SELECT 1 FROM ${T.hdr} t WHERE t.lnt_lch_nomor = c.lch_nomor)`,
  ];
  const paramsOut = [TANGGAL_MULAI_OUTSTANDING];
  if (!adalahSuperadmin(user)) {
    kondisiOut.push("c.lch_pab_kode = ?");
    paramsOut.push(cabangUser(user));
  }
  const [outstanding] = await db.query(
    `SELECT CONCAT('CETAK:', c.lch_nomor) AS Kunci,
            NULL AS Nomor,
            NULL AS Tanggal,
            c.lch_pab_kode AS Kode_Pabrik,
            p.pab_nama AS Nama_Pabrik,
            c.lch_nomor AS Nomor_Cetak,
            DATE_FORMAT(c.lch_tanggal, '%Y-%m-%d') AS Tanggal_Cetak,
            NULL AS Nomor_Proof,
            NULL AS Tanggal_Proof,
            'CETAK' AS Jenis,
            (SELECT COUNT(*) FROM ${T.cetakDtl} cd
              WHERE cd.lcd_lch_nomor = c.lch_nomor) AS Jml_SPK,
            0 AS Jml_Bahan,
            1 AS Outstanding,
            ${sqlLewatBatas("c")} AS Lewat_Batas
     FROM ${T.cetakHdr} c
     LEFT JOIN ${T.pabrik} p ON p.pab_kode = c.lch_pab_kode
     WHERE ${kondisiOut.join(" AND ")}
     ORDER BY c.lch_tanggal, c.lch_nomor`,
    paramsOut,
  );

  return [...outstanding, ...rows];
};

// Detail periode: satu baris per LHK per obat. Nama jatuh ke kode bila master
// tak ketemu (LHK lama sebelum remap).
const getDetailLhkTinta = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user, "h");

  const [rows] = await db.query(
    `SELECT h.lnt_nomor AS Nomor,
            DATE_FORMAT(h.lnt_tanggal, '%Y-%m-%d') AS Tanggal,
            h.lnt_lch_nomor AS Nomor_Cetak,
            h.lnt_lpr_nomor AS Nomor_Proof,
            b.ltb_spk_nomor AS Nomor_SPK,
            b.ltb_brg_kode AS Kode_Bahan,
            IFNULL(m.brg_nama, b.ltb_brg_kode) AS Nama_Bahan,
            b.ltb_qty AS Qty,
            IFNULL(b.ltb_satuan, m.brg_satuan) AS Satuan
     FROM ${T.hdr} h
     JOIN ${T.bahan} b ON b.ltb_lnt_nomor = h.lnt_nomor
     LEFT JOIN ${T.garmenBrg} m
       ON m.brg_kode = b.ltb_brg_kode AND m.brg_jenis = 'OBAT'
     WHERE h.lnt_tanggal BETWEEN ? AND ?
     ${cab.sql}
     ORDER BY h.lnt_nomor, b.ltb_nourut`,
    [tglAwal, tglAkhir, ...cab.params],
  );
  // Pembuatan dan Sisa per LHK per SPK/MAP dari tlhk_tinta_spk (LHK lama: 0).
  // Baris AIR ditambahkan di akhir tiap SPK/MAP = Pembuatan - jumlah obat.
  const kunci = (nomor, spk) =>
    `${nomor}|${String(spk ?? "")
      .trim()
      .toUpperCase()}`;
  const ringkasan = new Map();
  const daftarNomor = [...new Set(rows.map((r) => r.Nomor))];
  if (daftarNomor.length > 0) {
    const [tersimpan] = await db.query(
      `SELECT lts_lnt_nomor AS Nomor, lts_spk_nomor AS Nomor_SPK,
              lts_pembuatan AS Pembuatan, lts_sisa AS Sisa
       FROM ${T.ringkasan} WHERE lts_lnt_nomor IN (?)`,
      [daftarNomor],
    );
    for (const t of tersimpan) {
      ringkasan.set(kunci(t.Nomor, t.Nomor_SPK), {
        pembuatan: Number(t.Pembuatan),
        sisa: Number(t.Sisa),
      });
    }
  }
  const round6 = (n) => Math.round(n * 1000000) / 1000000;
  const hitung = (qty, pembuatan, sisa) => {
    const persen = pembuatan > 0 ? qty / pembuatan : 0;
    const sisaObat = persen * sisa;
    return {
      Persen: round6(persen),
      Sisa_Obat: round6(sisaObat),
      Aktual: round6(qty - sisaObat),
    };
  };

  // Harga berlaku per bulan LHK (harga 0 atau belum ada = tanpa harga)
  const hargaBulan = await ambilHargaBanyakBulan(
    db,
    rows.map((r) => String(r.Tanggal).slice(0, 7)),
  );
  const biaya = (r, kode, aktual) =>
    hargaBiayaBaris(
      hargaBulan.get(String(r.Tanggal).slice(0, 7)),
      kode,
      aktual,
    );

  const kelompok = new Map();
  for (const r of rows) {
    const k = kunci(r.Nomor, r.Nomor_SPK);
    const g = kelompok.get(k) ?? { baris: [], jumlah: 0 };
    const { pembuatan = 0, sisa = 0 } = ringkasan.get(k) ?? {};
    const qty = Number(r.Qty);
    const h = hitung(qty, pembuatan, sisa);
    g.baris.push({
      ...r,
      Qty: qty,
      ...h,
      ...biaya(r, r.Kode_Bahan, h.Aktual),
    });
    g.jumlah += qty;
    kelompok.set(k, g);
  }

  const hasil = [];
  for (const [k, g] of kelompok) {
    hasil.push(...g.baris);
    const { pembuatan = 0, sisa = 0 } = ringkasan.get(k) ?? {};
    if (pembuatan > 0) {
      const air = Math.round((pembuatan - g.jumlah) * 10000) / 10000;
      const h = hitung(air, pembuatan, sisa);
      const induk = g.baris[g.baris.length - 1];
      hasil.push({
        ...induk,
        Kode_Bahan: "AIR",
        Nama_Bahan: "AIR",
        Satuan: "LITER",
        Qty: air,
        ...h,
        ...biaya(induk, "AIR", h.Aktual),
      });
    }
  }
  return hasil;
};

// Hapus LHK: bahan lalu header, satu transaksi
const deleteLhkTinta = async (nomor, user) => {
  const no = String(nomor || "").trim();
  if (!no) {
    throw galat("Nomor LHK tidak boleh kosong");
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [cek] = await conn.query(
      `SELECT DATE_FORMAT(lnt_tanggal, '%Y-%m-%d') AS tgl,
              lnt_pab_kode AS pabrik
       FROM ${T.hdr} WHERE lnt_nomor = ? FOR UPDATE`,
      [no],
    );
    if (cek.length === 0) {
      throw galat("Data LHK Tinta tidak ditemukan", "notFound");
    }

    if (cek[0].tgl) {
      await cekTutupBuku(cek[0].tgl);
    }
    if (
      !adalahSuperadmin(user) &&
      String(cek[0].pabrik ?? "")
        .trim()
        .toUpperCase() !== cabangUser(user)
    ) {
      throw galat("LHK Tinta ini bukan milik cabang Anda", "forbidden");
    }

    await conn.query(`DELETE FROM ${T.bahan} WHERE ltb_lnt_nomor = ?`, [no]);
    await conn.query(`DELETE FROM ${T.ringkasan} WHERE lts_lnt_nomor = ?`, [
      no,
    ]);
    await conn.query(`DELETE FROM ${TP.resepIsi} WHERE lti_lnt_nomor = ?`, [
      no,
    ]);
    await conn.query(`DELETE FROM ${TP.resepWarna} WHERE ltw_lnt_nomor = ?`, [
      no,
    ]);
    await conn.query(`DELETE FROM ${T.hdr} WHERE lnt_nomor = ?`, [no]);

    await conn.commit();
    return true;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
};

module.exports = {
  getBrowseLhkTinta,
  getDetailLhkTinta,
  deleteLhkTinta,
};
