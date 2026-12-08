const {
  verifyToken,
  checkPermission,
} = require("../../../../middleware/authMiddleware");
const express = require("express");
const router = express.Router();
router.use(verifyToken);
// 117 = Cetak BAST-MAP lintas divisi, 5521 = BAST-MAP MMT
const boleh = (aksi) => checkPermission([117, 5521], aksi);
const bastMapController = require("../../../../controllers/mmt/transaksi-khusus/map/bastMapController");

// Sesuaikan middleware auth Anda jika ada (misal: verifyToken, checkPermission, dll)
// const { verifyToken } = require("../middlewares/auth.middleware");

// Route untuk mengambil list browse (GET /api/bast-map)
router.get("/", boleh("view"), bastMapController.getBrowseList);

// Route untuk export detail (GET /api/bast-map/export-detail)
// *Catatan: Letakkan sebelum route yang menggunakan parameter `:nomor` agar tidak tertukar*
router.get("/export-detail", boleh("view"), bastMapController.getExportDetail);

// Bahan + nomor proof dari LHK Proof berdasarkan nomor SPK/MAP
// (dipakai form Baru saat pilih SPK lookup, dan info tambahan form Ubah)
router.get("/proof/:spk", boleh("view"), bastMapController.getProofBySpk);

// Route untuk menghapus BAST (DELETE /api/bast-map/:nomor)
router.delete("/:nomor", boleh("delete"), bastMapController.deleteBast);

// Cetak BAST (GET /api/bast-map/print/:nomor) — HTML siap cetak
// *Wajib di atas GET /:nomor agar tidak tertukar*
router.get("/print/:nomor", boleh("view"), bastMapController.printBast);

// Ukuran/size untuk form BAST (GET /api/bast-map/:nomor/sizes)
// *Wajib di atas GET /:nomor agar tidak tertukar*
router.get("/:nomor/sizes", bastMapController.getSizes);

// Simpan BAST baru (POST /api/bast-map)
router.post("/", boleh("insert"), bastMapController.saveBast);

// Update BAST (PUT /api/bast-map/:nomor)
router.put("/:nomor", boleh("edit"), bastMapController.saveBast);

// Detail BAST untuk form Ubah (GET /api/bast-map/:nomor)
router.get("/:nomor", boleh("view"), bastMapController.getBastDetail);

module.exports = router;
