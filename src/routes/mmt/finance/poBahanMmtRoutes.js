const express = require("express");
const router = express.Router();

const controller = require("../../../controllers/mmt/finance/poBahanMmtController");
const {
  verifyToken,
  checkPermission,
} = require("../../../middleware/authMiddleware");
const { batasCabangIzin } = require("../../../middleware/cabangScope");

// Menu PO Bahan (Pembelian, 52) — jalur MMT dipakai saat cabang P05.
// Data tpo_mmt_hdr tidak punya kolom cabang, jadi batasnya di tingkat user:
// non-HQ harus login di cabang P05.
const MENU_ID = 52;
const can = (aksi) => checkPermission(MENU_ID, aksi);
const hanyaP05 = batasCabangIzin((c) => c === "P05");

router.use(verifyToken);

/* Lookup dipakai menu lain (BPB MMT): cukup login */
router.get("/po/lookup", controller.lookupPO);
router.get("/po/lookup/:nomor", controller.getPODetail);

/* Menu PO Bahan (52), khusus cabang P05 */
router.get("/load-mkb/:nomor", hanyaP05, can("view"), controller.loadMkbDetail);
router.get("/print/:nomor", hanyaP05, can("view"), controller.getPoDataForPrint);
router.get(
  "/unfulfilled-mb-detail/:mbNomor",
  hanyaP05,
  can("view"),
  controller.getUnfulfilledMbDetail,
);
router.get("/detail", hanyaP05, can("view"), controller.getDetailsPO);
router.put("/:nomor/acc-manager", hanyaP05, can("edit"), controller.accManagerPO);
router.put("/:nomor/toggle-close", hanyaP05, can("edit"), controller.toggleClose);

router.get("/", hanyaP05, can("view"), controller.browsePO);
router.get("/:nomor", hanyaP05, can("view"), controller.getPOById);
router.post("/", hanyaP05, can("insert"), controller.savePO);
router.put("/:nomor", hanyaP05, can("edit"), controller.savePO);
router.delete("/:nomor", hanyaP05, can("delete"), controller.deletePO);

module.exports = router;
