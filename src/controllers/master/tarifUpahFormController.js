const formService = require("../../services/master/tarifUpahFormService");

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
    console.error("tarifUpahFormController:", err);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

const muat = jalankan((req) => formService.muat(req.params.id));
const muatTerbaru = jalankan((req) =>
  formService.muatTerbaru(req.query.divisi),
);
const create = jalankan((req) => formService.create(req.body, req.user));
const update = jalankan((req) =>
  formService.update(req.params.id, req.body, req.user),
);

module.exports = { muat, muatTerbaru, create, update };
