const service = require("../../services/gudang/validasiTerimaStbjFormService");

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

const searchStbjMenunggu = bungkus((req) =>
  service.searchStbjMenunggu({
    q: req.query.q,
    page: req.query.page,
    limit: req.query.limit,
  }),
);
const muat = bungkus((req) =>
  service.muat({
    ktrNomor: req.query.ktrNomor,
    stbjNomor: req.query.stbjNomor,
  }),
);
const validasiScan = bungkus((req) =>
  service.validasiScan(req.body, userDari(req), perangkatDari(req)),
);
const simpan = bungkus((req) =>
  service.simpan(req.body, userDari(req), perangkatDari(req)),
);
const simpanPcsFisik = bungkus((req) =>
  service.simpanPcsFisik(req.body, userDari(req), perangkatDari(req)),
);
const batalTerima = bungkus((req) =>
  service.batalTerima(req.body, userDari(req), perangkatDari(req)),
);
const hapus = bungkus((req) =>
  service.hapus(req.body, userDari(req), perangkatDari(req)),
);

module.exports = {
  searchStbjMenunggu,
  muat,
  validasiScan,
  simpan,
  simpanPcsFisik,
  batalTerima,
  hapus,
};
