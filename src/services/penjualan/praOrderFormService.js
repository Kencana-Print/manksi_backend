const db = require("../../config/database");
const sharp = require("sharp");
const fs = require("fs");
const path = require("path");
const tutupBukuService = require("../tutupBukuService");
const mintaHargaFormService = require("./mintaHargaFormService");

// Kebutuhan bahan Pra Order Spanduk (Divisi 1)
const SQL_BAHAN_SPANDUK = `LEFT(Bhn_kode, 2) = 'SB' AND bhn_aktif = 0`;
const isSpanduk = (divisi) => String(divisi) === "1";
// Pra Order yang belum diproses PPIC (PENDING) boleh ditarik ke Permintaan
// Harga supaya Marketing tidak menunggu. Masa berlaku dihitung sejak
// date_create. Spanduk/MMT punya aturan sendiri (bukan lewat jalur ini).
const MASA_BERLAKU_PENDING_HARI = 7;
const BLOKIR_SETELAH_MASA_BERLAKU = false; // true = lewat masa tidak bisa ditarik
const DIVISI_TANPA_JALUR_PENDING = "('SPANDUK', 'MMT')";

const lewatMasaBerlaku = (dateCreate) => {
  const batas = new Date(dateCreate);
  batas.setDate(batas.getDate() + MASA_BERLAKU_PENDING_HARI);
  return new Date() > batas;
};

const bolehDitarikSebelumPpic = (hdr) =>
  hdr.pro_status_ppic === "PENDING" &&
  !(BLOKIR_SETELAH_MASA_BERLAKU && lewatMasaBerlaku(hdr.date_create));

// Validasi bahan Spanduk. `lama` = baris header lama (mode ubah).
// Bahan yang tidak berubah tidak dicek ulang, supaya Pra Order lama tetap
// bisa disimpan walaupun bahannya sudah nonaktif di master.
const siapkanBahanSpanduk = async (conn, data, lama) => {
  if (!isSpanduk(data.divisi)) return { brgKode: null };
  const brgKode = String(data.brgKode ?? "").trim();
  // Opsional: Marketing cukup isi Ket. Bahan. Bahan master dipilih
  // PPIC/Produksi Spanduk saat konfirmasi (menu 1325).
  if (!brgKode) return { brgKode: null };
  const tidakBerubah = lama && String(lama.pro_brg_kode ?? "") === brgKode;
  if (!tidakBerubah) {
    const [[ada]] = await conn.query(
      `SELECT 1 AS ok FROM tbahan WHERE Bhn_kode = ? AND ${SQL_BAHAN_SPANDUK}`,
      [brgKode],
    );
    if (!ada) throw new Error("Bahan tidak valid untuk Divisi Spanduk.");
  }
  return { brgKode };
};

// Jenis Order Pra Order: semua divisi (daftar = tjenisorder dengan jo_divisi
// sama dengan divisi Pra Order). Wajib hanya untuk Garmen (Divisi 4), kecuali
// Pra Order Garmen lama yang jenis ordernya belum pernah diisi.
const isGarmen = (divisi) => String(divisi) === "4";

const siapkanJenisOrder = async (conn, data, lama) => {
  const joKode = String(data.joKode ?? "").trim();
  const joLama = String(lama?.pro_jo_kode ?? "").trim();
  if (!joKode) {
    const dataLamaKosong = !!lama && !joLama;
    if (isGarmen(data.divisi) && !dataLamaKosong) {
      throw new Error("Jenis Order wajib dipilih untuk Divisi Garmen.");
    }
    return null;
  }
  const divisiBerubah =
    !!lama && String(lama.pro_divisi) !== String(data.divisi);
  if (joKode !== joLama || divisiBerubah) {
    const [[ada]] = await conn.query(
      `SELECT 1 AS ok FROM tjenisorder WHERE jo_kode = ? AND jo_divisi = ?`,
      [joKode, Number(data.divisi)],
    );
    if (!ada) throw new Error("Jenis Order tidak valid untuk divisi ini.");
  }
  return joKode;
};

// Workshop Pra Order: Garmen (4) pilih manual, wajib untuk Pra Order baru.
// Spanduk (1) dan MMT (5) wajib terisi juga; bila kosong otomatis ke bawaan
// divisi (Spanduk P02, MMT P05). Pilihan = cabang Komitmen Kirim
// (getCabangOptions: P01/P02/P04/P05). Pra Order Garmen lama yang workshop-nya
// belum pernah diisi tetap boleh disimpan ulang. Divisi lain: tidak dipakai.
const WORKSHOP_DEFAULT = { 1: "P02", 5: "P05" };

const siapkanWorkshop = async (data, lama) => {
  const bawaan = WORKSHOP_DEFAULT[Number(data.divisi)] || "";
  if (!isGarmen(data.divisi) && !bawaan) return null;
  let ws = String(data.workshop ?? "")
    .trim()
    .toUpperCase();
  const wsLama = String(lama?.pro_workshop ?? "")
    .trim()
    .toUpperCase();
  if (!ws && bawaan) ws = bawaan;
  if (!ws) {
    const dataLamaKosong = !!lama && !wsLama;
    if (!dataLamaKosong) {
      throw new Error("Workshop wajib dipilih untuk Divisi Garmen.");
    }
    return null;
  }
  if (ws !== wsLama) {
    // require di dalam fungsi supaya aman dari circular import
    const penjadwalanPpicFormService = require("../ppic/penjadwalanPpicFormService");
    const opsi = await penjadwalanPpicFormService.getCabangOptions();
    if (!opsi.some((o) => String(o.Kode).toUpperCase() === ws)) {
      throw new Error("Workshop tidak valid.");
    }
  }
  return ws;
};

