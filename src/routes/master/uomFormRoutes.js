const express = require("express");
const router = express.Router();
const controller = require("../../controllers/master/uomFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const menuId = 1332;

// "/opsi" harus di atas "/:kode"
router.get(
  "/opsi",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getOpsi,
);
router.get(
  "/:kode",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.muat,
);
router.post(
  "/",
  verifyToken,
  checkPermission(menuId, "insert"),
  controller.create,
);
router.put(
  "/:kode",
  verifyToken,
  checkPermission(menuId, "edit"),
  controller.update,
);

module.exports = router;