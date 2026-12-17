// backend/routes/lapLsBahanPenolong.routes.js
const express = require('express');
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);
const controller = require('../../../controllers/mmt/laporan/lsBahanPenolongController');

// GET /api/reports/ls-bahan-penolong
router.get('/', controller.getReport);

module.exports = router;