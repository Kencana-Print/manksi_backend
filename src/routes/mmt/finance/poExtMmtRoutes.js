const { verifyToken } = require("../../../middleware/authMiddleware");
// Di dalam poExtMmt.routes.js

const express = require("express");
const router = express.Router();
router.use(verifyToken);
const poCtrl = require("../../../controllers/mmt/finance/poExtMmtController");
const {
  batasCabangBody,
  batasCabangNomor,
} = require("../../../middleware/cabangScope");

const cabNomor = (ambil) =>
  batasCabangNomor("tpoexternal_hdr", "poe_nomor", "poe_cab", ambil);
const nomorParam = cabNomor((r) => r.params?.nomor);

// === 1. TARUH ENDPOINT STATIS / SPESIFIK DI ATAS ===
router.get("/", poCtrl.browse);
router.post(
  "/save",
  batasCabangBody((r) => r.body?.poe_cab),
  cabNomor((r) => r.body?.poe_nomor),
  poCtrl.save,
);
router.post("/submit-pin", cabNomor((r) => r.body?.pin_nomor), poCtrl.submitPin);
router.get("/lookup-bpb", poCtrl.getLookupBpb);
router.get("/lookup-mppb", poCtrl.getLookupMppb);
router.get("/date-close", poCtrl.getDateClose);
router.get("/date-close/:modul", poCtrl.getDateClose);

// Endpoint Print yang baru ditambahkan (HARUS DI ATAS /:nomor)
router.get("/print/:nomor", nomorParam, poCtrl.printData);

router.get("/detail/:nomor", poCtrl.getDetailForBpb);
router.get("/sudah-terima/:nomor", poCtrl.getSudahTerima);
router.get("/check-pin/:nomor", poCtrl.checkPin);

// === 2. TARUH ENDPOINT DINAMIS UMUM (/:nomor) DI PALING BAWAH ===
router.get("/:nomor", nomorParam, poCtrl.getById);
router.delete("/:nomor", nomorParam, poCtrl.remove);

module.exports = router;
