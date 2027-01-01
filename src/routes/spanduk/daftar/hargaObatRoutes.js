const express = require("express");
const router = express.Router();
const controller = require("../../../controllers/spanduk/daftar/hargaObatController");
const {
  verifyToken,
  checkPermission,
} = require("../../../middleware/authMiddleware");

// Tidak ada menu id khusus: cek akses ke menu induk Spanduk
const menuId = 4;

router.get(
  "/",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getBrowseHargaObat,
);
router.get(
  "/:periode",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getHargaObatByPeriode,
);
router.post(
  "/",
  verifyToken,
  checkPermission(menuId, "insert"),
  controller.createHargaObat,
);
router.put(
  "/:periode",
  verifyToken,
  checkPermission(menuId, "edit"),
  controller.updateHargaObat,
);
router.delete(
  "/:periode",
  verifyToken,
  checkPermission(menuId, "delete"),
  controller.deleteHargaObat,
);

module.exports = router;
