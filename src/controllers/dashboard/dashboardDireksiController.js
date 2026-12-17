const service = require("../../services/dashboard/dashboardDireksiService");

const getRingkasan = async (req, res) => {
  try {
    const data = await service.getRingkasan(req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
};

const getDaftar = async (req, res) => {
  try {
    const data = await service.getDaftar(req.params.kode, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
};

module.exports = { getRingkasan, getDaftar };
