const service = require("../../services/spanduk/inputQcFormService");

const STATUS = {
  badRequest: 400,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
};

// Error bisnis membawa jenisnya; error lain (SQL dsb.) tidak dikirim ke klien.
const jalankan = (fn) => async (req, res) => {
  try {
    const data = await fn(req);
    res.status(200).json({ success: true, data });
  } catch (e) {
    const jenis = Object.keys(STATUS).find((k) => e[k]);
    if (jenis) {
      return res
        .status(STATUS[jenis])
        .json({ success: false, message: e.message });
    }
    console.error("inputQcFormController:", e);
    res
      .status(500)
      .json({ success: false, message: "Terjadi kesalahan pada server." });
  }
};

const getBaru = jalankan(() => service.getBaru());
const getDetail = jalankan((req) =>
  service.getDetail(req.params.nomor, req.user),
);
const create = jalankan((req) => service.create(req.body, req.user));
const update = jalankan((req) =>
  service.update(req.params.nomor, req.body, req.user),
);
const remove = jalankan((req) => service.remove(req.params.nomor, req.user));

module.exports = { getBaru, getDetail, create, update, remove };
