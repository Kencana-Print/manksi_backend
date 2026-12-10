const svc = require("../../services/garmen/praLhkSewingService");
const formSvc = require("../../services/garmen/praLhkSewingFormService");

// User pusat (HO- atau tanpa cabang) boleh semua; lainnya hanya cabangnya.
const cabangUser = (req) => {
  const cab = req.user?.cabang || "";
  return cab === "HO-" ? "" : cab;
};

const parseFilter = (req) => {
  const { tglAwal, tglAkhir, cab = "ALL", status = "ALL" } = req.query;
  if (!tglAwal || !tglAkhir) {
    throw new Error("Parameter tglAwal dan tglAkhir wajib diisi.");
  }
  return { tglAwal, tglAkhir, cab: cabangUser(req) || cab, status };
};

const getBrowse = async (req, res) => {
  try {
    const data = await svc.getBrowse(parseFilter(req));
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getDetail = async (req, res) => {
  try {
    const data = await svc.getDetail(req.params.id, cabangUser(req));
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getDetailByFilter = async (req, res) => {
  try {
    const data = await svc.getDetailByFilter(parseFilter(req));
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const tolak = async (req, res) => {
  try {
    await svc.tolak(
      req.params.id,
      req.body?.alasan,
      req.user.kode,
      cabangUser(req),
    );
    res.json({ success: true, message: "Pra-LHK ditolak." });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getValidasi = async (req, res) => {
  try {
    const data = await formSvc.getValidasi({
      ...req.query,
      cab: cabangUser(req) || req.query.cab,
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const validasi = async (req, res) => {
  try {
    const nomor = await formSvc.validasi(
      { ...req.body, cab: cabangUser(req) || req.body?.cab },
      req.user.kode,
    );
    res.json({
      success: true,
      data: { nomor },
      message: `Berhasil divalidasi menjadi ${nomor}.`,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const simpan = async (req, res) => {
  try {
    const data = await formSvc.simpan(
      { ...req.body, cab: cabangUser(req) || req.body?.cab },
      req.user.kode,
    );
    res.json({ success: true, data, message: "Pra-LHK terkirim." });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getKiriman = async (req, res) => {
  try {
    const data = await formSvc.getKiriman({
      ...req.query,
      cab: cabangUser(req) || req.query.cab,
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getMenunggu = async (req, res) => {
  try {
    const data = await svc.getMenunggu(cabangUser(req));
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = {
  getBrowse,
  getDetail,
  getDetailByFilter,
  tolak,
  getValidasi,
  validasi,
  simpan,
  getKiriman,
  getMenunggu,
};
