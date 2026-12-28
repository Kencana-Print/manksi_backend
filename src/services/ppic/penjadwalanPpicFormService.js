const db = require("../../config/database");
const { getPencariKapasitas } = require("../master/kapasitasMingguanService");

// ── Generate nomor: PJW.2026.00001 ── (tidak berubah)
const generateNomor = async (tahun, exec = db) => {
  const prefix = `KK.${tahun}.`;
  const [[row]] = await exec.query(
    `SELECT IFNULL(MAX(CAST(SUBSTRING(pjw_nomor, ?, 5) AS UNSIGNED)), 0) AS jumlah
     FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor LIKE ?`,
    [prefix.length + 1, `${prefix}%`],
  );
  const nextVal = Number(row.jumlah) + 1;
  return `${prefix}${String(nextVal).padStart(5, "0")}`;
};

// ── Lookup Cabang (workshop) — dibatasi 4 cabang yang relevan utk
// Komitmen Kirim PPIC (P01/P02/P04/P05); cabang lain sengaja tidak
// ditampilkan sebagai opsi di form ini.
const getCabangOptions = async () => {
  const [rows] = await db.query(
    `SELECT pab_kode AS Kode, pab_nama AS Nama
     FROM tpabrik
     WHERE pab_kode IN ('P01','P02','P04','P05')
     ORDER BY pab_kode`,
  );
  return rows;
};

// ── Lookup Divisi ──
const getDivisiOptions = async () => {
  const [rows] = await db.query(
    `SELECT kode AS Kode, Divisi AS Nama FROM tdivisi ORDER BY kode`,
  );
  return rows;
};

// ── Tarik SO — sekarang dengan filter divisi opsional ──
const searchSoKandidat = async (startDate, endDate, divisi = "") => {
  const pakaiDivisi = divisi && divisi !== "0";
  const params = [
    startDate,
    endDate,
    ...(pakaiDivisi ? [divisi] : []),
    startDate,
    endDate,
    ...(pakaiDivisi ? [divisi] : []),
  ];
  const [rows] = await db.query(
    `SELECT so_nomor AS Nomor, so_nama AS Nama, DATE_FORMAT(so_tanggal,'%Y-%m-%d') AS Tanggal,
            so_jumlah AS Pesan, IFNULL(so_jumlah_kirim,0) AS Kirim,
            (so_jumlah - IFNULL(so_jumlah_kirim,0)) AS Kurang,
            so_dateline AS DatelineAsli
     FROM tsalesorder
     WHERE so_aktif = 'Y' AND so_close = 0
       AND so_dateline BETWEEN ? AND ?
       ${pakaiDivisi ? "AND so_divisi = ?" : ""}
     UNION ALL
     SELECT spk_nomor, spk_nama, DATE_FORMAT(spk_tanggal,'%Y-%m-%d'),
            spk_jumlah, IFNULL(spk_jumlah_kirim,0), (spk_jumlah - IFNULL(spk_jumlah_kirim,0)),
            spk_dateline
     FROM tspk
     WHERE spk_aktif = 'Y' AND spk_close = 0 AND spk_is_so = 0
       AND spk_dateline BETWEEN ? AND ?
       ${pakaiDivisi ? "AND spk_divisi = ?" : ""}
     ORDER BY DatelineAsli ASC`,
    params,
  );
  return rows;
};

// ── Tarik dari Pra Order — TIDAK menunggu pro_status_ppic='SANGGUP'.
// Syaratnya cukup pro_status='OPEN' (belum dikonversi ke Permintaan
// Harga) dan tanggal rencana kirim jatuh di periode ini. Tujuannya:
// PPIC memasukkan rencana order ke jadwal SEBAGAI bagian dari proses
// menimbang kesanggupan itu sendiri — bukan langkah sesudahnya.
const searchPraOrderKandidat = async (
  startDate,
  endDate,
  divisi = "",
  excludeNomor = "",
) => {
  let query = `
    SELECT
      h.pro_nomor AS Nomor,
      h.pro_nama_pekerjaan AS Nama,
      DATE_FORMAT(h.pro_tanggal, '%Y-%m-%d') AS Tanggal,
      h.pro_qty_rencana AS QtyRencana,
      DATE_FORMAT(h.pro_tgl_kirim, '%Y-%m-%d') AS TglKirim,
      h.pro_status_ppic AS StatusPpic,
      h.pro_divisi AS Divisi
    FROM tpraorder_hdr h
    WHERE h.pro_status = 'OPEN'
      AND h.pro_tgl_kirim BETWEEN ? AND ?
  `;
  const params = [startDate, endDate];

  if (divisi && divisi !== "0") {
    query += ` AND h.pro_divisi = ?`;
    params.push(divisi);
  }
  query += ` ORDER BY h.pro_tgl_kirim ASC`;

  const [rows] = await db.query(query, params);
  return rows;
};

// ── Info 1 SO (tambah manual) ── (tidak berubah)
const getSoInfo = async (soNomor, divisi = "", excludeNomor = "") => {
  const [rows] = await db.query(
    `SELECT Nomor, Nama, Tanggal, Pesan, Kirim, Kurang, Divisi, DatelineAsli FROM (
       SELECT so_nomor AS Nomor, so_nama AS Nama, DATE_FORMAT(so_tanggal,'%Y-%m-%d') AS Tanggal,
              so_jumlah AS Pesan, IFNULL(so_jumlah_kirim,0) AS Kirim,
              (so_jumlah - IFNULL(so_jumlah_kirim,0)) AS Kurang, so_divisi AS Divisi,
              DATE_FORMAT(so_dateline,'%Y-%m-%d') AS DatelineAsli
       FROM tsalesorder WHERE so_nomor = ?
       UNION ALL
       SELECT spk_nomor, spk_nama, DATE_FORMAT(spk_tanggal,'%Y-%m-%d'),
              spk_jumlah, IFNULL(spk_jumlah_kirim,0), (spk_jumlah - IFNULL(spk_jumlah_kirim,0)), spk_divisi,
              DATE_FORMAT(spk_dateline,'%Y-%m-%d')
       FROM tspk WHERE spk_nomor = ? AND spk_is_so = 0
     ) x LIMIT 1`,
    [soNomor, soNomor],
  );
  const row = rows[0];
  if (!row) return null;

  if (divisi && String(row.Divisi) !== String(divisi)) {
    throw new Error(
      `SO ${soNomor} bukan divisi yang sesuai dengan Cabang terpilih (Divisi SO: ${row.Divisi}).`,
    );
  }

  return row;
};

// ── Tarik dari MAP (Memo Approval Produk) — tahap sebelum SPK/SO,
// filter mspk_aktif='Y' AND mspk_close=0 (belum jadi SPK/SO), dan
// belum ditarik ke periode lain.
const searchMapKandidat = async (
  startDate,
  endDate,
  divisi = "",
  excludeNomor = "",
) => {
  let query = `
    SELECT mspk_nomor AS Nomor, mspk_nama AS Nama,
           DATE_FORMAT(mspk_tanggal,'%Y-%m-%d') AS Tanggal,
           mspk_rencana_order AS Pesan,
           0 AS Kirim,
           mspk_rencana_order AS Kurang,
           DATE_FORMAT(mspk_dateline, '%Y-%m-%d') AS DatelineAsli, mspk_divisi AS Divisi
    FROM tmemospk
    WHERE mspk_aktif = 'Y' AND mspk_close = 0
      AND mspk_dateline BETWEEN ? AND ?
  `;
  const params = [startDate, endDate];

  if (divisi && divisi !== "0") {
    query += ` AND mspk_divisi = ?`;
    params.push(divisi);
  }
  query += ` ORDER BY mspk_dateline ASC`;

  const [rows] = await db.query(query, params);
  return rows;
};

// ── Info 1 MAP (tambah manual) — dengan validasi Divisi ──
const getMapInfo = async (
  mapNomor,
  divisi = "",
  excludeNomor = "",
  periodeTgl1 = null,
  periodeTgl2 = null,
) => {
  const [rows] = await db.query(
    `SELECT
       m.mspk_nomor AS Nomor, m.mspk_nama AS Nama,
       DATE_FORMAT(m.mspk_tanggal,'%Y-%m-%d') AS Tanggal,
       m.mspk_jumlah AS Pesan,
       m.mspk_jumlah_kirim AS KirimTotal,
       m.mspk_jumlah_jadi AS RealisasiTotal,
       DATE_FORMAT(m.mspk_dateline, '%Y-%m-%d') AS DatelineAsli,
       m.mspk_divisi AS Divisi
     FROM tmemospk m WHERE m.mspk_nomor = ?`,
    [mapNomor],
  );
  const row = rows[0];
  if (!row) return null;

  if (divisi && String(row.Divisi) !== String(divisi)) {
    throw new Error(
      `MAP ${mapNomor} bukan divisi yang sesuai dengan Cabang terpilih (Divisi MAP: ${row.Divisi}).`,
    );
  }

  let kirimPeriode = 0;
  let realisasiPeriode = 0;

  if (periodeTgl1 && periodeTgl2) {
    const [[kirimRow]] = await db.query(
      `SELECT IFNULL(SUM(d.sjd_jumlah), 0) AS total
       FROM tsj_dtl_memo d
       INNER JOIN tsj_hdr_memo h ON h.sj_nomor = d.sjd_sj_nomor
       WHERE d.sjd_mspk_nomor = ? AND h.sj_tanggal BETWEEN ? AND ?`,
      [mapNomor, periodeTgl1, periodeTgl2],
    );
    kirimPeriode = Number(kirimRow.total) || 0;

    // BAST (tkesesuaianmap) yang disentuh (dibuat/diupdate) di periode
    // ini dianggap merepresentasikan realisasi periode ini — qty
    // jadinya tetap dari mspk_jumlah_jadi (satu-satunya sumber qty).
    const [[bastRow]] = await db.query(
      `SELECT COUNT(*) AS cnt FROM tkesesuaianmap
       WHERE mspk_nomor = ?
         AND (
           (date_create >= ? AND date_create < DATE_ADD(?, INTERVAL 1 DAY))
           OR (date_modify >= ? AND date_modify < DATE_ADD(?, INTERVAL 1 DAY))
         )`,
      [mapNomor, periodeTgl1, periodeTgl2, periodeTgl1, periodeTgl2],
    );
    if (Number(bastRow.cnt) > 0) {
      realisasiPeriode = Number(row.RealisasiTotal) || 0;
    }
  }

  return {
    ...row,
    Kirim: kirimPeriode,
    Kurang: Math.max(Number(row.Pesan) - Number(row.KirimTotal), 0),
    Realisasi: realisasiPeriode,
  };
};

/**
 * Lookup 1 Pra Order by nomor, untuk tombol "Tambah Baris Manual"
 * saat user ngetik nomor PRA langsung.
 * @param {string} proNomor
 * @param {string} pjwDivisi - KODE divisi header Komitmen Kirim (mis. "4"),
 *   sedangkan tpraorder_hdr.pro_divisi menyimpan NAMA divisi (mis. "GARMEN") —
 *   makanya harus dikonversi dulu, nggak bisa dibandingkan langsung.
 */
const getPraOrderInfo = async (proNomor, pjwDivisi) => {
  const [rows] = await db.query(
    `SELECT pro_nomor, pro_status, pro_divisi, pro_nama_pekerjaan,
            pro_tanggal, pro_tgl_kirim, pro_qty_rencana
     FROM tpraorder_hdr
     WHERE pro_nomor = ?`,
    [proNomor],
  );

  if (rows.length === 0) {
    throw new Error(`Pra Order ${proNomor} tidak ditemukan.`);
  }

  const pro = rows[0];

  if (pro.pro_status !== "OPEN") {
    throw new Error(
      `Pra Order ${proNomor} statusnya ${pro.pro_status}, bukan OPEN.`,
    );
  }

  if (String(pro.pro_divisi) !== String(pjwDivisi)) {
    throw new Error(
      `Pra Order ${proNomor} bukan divisi yang sesuai (divisi: ${pro.pro_divisi}).`,
    );
  }

  const [existing] = await db.query(
    `SELECT pjwd_pjw_nomor FROM tpenjadwalan_ppic_dtl WHERE pjwd_pro_nomor = ?`,
    [proNomor],
  );
  if (existing.length > 0) {
    throw new Error(
      `Pra Order ${proNomor} sudah ada di Komitmen Kirim ${existing[0].pjwd_pjw_nomor}.`,
    );
  }

  // Pesan = Total Rencana Order; belum ada yg dikirim karena belum jadi SO
  const pesan = Number(pro.pro_qty_rencana) || 0;

  return {
    Nomor: pro.pro_nomor,
    Nama: pro.pro_nama_pekerjaan,
    Tanggal: pro.pro_tanggal,
    Pesan: pesan,
    Kirim: 0,
    Kurang: pesan, // Kurang = Pesan - Kirim
    DatelineAsli: pro.pro_tgl_kirim, // ⬅ Permintaan Kirim baca dari sini
  };
};

// ── Info 1 MH (tambah manual) — dengan validasi Divisi & duplikasi ──
const getMhInfo = async (mhNomor, divisi = "", excludeNomor = "") => {
  const [rows] = await db.query(
    `SELECT mh_nomor AS Nomor, mh_nama AS Nama,
            DATE_FORMAT(mh_tanggal,'%Y-%m-%d') AS Tanggal,
            mh_jmlorder AS Pesan,
            0 AS Kirim,
            mh_jmlorder AS Kurang,
            mh_divisi AS Divisi,
            mh_status AS Status
     FROM tmintaharga WHERE mh_nomor = ?`,
    [mhNomor],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.Status === "CANCEL") {
    throw new Error(`MH ${mhNomor} sudah di-cancel.`);
  }
  if (divisi && String(row.Divisi) !== String(divisi)) {
    throw new Error(
      `MH ${mhNomor} bukan divisi yang sesuai dengan Cabang terpilih (Divisi MH: ${row.Divisi}).`,
    );
  }

  return row;
};

// ── Daftar baris detail 1 Penawaran (buat picker "pilih baris") ──
// Cuma baris yang belum jadi SPK/SO (spk kosong) DAN bukan status
// batal murni — supaya user nggak pilih baris yang udah nggak
// relevan lagi.
const getPenawaranDetailList = async (penNomor) => {
  const [hdrRows] = await db.query(
    `SELECT pen_nomor, pen_divisi FROM tpenawaran_hdr WHERE pen_nomor = ?`,
    [penNomor],
  );
  if (!hdrRows.length) return null;

  const [rows] = await db.query(
    `SELECT
       d.pend_id AS PendId,
       d.pend_nama_barang AS Nama,
       d.pend_ukuran AS Ukuran,
       d.pend_qty AS Qty,
       d.pend_harga AS Harga,
       d.pend_status AS Status,
       IFNULL(
         (SELECT so.so_nomor FROM tsalesorder so
          WHERE so.so_pen_nomor = d.pend_pen_nomor AND so.so_pen_id = d.pend_id
            AND so.so_aktif = 'Y' LIMIT 1),
         (SELECT s.spk_nomor FROM tspk s
          WHERE s.spk_pen_nomor = d.pend_pen_nomor AND s.spk_pen_id = d.pend_id
            AND s.spk_is_so = 1 AND s.spk_aktif = 'Y' LIMIT 1)
       ) AS SudahJadiSo
     FROM tpenawaran_dtl d
     WHERE d.pend_pen_nomor = ?
       AND d.pend_batal NOT LIKE 'HANYA ALTERNATIF%'
     ORDER BY d.pend_urutan`,
    [penNomor],
  );

  return { divisi: hdrRows[0].pen_divisi, items: rows };
};

