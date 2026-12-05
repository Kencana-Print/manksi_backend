const express = require("express");
const router = express.Router();
const controller = require("../../controllers/master/smvController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const menuId = 1329;

router.get(
  "/",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getList,
);
router.get(
  "/jenis-order",
  verifyToken,
  checkPermission(menuId, "insert"),
  controller.getJenisOrderOptions,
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
router.delete(
  "/:kode",
  verifyToken,
  checkPermission(menuId, "delete"),
  controller.remove,
);

module.exports = router;
