const express = require("express");
const router = express.Router();
const { verifyToken } = require('../../../middleware/authMiddleware');

router.use(verifyToken);

const monitoringPaperprintController = require('../../../controllers/mmt/laporan/monitoringPaperprintController');

router.get(
  "/monitoring",
  monitoringPaperprintController.lapMonCetakPaperprint,
);

module.exports = router;
