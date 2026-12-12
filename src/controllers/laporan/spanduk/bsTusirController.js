const service = require("../../../services/laporan/spanduk/bsTusirService");

const getLaporanBsTusir = async (req, res) => {
  try {
    const { tglAwal, tglAkhir, gudang } = req.query;
    const data = await service.getLaporanBsTusir(tglAwal, tglAkhir, gudang);
    res.status(200).json({ success: true, data });
  } catch (error) {
    const status = error.notFound ? 404 : error.forbidden ? 403 : 400;
    res.status(status).json({ success: false, message: error.message });
  }
};

module.exports = { getLaporanBsTusir };