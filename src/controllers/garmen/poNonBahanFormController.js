const poNonBahanFormService = require("../../services/garmen/poNonBahanFormService");
const poBahanFormService = require("../../services/pembelian/poBahanFormService");

const getDetailForm = async (req, res) => {
  try {
    const { nomor } = req.params;
    const data = await poNonBahanFormService.getDetailForm(nomor, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(404).json({ success: false, message: error.message });
  }
};

const getPermintaanDetail = async (req, res) => {
  try {
    const { mbNomor } = req.params;
    const { poNomor } = req.query;
    const data = await poNonBahanFormService.getPermintaanDetail(
      mbNomor,
      poNomor,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const saveData = async (req, res) => {
  try {
    const data = await poNonBahanFormService.saveData(req.body, req.user);
    res.status(200).json({ success: true, message: "Berhasil disimpan", data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getSupplierByKode = async (req, res) => {
  try {
    const data = await poNonBahanFormService.getSupplierByKode(req.params.kode);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(404).json({ success: false, message: error.message });
  }
};

// Daftar satuan master untuk dropdown satuan external (query sama dengan PO Bahan)
const getSatuanExt = async (req, res) => {
  try {
    const data = await poBahanFormService.getSatuanExt();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const sesuaikanKursTagihan = async (req, res) => {
  try {
    const data = await poNonBahanFormService.sesuaikanKursTagihan(
      req.params.nomor,
      req.body,
      req.user,
    );
    res.status(200).json({
      success: true,
      message: data.perluKonfirmasi
        ? "Total tagihan berbeda dengan hasil hitung."
        : "Kurs berhasil disesuaikan.",
      data,
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getSatuanExt,
  getDetailForm,
  getPermintaanDetail,
  saveData,
  getSupplierByKode,
  sesuaikanKursTagihan,
};
