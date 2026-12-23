const service = require("../../services/master/kapasitasMingguanService");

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
    console.error("kapasitasMingguanController:", err);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

module.exports = {
  getList: jalankan((req) => service.getList(req.query)),
  getDefault: jalankan(() => service.getDefault()),
  getOptions: jalankan((req) => service.getOptions(req.query.divisi)),
  create: jalankan((req) =>
    service.create(req.body, req.user, req.query.divisi),
  ),
  update: jalankan((req) =>
    service.update(req.params.id, req.body, req.user, req.query.divisi),
  ),
  remove: jalankan((req) => service.remove(req.params.id, req.query.divisi)),
};
