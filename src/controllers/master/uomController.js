const uomService = require("../../services/master/uomService");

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
    console.error("uomController:", err);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

const getList = jalankan(() => uomService.getList());
const remove = jalankan((req) => uomService.remove(req.params.kode));

module.exports = { getList, remove };
