const uomFormService = require("../../services/master/uomFormService");

// Error bisnis membawa status; error lain (SQL dsb.) tidak dikirim ke klien.
const jalankan = (fn) => async (req, res) => {
  try {
    const data = await fn(req);
    res.json({ success: true, data });
  } catch (err) {
    if (err.status) {
      return res
        .status(err.status)
        .json({ success: false, message: err.message });
    }
    console.error("uomFormController:", err);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

const getOpsi = jalankan(() => uomFormService.getOpsi());
const muat = jalankan((req) => uomFormService.muat(req.params.kode));
const create = jalankan((req) => uomFormService.create(req.body, req.user));
const update = jalankan((req) =>
  uomFormService.update(req.params.kode, req.body, req.user),
);

module.exports = { getOpsi, muat, create, update };