// Finishing Spanduk boleh lebih dari satu, disimpan sebagai teks "A, B"
// (urutan master). Tiap nilai harus ada di Jenis Order divisi 1, kecuali
// nilai yang memang sudah tersimpan di dokumen lama (data lama teks bebas).
const pecahFinishing = (v) =>
  String(v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const siapkanFinishingSpanduk = async (conn, finishing, finishingLama) => {
  const dipilih = [...new Set(pecahFinishing(finishing))];
  if (!dipilih.length) return "";
  const lama = pecahFinishing(finishingLama);
  const [rows] = await conn.query(
    `SELECT jo_nama FROM tjenisorder WHERE jo_divisi = 1`,
  );
  const valid = new Set(rows.map((r) => String(r.jo_nama).trim()));
  const salah = dipilih.find((f) => !valid.has(f) && !lama.includes(f));
  if (salah) {
    throw new Error(`Finishing "${salah}" tidak valid untuk Divisi Spanduk.`);
  }
  return dipilih.join(", ");
};

// Ukuran Spanduk = Panjang x Lebar (Mtr), seperti Permintaan Harga.
// Hapus pemeriksaan <= 0 di bawah kalau P x L tidak jadi wajib.
const siapkanUkuranSpanduk = (data) => {
  if (!isSpanduk(data.divisi)) return { panjang: 0, lebar: 0 };
  const panjang = Number(data.panjang) || 0;
  const lebar = Number(data.lebar) || 0;
  if (panjang <= 0 || lebar <= 0) {
    throw new Error(
      "Ukuran (Panjang x Lebar) wajib diisi untuk Divisi Spanduk.",
    );
  }
  return { panjang, lebar };
};

// Jumlah Desain: opsional, hanya Spanduk. Kosong = NULL (beda dengan 0).
const siapkanJmlDesain = (data) => {
  if (!isSpanduk(data.divisi)) return null;
  const raw = data.jmlDesain;
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error("Jumlah Motif harus bilangan bulat 0 atau lebih.");
  }
  return n;
};

// --- GENERATE NOMOR PRA ORDER (pola identik generateNomor MH) ---
const generateNomor = async (tanggal) => {
  const d = new Date(tanggal);
  const tahun = d.getFullYear();

  const query = `
    SELECT IFNULL(MAX(CAST(RIGHT(pro_nomor, 5) AS UNSIGNED)), 0) AS max_val
    FROM tpraorder_hdr
    WHERE MID(pro_nomor, 5, 4) = ?
  `;
  const [[row]] = await db.query(query, [tahun]);

  const nextNum = parseInt(row.max_val, 10) + 1;
  const incrementStr = String(nextNum).padStart(5, "0");

  return `PRA.${tahun}.${incrementStr}`;
};

// --- INIT GRIDS (bahan + ukuran, untuk form baru) ---
const getInitGrids = async () => {
  const [bahan] = await db.query(
    `SELECT bj_kode AS Kode, bj_nama AS Nama
     FROM tbahan_jenis
     ORDER BY bj_kode ASC`,
  );

  const [sizes] = await db.query(
    `SELECT kode, ukuran FROM retail.tukuran
     WHERE kategori = ""
     ORDER BY CAST(kode AS UNSIGNED)`,
  );
  const ukuran = sizes.map((s) => ({ kode: s.kode, ukuran: s.ukuran, qty: 0 }));

  const [bahanSpanduk] = await db.query(
    `SELECT Bhn_kode AS Kode, Bhn_Name AS Nama, Bhn_satuan AS Satuan,
            bhn_konstruksi AS Konstruksi, bhn_panjang AS Panjang, bhn_lebar AS Lebar
     FROM tbahan
     WHERE ${SQL_BAHAN_SPANDUK}
     ORDER BY Bhn_Name ASC, Bhn_kode ASC`,
  );

  // Finishing Spanduk = Jenis Order divisi 1 (keputusan meeting)
  const [finishingSpanduk] = await db.query(
    `SELECT jo_kode AS Kode, TRIM(jo_nama) AS Nama
     FROM tjenisorder
     WHERE jo_divisi = 1
     ORDER BY jo_nama ASC`,
  );

  return { bahan, bahanSpanduk, finishingSpanduk, ukuran };
};

