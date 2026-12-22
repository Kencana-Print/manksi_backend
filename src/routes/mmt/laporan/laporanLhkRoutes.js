const express = require("express");
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);
const laporanLhkController = require('../../../controllers/mmt/laporan/laporanLhkController');
const laporanLhkBySpkController = require('../../../controllers/mmt/laporan/laporanLhkBySpkController');

// ==========================================
// RUTE LAPORAN & AGREGASI LHK (READ-ONLY)
// ==========================================

// 1. Ringkasan Statistik untuk Dashboard
// Endpoint: GET /api/lap-lhk/agregasi?startDate=2026-08-01&endDate=2026-08-31
router.get("/agregasi", laporanLhkController.getLaporanAgregasi);

// 2. Rekap Tabel LHK (Per Mesin & Harian)
// Endpoint: GET /api/lap-lhk/rekap?startDate=2026-08-01&endDate=2026-08-31
router.get("/rekap", laporanLhkController.getRekapLhk);

// 4. Export Data Detail Lengkap
// Endpoint: GET /api/lap-lhk/export?startDate=2026-08-01&endDate=2026-08-31&mesin=SB01,MMT01
router.get("/export", laporanLhkController.getAllDataForExport);

// 5. Detail Rekap Pengerjaan Per Mesin Spesifik
// Endpoint: GET /api/lap-lhk/detail-mesin?startDate=2026-08-01&endDate=2026-08-31&mesin=SB01
router.get("/detail-mesin", laporanLhkController.getDetailRekapMesin);

// 6. Lacak SPK - LHK by SPK Nomor
// Endpoint: GET /api/mmt/laporan-lhk/by-spk?spkNomor=SPK-MD-MT-000383
router.get("/by-spk", laporanLhkBySpkController.getLhkBySpk);

// 7. Lacak SPK per tahapan (cocok dengan kolom K-... di Monitoring LMKP)
// Endpoint: GET /api/mmt/laporan-lhk/lacak-spk?spkNomor=...&jenis=0
router.get("/lacak-spk", laporanLhkBySpkController.getLacakSpk);
router.get("/lacak-cetak-mesin", laporanLhkBySpkController.getLacakCetakMesin);

module.exports = router;
