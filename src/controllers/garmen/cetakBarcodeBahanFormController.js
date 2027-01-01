const service = require("../../services/garmen/cetakBarcodeBahanFormService");

const getDefaultForm = async (req, res) => {
  try {
    const data = await service.getDefaultForm(req.user?.cabang || "");
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const lookupPembuatan = async (req, res) => {
  try {
    const data = await service.lookupPembuatan(req.query);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getSumberPembuatan = async (req, res) => {
  try {
    const data = await service.getSumberPembuatan(req.params.nomor);
    res.json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const lookupBarcodeBahan = async (req, res) => {
  try {
    const data = await service.lookupBarcodeBahan(req.params.kode, req.query);
    res.json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getFormData = async (req, res) => {
  try {
    const data = await service.getFormData(req.params.nomor);
    res.json({ success: true, data });
  } catch (error) {
    res.status(404).json({ success: false, message: error.message });
  }
};

const create = async (req, res) => {
  try {
    const data = await service.create(
      req.body,
      req.user.kode,
      req.user?.cabang || "",
    );
    res.json({
      success: true,
      data,
      message: `Berhasil di simpan dengan nomor: ${data.nomor}`,
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const update = async (req, res) => {
  try {
    const data = await service.update(
      req.params.nomor,
      req.body,
      req.user.kode,
    );
    res.json({
      success: true,
      data,
      message: `Berhasil di simpan dengan nomor: ${data.nomor}`,
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getDefaultForm,
  lookupPembuatan,
  getSumberPembuatan,
  lookupBarcodeBahan,
  getFormData,
  create,
  update,
};
