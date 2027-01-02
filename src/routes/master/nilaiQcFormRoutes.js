const express = require("express");
const router = express.Router();
const controller = require("../../controllers/master/nilaiQcFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const menuId = 2007;

// "/baru" harus di atas "/:id"
router.get(
  "/baru",
  verifyToken,
  checkPermission(menuId, "insert"),
  controller.muatBaru,
);
router.get(
  "/:id",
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
  "/:id",
  verifyToken,
  checkPermission(menuId, "edit"),
  controller.update,
);

module.exports = router;