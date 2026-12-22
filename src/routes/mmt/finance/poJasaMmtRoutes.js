// backend/src/routes/mmt/finance/poJasaMmtRoutes.js
const express = require("express");
const router = express.Router();
const {
  verifyToken,
  checkPermission,
} = require("../../../middleware/authMiddleware");
const {
  batasCabangBody,
  batasCabangNomor,
  cabScopeMmt,
} = require("../../../middleware/cabangScope");
const poCtrl = require("../../../controllers/mmt/finance/poJasaMmtController");

// Batas cabang: user non-HQ hanya boleh data cabangnya sendiri (daftar & hapus
// sudah dibatasi di controller/service).
const cabNomor = (ambil) =>
  batasCabangNomor("tpojasa_mmt_hdr", "poe_nomor", "poe_cab", ambil, cabScopeMmt);
const nomorParam = cabNomor((r) => r.params?.nomor);
// Simpan: cabang PO (mengikuti SPK) dan, bila ubah, cabang dokumen lama.
const cabSimpan = [
  batasCabangBody((r) => r.body?.poe_cab, cabScopeMmt),
  cabNomor((r) => r.body?.poe_nomor),
];

// Menu PO Jasa (Lintas Divisi), dipakai juga untuk jalur MMT (cabang P05).
const MENU_ID = 102;
const can = (aksi) => checkPermission(MENU_ID, aksi);
// Simpan baru = insert, simpan ulang = edit
const canSave = (req, res, next) =>
  checkPermission(MENU_ID, req.body?.isEditMode ? "edit" : "insert")(req, res, next);

router.use(verifyToken);

// === Dipakai menu lain (BPB MMT): cukup login ===
router.get("/lookup-bpb", poCtrl.getLookupBpb);
router.get("/gudang-asal", poCtrl.getGudangAsal);
router.get("/date-close", poCtrl.getDateClose);
router.get("/date-close/:modul", poCtrl.getDateClose);
router.get("/detail/:nomor", poCtrl.getDetailForBpb);
router.get("/sudah-terima/:nomor", poCtrl.getSudahTerima);

// === Menu PO Jasa (102) ===
router.get("/", can("view"), poCtrl.browse);
router.post("/save", canSave, ...cabSimpan, poCtrl.save);
router.post("/submit-pin", can("edit"), cabNomor((r) => r.body?.pin_nomor), poCtrl.submitPin);
router.post("/pengajuan-hapus", can("delete"), cabNomor((r) => r.body?.nomor), poCtrl.pengajuanHapus);
router.get("/mitra", can("view"), poCtrl.searchMitra);
router.get("/export-detail", can("view"), poCtrl.exportDetail);
router.get("/print/:nomor", can("view"), nomorParam, poCtrl.printData);
router.get("/check-pin/:nomor", can("view"), nomorParam, poCtrl.checkPin);
router.get("/sync-spk/:nomor", can("view"), poCtrl.syncSpk);

// === DINAMIS — harus paling bawah ===
router.get("/:nomor", can("view"), nomorParam, poCtrl.getById);
router.delete("/:nomor", can("delete"), nomorParam, poCtrl.remove);

module.exports = router;
