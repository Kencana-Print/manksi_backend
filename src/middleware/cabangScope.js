// Pembatas data per cabang login. JWT menyimpan `cabang`.
// HQ/ADMIN/ALL/HO* = semua cabang (scope null); selain itu hanya cabangnya sendiri.
const db = require("../config/database");

const cabScope = (user) => {
  const c = String(user?.cabang || "").trim().toUpperCase();
  if (!c || c === "ALL" || c === "ADMIN" || c.startsWith("HO")) return null;
  return c;
};

const TOLAK = { success: false, message: "Data bukan cabang anda." };

// Filter cabang di query (daftar/export): dipaksa ke cabang user; cabang lain ditolak.
const batasCabangQuery = (req, res, next) => {
  const s = cabScope(req.user);
  if (!s) return next();
  const q = String(req.query.cab || "").trim().toUpperCase();
  if (q && q !== "ALL" && q !== s) return res.status(403).json(TOLAK);
  req.query.cab = s;
  next();
};

// Cabang di body (simpan baru / ubah). ambilCab(req) -> cabang data yang akan ditulis.
const batasCabangBody = (ambilCab) => (req, res, next) => {
  const s = cabScope(req.user);
  if (!s) return next();
  const c = String(ambilCab(req) || "").trim().toUpperCase();
  if (c && c !== s) return res.status(403).json(TOLAK);
  next();
};

// Dokumen yang sudah ada: cabangnya harus sama dengan cabang user.
const batasCabangNomor =
  (tabel, kolNomor, kolCab, ambilNomor) => async (req, res, next) => {
    const s = cabScope(req.user);
    if (!s) return next();
    const nomor = ambilNomor(req);
    if (!nomor) return next();
    try {
      const [r] = await db.query(
        `SELECT ${kolCab} AS cab FROM ${tabel} WHERE ${kolNomor} = ? LIMIT 1`,
        [nomor],
      );
      if (r.length && String(r[0].cab || "").trim().toUpperCase() !== s)
        return res.status(403).json(TOLAK);
      next();
    } catch (e) {
      res.status(500).json({ success: false, message: e.message });
    }
  };

// Jalur khusus cabang: user non-HQ hanya lolos bila cabang loginnya memenuhi izin(cab).
const batasCabangIzin = (izin) => (req, res, next) => {
  if (!cabScope(req.user)) return next();
  const c = String(req.user?.cabang || "").trim().toUpperCase();
  if (!izin(c)) return res.status(403).json(TOLAK);
  next();
};

module.exports = {
  batasCabangIzin, cabScope, batasCabangQuery, batasCabangBody, batasCabangNomor };
