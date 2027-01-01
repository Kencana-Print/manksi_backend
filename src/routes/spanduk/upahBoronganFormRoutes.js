const express = require("express");
const router = express.Router();
const controller = require("../../controllers/spanduk/upahBoronganFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = 2003;

router.post(
  "/pratinjau",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  controller.pratinjau,
);
router.post(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  controller.create,
);
router.get(
  "/:id",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getById,
);
router.put(
  "/:id",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.update,
);
router.post(
  "/:id/hitung",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.hitungUlang,
);
router.post(
  "/:id/status",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.ubahStatus,
);
router.put(
  "/:id/potongan",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.simpanPotongan,
);
router.post(
  "/:id/salin-potongan",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.salinPotongan,
);

module.exports = router;
