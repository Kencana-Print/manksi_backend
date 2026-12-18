// controllers/ppic/penjadwalanPpicController.js
const penjadwalanPpicService = require("../../services/ppic/penjadwalanPpicService");

const getBrowse = async (req, res) => {
  try {
    const { startDate, endDate, cabang, divisi } = req.query;
    const data = await penjadwalanPpicService.getBrowse(
      startDate,
      endDate,
      cabang || "",
      divisi || "",
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getKaosanBrowse = async (req, res) => {
  try {
    const { tab, sub, startDate, endDate, page, limit } = req.query;
    const data = await penjadwalanPpicService.getKaosanBrowse({
      tab: tab || "DC",
      sub: sub || "SEMUA",
      startDate: startDate || null,
      endDate: endDate || null,
      page: page || null,
      limit: limit || null,
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getDetail = async (req, res) => {
  try {
    const data = await penjadwalanPpicService.getDetail(req.params.nomor);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const toggleClose = async (req, res) => {
  try {
    const { isClose } = req.body;
    await penjadwalanPpicService.toggleClose(req.params.nomor, !!isClose);
    res.status(200).json({ success: true, message: "Status berhasil diubah." });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const deleteData = async (req, res) => {
  try {
    await penjadwalanPpicService.deleteData(req.params.nomor);
    res.status(200).json({ success: true, message: "Data berhasil dihapus." });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getPencapaian = async (req, res) => {
  try {
    const data = await penjadwalanPpicService.getPencapaian(req.params.nomor);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const savePencapaian = async (req, res) => {
  try {
    const { tidakTercapai, tambahan, group } = req.body;
    await penjadwalanPpicService.savePencapaian(
      req.params.nomor,
      tidakTercapai,
      tambahan,
      group,
    );
    res.status(200).json({ success: true, message: "Data berhasil disimpan." });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getUnnotifiedMap = async (req, res) => {
  try {
    const data = await penjadwalanPpicService.getUnnotifiedMap(req.user.kode);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const markMapNotified = async (req, res) => {
  try {
    const { pjwdIds } = req.body;
    await penjadwalanPpicService.markMapNotified(pjwdIds, req.user.kode);
    res.status(200).json({ success: true });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getRiwayatKirim = async (req, res) => {
  try {
    const data = await penjadwalanPpicService.getRiwayatKirim(
      req.query.spk || "",
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getUnnotifiedSo = async (req, res) => {
  try {
    const data = await penjadwalanPpicService.getUnnotifiedSo(req.user.kode);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const markSoNotified = async (req, res) => {
  try {
    const { pjwdIds } = req.body;
    await penjadwalanPpicService.markSoNotified(pjwdIds, req.user.kode);
    res.status(200).json({ success: true });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getBrowse,
  getKaosanBrowse,
  getDetail,
  toggleClose,
  deleteData,
  getPencapaian,
  savePencapaian,
  getUnnotifiedMap,
  markMapNotified,
  getRiwayatKirim,
  getUnnotifiedSo,
  markSoNotified,
};