// --- GET BY ID (load data utk edit) ---
const getById = async (nomor) => {
  const [[hdr]] = await db.query(
    `SELECT h.*, v.Divisi AS DivisiNama, s.sal_nama AS SalesNama,
            b.Bhn_Name AS BahanSpandukNama, b.Bhn_satuan AS BahanSpandukSatuan,
            j.jo_nama AS JenisOrderNama
     FROM tpraorder_hdr h
     LEFT JOIN tdivisi v ON v.kode = h.pro_divisi
     LEFT JOIN tsales s ON s.sal_kode = h.pro_sal_kode
     LEFT JOIN tbahan b ON b.Bhn_kode = h.pro_brg_kode
     LEFT JOIN tjenisorder j ON j.jo_kode = h.pro_jo_kode
     WHERE h.pro_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw new Error("Data Pra Order tidak ditemukan.");

  const [bahan] = await db.query(
    `SELECT b.*, m.bj_nama AS NamaBahan
     FROM tpraorder_bahan b
     LEFT JOIN tbahan_jenis m ON m.bj_kode = b.prob_bahan_kode
     WHERE b.prob_pro_nomor = ? ORDER BY b.prob_urut`,
    [nomor],
  );
  const [ukuran] = await db.query(
    `SELECT u.*, t.ukuran AS NamaUkuran
     FROM tpraorder_ukuran u
     LEFT JOIN retail.tukuran t ON t.kode = u.prou_ukuran AND t.kategori = ""
     WHERE u.prou_pro_nomor = ? ORDER BY u.prou_id`,
    [nomor],
  );
  const [gambar] = await db.query(
    `SELECT * FROM tpraorder_gambar WHERE prog_pro_nomor = ? ORDER BY prog_urut`,
    [nomor],
  );

  // Status PIN5 (sama pola StatusEdit di mintaHargaFormService.getById)
  const [pinRows] = await db.query(
    `SELECT pin_urut, pin_acc, pin_dipakai FROM tspk_pin5
     WHERE pin_trs = "PRA ORDER" AND pin_nomor = ? ORDER BY pin_urut DESC LIMIT 1`,
    [nomor],
  );
  let statusEdit = "";
  if (pinRows.length > 0) {
    const pin = pinRows[0];
    if (pin.pin_acc === "" && pin.pin_dipakai === "") statusEdit = "WAIT";
    else if (pin.pin_acc === "Y" && pin.pin_dipakai === "") statusEdit = "ACC";
    else if (pin.pin_acc === "N") statusEdit = "TOLAK";
    else if (pin.pin_acc === "Y" && pin.pin_dipakai === "Y") statusEdit = "";
  }

  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const tglDokumen = new Date(hdr.pro_tanggal);
  const isTutupBuku = !!(zdtClose && tglDokumen < zdtClose);

  return { ...hdr, bahan, ukuran, gambar, StatusEdit: statusEdit, isTutupBuku };
};

// --- SAVE (create/update) ---
const save = async (data, userKode, isNewMode) => {
  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  const tglInput = new Date(data.tanggal);
  if (zdtClose && tglInput < zdtClose) {
    throw new Error(
      "Anda tidak boleh input/edit di tanggal periode yang sudah diclose.",
    );
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const qtyRencana = Number(data.qtyRencana) || 0;
    if (qtyRencana <= 0) throw new Error("Rencana Order wajib diisi.");
    const { panjang, lebar } = siapkanUkuranSpanduk(data);
    const jmlDesain = siapkanJmlDesain(data);

    let nomor = data.nomor;
    let brgKode = null;
    // status READY/TIDAK READY bahan alternatif (Garmen) milik PPIC, per kode bahan
    let statusBahanLama = new Map();

    if (isNewMode) {
      ({ brgKode } = await siapkanBahanSpanduk(conn, data, null));
      const joKode = await siapkanJenisOrder(conn, data, null);
      const workshop = await siapkanWorkshop(data, null);
      const finishing = isSpanduk(data.divisi)
        ? await siapkanFinishingSpanduk(conn, data.finishing, null)
        : data.finishing || "";
      nomor = await generateNomor(data.tanggal);
      await conn.query(
        `INSERT INTO tpraorder_hdr (
          pro_nomor, pro_tanggal, pro_cus_kode, pro_cus_nama, pro_sal_kode,
          pro_nama_pekerjaan, pro_divisi, pro_cabang, pro_cabkaos, pro_finishing,
          pro_spesifikasi, pro_sampel, pro_qty_rencana, pro_tgl_kirim,
          pro_catatan_deadline, pro_keterangan, pro_ukuran_bebas,
          pro_brg_kode, pro_sumber_bahan, pro_panjang, pro_lebar, pro_jml_desain,
          pro_jo_kode, pro_workshop, user_create
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nomor,
          data.tanggal,
          data.cusKode || "",
          data.cusNama || "",
          data.salKode || "",
          data.namaPekerjaan,
          data.divisi,
          data.cabang,
          data.cabKaos || "",
          finishing,
          data.spesifikasi || "",
          data.sampel === "Y" ? "Y" : "N",
          qtyRencana,
          data.tglKirim,
          data.catatanDeadline || "",
          data.keterangan || "",
          data.ukuranBebas || "",
          brgKode,
          "", // pro_sumber_bahan: field dihapus dari form
          panjang,
          lebar,
          jmlDesain,
          joKode,
          workshop,
          userKode,
        ],
      );
    } else {
      // Lock baris header dulu — mencegah dua request save() yang overlap
      // saling menyisipkan sebelum salah satunya sempat DELETE, yang
      // menghasilkan duplikat baris ukuran/bahan.
      const [[lama]] = await conn.query(
        `SELECT pro_brg_kode, pro_finishing, pro_jo_kode, pro_divisi, pro_workshop
         FROM tpraorder_hdr WHERE pro_nomor = ? FOR UPDATE`,
        [nomor],
      );
      if (!lama) throw new Error("Data Pra Order tidak ditemukan.");

      ({ brgKode } = await siapkanBahanSpanduk(conn, data, lama));
      const joKode = await siapkanJenisOrder(conn, data, lama);
      const workshop = await siapkanWorkshop(data, lama);
      const finishing = isSpanduk(data.divisi)
        ? await siapkanFinishingSpanduk(
            conn,
            data.finishing,
            lama.pro_finishing,
          )
        : data.finishing || "";

      // Konfirmasi bahan Spanduk hanya dipertahankan kalau bahan sama
      const berubah = (lama.pro_brg_kode || null) !== brgKode;
      const pertahankan = brgKode !== null && !berubah ? 1 : 0;

      await conn.query(
        `UPDATE tpraorder_hdr SET
          pro_tanggal=?, pro_cus_kode=?, pro_cus_nama=?, pro_sal_kode=?, pro_nama_pekerjaan=?,
          pro_divisi=?, pro_finishing=?, pro_spesifikasi=?, pro_sampel=?, pro_qty_rencana=?,
          pro_tgl_kirim=?, pro_catatan_deadline=?, pro_keterangan=?, pro_ukuran_bebas=?,
          pro_brg_kode=?, pro_panjang=?, pro_lebar=?, pro_jml_desain=?, pro_jo_kode=?, pro_workshop=?,
          pro_bahan_status = IF(?, pro_bahan_status, ''),
          pro_bahan_user = IF(?, pro_bahan_user, NULL),
          pro_bahan_tgl = IF(?, pro_bahan_tgl, NULL),
          pro_bahan_est_datang = IF(?, pro_bahan_est_datang, NULL),
          user_modified=?, date_modified=NOW()
        WHERE pro_nomor=?`,
        [
          data.tanggal,
          data.cusKode || "",
          data.cusNama || "",
          data.salKode || "",
          data.namaPekerjaan,
          data.divisi,
          finishing,
          data.spesifikasi || "",
          data.sampel === "Y" ? "Y" : "N",
          qtyRencana,
          data.tglKirim,
          data.catatanDeadline || "",
          data.keterangan || "",
          data.ukuranBebas || "",
          brgKode,
          panjang,
          lebar,
          jmlDesain,
          joKode,
          workshop,
          pertahankan,
          pertahankan,
          pertahankan,
          pertahankan,
          userKode,
          nomor,
        ],
      );

      if (data.StatusEdit === "ACC") {
        await conn.query(
          `UPDATE tspk_pin5 SET pin_dipakai="Y" WHERE pin_trs="PRA ORDER" AND pin_nomor=? AND pin_dipakai=""`,
          [nomor],
        );
      }

      // Simpan status READY/TIDAK READY lama sebelum bahan dihapus-isi ulang
      const [bahanLama] = await conn.query(
        `SELECT prob_bahan_kode, prob_status_ready
         FROM tpraorder_bahan WHERE prob_pro_nomor = ?`,
        [nomor],
      );
      statusBahanLama = new Map(
        bahanLama.map((b) => [String(b.prob_bahan_kode), b.prob_status_ready]),
      );

      await conn.query(`DELETE FROM tpraorder_bahan WHERE prob_pro_nomor = ?`, [
        nomor,
      ]);
      await conn.query(
        `DELETE FROM tpraorder_ukuran WHERE prou_pro_nomor = ?`,
        [nomor],
      );
    }

    for (const [idx, b] of (data.bahan || []).entries()) {
      const statusLama = statusBahanLama.get(String(b.kode));
      if (statusLama) {
        // bahan yang sama dengan sebelumnya: status PPIC tidak hilang
        await conn.query(
          `INSERT INTO tpraorder_bahan (prob_pro_nomor, prob_bahan_kode, prob_urut, prob_status_ready)
           VALUES (?, ?, ?, ?)`,
          [nomor, b.kode, idx + 1, statusLama],
        );
      } else {
        await conn.query(
          `INSERT INTO tpraorder_bahan (prob_pro_nomor, prob_bahan_kode, prob_urut) VALUES (?, ?, ?)`,
          [nomor, b.kode, idx + 1],
        );
      }
    }
    for (const u of data.ukuran || []) {
      if (Number(u.qty) > 0 && !isSpanduk(data.divisi)) {
        await conn.query(
          `INSERT INTO tpraorder_ukuran (prou_pro_nomor, prou_ukuran, prou_qty)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE prou_qty = VALUES(prou_qty)`,
          [nomor, u.kode, u.qty],
        );
      }
    }

    await conn.commit();
    return nomor;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

