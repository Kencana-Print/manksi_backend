const service = require("../../services/system/appMobileService");

const getVersi = async (req, res) => {
  try {
    const data = await service.getInfo();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const unduh = async (req, res) => {
  try {
    const rilis = await service.getBerkas();
    if (!rilis) {
      return res
        .status(404)
        .json({ success: false, message: "Belum ada rilis." });
    }
    res.setHeader("Content-Type", "application/vnd.android.package-archive");
    res.setHeader("Cache-Control", "no-store");
    // sendFile menangani Content-Length dan Range (unduhan bisa dilanjutkan)
    res.sendFile(rilis.berkas, {
      headers: {
        "Content-Disposition": `attachment; filename="${rilis.nama}"`,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { getVersi, unduh };
