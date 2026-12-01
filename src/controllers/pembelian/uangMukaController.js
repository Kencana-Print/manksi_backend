const uangMukaService = require("../../services/pembelian/uangMukaService");
const { bolehLihatSemuaPetty } = require("./pengajuanUangMukaController");

// Akses penuh: lihat semua cabang dan semua sumber
const USER_AKSES_PENUH = ["ADMIN", "NANDA", "LIA"];

const getOutstanding = async (req, res) => {
  try {
    const { search = "", startDate, endDate, page = 1, limit = 25 } = req.query;
    const cabang = req.user?.cabang || "";
    const semuaCabang = USER_AKSES_PENUH.includes(
      String(req.user?.kode || "").toUpperCase(),
    );
    const result = await uangMukaService.getOutstanding({
      search,
      startDate,
      endDate,
      page: Number(page),
      limit: Number(limit),
      cabang,
      semuaCabang,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Tab Outstanding Petty Cash (menu 973): hanya item HO-/P01, tanpa BKK kas kecil P04.
// Mode ditentukan route (bukan parameter klien) supaya tidak bisa dilewati.
const getOutstandingPetty = async (req, res) => {
  try {
    const { search = "", startDate, endDate, page = 1, limit = 25 } = req.query;
    const result = await uangMukaService.getOutstanding({
      search,
      startDate,
      endDate,
      page: Number(page),
      limit: Number(limit),
      cabang: req.user?.cabang || "",
      semuaCabang: false,
      tanpaBkkP04: true,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const getOutstandingDetail = async (req, res) => {
  try {
    const { sumber, nomor } = req.query;
    const rows = await uangMukaService.getOutstandingDetail(sumber, nomor);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const getHistory = async (req, res) => {
  try {
    const { startDate, endDate, cabang } = req.query;
    const semuaCabang = USER_AKSES_PENUH.includes(
      String(req.user?.kode || "").toUpperCase(),
    );
    const rows = await uangMukaService.getHistory({
      startDate,
      endDate,
      cabang: semuaCabang ? cabang : req.user?.cabang || "",
    });
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const getHistoryPetty = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const semua = bolehLihatSemuaPetty(req.user);
    const rows = await uangMukaService.getHistory({
      startDate,
      endDate,
      cabang: semua ? req.query.cabang || "" : "",
      jenisPd: true,
      userKode: req.user?.kode,
      semua,
    });
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const deleteHistory = async (req, res) => {
  try {
    await uangMukaService.deleteHistory(req.params.nomor);
    res.json({ message: "Data berhasil dihapus." });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

module.exports = {
  getOutstanding,
  getOutstandingPetty,
  getOutstandingDetail,
  getHistory,
  getHistoryPetty,
  deleteHistory,
};
