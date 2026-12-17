const express = require("express");
const router = express.Router();
const controller = require("../../controllers/dashboard/dashboardDireksiController");
const { verifyToken, checkBagian } = require("../../middleware/authMiddleware");

// Dashboard Direksi: hanya bagian DIREKSI, EDP, AUDIT (ADMIN lolos lewat checkBagian).
const aksesDireksi = checkBagian("DIREKSI", "EDP", "AUDIT");

router.get("/ringkasan", verifyToken, aksesDireksi, controller.getRingkasan);
router.get("/daftar/:kode", verifyToken, aksesDireksi, controller.getDaftar);

module.exports = router;
