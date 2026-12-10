const express = require("express");
const router = express.Router();
const controller = require("../../controllers/system/appMobileController");

// Keduanya di balik mTLS (nginx menolak request tanpa sertifikat klien),
// jadi tanpa token: update wajib harus bisa diunduh sebelum login.
router.get("/versi", controller.getVersi);
router.get("/unduh", controller.unduh);

module.exports = router;