// --- UPLOAD GAMBAR ---
const getNextGambarUrut = async (nomor) => {
  const [[row]] = await db.query(
    `SELECT IFNULL(MAX(prog_urut), 0) AS maxUrut FROM tpraorder_gambar WHERE prog_pro_nomor = ?`,
    [nomor],
  );
  return row.maxUrut + 1;
};

const processGambar = async (tempFilePath, nomor, urut) => {
  if (!fs.existsSync(tempFilePath)) {
    throw new Error("File sumber sementara tidak ditemukan.");
  }
  const finalFileName = `${nomor}-${urut}.jpg`;
  const folderPath = path.join("/mnt", "image", "praorder");
  if (!fs.existsSync(folderPath)) fs.mkdirSync(folderPath, { recursive: true });
  const finalPath = path.join(folderPath, finalFileName);

  try {
    await sharp(tempFilePath)
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .toFormat("jpeg")
      .jpeg({ quality: 90 })
      .toFile(finalPath);
    if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    return `/file-gambar/praorder/${finalFileName}`;
  } catch (error) {
    if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    console.error("Gagal memproses gambar Pra Order:", error);
    throw new Error("Gagal memproses gambar ke format JPG.");
  }
};

const addGambar = async (nomor, filePath, keterangan, urut) => {
  await db.query(
    `INSERT INTO tpraorder_gambar (prog_pro_nomor, prog_file_path, prog_keterangan, prog_urut) VALUES (?, ?, ?, ?)`,
    [nomor, filePath, keterangan || "", urut || 1],
  );
  return true;
};

// Ganti seluruh gambar Pra Order dengan SATU gambar baru
const gantiGambar = async (nomor, tempFilePath) => {
  const [[hdr]] = await db.query(
    `SELECT pro_tanggal FROM tpraorder_hdr WHERE pro_nomor = ?`,
    [nomor],
  );
  if (!hdr) {
    if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    throw new Error("Pra Order tidak ditemukan.");
  }
  const zdtClose = await tutupBukuService.getTanggalTutupBuku();
  if (zdtClose && new Date(hdr.pro_tanggal) < zdtClose) {
    if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    throw new Error("Periode sudah tutup buku, gambar tidak dapat diubah.");
  }

  // Nama file unik → URL berubah, jadi browser tidak menampilkan cache gambar lama
  const finalFileName = `${nomor}-${Date.now()}.jpg`;
  const folderPath = path.join("/mnt", "image", "praorder");
  if (!fs.existsSync(folderPath)) fs.mkdirSync(folderPath, { recursive: true });
  const finalPath = path.join(folderPath, finalFileName);

  try {
    await sharp(tempFilePath)
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .toFormat("jpeg")
      .jpeg({ quality: 90 })
      .toFile(finalPath);
  } catch (error) {
    console.error("Gagal memproses gambar Pra Order:", error);
    throw new Error("Gagal memproses gambar ke format JPG.");
  } finally {
    if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
  }

  const urlPath = `/file-gambar/praorder/${finalFileName}`;
  const conn = await db.getConnection();
  let fileLama = [];
  try {
    await conn.beginTransaction();
    const [lama] = await conn.query(
      `SELECT prog_file_path FROM tpraorder_gambar WHERE prog_pro_nomor = ? FOR UPDATE`,
      [nomor],
    );
    fileLama = lama.map((r) => r.prog_file_path);
    await conn.query(`DELETE FROM tpraorder_gambar WHERE prog_pro_nomor = ?`, [
      nomor,
    ]);
    await conn.query(
      `INSERT INTO tpraorder_gambar (prog_pro_nomor, prog_file_path, prog_keterangan, prog_urut) VALUES (?, ?, '', 1)`,
      [nomor, urlPath],
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath); // buang file baru yang yatim
    throw e;
  } finally {
    conn.release();
  }

  // Hapus file lama setelah commit (kegagalan di sini tidak menggagalkan upload)
  for (const p of fileLama) {
    try {
      const fisik = path.join(folderPath, path.basename(p));
      if (fisik !== finalPath && fs.existsSync(fisik)) fs.unlinkSync(fisik);
    } catch (e) {
      console.error("Gagal hapus gambar Pra Order lama:", e);
    }
  }
  return urlPath;
};

