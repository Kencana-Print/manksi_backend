const express = require("express");
const router = express.Router();
const controller = require("../../controllers/master/uomController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const menuId = 1332;

router.get(
  "/",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getList,
);
router.delete(
  "/:kode",
  verifyToken,
  checkPermission(menuId, "delete"),
  controller.remove,
);

module.exports = router;
