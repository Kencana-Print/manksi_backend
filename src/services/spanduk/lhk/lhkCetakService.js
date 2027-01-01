const db = require("../../../config/database");
const { validasiPeriode, adalahSuperadmin, norm } = require("./lhkCommon");
const {
  T,
  APV,
  JABATAN_APPROVE,
  galat,
  filterCabang,
  pastikanLhkDiCabang,
  pastikanBelumDipakai,
  pastikanTidakTerkunciUpah,
  cekTutupBuku,
} = require("./lhkCetakShared");

// Panjang/lebar SPK dan MAP (UNION ALL, sama dengan Delphi)
const SUMBER_SPK = `
  SELECT spk_nomor, spk_nama, spk_jumlah,
         IFNULL(spk_panjang, 0) AS spk_panjang,
         IFNULL(spk_lebar, 0) AS spk_lebar,
         IFNULL(spk_lajur, 1) AS spk_lajur
  FROM ${T.spk}
  UNION ALL
  SELECT mspk_nomor, mspk_nama, mspk_jumlah,
         IFNULL(mspk_panjang, 0),
         IFNULL(mspk_lebar, 0),
         1
  FROM ${T.memoSpk}`;

// Browse master (setara SQLMaster Delphi).
// Jml_Meter = SUM(qty cetak x panjang SPK/MAP) per LHK; agregasi dibatasi
// pada LHK di periode (Delphi menghitung seluruh riwayat lalu di-join).
const getBrowseLhkCetak = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user, "h");

  // Jml_Kain NULL = LHK belum punya baris kain (bukan 0)
  const query = `
    SELECT h.lch_nomor AS Nomor,
           DATE_FORMAT(h.lch_tanggal, '%Y-%m-%d') AS Tanggal,
           h.lch_pab_kode AS Kode_Pabrik,
           p.pab_nama AS Nama_Pabrik,
           h.lch_jkar_borongan AS Kar_Borongan,
           h.lch_jkar_harian AS Kar_Harian,
           h.lch_sesi AS Sesi,
           IFNULL(xx.jmeter, 0) AS Jml_Meter,
           kk.kain AS Jml_Kain,
           h.lch_apv_status AS Apv_Status,
           h.lch_apv_user AS Apv_User,
           DATE_FORMAT(h.lch_apv_tgl, '%Y-%m-%d %H:%i') AS Apv_Tgl,
           h.lch_apv_alasan AS Apv_Alasan,
           IF(h.lch_sesi = 'PAGI' AND h.lch_jam_input > '13:00:00', 1, 0)
             AS Input_Terlambat
    FROM ${T.hdr} h
    LEFT JOIN ${T.pabrik} p ON p.pab_kode = h.lch_pab_kode
    LEFT JOIN (
      SELECT d.lcd_lch_nomor AS xnomor,
             SUM(d.lcd_qty_cetak * x.spk_panjang / x.spk_lajur) AS jmeter
      FROM ${T.dtl} d
      JOIN ${T.hdr} hh ON hh.lch_nomor = d.lcd_lch_nomor
                      AND hh.lch_tanggal BETWEEN ? AND ?
      LEFT JOIN (${SUMBER_SPK}) x ON x.spk_nomor = d.lcd_spk_nomor
      GROUP BY d.lcd_lch_nomor
    ) xx ON xx.xnomor = h.lch_nomor
    LEFT JOIN (
      SELECT k.lck_lch_nomor AS knomor, SUM(k.lck_qty_meter) AS kain
      FROM ${T.kain} k
      JOIN ${T.hdr} hk ON hk.lch_nomor = k.lck_lch_nomor
                      AND hk.lch_tanggal BETWEEN ? AND ?
      GROUP BY k.lck_lch_nomor
    ) kk ON kk.knomor = h.lch_nomor
    WHERE h.lch_tanggal BETWEEN ? AND ?
    ${cab.sql}
    ORDER BY h.lch_tanggal DESC, h.lch_nomor DESC
  `;
  const [rows] = await db.query(query, [
    tglAwal,
    tglAkhir,
    tglAwal,
    tglAkhir,
    tglAwal,
    tglAkhir,
    ...cab.params,
  ]);
  return rows;
};