// ── Info 1 baris Penawaran spesifik (setelah user pilih dari picker) ──
const getPenawaranItemInfo = async (
  penNomor,
  pendId,
  divisi = "",
  excludeNomor = "",
) => {
  const [rows] = await db.query(
    `SELECT
       h.pen_nomor AS PenNomor, h.pen_divisi AS Divisi,
       d.pend_id AS PendId, d.pend_nama_barang AS Nama,
       DATE_FORMAT(h.pen_tanggal,'%Y-%m-%d') AS Tanggal,
       d.pend_qty AS Pesan, 0 AS Kirim, d.pend_qty AS Kurang
     FROM tpenawaran_dtl d
     INNER JOIN tpenawaran_hdr h ON h.pen_nomor = d.pend_pen_nomor
     WHERE d.pend_pen_nomor = ? AND d.pend_id = ?`,
    [penNomor, pendId],
  );
  const row = rows[0];
  if (!row) return null;

  if (divisi && String(row.Divisi) !== String(divisi)) {
    throw new Error(
      `Penawaran ${penNomor} bukan divisi yang sesuai dengan Cabang terpilih (Divisi: ${row.Divisi}).`,
    );
  }

  return row;
};

// ── SINKRONISASI: cari baris MH/Penawaran yang belum resolve ke SO,
// coba resolve. Kalau resolve ke >1 SO, split jadi baris tambahan.
// Dipanggil dari getFormDetail() setiap form dibuka. ──
const resolveSourceForPeriod = async (pjwNomor) => {
  const [pendingRows] = await db.query(
    `SELECT pjwd_id, pjwd_mh_nomor, pjwd_pen_nomor, pjwd_pen_id
     FROM tpenjadwalan_ppic_dtl
     WHERE pjwd_pjw_nomor = ?
       AND pjwd_so_nomor IS NULL
       AND (pjwd_mh_nomor IS NOT NULL OR pjwd_pen_nomor IS NOT NULL)`,
    [pjwNomor],
  );
  if (!pendingRows.length) return;

  for (const row of pendingRows) {
    let soList = [];

    if (row.pjwd_mh_nomor) {
      const [found] = await db.query(
        `SELECT so.so_nomor AS SoNomor
         FROM tpenawaran_dtl pd
         INNER JOIN tsalesorder so
           ON so.so_pen_nomor = pd.pend_pen_nomor AND so.so_pen_id = pd.pend_id
           AND so.so_aktif = 'Y'
         WHERE pd.pend_minta = ?
         UNION
         SELECT s.spk_nomor
         FROM tpenawaran_dtl pd
         INNER JOIN tspk s
           ON s.spk_pen_nomor = pd.pend_pen_nomor AND s.spk_pen_id = pd.pend_id
           AND s.spk_is_so = 1 AND s.spk_aktif = 'Y'
         WHERE pd.pend_minta = ?
         UNION
         SELECT so2.so_nomor
         FROM tpenawaran_dtl pd2
         INNER JOIN tmemospk mp2
           ON mp2.mspk_pen_nomor = pd2.pend_pen_nomor AND mp2.mspk_pen_id = pd2.pend_id
         INNER JOIN tsalesorder so2 ON so2.so_memo = mp2.mspk_nomor AND so2.so_aktif = 'Y'
         WHERE pd2.pend_minta = ?`,
        [row.pjwd_mh_nomor, row.pjwd_mh_nomor, row.pjwd_mh_nomor],
      );
      soList = found.map((r) => r.SoNomor);
    } else if (row.pjwd_pen_nomor && row.pjwd_pen_id) {
      // Cek SO/SPK langsung dulu
      const [foundDirect] = await db.query(
        `SELECT so_nomor AS SoNomor FROM tsalesorder
     WHERE so_pen_nomor = ? AND so_pen_id = ? AND so_aktif = 'Y'
     UNION ALL
     SELECT spk_nomor AS SoNomor FROM tspk
     WHERE spk_pen_nomor = ? AND spk_pen_id = ? AND spk_is_so = 1 AND spk_aktif = 'Y'`,
        [
          row.pjwd_pen_nomor,
          row.pjwd_pen_id,
          row.pjwd_pen_nomor,
          row.pjwd_pen_id,
        ],
      );
      if (foundDirect.length > 0) {
        soList = foundDirect.map((r) => r.SoNomor);
      } else {
        // Belum jadi SO langsung — cek apakah udah jadi MAP dulu, lalu
        // cek apakah MAP itu udah jadi SO
        const [[mapRow]] = await db.query(
          `SELECT mspk_nomor FROM tmemospk WHERE mspk_pen_nomor = ? AND mspk_pen_id = ? LIMIT 1`,
          [row.pjwd_pen_nomor, row.pjwd_pen_id],
        );
        if (mapRow) {
          const [foundViaMap] = await db.query(
            `SELECT so_nomor AS SoNomor FROM tsalesorder WHERE so_memo = ? AND so_aktif = 'Y'`,
            [mapRow.mspk_nomor],
          );
          soList = foundViaMap.map((r) => r.SoNomor);
          // Kalau MAP-nya ketemu tapi belum jadi SO, "naikkan" baris ini
          // jadi MAP (bukan Penawaran lagi) — supaya Sumber-nya akurat
          if (soList.length === 0) {
            await db.query(
              `UPDATE tpenjadwalan_ppic_dtl SET pjwd_map_nomor = ? WHERE pjwd_id = ?`,
              [mapRow.mspk_nomor, row.pjwd_id],
            );
            continue; // lanjut ke row berikutnya, belum ada SO utk baris ini
          }
        }
      }
    }

    soList = [...new Set(soList)];

    // SO yang sudah punya baris di periode ini dilewati. Tanpa ini UPDATE/INSERT di
    // bawah menabrak UNIQUE uq_pjwd_so dan form periode tidak bisa dibuka sama sekali.
    if (soList.length) {
      const [sudah] = await db.query(
        `SELECT pjwd_so_nomor AS so FROM tpenjadwalan_ppic_dtl
         WHERE pjwd_pjw_nomor = ? AND pjwd_so_nomor IN (?)`,
        [pjwNomor, soList],
      );
      const terpakai = new Set(sudah.map((r) => r.so));
      soList = soList.filter((n) => !terpakai.has(n));
    }

    if (soList.length === 0) continue; // belum jadi SO / SO-nya sudah ada di periode ini

    // Baris pertama: update baris existing
    await db.query(
      `UPDATE tpenjadwalan_ppic_dtl SET pjwd_so_nomor = ? WHERE pjwd_id = ?`,
      [soList[0], row.pjwd_id],
    );

    // Sisanya (kalau pecah jadi >1 SO): insert baris BARU, salin
    // pjwd_mh_nomor/pjwd_pen_nomor asal untuk jejak asal-usul, tapi
    // dengan pjwd_so_nomor masing-masing yang berbeda.
    for (let i = 1; i < soList.length; i++) {
      await db.query(
        `INSERT INTO tpenjadwalan_ppic_dtl
           (pjwd_pjw_nomor, pjwd_so_nomor, pjwd_mh_nomor, pjwd_pen_nomor, pjwd_pen_id,
            pjwd_rencana, pjwd_status_permintaan)
         VALUES (?, ?, ?, ?, ?, 0, 'CLOSE')`,
        [
          pjwNomor,
          soList[i],
          row.pjwd_mh_nomor,
          row.pjwd_pen_nomor,
          row.pjwd_pen_id,
        ],
      );
    }
  }
};

// ── Kapasitas produksi (SMV x Rencana vs jam kerja x hari x operator) ──
// Hanya P04 dan periode Open. Data operator HRD baru valid sampai akhir
// Desember 2026; periode setelah itu dikembalikan operator = null sampai
// jumlah operator 2027 diisi.
const KAPASITAS_CABANG = "P04";
const getKapasitasInfo = async (hdr) => {
  if (hdr.pjw_cab !== KAPASITAS_CABANG || hdr.pjw_close !== "N") return null;

  const k = (await getPencariKapasitas())(hdr.pjw_tgl1);
  return {
    hari: k ? Number(k.Hari) : null,
    jam: k ? Number(k.Jam) : null,
    operator: k ? Number(k.Operator) : null,
    perBagian: {},
    smv: await getSmvMap(),
  };
};

// SMV untuk hitungan kapasitas Komitmen Kirim. Kapasitas hanya dipakai
// Corporate (divisi 4); divisi 3 (Kaosan) tidak memakai kapasitas.
const DIVISI_SMV_KAPASITAS = 4;
const getSmvMap = async (divisi = DIVISI_SMV_KAPASITAS) => {
  const [rows] = await db.query(
    `SELECT smv_jo_kode AS jo, smv_menit AS menit
     FROM tsmv_jenisorder
     WHERE smv_cab = ? AND smv_divisi = ?`,
    [KAPASITAS_CABANG, divisi],
  );
  const smv = {};
  for (const r of rows) {
    smv[String(r.jo).toUpperCase()] = r.menit === null ? null : Number(r.menit);
  }
  return smv;
};

// Beban (menit) per periode. Baris Pra Order murni (belum jadi MAP/SO) dibaca
// jenis ordernya dari tpraorder_hdr. `kecuali` dipakai saat mengecek sebuah
// dokumen supaya bebannya sendiri tidak terhitung dua kali:
//   proNomor : baris Pra Order murni dengan nomor itu
//   soNomor  : baris yang sudah menunjuk SO itu
//   mapNomor : baris MAP/Penawaran yang menunjuk memo itu dan belum punya SO
const hitungBebanPeriode = async (nomorList, smv, kecuali = {}) => {
  const { proNomor = null, soNomor = null, mapNomor = null } = kecuali;
  const hasil = {};
  for (const n of nomorList) hasil[n] = { bebanMenit: 0, tanpaSmvPcs: 0 };
  if (!nomorList.length) return hasil;

  const tambah = (rows) => {
    for (const r of rows) {
      const pcs = Number(r.rencana) || 0;
      const menit = r.jo ? smv[r.jo] : null;
      if (menit === null || menit === undefined)
        hasil[r.nomor].tanpaSmvPcs += pcs;
      else hasil[r.nomor].bebanMenit += pcs * menit;
    }
  };

  const [rows] = await db.query(
    `SELECT d.pjwd_pjw_nomor AS nomor,
            UPPER(COALESCE(so.so_jo_kode, sp.spk_jo_kode, mp.MSpk_jo_kode)) AS jo,
            SUM(d.pjwd_rencana) AS rencana
     FROM tpenjadwalan_ppic_dtl d
     LEFT JOIN tsalesorder sm
       ON sm.so_memo = d.pjwd_map_nomor
       AND sm.so_aktif = 'Y'
       AND d.pjwd_so_nomor IS NULL
       AND sm.so_nomor = (
         SELECT MIN(x.so_nomor) FROM tsalesorder x
         WHERE x.so_memo = d.pjwd_map_nomor AND x.so_aktif = 'Y')
     LEFT JOIN tsalesorder so
       ON so.so_nomor = COALESCE(d.pjwd_so_nomor, sm.so_nomor)
     LEFT JOIN tspk sp
       ON sp.spk_nomor = CONVERT(COALESCE(d.pjwd_so_nomor, sm.so_nomor) USING latin1)
       AND sp.spk_is_so = 0
       AND so.so_nomor IS NULL
     LEFT JOIN tmemospk mp
       ON mp.mspk_nomor = CONVERT(d.pjwd_map_nomor USING latin1)
       AND sm.so_nomor IS NULL
     WHERE d.pjwd_pjw_nomor IN (?)
       AND NOT (d.pjwd_pro_nomor IS NOT NULL
                AND d.pjwd_so_nomor IS NULL AND d.pjwd_map_nomor IS NULL)
       ${soNomor ? "AND (d.pjwd_so_nomor IS NULL OR d.pjwd_so_nomor <> ?)" : ""}
       ${
         mapNomor
           ? "AND (d.pjwd_map_nomor IS NULL OR d.pjwd_map_nomor <> ? OR d.pjwd_so_nomor IS NOT NULL)"
           : ""
       }
     GROUP BY d.pjwd_pjw_nomor, jo`,
    [nomorList, ...(soNomor ? [soNomor] : []), ...(mapNomor ? [mapNomor] : [])],
  );
  tambah(rows);

  try {
    const [proRows] = await db.query(
      `SELECT d.pjwd_pjw_nomor AS nomor,
              UPPER(pr.pro_jo_kode) AS jo,
              SUM(d.pjwd_rencana) AS rencana
       FROM tpenjadwalan_ppic_dtl d
       LEFT JOIN tpraorder_hdr pr ON pr.pro_nomor = d.pjwd_pro_nomor
       WHERE d.pjwd_pjw_nomor IN (?)
         AND d.pjwd_pro_nomor IS NOT NULL
         AND d.pjwd_so_nomor IS NULL AND d.pjwd_map_nomor IS NULL
         ${proNomor ? "AND d.pjwd_pro_nomor <> ?" : ""}
       GROUP BY d.pjwd_pjw_nomor, jo`,
      proNomor ? [nomorList, proNomor] : [nomorList],
    );
    tambah(proRows);
  } catch (e) {
    console.error("Gagal hitung beban Pra Order di periode:", e);
  }
  return hasil;
};

// Ringkasan kapasitas per periode untuk Browse. Hanya P04 Open dan periode yang
// operatornya sudah ada datanya. Gagal apa pun -> {} supaya Browse tidak ikut gagal.
const getKapasitasBrowse = async (periode) => {
  try {
    const target = periode.filter(
      (p) => p.Cabang === KAPASITAS_CABANG && p.Close === "N",
    );
    if (!target.length) return {};

    const cari = await getPencariKapasitas();

    const smv = await getSmvMap();
    const beban = await hitungBebanPeriode(
      target.map((p) => p.Nomor),
      smv,
    );

    const hasil = {};
    for (const p of target) {
      const k = cari(p.TglAwal);
      if (!k) continue;
      const kapasitasMenit = Number(k.KapasitasMenit);
      const { bebanMenit, tanpaSmvPcs } = beban[p.Nomor];
      hasil[p.Nomor] = {
        kapasitasMenit,
        bebanMenit,
        persen: (bebanMenit / kapasitasMenit) * 100,
        tanpaSmvPcs,
      };
    }
    return hasil;
  } catch (e) {
    console.error("Gagal hitung kapasitas browse:", e);
    return {};
  }
};

// ── Peringatan kapasitas saat memilih Tgl Rencana Kirim di Pra Order Garmen.
// Hanya informatif. status: TIDAK_BERLAKU | PERIODE_TIDAK_ADA |
// KAPASITAS_BELUM_ADA | AMAN | HAMPIR_PENUH | MELEBIHI
const BATAS_HAMPIR_PENUH = 90;

const cekKapasitasTanggal = async ({
  divisi,
  tanggal,
  qty,
  joKode,
  proNomor,
  soNomor,
  mapNomor,
  cab,
}) => {
  const tgl = String(tanggal || "").substring(0, 10);
  if (
    String(divisi) !== "4" ||
    (cab && String(cab) !== KAPASITAS_CABANG) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(tgl)
  ) {
    return { status: "TIDAK_BERLAKU" };
  }

  const [[per]] = await db.query(
    `SELECT pjw_nomor AS nomor,
            DATE_FORMAT(pjw_tgl1, '%Y-%m-%d') AS tgl1,
            DATE_FORMAT(pjw_tgl2, '%Y-%m-%d') AS tgl2
     FROM tpenjadwalan_ppic_hdr
     WHERE pjw_cab = ? AND pjw_divisi = ? AND pjw_close = 'N'
       AND ? BETWEEN pjw_tgl1 AND pjw_tgl2
     ORDER BY pjw_tgl1 LIMIT 1`,
    [KAPASITAS_CABANG, 4, tgl],
  );
  if (!per) return { status: "PERIODE_TIDAK_ADA" };
  const k = (await getPencariKapasitas())(per.tgl1);
  if (!k) return { status: "KAPASITAS_BELUM_ADA", periode: per };
  const kapasitasMenit = Number(k.KapasitasMenit);

  const smv = await getSmvMap();
  const beban = await hitungBebanPeriode([per.nomor], smv, {
    proNomor: proNomor || null,
    soNomor: soNomor || null,
    mapNomor: mapNomor || null,
  });
  const bebanMenit = beban[per.nomor].bebanMenit;

  const jo = String(joKode || "")
    .trim()
    .toUpperCase();
  const menitJo = jo ? smv[jo] : null;
  const smvKosong = menitJo === null || menitJo === undefined;
  const bebanSendiri = smvKosong ? 0 : (Number(qty) || 0) * menitJo;

  const total = bebanMenit + bebanSendiri;
  const persenSesudah = (total / kapasitasMenit) * 100;

  let status = "AMAN";
  if (persenSesudah > 100) status = "MELEBIHI";
  else if (persenSesudah > BATAS_HAMPIR_PENUH) status = "HAMPIR_PENUH";

  return {
    status,
    periode: per,
    kapasitasMenit,
    bebanMenit,
    bebanSendiriMenit: bebanSendiri,
    sisaMenit: kapasitasMenit - total,
    persenSebelum: Math.round((bebanMenit / kapasitasMenit) * 1000) / 10,
    persenSesudah: Math.round(persenSesudah * 10) / 10,
    smvKosong,
  };
};

