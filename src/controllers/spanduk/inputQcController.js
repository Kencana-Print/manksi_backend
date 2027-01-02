const service = require("../../services/spanduk/inputQcService");

const kirimGalat = (res, e) => {
  const status = e.badRequest
    ? 400
    : e.forbidden
      ? 403
      : e.notFound
        ? 404
        : 500;
  if (status === 500) console.error("inputQcController:", e);
  res.status(status).json({
    success: false,
    message: status === 500 ? "Terjadi kesalahan pada server." : e.message,
  });
};

const jalankan = (fn) => async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res
        .status(400)
        .json({ success: false, message: "Tanggal dibutuhkan" });
    }
    const data = await fn(startDate, endDate, req.user);
    res.status(200).json({ success: true, data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const getBrowse = jalankan(service.getBrowse);
const getDetail = jalankan(service.getDetail);

module.exports = { getBrowse, getDetail };