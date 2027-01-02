const express = require("express");
const router = express.Router();
const {
  verifyToken,
  checkPermission,
} = require("../../../middleware/authMiddleware");
const controller = require("../../../controllers/laporan/spanduk/laporanQcController");

const MENU_ID = 2009;

router.get(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getLaporan,
);

module.exports = router;
