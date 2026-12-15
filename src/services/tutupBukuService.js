const db = require("../config/database");

/**
 * @description Meniru logika penentuan zdtClose dari main.pas Delphi
 * @returns {Promise<Date>} Tanggal closing dinamis (zdtClose)
 */
const getTanggalTutupBuku = async () => {
  try {
    const query = `SELECT tgl_close FROM tversi WHERE aplikasi = "MANKSI" LIMIT 1`;
    const [rows] = await db.query(query);
    let ztglclose = 0;
    if (rows.length > 0) {
      ztglclose = parseInt(rows[0].tgl_close, 10);
    }
    const today = new Date();
    let zDay = today.getDate();
    let zMonth = today.getMonth() + 1;
    let zYear = today.getFullYear();
    if (zDay <= ztglclose) {
      if (zMonth === 1) {
        zMonth = 12;
        zYear = zYear - 1;
      } else {
        zMonth = zMonth - 1;
      }
    }

    const zdtClose = new Date(zYear, zMonth - 1, 1);
    return zdtClose;
  } catch (error) {
    console.error("Gagal menghitung tanggal tutup buku (zdtClose):", error);
    return new Date(2000, 0, 1);
  }
};

/**
 * @description Mengambil tanggal tutup buku manual dari database pengaturan
 * @param {string} modulNama Nama modul (cid), contoh: 'MINTA BELI GARMEN'
 * @returns {Promise<Date|null>} Tanggal closing manual atau null jika tidak ditemukan
 */
const getManualTutupBuku = async (modulNama) => {
  try {
    // Query disesuaikan dengan logika Delphi: DB pengaturan, cprogram MANKSI
    const query = `
      SELECT ctgl 
      FROM pengaturan.tclose 
      WHERE cprogram = "MANKSI" AND cid = ? COLLATE utf8mb4_general_ci 
      LIMIT 1
    `;
    const [rows] = await db.query(query, [modulNama]);

    if (rows.length > 0 && rows[0].ctgl) {
      return new Date(rows[0].ctgl);
    }

    return null;
  } catch (error) {
    console.error(
      `Gagal mengambil manual tutup buku (pengaturan.tclose) untuk ${modulNama}:`,
      error,
    );
    return null;
  }
};

/**
 * @description Generalisasi dari getTanggalTutupBuku — hitung boundary
 * closing OTOMATIS untuk BULAN TRANSAKSI TERTENTU (bukan cuma hari ini).
 * Dipakai di modul yang ngecek "apakah tanggal transaksi record ini
 * sudah lewat masa closing-nya", replikasi dari pola Delphi:
 *   zDay := ztglclose;
 *   zMonth := bulan(tanggalRecord);
 *   zYear := tahun(tanggalRecord);
 *   if zMonth=12 then begin zMonth:=1; zYear:=zYear+1; end
 *   else zMonth:=zMonth+1;
 *   // boundary = EncodeDate(zYear, zMonth, zDay)
 * @param {Date|string} tanggalRecord Tanggal transaksi yang mau dicek
 * @returns {Promise<Date>} Boundary closing utk bulan transaksi tsb
 */
const getTanggalTutupBukuUntukTanggal = async (tanggalRecord) => {
  try {
    const query = `SELECT tgl_close FROM tversi WHERE aplikasi = "MANKSI" LIMIT 1`;
    const [rows] = await db.query(query);

    let ztglclose = 0;
    if (rows.length > 0) {
      ztglclose = parseInt(rows[0].tgl_close, 10);
    }

    const ref = new Date(tanggalRecord);
    const zDay = ztglclose;
    let zMonth = ref.getMonth() + 1;
    let zYear = ref.getFullYear();

    if (zMonth === 12) {
      zMonth = 1;
      zYear = zYear + 1;
    } else {
      zMonth = zMonth + 1;
    }

    return new Date(zYear, zMonth - 1, zDay);
  } catch (error) {
    console.error("Gagal menghitung batas close per tanggal record:", error);
    return new Date(2000, 0, 1);
  }
};

const toLocalDate = (val) => {
  if (typeof val === "string" && /^\d{4}-\d{2}-\d{2}/.test(val)) {
    const [y, m, d] = val.slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(val);
  d.setHours(0, 0, 0, 0);
  return d;
};

const isPeriodeTutup = async (tanggal, modulNama) => {
  const tgl = toLocalDate(tanggal);
  if (Number.isNaN(tgl.getTime())) {
    throw new Error("Tanggal transaksi tidak valid.");
  }
  const zCloseManual = modulNama ? await getManualTutupBuku(modulNama) : null;
  if (zCloseManual) {
    zCloseManual.setHours(0, 0, 0, 0);
    return tgl < zCloseManual;
  }
  const boundary = await getTanggalTutupBukuUntukTanggal(tgl);
  boundary.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return boundary < today;
};

module.exports = {
  getTanggalTutupBuku,
  getManualTutupBuku,
  getTanggalTutupBukuUntukTanggal,
  isPeriodeTutup,
};
