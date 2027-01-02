const express = require("express");
const router = express.Router();
const controller = require("../../controllers/spanduk/insentifSpvController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

// Menu Insentif SPV (diinput user ke tmenu; sesuaikan bila nomornya lain)
const MENU_ID = 2004;

// Route statis dulu, baru dinamis
router.get(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getBrowse,
);
router.get(
  "/detail",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getBrowseDetail,
);
router.get(
  "/spv",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.daftarSpv,
);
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
router.delete(
  "/:id",
  verifyToken,
  checkPermission(MENU_ID, "delete"),
  controller.remove,
);

module.exports = router;
