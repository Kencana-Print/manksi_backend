const express = require("express");
const router = express.Router();
const controller = require("../../controllers/garmen/cetakBarcodeBahanFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = 134;

router.get(
  "/default",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getDefaultForm,
);
router.get(
  "/lookup-pembuatan",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.lookupPembuatan,
);
router.get(
  "/sumber/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getSumberPembuatan,
);
router.get(
  "/barcode-bahan/:kode",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.lookupBarcodeBahan,
);
router.get(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getFormData,
);
router.post(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  controller.create,
);
router.put(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.update,
);

module.exports = router;
