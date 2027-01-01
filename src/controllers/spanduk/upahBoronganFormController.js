const service = require("../../services/spanduk/upahBoronganFormService");

// galat() memberi statusCode; helper cabang LHK memberi flag forbidden/notFound
const kirimGalat = (res, e) => {
  const status = e.statusCode || (e.forbidden ? 403 : e.notFound ? 404 : 500);
  res.status(status).json({ success: false, message: e.message });
};

const getById = async (req, res) => {
  try {
    const data = await service.getDetail(req.params.id, req.user);
    res.status(200).json({ success: true, data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const pratinjau = async (req, res) => {
  try {
    const data = await service.pratinjau(req.body, req.user);
    res.status(200).json({ success: true, data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const create = async (req, res) => {
  try {
    const data = await service.create(req.body, req.user);
    res
      .status(201)
      .json({ success: true, message: "Periode berhasil dibuat", data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const update = async (req, res) => {
  try {
    const data = await service.update(req.params.id, req.body, req.user);
    res
      .status(200)
      .json({ success: true, message: "Periode berhasil diubah", data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const hitungUlang = async (req, res) => {
  try {
    const data = await service.hitungUlang(req.params.id, req.user);
    res.status(200).json({
      success: true,
      message: "Periode berhasil dihitung ulang",
      data,
    });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const ubahStatus = async (req, res) => {
  try {
    const data = await service.ubahStatus(
      req.params.id,
      req.body?.status,
      req.user,
    );
    res
      .status(200)
      .json({ success: true, message: "Status periode diubah", data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const simpanPotongan = async (req, res) => {
  try {
    const data = await service.simpanPotongan(
      req.params.id,
      req.body?.potongan,
      req.user,
    );
    res
      .status(200)
      .json({ success: true, message: "Potongan berhasil disimpan", data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

const salinPotongan = async (req, res) => {
  try {
    const data = await service.salinPotongan(req.params.id, req.user);
    res
      .status(200)
      .json({ success: true, message: "Potongan berhasil disalin", data });
  } catch (e) {
    kirimGalat(res, e);
  }
};

module.exports = {
  getById,
  pratinjau,
  create,
  update,
  hitungUlang,
  ubahStatus,
  simpanPotongan,
  salinPotongan,
};
