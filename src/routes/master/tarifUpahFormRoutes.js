const express = require("express");
const router = express.Router();
const controller = require("../../controllers/master/tarifUpahFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const menuId = 2002;

// "/terbaru" harus di atas "/:id"
router.get(
  "/terbaru",
  verifyToken,
  checkPermission(menuId, "insert"),
  controller.muatTerbaru,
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
