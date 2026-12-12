const service = require("../../services/master/masterBsService");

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
    console.error("masterBsController:", err);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

const getList = jalankan(() => service.getList());
const create = jalankan((req) => service.create(req.body, req.user));
const update = jalankan((req) =>
  service.update(req.params.kode, req.body, req.user),
);
const remove = jalankan((req) => service.remove(req.params.kode));

module.exports = { getList, create, update, remove };
