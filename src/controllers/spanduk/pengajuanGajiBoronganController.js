const browse = require("../../services/spanduk/pengajuanGajiBoronganService");
const form = require("../../services/spanduk/pengajuanGajiBoronganFormService");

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
    message: "Pengajuan dihapus",
  }),
  periodeFinal: jalan((req) => form.periodeFinal(req.query.exceptId)),
  pratinjau: jalan((req) => form.pratinjau(req.body, req.user)),
  getById: jalan((req) => form.getDetail(req.params.id, req.user)),
  create: jalan((req) => form.create(req.body, req.user), {
    status: 201,
    message: "Pengajuan berhasil dibuat",
  }),
  update: jalan((req) => form.update(req.params.id, req.body, req.user), {
    message: "Pengajuan berhasil disimpan",
  }),
  ajukan: jalan((req) => form.ajukan(req.params.id, req.user), {
    message: "Pengajuan dikirim ke Manager Produksi",
  }),
  tarik: jalan((req) => form.tarik(req.params.id, req.user), {
    message: "Pengajuan ditarik kembali ke DRAFT",
  }),
  setujui: jalan((req) => form.setujui(req.params.id, req.user), {
    message: "Pengajuan disetujui",
  }),
  tolak: jalan((req) => form.tolak(req.params.id, req.body?.alasan, req.user), {
    message: "Pengajuan ditolak dan dikembalikan ke DRAFT",
  }),
  kirim: jalan((req) => form.kirim(req.params.id, req.user), {
    message: "Pengajuan ditandai terkirim ke Personalia",
  }),
  batal: jalan((req) => form.batal(req.params.id, req.body?.alasan, req.user), {
    message: "Pengajuan dibatalkan",
  }),
};
