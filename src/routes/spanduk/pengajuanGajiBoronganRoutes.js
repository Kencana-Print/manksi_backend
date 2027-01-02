const express = require("express");
const router = express.Router();
const controller = require("../../controllers/spanduk/pengajuanGajiBoronganController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

// Menu Pengajuan Gaji Borongan (tmenu 2005). Setujui/Tolak hanya butuh hak
// lihat di sini; penyetuju ditentukan dari data HRD di service (Manager
// Produksi P02), bukan dari hak menu.
const MENU_ID = 2005;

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
  "/periode-final",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.periodeFinal,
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
  "/:id/ajukan",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.ajukan,
);
router.post(
  "/:id/tarik",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.tarik,
);
router.post(
  "/:id/setujui",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.setujui,
);
router.post(
  "/:id/tolak",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.tolak,
);
router.post(
  "/:id/kirim",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.kirim,
);
router.post(
  "/:id/batal",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.batal,
);
router.delete(
  "/:id",
  verifyToken,
  checkPermission(MENU_ID, "delete"),
  controller.remove,
);

module.exports = router;
