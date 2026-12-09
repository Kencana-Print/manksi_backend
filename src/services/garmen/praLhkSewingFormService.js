const db = require("../../config/database");
const mpForm = require("./mutasiProduksiFormService");
const mpFormCtrl = require("../../controllers/garmen/mutasiProduksiFormController");

const JENIS_JAHIT_LIPAT = "5";

// Baris Pra-LHK yang belum jadi mutasi, untuk satu tanggal+cabang+line+SPK
const getBarisMenunggu = async ({ tanggal, cab, line, spk }) => {
  if (!tanggal || !cab || !line || !spk)
    throw new Error("Tanggal, cabang, line, dan SPK wajib diisi.");
  const [rows] = await db.query(
    `SELECT d.plsd_id AS id, d.plsd_pls_id AS plsId, d.plsd_bhn_kode AS kode,
            d.plsd_nama AS nama, d.plsd_size AS size, d.plsd_baik AS baik,
            d.plsd_bs AS bs, h.pls_leader_nama AS leader,
            h.pls_keterangan AS keterangan,
            DATE_FORMAT(h.date_create, '%H:%i') AS jam
     FROM tpralhk_sewing_hdr h
     INNER JOIN tpralhk_sewing_dtl d ON d.plsd_pls_id = h.pls_id
     WHERE h.pls_tanggal = ? AND h.pls_cab = ? AND h.pls_line = ?
       AND d.plsd_spk_nomor = ? AND h.pls_status = 'MENUNGGU'
       AND d.plsd_mph_nomor IS NULL
     ORDER BY d.plsd_id`,
    [tanggal, cab, line, spk],
  );
  return rows;
};

const kunci = (kode, size) => `${kode}|${size || ""}`;

// Gabungkan beberapa kiriman jadi satu baris per komponen + size
const gabung = (rows) => {
  const map = new Map();
  for (const r of rows) {
    const k = kunci(r.kode, r.size);
    if (!map.has(k))
      map.set(k, {
        kode: r.kode,
        nama: r.nama,
        size: r.size,
        baik: 0,
        bs: 0,
      });
    map.get(k).baik += Number(r.baik);
    map.get(k).bs += Number(r.bs);
  }
  return [...map.values()];
};

const getValidasi = async (filter) => {
  const rows = await getBarisMenunggu(filter);
  return {
    ids: rows.map((r) => r.id),
    detail: gabung(rows),
    kiriman: rows,
  };
};

// Pakai aturan yang sama dengan form Mutasi Produksi web (pending, planning,
// LHK sebelumnya). Controller dipanggil dengan res tiruan supaya aturannya
// tidak disalin ke dua tempat.
const cekSyaratMutasi = async (body) => {
  let gagal = "";
  const res = {
    status() {
      return this;
    },
    json(p) {
      if (p?.success === false) gagal = p.message;
      return this;
    },
  };
  await mpFormCtrl.cekGudangAsal({ body }, res);
  if (gagal) throw new Error(gagal);
};

const angka = (v) => {
  const n = Number(v || 0);
  if (!Number.isInteger(n) || n < 0)
    throw new Error("Jumlah harus bilangan bulat dan tidak boleh minus.");
  return n;
};

