const express = require("express");
const router = express.Router();
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");
const ctrl = require("../../controllers/garmen/praLhkSewingController");

const MENU_ID = 1330;

// Route statis WAJIB sebelum /:id
router.get(
  "/detail-by-filter",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getDetailByFilter,
);

// Input leader (mobile)
router.get(
  "/kiriman",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  ctrl.getKiriman,
);

router.post("/", verifyToken, checkPermission(MENU_ID, "insert"), ctrl.simpan);

router.get(
  "/menunggu",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getMenunggu,
);

router.get("/", verifyToken, checkPermission(MENU_ID, "view"), ctrl.getBrowse);

router.get(
  "/:id/detail",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getDetail,
);

router.post(
  "/:id/tolak",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  ctrl.tolak,
);

router.get(
  "/validasi",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getValidasi,
);

router.post(
  "/validasi",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  checkPermission(109, "insert"),
  ctrl.validasi,
);

module.exports = router;
