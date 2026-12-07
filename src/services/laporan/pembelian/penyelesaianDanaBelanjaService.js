const db = require("../../../config/database");

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const FORMAT_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

// Sama dengan bacaSumber di uangMukaPenyelesaianService: sumber kosong atau sama
// dengan laci = kas penuh. Sumber ATM tanpa nominal ATM (data lama) = seluruh baris.
const atmBaris = (sumber, atm, total, laci) => {
  const k = String(sumber || "");
  if (!k || k === laci) return 0;
  const a = Number(atm) || 0;
  return a > 0 ? Math.min(a, total) : total;
};

const LABEL_TIPE = {
  PERMINTAAN_PEMBELIAN: "Permintaan Pembelian",
  PO_LAIN_LAIN: "PO Lain-lain",
  INSENTIF: "Insentif",
  PENGAJUAN_DANA: "Pengajuan Dana",
};
const PREFIX_MB = ["MBA", "MBK", "MBO", "MBS"];

// tkasbonitem2: jenis dibaca dari awalan bond2_link
const jenisDariLink = (link) => {
  const l = String(link || "").trim();
  if (!l) return "Manual";
  const awalan = l.substring(0, 3).toUpperCase();
  if (PREFIX_MB.includes(awalan)) return LABEL_TIPE.PERMINTAAN_PEMBELIAN;
  if (awalan === "VOU") return "Voucher Pembayaran";
  return "Lainnya";
};

