const browseService = require("../../../services/spanduk/daftar/hargaObatService");
const formService = require("../../../services/spanduk/daftar/hargaObatFormService");

const kirimError = (res, error, statusDefault) =>
  res
    .status(error.notFound ? 404 : statusDefault)
    .json({ success: false, message: error.message });

const getBrowseHargaObat = async (req, res) => {
  try {
    const data = await browseService.getBrowseHargaObat();
    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error("Error Browse Harga Obat Spanduk:", error);
    kirimError(res, error, 500);
  }
};

const getHargaObatByPeriode = async (req, res) => {
  try {
    const data = await formService.getHargaObatByPeriode(req.params.periode);
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const createHargaObat = async (req, res) => {
  try {
    const periode = await formService.createHargaObat(req.body, req.user.kode);
    res.status(201).json({
      success: true,
      message: `Harga obat periode ${periode} tersimpan.`,
      data: { Periode: periode },
    });
  } catch (error) {
    console.error("Error Create Harga Obat Spanduk:", error);
    kirimError(res, error, 400);
  }
};

const updateHargaObat = async (req, res) => {
  try {
    await formService.updateHargaObat(
      req.params.periode,
      req.body,
      req.user.kode,
    );
    res
      .status(200)
      .json({ success: true, message: "Perubahan berhasil disimpan." });
  } catch (error) {
    console.error("Error Update Harga Obat Spanduk:", error);
    kirimError(res, error, 400);
  }
};

const deleteHargaObat = async (req, res) => {
  try {
    await formService.deleteHargaObat(req.params.periode);
    res.status(200).json({ success: true, message: "Data berhasil dihapus." });
  } catch (error) {
    console.error("Error Delete Harga Obat Spanduk:", error);
    kirimError(res, error, 400);
  }
};

module.exports = {
  getBrowseHargaObat,
  getHargaObatByPeriode,
  createHargaObat,
  updateHargaObat,
  deleteHargaObat,
};