// --- PPIC ACTIONS ---
const setStatusBahan = async (prob_id, status) => {
  await db.query(
    `UPDATE tpraorder_bahan SET prob_status_ready = ? WHERE prob_id = ?`,
    [status, prob_id],
  );
  return true;
};

const setStatusPpic = async (
  nomor,
  status,
  catatan,
  userKode,
  { tglSoEstimasi, tglMap } = {},
) => {
  if (status === "SANGGUP") {
    await db.query(
      `UPDATE tpraorder_hdr
       SET pro_status_ppic = ?, pro_catatan_ppic = ?, pro_user_ppic = ?, pro_tgl_ppic = NOW(),
           pro_tgl_so_estimasi = ?, pro_tgl_map = ?
       WHERE pro_nomor = ?`,
      [status, catatan, userKode, tglSoEstimasi, tglMap, nomor],
    );
  } else {
    await db.query(
      `UPDATE tpraorder_hdr
       SET pro_status_ppic = ?, pro_catatan_ppic = ?, pro_user_ppic = ?, pro_tgl_ppic = NOW()
       WHERE pro_nomor = ?`,
      [status, catatan, userKode, nomor],
    );
  }
  return true;
};

// --- COPY GAMBAR PERTAMA PRA ORDER KE FOLDER MINTA HARGA ---
// Diekstrak dari convertToMintaHarga supaya bisa dipakai juga oleh
// jalur "tarik Pra Order" manual di form Minta Harga (bukan cuma jalur
// convert otomatis via approval PPIC). Best-effort: kegagalan copy
// (file sumber tidak ketemu dsb) tidak melempar error ke caller.
const copyGambarPertamaKeMintaHarga = async (proNomor, mhNomor) => {
  const [[gambarPertama]] = await db.query(
    `SELECT prog_file_path FROM tpraorder_gambar
     WHERE prog_pro_nomor = ? ORDER BY prog_urut ASC LIMIT 1`,
    [proNomor],
  );
  if (!gambarPertama) return false;

  const sourceFileName = path.basename(gambarPertama.prog_file_path);
  const sourcePath = path.join("/mnt", "image", "praorder", sourceFileName);
  const destFolder = path.join("/mnt", "image", "mintaharga");
  const destPath = path.join(destFolder, `${mhNomor}.jpg`);
  try {
    if (fs.existsSync(sourcePath)) {
      if (!fs.existsSync(destFolder)) {
        fs.mkdirSync(destFolder, { recursive: true });
      }
      fs.copyFileSync(sourcePath, destPath);
      return true;
    }
  } catch (e) {
    console.error("Gagal menyalin gambar Pra Order ke Minta Harga:", e);
  }
  return false;
};

