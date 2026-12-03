const service = require("../../services/penjualan/salesOrderService");

const isCmo3User = (user) => {
  const v = String(user?.flags?.cmo3 ?? "");
  return v === "1" || v.toUpperCase() === "Y";
};

const getBrowse = async (req, res) => {
  try {
    const canLihatCus = Number(req.user?.flags?.lihatCus) === 1;
    const canLihatHarga = Number(req.user?.flags?.lihatHarga) === 1;
    const filters = {
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      workshop: req.query.workshop,
      customer: req.query.customer,
      userCabang: req.user.cabang,
      userKode: req.user.kode,
      userDivisi: req.user.divisi,
      userBagian: req.user.bagian,
      isCmo: req.user.flags?.cmo === 1 || req.user.flags?.cmo === "Y",
      isCmo3: req.user.flags?.cmo3 === 1 || req.user.flags?.cmo3 === "Y",
      canLihatCus,
      canLihatHarga,
    };
    const data = await service.getBrowseList(filters);
    res.json({ success: true, data, canLihatCus, canLihatHarga });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const deleteOrder = async (req, res) => {
  try {
    const flags = req.user.flags || {};
    const userKode = (req.user.kode || "").toUpperCase();

    // Konversi eksplisit pada backend
    const isCmo =
      Number(flags.cmo) === 1 ||
      String(flags.cmo).toUpperCase() === "Y" ||
      Number(flags.cmo3) === 1 ||
      String(flags.cmo3).toUpperCase() === "Y";

    const canDelete = isCmo || userKode === "RIYA";

    if (!canDelete) {
      return res.status(403).json({
        success: false,
        message:
          "Akses ditolak. Hanya CMO atau RIYA yang berhak menghapus Sales Order.",
      });
    }

    await service.deleteOrder(req.params.nomor, req.user, isCmo3User(req.user));
    res.json({ success: true, message: "Sales Order berhasil dihapus." });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const toggleClose = async (req, res) => {
  try {
    const { nomor } = req.params;
    const { alasan, isClose } = req.body;
    await service.toggleStatus(nomor, alasan, isClose, isCmo3User(req.user));
    res.json({
      success: true,
      message: `Status berhasil diubah ke ${isClose ? "Closed" : "Open"}.`,
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const requestPin = async (req, res) => {
  try {
    const { nomor } = req.params;
    const { alasan } = req.body;
    await service.requestPin(nomor, alasan, req.user.kode);
    res.json({ success: true, message: "Pengajuan PIN berhasil dikirim." });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getSizes = async (req, res) => {
  try {
    const { nomor } = req.params; // Mengambil nomor dari URL parameter
    if (!nomor) {
      return res
        .status(400)
        .json({ success: false, message: "Nomor SO wajib disertakan." });
    }

    const data = await service.getSizes(nomor);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Handler untuk Approve CMO
const approveCmo = async (req, res) => {
  try {
    const { nomor } = req.params;

    // Ambil flags dari payload JWT (hasil dari authService)
    const flags = req.user.flags || {};

    // Cek apakah user punya hak CMO (cmo umum ATAU cmo3 khusus Kaosan)
    // Asumsi nilai di DB adalah 1 (True) atau "Y"
    const isCmo =
      flags.cmo === 1 ||
      flags.cmo === "Y" ||
      flags.cmo3 === 1 ||
      flags.cmo3 === "Y";

    if (!isCmo) {
      return res.status(403).json({
        success: false,
        message: "Akses ditolak. Anda tidak memiliki hak sebagai CMO.",
      });
    }

    const { keterangan } = req.body || {};
    await service.approveCmo(nomor, req.user.kode, keterangan);
    res.json({ success: true, message: "Berhasil di-approve." });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPendingDesigns = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await service.getPendingDesigns(startDate, endDate);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const updateDesignStatus = async (req, res) => {
  try {
    const { listNomor } = req.body; // array of string (nomor SPK)
    await service.updateDesignStatus(listNomor);
    res.json({ success: true, message: "Status desain berhasil diperbarui." });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPembatalanDetail = async (req, res) => {
  try {
    const { fbNomor, spkNomor } = req.query;
    if (!fbNomor && !spkNomor) {
      return res.status(400).json({
        success: false,
        message: "fbNomor atau spkNomor wajib diisi.",
      });
    }
    const data = await service.getPembatalanDetail(fbNomor, spkNomor);
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const ajukanPembatalan = async (req, res) => {
  try {
    const userKode = req.user?.kode || req.user?.user_kode || "";
    const result = await service.ajukanPembatalan(
      req.body,
      userKode,
      isCmo3User(req.user),
    );
    res.json({
      success: true,
      data: result,
      message: "Pengajuan pembatalan berhasil disimpan.",
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getGantiQtyKainStatus = async (req, res) => {
  try {
    const { nomor } = req.query;
    if (!nomor) {
      return res
        .status(400)
        .json({ success: false, message: "Nomor wajib diisi." });
    }
    const data = await service.getGantiQtyKainStatus(nomor);
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const ajukanGantiQtyKain = async (req, res) => {
  try {
    const { nomor, alasan } = req.body;
    if (!nomor) {
      return res
        .status(400)
        .json({ success: false, message: "Nomor wajib diisi." });
    }
    const userKode = req.user?.kode || req.user?.user_kode || "";
    const result = await service.ajukanGantiQtyKain(
      nomor,
      alasan,
      userKode,
      isCmo3User(req.user),
    );
    res.json({
      success: true,
      data: result,
      message: "Pengajuan berhasil. Menunggu ACC.",
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const searchAvailableForSpk = async (req, res) => {
  try {
    const { q, startDate, endDate, page, limit } = req.query;
    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: "Parameter startDate dan endDate wajib diisi.",
      });
    }
    const canLihatCus = Number(req.user?.flags?.lihatCus) === 1;
    const userCab = req.user?.cabang;

    const data = await service.searchAvailableForSpk(
      q,
      startDate,
      endDate,
      page,
      limit,
      canLihatCus,
      userCab,
    );
    res.status(200).json({ success: true, data, canLihatCus });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRevisiDetail = async (req, res) => {
  try {
    const data = await service.getRevisiDetail(req.params.nomor);
    res.json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const saveRevisi = async (req, res) => {
  try {
    await service.saveRevisi(
      req.params.nomor,
      req.body,
      req.user,
      isCmo3User(req.user),
    );
    res.json({ success: true, message: "Revisi SO berhasil disimpan." });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const requestRevisiPin = async (req, res) => {
  try {
    const { alasan, jenis } = req.body;
    const result = await service.requestRevisiPin(
      req.params.nomor,
      alasan,
      req.user.kode,
      jenis || "TUTUPBUKU",
    );
    res.json({
      success: true,
      data: result,
      message: result.alreadyApproved
        ? "Pengajuan sebelumnya sudah di-ACC — silakan simpan revisi."
        : "Pengajuan berhasil dikirim. Menunggu ACC.",
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getBrowse,
  getSizes,
  deleteOrder,
  toggleClose,
  requestPin,
  approveCmo,
  getPendingDesigns,
  updateDesignStatus,
  getPembatalanDetail,
  ajukanPembatalan,
  getGantiQtyKainStatus,
  ajukanGantiQtyKain,
  searchAvailableForSpk,
  getRevisiDetail,
  saveRevisi,
  requestRevisiPin,
};
