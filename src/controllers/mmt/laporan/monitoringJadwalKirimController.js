const jadwalKirimService = require('../../../services/mmt/laporan/monitoringJadwalKirimService');

const getLaporanJadwalKirim = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate) {
      return res.status(400).json({
        status: false,
        message: 'Parameter startDate dan endDate wajib diisi (YYYY-MM-DD)',
      });
    }

    const data = await jadwalKirimService.getLapJadwalKirim(startDate, endDate);

    return res.status(200).json({
      status: true,
      message: 'Berhasil mengambil data laporan jadwal kirim',
      data,
    });
  } catch (error) {
    console.error('Error getLaporanJadwalKirim:', error);
    return res.status(500).json({
      status: false,
      message: 'Terjadi kesalahan pada server',
      error: error.message,
    });
  }
};

module.exports = {
  getLaporanJadwalKirim,
};