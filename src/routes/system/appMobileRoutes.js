const express = require("express");
const router = express.Router();
const controller = require("../../controllers/system/appMobileController");
const { verifyToken } = require("../../middleware/authMiddleware");

// Info versi tidak sensitif dan dipanggil sebelum login (sama seperti system/version).
router.get("/versi", controller.getVersi);
// APK berisi sertifikat klien mTLS: wajib token.
router.get("/unduh", verifyToken, controller.unduh);

module.exports = router;