// Detail seluruh LHK pada periode (setara SQLDetail Delphi, dibatasi periode
// header). Urutan: nomor SPK (kunci unik (lcd_lch_nomor, lcd_spk_nomor) tanpa
// kolom nourut, sama dengan urutan natural Delphi).
const getDetailLhkCetak = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user, "h");

  const query = `
    SELECT d.lcd_lch_nomor AS Nomor,
           d.lcd_spk_nomor AS Nomor_SPK,
           x.spk_nama AS Nama_SPK,
           x.spk_jumlah AS Jumlah_Order,
           x.spk_panjang AS Panjang,
           x.spk_lebar AS Lebar,
           x.spk_lajur AS Lajur,
           d.lcd_qty_cetak AS Qty_Cetak,
           d.lcd_qty_plangkan AS Jml_Plangkan
    FROM ${T.dtl} d
    JOIN ${T.hdr} h ON h.lch_nomor = d.lcd_lch_nomor
    LEFT JOIN (${SUMBER_SPK}) x ON x.spk_nomor = d.lcd_spk_nomor
    WHERE h.lch_tanggal BETWEEN ? AND ?
    ${cab.sql}
    ORDER BY d.lcd_lch_nomor, d.lcd_spk_nomor
  `;
  const [rows] = await db.query(query, [tglAwal, tglAkhir, ...cab.params]);
  return rows;
};

// Pemakaian kain seluruh LHK pada periode
const getKainLhkCetak = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user, "h");

  const query = `
    SELECT k.lck_lch_nomor AS Nomor,
           k.lck_spk_nomor AS Nomor_SPK,
           k.lck_brg_kode AS Kode_Bahan,
           b.Bhn_Name AS Nama_Bahan,
           b.bhn_lebar AS Lebar,
           k.lck_qty_meter AS Qty_Meter
    FROM ${T.kain} k
    JOIN ${T.hdr} h ON h.lch_nomor = k.lck_lch_nomor
    LEFT JOIN ${T.bahan} b ON b.Bhn_kode = k.lck_brg_kode
    WHERE h.lch_tanggal BETWEEN ? AND ?
    ${cab.sql}
    ORDER BY k.lck_lch_nomor, k.lck_spk_nomor, b.Bhn_Name, k.lck_brg_kode
  `;
  const [rows] = await db.query(query, [tglAwal, tglAkhir, ...cab.params]);
  return rows;
};

// Maklon yang diproses LHK Cetak pada periode: satu baris per item hasil
const getMaklonLhkCetak = async (tglAwal, tglAkhir, user) => {
  validasiPeriode(tglAwal, tglAkhir);
  const cab = filterCabang(user, "h");

  const query = `
    SELECT dm.lhk_nomor AS Nomor,
           dm.mkl_nomor AS Nomor_Maklon,
           dm.kode_polos AS Kode_Polos,
           bp.brg_nama AS Nama_Polos,
           dm.qty_masuk AS Qty_Masuk,
           dm.satuan AS Satuan,
           dh.dmh_kode_hasil AS Kode_Hasil,
           bh.brg_nama AS Nama_Hasil,
           dh.dmh_qty_hasil AS Qty_Hasil,
           dh.dmh_bs_afval AS Bs_Afval,
           sh.sjm_nomor AS Nomor_Sj,
           EXISTS(SELECT 1 FROM tmaklon_terima_dtl t
                  WHERE t.mtd_sjmd_id = sd.sjmd_id) AS Diterima
    FROM tdtf_maklon dm
    JOIN ${T.hdr} h ON h.lch_nomor = dm.lhk_nomor
    LEFT JOIN tgarmen_brg bp ON bp.brg_kode = dm.kode_polos
    LEFT JOIN tdtf_maklon_hasil dh ON dh.dmh_dtf_maklon_id = dm.id
    LEFT JOIN tgarmen_brg bh ON bh.brg_kode = dh.dmh_kode_hasil
    LEFT JOIN tsj_maklon_dtl sd ON sd.sjmd_dtf_maklon_hasil_id = dh.id
    LEFT JOIN tsj_maklon_hdr sh ON sh.sjm_nomor = sd.sjmd_sjm_nomor
    WHERE dm.lini = 'CETAK'
      AND h.lch_tanggal BETWEEN ? AND ?
    ${cab.sql}
    ORDER BY dm.lhk_nomor, dm.id, dh.id
  `;
  const [rows] = await db.query(query, [tglAwal, tglAkhir, ...cab.params]);
  return rows;
};