// ── Load untuk mode edit ── (tidak berubah, tetap panggil getDetail dari service browse)
const getFormDetail = async (nomor) => {
  const [hdrRows] = await db.query(
    `SELECT h.pjw_nomor, DATE_FORMAT(h.pjw_tgl1, '%Y-%m-%d') AS pjw_tgl1,
          DATE_FORMAT(h.pjw_tgl2, '%Y-%m-%d') AS pjw_tgl2,
          h.pjw_cab, h.pjw_divisi, h.pjw_keterangan, h.pjw_close
     FROM tpenjadwalan_ppic_hdr h WHERE h.pjw_nomor = ?`,
    [nomor],
  );
  if (!hdrRows.length) return null;

  if (isHeaderKaosan(hdrRows[0].pjw_cab, hdrRows[0].pjw_divisi)) {
    throw new Error(PESAN_KAOSAN);
  }

  try {
    await resolveSourceForPeriod(nomor);
  } catch (e) {
    console.error(`Resolve sumber periode ${nomor} gagal:`, e.message);
  }
  await sinkronSoKePeriode(nomor);

  const penjadwalanPpicService = require("./penjadwalanPpicService");
  const detail = await penjadwalanPpicService.getDetail(nomor);
  const kapasitas = await getKapasitasInfo(hdrRows[0]);
  return { header: hdrRows[0], detail, kapasitas };
};

// ── Save — sekarang so_nomor boleh kosong asal pro_nomor ada ──
const saveData = async (payload, userKode, userBagian) => {
  const {
    pjw_nomor,
    pjw_tgl1,
    pjw_tgl2,
    pjw_cab,
    pjw_divisi,
    pjw_keterangan,
    detail = [],
  } = payload;

  if (!pjw_tgl1 || !pjw_tgl2) throw new Error("Periode wajib diisi.");
  if (isHeaderKaosan(pjw_cab, pjw_divisi)) throw new Error(PESAN_KAOSAN);
  if (pjw_nomor) await assertBukanHeaderKaosan(pjw_nomor);
  if (!detail.length)
    throw new Error("Minimal satu SO/Pra Order/MAP harus ditambahkan.");

  const isAdmin = (userKode || "").toUpperCase() === "ADMIN";
  const bagianUpper = (userBagian || "").toUpperCase();
  const isPpic = !isAdmin && bagianUpper === "PPIC";
  const isMarketing = !isAdmin && bagianUpper === "MARKETING";

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const tahun = new Date(pjw_tgl1).getFullYear();
    let nomor = pjw_nomor;

    let existingByKey = {};
    if (nomor) {
      const [oldRows] = await conn.query(
        `SELECT pjwd_so_nomor, pjwd_pro_nomor, pjwd_map_nomor,
                pjwd_rencana, pjwd_tgl_permintaan_kirim, pjwd_status_permintaan,
                pjwd_tgl_kesepakatan, pjwd_ket_kesepakatan
         FROM tpenjadwalan_ppic_dtl WHERE pjwd_pjw_nomor = ?`,
        [nomor],
      );
      for (const r of oldRows) {
        const key = r.pjwd_so_nomor || r.pjwd_pro_nomor || r.pjwd_map_nomor;
        existingByKey[key] = r;
      }
    }

    if (nomor) {
      await conn.query(
        `UPDATE tpenjadwalan_ppic_hdr SET
           pjw_tgl1 = ?, pjw_tgl2 = ?, pjw_cab = ?, pjw_divisi = ?, pjw_keterangan = ?,
           user_modified = ?, date_modified = NOW()
         WHERE pjw_nomor = ?`,
        [
          pjw_tgl1,
          pjw_tgl2,
          pjw_cab || "",
          pjw_divisi || null,
          pjw_keterangan || "",
          userKode,
          nomor,
        ],
      );
    } else {
      nomor = await generateNomor(tahun);
      await conn.query(
        `INSERT INTO tpenjadwalan_ppic_hdr
           (pjw_nomor, pjw_tgl1, pjw_tgl2, pjw_cab, pjw_divisi, pjw_keterangan, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          nomor,
          pjw_tgl1,
          pjw_tgl2,
          pjw_cab || "",
          pjw_divisi || null,
          pjw_keterangan || "",
          userKode,
        ],
      );
    }

    await conn.query(
      `DELETE FROM tpenjadwalan_ppic_dtl WHERE pjwd_pjw_nomor = ?`,
      [nomor],
    );

    for (const row of detail) {
      if (!row.SoNomor && !row.NomorPraOrder && !row.MapNomor) continue;

      const key = row.SoNomor || row.NomorPraOrder || row.MapNomor;
      const old = existingByKey[key];

      let rencana = Number(row.Rencana) || 0;
      let permintaanKirim = row.PermintaanKirim || null;
      let statusPermintaan = row.StatusPermintaan || "CLOSE";
      let kesepakatan = row.Kesepakatan || null;
      let ketKesepakatan = row.KetKesepakatan || "";

      if (isPpic) {
        rencana = old ? old.pjwd_rencana : rencana;
        permintaanKirim = old ? old.pjwd_tgl_permintaan_kirim : permintaanKirim;
        statusPermintaan = old ? old.pjwd_status_permintaan : statusPermintaan;
      } else if (isMarketing) {
        kesepakatan = old ? old.pjwd_tgl_kesepakatan : kesepakatan;
        ketKesepakatan = old ? old.pjwd_ket_kesepakatan : ketKesepakatan;
      }

      await conn.query(
        `INSERT INTO tpenjadwalan_ppic_dtl
           (pjwd_pjw_nomor, pjwd_so_nomor, pjwd_pro_nomor, pjwd_map_nomor, pjwd_rencana,
            pjwd_tgl_permintaan_kirim, pjwd_status_permintaan,
            pjwd_tgl_kesepakatan, pjwd_ket_kesepakatan)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nomor,
          row.SoNomor || null,
          row.NomorPraOrder || null,
          row.MapNomor || null,
          rencana,
          permintaanKirim,
          statusPermintaan,
          kesepakatan,
          ketKesepakatan,
        ],
      );
    }

    await conn.commit();
    return { nomor };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ═══════════════════════════════════════════════════════════
// GRANULAR ROW-LEVEL OPERATIONS — untuk realtime auto-save
// Menggantikan pola delete-lalu-insert-ulang saveData() lama.
// Setiap operasi langsung commit ke DB satu unit kerja saja.
// ═══════════════════════════════════════════════════════════

const FIELD_OWNERSHIP = {
  pjwd_rencana: "MARKETING",
  pjwd_ket_rencana: "MARKETING",
  pjwd_tgl_permintaan_kirim: "MARKETING",
  pjwd_status_permintaan: "MARKETING",
  pjwd_tgl_kesepakatan: "NOT_MARKETING", // ⬅ diubah dari "PPIC"
  pjwd_qty_kesepakatan: "NOT_MARKETING",
  pjwd_ket_kesepakatan: "NOT_MARKETING", // ⬅ diubah dari "PPIC"
  pjwd_nama_manual: "MARKETING",
  pjwd_pesan_manual: "MARKETING",
  pjwd_kirim_manual: "MARKETING",
  pjwd_realisasi_manual: "MARKETING",
};

const HEADER_FIELD_OWNERSHIP = {
  pjw_tgl1: "MARKETING",
  pjw_tgl2: "MARKETING",
  pjw_cab: "MARKETING",
  pjw_divisi: "MARKETING",
  pjw_keterangan: "MARKETING",
};

const assertFieldOwnership = (field, ownershipMap, userKode, userBagian) => {
  const isAdmin = (userKode || "").toUpperCase() === "ADMIN";
  if (isAdmin) return;

  const owner = ownershipMap[field];
  if (!owner) return;

  const bagianUpper = (userBagian || "").toUpperCase();

  if (owner === "NOT_MARKETING") {
    if (bagianUpper === "MARKETING") {
      throw new Error("Field ini tidak bisa diubah oleh bagian Marketing.");
    }
    return;
  }

  // AUDIT diberi akses sama seperti MARKETING untuk field-field ini
  // (Rencana, Ket Rencana, Permintaan Kirim, dst) — permintaan khusus.
  if (owner === "MARKETING" && bagianUpper === "AUDIT") return;

  if (bagianUpper !== owner) {
    throw new Error(`Field ini hanya bisa diubah oleh bagian ${owner}.`);
  }
};

// ── UPDATE HEADER — satu field per call (Periode/Cabang/Keterangan) ──
const updateHeaderField = async (
  pjwNomor,
  field,
  value,
  userKode,
  userBagian,
) => {
  if (!Object.prototype.hasOwnProperty.call(HEADER_FIELD_OWNERSHIP, field)) {
    throw new Error("Field header tidak dikenal.");
  }
  assertFieldOwnership(field, HEADER_FIELD_OWNERSHIP, userKode, userBagian);

  const [[hLama]] = await db.query(
    `SELECT pjw_cab, pjw_divisi FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor = ?`,
    [pjwNomor],
  );
  if (hLama) {
    const kaosanLama = isHeaderKaosan(hLama.pjw_cab, hLama.pjw_divisi);
    const cabBaru = field === "pjw_cab" ? value : hLama.pjw_cab;
    const divisiBaru = field === "pjw_divisi" ? value : hLama.pjw_divisi;
    // Header Kaosan: hanya Keterangan yang boleh diubah. Header lain tidak
    // boleh dijadikan P04 divisi 3.
    if (
      kaosanLama
        ? field !== "pjw_keterangan"
        : isHeaderKaosan(cabBaru, divisiBaru)
    ) {
      throw new Error(PESAN_KAOSAN);
    }
  }

  await db.query(
    `UPDATE tpenjadwalan_ppic_hdr SET ${field} = ?, user_modified = ?, date_modified = NOW() WHERE pjw_nomor = ?`,
    [value, userKode, pjwNomor],
  );
  return { pjw_nomor: pjwNomor, field, value };
};

// ── CREATE HEADER (baru — sebelumnya bagian dari saveData()) ──
const createHeader = async (payload, userKode, userBagian) => {
  const isAdmin = (userKode || "").toUpperCase() === "ADMIN";
  const bagianUpper = (userBagian || "").toUpperCase();
  if (!isAdmin && bagianUpper !== "MARKETING" && bagianUpper !== "AUDIT") {
    throw new Error(
      "Membuat Komitmen Kirim baru hanya bisa dilakukan oleh bagian MARKETING.",
    );
  }

  const { pjw_tgl1, pjw_tgl2, pjw_cab, pjw_divisi, pjw_keterangan } = payload;
  if (isHeaderKaosan(pjw_cab, pjw_divisi)) throw new Error(PESAN_KAOSAN);
  if (!pjw_tgl1 || !pjw_tgl2) throw new Error("Periode wajib diisi.");

  const tahun = new Date(pjw_tgl1).getFullYear();
  const nomor = await generateNomor(tahun);

  await db.query(
    `INSERT INTO tpenjadwalan_ppic_hdr
       (pjw_nomor, pjw_tgl1, pjw_tgl2, pjw_cab, pjw_divisi, pjw_keterangan, user_create, date_create)
     VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      nomor,
      pjw_tgl1,
      pjw_tgl2,
      pjw_cab || "",
      pjw_divisi || null,
      pjw_keterangan || "",
      userKode,
    ],
  );
  const jumlahSo = await sinkronSoKePeriode(nomor, userKode);
  return { nomor, jumlahSo };
};

// ── Helper: total Rencana SAAT INI untuk satu periode, opsional exclude
// satu baris (dipakai saat update baris itu sendiri, supaya tidak
// menghitung nilai lamanya dobel dengan nilai barunya).
const getTotalRencana = async (pjwNomor, excludePjwdId = null, tipe = "SO") => {
  let query = `SELECT IFNULL(SUM(pjwd_rencana), 0) AS total FROM tpenjadwalan_ppic_dtl WHERE pjwd_pjw_nomor = ? AND pjwd_tipe = ?`;
  const params = [pjwNomor, tipe];
  if (excludePjwdId) {
    query += ` AND pjwd_id <> ?`;
    params.push(excludePjwdId);
  }
  const [[row]] = await db.query(query, params);
  return Number(row.total) || 0;
};

// Kapasitas kirim mingguan (pcs) per cabang. P04 tidak pakai batas pcs:
// batasnya kapasitas menit (jam kerja x hari x operator) di getKapasitasInfo.
const CABANG_CAPACITY = {
  P01: 75000,
};
const DEFAULT_CAPACITY = 15000;

// null = tanpa peringatan pcs
const getCapacity = (cabang) =>
  cabang === KAPASITAS_CABANG
    ? null
    : CABANG_CAPACITY[cabang] || DEFAULT_CAPACITY;

// ── ADD DETAIL ROW — satu baris SO/Pra Order/MAP ──
const addDetailRow = async (pjwNomor, rowData, userKode, userBagian) => {
  const isAdmin = (userKode || "").toUpperCase() === "ADMIN";
  const bagianUpper = (userBagian || "").toUpperCase();
  if (!isAdmin && bagianUpper !== "MARKETING" && bagianUpper !== "AUDIT") {
    throw new Error(
      "Menambah baris hanya bisa dilakukan oleh bagian MARKETING.",
    );
  }
  const {
    Tipe,
    SoNomor,
    NomorPraOrder,
    MapNomor,
    MhNomor,
    PenNomor,
    PenId,
    Rencana,
    Realisasi,
    Pesan,
    Kirim,
    PermintaanKirim,
    NamaManual,
    PesanManual,
    KirimManual,
    RealisasiManual,
  } = rowData;
  const tipe = Tipe === "MAP" ? "MAP" : "SO";
  const isManual =
    !SoNomor && !NomorPraOrder && !MapNomor && !MhNomor && !PenNomor;
  if (isManual && !NamaManual) {
    throw new Error("Baris manual harus punya Nama.");
  }
  if (tipe === "MAP" && SoNomor) {
    throw new Error(
      "Nomor SO tidak bisa ditambahkan ke Komitmen Kirim MAP/Sampel. Tambahkan lewat tab Komitmen Kirim SO.",
    );
  }

  // Untuk tab MAP: Rencana otomatis = Pesan (qty penuh), bukan diisi
  // manual — beda dari keputusan awal ("qty sampel manual"), diganti
  // sesuai arahan terbaru: Rencana=Pesan berarti Close otomatis.
  const rencanaVal = tipe === "MAP" ? Number(Pesan) || 0 : Number(Rencana) || 0;
  const realisasiVal =
    tipe === "MAP" && !isManual ? Number(Realisasi) || 0 : null;
  // Pesan/Kirim untuk MAP: snapshot mspk_jumlah/qty kirim SJ dari
  // getMapInfo saat baris ditarik — sebelumnya salah dihardcode 0,
  // sekarang ambil dari nilai yang dikirim frontend.
  const pesanVal = tipe === "MAP" && !isManual ? Number(Pesan) || 0 : null;
  const kirimVal = tipe === "MAP" && !isManual ? Number(Kirim) || 0 : null;

  const [[hdrRow]] = await db.query(
    `SELECT pjw_cab, pjw_divisi FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor = ?`,
    [pjwNomor],
  );
  if (hdrRow && isHeaderKaosan(hdrRow.pjw_cab, hdrRow.pjw_divisi)) {
    throw new Error("Baris Kaosan masuk otomatis berdasarkan dateline.");
  }
  const batasKapasitas = getCapacity(hdrRow?.pjw_cab);

  const totalSekarang = await getTotalRencana(pjwNomor, null, tipe);
  const totalSetelah = totalSekarang + rencanaVal;
  const melebihiBatas =
    tipe === "SO" && batasKapasitas !== null && totalSetelah > batasKapasitas;
  const permintaanKirimSafe = PermintaanKirim
    ? String(PermintaanKirim).substring(0, 10)
    : null;
  const [result] = await db.query(
    `INSERT INTO tpenjadwalan_ppic_dtl
       (pjwd_pjw_nomor, pjwd_tipe, pjwd_so_nomor, pjwd_pro_nomor, pjwd_map_nomor, pjwd_mh_nomor, pjwd_pen_nomor, pjwd_pen_id, pjwd_rencana,
        pjwd_tgl_permintaan_kirim, pjwd_status_permintaan, pjwd_user_create,
        pjwd_nama_manual, pjwd_pesan_manual, pjwd_kirim_manual, pjwd_realisasi_manual)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CLOSE', ?, ?, ?, ?, ?)`,
    [
      pjwNomor,
      tipe,
      SoNomor || null,
      NomorPraOrder || null,
      MapNomor || null,
      MhNomor || null,
      PenNomor || null,
      PenId || null,
      rencanaVal,
      permintaanKirimSafe,
      userKode,
      isManual ? NamaManual : null,
      isManual ? Number(PesanManual) || 0 : pesanVal,
      isManual ? Number(KirimManual) || 0 : kirimVal,
      isManual ? Number(RealisasiManual) || 0 : realisasiVal,
    ],
  );
  if (SoNomor) {
    try {
      await db.query(
        `INSERT IGNORE INTO tpenjadwalan_ppic_so_log
           (pso_so_nomor, pso_pjw_nomor, pso_sumber) VALUES (?, ?, 'MANUAL')`,
        [SoNomor, pjwNomor],
      );
    } catch (e) {
      console.error("Gagal catat log SO manual:", e.message);
    }
  }
  return {
    pjwd_id: result.insertId,
    warning: melebihiBatas ? { totalSetelah, batas: batasKapasitas } : null,
  };
};