// pemilik kosong = semua laci (Finance). Terisi = hanya laci milik user itu.
// Hanya PD yang sudah diselesaikan dan tidak dibatalkan; periode = tanggal penyerahan.
const getLaporan = async ({ dari, sampai, pemilik = "" }) => {
  if (!FORMAT_TANGGAL.test(String(dari || "")))
    throw new Error("Tanggal awal wajib diisi (YYYY-MM-DD).");
  if (!FORMAT_TANGGAL.test(String(sampai || "")))
    throw new Error("Tanggal akhir wajib diisi (YYYY-MM-DD).");

  const params = [dari, sampai];
  let filterPemilik = "";
  if (pemilik) {
    filterPemilik = " AND UPPER(r.rek_pemilik) = ?";
    params.push(String(pemilik).toUpperCase());
  }

  const [bons] = await db.query(
    `SELECT k.bon_nomor AS nomor,
            DATE_FORMAT(k.bon_tanggal, '%Y-%m-%d') AS tglSerah,
            k.bon_rek_kode AS laci,
            IFNULL(r.rek_nama, '') AS laciNama,
            IFNULL(r.rek_pemilik, '') AS pemilik,
            k.bon_nominal AS diserahkan,
            IFNULL(k.bon_jur_no, '') AS bkk,
            IFNULL(DATE_FORMAT(t.jur_tanggal, '%Y-%m-%d'), '') AS tglSelesai
     FROM finance.tkasbon k
     INNER JOIN tpengajuan_uang_muka_hdr h
       ON h.pum_bon_nomor = k.bon_nomor AND h.pum_jenis = 'PD'
     LEFT JOIN finance.trekening r ON r.rek_kode = k.bon_rek_kode
     LEFT JOIN finance.tjurnal t ON t.jur_no = k.bon_jur_no
     WHERE k.bon_selesai <> 0
       AND IFNULL(h.pum_status, '') <> 'BATAL'
       AND k.bon_tanggal >= ?
       AND k.bon_tanggal < DATE_ADD(?, INTERVAL 1 DAY)${filterPemilik}
     ORDER BY k.bon_tanggal, k.bon_nomor`,
    params,
  );

  const kosong = {
    jumlah: 0,
    diserahkan: 0,
    kas: 0,
    atm: 0,
    terpakai: 0,
    sisa: 0,
  };
  if (!bons.length)
    return { rows: [], perPurchasing: [], perSumber: [], total: kosong };

  const nomors = bons.map((b) => b.nomor);
  const [item1] = await db.query(
    `SELECT bond_nomor AS nomor, bond_nourut AS nourut, bond_nama AS uraian,
            IFNULL(bond_ref_tipe, '') AS tipe, IFNULL(bond_ref_nomor, '') AS ref,
            bond_qty_realisasi AS qty, bond_nominal_realisasi AS harga,
            bond_sumber_rek_kode AS sumber, bond_atm_nominal AS atm
     FROM finance.tkasbonitem
     WHERE bond_nomor IN (?) AND bond_verified <> 0
     ORDER BY bond_nomor, bond_nourut`,
    [nomors],
  );
  const [item2] = await db.query(
    `SELECT bond2_nomor AS nomor, bond2_nourut AS nourut, bond2_nama AS uraian,
            IFNULL(bond2_link, '') AS ref,
            bond2_qty_realisasi AS qty, bond2_nominal_realisasi AS harga,
            bond2_sumber_rek_kode AS sumber, bond2_atm_nominal AS atm
     FROM finance.tkasbonitem2
     WHERE bond2_nomor IN (?) AND bond2_verified <> 0
     ORDER BY bond2_nomor, bond2_nourut`,
    [nomors],
  );
  const [itemGa] = await db.query(
    `SELECT d.pmd_bon AS nomor, d.pmd_nourut AS nourut, d.pmd_nama AS uraian,
            h.pmt_pjh_nomor AS ref,
            d.pmd_qty_buyed AS qty, d.pmd_nilai_buyed AS harga,
            d.pmd_sumber_rek_kode AS sumber, d.pmd_atm_nominal AS atm
     FROM ga2.tpermintaan_dtl d
     INNER JOIN ga2.tpermintaan_hdr h ON h.pmt_nomor = d.pmd_pmt_nomor
     WHERE d.pmd_bon IN (?) AND d.pmd_verified_buyed <> 0
     ORDER BY d.pmd_bon, d.pmd_nourut`,
    [nomors],
  );

  const peta = new Map(
    bons.map((b) => [
      b.nomor,
      { ...b, diserahkan: Number(b.diserahkan) || 0, items: [] },
    ]),
  );
  const tambah = (nomor, it, jenis) => {
    const b = peta.get(nomor);
    if (!b) return;
    const qty = Number(it.qty) || 0;
    const harga = Number(it.harga) || 0;
    const total = r2(qty * harga);
    if (!(total > 0)) return; // aturan simpan: hanya baris terverifikasi bertotal > 0
    const atm = r2(atmBaris(it.sumber, it.atm, total, b.laci));
    b.items.push({
      ref: it.ref || "",
      uraian: it.uraian || "",
      jenis,
      qty,
      harga,
      total,
      sumber: atm > 0 ? it.sumber : "Kas",
      kas: r2(total - atm),
      atm,
    });
  };
  for (const r of item1)
    tambah(r.nomor, r, LABEL_TIPE[r.tipe] || r.tipe || "Manual");
  for (const r of item2) tambah(r.nomor, r, jenisDariLink(r.ref));
  for (const r of itemGa) tambah(r.nomor, r, LABEL_TIPE.PENGAJUAN_DANA);

  const rows = [...peta.values()].map((b) => {
    const kas = r2(b.items.reduce((s, i) => s + i.kas, 0));
    const atm = r2(b.items.reduce((s, i) => s + i.atm, 0));
    const terpakai = r2(kas + atm);
    return { ...b, kas, atm, terpakai, sisa: r2(b.diserahkan - terpakai) };
  });

  const akumulasi = (m, key, init, r) => {
    const x = m.get(key) || { ...init, ...kosong };
    x.jumlah += 1;
    x.diserahkan = r2(x.diserahkan + (r.diserahkan || 0));
    x.kas = r2(x.kas + r.kas);
    x.atm = r2(x.atm + r.atm);
    x.terpakai = r2(x.terpakai + r.terpakai);
    x.sisa = r2(x.sisa + (r.sisa || 0));
    m.set(key, x);
  };

  const perPurchasing = new Map();
  const perSumber = new Map(); // jumlah = jumlah baris item, bukan jumlah PD
  const total = { ...kosong };
  for (const b of rows) {
    akumulasi(
      perPurchasing,
      `${b.pemilik}|${b.laci}`,
      { pemilik: b.pemilik, laci: b.laci, laciNama: b.laciNama },
      b,
    );
    for (const i of b.items)
      akumulasi(
        perSumber,
        i.jenis,
        { jenis: i.jenis },
        { kas: i.kas, atm: i.atm, terpakai: i.total },
      );
    akumulasi(new Map(), "", {}, b); // tidak dipakai; total dihitung di bawah
    total.jumlah += 1;
    total.diserahkan = r2(total.diserahkan + b.diserahkan);
    total.kas = r2(total.kas + b.kas);
    total.atm = r2(total.atm + b.atm);
    total.terpakai = r2(total.terpakai + b.terpakai);
    total.sisa = r2(total.sisa + b.sisa);
  }

  return {
    rows,
    perPurchasing: [...perPurchasing.values()],
    perSumber: [...perSumber.values()],
    total,
  };
};

module.exports = { getLaporan };
