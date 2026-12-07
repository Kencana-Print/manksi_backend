const express = require("express");
const router = express.Router();
const ctrl = require("../../controllers/piutang/bbkFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = "955";

router.get(
  "/account-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getAccountOptions,
);
router.get(
  "/account-all",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getAccountAll,
);
router.get(
  "/keterangan-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getKeteranganOptions,
);
router.get(
  "/cost-center",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getCostCenterOptions,
);
router.get(
  "/dc-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getDcOptions,
);
router.get(
  "/supplier-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getSupplierOptions,
);
router.get(
  "/detail",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getDetailForm,
);
router.get(
  "/print",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getPrintData,
);
router.get(
  "/minta-beli-outstanding",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getOutstandingMintaBeli,
);
router.get(
  "/minta-beli-outstanding-detail",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getOutstandingMintaBeliDetail,
);
router.get(
  "/rekap-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getRekapOptions,
);
router.get(
  "/rekap-rows",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getRekapRows,
);
router.get(
  "/klaim-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getKlaimOptions,
);
router.get(
  "/voucher-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getVoucherOptions,
);
router.get(
  "/pengajuan-dana-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getPengajuanDanaOptions,
);
router.get(
  "/insentif-options",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  ctrl.getInsentifOptions,
);

router.post("/", verifyToken, checkPermission(MENU_ID, "insert"), ctrl.save);
router.put("/", verifyToken, checkPermission(MENU_ID, "edit"), ctrl.update);

module.exports = router;