const validasi = async (data, userKode) => {
  const { tanggal, cab, line, spk, ids = [], detail = [] } = data;

  // 1. Hanya kiriman yang dilihat admin (kiriman susulan tidak ikut diam-diam)
  const semua = await getBarisMenunggu({ tanggal, cab, line, spk });
  const dipilih = new Set(ids.map(Number));
  const sumber = semua.filter((r) => dipilih.has(r.id));
  if (!dipilih.size || sumber.length !== dipilih.size)
    throw new Error("Data sudah berubah. Muat ulang halaman validasi.");

  // 2. Cocokkan angka koreksi admin dengan data leader
  const asal = gabung(sumber);
  const namaKode = new Map(asal.map((a) => [a.kode, a.nama]));
  const [sizeSpk] = await db.query(
    `SELECT spks_size FROM tspk_size WHERE spks_nomor = ?`,
    [spk],
  );
  const sizeSah = new Set([
    ...asal.map((a) => a.size),
    ...sizeSpk.map((s) => s.spks_size),
  ]);

  const terisi = new Set();
  for (const d of detail) {
    if (!namaKode.has(d.kode))
      throw new Error(`Komponen ${d.kode} tidak ada di kiriman leader.`);
    if (!sizeSah.has(d.size || ""))
      throw new Error(`Size ${d.size} tidak ada di SPK ini.`);
    const k = kunci(d.kode, d.size);
    if (terisi.has(k)) throw new Error("Ada komponen + size yang dobel.");
    terisi.add(k);
  }
  // Baris leader tidak boleh hilang; kalau memang salah, kirim dengan angka 0
  if (asal.some((a) => !terisi.has(kunci(a.kode, a.size))))
    throw new Error("Ada baris kiriman leader yang tidak disertakan.");

  // 3. Susun payload Mutasi Produksi Jahit → Lipat
  const info = await mpForm.getSpkInfo(spk);
  if (!info) throw new Error(`SPK ${spk} tidak ditemukan atau tidak aktif.`);
  const gudang = mpForm.getGudangByMutasi(cab, JENIS_JAHIT_LIPAT);

  await cekSyaratMutasi({
    nomorSpk: spk,
    gdgAsal: gudang.asal,
    ckcetak: info.xcetak === "Y",
    ckbordir: info.xbordir === "Y",
    lbldivisi: String(info.spk_divisi || ""),
  });

  const [bahan] = await db.query(
    `SELECT bhn_kode, bhn_name, bhn_satuan FROM tbahan WHERE bhn_kode IN (?)`,
    [[...namaKode.keys()]],
  );
  const infoBahan = new Map(bahan.map((b) => [b.bhn_kode, b]));

  // Sama seperti form web: planning pertama yang tampil dipilih otomatis
  const [plan] = await mpForm.getPlanningPpic(
    spk,
    JENIS_JAHIT_LIPAT,
    line,
    info.spk_tanggal,
  );

  const payload = {
    Tanggal: tanggal,
    Cab: cab,
    NomorSpk: spk,
    NamaSpk: info.spk_nama,
    TglSpk: info.spk_tanggal,
    JenisMutasi: JENIS_JAHIT_LIPAT,
    GdgAsal: gudang.asal,
    GdgTujuan: gudang.tujuan,
    Kelompok: line,
    Keterangan: String(data.keterangan || "Validasi Pra-LHK").trim(),
    QtyBerat: 0,
    Jumlah: 0, // dihitung save() dari detail
    xApv: "Y",
    PlanNomor: plan?.no_planning || "",
    PlanTanggal: plan?.tanggal || null,
    PlanJumlah: plan?.jumlah || 0,
    PlanStatus: plan?.status || "",
    Detail: detail.map((d) => ({
      kode: d.kode,
      nama: infoBahan.get(d.kode)?.bhn_name || namaKode.get(d.kode),
      satuan: infoBahan.get(d.kode)?.bhn_satuan || "",
      size: d.size || "",
      lhk: angka(d.baik),
      jumlah: angka(d.baik),
      bslini: angka(d.bsLini),
      bskainsablon: angka(d.bsSablon),
      bskain: angka(d.bsKain),
    })),
  };

  // 4. Simpan mutasi dan tandai Pra-LHK dalam SATU transaksi
  const plsIds = [...new Set(sumber.map((r) => r.plsId))];
  return mpForm.save(payload, userKode, true, async (conn, nomor) => {
    // FOR UPDATE: admin lain / tombol tolak harus menunggu transaksi ini
    const [baris] = await conn.query(
      `SELECT d.plsd_id AS id, d.plsd_pls_id AS plsId,
              d.plsd_mph_nomor AS mph, h.pls_status AS status
       FROM tpralhk_sewing_hdr h
       INNER JOIN tpralhk_sewing_dtl d ON d.plsd_pls_id = h.pls_id
       WHERE h.pls_id IN (?)
       FOR UPDATE`,
      [plsIds],
    );
    const masihBebas = baris.filter(
      (b) => dipilih.has(b.id) && !b.mph && b.status === "MENUNGGU",
    );
    if (masihBebas.length !== dipilih.size)
      throw new Error("Data sudah diproses user lain. Muat ulang.");

    await conn.query(
      `UPDATE tpralhk_sewing_dtl SET plsd_mph_nomor = ? WHERE plsd_id IN (?)`,
      [nomor, [...dipilih]],
    );

    // Dokumen jadi VALID hanya bila semua barisnya sudah jadi mutasi
    const selesai = plsIds.filter((id) =>
      baris.every((b) => b.plsId !== id || b.mph || dipilih.has(b.id)),
    );
    if (selesai.length)
      await conn.query(
        `UPDATE tpralhk_sewing_hdr
         SET pls_status = 'VALID', user_validasi = ?, date_validasi = NOW()
         WHERE pls_id IN (?)`,
        [userKode, selesai],
      );
  });
};

module.exports = { getValidasi, validasi };