// ── UPDATE DETAIL FIELD — satu kolom di satu baris ──
const DATE_FIELDS = ["pjwd_tgl_permintaan_kirim", "pjwd_tgl_kesepakatan"];

const updateDetailField = async (
  pjwdId,
  field,
  value,
  userKode,
  userBagian,
) => {
  if (!Object.prototype.hasOwnProperty.call(FIELD_OWNERSHIP, field)) {
    throw new Error("Field detail tidak dikenal.");
  }
  assertFieldOwnership(field, FIELD_OWNERSHIP, userKode, userBagian);

  if (
    [
      "pjwd_tgl_kesepakatan",
      "pjwd_qty_kesepakatan",
      "pjwd_ket_kesepakatan",
    ].includes(field)
  ) {
    await assertBarisBukanKaosan(
      pjwdId,
      "Planning dan reschedule Kaosan diisi lewat tampilan Kaosan.",
    );
  }

  let sanitizedValue = value;
  if (DATE_FIELDS.includes(field) && (value === "" || value === undefined)) {
    sanitizedValue = null;
  }

  let breakdownDihapus = false;
  let rencanaBerubah = false;
  let melebihiBatas = false;
  let totalSetelah = null;
  let batasKapasitas = null;

  if (field === "pjwd_rencana") {
    const [[row]] = await db.query(
      `SELECT d.pjwd_pjw_nomor, d.pjwd_tipe, d.pjwd_rencana, h.pjw_cab
       FROM tpenjadwalan_ppic_dtl d
       INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
       WHERE d.pjwd_id = ?`,
      [pjwdId],
    );
    if (!row) throw new Error("Baris tidak ditemukan.");

    rencanaBerubah = (Number(value) || 0) !== (Number(row.pjwd_rencana) || 0);

    if (row.pjwd_tipe === "SO") {
      batasKapasitas = getCapacity(row.pjw_cab);
      const rencanaBaru = Number(value) || 0;
      const totalLain = await getTotalRencana(row.pjwd_pjw_nomor, pjwdId, "SO");
      totalSetelah = totalLain + rencanaBaru;
      melebihiBatas = batasKapasitas !== null && totalSetelah > batasKapasitas;
    }
  }

  if (field === "pjwd_tgl_kesepakatan") {
    const [[b]] = await db.query(
      `SELECT COUNT(*) AS n FROM tpenjadwalan_ppic_kesepakatan WHERE pjwk_pjwd_id = ?`,
      [pjwdId],
    );
    if (Number(b.n) > 0)
      throw new Error(
        "Kesepakatan sudah dipecah (breakdown). Ubah lewat dialog breakdown.",
      );
  }

  await db.query(
    `UPDATE tpenjadwalan_ppic_dtl SET ${field} = ? WHERE pjwd_id = ?`,
    [sanitizedValue, pjwdId],
  );

  if (field === "pjwd_rencana" && rencanaBerubah) {
    const [del] = await db.query(
      `DELETE FROM tpenjadwalan_ppic_kesepakatan WHERE pjwk_pjwd_id = ?`,
      [pjwdId],
    );
    breakdownDihapus = del.affectedRows > 0;
  }

  return {
    pjwd_id: Number(pjwdId),
    field,
    value: sanitizedValue,
    warning: melebihiBatas ? { totalSetelah, batas: batasKapasitas } : null,
    breakdownDihapus,
  };
};

// ── DELETE DETAIL ROW ──
const deleteDetailRow = async (pjwdId, userKode, userBagian) => {
  const isAdmin = (userKode || "").toUpperCase() === "ADMIN";
  const bagianUpper = (userBagian || "").toUpperCase();
  if (!isAdmin && bagianUpper !== "MARKETING" && bagianUpper !== "AUDIT") {
    throw new Error(
      "Menghapus baris hanya bisa dilakukan oleh bagian MARKETING.",
    );
  }
  await assertBarisBukanKaosan(pjwdId, "Baris Kaosan tidak bisa dihapus.");
  await db.query(
    `DELETE FROM tpenjadwalan_ppic_kesepakatan WHERE pjwk_pjwd_id = ?`,
    [pjwdId],
  );
  await db.query(`DELETE FROM tpenjadwalan_ppic_dtl WHERE pjwd_id = ?`, [
    pjwdId,
  ]);
  return { pjwd_id: Number(pjwdId) }; // ⬅ cast ke Number
};

// ═══════════════════════════════════════════════════════════
// PINDAH PERIODE OTOMATIS — saat Kesepakatan mundur/maju ke
// minggu lain. Dua tahap: cek target (utk dialog konfirmasi),
// lalu eksekusi (transaksional).
// ═══════════════════════════════════════════════════════════

