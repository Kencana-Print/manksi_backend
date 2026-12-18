// routes/ppic/penjadwalanPpicFormRoutes.js
const express = require("express");
const router = express.Router();
const controller = require("../../controllers/ppic/penjadwalanPpicFormController");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const menuId = 176;

router.get("/cabang", verifyToken, controller.getCabang);
router.get("/divisi", verifyToken, controller.getDivisi);
router.get(
  "/kandidat-pra-order",
  verifyToken,
  controller.searchPraOrderKandidat,
);
router.get("/kandidat-map", verifyToken, controller.searchMapKandidat);
router.get("/kandidat-so", verifyToken, controller.searchSoKandidat);
router.get("/so-info/:soNomor", verifyToken, controller.getSoInfo);
router.get("/map-info/:mapNomor", verifyToken, controller.getMapInfo);
router.get(
  "/pra-order-info/:proNomor",
  verifyToken,
  controller.getPraOrderInfo,
);
router.get("/kapasitas-tanggal", verifyToken, controller.cekKapasitasTanggal);
router.get("/mh-info/:mhNomor", verifyToken, controller.getMhInfo);
router.get(
  "/penawaran-detail/:penNomor",
  verifyToken,
  controller.getPenawaranDetailList,
);
router.get(
  "/penawaran-item/:penNomor/:pendId",
  verifyToken,
  controller.getPenawaranItemInfo,
);
router.get(
  "/:nomor",
  verifyToken,
  checkPermission(menuId, "view"),
  controller.getFormDetail,
);
router.post(
  "/save",
  verifyToken,
  checkPermission(menuId, "edit"),
  controller.save,
);
router.post("/create", verifyToken, controller.createHeader);
router.patch("/:nomor/header", verifyToken, controller.updateHeaderField);
router.post("/row", verifyToken, controller.addDetailRow);
router.patch("/row/:pjwdId", verifyToken, controller.updateDetailField);
router.delete("/row/:pjwdId", verifyToken, controller.deleteDetailRow);
router.get(
  "/row/:pjwdId/check-target",
  verifyToken,
  controller.checkTargetPeriod,
);
router.post("/row/:pjwdId/move", verifyToken, controller.moveDetailRow);
router.put("/row/:pjwdId/kesepakatan", verifyToken, controller.saveKesepakatan);
router.post("/kaosan/planning", verifyToken, controller.setPlanningKaosan);
router.post("/kaosan/reschedule", verifyToken, controller.setRescheduleKaosan);
router.get("/kaosan/riwayat/:nomor", verifyToken, controller.getRiwayatKaosan);
router.post(
  "/kaosan/konseling/catatan",
  verifyToken,
  controller.tambahCatatanKonselingKaosan,
);
router.get(
  "/kaosan/konseling/catatan/:nomor",
  verifyToken,
  controller.getCatatanKonselingKaosan,
);
router.post(
  "/kaosan/close-spk-lama",
  verifyToken,
  checkPermission(menuId, "edit"),
  controller.closeSpkLamaKaosan,
);

module.exports = router;
