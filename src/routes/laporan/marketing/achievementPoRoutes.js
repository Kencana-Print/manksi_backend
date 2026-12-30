const express = require("express");
const router = express.Router();
const ctrl = require("../../../controllers/laporan/marketing/achievementPoController");
const {
  verifyToken,
  checkPermission,
} = require("../../../middleware/authMiddleware");

const MENU_ID = 977;

router.get(
  "/sales",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getSales,
);
router.get("/", verifyToken, checkPermission(MENU_ID, "view"), ctrl.getBrowse);
router.post(
  "/po",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  ctrl.tambahPo,
);
router.put(
  "/po/:id",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  ctrl.ubahPo,
);
router.delete(
  "/po/:id",
  verifyToken,
  checkPermission(MENU_ID, "delete"),
  ctrl.hapusPo,
);

module.exports = router;
