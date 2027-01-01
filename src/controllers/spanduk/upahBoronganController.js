const service = require("../../services/spanduk/upahBoronganService");

// galat() memberi statusCode; helper cabang LHK memberi flag forbidden/notFound
const kirimGalat = (res, e) => {
  const status = e.statusCode || (e.forbidden ? 403 : e.notFound ? 404 : 500);
  res.status(status).json({ success: false, message: e.message });
};

const getBrowse = async (req, res) => {
  try {
    const { startDate, endDate, divisi } = req.query;
    const data = await service.getList(startDate, endDate, req.user, divisi);
    res.status(200).json({ success: true, data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const getDetail = async (req, res) => {
  try {
    const { startDate, endDate, divisi } = req.query;
    const data = await service.getDetail(startDate, endDate, req.user, divisi);
    res.status(200).json({ success: true, data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const remove = async (req, res) => {
  try {
    const data = await service.remove(req.params.id, req.user);
    res.status(200).json({ success: true, message: "Periode dihapus", data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

module.exports = { getBrowse, getDetail, remove };
