const db = require("../../../config/database");
const { validasiPeriode } = require("../../spanduk/lhk/lhkCommon");

// Laporan Monitoring Penggajian Mingguan (P02): satu baris per minggu (Senin-Minggu,
// berdasar TANGGAL AKHIR dokumen), menunjukkan tahap mana yang sudah/belum selesai.
// Hanya membaca: tupah_periode, tinsentif_spv, tupah_pengajuan, tupah_pengajuan_dtl.
const CABANG = "P02";
const DIVISI = ["CETAK", "JAHIT", "LIPAT", "QUIRING"];
const HARI_MS = 86400000;
const MAKS_HARI = 400;

const angka = (v) => Math.round((Number(v) || 0) * 100) / 100;

const galat = (pesan) => {
  const e = new Error(pesan);
  e.status = 400;
  return e;
};

const jumlahHari = (awal, akhir) => {
  const [y1, m1, d1] = awal.split("-").map(Number);
  const [y2, m2, d2] = akhir.split("-").map(Number);
  return (
    Math.round(
      (Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / HARI_MS,
    ) + 1
  );
};

const tambahHari = (tgl, n) => {
  const [y, m, d] = tgl.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

// Senin dari minggu yang memuat tanggal itu
const seninDari = (tgl) => {
  const [y, m, d] = tgl.split("-").map(Number);
  const hari = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Minggu
  return tambahHari(tgl, -((hari + 6) % 7));
};

const urutanTerbaik = (a, b, statusUtama) => {
  const sa = a.Status === statusUtama ? 1 : 0;
  const sb = b.Status === statusUtama ? 1 : 0;
  return sb - sa || b.Id - a.Id;
};

const getMonitoringPenggajian = async (tglAwal, tglAkhir) => {
  validasiPeriode(tglAwal, tglAkhir);
  if (jumlahHari(tglAwal, tglAkhir) > MAKS_HARI) {
    throw galat(`Rentang tanggal maksimal ${MAKS_HARI} hari.`);
  }

  const [periode] = await db.query(
    `SELECT upr_id AS Id, upr_nomor AS Nomor, upr_divisi AS Divisi,
            upr_status AS Status,
            DATE_FORMAT(upr_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(upr_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            upr_total_netto AS Netto
     FROM tupah_periode
     WHERE upr_pab_kode = ? AND upr_divisi IN (?)
       AND upr_tgl_akhir >= ? AND upr_tgl_akhir <= ?`,
    [CABANG, DIVISI, tglAwal, tglAkhir],
  );

  const [insentif] = await db.query(
    `SELECT isp_id AS Id, isp_nomor AS Nomor, isp_nama AS Nama,
            isp_status AS Status,
            DATE_FORMAT(isp_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(isp_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            isp_terima AS Terima
     FROM tinsentif_spv
     WHERE isp_pab_kode = ? AND isp_tgl_akhir >= ? AND isp_tgl_akhir <= ?`,
    [CABANG, tglAwal, tglAkhir],
  );

  const [pengajuan] = await db.query(
    `SELECT upg_id AS Id, upg_nomor AS Nomor, upg_status AS Status,
            DATE_FORMAT(upg_tgl_awal, '%Y-%m-%d') AS TglAwal,
            DATE_FORMAT(upg_tgl_akhir, '%Y-%m-%d') AS TglAkhir,
            upg_total_transfer AS Transfer
     FROM tupah_pengajuan
     WHERE upg_pab_kode = ? AND upg_tgl_akhir >= ? AND upg_tgl_akhir <= ?`,
    [CABANG, tglAwal, tglAkhir],
  );

  // Selisih snapshot pengajuan vs netto Upah Borongan saat ini (hanya yang sudah beku)
  const selisihPengajuan = new Map();
  const beku = pengajuan.filter((p) =>
    ["MENUNGGU", "DISETUJUI", "DIKIRIM"].includes(p.Status),
  );
  if (beku.length > 0) {
    const [dtl] = await db.query(
      `SELECT d.ugd_upg_id AS UpgId, d.ugd_transfer AS Transfer,
              p.upr_total_netto AS Netto
       FROM tupah_pengajuan_dtl d
       LEFT JOIN tupah_periode p ON p.upr_id = d.ugd_upr_id
       WHERE d.ugd_upg_id IN (?)`,
      [beku.map((p) => p.Id)],
    );
    for (const r of dtl) {
      const sel = angka(r.Transfer) - angka(r.Netto);
      selisihPengajuan.set(
        r.UpgId,
        angka((selisihPengajuan.get(r.UpgId) || 0) + sel),
      );
    }
  }

  const minggu = new Map();
  const ambil = (tglAkhirDok) => {
    const kunci = seninDari(tglAkhirDok);
    if (!minggu.has(kunci)) {
      minggu.set(kunci, { periode: [], insentif: [], pengajuan: [] });
    }
    return minggu.get(kunci);
  };
  periode.forEach((r) => ambil(r.TglAkhir).periode.push(r));
  insentif.forEach((r) => ambil(r.TglAkhir).insentif.push(r));
  pengajuan.forEach((r) => ambil(r.TglAkhir).pengajuan.push(r));

  const hasil = [];
  for (const [senin, isi] of minggu) {
    const kurang = [];
    const perDivisi = {};
    let nettoTotal = 0;

    for (const dv of DIVISI) {
      const daftar = isi.periode.filter((p) => p.Divisi === dv);
      if (daftar.length === 0) {
        perDivisi[dv] = null;
        kurang.push(`${dv}: belum dibuat`);
        continue;
      }
      daftar.sort((a, b) => urutanTerbaik(a, b, "FINAL"));
      const p = daftar[0];
      perDivisi[dv] = {
        Id: p.Id,
        Nomor: p.Nomor,
        Status: p.Status,
        TglAwal: p.TglAwal,
        TglAkhir: p.TglAkhir,
        Netto: angka(p.Netto),
        Banyak: daftar.length,
      };
      if (p.Status === "FINAL") {
        nettoTotal += angka(p.Netto);
      } else {
        kurang.push(`${dv}: ${p.Status}`);
      }
    }

    const finalIns = isi.insentif.filter((i) => i.Status === "FINAL").length;
    const terimaIns = isi.insentif.reduce((a, i) => a + angka(i.Terima), 0);
    if (isi.insentif.length === 0) {
      kurang.push("INSENTIF SPV: belum dibuat");
    } else if (finalIns < isi.insentif.length) {
      kurang.push(
        `INSENTIF SPV: ${isi.insentif.length - finalIns} belum FINAL`,
      );
    }

    let peng = null;
    if (isi.pengajuan.length > 0) {
      isi.pengajuan.sort((a, b) => {
        const ba = a.Status === "BATAL" ? 0 : 1;
        const bb = b.Status === "BATAL" ? 0 : 1;
        return bb - ba || b.Id - a.Id;
      });
      const p = isi.pengajuan[0];
      peng = {
        Id: p.Id,
        Nomor: p.Nomor,
        Status: p.Status,
        TglAwal: p.TglAwal,
        TglAkhir: p.TglAkhir,
        Transfer: angka(p.Transfer),
        Selisih: selisihPengajuan.has(p.Id) ? selisihPengajuan.get(p.Id) : null,
        Banyak: isi.pengajuan.length,
      };
      if (p.Status !== "DIKIRIM") {
        kurang.push(`PENGAJUAN: ${p.Status}`);
      }
    } else {
      kurang.push("PENGAJUAN: belum dibuat");
    }

    hasil.push({
      Minggu: senin,
      MingguAkhir: tambahHari(senin, 6),
      Divisi: perDivisi,
      NettoFinal: angka(nettoTotal),
      Insentif: {
        Jumlah: isi.insentif.length,
        Final: finalIns,
        Terima: angka(terimaIns),
        Daftar: isi.insentif
          .sort((a, b) => a.Nama.localeCompare(b.Nama))
          .map((i) => ({
            Nomor: i.Nomor,
            Nama: i.Nama,
            Status: i.Status,
            Terima: angka(i.Terima),
          })),
      },
      Pengajuan: peng,
      Kurang: kurang,
      Selesai: kurang.length === 0,
    });
  }

  hasil.sort((a, b) => (a.Minggu < b.Minggu ? 1 : -1));
  return hasil;
};

module.exports = { getMonitoringPenggajian };
