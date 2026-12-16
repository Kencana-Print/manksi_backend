const service = require("../../services/gudang/koreksiFgFormService");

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

const cariSpk = bungkus((req) =>
  service.cariSpk({
    q: req.query.q,
    page: req.query.page,
    limit: req.query.limit,
  }),
);
const stokSpk = bungkus((req) => service.stokSpk(req.query.spk));
const koliTersedia = bungkus((req) =>
  service.koliTersedia({
    spk: req.query.spk,
    q: req.query.q,
    kfgNomor: req.query.kfgNomor,
  }),
);
const muat = bungkus((req) => service.muat({ nomor: req.query.nomor }));
const simpan = bungkus((req) =>
  service.simpan(req.body, userDari(req), perangkatDari(req)),
);
const setujui = bungkus((req) =>
  service.setujui(req.body, userDari(req), perangkatDari(req)),
);
const batal = bungkus((req) =>
  service.batal(req.body, userDari(req), perangkatDari(req)),
);

module.exports = {
  cariSpk,
  stokSpk,
  koliTersedia,
  muat,
  simpan,
  setujui,
  batal,
};