const getMondayOfWeek = (dateStr) => {
  const d = new Date(dateStr + "T00:00:00");
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diff);
  return mon;
};
const toLocalDate = (d) => {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const getWeekRange = (tanggal) => {
  const monday = getMondayOfWeek(tanggal);
  const saturday = new Date(monday);
  saturday.setDate(monday.getDate() + 5);
  return { tgl1: toLocalDate(monday), tgl2: toLocalDate(saturday) };
};

// ── CEK TARGET (dipanggil saat blur, SEBELUM pindah beneran) ──
const checkTargetPeriod = async (pjwdId, tanggalBaru) => {
  const [[row]] = await db.query(
    `SELECT d.pjwd_so_nomor, d.pjwd_pro_nomor, d.pjwd_map_nomor,
            h.pjw_tgl1, h.pjw_tgl2, h.pjw_cab, h.pjw_divisi
     FROM tpenjadwalan_ppic_dtl d
     INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
     WHERE d.pjwd_id = ?`,
    [pjwdId],
  );
  if (!row) throw new Error("Baris tidak ditemukan.");
  if (isHeaderKaosan(row.pjw_cab, row.pjw_divisi)) {
    throw new Error("Pindah minggu Kaosan lewat Planning atau Reschedule.");
  }

  if (tanggalBaru >= row.pjw_tgl1 && tanggalBaru <= row.pjw_tgl2) {
    return { needMove: false };
  }

  const arah = tanggalBaru < row.pjw_tgl1 ? "MAJU" : "MUNDUR";

  const { tgl1, tgl2 } = getWeekRange(tanggalBaru);
  const [[target]] = await db.query(
    `SELECT pjw_nomor FROM tpenjadwalan_ppic_hdr
     WHERE pjw_cab = ? AND pjw_close = 'N' AND ? BETWEEN pjw_tgl1 AND pjw_tgl2
       AND ${BUKAN_HEADER_KAOSAN}
     LIMIT 1`,
    [row.pjw_cab, tanggalBaru],
  );

  return {
    needMove: true,
    arah,
    willCreateNew: !target,
    targetNomor: target ? target.pjw_nomor : null,
    targetTgl1: tgl1,
    targetTgl2: tgl2,
  };
};

// ── EKSEKUSI PINDAH (dipanggil setelah PPIC konfirmasi dialog) ──
const moveDetailRowToPeriod = async (
  pjwdId,
  tanggalBaru,
  userKode,
  userBagian,
) => {
  assertFieldOwnership(
    "pjwd_tgl_kesepakatan",
    FIELD_OWNERSHIP,
    userKode,
    userBagian,
  );

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[row]] = await conn.query(
      `SELECT d.pjwd_pjw_nomor, d.pjwd_so_nomor, d.pjwd_pro_nomor, d.pjwd_map_nomor, d.pjwd_rencana,
              h.pjw_cab, h.pjw_divisi, h.pjw_tgl1, h.pjw_tgl2
       FROM tpenjadwalan_ppic_dtl d
       INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
       WHERE d.pjwd_id = ? FOR UPDATE`,
      [pjwdId],
    );
    if (!row) throw new Error("Baris tidak ditemukan.");
    if (isHeaderKaosan(row.pjw_cab, row.pjw_divisi)) {
      throw new Error("Pindah minggu Kaosan lewat Planning atau Reschedule.");
    }

    const [[adaBd]] = await conn.query(
      `SELECT COUNT(*) AS n FROM tpenjadwalan_ppic_kesepakatan WHERE pjwk_pjwd_id = ?`,
      [pjwdId],
    );
    if (Number(adaBd.n) > 0)
      throw new Error(
        "Kesepakatan sudah dipecah (breakdown). Ubah lewat dialog breakdown.",
      );

    if (tanggalBaru >= row.pjw_tgl1 && tanggalBaru <= row.pjw_tgl2) {
      await conn.query(
        `UPDATE tpenjadwalan_ppic_dtl SET pjwd_tgl_kesepakatan = ? WHERE pjwd_id = ?`,
        [tanggalBaru, pjwdId],
      );
      await conn.commit();
      return {
        moved: false,
        nomor: row.pjwd_pjw_nomor,
        pjwd_id: Number(pjwdId),
      };
    }

    const arah = tanggalBaru < row.pjw_tgl1 ? "MAJU" : "MUNDUR";

    const { tgl1, tgl2 } = getWeekRange(tanggalBaru);
    const [[target]] = await conn.query(
      `SELECT pjw_nomor FROM tpenjadwalan_ppic_hdr
       WHERE pjw_cab = ? AND pjw_close = 'N' AND ? BETWEEN pjw_tgl1 AND pjw_tgl2
         AND ${BUKAN_HEADER_KAOSAN}
       LIMIT 1 FOR UPDATE`,
      [row.pjw_cab, tanggalBaru],
    );

    const key = row.pjwd_so_nomor || row.pjwd_pro_nomor || row.pjwd_map_nomor;
    let targetNomor;

    if (target) {
      targetNomor = target.pjw_nomor;
    } else {
      targetNomor = await generateNomor(new Date(tgl1).getFullYear());
      await conn.query(
        `INSERT INTO tpenjadwalan_ppic_hdr
           (pjw_nomor, pjw_tgl1, pjw_tgl2, pjw_cab, pjw_divisi, pjw_keterangan, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, '', ?, NOW())`,
        [targetNomor, tgl1, tgl2, row.pjw_cab, row.pjw_divisi, userKode],
      );
    }

    // BARU: cek apakah SO/PraOrder/MAP yang sama sudah ada baris lain
    // di periode tujuan (mis. hasil split PARTIAL sebelumnya). Kalau
    // ada — digabung (merge Rencana), bukan pindah-tabrak (yang akan
    // kena UNIQUE KEY constraint uq_pjwd_so).
    let merged = false;
    let mergedKe = null;
    let breakdownTargetDihapus = false;
    if (key && target) {
      const identifierCol = row.pjwd_so_nomor
        ? "pjwd_so_nomor"
        : row.pjwd_pro_nomor
          ? "pjwd_pro_nomor"
          : "pjwd_map_nomor";

      const [[existingTarget]] = await conn.query(
        `SELECT pjwd_id, pjwd_rencana FROM tpenjadwalan_ppic_dtl
         WHERE pjwd_pjw_nomor = ? AND ${identifierCol} = ?
         LIMIT 1 FOR UPDATE`,
        [targetNomor, key],
      );

      if (existingTarget) {
        // Gabung: tambahkan Rencana baris yang dipindah ke baris tujuan
        // yang sudah ada. Field lain (Permintaan Kirim, Kesepakatan,
        // dll) TETAP milik baris tujuan lama — tidak ditimpa.
        await conn.query(
          `UPDATE tpenjadwalan_ppic_dtl SET pjwd_rencana = pjwd_rencana + ? WHERE pjwd_id = ?`,
          [Number(row.pjwd_rencana) || 0, existingTarget.pjwd_id],
        );
        await conn.query(
          `DELETE FROM tpenjadwalan_ppic_dtl WHERE pjwd_id = ?`,
          [pjwdId],
        );
        const [delBd] = await conn.query(
          `DELETE FROM tpenjadwalan_ppic_kesepakatan WHERE pjwk_pjwd_id = ?`,
          [existingTarget.pjwd_id],
        );
        breakdownTargetDihapus = delBd.affectedRows > 0;
        mergedKe = existingTarget.pjwd_id;
        merged = true;
      }
    }

    if (!merged) {
      await conn.query(
        `UPDATE tpenjadwalan_ppic_dtl SET pjwd_pjw_nomor = ?, pjwd_tgl_kesepakatan = ? WHERE pjwd_id = ?`,
        [targetNomor, tanggalBaru, pjwdId],
      );
    }

    // Kalau MAJU, kredit sebagai Tambahan di Pencapaian periode tujuan
    // — produksi menyelesaikan pekerjaan periode depan lebih cepat.
    if (arah === "MAJU") {
      await conn.query(
        `INSERT INTO tpenjadwalan_ppic_pencapaian
           (pjwp_pjw_nomor, pjwp_tipe, pjwp_kategori, pjwp_keterangan, pjwp_pcs, pjwp_urutan)
         VALUES (?, 'TAMBAHAN', 'Produksi', ?, ?, 0)`,
        [
          targetNomor,
          `Maju dari periode ${row.pjwd_pjw_nomor} (${key || "-"})${merged ? " — digabung" : ""}`,
          Number(row.pjwd_rencana) || 0,
        ],
      );
    }

    await conn.commit();
    return {
      moved: true,
      merged,
      mergedKe,
      breakdownTargetDihapus,
      arah,
      fromNomor: row.pjwd_pjw_nomor,
      nomor: targetNomor,
      pjwd_id: Number(pjwdId),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── Revisi MAP: telusuri rantai referensi ─────────────────────────────
// Leluhur: MAP yang direvisi (referensi), lalu referensinya, dst.
const cariLeluhur = async (conn, mapNomor) => {
  const hasil = [];
  let cur = mapNomor;
  for (let i = 0; i < 20; i++) {
    const [[r]] = await conn.query(
      `SELECT mspk_referensi FROM tmemospk WHERE mspk_nomor = ?`,
      [cur],
    );
    const ref = r && r.mspk_referensi ? String(r.mspk_referensi) : "";
    if (!ref || ref === mapNomor || hasil.includes(ref)) break;
    hasil.push(ref);
    cur = ref;
  }
  return hasil;
};

// Keturunan: MAP revisi aktif terakhir yang sudah di-approve CMO.
const cariRevisiAkhir = async (conn, mapNomor) => {
  let frontier = [mapNomor];
  const sudah = new Set([mapNomor]);
  let terbaik = null;
  for (let depth = 0; depth < 20 && frontier.length; depth++) {
    const [anak] = await conn.query(
      `SELECT mspk_nomor, mspk_aktif, mspk_jumlah, mspk_cab,
              DATE_FORMAT(mspk_tgl_cmo, '%Y-%m-%d %H:%i:%s') AS tgl_cmo
       FROM tmemospk WHERE mspk_referensi IN (?)`,
      [frontier],
    );
    frontier = [];
    for (const a of anak) {
      if (sudah.has(a.mspk_nomor)) continue;
      sudah.add(a.mspk_nomor);
      if (a.mspk_aktif === "Y" && a.tgl_cmo) {
        if (!terbaik || a.tgl_cmo > terbaik.tgl_cmo) terbaik = a;
      }
      frontier.push(a.mspk_nomor);
    }
  }
  return terbaik;
};

// Satu garis MAP (MAP asal + semua revisinya) hanya menyisakan SATU baris
// tab MAP di periode Open: periode terbaru, lalu yang punya Kesepakatan,
// lalu yang paling baru dibuat. Baris yang menang diarahkan ke MAP revisi
// akhir; Rencana, Permintaan Kirim & Kesepakatannya tetap.
const arahkanRevisiMap = async (conn, akhir, { dryRun = false } = {}) => {
  const hasil = {
    map: akhir.mspk_nomor,
    dipertahankan: null,
    dihapus: [],
    dilewati: "",
  };
  const leluhur = await cariLeluhur(conn, akhir.mspk_nomor);
  const [rows] = await conn.query(
    `SELECT d.pjwd_id, d.pjwd_pjw_nomor AS periode, d.pjwd_map_nomor AS map,
            DATE_FORMAT(h.pjw_tgl1, '%Y-%m-%d') AS tgl1, h.pjw_cab,
            (d.pjwd_tgl_kesepakatan IS NOT NULL) AS ada_sepakat
     FROM tpenjadwalan_ppic_dtl d
     INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
     WHERE d.pjwd_tipe = 'MAP' AND h.pjw_close = 'N'
       AND d.pjwd_map_nomor IN (?)`,
    [[akhir.mspk_nomor, ...leluhur]],
  );
  if (!rows.length) return hasil;

  if (rows.some((r) => String(r.pjw_cab) !== String(akhir.mspk_cab || ""))) {
    hasil.dilewati = "cabang periode berbeda dengan cabang MAP";
    return hasil;
  }

  rows.sort(
    (a, b) =>
      b.tgl1.localeCompare(a.tgl1) ||
      Number(b.ada_sepakat) - Number(a.ada_sepakat) ||
      b.pjwd_id - a.pjwd_id,
  );
  const [menang, ...kalah] = rows;
  hasil.dipertahankan = `${menang.periode} (#${menang.pjwd_id}, dari ${menang.map})`;
  hasil.dihapus = kalah.map((k) => `${k.periode} (#${k.pjwd_id}, ${k.map})`);

  if (!dryRun) {
    if (kalah.length) {
      await conn.query(
        `DELETE FROM tpenjadwalan_ppic_dtl WHERE pjwd_id IN (?)`,
        [kalah.map((k) => k.pjwd_id)],
      );
    }
    await conn.query(
      `UPDATE tpenjadwalan_ppic_dtl
       SET pjwd_map_nomor = ?, pjwd_pesan_manual = ?
       WHERE pjwd_id = ?`,
      [akhir.mspk_nomor, Number(akhir.mspk_jumlah) || 0, menang.pjwd_id],
    );
  }
  return hasil;
};

// Pembersihan sekali jalan untuk baris Komitmen MAP (periode Open) yang
// masih menunjuk MAP nonaktif karena revisi. dryRun=true hanya melapor,
// tidak menulis apa pun.
const rapikanRevisiMapKomitmen = async ({ dryRun = true } = {}) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [penunjuk] = await conn.query(
      `SELECT DISTINCT d.pjwd_map_nomor AS map
       FROM tpenjadwalan_ppic_dtl d
       INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
       INNER JOIN tmemospk m
         ON m.mspk_nomor = CONVERT(d.pjwd_map_nomor USING latin1)
       WHERE d.pjwd_tipe = 'MAP' AND h.pjw_close = 'N' AND m.mspk_aktif <> 'Y'`,
    );

    const laporan = [];
    const sudah = new Set();
    for (const p of penunjuk) {
      const akhir = await cariRevisiAkhir(conn, p.map);
      if (!akhir) {
        laporan.push({
          map: p.map,
          dilewati: "tidak ada revisi aktif yang sudah di-approve CMO",
        });
        continue;
      }
      if (sudah.has(akhir.mspk_nomor)) continue;
      sudah.add(akhir.mspk_nomor);
      laporan.push(await arahkanRevisiMap(conn, akhir, { dryRun }));
    }

    // Baris yang MAP-nya sudah terhapus fisik dari tmemospk
    const sqlYatim = `FROM tpenjadwalan_ppic_dtl d
       INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
       LEFT JOIN tmemospk m
         ON m.mspk_nomor = CONVERT(d.pjwd_map_nomor USING latin1)
       WHERE d.pjwd_tipe = 'MAP' AND h.pjw_close = 'N'
         AND d.pjwd_map_nomor IS NOT NULL AND m.mspk_nomor IS NULL`;
    const [[yatim]] = await conn.query(`SELECT COUNT(*) AS jumlah ${sqlYatim}`);
    if (!dryRun) await conn.query(`DELETE d ${sqlYatim}`);

    await conn.commit();
    return { dryRun, barisMapTerhapusFisik: Number(yatim.jumlah), laporan };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ── Cabang yang didukung modul Komitmen Kirim (sama seperti getCabangOptions) ──
const KOMITMEN_KIRIM_CABANG = ["P01", "P02", "P04", "P05"];

// ── Auto-push MAP yang baru di-approve CMO ke Komitmen Kirim MAP/Sampel ──
// Dipanggil dari approveCmo (Browse) dan save (Form, saat Cmo terisi).
// Best-effort & idempotent — kegagalan di sini TIDAK boleh menggagalkan
// approve/save MAP itu sendiri.
const pushMapToKomitmenKirim = async (mapNomor, userKode = "SYSTEM") => {
  try {
    const [[map]] = await db.query(
      `SELECT mspk_nomor, mspk_nama, DATE_FORMAT(mspk_tgl_cmo, '%Y-%m-%d') AS tgl_approve,
              DATE_FORMAT(mspk_dateline, '%Y-%m-%d') AS tgl_dateline,
              mspk_cab, mspk_divisi, mspk_jumlah, mspk_referensi
       FROM tmemospk WHERE mspk_nomor = ? AND mspk_aktif = 'Y'`,
      [mapNomor],
    );
    if (!map || !map.tgl_approve) return;

    const cab = map.mspk_cab || "";
    if (isHeaderKaosan(cab, map.mspk_divisi)) {
      console.warn(
        `MAP ${mapNomor} P04 divisi 3 tidak di-push (header milik Kaosan).`,
      );
      return;
    }
    if (!KOMITMEN_KIRIM_CABANG.includes(cab)) return;

    // MAP yang sudah jadi SO tidak masuk Komitmen Kirim MAP/Sampel
    const [[sudahJadiSo]] = await db.query(
      `SELECT so_nomor FROM tsalesorder
       WHERE so_memo = ? AND so_aktif = 'Y' LIMIT 1`,
      [mapNomor],
    );
    if (sudahJadiSo) return;

    // MAP revisi: telusuri rantai revisi ke atas. Baris tab SO yang masih
    // menunjuk MAP lama diarahkan ke MAP revisi ini; baris tab MAP dari satu
    // garis MAP disatukan jadi satu baris (periode Open terbaru).
    if (map.mspk_referensi) {
      const leluhur = await cariLeluhur(db, mapNomor);
      if (leluhur.length) {
        await db.query(
          `UPDATE tpenjadwalan_ppic_dtl SET pjwd_map_nomor = ?
           WHERE pjwd_tipe <> 'MAP' AND pjwd_map_nomor IN (?)`,
          [mapNomor, leluhur],
        );
      }
      const hasil = await arahkanRevisiMap(db, {
        mspk_nomor: mapNomor,
        mspk_jumlah: map.mspk_jumlah,
        mspk_cab: cab,
      });
      if (hasil.dipertahankan) return;
    }

    const [[existing]] = await db.query(
      `SELECT pjwd_id FROM tpenjadwalan_ppic_dtl WHERE pjwd_map_nomor = ? AND pjwd_tipe = 'MAP' LIMIT 1`,
      [mapNomor],
    );
    if (existing) return;

    const [[periode]] = await db.query(
      `SELECT pjw_nomor FROM tpenjadwalan_ppic_hdr
       WHERE pjw_cab = ? AND ? BETWEEN pjw_tgl1 AND pjw_tgl2
         AND ${BUKAN_HEADER_KAOSAN}
       ORDER BY pjw_tgl1 DESC LIMIT 1`,
      [cab, map.tgl_approve],
    );

    let pjwNomor;
    if (periode) {
      pjwNomor = periode.pjw_nomor;
    } else {
      const { tgl1, tgl2 } = getWeekRange(map.tgl_approve);
      pjwNomor = await generateNomor(new Date(tgl1).getFullYear());
      await db.query(
        `INSERT INTO tpenjadwalan_ppic_hdr
           (pjw_nomor, pjw_tgl1, pjw_tgl2, pjw_cab, pjw_divisi, pjw_keterangan, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, '', ?, NOW())`,
        [pjwNomor, tgl1, tgl2, cab, map.mspk_divisi || null, userKode],
      );
    }

    await db.query(
      `INSERT INTO tpenjadwalan_ppic_dtl
         (pjwd_pjw_nomor, pjwd_tipe, pjwd_map_nomor, pjwd_rencana,
          pjwd_tgl_permintaan_kirim, pjwd_status_permintaan, pjwd_user_create,
          pjwd_pesan_manual, pjwd_kirim_manual)
       VALUES (?, 'MAP', ?, ?, ?, 'CLOSE', ?, ?, 0)`,
      [
        pjwNomor,
        mapNomor,
        Number(map.mspk_jumlah) || 0,
        map.tgl_dateline || null,
        userKode,
        Number(map.mspk_jumlah) || 0,
      ],
    );
  } catch (e) {
    console.error(`Gagal auto-push MAP ${mapNomor} ke Komitmen Kirim:`, e);
  }
};

// ── Hapus baris Komitmen Kirim MAP terkait — dipanggil saat MAP
// dihapus, dinonaktifkan (revisi/pending NOPO), atau batal approve
// CMO. Best-effort, tidak boleh menggagalkan aksi utamanya.
// Baris yang Rencana-nya sudah diisi user (>0) TIDAK dihapus otomatis
// — itu tanda PPIC/Marketing sudah mulai kerjakan, hapus manual saja
// supaya tidak kehilangan data kerja mereka tanpa sadar.
const removeMapFromKomitmenKirim = async (mapNomor) => {
  try {
    await db.query(
      `DELETE FROM tpenjadwalan_ppic_dtl
       WHERE pjwd_map_nomor = ? AND pjwd_tipe = 'MAP' AND pjwd_rencana = 0`,
      [mapNomor],
    );
  } catch (e) {
    console.error(`Gagal hapus MAP ${mapNomor} dari Komitmen Kirim:`, e);
  }
};

// ═══════════════════════════════════════════════════════════
// AUTO-PUSH SO KE KOMITMEN KIRIM — berdasarkan DATELINE SO
// Aturan (keputusan user 28 Okt 2026):
// - Periode ditentukan dari dateline SO + cabang SO (bukan tgl approve).
// - Hanya dateline mulai Senin minggu berjalan ke depan.
// - Periode HARUS sudah ada & Open; kalau belum, dilewati (tunggu Marketing).
// - SO yang sudah punya baris di periode mana pun, atau sudah pernah
//   masuk (log, termasuk yang dihapus), dilewati.
// - Rencana = Kurang, Permintaan Kirim = dateline (sama seperti Tarik SO).
// Best-effort: kegagalan TIDAK boleh menggagalkan aksi pemanggil.
// ═══════════════════════════════════════════════════════════
// Divisi SO yang TIDAK ditarik ke header umum, per cabang. P04 divisi 3
// (Kaosan) punya jalur sendiri: sinkronKaosanKePeriode.
const DIVISI_TANPA_AUTO_PUSH = { P01: ["3"], P04: ["3"] };

const cariKandidatSoPeriode = async (cab, tgl1, tgl2, hanyaNomor = null) => {
  const dikecualikan = DIVISI_TANPA_AUTO_PUSH[cab] || [];
  const params = [cab, tgl1, tgl2];
  if (dikecualikan.length) params.push(dikecualikan);
  if (hanyaNomor) params.push(hanyaNomor);
  const [rows] = await db.query(
    `SELECT x.* FROM (
       SELECT so_nomor AS Nomor,
              (so_jumlah - IFNULL(so_jumlah_kirim,0)) AS Kurang,
              DATE_FORMAT(so_dateline,'%Y-%m-%d') AS Dateline,
              IFNULL(so_memo,'') AS Memo,
              IFNULL(so_pen_nomor,'') AS PenNomor,
              IFNULL(so_pen_id,'') AS PenId
       FROM tsalesorder
       WHERE so_aktif = 'Y' AND so_close = 0
         AND so_cab = ? AND so_dateline BETWEEN ? AND ?
         ${dikecualikan.length ? "AND (so_divisi IS NULL OR LEFT(so_divisi, 1) NOT IN (?))" : ""}
     ) x
     WHERE x.Kurang > 0
       ${hanyaNomor ? "AND x.Nomor = ?" : ""}
       AND NOT EXISTS (
         SELECT 1 FROM tpenjadwalan_ppic_so_log l WHERE l.pso_so_nomor = x.Nomor
       )
       AND NOT EXISTS (
         SELECT 1 FROM tpenjadwalan_ppic_dtl d
         WHERE d.pjwd_so_nomor = x.Nomor
            OR (x.Memo <> '' AND d.pjwd_tipe <> 'MAP' AND d.pjwd_map_nomor = x.Memo)
            OR (x.PenNomor <> '' AND d.pjwd_pen_nomor = x.PenNomor
                AND d.pjwd_pen_id = x.PenId)
            OR (x.PenNomor <> '' AND d.pjwd_mh_nomor IS NOT NULL AND EXISTS (
                  SELECT 1 FROM tpenawaran_dtl pd
                  WHERE pd.pend_minta = d.pjwd_mh_nomor
                    AND pd.pend_pen_nomor = x.PenNomor AND pd.pend_id = x.PenId))
            -- SO hasil MAP: baris Permintaan Harga yang MAP-nya = memo SO ini
            OR (x.Memo <> '' AND d.pjwd_mh_nomor IS NOT NULL AND EXISTS (
                  SELECT 1 FROM tpenawaran_dtl pd2
                  INNER JOIN tmemospk mp2
                    ON mp2.mspk_pen_nomor = pd2.pend_pen_nomor
                  AND mp2.mspk_pen_id = pd2.pend_id
                  WHERE pd2.pend_minta = CONVERT(d.pjwd_mh_nomor USING latin1)
                    AND mp2.mspk_nomor = x.Memo))
            -- idem untuk baris Penawaran langsung
            OR (x.Memo <> '' AND d.pjwd_pen_nomor IS NOT NULL AND EXISTS (
                  SELECT 1 FROM tmemospk mp3
                  WHERE mp3.mspk_pen_nomor = CONVERT(d.pjwd_pen_nomor USING latin1)
                    AND mp3.mspk_pen_id = CONVERT(d.pjwd_pen_id USING latin1)
                    AND mp3.mspk_nomor = x.Memo))
       )
     ORDER BY x.Dateline, x.Nomor`,
    params,
  );
  return rows;
};

// Sapu satu periode: masukkan SO yang dateline-nya jatuh di periode ini.
// Mengembalikan jumlah SO yang berhasil dimasukkan.
const sinkronSoKePeriode = async (
  pjwNomor,
  userKode = "SYSTEM",
  hanyaNomor = null,
) => {
  try {
    const [[hdr]] = await db.query(
      `SELECT pjw_cab, pjw_divisi, pjw_close,
              DATE_FORMAT(pjw_tgl1, '%Y-%m-%d') AS tgl1,
              DATE_FORMAT(pjw_tgl2, '%Y-%m-%d') AS tgl2
       FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor = ?`,
      [pjwNomor],
    );
    if (!hdr || hdr.pjw_close === "Y") return 0;
    if (!KOMITMEN_KIRIM_CABANG.includes(hdr.pjw_cab)) return 0;
    if (isHeaderKaosan(hdr.pjw_cab, hdr.pjw_divisi)) {
      return await sinkronKaosanKePeriode(pjwNomor, hdr, userKode, hanyaNomor);
    }

    // Dateline lampau tidak diotomatiskan: mulai Senin minggu berjalan
    const { tgl1: senin } = getWeekRange(toLocalDate(new Date()));
    const awal = hdr.tgl1 > senin ? hdr.tgl1 : senin;
    if (awal > hdr.tgl2) return 0;

    const kandidat = await cariKandidatSoPeriode(
      hdr.pjw_cab,
      awal,
      hdr.tgl2,
      hanyaNomor,
    );

    let masuk = 0;
    for (const k of kandidat) {
      try {
        await db.query(
          `INSERT INTO tpenjadwalan_ppic_dtl
             (pjwd_pjw_nomor, pjwd_tipe, pjwd_so_nomor, pjwd_rencana,
              pjwd_tgl_permintaan_kirim, pjwd_status_permintaan, pjwd_user_create)
           VALUES (?, 'SO', ?, ?, ?, 'CLOSE', ?)`,
          [pjwNomor, k.Nomor, Number(k.Kurang) || 0, k.Dateline, userKode],
        );
        await db.query(
          `INSERT IGNORE INTO tpenjadwalan_ppic_so_log
             (pso_so_nomor, pso_pjw_nomor, pso_sumber) VALUES (?, ?, 'AUTO')`,
          [k.Nomor, pjwNomor],
        );
        masuk++;
      } catch (e) {
        console.error(`Auto-push SO ${k.Nomor} gagal:`, e.message);
      }
    }
    return masuk;
  } catch (e) {
    console.error(`Sinkron SO ke periode ${pjwNomor} gagal:`, e);
    return 0;
  }
};

// Dipanggil dari save SO (event). Cari periode Open yang cocok dengan
// cabang + dateline SO; kalau tidak ada, tidak melakukan apa-apa.
const pushSoToKomitmenKirim = async (soNomor, userKode = "SYSTEM") => {
  try {
    const [[so]] = await db.query(
      `SELECT so_cab, so_divisi, DATE_FORMAT(so_dateline, '%Y-%m-%d') AS dateline
       FROM tsalesorder
       WHERE so_nomor = ? AND so_aktif = 'Y' AND so_close = 0`,
      [soNomor],
    );
    if (!so || !so.dateline) return;
    if (!KOMITMEN_KIRIM_CABANG.includes(so.so_cab)) return;

    // Kaosan: header dibuat bila belum ada (jalur cadangan selain cron)
    if (isHeaderKaosan(so.so_cab, String(so.so_divisi || "").slice(0, 1))) {
      const h = await pastikanHeaderKaosan(so.dateline, userKode);
      if (h) await sinkronSoKePeriode(h.nomor, userKode, soNomor);
      return;
    }

    const [[periode]] = await db.query(
      `SELECT pjw_nomor FROM tpenjadwalan_ppic_hdr
       WHERE pjw_cab = ? AND pjw_close = 'N' AND ? BETWEEN pjw_tgl1 AND pjw_tgl2
         AND ${BUKAN_HEADER_KAOSAN}
       ORDER BY pjw_tgl1 DESC LIMIT 1`,
      [so.so_cab, so.dateline],
    );
    if (!periode) return;

    await sinkronSoKePeriode(periode.pjw_nomor, userKode, soNomor);
  } catch (e) {
    console.error(`Gagal auto-push SO ${soNomor} ke Komitmen Kirim:`, e);
  }
};

// Simpan jadwal sepakat. items: [{ Tanggal: 'YYYY-MM-DD', Qty: number }]
// 0 baris  = kosongkan kesepakatan
// 1 baris  = hanya tanggal (tanpa breakdown)
// >=2 baris = breakdown, total Qty wajib sama dengan Rencana
const simpanKesepakatan = async (pjwdId, items, userKode, userBagian) => {
  assertFieldOwnership(
    "pjwd_tgl_kesepakatan",
    FIELD_OWNERSHIP,
    userKode,
    userBagian,
  );
  await assertBarisBukanKaosan(
    pjwdId,
    "Kaosan tidak memakai breakdown kesepakatan.",
  );
  const daftar = Array.isArray(items) ? items : [];
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[row]] = await conn.query(
      `SELECT d.pjwd_rencana, h.pjw_close,
          DATE_FORMAT(h.pjw_tgl1, '%Y-%m-%d') AS tgl1,
          DATE_FORMAT(h.pjw_tgl2, '%Y-%m-%d') AS tgl2
       FROM tpenjadwalan_ppic_dtl d
       INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
       WHERE d.pjwd_id = ? FOR UPDATE`,
      [pjwdId],
    );
    if (!row) throw new Error("Baris komitmen tidak ditemukan.");
    if (row.pjw_close === "Y") throw new Error("Periode sudah ditutup.");

    for (const it of daftar) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(it.Tanggal || "")))
        throw new Error("Tanggal kesepakatan tidak valid.");
      if (!(Number(it.Qty) > 0) && daftar.length > 1)
        throw new Error("Qty setiap baris breakdown harus lebih dari 0.");
    }

    // Tanggal paling awal harus di dalam periode ini. Memundurkan SELURUH
    // kiriman ke periode lain tetap lewat ubah tanggal Kesepakatan biasa
    // (alur pindah periode). Pecahan berikutnya boleh melewati akhir periode.
    if (daftar.length) {
      const awal = daftar.map((it) => it.Tanggal).sort()[0];
      if (awal < row.tgl1 || awal > row.tgl2)
        throw new Error(
          "Tanggal paling awal harus di dalam periode ini. Untuk memindahkan seluruh kiriman ke periode lain, ubah tanggal Kesepakatan langsung.",
        );
    }

    if (daftar.length > 1) {
      const total = daftar.reduce((a, it) => a + Number(it.Qty), 0);
      const rencana = Number(row.pjwd_rencana) || 0;
      if (Math.abs(total - rencana) > 0.0001)
        throw new Error(
          `Total breakdown (${total}) harus sama dengan Rencana (${rencana}).`,
        );
    }

    await conn.query(
      `DELETE FROM tpenjadwalan_ppic_kesepakatan WHERE pjwk_pjwd_id = ?`,
      [pjwdId],
    );
    if (daftar.length > 1) {
      await conn.query(
        `INSERT INTO tpenjadwalan_ppic_kesepakatan
           (pjwk_pjwd_id, pjwk_tgl, pjwk_qty, pjwk_user) VALUES ?`,
        [
          daftar.map((it) => [
            pjwdId,
            it.Tanggal,
            Number(it.Qty),
            userKode || null,
          ]),
        ],
      );
    }

    // Tanggal kesepakatan utama = tanggal paling awal
    const tglUtama = daftar.length
      ? daftar.map((it) => it.Tanggal).sort()[0]
      : null;
    const totalQty =
      daftar.length > 1
        ? daftar.reduce((a, it) => a + Number(it.Qty), 0)
        : null;
    await conn.query(
      `UPDATE tpenjadwalan_ppic_dtl
       SET pjwd_tgl_kesepakatan = ?,
           pjwd_qty_kesepakatan = COALESCE(?, pjwd_qty_kesepakatan)
       WHERE pjwd_id = ?`,
      [tglUtama, totalQty, pjwdId],
    );

    await conn.commit();
    return {
      pjwdId: Number(pjwdId),
      tglKesepakatan: tglUtama,
      items: daftar.length > 1 ? daftar : [],
      qtyKesepakatan: totalQty,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

// ═══════════════════════════════════════════════════════════
// KAOSAN (P04 divisi 3) — header mingguan otomatis + auto-push
// ═══════════════════════════════════════════════════════════
const KAOSAN_CAB = "P04";
const KAOSAN_DIVISI = 3;
const KAOSAN_MULAI = "2026-12-07"; // Senin pertama header Kaosan
const sqlCmoApproved = (alias, prefix) =>
  `(TRIM(${alias}.${prefix}_cmo) <> '' AND ${alias}.${prefix}_cmo_tanggal IS NOT NULL AND ${alias}.${prefix}_cmo_tanggal <> '0000-00-00 00:00:00')`;
const PESAN_KAOSAN =
  "Header Komitmen Kirim Kaosan (P04 divisi 3) dibuat otomatis dan dikelola di tampilan Kaosan.";

const isHeaderKaosan = (cab, divisi) =>
  cab === KAOSAN_CAB && Number(divisi) === KAOSAN_DIVISI;

// Pencarian header untuk alur NON-Kaosan tidak boleh ikut mengenai header Kaosan
const BUKAN_HEADER_KAOSAN =
  "NOT (pjw_cab = 'P04' AND IFNULL(pjw_divisi, 0) = 3)";

const hariIniJakarta = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(
    new Date(),
  );

// SEMENTARA (28 Des 2026 saja): role WAREHOUSE KAOSAN (trbac, disinkron dari HRD)
// boleh mengisi Tanggal Reschedule. Mati sendiri setelah tanggalnya lewat.
// Hapus konstanta, fungsi, dan pemakaiannya di ubahTanggalKaosan setelah itu.
const TGL_AKSES_SEMENTARA_WH_KAOSAN = "2026-12-28";
const ROLE_SEMENTARA_WH_KAOSAN = ["FIN_STF_WAREHOUSE_KAOSAN"];

const aksesSementaraWhKaosan = async (userKode, hari) => {
  if (hari !== TGL_AKSES_SEMENTARA_WH_KAOSAN) return false;
  const [rows] = await db.query(
    `SELECT 1
     FROM trbac_user_role ur
     JOIN trbac_role r ON r.role_kode = ur.ur_role_kode AND r.role_aktif = 1
     WHERE ur.ur_user_kode = ?
       AND ur.ur_role_kode IN (?)
       AND (ur.ur_berlaku_dari IS NULL OR ur.ur_berlaku_dari <= CURDATE())
       AND (ur.ur_berlaku_sampai IS NULL OR ur.ur_berlaku_sampai >= CURDATE())
     LIMIT 1`,
    [userKode, ROLE_SEMENTARA_WH_KAOSAN],
  );
  return rows.length > 0;
};

const assertBukanHeaderKaosan = async (pjwNomor) => {
  const [[h]] = await db.query(
    `SELECT pjw_cab, pjw_divisi FROM tpenjadwalan_ppic_hdr WHERE pjw_nomor = ?`,
    [pjwNomor],
  );
  if (h && isHeaderKaosan(h.pjw_cab, h.pjw_divisi)) {
    throw new Error(PESAN_KAOSAN);
  }
};

const assertBarisBukanKaosan = async (pjwdId, pesan = PESAN_KAOSAN) => {
  const [[h]] = await db.query(
    `SELECT h.pjw_cab, h.pjw_divisi
     FROM tpenjadwalan_ppic_dtl d
     INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
     WHERE d.pjwd_id = ?`,
    [pjwdId],
  );
  if (h && isHeaderKaosan(h.pjw_cab, h.pjw_divisi)) throw new Error(pesan);
};

// Senin-senin yang jatuh di bulan tertentu (bulan 1-12). Minggu dimiliki
// bulan tempat hari Senin-nya jatuh.
const senenDalamBulan = (tahun, bulan) => {
  const hasil = [];
  const jumlahHari = new Date(Date.UTC(tahun, bulan, 0)).getUTCDate();
  for (let h = 1; h <= jumlahHari; h++) {
    const d = new Date(Date.UTC(tahun, bulan - 1, h));
    if (d.getUTCDay() === 1) hasil.push(d.toISOString().slice(0, 10));
  }
  return hasil;
};

// Pastikan header Kaosan untuk minggu dari `tanggal` ada. Idempotent dan
// aman dipanggil bersamaan (GET_LOCK). null = minggu sebelum KAOSAN_MULAI.
const pastikanHeaderKaosan = async (tanggal, userKode = "SYSTEM") => {
  const { tgl1, tgl2 } = getWeekRange(tanggal);
  if (tgl1 < KAOSAN_MULAI) return null;

  const conn = await db.getConnection();
  try {
    const [[lock]] = await conn.query(
      `SELECT GET_LOCK('kk_kaosan_header', 10) AS ok`,
    );
    if (Number(lock.ok) !== 1) {
      throw new Error("Pembuatan header Kaosan sedang berjalan, coba lagi.");
    }
    try {
      const [[ada]] = await conn.query(
        `SELECT pjw_nomor FROM tpenjadwalan_ppic_hdr
         WHERE pjw_cab = ? AND pjw_divisi = ?
           AND pjw_tgl1 <= ? AND pjw_tgl2 >= ?
         ORDER BY pjw_tgl1 LIMIT 1`,
        [KAOSAN_CAB, KAOSAN_DIVISI, tgl2, tgl1],
      );
      if (ada) return { nomor: ada.pjw_nomor, tgl1, tgl2, baru: false };

      const nomor = await generateNomor(Number(tgl1.slice(0, 4)), conn);
      await conn.query(
        `INSERT INTO tpenjadwalan_ppic_hdr
           (pjw_nomor, pjw_tgl1, pjw_tgl2, pjw_cab, pjw_divisi, pjw_keterangan, user_create, date_create)
         VALUES (?, ?, ?, ?, ?, '', ?, NOW())`,
        [nomor, tgl1, tgl2, KAOSAN_CAB, KAOSAN_DIVISI, userKode],
      );
      return { nomor, tgl1, tgl2, baru: true };
    } finally {
      await conn.query(`SELECT RELEASE_LOCK('kk_kaosan_header')`);
    }
  } finally {
    conn.release();
  }
};

// Kandidat Kaosan untuk satu rentang dateline: SO divisi 3 P04 dan SPK lama
// (tanpa prefix "SPK-", isi di tspk_dc, belum closed). Yang sudah punya baris
// atau sudah pernah masuk (log) dilewati.
const cariKandidatKaosan = async (tgl1, tgl2, hanyaNomor = null) => {
  const [so] = await db.query(
    `SELECT so_nomor AS Nomor, so_jumlah AS Jumlah,
            DATE_FORMAT(so_dateline, '%Y-%m-%d') AS Dateline
     FROM tsalesorder x
     WHERE so_aktif = 'Y' AND so_close = 0 AND so_cab = ?
       AND LEFT(so_divisi, 1) = ?
       AND so_dateline BETWEEN ? AND ? AND so_jumlah > 0
       ${hanyaNomor ? "AND so_nomor = ?" : ""}
       AND ${sqlCmoApproved("x", "so")}
       AND NOT EXISTS (
         SELECT 1 FROM tspk p
         WHERE p.spk_so_ref = CONVERT(x.so_nomor USING latin1)
           AND (IFNULL(p.spk_close, 0) = 1
                OR (p.spk_tanggal_closed IS NOT NULL AND p.spk_tanggal_closed <> '0000-00-00'))
       )
       AND NOT EXISTS (SELECT 1 FROM tpenjadwalan_ppic_dtl d WHERE d.pjwd_so_nomor = x.so_nomor)
       AND NOT EXISTS (SELECT 1 FROM tpenjadwalan_ppic_so_log l WHERE l.pso_so_nomor = x.so_nomor)`,
    [
      KAOSAN_CAB,
      String(KAOSAN_DIVISI),
      tgl1,
      tgl2,
      ...(hanyaNomor ? [hanyaNomor] : []),
    ],
  );
  const [spk] = await db.query(
    `SELECT p.spk_nomor AS Nomor, p.spk_jumlah AS Jumlah,
            DATE_FORMAT(p.spk_dateline, '%Y-%m-%d') AS Dateline
     FROM tspk p
     WHERE LEFT(p.spk_nomor, 4) <> 'SPK-'
       AND EXISTS (SELECT 1 FROM tspk_dc c WHERE c.spkd_nomor = p.spk_nomor)
       AND p.spk_dateline BETWEEN ? AND ? AND p.spk_jumlah > 0
       AND IFNULL(p.spk_close, 0) = 0
       AND (p.spk_tanggal_closed IS NULL OR p.spk_tanggal_closed = '0000-00-00')
       AND ${sqlCmoApproved("p", "spk")}
       ${hanyaNomor ? "AND p.spk_nomor = CONVERT(? USING latin1)" : ""}
       AND NOT EXISTS (SELECT 1 FROM tpenjadwalan_ppic_dtl d
                       WHERE d.pjwd_so_nomor = CONVERT(p.spk_nomor USING utf8mb4))
       AND NOT EXISTS (SELECT 1 FROM tpenjadwalan_ppic_so_log l
                       WHERE l.pso_so_nomor = CONVERT(p.spk_nomor USING utf8mb4))`,
    [tgl1, tgl2, ...(hanyaNomor ? [hanyaNomor] : [])],
  );
  return [...so, ...spk].sort(
    (a, b) =>
      String(a.Dateline).localeCompare(String(b.Dateline)) ||
      String(a.Nomor).localeCompare(String(b.Nomor)),
  );
};

// Dipanggil dari sinkronSoKePeriode untuk header Kaosan.
// Tidak ada batas "mulai Senin minggu berjalan": SO yang baru masuk dengan
// dateline minggu lalu tetap dimasukkan agar tidak hilang dari rekap.
const sinkronKaosanKePeriode = async (pjwNomor, hdr, userKode, hanyaNomor) => {
  const awal = hdr.tgl1 > KAOSAN_MULAI ? hdr.tgl1 : KAOSAN_MULAI;
  if (awal > hdr.tgl2) return 0;
  const kandidat = await cariKandidatKaosan(awal, hdr.tgl2, hanyaNomor);

  let masuk = 0;
  for (const k of kandidat) {
    try {
      await db.query(
        `INSERT INTO tpenjadwalan_ppic_dtl
           (pjwd_pjw_nomor, pjwd_tipe, pjwd_so_nomor, pjwd_rencana,
            pjwd_tgl_permintaan_kirim, pjwd_status_permintaan, pjwd_user_create)
         VALUES (?, 'SO', ?, ?, ?, 'CLOSE', ?)`,
        [pjwNomor, k.Nomor, Number(k.Jumlah) || 0, k.Dateline, userKode],
      );
      await db.query(
        `INSERT IGNORE INTO tpenjadwalan_ppic_so_log
           (pso_so_nomor, pso_pjw_nomor, pso_sumber) VALUES (?, ?, 'AUTO')`,
        [k.Nomor, pjwNomor],
      );
      masuk++;
    } catch (e) {
      console.error(`Auto-push Kaosan ${k.Nomor} gagal:`, e.message);
    }
  }
  return masuk;
};

// Dipanggil cron harian: pastikan header bulan berjalan + `bulanKeDepan`
// bulan ke depan ada, lalu sapu dateline ke semua header itu.
const jalankanHeaderKaosan = async (bulanKeDepan = 1, userKode = "SYSTEM") => {
  const hari = hariIniJakarta();
  const tahun0 = Number(hari.slice(0, 4));
  const bulan0 = Number(hari.slice(5, 7));

  const dibuat = [];
  const sudahAda = [];
  for (let i = 0; i <= bulanKeDepan; i++) {
    const idx = bulan0 - 1 + i;
    const tahun = tahun0 + Math.floor(idx / 12);
    const bulan = (idx % 12) + 1;
    for (const senin of senenDalamBulan(tahun, bulan)) {
      if (senin < KAOSAN_MULAI) continue;
      const h = await pastikanHeaderKaosan(senin, userKode);
      if (h) (h.baru ? dibuat : sudahAda).push(h.nomor);
    }
  }

  let masuk = 0;
  for (const nomor of [...dibuat, ...sudahAda]) {
    masuk += await sinkronSoKePeriode(nomor, userKode);
  }
  return { dibuat, jumlahSudahAda: sudahAda.length, masuk };
};

// ═══════════════════════════════════════════════════════════
// KAOSAN — Planning / Reschedule (isi, ubah dengan otorisasi PPIC, riwayat)
// ═══════════════════════════════════════════════════════════
const KAOSAN_LAMA_DARI = "2025-01-01"; // batas bawah dateline SO/SPK lama
const KAOSAN_GUDANG_STBJ = "WH003";

const kkGeser = (ymd, n) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Sabtu penutup minggu (Senin-Sabtu)
const kkSabtu = (ymd) => {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay(); // 0 = Minggu
  return kkGeser(ymd, dow === 0 ? -1 : 6 - dow);
};

const kkGeserBulan = (ymd, n) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const maxHari = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, maxHari)).padStart(2, "0")}`;
};

const kkTanggalValid = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ""))) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

// SO (divisi 3 P04) atau SPK lama + Qty Pesan, Qty Jadi (STBJ WH003), closed.
// Satu SO satu SPK; bila ada lebih dari satu, ambil nomor terkecil.
const kkInfoNomor = async (conn, nomor) => {
  const [[so]] = await conn.query(
    `SELECT so_nomor, so_jumlah, IFNULL(so_close, 0) AS so_close, so_aktif,
            DATE_FORMAT(so_dateline, '%Y-%m-%d') AS dateline,
            ${sqlCmoApproved("tsalesorder", "so")} AS cmo_ok
     FROM tsalesorder
     WHERE so_nomor = ? AND so_cab = ? AND LEFT(so_divisi, 1) = ?`,
    [nomor, KAOSAN_CAB, String(KAOSAN_DIVISI)],
  );

  let info = null;
  if (so) {
    const [[spk]] = await conn.query(
      `SELECT spk_nomor, IFNULL(spk_close, 0) AS spk_close,
              DATE_FORMAT(spk_tanggal, '%Y-%m-%d') AS tgl_spk,
              NULLIF(DATE_FORMAT(spk_tanggal_closed, '%Y-%m-%d'), '0000-00-00') AS closed
       FROM tspk WHERE spk_so_ref = CONVERT(? USING latin1)
       ORDER BY spk_nomor LIMIT 1`,
      [nomor],
    );
    info = {
      sumber: "SO",
      aktif: so.so_aktif === "Y",
      dateline: so.dateline,
      tglSpk: spk?.tgl_spk || null,
      pesan: Number(so.so_jumlah) || 0,
      spkRef: spk ? spk.spk_nomor : null,
      closed:
        Number(so.so_close) === 1 ||
        Number(spk?.spk_close) === 1 ||
        !!spk?.closed,
      cmoApproved: Number(so.cmo_ok) === 1,
    };
  } else {
    const [[p]] = await conn.query(
      `SELECT spk_nomor, spk_jumlah, IFNULL(spk_close, 0) AS spk_close,
              DATE_FORMAT(spk_tanggal, '%Y-%m-%d') AS tgl_spk,
              DATE_FORMAT(spk_dateline, '%Y-%m-%d') AS dateline,
              NULLIF(DATE_FORMAT(spk_tanggal_closed, '%Y-%m-%d'), '0000-00-00') AS closed,
              ${sqlCmoApproved("tspk", "spk")} AS cmo_ok
       FROM tspk
       WHERE spk_nomor = CONVERT(? USING latin1) AND LEFT(spk_nomor, 4) <> 'SPK-'
         AND EXISTS (SELECT 1 FROM tspk_dc c WHERE c.spkd_nomor = tspk.spk_nomor)`,
      [nomor],
    );
    if (!p) return null;
    info = {
      sumber: "SPK",
      aktif: true,
      dateline: p.dateline,
      tglSpk: p.tgl_spk || null,
      pesan: Number(p.spk_jumlah) || 0,
      spkRef: p.spk_nomor,
      closed: Number(p.spk_close) === 1 || !!p.closed,
      cmoApproved: Number(p.cmo_ok) === 1,
    };
  }

  let jadi = 0;
  if (info.spkRef) {
    const [[j]] = await conn.query(
      `SELECT IFNULL(SUM(td.stbjd_jumlah), 0) AS jadi
       FROM tstbj_dtl td
       INNER JOIN tstbj_hdr th ON th.stbj_nomor = td.stbjd_stbj_nomor
       WHERE th.stbj_gdg_kode = ? AND td.stbjd_spk_nomor = ?`,
      [KAOSAN_GUDANG_STBJ, info.spkRef],
    );
    jadi = Number(j?.jadi) || 0;
  }
  return { ...info, jadi, sisa: Math.max(info.pesan - jadi, 0) };
};

/**
 * Isi / ubah Tanggal Planning atau Tanggal Reschedule untuk satu SO Kaosan.
 * jenis: "PLANNING" | "RESCHEDULE"
 * payload: { pjwdId | nomor, tanggal: "YYYY-MM-DD", alasan? }
 *   - pjwdId : baris yang sudah ada di header Kaosan
 *   - nomor  : SO/SPK Lama yang belum punya baris (dibuatkan baris di header
 *              minggu tanggal efektif)
 * Isi pertama: bebas (planning: bukan Marketing/Audit; reschedule: Marketing
 * atau PPIC). Ubah setelah terisi: bagian PPIC + alasan wajib + riwayat.
 */
const ubahTanggalKaosan = async (jenis, payload, userKode, userBagian) => {
  const { pjwdId = null, nomor = null, tanggal } = payload || {};
  const alasan = String(payload?.alasan || "").trim();
  const hari = hariIniJakarta();
  const admin = (userKode || "").toUpperCase() === "ADMIN";
  const bagian = (userBagian || "").toUpperCase();
  const ppic = admin || bagian === "PPIC";

  if (!["PLANNING", "RESCHEDULE"].includes(jenis))
    throw new Error("Jenis tidak dikenal.");
  if (!kkTanggalValid(tanggal)) throw new Error("Tanggal tidak valid.");
  if (tanggal < hari) throw new Error("Tanggal tidak boleh sebelum hari ini.");
  if (tanggal < KAOSAN_MULAI)
    throw new Error("Tanggal sebelum 7 Des 2026 tidak dipakai di Kaosan.");
  if (new Date(`${tanggal}T00:00:00Z`).getUTCDay() === 0)
    throw new Error(
      "Tanggal tidak boleh hari Minggu (minggu kerja Senin-Sabtu).",
    );

  if (!admin) {
    if (jenis === "PLANNING" && ["MARKETING", "AUDIT"].includes(bagian))
      throw new Error("Tanggal Planning diisi oleh PPIC/Produksi.");
    if (
      jenis === "RESCHEDULE" &&
      !["MARKETING", "PPIC"].includes(bagian) &&
      !(await aksesSementaraWhKaosan(userKode, hari))
    )
      throw new Error("Tanggal Reschedule diisi oleh Marketing atau PPIC.");
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    let row = null;
    let nomorSo = null;
    if (pjwdId) {
      [[row]] = await conn.query(
        `SELECT d.pjwd_id, d.pjwd_pjw_nomor, d.pjwd_so_nomor,
                d.pjwd_rencana AS rencana,
                IFNULL(d.pjwd_qty_jadi_awal, 0) AS qty_jadi_awal,
                DATE_FORMAT(d.pjwd_tgl_planning, '%Y-%m-%d') AS plan,
                DATE_FORMAT(d.pjwd_tgl_reschedule, '%Y-%m-%d') AS resch,
                DATE_FORMAT(d.pjwd_tgl_kesepakatan, '%Y-%m-%d') AS kes,
                h.pjw_cab, h.pjw_divisi
        FROM tpenjadwalan_ppic_dtl d
        INNER JOIN tpenjadwalan_ppic_hdr h ON h.pjw_nomor = d.pjwd_pjw_nomor
        WHERE d.pjwd_id = ? FOR UPDATE`,
        [pjwdId],
      );
      if (!row) throw new Error("Baris tidak ditemukan.");
      if (!isHeaderKaosan(row.pjw_cab, row.pjw_divisi))
        throw new Error("Baris ini bukan milik Komitmen Kirim Kaosan.");
      nomorSo = row.pjwd_so_nomor;
    } else {
      nomorSo = String(nomor || "").trim();
      if (!nomorSo) throw new Error("Nomor SO/SPK atau baris wajib diisi.");
      const [[ada]] = await conn.query(
        `SELECT pjwd_id FROM tpenjadwalan_ppic_dtl WHERE pjwd_so_nomor = ?`,
        [nomorSo],
      );
      if (ada)
        throw new Error("SO/SPK ini sudah punya baris di Komitmen Kirim.");
    }

    const info = await kkInfoNomor(conn, nomorSo);
    if (!info) throw new Error("SO/SPK tidak ditemukan.");
    if (!info.cmoApproved) throw new Error("SO/SPK ini belum di-approve CMO.");
    if (!row) {
      const lama =
        info.aktif &&
        info.dateline >= KAOSAN_LAMA_DARI &&
        info.dateline < KAOSAN_MULAI;
      if (!lama)
        throw new Error(
          "SO/SPK ini bukan SO Lama. Bila SO baru, tunggu sinkron ke header minggunya.",
        );
    }
    if (info.closed || info.jadi >= info.pesan)
      throw new Error("SO/SPK ini sudah selesai.");

    const planLama = row ? row.plan || row.kes : null;
    const reschLama = row ? row.resch : null;

    // Bypass Konseling: Poin 5 (SPK lama 2025 sisa >= 50) & Poin 7 (SPK 2026 umur > 6 bulan)
    const bypassSpk2025 =
      info.sumber === "SPK" &&
      String(info.tglSpk || "").startsWith("2025-") &&
      info.sisa >= 50;
    const bypassSpk2026 =
      String(info.tglSpk || "").startsWith("2026-") &&
      info.tglSpk < kkGeserBulan(hari, -6);

    // Lewat Sabtu minggu planning TANPA reschedule tetap di PERLU_RESCHEDULE
    // (tidak terkunci ke Konseling).
    let konseling = bypassSpk2025 || bypassSpk2026;
    if (!konseling && row) {
      konseling = !!reschLama && reschLama < hari;
      if (!konseling) {
        const [[k]] = await conn.query(
          `SELECT pkn_id FROM tpenjadwalan_ppic_konseling WHERE pkn_so_nomor = ? LIMIT 1`,
          [nomorSo],
        );
        konseling = !!k;
      }
    }
    if (konseling)
      throw new Error(
        "SO/SPK ini sudah masuk Konseling; tanggal tidak dapat diubah lagi.",
      );

    // Isi pertama atau koreksi?
    let jenisLog = jenis;
    let tglLama = null;
    if (jenis === "PLANNING") {
      if (reschLama && tanggal >= reschLama)
        throw new Error("Tanggal Planning harus sebelum Tanggal Reschedule.");
      tglLama = planLama;
      if (planLama) jenisLog = "UBAH_PLANNING";
    } else {
      if (!planLama) throw new Error("Isi Tanggal Planning terlebih dahulu.");
      if (tanggal <= planLama)
        throw new Error("Tanggal Reschedule harus setelah Tanggal Planning.");
      tglLama = reschLama;
      if (reschLama) jenisLog = "UBAH_RESCHEDULE";
    }
    if (jenisLog.startsWith("UBAH_")) {
      if (!ppic)
        throw new Error(
          "Mengubah tanggal yang sudah terisi memerlukan otorisasi bagian PPIC.",
        );
      if (!alasan) throw new Error("Alasan perubahan wajib diisi.");
    }

    // Tanggal efektif = tanggal yang menentukan minggu (header) baris ini
    const efektif = jenis === "PLANNING" && reschLama ? reschLama : tanggal;
    const target = await pastikanHeaderKaosan(efektif, userKode);
    if (!target) throw new Error("Header minggu tujuan tidak tersedia.");

    const asal = row ? row.pjwd_pjw_nomor : null;
    const pindah = !!row && target.nomor !== asal;
    let idBaris = row ? Number(row.pjwd_id) : null;

    if (row) {
      const set = [];
      const val = [];
      if (jenis === "PLANNING") {
        set.push("pjwd_tgl_planning = ?");
        val.push(tanggal);
        if (!reschLama) {
          set.push("pjwd_tgl_kesepakatan = ?");
          val.push(tanggal);
        }
      } else {
        set.push("pjwd_tgl_reschedule = ?", "pjwd_tgl_kesepakatan = ?");
        val.push(tanggal, tanggal);
      }
      if (pindah) {
        set.push(
          "pjwd_pjw_nomor = ?",
          "pjwd_rencana = ?",
          "pjwd_qty_jadi_awal = ?",
        );
        val.push(target.nomor, info.sisa, info.jadi);
      }
      await conn.query(
        `UPDATE tpenjadwalan_ppic_dtl SET ${set.join(", ")} WHERE pjwd_id = ?`,
        [...val, idBaris],
      );
    } else {
      try {
        const [ins] = await conn.query(
          `INSERT INTO tpenjadwalan_ppic_dtl
             (pjwd_pjw_nomor, pjwd_tipe, pjwd_so_nomor, pjwd_rencana,
              pjwd_tgl_permintaan_kirim, pjwd_status_permintaan,
              pjwd_tgl_planning, pjwd_tgl_kesepakatan, pjwd_user_create,
              pjwd_qty_jadi_awal)
           VALUES (?, 'SO', ?, ?, ?, 'CLOSE', ?, ?, ?, ?)`,
          [
            target.nomor,
            nomorSo,
            info.sisa,
            info.dateline,
            tanggal,
            tanggal,
            userKode,
            info.jadi,
          ],
        );
        idBaris = Number(ins.insertId);
      } catch (e) {
        if (e.code === "ER_DUP_ENTRY")
          throw new Error("SO/SPK ini baru saja diproses pengguna lain.");
        throw e;
      }
    }

    await conn.query(
      `INSERT INTO tpenjadwalan_ppic_kes_log
        (kes_pjwd_id, kes_so_nomor, kes_sumber, kes_jenis, kes_header_asal,
        kes_header_tujuan, kes_tgl_lama, kes_tgl_baru, kes_alasan,
        kes_user, kes_bagian,
        kes_tgl_planning, kes_rencana, kes_qty_jadi_awal, kes_qty_jadi)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        idBaris,
        nomorSo,
        info.sumber,
        jenisLog,
        asal,
        target.nomor,
        tglLama || null,
        tanggal,
        alasan || null,
        userKode,
        userBagian || null,
        planLama || null,
        row ? Number(row.rencana) || 0 : info.sisa,
        row ? Number(row.qty_jadi_awal) || 0 : info.jadi,
        info.jadi,
      ],
    );

    await conn.commit();
    return {
      pjwd_id: idBaris,
      nomor: target.nomor,
      nomorAsal: asal,
      moved: pindah,
      baru: !row,
      jenis: jenisLog,
      rencana: pindah || !row ? info.sisa : null,
    };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

