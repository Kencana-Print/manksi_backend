const express = require("express");
const router = express.Router();
const controller = require("../../controllers/master/tarifUpahController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const menuId = 2002;

router.get(
  "/",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getList,
);
router.delete(
  "/:id",
  verifyToken,
  checkPermission(menuId, "delete"),
  controller.remove,
);

module.exports = router;
