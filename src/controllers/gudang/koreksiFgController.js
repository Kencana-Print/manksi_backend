// controllers/gudang/koreksiFgController.js
const svc = require("../../services/gudang/koreksiFgService");

const getBrowse = async (req, res) => {
  try {
    const { tglAwal, tglAkhir } = req.query;
    const jenis = String(req.query.jenis || "SEMUA").toUpperCase();
    const status = String(req.query.status || "SEMUA").toUpperCase();

    if (!tglAwal || !tglAkhir) {
      return res
        .status(400)
        .json({ message: "Periode (tglAwal, tglAkhir) wajib diisi." });
    }
    if (!svc.JENIS_FILTER.includes(jenis)) {
      return res.status(400).json({ message: "Filter jenis tidak valid." });
    }
    if (!svc.STATUS_FILTER.includes(status)) {
      return res.status(400).json({ message: "Filter status tidak valid." });
    }

    const data = await svc.getBrowse(tglAwal, tglAkhir, jenis, status);
    res.json({ success: true, data });
  } catch (err) {
    console.error("koreksiFg getBrowse:", err);
    res.status(500).json({ message: "Gagal memuat data." });
  }
};

const getDetail = async (req, res) => {
  try {
    const data = await svc.getDetail(req.params.nomor);
    res.json({ success: true, data });
  } catch (err) {
    console.error("koreksiFg getDetail:", err);
    res.status(500).json({ message: "Gagal memuat detail." });
  }
};

module.exports = { getBrowse, getDetail };
