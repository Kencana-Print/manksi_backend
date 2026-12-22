// backend/src/controllers/mmt/finance/poJasaMmtController.js
const lookupService = require("../../../services/lookupService");
const poService = require("../../../services/mmt/finance/poJasaMmtService");
const tutupBukuService = require("../../../services/tutupBukuService");

const { cabScopeMmt: scopeDari } = require("../../../middleware/cabangScope");
const cabScope = (req) => scopeDari(req.user);

const browse = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await poService.getPoJasaBrowse(
      startDate,
      endDate,
      cabScope(req),
    );
    res.json(data);
  } catch (error) {
    console.error("ERROR API BROWSE PO JASA:", error.message);
    res.status(500).json({ success: false, message: error.message });
  }
};

const remove = async (req, res) => {
  try {
    const { nomor } = req.params;
    await poService.deletePoJasa(nomor, cabScope(req));
    res.json({ success: true, message: "Berhasil dihapus" });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const pengajuanHapus = async (req, res) => {
  try {
    const { nomor, tanggal, keterangan = "", alasan } = req.body;
    if (!nomor || !alasan) {
      return res
        .status(400)
        .json({ success: false, message: "nomor dan alasan wajib." });
    }
    const urut = await poService.pengajuanHapus(
      nomor,
      tanggal,
      keterangan,
      alasan,
      req.user?.kode || req.user?.user_kode || "",
    );
    res.json({ success: true, data: { urut }, message: "Berhasil diajukkan. Nunggu ACC." });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const exportDetail = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await poService.getExportDetail(startDate, endDate, cabScope(req));
    const kode = [...new Set(data.map((r) => r.KdSup))];
    const rek = await poService.getRekeningMitra(kode, req.user);
    res.json({ success: true, data, ...rek });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const submitPin = async (req, res) => {
  try {
    const { pin_nomor, pin_alasan } = req.body;
    if (!pin_alasan) {
      return res.status(400).json({ message: "Alasan harus diisi" });
    }

    const result = await poService.ajukanPerubahan(
      pin_nomor,
      pin_alasan,
      req.user?.nama || req.user?.username || req.user?.kode || "SYSTEM",
    );
    res.json({ success: true, data: result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const checkPin = async (req, res) => {
  try {
    const { nomor } = req.params;
    const pool = require("../../../config/database");

    const [rows] = await pool.query(
      'SELECT pin_urut, pin_acc, pin_dipakai, pin_alasan FROM tspk_pin5 WHERE pin_trs="PO JASA MMT" AND pin_nomor=? ORDER BY pin_urut DESC LIMIT 1',
      [nomor],
    );

    res.json(rows.length > 0 ? rows[0] : null);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getGudangAsal = async (req, res) => {
  try {
    const data = await poService.getGudangAsalMmt();
    res.json({ success: true, ...data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getLookupBpb = async (req, res) => {
  try {
    const { q } = req.query;
    const data = await poService.getLookupPoForBpb(q);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getDetailForBpb = async (req, res) => {
  try {
    const { nomor } = req.params;
    const data = await poService.getPoDetailForBpb(nomor);

    if (!data) {
      return res.status(404).json({
        success: false,
        message: "Detail PO Jasa tidak ditemukan",
      });
    }

    res.json({
      success: true,
      data: data,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getSudahTerima = async (req, res) => {
  try {
    const { nomor } = req.params;
    const data = await poService.getSudahTerima(nomor);
    res.json({ success: true, totalTerima: data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const save = async (req, res) => {
  try {
    const payload = req.body;
    const currentUser =
      req.user?.kode ||
      req.user?.kdUser ||
      req.user?.nama ||
      payload.currentUser ||
      payload.kdUser ||
      "SYSTEM";

    const result = await poService.savePoJasa(payload, currentUser);
    res.json(result);
  } catch (error) {
    console.error("ERROR API SAVE PO JASA:", error.message);
    res.status(400).json({ success: false, message: error.message });
  }
};

const getDateClose = async (req, res) => {
  try {
    const modul = req.params.modul || "PO JASA MMT";
    const closeDateObj = await tutupBukuService.getManualTutupBuku(modul);
    let closeDate = null;
    if (closeDateObj) {
      const y = closeDateObj.getFullYear();
      const m = String(closeDateObj.getMonth() + 1).padStart(2, "0");
      const d = String(closeDateObj.getDate()).padStart(2, "0");
      closeDate = `${y}-${m}-${d}`;
    }

    res.json({
      success: true,
      closeDate,
    });
  } catch (error) {
    console.error("ERROR API GET DATE CLOSE:", error.message);
    res.status(500).json({ success: false, message: error.message });
  }
};

const getById = async (req, res) => {
  try {
    const { nomor } = req.params;
    const data = await poService.getPoJasaById(nomor, req.user);

    if (!data) {
      return res
        .status(404)
        .json({ success: false, message: "Nomor PO Jasa tidak ditemukan" });
    }

    res.json({ success: true, ...data });
  } catch (error) {
    console.error("ERROR API GET BY ID:", error.message);
    res.status(500).json({ success: false, message: error.message });
  }
};

const printData = async (req, res) => {
  try {
    const { nomor } = req.params;
    const data = await poService.getPoJasaById(nomor, req.user);

    if (!data) {
      return res.status(404).json({
        success: false,
        message: "Data PO Jasa untuk cetak tidak ditemukan",
      });
    }

    res.json({
      header: data.header,
      kerja: data.kerja || [],
      komponen: data.komponen || [],
      rekening: data.rekening || [],
    });
  } catch (error) {
    console.error("ERROR API PRINT PO JASA:", error.message);
    res.status(500).json({ success: false, message: error.message });
  }
};

const syncSpk = async (req, res) => {
  try {
    const { nomor } = req.params;
    const data = await poService.syncSpk(nomor);
    res.json({ success: true, data });
  } catch (error) {
    console.error("ERROR API SYNC SPK:", error.message);
    res.status(400).json({ success: false, message: error.message });
  }
};

// Pencarian mitra khusus PO Jasa MMT: user cabang P05/MMT boleh melihat nama dan alamat
// supplier di sini walau tanpa flag lihatSup. Rekening tetap mengikuti aturan bagian.
// Riwayat transaksi (nominal) sengaja tidak ikut dibuka.
const searchMitra = async (req, res) => {
  try {
    const cab = String(req.user?.cabang || "").trim().toUpperCase();
    const user =
      cab === "P05" || cab === "MMT"
        ? { ...req.user, flags: { ...req.user.flags, lihatSup: 1 } }
        : req.user;
    const data = await lookupService.searchSupplier(
      req.query.q || "",
      undefined,
      Number(req.query.page) || 1,
      Math.min(Number(req.query.limit) || 50, 200),
      false,
      user,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  browse,
  remove,
  pengajuanHapus,
  exportDetail,
  submitPin,
  checkPin,
  getLookupBpb,
  getGudangAsal,
  getDetailForBpb,
  getSudahTerima,
  save,
  getDateClose,
  getById,
  printData,
  syncSpk,
  searchMitra,
};
