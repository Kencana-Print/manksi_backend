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
            d.plsd_bs AS bs, d.plsd_bs_lini AS bsLini,
            d.plsd_bs_sablon AS bsSablon, d.plsd_bs_kain AS bsKain,
            d.plsd_bs_ket AS ketBs, d.plsd_permak AS permak,
            h.pls_leader_nama AS leader,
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
        bsLini: 0,
        bsSablon: 0,
        bsKain: 0,
        permak: 0,
        ketBs: [],
      });
    const m = map.get(k);
    m.baik += Number(r.baik);
    m.bs += Number(r.bs);
    m.bsLini += Number(r.bsLini);
    m.bsSablon += Number(r.bsSablon);
    m.bsKain += Number(r.bsKain);
    m.permak += Number(r.permak);
    if (r.ketBs && !m.ketBs.includes(r.ketBs)) m.ketBs.push(r.ketBs);
  }
  return [...map.values()].map((m) => ({ ...m, ketBs: m.ketBs.join("; ") }));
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

  // Planning pilihan admin; tanpa pilihan, ambil yang pertama seperti form web
  const planList = await mpForm.getPlanningPpic(
    spk,
    JENIS_JAHIT_LIPAT,
    line,
    info.spk_tanggal,
  );
  const plan =
    planList.find((p) => p.no_planning === data.planNomor) || planList[0];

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
      gantibs: angka(d.gantiBs),
      // Info saja: tidak ikut jumlah, tidak menggerakkan stok
      permak: angka(d.permak),
    })),
  };

  if (
    !payload.Detail.some(
      (d) => d.jumlah + d.bslini + d.bskainsablon + d.bskain + d.gantibs > 0,
    )
  )
    throw new Error(
      payload.Detail.some((d) => d.permak > 0)
        ? "Kiriman ini hanya berisi permak, tidak ada Baik atau BS yang bisa dimutasikan. Tolak, atau tunggu kiriman berikutnya."
        : "Semua jumlah masih 0. Tolak saja kiriman yang salah.",
    );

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

// ── Input leader (mobile) ─────────────────────────────────

const CABANG_JAHIT = ["P01", "P04"];

// Penanda jumlah hasil jahit: Badan Depan, atau Celana untuk SPK celana
const KOMPONEN_JAHIT = ["LL-000400", "LL-000443"];

// Tabel Pra-LHK latin1: karakter di luar itu (mis. emoji) membuat INSERT gagal
const teks = (v, maks) =>
  String(v || "")
    .replace(/[^\n\x20-\x7E\xA0-\xFF]/g, "")
    .trim()
    .slice(0, maks);

const cariUuid = async (uuid, userKode) => {
  const [[ada]] = await db.query(
    `SELECT pls_id AS id, user_create AS usr
     FROM tpralhk_sewing_hdr WHERE pls_uuid = ?`,
    [uuid],
  );
  if (ada && ada.usr !== userKode)
    throw new Error("ID kiriman sudah dipakai. Ulangi isian.");
  return ada ? { id: ada.id, duplikat: true } : null;
};

// Size sah = size SPK untuk komponen itu + size yang pernah masuk gudang Jahit
const sizeSahKomponen = async (spk, kode, gdgAsal, kodek) => {
  const hasil = await mpForm.loadKodeBahan(kode, spk, gdgAsal, "", kodek);
  const masuk = await mpForm.getTerimaSebelumnya(spk, gdgAsal);
  return new Set([
    ...(hasil.rows || []).map((r) => r.size || ""),
    ...masuk.filter((m) => m.kode === kode).map((m) => m.size || ""),
  ]);
};

// BS dirinci per jenis (lini, kain sablon, kain). Total BS dihitung server dari
// rincian. Kiriman lama hanya membawa total BS, jadi rinciannya 0.
const rinciBs = (d) => {
  const kosong = [d.bsLini, d.bsSablon, d.bsKain].every(
    (v) => v === undefined || v === null,
  );
  if (kosong) return { bs: angka(d.bs), lini: 0, sablon: 0, kain: 0 };
  const lini = angka(d.bsLini);
  const sablon = angka(d.bsSablon);
  const kain = angka(d.bsKain);
  return { bs: lini + sablon + kain, lini, sablon, kain };
};

const susunDetail = async (detail, gdgAsal) => {
  const terpakai = new Set();
  const cacheSpk = new Map();
  const cacheKomponen = new Map();
  const baris = [];

  for (const d of detail) {
    const spk = String(d.spk || "").trim();
    const kode = String(d.kode || "").trim();
    const size = String(d.size || "").trim();
    const baik = angka(d.baik);
    const { bs, lini, sablon, kain } = rinciBs(d);
    const permak = angka(d.permak);
    if (!baik && !bs && !permak) continue;

    if (!KOMPONEN_JAHIT.includes(kode))
      throw new Error("Komponen hasil jahit hanya Badan Depan atau Celana.");

    const k = `${spk}|${kunci(kode, size)}`;
    if (terpakai.has(k)) throw new Error("Ada komponen + size yang dobel.");
    terpakai.add(k);

    if (!cacheSpk.has(spk)) {
      const info = spk ? await mpForm.getSpkInfo(spk) : null;
      if (!info)
        throw new Error(`SPK ${spk} tidak ditemukan atau tidak aktif.`);
      cacheSpk.set(spk, info);
    }

    const kk = `${spk}|${kode}`;
    if (!cacheKomponen.has(kk)) {
      const [[bahan]] = await db.query(
        `SELECT bhn_name AS nama FROM tbahan WHERE bhn_kode = ? LIMIT 1`,
        [kode],
      );
      if (!bahan) throw new Error(`Komponen ${kode} tidak ditemukan.`);
      const sizes = await sizeSahKomponen(
        spk,
        kode,
        gdgAsal,
        cacheSpk.get(spk).spk_kodek,
      );
      cacheKomponen.set(kk, { nama: bahan.nama || "", sizes });
    }
    const komponen = cacheKomponen.get(kk);
    if (!komponen.sizes.has(size))
      throw new Error(`Size ${size || "-"} tidak ada di SPK ${spk}.`);

    baris.push([
      spk,
      kode,
      teks(komponen.nama, 100),
      size,
      baik,
      bs,
      lini,
      sablon,
      kain,
      bs ? teks(d.ketBs, 200) : "",
      permak,
    ]);
  }

  if (!baris.length) throw new Error("Belum ada jumlah yang diisi.");
  return baris;
};

