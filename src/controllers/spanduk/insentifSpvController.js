const browse = require("../../services/spanduk/insentifSpvService");
const form = require("../../services/spanduk/insentifSpvFormService");

const kirimGalat = (res, e) => {
  const status = e.statusCode || (e.forbidden ? 403 : e.notFound ? 404 : 500);
  res.status(status).json({ success: false, message: e.message });
};

// Pembungkus: jalankan fn, kirim { success, data } atau galat
const jalan =
  (fn, { status = 200, message } = {}) =>
  async (req, res) => {
    try {
      const data = await fn(req);
      res
        .status(status)
        .json({ success: true, ...(message ? { message } : {}), data });
    } catch (e) {
      kirimGalat(res, e);
    }
  };

module.exports = {
  getBrowse: jalan((req) =>
    browse.getList(req.query.startDate, req.query.endDate, req.user),
  ),
  getBrowseDetail: jalan((req) =>
    browse.getDetail(req.query.startDate, req.query.endDate, req.user),
  ),
  remove: jalan((req) => browse.remove(req.params.id, req.user), {
    message: "Insentif SPV dihapus",
  }),
  daftarSpv: jalan((req) => form.daftarSpv(req.query.tanggal)),
  pratinjau: jalan((req) => form.pratinjau(req.body, req.user)),
  getById: jalan((req) => form.getDetail(req.params.id, req.user)),
  create: jalan((req) => form.create(req.body, req.user), {
    status: 201,
    message: "Insentif SPV berhasil dibuat",
  }),
  update: jalan((req) => form.update(req.params.id, req.body, req.user), {
    message: "Insentif SPV berhasil disimpan",
  }),
  hitungUlang: jalan((req) => form.hitungUlang(req.params.id, req.user), {
    message: "Insentif SPV dihitung ulang",
  }),
  ubahStatus: jalan(
    (req) => form.ubahStatus(req.params.id, req.body?.status, req.user),
    { message: "Status diperbarui" },
  ),
};