const setPlanningKaosan = (payload, userKode, userBagian) =>
  ubahTanggalKaosan("PLANNING", payload, userKode, userBagian);

const setRescheduleKaosan = (payload, userKode, userBagian) =>
  ubahTanggalKaosan("RESCHEDULE", payload, userKode, userBagian);

const getRiwayatKaosan = async (nomor) => {
  const [rows] = await db.query(
    `SELECT kes_id AS Id, kes_jenis AS Jenis,
            kes_header_asal AS HeaderAsal, kes_header_tujuan AS HeaderTujuan,
            DATE_FORMAT(kes_tgl_lama, '%Y-%m-%d') AS TglLama,
            DATE_FORMAT(kes_tgl_baru, '%Y-%m-%d') AS TglBaru,
            kes_alasan AS Alasan, kes_user AS User, kes_bagian AS Bagian,
            DATE_FORMAT(kes_waktu, '%Y-%m-%d %H:%i:%s') AS Waktu
     FROM tpenjadwalan_ppic_kes_log
     WHERE kes_so_nomor = ?
     ORDER BY kes_id DESC`,
    [nomor],
  );
  return rows;
};

// ═══════════════════════════════════════════════════════════
// KAOSAN — Monitoring Konseling: snapshot harian + catatan berhistori
// ═══════════════════════════════════════════════════════════

