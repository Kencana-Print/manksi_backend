const express = require("express");
const router = express.Router();
const controller = require("../../controllers/master/kapasitasMingguanController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const menuId = 1331;

router.get(
  "/",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getList,
);
router.get(
  "/default",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getDefault,
);
router.get(
  "/options",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getOptions,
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
router.delete(
  "/:id",
  verifyToken,
  checkPermission(menuId, "delete"),
  controller.remove,
);

module.exports = router;