// Hapus LHK: dtl_2 (rincian karyawan), dtl, lalu header, satu transaksi
// berdasarkan nomor dari parameter (Delphi: tanpa transaksi)
const deleteLhkCetak = async (nomor, user) => {
  const no = String(nomor || "").trim();
  if (!no) {
    throw galat("Nomor LHK tidak boleh kosong");
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [cek] = await conn.query(
      `SELECT DATE_FORMAT(lch_tanggal, '%Y-%m-%d') AS tgl
       FROM ${T.hdr} WHERE lch_nomor = ? FOR UPDATE`,
      [no],
    );
    if (cek.length === 0) {
      throw galat("Data LHK Cetak tidak ditemukan", "notFound");
    }

    if (cek[0].tgl) {
      await cekTutupBuku(cek[0].tgl);
    }
    await pastikanLhkDiCabang(conn, no, user);
    await pastikanBelumDipakai(conn, no, user);
    await pastikanTidakTerkunciUpah(conn, no);
    const [maklon] = await conn.query(
      `SELECT 1 FROM tdtf_maklon WHERE lini = 'CETAK' AND lhk_nomor = ? LIMIT 1`,
      [no],
    );
    if (maklon.length > 0) {
      throw galat(
        "LHK ini memuat Maklon dan SJ Hasil Maklon sudah dibuat, tidak bisa dihapus",
      );
    }

    await conn.query(`DELETE FROM ${T.kain} WHERE lck_lch_nomor = ?`, [no]);
    await conn.query(`DELETE FROM ${T.dtl2} WHERE lcd2_lch_nomor = ?`, [no]);
    await conn.query(`DELETE FROM ${T.dtl} WHERE lcd_lch_nomor = ?`, [no]);
    await conn.query(`DELETE FROM ${T.hdr} WHERE lch_nomor = ?`, [no]);

    await conn.commit();
    return true;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
};

// Approver: jabatan aktif SPV/MGR/DIR di HRD, atau superadmin.
// Dua query terpisah (tuser lalu HRD), sama dengan rbacService.cariRoleHrd.
const pastikanBolehApprove = async (q, user) => {
  if (adalahSuperadmin(user)) {
    return;
  }
  const [[u]] = await q.query(
    `SELECT user_nik FROM tuser WHERE user_kode = ?`,
    [user?.kode ?? ""],
  );
  const nik = String(u?.user_nik ?? "").trim();
  let jab = "";
  if (nik) {
    const [kar] = await q.query(
      `SELECT kar_jab_kode AS jab FROM ${T.karyawan}
       WHERE kar_Nik = ? AND kar_status_aktif = 1 LIMIT 1`,
      [nik],
    );
    jab = norm(kar[0]?.jab);
  }
  if (!JABATAN_APPROVE.includes(jab)) {
    throw galat(
      "Hanya SPV, Manager, atau Direksi yang dapat melakukan approval",
      "forbidden",
    );
  }
};

// Approval kelebihan kain. status: APPROVE (dari Menunggu atau Ditolak) atau
// TOLAK (dari Menunggu, alasan wajib).
const approveLhkCetak = async (nomor, status, alasan, user) => {
  const no = String(nomor || "").trim();
  const aksi = String(status || "").toUpperCase();
  const ket = String(alasan || "").trim();
  if (!no) {
    throw galat("Nomor LHK tidak boleh kosong");
  }
  if (aksi !== "APPROVE" && aksi !== "TOLAK") {
    throw galat("Aksi approval tidak valid");
  }
  if (aksi === "TOLAK" && !ket) {
    throw galat("Alasan penolakan wajib diisi");
  }
  if (ket.length > 200) {
    throw galat("Alasan maksimal 200 karakter");
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await pastikanBolehApprove(conn, user);

    const [cek] = await conn.query(
      `SELECT DATE_FORMAT(lch_tanggal, '%Y-%m-%d') AS tgl,
              lch_apv_status AS apv
       FROM ${T.hdr} WHERE lch_nomor = ? FOR UPDATE`,
      [no],
    );
    if (cek.length === 0) {
      throw galat("Data LHK Cetak tidak ditemukan", "notFound");
    }
    if (cek[0].tgl) {
      await cekTutupBuku(cek[0].tgl);
    }
    await pastikanLhkDiCabang(conn, no, user);

    const dari = cek[0].apv;
    if (dari === APV.TIDAK_PERLU) {
      throw galat("LHK ini tidak memerlukan approval");
    }
    if (dari === APV.SETUJU) {
      throw galat("LHK sudah disetujui");
    }
    if (aksi === "TOLAK" && dari !== APV.MENUNGGU) {
      throw galat("LHK ini sudah ditolak");
    }

    await conn.query(
      `UPDATE ${T.hdr}
       SET lch_apv_status = ?, lch_apv_user = ?, lch_apv_tgl = NOW(),
           lch_apv_alasan = ?
       WHERE lch_nomor = ?`,
      [
        aksi === "APPROVE" ? APV.SETUJU : APV.TOLAK,
        user?.kode ?? null,
        ket || null,
        no,
      ],
    );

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
  getBrowseLhkCetak,
  getDetailLhkCetak,
  getKainLhkCetak,
  getMaklonLhkCetak,
  deleteLhkCetak,
  approveLhkCetak,
};
