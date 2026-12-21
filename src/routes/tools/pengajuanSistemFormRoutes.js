const express = require("express");
const router = express.Router();
const multer = require("multer");
const controller = require("../../controllers/tools/pengajuanSistemFormController");
const upload = require("../../middleware/uploadMiddleware");
const {
  verifyToken,
  checkPermission,
} = require("../../middleware/authMiddleware");

const MENU_ID = 1333;

const handleUploadLampiran = (req, res, next) => {
  upload.proof.array("files", 5)(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === "LIMIT_UNEXPECTED_FILE" || err.code === "LIMIT_FILE_COUNT"
          ? "Maksimal 5 gambar per sekali unggah."
          : err.code === "LIMIT_FILE_SIZE"
            ? "Ukuran file melebihi batas upload."
            : err.message;
      return res.status(400).json({ message: msg });
    }
    return res
      .status(400)
      .json({ message: err.message || "Gagal memproses upload." });
  });
};

// Route statis di atas route dinamis (/:nomor)
router.get(
  "/menus",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.searchMenus,
);
router.get(
  "/pic-edp",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getPicEdpList,
);

// CRUD Draft
router.post(
  "/",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  controller.createDraft,
);
router.get(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "view"),
  controller.getFormData,
);
router.put(
  "/:nomor",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.updateDraft,
);

// Transisi status & duplikasi
router.post(
  "/:nomor/submit",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.submitDraft,
);
router.post(
  "/:nomor/audit",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.auditDecisions,
);
router.post(
  "/:nomor/items/:dtlId/batal",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.cancelItem,
);
router.post(
  "/:nomor/items/:dtlId/edp",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.updateEdp,
);
router.post(
  "/:nomor/duplikasi",
  verifyToken,
  checkPermission(MENU_ID, "insert"),
  controller.duplicateToDraft,
);

// Lampiran gambar (field FormData: "files", tipe: "PENGAJU" | "BUKTI_EDP")
router.post(
  "/:nomor/items/:dtlId/lampiran",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  handleUploadLampiran,
  controller.uploadLampiran,
);
router.delete(
  "/:nomor/lampiran/:lampiranId",
  verifyToken,
  checkPermission(MENU_ID, "edit"),
  controller.deleteLampiran,
);

module.exports = router;
