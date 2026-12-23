const express = require("express");
const router = express.Router();
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");
const ctrl = require("../../controllers/garmen/poJasaFormController");
const {
  batasCabangBody,
  batasCabangNomor,
} = require("../../middleware/cabangScope");

// Batas cabang: user non-HQ hanya boleh data cabangnya sendiri.
const nomorReq = (r) =>
  r.params?.nomor || r.query?.nomor || r.body?.nomor || r.body?.Nomor;
const cabNomor = batasCabangNomor(
  "tpojasa_hdr",
  "pojh_nomor",
  "pojh_cab",
  nomorReq,
);
const cabBody = batasCabangBody((r) => r.body?.Cab);

const MENU_ID = 102;

// ── Lookup static ─────────────────────────────────────────────────────
router.get("/spk-info", verifyToken, ctrl.getSpkInfo);
router.get("/jasa", verifyToken, ctrl.getJasaList);
router.get("/planning", verifyToken, ctrl.getPlanningPpic);
router.get("/supplier", verifyToken, ctrl.getSupplierByKode);
router.get("/search-supplier", verifyToken, ctrl.searchSupplier);
router.get("/search-gudang", verifyToken, ctrl.searchGudangProduksi);
router.get("/search-bahan", verifyToken, ctrl.searchBahan);
router.get("/load-bahan", verifyToken, ctrl.loadKodeBahan);
router.get("/set-mutasi", verifyToken, ctrl.getSetFromMutasi);
router.get("/spanduk/spk", verifyToken, ctrl.getSpandukSpk);
router.get("/spanduk/tarif", verifyToken, ctrl.getSpandukTarif);

// ── Validasi ──────────────────────────────────────────────────────────
router.post("/cek-gudang", verifyToken, ctrl.cekPendingGudang);

// ── GET by nomor via query param (nomor mengandung '/') ───────────────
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
  cabNomor,
  cabBody,
  ctrl.update,
);

// ── CRUD ──────────────────────────────────────────────────────────────
router.post(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  cabBody,
  ctrl.save,
);

// ── Dynamic /:nomor — paling bawah ───────────────────────────────────
router.get(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  cabNomor,
  ctrl.getById,
);

module.exports = router;
