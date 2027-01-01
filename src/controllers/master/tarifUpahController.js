const tarifUpahService = require("../../services/master/tarifUpahService");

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
    console.error("tarifUpahController:", err);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

const getList = jalankan((req) => tarifUpahService.getList(req.query.divisi));
const remove = jalankan((req) => tarifUpahService.remove(req.params.id));

module.exports = { getList, remove };
