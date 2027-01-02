const formService = require("../../services/master/nilaiQcFormService");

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
    console.error("nilaiQcFormController:", err);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

const muat = jalankan((req) => formService.muat(req.params.id));
const muatBaru = jalankan(() => formService.muatBaru());
const create = jalankan((req) => formService.create(req.body));
const update = jalankan((req) => formService.update(req.params.id, req.body));

module.exports = { muat, muatBaru, create, update };