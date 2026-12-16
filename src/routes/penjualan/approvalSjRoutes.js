const express = require("express");
const router = express.Router();
const ctrl = require("../../controllers/penjualan/approvalSjController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = "165";
const MENU_SCAN_MUAT = "574";

router.get("/", verifyToken, checkPermission(MENU_ID, "view"), ctrl.getBrowse);
router.get(
  "/detail",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getBrowseDetail,
);
router.get(
  "/all-not-approved",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getAllNotApproved,
);
router.get(
  "/export",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getExportData,
);
router.get(
  "/export-detail",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getExportDetail,
);
router.get(
  "/divisi",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getDivisiList,
);

router.put(
  "/approve/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  ctrl.approveSingle,
);
router.put(
  "/pending/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  ctrl.setPending,
);
router.put(
  "/batal/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  ctrl.batalSj,
);

router.get(
  "/bulk-list",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getBulkList,
);
router.post(
  "/bulk-approve",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  ctrl.approveBulk,
);

// ── Scan Muat Gudang FG (menu 574, hak menu sendiri) ─────
router.get(
  "/scan-muat",
  verifyToken,
  checkPermission(MENU_SCAN_MUAT, "view"),
  ctrl.getBrowseScanMuat,
);
router.get(
  "/scan-muat/muat",
  verifyToken,
  checkPermission(MENU_SCAN_MUAT, "view"),
  ctrl.muatScanMuat,
);
router.post(
  "/scan-muat/scan",
  verifyToken,
  checkPermission(MENU_SCAN_MUAT, "save"),
  ctrl.scanKoli,
);
router.post(
  "/scan-muat/lepas",
  verifyToken,
  checkPermission(MENU_SCAN_MUAT, "save"),
  ctrl.lepasKoli,
);
router.post(
  "/scan-muat/approve",
  verifyToken,
  checkPermission(MENU_SCAN_MUAT, "insert"),
  ctrl.approveScanMuat,
);
router.post(
  "/scan-muat/pending",
  verifyToken,
  checkPermission(MENU_SCAN_MUAT, "edit"),
  ctrl.pendingScanMuat,
);
router.post(
  "/scan-muat/revisi",
  verifyToken,
  checkPermission(MENU_SCAN_MUAT, "insert"),
  ctrl.revisiScanMuat,
);

module.exports = router;
