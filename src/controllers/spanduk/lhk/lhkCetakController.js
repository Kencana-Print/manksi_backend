const service = require("../../../services/spanduk/lhk/lhkCetakService");

const kirimError = (res, error, statusDefault) => {
  if (error.notFound) {
    return res.status(404).json({ success: false, message: error.message });
  }
  if (error.forbidden) {
    return res.status(403).json({ success: false, message: error.message });
  }
  return res
    .status(statusDefault)
    .json({ success: false, message: error.message });
};

const getBrowse = async (req, res) => {
  try {
    const { tglAwal, tglAkhir } = req.query;
    const data = await service.getBrowseLhkCetak(tglAwal, tglAkhir, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const getDetail = async (req, res) => {
  try {
    const { tglAwal, tglAkhir } = req.query;
    const data = await service.getDetailLhkCetak(tglAwal, tglAkhir, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const getKain = async (req, res) => {
  try {
    const data = await service.getKainLhkCetak(
      req.query.tglAwal,
      req.query.tglAkhir,
      req.user,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const getMaklon = async (req, res) => {
  try {
    const data = await service.getMaklonLhkCetak(
      req.query.tglAwal,
      req.query.tglAkhir,
      req.user,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const remove = async (req, res) => {
  try {
    await service.deleteLhkCetak(req.params.nomor, req.user);
    res.status(200).json({ success: true, message: "Berhasil dihapus" });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const approve = async (req, res) => {
  try {
    const status = String(req.body?.status ?? "").toUpperCase();
    await service.approveLhkCetak(
      req.params.nomor,
      status,
      req.body?.alasan,
      req.user,
    );
    res.status(200).json({
      success: true,
      message: status === "TOLAK" ? "LHK ditolak" : "LHK disetujui",
    });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

module.exports = { getBrowse, getDetail, getKain, getMaklon, remove, approve };