// Siapa boleh menulis catatan jenis apa (Admin selalu boleh).
// AUDITOR = catatan Auditor Pabrik; PRODUKSI = catatan pihak produksi.
const KONSELING_JENIS = ["AUDITOR", "PRODUKSI"];
const bolehCatatKonseling = (jenis, bagian) =>
  jenis === "AUDITOR"
    ? bagian === "AUDIT"
    : !["MARKETING", "AUDIT"].includes(bagian);

/**
 * Snapshot Konseling (cron harian, idempotent, boleh menyusul bila terlewat).
 * Memakai status turunan dari browse supaya aturan Konseling tidak ditulis dua kali.
 *  - SO baru Konseling (belum ada snapshot) -> catat tanggal masuk, qty jadi, umur SO.
 *  - SO yang sudah punya snapshot lalu selesai/closed -> status CLOSE + tanggal close.
 * Bila cron terlewat, qty jadi saat masuk = qty jadi saat snapshot dibuat.
 */
const jalankanSnapshotKonselingKaosan = async () => {
  const { getKaosanBrowse } = require("./penjadwalanPpicService"); // lazy: hindari circular
  const conn = await db.getConnection();
  try {
    const [[lock]] = await conn.query(
      "SELECT GET_LOCK('kk_kaosan_konseling', 0) AS ok",
    );
    if (!Number(lock?.ok)) return { skipped: true, baru: 0, close: 0 };

    let baru = 0;
    let close = 0;
    try {
      for (const tab of ["RETAIL", "DC"]) {
        const { Rows } = await getKaosanBrowse({
          tab,
          sub: "MONITORING_KONSELING",
        });
        for (const r of Rows) {
          const k = r.Konseling;
          if (!k) continue;

          if (!k.Snapshot && r.Status === "KONSELING") {
            const [res] = await conn.query(
              `INSERT IGNORE INTO tpenjadwalan_ppic_konseling
                 (pkn_so_nomor, pkn_tgl_masuk, pkn_qty_jadi, pkn_umur_so_hari, pkn_status)
               VALUES (?, ?, ?, ?, 'OPEN')`,
              [r.Nomor, k.TglMasuk, k.QtyJadiMasuk, k.UmurSoMasuk],
            );
            baru += res.affectedRows || 0;
          } else if (
            k.Snapshot &&
            k.Status !== "CLOSE" &&
            r.Status === "SELESAI"
          ) {
            // umur konseling berhenti saat close/jadi: akhir = masuk + umur
            const [res] = await conn.query(
              `UPDATE tpenjadwalan_ppic_konseling
               SET pkn_status = 'CLOSE', pkn_tgl_close = ?
               WHERE pkn_so_nomor = ? AND pkn_status <> 'CLOSE'`,
              [kkGeser(k.TglMasuk, k.UmurKonseling), r.Nomor],
            );
            close += res.affectedRows || 0;
          }
        }
      }
    } finally {
      await conn.query("SELECT RELEASE_LOCK('kk_kaosan_konseling')");
    }
    return { skipped: false, baru, close };
  } finally {
    conn.release();
  }
};

