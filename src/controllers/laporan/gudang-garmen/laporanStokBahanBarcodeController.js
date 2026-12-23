const service = require("../../../services/laporan/gudang-garmen/laporanStokBahanBarcodeService");

const kirimError = (res, error) => {
  res
    .status(error.status || 500)
    .json({ success: false, message: error.message });
};

const getBrowse = async (req, res) => {
  try {
    const data = await service.getBrowse(req.query, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error);
  }
};

const getBrowseDetail = async (req, res) => {
  try {
    // req.params.kode = Kode Bahan dari Master Header
    const data = await service.getBrowseDetail(
      req.params.kode,
      req.query,
      req.user,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error);
  }
};

const getKeteranganList = async (req, res) => {
  try {
    const data = await service.getKeteranganList(req.params.kode, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error);
  }
};

const updateKeteranganList = async (req, res) => {
  try {
    await service.updateKeteranganList(req.body.items, req.user);
    res.status(200).json({
      success: true,
      message: "Keterangan barcode berhasil disimpan.",
    });
  } catch (error) {
    kirimError(res, error);
  }
};

const getMkbBelumRealisasiDetail = async (req, res) => {
  try {
    const { kode } = req.params;
    const data = await service.getMkbBelumRealisasiDetail(kode, req.user);
    res.json({ success: true, data });
  } catch (error) {
    kirimError(res, error);
  }
};

const getExportDetail = async (req, res) => {
  try {
    const { kodeList, endDate, janganTampilkanKosongDetail } = req.body;
    const data = await service.getExportDetail(
      kodeList,
      { endDate, janganTampilkanKosongDetail },
      req.user,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error);
  }
};

module.exports = {
  getBrowse,
  getBrowseDetail,
  getKeteranganList,
  updateKeteranganList,
  getMkbBelumRealisasiDetail,
  getExportDetail,
};
