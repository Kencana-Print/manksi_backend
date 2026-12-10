const svc = require("../../../services/laporan/pembelian/poOutstandingService");

const getPoOutstanding = async (req, res) => {
  try {
    const { startDate, endDate, jenis, supKode, search } = req.query;
    const data = await svc.getPoOutstanding(
      { startDate, endDate, jenis, supKode, search },
      req.user,
    );
    res.json({ success: true, data });
  } catch (err) {
    res
      .status(err.status || 500)
      .json({ success: false, message: err.message });
  }
};

const getPoOutstandingDetail = async (req, res) => {
  try {
    const { tipe, nomor } = req.query;
    const data = await svc.getPoOutstandingDetail(tipe, nomor, req.user);
    res.json({ success: true, data });
  } catch (err) {
    res
      .status(err.status || 500)
      .json({ success: false, message: err.message });
  }
};

module.exports = { getPoOutstanding, getPoOutstandingDetail };
