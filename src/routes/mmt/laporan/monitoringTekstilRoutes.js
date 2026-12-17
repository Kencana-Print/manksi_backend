const express = require('express');
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);
const tekstilController = require('../../../controllers/mmt/laporan/monitoringTekstilController');

// Endpoint: GET /api/mmt/monitoring-tekstil
// Anda bisa menyesuaikan prefix path di file utama app.js atau index.js
router.get('/', tekstilController.getMonitoringTekstil);

module.exports = router;