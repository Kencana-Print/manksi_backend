const express = require("express");
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);
const mmtController = require('../../../controllers/mmt/laporan/barangJadiController');

// Endpoint: GET /api/mmt/laporan-barang-jadi
router.get("/", mmtController.getReport);

module.exports = router;