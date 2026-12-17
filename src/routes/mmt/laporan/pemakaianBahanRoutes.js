
const express = require('express');
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);
const reportController = require('../../../controllers/mmt/laporan/pemakaianBahanController');

// GET /api/reports/production-waste
router.get('/', reportController.getProductionWaste);

module.exports = router;