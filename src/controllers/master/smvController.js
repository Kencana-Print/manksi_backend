const smvService = require("../../services/master/smvService");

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
    console.error("smvController:", err);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

const getList = jalankan((req) => smvService.getList(req.query.divisi));
const getJenisOrderOptions = jalankan((req) =>
  smvService.getJenisOrderOptions(req.query.divisi),
);

const create = jalankan((req) =>
  smvService.create(req.body, req.user, req.query.divisi),
);
const update = jalankan((req) =>
  smvService.update(req.params.kode, req.body, req.user, req.query.divisi),
);
const remove = jalankan((req) =>
  smvService.remove(req.params.kode, req.query.divisi),
);

module.exports = { getList, getJenisOrderOptions, create, update, remove };