const cariKonselingId = async (nomor) => {
  const [[k]] = await db.query(
    "SELECT pkn_id FROM tpenjadwalan_ppic_konseling WHERE pkn_so_nomor = ?",
    [nomor],
  );
  return k ? k.pkn_id : null;
};

/**
 * Tambah catatan Konseling (baris baru, tidak ada edit/hapus).
 * payload: { nomor, jenis: "AUDITOR" | "PRODUKSI", catatan }
 */
const tambahCatatanKonselingKaosan = async (payload, userKode, userBagian) => {
  const nomor = String(payload?.nomor || "").trim();
  const jenis = String(payload?.jenis || "").toUpperCase();
  const catatan = String(payload?.catatan || "").trim();
  const admin = (userKode || "").toUpperCase() === "ADMIN";
  const bagian = (userBagian || "").toUpperCase();

  if (!nomor) throw new Error("Nomor SO/SPK wajib diisi.");
  if (!KONSELING_JENIS.includes(jenis))
    throw new Error("Jenis catatan tidak dikenal.");
  if (!catatan) throw new Error("Catatan wajib diisi.");
  if (catatan.length > 1000) throw new Error("Catatan maksimal 1000 karakter.");
  if (!admin && !bolehCatatKonseling(jenis, bagian))
    throw new Error(
      jenis === "AUDITOR"
        ? "Catatan Auditor hanya diisi oleh bagian Audit."
        : "Catatan Produksi tidak dapat diisi oleh bagian Anda.",
    );

  // SO yang baru masuk Konseling hari ini belum punya snapshot sampai cron berikutnya.
  let pknId = await cariKonselingId(nomor);
  if (!pknId) {
    await jalankanSnapshotKonselingKaosan();
    pknId = await cariKonselingId(nomor);
  }
  if (!pknId) throw new Error("SO/SPK ini belum masuk Konseling.");

  const [res] = await db.query(
    `INSERT INTO tpenjadwalan_ppic_konseling_cat
       (pkc_pkn_id, pkc_jenis, pkc_catatan, pkc_user, pkc_bagian, pkc_waktu)
     VALUES (?, ?, ?, ?, ?, NOW())`,
    [pknId, jenis, catatan, userKode || "", bagian],
  );
  return { id: res.insertId, nomor, jenis };
};

const getCatatanKonselingKaosan = async (nomor) => {
  const [rows] = await db.query(
    `SELECT c.pkc_id AS Id, c.pkc_jenis AS Jenis, c.pkc_catatan AS Catatan,
            c.pkc_user AS User, c.pkc_bagian AS Bagian,
            DATE_FORMAT(c.pkc_waktu, '%Y-%m-%d %H:%i:%s') AS Waktu
     FROM tpenjadwalan_ppic_konseling_cat c
     INNER JOIN tpenjadwalan_ppic_konseling k ON k.pkn_id = c.pkc_pkn_id
     WHERE k.pkn_so_nomor = ?
     ORDER BY c.pkc_id DESC`,
    [nomor],
  );
  return rows;
};

/**
 * Close langsung SPK lama Kaosan tahun 2025 (dari spk_tanggal) dengan sisa < 50 pcs.
 * payload: { nomor, alasan? }
 */
const closeSpkLamaKaosan = async (payload, userKode) => {
  const nomor = String(payload?.nomor || "").trim();
  const alasan = String(payload?.alasan || "").trim();
  if (!nomor) throw new Error("Nomor SPK wajib diisi.");
  if (alasan.length > 500)
    throw new Error("Alasan close maksimal 500 karakter.");
  const hari = hariIniJakarta();
  const userMod = String(userKode || "").slice(0, 10);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [[p]] = await conn.query(
      `SELECT spk_nomor, spk_jumlah,
              DATE_FORMAT(spk_tanggal, '%Y-%m-%d') AS tgl_spk,
              IFNULL(spk_close, 0) AS spk_close,
              NULLIF(DATE_FORMAT(spk_tanggal_closed, '%Y-%m-%d'), '0000-00-00') AS closed,
              ${sqlCmoApproved("tspk", "spk")} AS cmo_ok
       FROM tspk
       WHERE spk_nomor = CONVERT(? USING latin1)
         AND LEFT(spk_nomor, 4) <> 'SPK-'
         AND EXISTS (SELECT 1 FROM tspk_dc c WHERE c.spkd_nomor = tspk.spk_nomor)
       FOR UPDATE`,
      [nomor],
    );
    if (!p) throw new Error("SPK lama Kaosan tidak ditemukan.");
    if (Number(p.cmo_ok) !== 1)
      throw new Error("SPK ini belum di-approve CMO.");
    if (Number(p.spk_close) === 1 || p.closed)
      throw new Error("SPK ini sudah close.");
    if (!String(p.tgl_spk || "").startsWith("2025-"))
      throw new Error("Close cepat ini hanya untuk SPK lama tahun 2025.");

    const [[j]] = await conn.query(
      `SELECT IFNULL(SUM(td.stbjd_jumlah), 0) AS jadi
       FROM tstbj_dtl td
       INNER JOIN tstbj_hdr th ON th.stbj_nomor = td.stbjd_stbj_nomor
       WHERE th.stbj_gdg_kode = ? AND td.stbjd_spk_nomor = ?`,
      [KAOSAN_GUDANG_STBJ, p.spk_nomor],
    );
    const pesan = Number(p.spk_jumlah) || 0;
    const jadi = Number(j?.jadi) || 0;
    const sisa = Math.max(pesan - jadi, 0);
    if (sisa >= 50)
      throw new Error(
        `Sisa SPK masih ${sisa} pcs (>= 50 pcs); masuk ke Monitoring Konseling.`,
      );

    await conn.query(
      `UPDATE tspk
       SET spk_close = 1,
           spk_tanggal_closed = ?,
           spk_close_alasan = ?,
           user_modified = ?,
           date_modified = NOW()
       WHERE spk_nomor = CONVERT(? USING latin1)`,
      [hari, alasan, userMod, p.spk_nomor],
    );

    await conn.commit();
    return { nomor: p.spk_nomor, tglClosed: hari, sisa, user: userMod };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

module.exports = {
  generateNomor,
  getCabangOptions,
  getDivisiOptions,
  searchSoKandidat,
  searchPraOrderKandidat,
  searchMapKandidat,
  getSoInfo,
  getPraOrderInfo,
  getMapInfo,
  getMhInfo,
  getPenawaranDetailList,
  getPenawaranItemInfo,
  getFormDetail,
  saveData,
  updateHeaderField,
  createHeader,
  addDetailRow,
  updateDetailField,
  deleteDetailRow,
  checkTargetPeriod,
  moveDetailRowToPeriod,
  pushMapToKomitmenKirim,
  removeMapFromKomitmenKirim,
  rapikanRevisiMapKomitmen,
  simpanKesepakatan,
  pushSoToKomitmenKirim,
  sinkronSoKePeriode,
  getKapasitasBrowse,
  cekKapasitasTanggal,
  pastikanHeaderKaosan,
  jalankanHeaderKaosan,
  setPlanningKaosan,
  setRescheduleKaosan,
  getRiwayatKaosan,
  jalankanSnapshotKonselingKaosan,
  tambahCatatanKonselingKaosan,
  getCatatanKonselingKaosan,
  closeSpkLamaKaosan,
};
