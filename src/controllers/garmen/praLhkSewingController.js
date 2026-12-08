const svc = require("../../services/garmen/praLhkSewingService");

const parseFilter = (query) => {
  const { tglAwal, tglAkhir, cab = "ALL", status = "ALL" } = query;
  if (!tglAwal || !tglAkhir) {
    throw new Error("Parameter tglAwal dan tglAkhir wajib diisi.");
  }
  return { tglAwal, tglAkhir, cab, status };
};

const getBrowse = async (req, res) => {
  try {
    const data = await svc.getBrowse(parseFilter(req.query));
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getDetail = async (req, res) => {
  try {
    const data = await svc.getDetail(req.params.id);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getDetailByFilter = async (req, res) => {
  try {
    const data = await svc.getDetailByFilter(parseFilter(req.query));
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const tolak = async (req, res) => {
  try {
    await svc.tolak(req.params.id, req.body?.alasan, req.user.kode);
    res.json({ success: true, message: "Pra-LHK ditolak." });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

module.exports = { getBrowse, getDetail, getDetailByFilter, tolak };
