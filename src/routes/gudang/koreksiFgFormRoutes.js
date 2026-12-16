const express = require("express");
const router = express.Router();
const ctrl = require("../../controllers/gudang/koreksiFgFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = "575";

router.use(verifyToken);

// Lookup & muat dokumen
router.get("/spk", checkPermission(MENU_ID, "save"), ctrl.cariSpk);
router.get("/stok-spk", checkPermission(MENU_ID, "save"), ctrl.stokSpk);
router.get("/koli", checkPermission(MENU_ID, "save"), ctrl.koliTersedia);
router.get("/muat", checkPermission(MENU_ID, "view"), ctrl.muat);

// Operator: simpan DRAFT. Atasan: setujui (insert). Batal (delete).
router.post("/simpan", checkPermission(MENU_ID, "save"), ctrl.simpan);
router.post("/setujui", checkPermission(MENU_ID, "insert"), ctrl.setujui);
router.post("/batal", checkPermission(MENU_ID, "delete"), ctrl.batal);

module.exports = router;