// --- KONVERSI KE PERMINTAAN HARGA ---
const convertToMintaHarga = async (nomor, userKode) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    // ⬅ DIUBAH: tambah JOIN tdivisi buat tahu nama divisi
    const [[hdr]] = await conn.query(
      `SELECT h.*, v.Divisi AS DivisiNama
       FROM tpraorder_hdr h
       LEFT JOIN tdivisi v ON v.kode = h.pro_divisi
       WHERE h.pro_nomor = ? FOR UPDATE`,
      [nomor],
    );
    if (!hdr) throw new Error("Data tidak ditemukan.");
    if (hdr.pro_status === "CLOSE") throw new Error("Sudah pernah dikonversi.");

    // ⬅ BARU: Divisi Spanduk & MMT tidak punya alur cek bahan
    // alternatif/PPIC (bahan alternatif memang cuma relevan untuk
    // Garmen) — jadi boleh langsung dikonversi tanpa syarat
    // pro_status_ppic = SANGGUP.
    const isDivisiTanpaCekPpic = ["SPANDUK", "MMT"].includes(
      (hdr.DivisiNama || "").toUpperCase(),
    );
    if (
      !isDivisiTanpaCekPpic &&
      hdr.pro_status_ppic !== "SANGGUP" &&
      !bolehDitarikSebelumPpic(hdr)
    ) {
      throw new Error(
        hdr.pro_status_ppic === "PENDING"
          ? `Pra Order sudah lewat masa berlaku ${MASA_BERLAKU_PENDING_HARI} hari dan PPIC belum menyatakan sanggup.`
          : "PPIC belum menyatakan sanggup.",
      );
    }

    // Spanduk: kebutuhan bahan harus sudah dikonfirmasi READY
    const spanduk = isSpanduk(hdr.pro_divisi);
    if (spanduk && hdr.pro_bahan_status !== "READY") {
      throw new Error(
        "Kebutuhan bahan belum dikonfirmasi READY oleh PPIC/Produksi Spanduk.",
      );
    }

    const [ukuranRows] = await conn.query(
      `SELECT t.ukuran AS nama, pu.prou_qty
       FROM tpraorder_ukuran pu
       LEFT JOIN retail.tukuran t ON t.kode = pu.prou_ukuran AND t.kategori = ""
       WHERE pu.prou_pro_nomor = ?`,
      [nomor],
    );
    const ukuranStr = ukuranRows
      .map((u) => `${u.nama || "?"}:${u.prou_qty}`)
      .join(", ");

    const [bahanRows] = await conn.query(
      `SELECT m.bj_nama FROM tpraorder_bahan b
       LEFT JOIN tbahan_jenis m ON m.bj_kode = b.prob_bahan_kode
       WHERE b.prob_pro_nomor = ? ORDER BY b.prob_urut`,
      [nomor],
    );
    let kainStr = bahanRows
      .map((b) => b.bj_nama)
      .filter(Boolean)
      .join(" / ");
    if (spanduk) {
      // Spanduk: bahan dari master barang, bukan tbahan_jenis
      const [[bhn]] = await conn.query(
        `SELECT Bhn_Name AS brg_nama FROM tbahan WHERE Bhn_kode = ?`,
        [hdr.pro_brg_kode],
      );
      kainStr = bhn?.brg_nama || "";
    }

    // mh_ukuran = Ket. Ukuran; kalau kosong, pakai rincian grid (perilaku lama).
    // Kolom mh_ukuran hanya 100 karakter.
    const ketUkuran = String(hdr.pro_ukuran_bebas || "").trim();
    const ukuranMh = (ketUkuran || ukuranStr).slice(0, 100);

    const mhNomor = await mintaHargaFormService.generateNomor(hdr.pro_tanggal);

    await conn.query(
      `INSERT INTO tmintaharga (
        mh_nomor, mh_tanggal, mh_divisi, mh_cus_kode, mh_cus_nama, mh_sal_kode, mh_nama,
        mh_jmlorder, mh_kain, mh_panjang, mh_lebar, mh_ukuran, mh_finishing, mh_cabkaos,
        mh_ket, mh_status, mh_pro_nomor, mh_jo_kode, mh_tgl_kirim, date_create, user_create
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "MINTA", ?, ?, ?, NOW(), ?)`,
      [
        mhNomor,
        hdr.pro_tanggal,
        hdr.pro_divisi,
        hdr.pro_cus_kode,
        hdr.pro_cus_nama,
        hdr.pro_sal_kode,
        hdr.pro_nama_pekerjaan,
        hdr.pro_qty_rencana,
        kainStr,
        hdr.pro_panjang || 0,
        hdr.pro_lebar || 0,
        ukuranMh,
        hdr.pro_finishing,
        hdr.pro_cabkaos,
        hdr.pro_keterangan,
        nomor,
        hdr.pro_jo_kode || null,
        hdr.pro_tgl_kirim || null,
        userKode,
      ],
    );

    // Bawa gambar pertama Pra Order (prog_urut terkecil) jadi gambar utama
    // Minta Harga — mengikuti konvensi penyimpanan sentral yang sama dipakai
    // mintaHargaFormService.processImage(). Best-effort: kegagalan copy
    // (file tidak ketemu dsb) TIDAK membatalkan konversi.
    await copyGambarPertamaKeMintaHarga(nomor, mhNomor);

    await conn.query(
      `UPDATE tpraorder_hdr SET pro_status='CLOSE', pro_mh_nomor=?, user_modified=? WHERE pro_nomor=?`,
      [mhNomor, userKode, nomor],
    );

    await conn.commit();
    return mhNomor;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
};

// --- GET DATA UNTUK CETAK ---
const getPrintData = async (nomor) => {
  const [[hdr]] = await db.query(
    `SELECT h.*, v.Divisi AS DivisiNama, s.sal_nama AS SalesNama,
            bsp.Bhn_Name AS BahanSpandukNama, bsp.Bhn_satuan AS BahanSpandukSatuan,
            j.jo_nama AS JenisOrderNama,
            DATE_FORMAT(h.pro_tanggal, '%Y-%m-%d') AS TanggalFormat,
            DATE_FORMAT(h.pro_tgl_kirim, '%Y-%m-%d') AS TglKirimFormat,
            DATE_FORMAT(h.date_create, '%Y-%m-%d %H:%i') AS CreatedFormat
     FROM tpraorder_hdr h
     LEFT JOIN tdivisi v ON v.kode = h.pro_divisi
     LEFT JOIN tsales s ON s.sal_kode = h.pro_sal_kode
     LEFT JOIN tbahan bsp ON bsp.Bhn_kode = h.pro_brg_kode
     LEFT JOIN tjenisorder j ON j.jo_kode = h.pro_jo_kode
     WHERE h.pro_nomor = ?`,
    [nomor],
  );
  if (!hdr) return null;

  const [ukuran] = await db.query(
    `SELECT t.ukuran AS Nama, u.prou_qty AS Qty
     FROM tpraorder_ukuran u
     LEFT JOIN retail.tukuran t ON t.kode = u.prou_ukuran AND t.kategori = ""
     WHERE u.prou_pro_nomor = ? AND u.prou_qty > 0
     ORDER BY CAST(u.prou_ukuran AS UNSIGNED)`,
    [nomor],
  );

  const [bahan] = await db.query(
    `SELECT m.bj_nama AS Nama
     FROM tpraorder_bahan b
     LEFT JOIN tbahan_jenis m ON m.bj_kode = b.prob_bahan_kode
     WHERE b.prob_pro_nomor = ? ORDER BY b.prob_urut`,
    [nomor],
  );

  // Marketing diasumsikan cuma upload 1 gambar — ambil yang urut
  // terkecil sebagai satu-satunya gambar yang ditampilkan di print.
  const [[gambarUtama]] = await db.query(
    `SELECT prog_file_path FROM tpraorder_gambar
     WHERE prog_pro_nomor = ? ORDER BY prog_urut ASC LIMIT 1`,
    [nomor],
  );

  // Info kapasitas untuk cetakan (hanya informatif, gagal tidak boleh
  // menggagalkan cetak). Hanya bila Workshop terisi: kosong (Pra Order lama)
  // dilewati, dan workshop selain P04 dikembalikan TIDAK_BERLAKU.
  let kapasitas = null;
  if (String(hdr.pro_workshop ?? "").trim()) {
    try {
      // require di dalam fungsi supaya aman dari circular import
      const penjadwalanPpicFormService = require("../ppic/penjadwalanPpicFormService");
      kapasitas = await penjadwalanPpicFormService.cekKapasitasTanggal({
        divisi: String(hdr.pro_divisi ?? ""),
        tanggal: hdr.TglKirimFormat || "",
        qty: Number(hdr.pro_qty_rencana) || 0,
        joKode: hdr.pro_jo_kode || "",
        proNomor: nomor,
        cab: hdr.pro_workshop,
      });
    } catch (err) {
      console.error("Gagal cek kapasitas untuk cetak Pra Order:", err);
    }
  }

  return {
    ...hdr,
    Ukuran: ukuran,
    Bahan: bahan,
    ImageUrl: gambarUtama ? gambarUtama.prog_file_path : null,
    Kapasitas: kapasitas,
  };
};

