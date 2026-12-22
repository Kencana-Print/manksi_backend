const laporanLhkBySpkService = require("../../../services/mmt/laporan/laporanLhkBySpkService");

const getLhkBySpk = async (req, res) => {
  try {
    const { spkNomor } = req.query;
    if (!spkNomor) {
      return res.status(400).json({
        success: false,
        message: "Parameter spkNomor wajib diisi",
      });
    }

    const data = await laporanLhkBySpkService.getLhkBySpk(spkNomor);
    res.json({ success: true, data });
  } catch (err) {
    console.error("Error getLhkBySpk:", err);
    res.status(500).json({
      success: false,
      message: err.message || "Terjadi kesalahan server",
    });
  }
};

const getLacakSpk = async (req, res) => {
  try {
    const { spkNomor, jenis } = req.query;
    if (!spkNomor) {
      return res
        .status(400)
        .json({ success: false, message: "Parameter spkNomor wajib diisi" });
    }
    const data = await laporanLhkBySpkService.getLacakSpk(spkNomor, jenis);
    res.json({ success: true, data });
  } catch (err) {
    console.error("Error getLacakSpk:", err);
    res.status(500).json({
      success: false,
      message: err.message || "Terjadi kesalahan server",
    });
  }
};

const getLacakCetakMesin = async (req, res) => {
  try {
    const { spkNomor } = req.query;
    if (!spkNomor) {
      return res
        .status(400)
        .json({ success: false, message: "Parameter spkNomor wajib diisi" });
    }
    const data = await laporanLhkBySpkService.getLacakCetakMesin(spkNomor);
    res.json({ success: true, data });
  } catch (err) {
    console.error("Error getLacakCetakMesin:", err);
    res.status(500).json({
      success: false,
      message: err.message || "Terjadi kesalahan server",
    });
  }
};

module.exports = {
  getLhkBySpk,
  getLacakSpk,
  getLacakCetakMesin,
};