const simpan = async (data, userKode) => {
  const uuid = String(data.uuid || "");
  if (!/^[0-9a-f-]{36}$/i.test(uuid))
    throw new Error("ID kiriman tidak valid.");

  // Kirim ulang setelah sinyal putus: jangan simpan dua kali
  const sudahAda = await cariUuid(uuid, userKode);
  if (sudahAda) return sudahAda;

  const { tanggal, cab, line } = data;
  if (!CABANG_JAHIT.includes(cab))
    throw new Error("Cabang tidak punya lini Jahit.");
  const [[{ hariIni }]] = await db.query(
    `SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS hariIni`,
  );
  const tgl = new Date(`${tanggal}T00:00:00Z`);
  // toISOString menolak tanggal yang tidak ada, mis. 31 Februari
  if (
    Number.isNaN(tgl.getTime()) ||
    tgl.toISOString().slice(0, 10) !== tanggal ||
    tanggal > hariIni
  )
    throw new Error("Tanggal LHK tidak valid atau melebihi hari ini.");

  const lines = await mpForm.getKelompokList("JAHIT", cab);
  if (!lines.includes(line))
    throw new Error("Line tidak terdaftar di cabang ini.");

  const nik = teks(data.leaderNik, 20);
  const nama = teks(data.leaderNama, 100);
  if (!nik || !nama) throw new Error("Nama leader wajib diisi.");

  const gudang = mpForm.getGudangByMutasi(cab, JENIS_JAHIT_LIPAT);
  const baris = await susunDetail(data.detail || [], gudang.asal);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [hdr] = await conn.query(
      `INSERT INTO tpralhk_sewing_hdr
         (pls_uuid, pls_tanggal, pls_cab, pls_line, pls_leader_nik,
          pls_leader_nama, pls_keterangan, user_create)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuid,
        tanggal,
        cab,
        line,
        nik,
        nama,
        teks(data.keterangan, 200),
        userKode,
      ],
    );
    await conn.query(
      `INSERT INTO tpralhk_sewing_dtl
         (plsd_pls_id, plsd_spk_nomor, plsd_bhn_kode, plsd_nama, plsd_size,
          plsd_baik, plsd_bs, plsd_bs_lini, plsd_bs_sablon, plsd_bs_kain,
          plsd_bs_ket, plsd_permak)
       VALUES ?`,
      [baris.map((b) => [hdr.insertId, ...b])],
    );
    await conn.commit();
    return { id: hdr.insertId, duplikat: false };
  } catch (err) {
    await conn.rollback();
    // Dua permintaan dengan ID sama datang bersamaan
    if (err.code === "ER_DUP_ENTRY") {
      const ada = await cariUuid(uuid, userKode);
      if (ada) return ada;
    }
    throw err;
  } finally {
    conn.release();
  }
};

// Kiriman satu line pada satu tanggal, untuk ditampilkan di tablet
const getKiriman = async ({ tanggal, cab, line }) => {
  if (!tanggal || !cab || !line)
    throw new Error("Tanggal, cabang, dan line wajib diisi.");
  const [rows] = await db.query(
    `SELECT h.pls_id AS id, DATE_FORMAT(h.date_create, '%H:%i') AS jam,
            h.pls_leader_nama AS leader, h.pls_status AS status,
            h.pls_alasan_tolak AS alasanTolak, d.plsd_spk_nomor AS spk,
            d.plsd_bhn_kode AS kode, d.plsd_nama AS nama, d.plsd_size AS size,
            d.plsd_baik AS baik, d.plsd_bs AS bs
     FROM tpralhk_sewing_hdr h
     INNER JOIN tpralhk_sewing_dtl d ON d.plsd_pls_id = h.pls_id
     WHERE h.pls_tanggal = ? AND h.pls_cab = ? AND h.pls_line = ?
     ORDER BY h.pls_id DESC, d.plsd_id`,
    [tanggal, cab, line],
  );
  const map = new Map();
  for (const r of rows) {
    const { id, jam, leader, status, alasanTolak, ...detail } = r;
    if (!map.has(id))
      map.set(id, { id, jam, leader, status, alasanTolak, detail: [] });
    map.get(id).detail.push(detail);
  }
  return [...map.values()];
};

module.exports = { getValidasi, validasi, simpan, getKiriman };
