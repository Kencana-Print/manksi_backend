const service = require("../../services/dashboard/dashboardService");

const getSpkUrgent = async (req, res) => {
  try {
    const data = await service.getSpkUrgent(req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getSaldoKas = async (req, res) => {
  try {
    const data = await service.getSaldoKas(req.user);
    res.status(200).json({
      success: true,
      data: data ?? { Cabang: null, Saldo: 0, JumlahRekening: 0, Rekening: [] },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getSaldoLaci = async (req, res) => {
  try {
    const data = await service.getSaldoLaci(req.user);
    res.status(200).json({
      success: true,
      data: data ?? { Laci: [], BelumDialokasi: 0, TotalSaldo: 0 },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPenawaranSummary = async (req, res) => {
  try {
    const data = await service.getPenawaranSummary(req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPenawaranBelumSpk = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const data = await service.getPenawaranBelumSpk(req.user, limit, offset);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getSpkSummary = async (req, res) => {
  try {
    const data = await service.getSpkSummary(req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getSoSummary = async (req, res) => {
  try {
    const data = await service.getSoSummary(req.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getSoAktifTrend = async (req, res) => {
  try {
    const data = await service.getSoAktifTrend(req.user);
    res.status(200).json({
      success: true,
      data: data || { mingguIni: 0, mingguLalu: 0, delta: null },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPoBahanSisa = async (req, res) => {
  try {
    const data = await service.getPoBahanSisa(req.user);
    // null = user tidak berhak, kembalikan empty
    res
      .status(200)
      .json({ success: true, data: data ?? { TotalPO: 0, PoAdaSisa: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPoBahanVsBpbSummary = async (req, res) => {
  try {
    const data = await service.getPoBahanVsBpbSummary(req.user);
    res.status(200).json({
      success: true,
      data: data ?? { TotalPO: 0, Open: 0, OnProses: 0, Close: 0 },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPenawaranBelumMap = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const data = await service.getPenawaranBelumMap(req.user, limit, offset);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPenawaranMapSummary = async (req, res) => {
  try {
    const data = await service.getPenawaranMapSummary(req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPenawaranBatalSummary = async (req, res) => {
  try {
    const data = await service.getPenawaranBatalSummary(req.user);
    res.status(200).json({ success: true, data: data ?? { total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPenawaranBatalList = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const data = await service.getPenawaranBatalList(req.user, limit, offset);
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getKunjunganSalesSummary = async (req, res) => {
  try {
    const data = await service.getKunjunganSalesSummary(req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getEffectiveCallingDetail = async (req, res) => {
  try {
    const { namaSales } = req.query;
    if (!namaSales) {
      return res
        .status(400)
        .json({ success: false, message: "namaSales wajib diisi." });
    }
    const data = await service.getEffectiveCallingDetail(req.user, namaSales);
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getTargetCollectionSales = async (req, res) => {
  try {
    const { bulan, tahun } = req.query;
    const data = await service.getTargetCollectionSales(
      req.user,
      bulan ? Number(bulan) : undefined,
      tahun ? Number(tahun) : undefined,
    );
    res.status(200).json({
      success: true,
      data: data || { items: [], grandTotal: {} },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getTargetCollectionDetail = async (req, res) => {
  try {
    const { salKode, bulan, tahun } = req.query;
    const data = await service.getTargetCollectionDetail(
      req.user,
      salKode || null,
      bulan,
      tahun,
    );
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPotensiSourceOptions = async (req, res) => {
  try {
    const { namaCustomer, sumber, limit = 20, offset = 0 } = req.query;
    const data = await service.getPotensiSourceOptions(req.user, {
      namaCustomer,
      sumber,
      limit: Number(limit),
      offset: Number(offset),
    });
    res
      .status(200)
      .json({ success: true, data: data ?? { items: [], total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const setPotensi = async (req, res) => {
  try {
    const { sumber, nomorSumber, namaItem, harga } = req.body;
    const data = await service.setPotensi(
      { sumber, nomorSumber, namaItem, harga },
      req.user,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const setPotensiBulk = async (req, res) => {
  try {
    const { items } = req.body;
    const data = await service.setPotensiBulk(items, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const batalPotensi = async (req, res) => {
  try {
    const { nomor } = req.params;
    const { alasan } = req.body;
    await service.batalPotensi(nomor, alasan, req.user);
    res.status(200).json({ success: true });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getPotensiSummary = async (req, res) => {
  try {
    const { bulan, tahun } = req.query;
    const data = await service.getPotensiSummary(req.user, { bulan, tahun });
    res.status(200).json({
      success: true,
      data: data || {
        jmlItem: 0,
        totalPotensi: 0,
        totalRealisasi: 0,
        totalBatal: 0,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPotensiList = async (req, res) => {
  try {
    const { limit = 20, offset = 0, bulan, tahun } = req.query;
    const data = await service.getPotensiList(req.user, {
      limit: Number(limit),
      offset: Number(offset),
      bulan,
      tahun,
    });
    res
      .status(200)
      .json({ success: true, data: data ?? { items: [], total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPotensiBatalList = async (req, res) => {
  try {
    const {
      startDate,
      endDate,
      bulan,
      tahun,
      limit = 20,
      offset = 0,
    } = req.query;
    const data = await service.getPotensiBatalList(req.user, {
      startDate,
      endDate,
      bulan,
      tahun,
      limit: Number(limit),
      offset: Number(offset),
    });
    res
      .status(200)
      .json({ success: true, data: data ?? { items: [], total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getInkasoSourceOptions = async (req, res) => {
  try {
    const { namaCustomer, salKode, limit = 20, offset = 0 } = req.query;
    const data = await service.getInkasoSourceOptions(req.user, {
      namaCustomer,
      salKode,
      limit: Number(limit),
      offset: Number(offset),
    });
    res
      .status(200)
      .json({ success: true, data: data ?? { items: [], total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const setInkasoBulk = async (req, res) => {
  try {
    const { items } = req.body;
    const data = await service.setInkasoBulk(items, req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const batalInkaso = async (req, res) => {
  try {
    const { nomor } = req.params;
    const { alasan } = req.body;
    await service.batalInkaso(nomor, alasan, req.user);
    res.status(200).json({ success: true });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

const getInkasoDashboard = async (req, res) => {
  try {
    const data = await service.getInkasoDashboard(req.user);
    res.status(200).json({
      success: true,
      data: data ?? {
        summary: {
          jmlItem: 0,
          totalProyeksi: 0,
          totalRealisasi: 0,
          totalBatal: 0,
        },
        bySales: [],
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getInkasoBatalList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getInkasoBatalList(req.user, {
      limit: Number(limit),
      offset: Number(offset),
    });
    res
      .status(200)
      .json({ success: true, data: data ?? { items: [], total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPiutangDashboard = async (req, res) => {
  try {
    const data = await service.getPiutangDashboard(req.user);

    res.status(200).json({
      success: true,
      data: data || { summary: {}, top5: [], overdue: [] },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPiutangOverdue = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const data = await service.getPiutangOverdue(req.user, limit, offset);
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPenerimaanSummary = async (req, res) => {
  try {
    const data = await service.getPenerimaanSummary(req.user);
    res.status(200).json({
      success: true,
      data: data ?? {
        TotalPenerimaanBulanIni: 0,
        JmlTransaksiBulanIni: 0,
        SaldoBelumAplikasi: 0,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRekapInvoiceBulanan = async (req, res) => {
  try {
    const { bulan, tahun } = req.query;
    const data = await service.getRekapInvoiceBulanan(
      req.user,
      bulan ? Number(bulan) : undefined,
      tahun ? Number(tahun) : undefined,
    );
    res.status(200).json({
      success: true,
      data: data ?? { bulan: null, tahun: null, perPerusahaan: [] },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRekapSpkBelumInvoice = async (req, res) => {
  try {
    const { bulan, tahun } = req.query;
    const data = await service.getRekapSpkBelumInvoice(req.user, bulan, tahun);
    return res.json({ success: true, data });
  } catch (err) {
    console.error("getRekapSpkBelumInvoice error:", err);
    return res.status(500).json({
      success: false,
      message: "Gagal memuat rekap SPK belum invoice.",
    });
  }
};

const getTotalInvoiceKeseluruhan = async (req, res) => {
  try {
    const { tahun } = req.query;
    const data = await service.getTotalInvoiceKeseluruhan(req.user, tahun);
    return res.json({ success: true, data });
  } catch (err) {
    console.error("getTotalInvoiceKeseluruhan error:", err);
    return res.status(500).json({
      success: false,
      message: "Gagal memuat total invoice keseluruhan.",
    });
  }
};

const getGudangBahanDashboard = async (req, res) => {
  try {
    const data = await service.getGudangBahanDashboard(req.user);
    res.status(200).json({
      success: true,
      data: data || {
        metric: {
          TotalJenis: 0,
          JmlBawahBuffer: 0,
          TotalBarcode: 0,
          JmlMinus: 0,
        },
        detailBawahBuffer: [],
        topStok: [],
        bahanBarcode: [],
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getGudangBahanBuffer = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const data = await service.getGudangBahanBuffer(req.user, limit, offset);
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getGudangBahanBarcode = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const data = await service.getGudangBahanBarcode(req.user, limit, offset);
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRealisasiPenawaranDashboard = async (req, res) => {
  try {
    const data = await service.getRealisasiPenawaranDashboard(req.user);
    res.status(200).json({
      success: true,
      data: data || { metric: {}, tren: [], distribusi: [] },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRealisasiPenawaranToMap = async (req, res) => {
  try {
    const data = await service.getRealisasiPenawaranToMap(req.user);
    res.status(200).json({
      success: true,
      data: data || { totalItem: 0, totalNilai: 0, kategori: [] },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRealisasiMapToSo = async (req, res) => {
  try {
    const data = await service.getRealisasiMapToSo(req.user);
    res.status(200).json({
      success: true,
      data: data || { totalItem: 0, totalNilai: 0, kategori: [] },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRealisasiPenawaranToMapDetail = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getRealisasiPenawaranToMapDetail(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRealisasiMapToSoDetail = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getRealisasiMapToSoDetail(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRealisasiPenawaranDetail = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const data = await service.getRealisasiPenawaranDetail(
      req.user,
      limit,
      offset,
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getMapVsSpkDashboard = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await service.getMapVsSpkDashboard(
      req.user,
      startDate,
      endDate,
    );
    res
      .status(200)
      .json({ success: true, data: data || { metric: {}, divisi: [] } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getMapBelumSpk = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const { startDate, endDate } = req.query;
    const data = await service.getMapBelumSo(
      req.user,
      limit,
      offset,
      startDate,
      endDate,
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getMapVsSjDashboard = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await service.getMapVsSjDashboard(
      req.user,
      startDate,
      endDate,
    );
    res.status(200).json({ success: true, data: data || {} });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getMapBelumKirim = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const { startDate, endDate } = req.query;
    const data = await service.getMapBelumKirim(
      req.user,
      limit,
      offset,
      startDate,
      endDate,
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getStatusPengirimanMapBulanan = async (req, res) => {
  try {
    const { tahun } = req.query;
    const data = await service.getStatusPengirimanMapBulanan(
      req.user,
      tahun ? Number(tahun) : undefined,
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getStokSlowDeadStockBahan = async (req, res) => {
  try {
    const data = await service.getStokSlowDeadStockBahan(req.user);
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getKonversiBabaranAktual = async (req, res) => {
  try {
    const data = await service.getKonversiBabaranAktual(req.user);
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getSpkBelumMkbCount = async (req, res) => {
  try {
    const data = await service.getSpkBelumMkbCount(req.user);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getAktivitasHariIni = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;
    const data = await service.getAktivitasHariIni(limit, offset);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getTrendSpk7Hari = async (req, res) => {
  try {
    const data = await service.getTrendSpk7Hari();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getApprovalPendingCount = async (req, res) => {
  try {
    const data = await service.getApprovalPendingCount(req.user.kode);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getCompanyPulseSummary = async (req, res) => {
  try {
    const data = await service.getCompanyPulseSummary(req.user);
    res.status(200).json({
      success: true,
      data: data || {
        revenueMtd: 0,
        outstandingAr: 0,
        approvalPendingTotal: 0,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPipelineSpkProduksi = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res
        .status(400)
        .json({ success: false, message: "Tanggal wajib diisi." });
    }
    const data = await service.getPipelineSpkProduksi(
      req.user,
      startDate,
      endDate,
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getBahanKurangCount = async (req, res) => {
  try {
    const data = await service.getBahanKurangCount(req.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getBahanKurangList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getBahanKurangList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getSpkBelumMkbListPaged = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getSpkBelumMkbListPaged(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getPoJasaVsBpjSummary = async (req, res) => {
  try {
    const data = await service.getPoJasaVsBpjSummary(req.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getOutstandingPoMitraSummary = async (req, res) => {
  try {
    const data = await service.getOutstandingPoMitraSummary(req.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getOutstandingPoMitraList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getOutstandingPoMitraList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getEfisiensiBabaranSummary = async (req, res) => {
  try {
    const data = await service.getEfisiensiBabaranSummary(req.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getEfisiensiBabaranList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getEfisiensiBabaranList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getStokAccVsMkaCount = async (req, res) => {
  try {
    const data = await service.getStokAccVsMkaCount(req.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getStokAccVsMkaList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getStokAccVsMkaList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getBarangJadiMetric = async (req, res) => {
  try {
    const data = await service.getBarangJadiMetric(req.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getStokBarangJadiList = async (req, res) => {
  try {
    const { limit = 20, offset = 0, gudang = "" } = req.query;
    const data = await service.getStokBarangJadiList(
      req.user,
      Number(limit),
      Number(offset),
      gudang,
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getMutasiBarangJadiList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getMutasiBarangJadiList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getPipelinePenyelesaianSpk = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await service.getPipelinePenyelesaianSpk(
      req.user,
      startDate,
      endDate,
    );
    res.json({ success: true, data: data || {} });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getPipelinePerCabang = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res
        .status(400)
        .json({ success: false, message: "Tanggal wajib diisi." });
    }
    const data = await service.getPipelinePerCabang(
      req.user,
      startDate,
      endDate,
    );
    res.json({ success: true, data: data ?? [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getSpkVsStbjSummary = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await service.getSpkVsStbjSummary(
      req.user,
      startDate,
      endDate,
    );
    res.json({ success: true, data: data || {} });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getSpkVsStbjList = async (req, res) => {
  try {
    const { limit = 20, offset = 0, startDate, endDate } = req.query;
    const data = await service.getSpkVsStbjList(
      req.user,
      Number(limit),
      Number(offset),
      startDate,
      endDate,
    );
    res.json({ success: true, data: data ?? [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getSpkVsSjSummary = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await service.getSpkVsSjSummary(req.user, startDate, endDate);
    res.json({ success: true, data: data || {} });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getSpkVsSjList = async (req, res) => {
  try {
    const { limit = 20, offset = 0, startDate, endDate } = req.query;
    const data = await service.getSpkVsSjList(
      req.user,
      Number(limit),
      Number(offset),
      startDate,
      endDate,
    );
    res.json({ success: true, data: data ?? [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getSpkTerkirimBelumTagihSummary = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await service.getSpkTerkirimBelumTagihSummary(
      req.user,
      startDate,
      endDate,
    );
    res.json({ success: true, data: data || {} });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getSpkTerkirimBelumTagihList = async (req, res) => {
  try {
    const { limit = 20, offset = 0, startDate, endDate } = req.query;
    const data = await service.getSpkTerkirimBelumTagihList(
      req.user,
      Number(limit),
      Number(offset),
      startDate,
      endDate,
    );
    res.json({ success: true, data: data ?? [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getAchievementSummary = async (req, res) => {
  try {
    const { tahun, bulanAwal, bulanAkhir } = req.query;
    const data = await service.getAchievementSummary(
      req.user,
      tahun ? Number(tahun) : undefined,
      bulanAwal ? Number(bulanAwal) : undefined,
      bulanAkhir ? Number(bulanAkhir) : undefined,
    );
    res.status(200).json({
      success: true,
      data: data || {
        totalTarget: 0,
        totalRealisasi: 0,
        totalAch: 0,
        byDivisi: [],
        topSales: [],
        bottomSales: [],
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getAchievementMonthly = async (req, res) => {
  try {
    const { tahun } = req.query;
    const data = await service.getAchievementMonthly(
      req.user,
      tahun ? Number(tahun) : undefined,
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getGrowthYoy = async (req, res) => {
  try {
    const { tahun } = req.query;
    const data = await service.getGrowthYoy(
      req.user,
      tahun ? Number(tahun) : undefined,
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPenawaranFunnel = async (req, res) => {
  try {
    const { bulan, tahun } = req.query;
    const data = await service.getPenawaranFunnel(
      req.user,
      bulan ? Number(bulan) : undefined,
      tahun ? Number(tahun) : undefined,
    );
    res.status(200).json({
      success: true,
      data: data || { byDivisi: [], grandTotal: {} },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRealisasiPenawaranBulanan = async (req, res) => {
  try {
    const data = await service.getRealisasiPenawaranBulanan(req.user);
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getMapFunnel = async (req, res) => {
  try {
    const { bulan, tahun } = req.query;
    const data = await service.getMapFunnel(
      req.user,
      bulan ? Number(bulan) : undefined,
      tahun ? Number(tahun) : undefined,
    );
    res.status(200).json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getProyeksiVsRealisasiSummary = async (req, res) => {
  try {
    const { startDate, endDate, page, limit } = req.query;
    const data = await service.getProyeksiVsRealisasiSummary(
      req.user,
      startDate,
      endDate,
      page ? Number(page) : 1,
      limit ? Number(limit) : 20,
    );
    res.status(200).json({
      success: true,
      data: data || {
        totalMemo: 0,
        totalRealisasiMemo: 0,
        totalRealisasiAll: 0,
        gapCustomer: [],
        totalGapCount: 0,
        hasMore: false,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPipelineMenggantung = async (req, res) => {
  try {
    const { startDate, endDate, page, limit } = req.query;
    const data = await service.getPipelineMenggantung(
      req.user,
      startDate,
      endDate,
      page ? Number(page) : 1,
      limit ? Number(limit) : 20,
    );
    res.status(200).json({
      success: true,
      data: data || { totalItem: 0, totalNilai: 0, items: [], hasMore: false },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getMapSpkBelumPermintaanSummary = async (req, res) => {
  try {
    const data = await service.getMapSpkBelumPermintaanSummary(req.user);
    res.json({ success: true, data: data ?? { total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getMapSpkBelumPermintaanList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getMapSpkBelumPermintaanList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPermintaanBelumRealisasiSummary = async (req, res) => {
  try {
    const data = await service.getPermintaanBelumRealisasiSummary(req.user);
    res.json({ success: true, data: data ?? {} });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPermintaanBelumRealisasiList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getPermintaanBelumRealisasiList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPoBahanBelumDatangSummary = async (req, res) => {
  try {
    const data = await service.getPoBahanBelumDatangSummary(req.user);
    res.json({ success: true, data: data ?? { total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPoBahanBelumDatangList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getPoBahanBelumDatangList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getStokBebasSummary = async (req, res) => {
  try {
    const data = await service.getStokBebasSummary(req.user);
    res.json({ success: true, data: data ?? { total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getStokBebasList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getStokBebasList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getBufferKaosanSummary = async (req, res) => {
  try {
    const data = await service.getBufferKaosanSummary(req.user);
    res.json({ success: true, data: data ?? { total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getBufferKaosanList = async (req, res) => {
  try {
    const { limit = 20, offset = 0 } = req.query;
    const data = await service.getBufferKaosanList(
      req.user,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data: data ?? [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getOutstandingBeliSummary = async (req, res) => {
  try {
    const data = await service.getOutstandingBeliSummary(req.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getOutstandingBeliList = async (req, res) => {
  try {
    const { tab = "ATK", limit = 20, offset = 0 } = req.query;
    const data = await service.getOutstandingBeliList(
      req.user,
      tab,
      Number(limit),
      Number(offset),
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const setCatatanOutstandingBeli = async (req, res) => {
  try {
    const { tab, nomor, nourut, catatan } = req.body;
    await service.setCatatanOutstandingBeli(
      { tab, nomor, nourut, catatan },
      req.user,
    );
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const setEstimasiOutstandingBeli = async (req, res) => {
  try {
    const { tab, nomor, nourut, estimasi } = req.body;
    await service.setEstimasiOutstandingBeli(
      { tab, nomor, nourut, estimasi },
      req.user,
    );
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const setStatusOutstandingBeli = async (req, res) => {
  try {
    const { tab, nomor, nourut, status, alasan } = req.body;
    await service.setStatusOutstandingBeli(
      { tab, nomor, nourut, status, alasan },
      req.user,
    );
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const setProgressOutstandingBeli = async (req, res) => {
  try {
    const { tab, nomor, nourut, progress } = req.body;
    await service.setProgressOutstandingBeli(
      { tab, nomor, nourut, progress },
      req.user,
    );
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

const getPpicOutstandingSpk = async (req, res) => {
  try {
    const { jenis = "CORPORATE" } = req.query;
    const data = await service.getPpicOutstandingSpk(req.user, jenis);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getPoKomitmenKirimSummary = async (req, res) => {
  try {
    const { hari } = req.query;
    const data = await service.getPoKomitmenKirimSummary(req.user, { hari });
    res.status(200).json({
      success: true,
      data: data ?? {
        jmlPo: 0,
        jmlBaris: 0,
        belumDatang: 0,
        parsial: 0,
        terlambat: 0,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getPoKomitmenKirimList = async (req, res) => {
  try {
    const { hari } = req.query;
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 200);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    const data = await service.getPoKomitmenKirimList(req.user, {
      hari,
      limit,
      offset,
    });
    res
      .status(200)
      .json({ success: true, data: data ?? { items: [], total: 0 } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getUmurStokLiniSummary = async (req, res) => {
  try {
    const { jenis = "CORPORATE", kategori = "", grup = "UMUR" } = req.query;
    const data = await service.getUmurStokLiniSummary(
      req.user,
      jenis,
      kategori,
      grup,
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getUmurStokLiniList = async (req, res) => {
  try {
    const {
      jenis = "CORPORATE",
      lini = "",
      limit = 20,
      offset = 0,
      kategori = "",
      grup = "UMUR",
    } = req.query;
    const data = await service.getUmurStokLiniList(
      req.user,
      jenis,
      lini,
      Number(limit),
      Number(offset),
      kategori,
      grup,
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

const getUmurStokLiniDetail = async (req, res) => {
  try {
    const { jenis = "CORPORATE", lini = "", spk = "" } = req.query;
    const data = await service.getUmurStokLiniDetail(
      req.user,
      jenis,
      lini,
      spk,
    );
    res.json({ success: true, data: data ?? [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = {
  getSpkUrgent,
  getSaldoKas,
  getSaldoLaci,
  getPenawaranSummary,
  getPenawaranBelumSpk,
  getSpkSummary,
  getSoSummary,
  getSoAktifTrend,
  getPoBahanSisa,
  getPoBahanVsBpbSummary,
  getPenawaranBelumMap,
  getPenawaranMapSummary,
  getPenawaranBatalSummary,
  getPenawaranBatalList,
  getKunjunganSalesSummary,
  getEffectiveCallingDetail,
  getTargetCollectionSales,
  getTargetCollectionDetail,
  getPotensiSourceOptions,
  setPotensi,
  setPotensiBulk,
  batalPotensi,
  getPotensiSummary,
  getPotensiList,
  getPotensiBatalList,
  getInkasoSourceOptions,
  setInkasoBulk,
  batalInkaso,
  getInkasoDashboard,
  getInkasoBatalList,
  getPiutangDashboard,
  getPiutangOverdue,
  getPenerimaanSummary,
  getRekapInvoiceBulanan,
  getRekapSpkBelumInvoice,
  getTotalInvoiceKeseluruhan,
  getGudangBahanDashboard,
  getGudangBahanBuffer,
  getGudangBahanBarcode,
  getRealisasiPenawaranDashboard,
  getRealisasiPenawaranToMap,
  getRealisasiMapToSo,
  getRealisasiPenawaranToMapDetail,
  getRealisasiMapToSoDetail,
  getRealisasiPenawaranDetail,
  getMapVsSpkDashboard,
  getMapBelumSpk,
  getMapVsSjDashboard,
  getMapBelumKirim,
  getStatusPengirimanMapBulanan,
  getStokSlowDeadStockBahan,
  getKonversiBabaranAktual,
  getSpkBelumMkbCount,
  getAktivitasHariIni,
  getTrendSpk7Hari,
  getApprovalPendingCount,
  getCompanyPulseSummary,
  getPipelineSpkProduksi,
  getBahanKurangCount,
  getBahanKurangList,
  getSpkBelumMkbListPaged,
  getPoJasaVsBpjSummary,
  getOutstandingPoMitraSummary,
  getOutstandingPoMitraList,
  getEfisiensiBabaranSummary,
  getEfisiensiBabaranList,
  getStokAccVsMkaCount,
  getStokAccVsMkaList,
  getBarangJadiMetric,
  getStokBarangJadiList,
  getMutasiBarangJadiList,
  getPipelinePenyelesaianSpk,
  getPipelinePerCabang,
  getSpkVsStbjSummary,
  getSpkVsStbjList,
  getSpkVsSjSummary,
  getSpkVsSjList,
  getSpkTerkirimBelumTagihSummary,
  getSpkTerkirimBelumTagihList,
  getAchievementSummary,
  getGrowthYoy,
  getAchievementMonthly,
  getPenawaranFunnel,
  getRealisasiPenawaranBulanan,
  getMapFunnel,
  getProyeksiVsRealisasiSummary,
  getPipelineMenggantung,
  getMapSpkBelumPermintaanSummary,
  getMapSpkBelumPermintaanList,
  getPermintaanBelumRealisasiSummary,
  getPermintaanBelumRealisasiList,
  getPoBahanBelumDatangSummary,
  getPoBahanBelumDatangList,
  getStokBebasSummary,
  getStokBebasList,
  getBufferKaosanSummary,
  getBufferKaosanList,
  getOutstandingBeliSummary,
  getOutstandingBeliList,
  setCatatanOutstandingBeli,
  setEstimasiOutstandingBeli,
  setStatusOutstandingBeli,
  setProgressOutstandingBeli,
  getPpicOutstandingSpk,
  getPoKomitmenKirimSummary,
  getPoKomitmenKirimList,
  getUmurStokLiniSummary,
  getUmurStokLiniList,
  getUmurStokLiniDetail,
};
