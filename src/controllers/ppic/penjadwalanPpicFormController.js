// controllers/ppic/penjadwalanPpicFormController.js
const penjadwalanPpicFormService = require("../../services/ppic/penjadwalanPpicFormService");

const getCabang = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.getCabangOptions();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getDivisi = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.getDivisiOptions();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const searchSoKandidat = async (req, res) => {
  try {
    const { startDate, endDate, divisi, excludeNomor } = req.query;
    const data = await penjadwalanPpicFormService.searchSoKandidat(
      startDate,
      endDate,
      divisi || "",
      excludeNomor || "",
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const searchPraOrderKandidat = async (req, res) => {
  try {
    const { startDate, endDate, divisi, excludeNomor } = req.query;
    const data = await penjadwalanPpicFormService.searchPraOrderKandidat(
      startDate,
      endDate,
      divisi || "",
      excludeNomor || "",
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const searchMapKandidat = async (req, res) => {
  try {
    const { startDate, endDate, divisi, excludeNomor } = req.query;
    const data = await penjadwalanPpicFormService.searchMapKandidat(
      startDate,
      endDate,
      divisi || "",
      excludeNomor || "",
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getMapInfo = async (req, res) => {
  try {
    const { divisi, excludeNomor, tgl1, tgl2 } = req.query;
    const data = await penjadwalanPpicFormService.getMapInfo(
      req.params.mapNomor,
      divisi || "",
      excludeNomor || "",
      tgl1 || null,
      tgl2 || null,
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "MAP tidak ditemukan." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getSoInfo = async (req, res) => {
  try {
    const { divisi, excludeNomor } = req.query;
    const data = await penjadwalanPpicFormService.getSoInfo(
      req.params.soNomor,
      divisi || "",
      excludeNomor || "",
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "SO tidak ditemukan." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getPraOrderInfo = async (req, res) => {
  try {
    const { divisi } = req.query;
    const data = await penjadwalanPpicFormService.getPraOrderInfo(
      req.params.proNomor,
      divisi || "",
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Pra Order tidak ditemukan." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getMhInfo = async (req, res) => {
  try {
    const { divisi, excludeNomor } = req.query;
    const data = await penjadwalanPpicFormService.getMhInfo(
      req.params.mhNomor,
      divisi || "",
      excludeNomor || "",
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "MH tidak ditemukan." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getPenawaranDetailList = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.getPenawaranDetailList(
      req.params.penNomor,
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Penawaran tidak ditemukan." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getPenawaranItemInfo = async (req, res) => {
  try {
    const { divisi, excludeNomor } = req.query;
    const data = await penjadwalanPpicFormService.getPenawaranItemInfo(
      req.params.penNomor,
      req.params.pendId,
      divisi || "",
      excludeNomor || "",
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Baris Penawaran tidak ditemukan." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getFormDetail = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.getFormDetail(
      req.params.nomor,
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Data tidak ditemukan." });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const save = async (req, res) => {
  try {
    const result = await penjadwalanPpicFormService.saveData(
      req.body,
      req.user.kode,
      req.user.bagian,
    );
    res.status(200).json({
      success: true,
      message: "Data berhasil disimpan.",
      data: result,
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const updateHeaderField = async (req, res) => {
  try {
    const { field, value } = req.body;
    const data = await penjadwalanPpicFormService.updateHeaderField(
      req.params.nomor,
      field,
      value,
      req.user.kode,
      req.user.bagian,
    );
    const io = req.app.get("io");
    io.to(req.params.nomor).emit("pjw:header-updated", data);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const createHeader = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.createHeader(
      req.body,
      req.user.kode,
      req.user.bagian,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const addDetailRow = async (req, res) => {
  try {
    const { pjwNomor, row } = req.body;
    const data = await penjadwalanPpicFormService.addDetailRow(
      pjwNomor,
      row,
      req.user.kode,
      req.user.bagian,
    );
    const io = req.app.get("io");
    io.to(pjwNomor).emit("pjw:row-added", {
      ...data,
      row,
      userKode: req.user.kode,
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const updateDetailField = async (req, res) => {
  try {
    const { pjwNomor, field, value } = req.body;
    const data = await penjadwalanPpicFormService.updateDetailField(
      req.params.pjwdId,
      field,
      value,
      req.user.kode,
      req.user.bagian,
    );
    const io = req.app.get("io");
    io.to(pjwNomor).emit("pjw:field-updated", {
      ...data,
      userKode: req.user.kode,
    });
    if (data.breakdownDihapus) {
      io.to(pjwNomor).emit("pjw:kesepakatan-updated", {
        pjwd_id: data.pjwd_id,
        items: [],
        userKode: req.user.kode,
      });
    }
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const deleteDetailRow = async (req, res) => {
  try {
    const { pjwNomor } = req.body;
    const data = await penjadwalanPpicFormService.deleteDetailRow(
      req.params.pjwdId,
      req.user.kode,
      req.user.bagian,
    );
    const io = req.app.get("io");
    io.to(pjwNomor).emit("pjw:row-deleted", data);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const checkTargetPeriod = async (req, res) => {
  try {
    const { tanggalBaru } = req.query;
    const data = await penjadwalanPpicFormService.checkTargetPeriod(
      req.params.pjwdId,
      tanggalBaru,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const moveDetailRow = async (req, res) => {
  try {
    const { pjwNomor, tanggalBaru } = req.body;
    const result = await penjadwalanPpicFormService.moveDetailRowToPeriod(
      req.params.pjwdId,
      tanggalBaru,
      req.user.kode,
      req.user.bagian,
    );
    const io = req.app.get("io");

    if (result.moved) {
      // Room asal: baris hilang dari situ
      io.to(result.fromNomor).emit("pjw:row-deleted", {
        pjwd_id: result.pjwd_id,
      });

      // Room tujuan: ambil detail lengkap baris (kalau ada user yg lagi
      // buka periode tujuan, dia langsung lihat baris masuk dgn data utuh)
      const penjadwalanPpicService = require("../../services/ppic/penjadwalanPpicService");
      const targetRows = await penjadwalanPpicService.getDetail(result.nomor);
      const movedRow = targetRows.find((r) => r.PjwdId === result.pjwd_id);
      if (movedRow) {
        io.to(result.nomor).emit("pjw:row-moved-in", movedRow);
      }
      if (result.breakdownTargetDihapus) {
        io.to(result.nomor).emit("pjw:kesepakatan-updated", {
          pjwd_id: result.mergedKe,
          items: [],
          userKode: req.user.kode,
        });
      }
    } else {
      // Tidak pindah (tanggal ternyata masih dalam rentang) — broadcast biasa
      io.to(pjwNomor || result.nomor).emit("pjw:field-updated", {
        pjwd_id: result.pjwd_id,
        field: "pjwd_tgl_kesepakatan",
        value: tanggalBaru,
        userKode: req.user.kode,
      });
    }

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const saveKesepakatan = async (req, res) => {
  try {
    const { pjwNomor, items } = req.body;
    const data = await penjadwalanPpicFormService.simpanKesepakatan(
      req.params.pjwdId,
      items,
      req.user.kode,
      req.user.bagian,
    );
    const io = req.app.get("io");
    io.to(pjwNomor).emit("pjw:field-updated", {
      pjwd_id: data.pjwdId,
      field: "pjwd_tgl_kesepakatan",
      value: data.tglKesepakatan,
      userKode: req.user.kode,
    });
    if (data.qtyKesepakatan !== null) {
      io.to(pjwNomor).emit("pjw:field-updated", {
        pjwd_id: data.pjwdId,
        field: "pjwd_qty_kesepakatan",
        value: data.qtyKesepakatan,
        userKode: req.user.kode,
      });
    }
    io.to(pjwNomor).emit("pjw:kesepakatan-updated", {
      pjwd_id: data.pjwdId,
      items: data.items,
      userKode: req.user.kode,
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const setPlanningKaosan = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.setPlanningKaosan(
      req.body,
      req.user.kode,
      req.user.bagian,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const setRescheduleKaosan = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.setRescheduleKaosan(
      req.body,
      req.user.kode,
      req.user.bagian,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getRiwayatKaosan = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.getRiwayatKaosan(
      req.params.nomor,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const tambahCatatanKonselingKaosan = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.tambahCatatanKonselingKaosan(
      req.body,
      req.user.kode,
      req.user.bagian,
    );
    res.json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getCatatanKonselingKaosan = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.getCatatanKonselingKaosan(
      req.params.nomor,
    );
    res.json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const closeSpkLamaKaosan = async (req, res) => {
  try {
    const data = await penjadwalanPpicFormService.closeSpkLamaKaosan(
      req.body,
      req.user.kode,
    );
    res.status(200).json({
      success: true,
      message: "SPK lama berhasil di-close.",
      data,
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const cekKapasitasTanggal = async (req, res) => {
  try {
    const { divisi, tanggal, qty, joKode, proNomor, soNomor, mapNomor, cab } =
      req.query;
    const data = await penjadwalanPpicFormService.cekKapasitasTanggal({
      divisi: divisi || "",
      tanggal: tanggal || "",
      qty: qty || 0,
      joKode: joKode || "",
      proNomor: proNomor || "",
      soNomor: soNomor || "",
      mapNomor: mapNomor || "",
      cab: cab || "",
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getCabang,
  getDivisi,
  searchSoKandidat,
  searchPraOrderKandidat,
  searchMapKandidat,
  getSoInfo,
  getMapInfo,
  getPraOrderInfo,
  getMhInfo,
  getPenawaranDetailList,
  getPenawaranItemInfo,
  getFormDetail,
  save,
  updateHeaderField,
  createHeader,
  addDetailRow,
  updateDetailField,
  deleteDetailRow,
  checkTargetPeriod,
  moveDetailRow,
  saveKesepakatan,
  setPlanningKaosan,
  setRescheduleKaosan,
  getRiwayatKaosan,
  tambahCatatanKonselingKaosan,
  getCatatanKonselingKaosan,
  closeSpkLamaKaosan,
  cekKapasitasTanggal,
};
