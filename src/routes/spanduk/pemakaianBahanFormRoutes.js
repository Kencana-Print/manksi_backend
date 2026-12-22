const express = require("express");
const router = express.Router();
const controller = require("../../controllers/spanduk/pemakaianBahanFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = 2001;

// Route statis dulu, baru dinamis
router.get(
  "/lhk",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getLhk,
);
router.get(
  "/lookups/lhk",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getLookupLhk,
);
router.post(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  controller.create,
);
router.post(
  "/:nomor/retur",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.createRetur,
);
router.get(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getById,
);
router.put(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.update,
);
router.delete(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "delete"),
  controller.remove,
);

module.exports = router;
