const express = require("express");
const router = express.Router();
const controller = require("../../../controllers/spanduk/lhk/lhkCetakController");
const {
  verifyToken,
  checkPermission,
} = require("../../../middleware/authMiddleware");

router.get("/", verifyToken, checkPermission(4, "view"), controller.getBrowse);
router.get(
  "/detail",
  verifyToken,
  checkPermission(4, "view"),
  controller.getDetail,
);
router.get(
  "/kain",
  verifyToken,
  checkPermission(4, "view"),
  controller.getKain,
);
router.get(
  "/maklon",
  verifyToken,
  checkPermission(4, "view"),
  controller.getMaklon,
);
router.put(
  "/:nomor/approve",
  verifyToken,
  checkPermission(4, "view"),
  controller.approve,
);
router.delete(
  "/:nomor",
  verifyToken,
  checkPermission(4, "delete"),
  controller.remove,
);

module.exports = router;
