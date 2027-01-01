const service = require("../../../services/laporan/spanduk/stokBarangJadiService");

const kirimError = (res, error, statusDefault = 500) => {
  const status = error.notFound
    ? 404
    : error.forbidden
      ? 403
      : error.status || statusDefault;
  return res.status(status).json({ success: false, message: error.message });
};

const getStokBarangJadi = async (req, res) => {
  try {
    const { tglAwal, tglAkhir } = req.query;
    const canLihatCus = Number(req.user?.flags?.lihatCus) === 1;
    const data = await service.getStokBarangJadi(
      tglAwal,
      tglAkhir,
      canLihatCus,
    );
    res.status(200).json({ success: true, data, canLihatCus });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

module.exports = { getStokBarangJadi };