// --- GET KATALOG HISTORI PRA ORDER CUSTOMER (LAZY LOADING) ---
const getKatalogCustomer = async (
  cusKode,
  status = "",
  keyword = "",
  page = 1,
  limit = 20,
) => {
  const offset = (page - 1) * limit;

  let countQuery = `
    SELECT COUNT(*) AS total
    FROM tpraorder_hdr
    WHERE pro_cus_kode = ?
  `;
  const countParams = [cusKode];

  if (status && status !== "SEMUA") {
    countQuery += ` AND pro_status_ppic = ?`;
    countParams.push(status);
  }
  if (keyword) {
    countQuery += ` AND pro_nama_pekerjaan LIKE ?`;
    countParams.push(`%${keyword}%`);
  }

  const [countRows] = await db.query(countQuery, countParams);
  const totalData = countRows[0].total;

  let query = `
    SELECT
      h.pro_nomor,
      h.pro_nama_pekerjaan,
      h.pro_finishing,
      h.pro_qty_rencana,
      DATE_FORMAT(h.pro_tgl_kirim, '%d-%b-%Y') AS pro_tgl_kirim,
      h.pro_status_ppic,
      h.pro_status,
      h.pro_keterangan,
      (
        SELECT g.prog_file_path FROM tpraorder_gambar g
        WHERE g.prog_pro_nomor = h.pro_nomor
        ORDER BY g.prog_urut ASC LIMIT 1
      ) AS gambar_utama
    FROM tpraorder_hdr h
    WHERE h.pro_cus_kode = ?
  `;
  const params = [cusKode];

  if (status && status !== "SEMUA") {
    query += ` AND h.pro_status_ppic = ?`;
    params.push(status);
  }
  if (keyword) {
    query += ` AND h.pro_nama_pekerjaan LIKE ?`;
    params.push(`%${keyword}%`);
  }

  query += ` ORDER BY h.pro_tanggal DESC, h.pro_nomor DESC LIMIT ? OFFSET ?`;
  params.push(Number(limit), Number(offset));

  const [rows] = await db.query(query, params);

  // Bentuk ulang jadi { ...header, gambar: [{ prog_file_path }] } biar
  // konsisten dengan struktur getById().gambar yang dipakai frontend
  const items = rows.map((r) => ({
    ...r,
    gambar: r.gambar_utama ? [{ prog_file_path: r.gambar_utama }] : [],
  }));

  return { items, total: totalData };
};

// --- LOOKUP RINGKAS UNTUK AUTOFILL DI FORM MINTA HARGA ---
// Beda dari getById() — cuma field yang relevan untuk autofill, bukan
// seluruh payload form Pra Order (bahan detail, gambar, dst).
const getLookupData = async (nomor) => {
  const [[hdr]] = await db.query(
    `SELECT h.pro_nomor, h.pro_cus_kode, h.pro_cus_nama, h.pro_sal_kode,
            h.pro_nama_pekerjaan, h.pro_divisi, h.pro_finishing,
            h.pro_qty_rencana, h.pro_mh_nomor, h.pro_keterangan,
            h.pro_brg_kode, h.pro_bahan_status, h.pro_panjang, h.pro_lebar, h.pro_ukuran_bebas,
            h.pro_jo_kode, j.jo_nama AS JenisOrderNama,
            DATE_FORMAT(h.pro_tgl_kirim, '%Y-%m-%d') AS tgl_kirim,
            s.sal_nama AS SalesNama
     FROM tpraorder_hdr h
     LEFT JOIN tsales s ON s.sal_kode = h.pro_sal_kode
     LEFT JOIN tjenisorder j ON j.jo_kode = h.pro_jo_kode
     WHERE h.pro_nomor = ?`,
    [nomor],
  );
  if (!hdr) throw new Error("Nomor Pra Order tidak ditemukan.");

  const spanduk = isSpanduk(hdr.pro_divisi);
  if (spanduk && hdr.pro_bahan_status !== "READY") {
    throw new Error("Kebutuhan bahan belum dikonfirmasi READY.");
  }

  const [bahanRows] = await db.query(
    `SELECT m.bj_nama FROM tpraorder_bahan b
     LEFT JOIN tbahan_jenis m ON m.bj_kode = b.prob_bahan_kode
     WHERE b.prob_pro_nomor = ? ORDER BY b.prob_urut`,
    [nomor],
  );
  let kainStr = bahanRows
    .map((b) => b.bj_nama)
    .filter(Boolean)
    .join(" / ");

  if (spanduk) {
    const [[bhn]] = await db.query(
      `SELECT Bhn_Name AS brg_nama FROM tbahan WHERE Bhn_kode = ?`,
      [hdr.pro_brg_kode],
    );
    kainStr = bhn?.brg_nama || "";
  }

  const [ukuranRows] = await db.query(
    `SELECT t.ukuran AS nama, pu.prou_qty
     FROM tpraorder_ukuran pu
     LEFT JOIN retail.tukuran t ON t.kode = pu.prou_ukuran AND t.kategori = ""
     WHERE pu.prou_pro_nomor = ? AND pu.prou_qty > 0`,
    [nomor],
  );
  const ukuranStr = ukuranRows
    .map((u) => `${u.nama || "?"}:${u.prou_qty}`)
    .join(", ");

  // ⬅ BARU: gambar pertama Pra Order (prog_urut terkecil), sama sumber
  // yang dipakai convertToMintaHarga — dikembalikan sebagai referensi
  // URL sementara buat preview di form MH. File FISIK-nya belum di-copy
  // ke folder mintaharga di sini (baru terjadi saat form MH disimpan,
  // lihat copyGambarPertamaKeMintaHarga di bawah).
  const [[gambarPertama]] = await db.query(
    `SELECT prog_file_path FROM tpraorder_gambar
     WHERE prog_pro_nomor = ? ORDER BY prog_urut ASC LIMIT 1`,
    [nomor],
  );

  return {
    nomor: hdr.pro_nomor,
    cusKode: hdr.pro_cus_kode,
    cusNama: hdr.pro_cus_nama,
    salKode: hdr.pro_sal_kode,
    salNama: hdr.SalesNama || "",
    namaPekerjaan: hdr.pro_nama_pekerjaan,
    divisi: String(hdr.pro_divisi),
    finishing: hdr.pro_finishing,
    rencanaOrder: Number(hdr.pro_qty_rencana) || 0,
    kain: kainStr,
    ukuran: (String(hdr.pro_ukuran_bebas || "").trim() || ukuranStr).slice(
      0,
      100,
    ),
    panjang: Number(hdr.pro_panjang) || 0,
    lebar: Number(hdr.pro_lebar) || 0,
    joKode: hdr.pro_jo_kode || "",
    joNama: hdr.JenisOrderNama || "",
    tglKirim: hdr.tgl_kirim || "",
    keterangan: hdr.pro_keterangan || "",
    imageUrl: gambarPertama ? gambarPertama.prog_file_path : null,
    sudahDipakaiOleh:
      hdr.pro_mh_nomor && hdr.pro_mh_nomor.trim() !== ""
        ? hdr.pro_mh_nomor
        : null,
  };
};

