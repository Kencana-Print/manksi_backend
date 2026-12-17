const express = require("express");
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);
const laporanSpkController = require('../../../controllers/mmt/laporan/laporanSpkController');

router.get("/", laporanSpkController.getReport);

module.exports = router;
