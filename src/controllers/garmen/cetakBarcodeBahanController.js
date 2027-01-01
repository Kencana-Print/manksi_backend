const service = require("../../services/garmen/cetakBarcodeBahanService");

const getBrowse = async (req, res) => {
  try {
    const data = await service.getBrowseList(req.query, req.user?.cabang || "");
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getDetail = async (req, res) => {
  try {
    const data = await service.getDetailByNomor(req.params.nomor);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const deleteCetak = async (req, res) => {
  try {
    const data = await service.deleteCetak(req.params.nomor);
    res.json({ success: true, data, message: "Berhasil dihapus." });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = { getBrowse, getDetail, deleteCetak };