// --- SEARCH PRA ORDER UNTUK MODAL LOOKUP DI FORM MINTA HARGA ---
const searchPraOrder = async (keyword = "", page = 1, limit = 20) => {
  const offset = (page - 1) * limit;
  // ⬅ BARU: hanya tampilkan Pra Order yang sudah dikonfirmasi SANGGUP
  // oleh PPIC. Kecuali divisi SPANDUK/MMT — divisi ini tidak melalui
  // alur konfirmasi PPIC sama sekali (lihat isDivisiTanpaCekPpic di
  // convertToMintaHarga/PraOrderView.vue), jadi pro_status_ppic mereka
  // tetap PENDING selamanya dan harus tetap boleh muncul di sini.
  const batasPending = BLOKIR_SETELAH_MASA_BERLAKU
    ? `AND h.date_create >= DATE_SUB(NOW(), INTERVAL ${MASA_BERLAKU_PENDING_HARI} DAY)`
    : "";
  let where = `
    WHERE (
      h.pro_status_ppic = "SANGGUP"
      OR (
        h.pro_status_ppic = "PENDING"
        AND UPPER(IFNULL(v.Divisi, '')) NOT IN ${DIVISI_TANPA_JALUR_PENDING}
        ${batasPending}
      )
      OR UPPER(IFNULL(v.Divisi, '')) = 'MMT'
      OR (UPPER(IFNULL(v.Divisi, '')) = 'SPANDUK' AND h.pro_bahan_status = 'READY')
    )
  `;
  const params = [];
  if (keyword) {
    where += ` AND (h.pro_nomor LIKE ? OR h.pro_nama_pekerjaan LIKE ? OR h.pro_cus_nama LIKE ?)`;
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total
     FROM tpraorder_hdr h
     LEFT JOIN tdivisi v ON v.kode = h.pro_divisi
     ${where}`,
    params,
  );

  const [rows] = await db.query(
    `SELECT
       h.pro_nomor AS Nomor,
       h.pro_nama_pekerjaan AS NamaPekerjaan,
       h.pro_cus_nama AS Customer,
       DATE_FORMAT(h.pro_tanggal, '%Y-%m-%d') AS Tanggal,
       h.pro_status AS Status,
       IF(UPPER(IFNULL(v.Divisi, '')) IN ${DIVISI_TANPA_JALUR_PENDING}, '',
         IF(h.pro_status_ppic = 'PENDING',
           IF(NOW() <= DATE_ADD(h.date_create, INTERVAL ${MASA_BERLAKU_PENDING_HARI} DAY),
             CONCAT('Belum diproses, s/d ',
               DATE_FORMAT(DATE_ADD(h.date_create, INTERVAL ${MASA_BERLAKU_PENDING_HARI} DAY), '%d-%m-%Y')),
             'Belum diproses, lewat masa'),
           IFNULL(h.pro_status_ppic, ''))) AS KetPpic
     FROM tpraorder_hdr h
     LEFT JOIN tdivisi v ON v.kode = h.pro_divisi
     ${where}
     ORDER BY h.pro_tanggal DESC, h.pro_nomor DESC
     LIMIT ? OFFSET ?`,
    [...params, Number(limit), Number(offset)],
  );

  return { items: rows, total };
};

module.exports = {
  SQL_BAHAN_SPANDUK,
  getInitGrids,
  getById,
  save,
  getNextGambarUrut,
  processGambar,
  addGambar,
  gantiGambar,
  setStatusBahan,
  setStatusPpic,
  convertToMintaHarga,
  getKatalogCustomer,
  getLookupData,
  searchPraOrder,
  copyGambarPertamaKeMintaHarga,
  getPrintData,
};
