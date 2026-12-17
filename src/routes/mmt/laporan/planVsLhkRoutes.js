// backend/src/routes/lapPlanVsLhk.routes.js

const express = require('express');
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);
const laporanController = require('../../../controllers/mmt/laporan/planVsLhkController');

// Menambahkan endpoint laporan baru
router.get('/', laporanController.getPlanVsLhk);

module.exports = router;