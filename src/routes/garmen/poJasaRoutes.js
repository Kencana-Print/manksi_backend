const express = require("express");
const router = express.Router();
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");
const ctrl = require("../../controllers/garmen/poJasaController");
const {
  batasCabangQuery,
  batasCabangBody,
  batasCabangNomor,
} = require("../../middleware/cabangScope");

// Batas cabang: user non-HQ hanya boleh data cabangnya sendiri.
const nomorReq = (r) =>
  r.params?.nomor || r.query?.nomor || r.body?.nomor || r.body?.Nomor;
const cabNomor = batasCabangNomor("tpojasa_hdr", "pojh_nomor", "pojh_cab", nomorReq);
const cabBody = batasCabangBody((r) => r.body?.Cab);

const MENU_ID = 102;

// ── LOOKUP (static, no menu permission needed) ────────────────────────
router.get("/lookup/jasa", verifyToken, ctrl.getJasaList);
router.get("/lookup/gudang", verifyToken, ctrl.getGudangList);

// ── EXPORT ────────────────────────────────────────────────────────────
router.get(
  "/export",
  verifyToken,
  checkPermission(MENU_ID, "view"), batasCabangQuery,
  ctrl.exportData,
);
router.get(
  "/export-detail",
  verifyToken,
  checkPermission(MENU_ID, "view"), batasCabangQuery,
  ctrl.exportDetail,
);

// ── CETAK ─────────────────────────────────────────────────────────────
router.get(
  "/cetak/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"), cabNomor,
  ctrl.getDataCetak,
);
router.get(
  "/cetak-sj/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"), cabNomor,
  ctrl.getDataCetakSJ,
);

// ── DETAIL ALL (per periode) ──────────────────────────────────────────
router.get(
  "/detail-all",
  verifyToken,
  checkPermission(MENU_ID, "view"), batasCabangQuery,
  ctrl.getBrowseDetail,
);

// ── PENGAJUAN PIN5 ────────────────────────────────────────────────────
router.post(
  "/pengajuan-ubah",
  verifyToken,
  checkPermission(MENU_ID, "edit"), cabNomor,
  ctrl.pengajuanUbah,
);
router.post(
  "/pengajuan-hapus",
  verifyToken,
  checkPermission(MENU_ID, "delete"), cabNomor,
  ctrl.pengajuanHapus,
);

// ── GET BY NOMOR via query param (edit mode, nomor mengandung '/') ────
router.get(
  "/by-nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  cabNomor,
  ctrl.getById,
);
router.put(
  "/by-nomor",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  cabBody,
  cabNomor,
  ctrl.update,
);

// ── BROWSE ────────────────────────────────────────────────────────────
router.get(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  batasCabangQuery,
  ctrl.getBrowse,
);
router.post(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  cabBody,
  ctrl.save,
);

router.post(
  "/approve",
  verifyToken,
  checkPermission(MENU_ID, "edit"), cabNomor,
  ctrl.approveData,
);

// ── DYNAMIC /:nomor — HARUS PALING BAWAH ─────────────────────────────
router.get(
  "/:nomor/detail",
  verifyToken,
  checkPermission(MENU_ID, "view"), cabNomor,
  ctrl.getDetailByNomor,
);
router.get(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  cabNomor,
  ctrl.getById,
);
router.delete(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "delete"),
  cabNomor,
  ctrl.deleteData,
);

module.exports = router;
