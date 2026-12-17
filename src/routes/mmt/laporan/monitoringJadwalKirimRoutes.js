const express = require('express');
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);
const jadwalKirimController = require('../../../controllers/mmt/laporan/monitoringJadwalKirimController');

// Endpoint Laporan: GET /api/jadwal-kirim/laporan?startDate=2026-01-01&endDate=2026-01-31
router.get('/laporan', jadwalKirimController.getLaporanJadwalKirim);


module.exports = router;