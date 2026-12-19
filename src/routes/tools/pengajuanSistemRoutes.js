const express = require("express");
const router = express.Router();
const controller = require("../../controllers/tools/pengajuanSistemController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = 1333;

// Route statis di atas route dinamis (/:nomor)
router.get(
  "/meta",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getMeta,
);
router.get(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getBrowseList,
);
router.get(
  "/export-detail",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getExportDetail,
);
router.get(
  "/:nomor/detail",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getDetail,
);

module.exports = router;
