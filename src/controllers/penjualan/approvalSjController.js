const svc = require("../../services/penjualan/approvalSjService");

const getBrowse = async (req, res) => {
  try {
    const { tglAwal, tglAkhir, cabang = "", gudang = "" } = req.query;
    const canLihatCus = Number(req.user?.flags?.lihatCus) === 1;
    const data = await svc.getBrowse(
      tglAwal,
      tglAkhir,
      cabang,
      canLihatCus,
      gudang,
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getBrowseDetail = async (req, res) => {
  try {
    const {
      tglAwal,
      tglAkhir,
      cabang = "",
      nomor = "",
      gudang = "",
    } = req.query;
    const data = await svc.getBrowseDetail(
      tglAwal,
      tglAkhir,
      cabang,
      nomor,
      gudang,
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getAllNotApproved = async (req, res) => {
  try {
    const { gudang = "" } = req.query;
    const canLihatCus = Number(req.user?.flags?.lihatCus) === 1;
    const data = await svc.getAllNotApproved(canLihatCus, gudang);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const approveSingle = async (req, res) => {
  try {
    const { nomor } = req.params;
    const result = await svc.approveSingle(nomor);
    res.json({ success: true, data: result, message: "Sukses." });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const setPending = async (req, res) => {
  try {
    const { nomor } = req.params;
    const result = await svc.setPending(nomor);
    res.json({ success: true, data: result, message: "Sukses." });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const batalSj = async (req, res) => {
  try {
    const { nomor } = req.params;
    const result = await svc.batalSj(nomor, req.user?.kode);
    res.json({ success: true, data: result, message: "Sukses." });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getBulkList = async (req, res) => {
  try {
    const { divisi = "", cabang = "", gudang = "" } = req.query;
    const canLihatCus = Number(req.user?.flags?.lihatCus) === 1;
    const data = await svc.getBulkList(divisi, cabang, canLihatCus, gudang);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const approveBulk = async (req, res) => {
  try {
    const { nomorList } = req.body;
    const result = await svc.approveBulk(nomorList);
    res.json({ success: true, data: result, message: "Selesai." });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getExportData = async (req, res) => {
  try {
    const { tglAwal, tglAkhir, cabang = "", gudang = "" } = req.query;
    const canLihatCus = Number(req.user?.flags?.lihatCus) === 1;
    const data = await svc.getExportData(
      tglAwal,
      tglAkhir,
      cabang,
      canLihatCus,
      gudang,
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getExportDetail = async (req, res) => {
  try {
    const { tglAwal, tglAkhir, cabang = "", gudang = "" } = req.query;
    const canLihatCus = Number(req.user?.flags?.lihatCus) === 1;
    const data = await svc.getExportDetail(
      tglAwal,
      tglAkhir,
      cabang,
      canLihatCus,
      gudang,
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getDivisiList = async (req, res) => {
  try {
    const data = await svc.getDivisiList();
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ── Scan Muat Gudang FG (menu 574) ───────────────────────
const userDari = (req) => ({
  kode: req.user?.kode || req.user?.user_kode || "",
});
const perangkatDari = (req) =>
  String(req.headers["x-forwarded-for"] || req.ip || "")
    .split(",")[0]
    .trim()
    .slice(0, 100);

const bungkus = (fn) => async (req, res) => {
  try {
    const data = await fn(req);
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getBrowseScanMuat = bungkus((req) =>
  svc.getBrowseScanMuat(req.query.tglAwal, req.query.tglAkhir),
);
const muatScanMuat = bungkus((req) => svc.muatScanMuat(req.query.nomor));
const scanKoli = bungkus((req) =>
  svc.scanKoli(req.body, userDari(req), perangkatDari(req)),
);
const lepasKoli = bungkus((req) =>
  svc.lepasKoli(req.body, userDari(req), perangkatDari(req)),
);
const approveScanMuat = bungkus((req) =>
  svc.approveScanMuat(req.body?.nomor, userDari(req), perangkatDari(req)),
);
const pendingScanMuat = bungkus((req) =>
  svc.pendingScanMuat(req.body?.nomor, userDari(req), perangkatDari(req)),
);
const revisiScanMuat = bungkus((req) =>
  svc.revisiScanMuat(req.body, userDari(req), perangkatDari(req)),
);

module.exports = {
  getBrowse,
  getBrowseDetail,
  getAllNotApproved,
  approveSingle,
  setPending,
  batalSj,
  getBulkList,
  approveBulk,
  getExportData,
  getExportDetail,
  getDivisiList,
  getBrowseScanMuat,
  muatScanMuat,
  scanKoli,
  lepasKoli,
  approveScanMuat,
  pendingScanMuat,
  revisiScanMuat,
};
