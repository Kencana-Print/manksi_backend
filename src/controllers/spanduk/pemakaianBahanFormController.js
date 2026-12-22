const service = require("../../services/spanduk/pemakaianBahanFormService");

const kirimError = (res, error, statusDefault) => {
  if (error.notFound) {
    return res.status(404).json({ success: false, message: error.message });
  }
  if (error.forbidden) {
    return res.status(403).json({ success: false, message: error.message });
  }
  return res
    .status(error.code || error.sqlMessage ? 500 : statusDefault)
    .json({ success: false, message: error.message });
};

// Data grid SPK x roll untuk satu LHK Cetak (form baru atau sinkron ulang).
// Nomor LHK lewat query (?lhk=), bukan path, supaya karakter khusus aman.
// ?pmb= = dokumen yang sedang diedit (pemakaiannya tidak dihitung dipakai).
const getLhk = async (req, res) => {
  try {
    const data = await service.getFormLhk(
      req.query.lhk,
      req.query.pmb,
      req.user,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const getLookupLhk = async (req, res) => {
  try {
    const { q, page, limit } = req.query;
    const data = await service.getLookupLhk(q, page, limit, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const getById = async (req, res) => {
  try {
    const data = await service.getDetail(req.params.nomor, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const create = async (req, res) => {
  try {
    const data = await service.saveData(req.body, req.user, false);
    res.status(201).json({
      success: true,
      message: "Pemakaian Bahan berhasil disimpan",
      data,
    });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const update = async (req, res) => {
  try {
    // nomor selalu dari URL, bukan dari body
    const data = await service.saveData(
      { ...req.body, nomor: req.params.nomor },
      req.user,
      true,
    );
    res.status(200).json({
      success: true,
      message: "Pemakaian Bahan berhasil diubah",
      data,
    });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const remove = async (req, res) => {
  try {
    await service.remove(req.params.nomor, req.user);
    res
      .status(200)
      .json({ success: true, message: "Pemakaian Bahan berhasil dihapus" });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

const createRetur = async (req, res) => {
  try {
    const data = await service.buatRetur(req.params.nomor, req.user);
    res.status(201).json({
      success: true,
      message: `Retur ${data.nomor} berhasil dibuat`,
      data,
    });
  } catch (error) {
    kirimError(res, error, 400);
  }
};

module.exports = {
  getLhk,
  getLookupLhk,
  getById,
  create,
  update,
  remove,
  createRetur,
};
