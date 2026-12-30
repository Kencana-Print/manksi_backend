const svc = require("../../../services/laporan/marketing/achievementPoService");

const wrap = (fn) => async (req, res) => {
  try {
    const data = await fn(req);
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getSales = wrap((req) =>
  svc.getSalesList(req.query.tahun, req.query.bulan),
);
const getBrowse = wrap((req) => svc.getBrowse(req.query));
const tambahPo = wrap((req) => svc.tambahPo(req.body, req.user));
const ubahPo = wrap((req) => svc.ubahPo(req.params.id, req.body, req.user));
const hapusPo = wrap((req) => svc.hapusPo(req.params.id));

module.exports = { getSales, getBrowse, tambahPo, ubahPo, hapusPo };
