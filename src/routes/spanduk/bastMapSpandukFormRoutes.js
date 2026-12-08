const express = require("express");
const router = express.Router();
const controller = require("../../controllers/spanduk/bastMapSpandukFormController");
const upload = require("../../middleware/uploadMiddleware");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

// Error multer (ukuran, jumlah, tipe) terjadi sebelum controller; ubah jadi JSON 400
const unggahProof = (req, res, next) => {
  upload.proof.array("files", 10)(req, res, (err) => {
    if (!err) return next();
    let pesan = err.message;
    if (err.code === "LIMIT_FILE_SIZE") {
      pesan = "Ukuran file maksimal 10 MB per gambar.";
    } else if (
      err.code === "LIMIT_FILE_COUNT" ||
      err.code === "LIMIT_UNEXPECTED_FILE"
    ) {
      pesan = "Maksimal 10 gambar per upload.";
    }
    return res.status(400).json({ message: pesan });
  });
};

// Statis dulu, dinamis (/:nomor) terakhir
router.get(
  "/lookups/map",
  verifyToken,
  checkPermission([4, 117], "view"),
  controller.lookupMap,
);
router.get(
  "/lookups/bahan",
  verifyToken,
  checkPermission([4, 117], "view"),
  controller.lookupBahan,
);
router.get(
  "/print/:nomor",
  verifyToken,
  checkPermission([4, 117], "view"),
  controller.getPrint,
);

// Gambar proof
router.delete(
  "/proof/:id",
  verifyToken,
  checkPermission([4, 117], "edit"),
  controller.deleteProof,
);
router.get(
  "/:nomor/proof",
  verifyToken,
  checkPermission([4, 117], "view"),
  controller.getProof,
);
router.post(
  "/:nomor/proof",
  verifyToken,
  checkPermission([4, 117], "insert"),
  unggahProof,
  controller.addProof,
);

router.post("/", verifyToken, checkPermission([4, 117], "insert"), controller.create);
router.put(
  "/:nomor/keputusan",
  verifyToken,
  checkPermission([4, 117], "edit"),
  controller.setKeputusan,
);
router.get(
  "/:nomor",
  verifyToken,
  checkPermission([4, 117], "view"),
  controller.getById,
);
router.put(
  "/:nomor",
  verifyToken,
  checkPermission([4, 117], "edit"),
  controller.update,
);

module.exports = router;
