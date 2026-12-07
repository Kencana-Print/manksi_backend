const svc = require("../../../services/laporan/pembelian/penyelesaianDanaBelanjaService");

// Bagian yang boleh melihat semua laci: Finance + superadmin (EDP, AUDIT, DIREKSI).
const BAGIAN_LIHAT_SEMUA = ["FINANCE", "EDP", "AUDIT", "DIR", "DIREKSI"];

const getLaporan = async (req, res) => {
  try {
    const { dari, sampai, pemilik } = req.query;
    const bagian = String(req.user?.bagian || "").toUpperCase();
    const lihatSemua = BAGIAN_LIHAT_SEMUA.includes(bagian);

    // Keputusan akses di server: selain Finance dipaksa ke laci miliknya sendiri,
    // parameter pemilik dari klien diabaikan.
    let pemilikFilter = String(pemilik || "").trim();
    if (!lihatSemua) {
      pemilikFilter = String(req.user?.kode || "").trim(); // [SESUAIKAN] nama field kode user di req.user
      if (!pemilikFilter)
        return res
          .status(403)
          .json({ success: false, message: "Kode user tidak dikenali." });
    }

    const data = await svc.getLaporan({ dari, sampai, pemilik: pemilikFilter });
    res.json({ success: true, data: { ...data, lihatSemua } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = { getLaporan };
