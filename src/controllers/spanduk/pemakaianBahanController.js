const service = require("../../services/spanduk/pemakaianBahanService");

const kirimGalat = (res, e) => {
  const status = e.forbidden ? 403 : e.notFound ? 404 : 500;
  res.status(status).json({ success: false, message: e.message });
};

const getBrowse = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res
        .status(400)
        .json({ success: false, message: "Tanggal dibutuhkan" });
    }
    const data = await service.getBrowsePemakaianBahan(
      startDate,
      endDate,
      req.user,
    );
    res.status(200).json({ success: true, data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const getDetail = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res
        .status(400)
        .json({ success: false, message: "Tanggal dibutuhkan" });
    }
    const data = await service.getDetailPemakaianBahan(
      startDate,
      endDate,
      req.user,
    );
    res.status(200).json({ success: true, data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

module.exports = { getBrowse, getDetail };
