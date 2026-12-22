// Pembatas data per cabang login. JWT menyimpan `cabang` dan `bagian`.
// - HQ (ADMIN/ALL/HO*) dan bagian FINANCE (yang membuat PO) = semua cabang.
// - Cabang MMT (P05 / MMT) = P05, P02, MT1.
// - Selain itu hanya cabangnya sendiri.
const db = require("../config/database");

const CAB_MMT = ["P05", "P02", "MT1"];

const norm = (v) => String(v || "").trim().toUpperCase();

// Cabang login; "MMT" disamakan dengan P05.
const cabAsli = (user) => {
  const c = norm(user?.cabang);
  return c === "MMT" ? "P05" : c;
};

// Daftar cabang yang boleh diakses; null = semua.
const cabScope = (user) => {
  const c = cabAsli(user);
  if (!c || c === "ALL" || c === "ADMIN" || c.startsWith("HO")) return null;
  if (norm(user?.bagian) === "FINANCE") return null;
  return c === "P05" ? CAB_MMT : [c];
};

// Khusus PO Jasa MMT: user grup MMT (P05, P02, MT1) saling mengakses ketiganya.
// Dipisah dari cabScope agar modul lain (voucher, kas kecil, BPB, dll) tidak ikut melebar.
const cabScopeMmt = (user) => {
  const s = cabScope(user);
  return s && s.some((c) => CAB_MMT.includes(c)) ? CAB_MMT : s;
};

const TOLAK = { success: false, message: "Data bukan cabang anda." };

// Filter cabang di query (daftar/export): dipaksa ke cabang user; cabang lain ditolak.
const batasCabangQuery = (req, res, next) => {
  const s = cabScope(req.user);
  if (!s) return next();
  const q = norm(req.query.cab);
  if (q && q !== "ALL" && !s.includes(q)) return res.status(403).json(TOLAK);
  if (!q || q === "ALL") req.query.cab = cabAsli(req.user);
  next();
};

// Cabang di body (simpan baru / ubah). ambilCab(req) -> cabang data yang akan ditulis.
const batasCabangBody = (ambilCab, scope = cabScope) => (req, res, next) => {
  const s = scope(req.user);
  if (!s) return next();
  const c = norm(ambilCab(req));
  if (c && !s.includes(c)) return res.status(403).json(TOLAK);
  next();
};

// Dokumen yang sudah ada: cabangnya harus sama dengan cabang user.
const batasCabangNomor =
  (tabel, kolNomor, kolCab, ambilNomor, scope = cabScope) =>
  async (req, res, next) => {
    const s = scope(req.user);
    if (!s) return next();
    const nomor = ambilNomor(req);
    if (!nomor) return next();
    try {
      const [r] = await db.query(
        `SELECT ${kolCab} AS cab FROM ${tabel} WHERE ${kolNomor} = ? LIMIT 1`,
        [nomor],
      );
      if (r.length && !s.includes(norm(r[0].cab)))
        return res.status(403).json(TOLAK);
      next();
    } catch (e) {
      res.status(500).json({ success: false, message: e.message });
    }
  };

// Jalur khusus cabang: user non-HQ hanya lolos bila cabang loginnya memenuhi izin(cab).
const batasCabangIzin = (izin) => (req, res, next) => {
  if (!cabScope(req.user)) return next();
  if (!izin(cabAsli(req.user))) return res.status(403).json(TOLAK);
  next();
};

module.exports = {
  batasCabangIzin, cabScope, cabScopeMmt, batasCabangQuery, batasCabangBody, batasCabangNomor };
