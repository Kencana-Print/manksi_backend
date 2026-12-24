const svc = require("../../../services/laporan/gudang-garmen/stokFgService");

const canLihatCusDari = (req) => Number(req.user?.flags?.lihatCus) === 1;

const getBrowse = async (req, res) => {
  try {
    const canLihatCus = canLihatCusDari(req);
    const data = await svc.getBrowse(req.query, canLihatCus);
    res.json({ success: true, data, canLihatCus });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getExportData = async (req, res) => {
  try {
    const data = await svc.getExportData(req.query, canLihatCusDari(req));
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getBrowse, getExportData };
