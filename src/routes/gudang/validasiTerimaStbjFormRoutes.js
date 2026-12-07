const express = require("express");
const router = express.Router();
const ctrl = require("../../controllers/gudang/validasiTerimaStbjFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = "573";

router.use(verifyToken);

router.get(
  "/stbj-menunggu",
  checkPermission(MENU_ID, "save"),
  ctrl.searchStbjMenunggu,
);
router.get("/muat", checkPermission(MENU_ID, "view"), ctrl.muat);
router.post(
  "/validasi-scan",
  checkPermission(MENU_ID, "save"),
  ctrl.validasiScan,
);
router.post("/simpan", checkPermission(MENU_ID, "save"), ctrl.simpan);
router.post(
  "/pcs-fisik",
  checkPermission(MENU_ID, "save"),
  ctrl.simpanPcsFisik,
);
router.post(
  "/batal-terima",
  checkPermission(MENU_ID, "edit"),
  ctrl.batalTerima,
);
router.post("/hapus", checkPermission(MENU_ID, "delete"), ctrl.hapus);

module.exports = router;
