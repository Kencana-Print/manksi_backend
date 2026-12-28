const service = require("../../services/garmen/realisasiBahanService");

const getBrowse = async (req, res) => {
  try {
    const { startDate, endDate, cabang } = req.query;
    if (!startDate || !endDate) {
      return res
        .status(400)
        .json({ success: false, message: "Filter tanggal diperlukan." });
    }
    const data = await service.getBrowse(startDate, endDate, cabang);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getDetail = async (req, res) => {
  try {
    const { nomor } = req.params;
    const data = await service.getDetail(nomor);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getDetailSpk = async (req, res) => {
  try {
    const { nomor } = req.params;
    const data = await service.getDetailSpk(nomor);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getExportDetail = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await service.getBrowseDetail(startDate, endDate);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const deleteData = async (req, res) => {
  try {
    const { nomor } = req.params;
    await service.deleteData(nomor);
    req.app.get("io")?.emit("notif:realisasi");
    res.status(200).json({ success: true, message: "Berhasil dihapus" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const ajukanPerubahan = async (req, res) => {
  try {
    const userKode = req.user.kode; // Dari verifyToken middleware
    await service.ajukanPerubahan(req.body, userKode);
    res
      .status(200)
      .json({ success: true, message: "Berhasil diajukan. Menunggu ACC." });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getJumlahBelumRealisasi = async (req, res) => {
  try {
    const jumlah = await service.hitungBelumRealisasi(req.user.cabang);
    res.status(200).json({ success: true, data: { jumlah } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  getBrowse,
  getDetail,
  getDetailSpk,
  getExportDetail,
  deleteData,
  ajukanPerubahan,
  getJumlahBelumRealisasi,
};
