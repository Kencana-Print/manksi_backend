const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DIR = path.join(process.cwd(), "public", "updates");
const META = path.join(DIR, "versi.json");

// sha256 dihitung sekali per berkas (kunci: ukuran + waktu ubah)
const cacheHash = new Map();

const hitungSha256 = (berkas) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(berkas)
      .on("data", (d) => hash.update(d))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });

// Nama berkas hanya dari versi.json (ditulis admin), tidak pernah dari request.
const bacaRilis = async () => {
  let meta;
  try {
    const mentah = await fs.promises.readFile(META, "utf8");
    meta = JSON.parse(mentah.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  const nama = path.basename(String(meta.berkas || ""));
  if (!nama.toLowerCase().endsWith(".apk")) return null;
  if (!Number.isInteger(meta.versionCode)) return null;
  const berkas = path.join(DIR, nama);
  let stat;
  try {
    stat = await fs.promises.stat(berkas);
  } catch {
    return null;
  }
  return { meta, berkas, stat };
};

const getInfo = async () => {
  const rilis = await bacaRilis();
  if (!rilis) return null;
  const { meta, berkas, stat } = rilis;
  const kunci = `${berkas}:${stat.size}:${stat.mtimeMs}`;
  if (!cacheHash.has(kunci)) {
    cacheHash.clear();
    cacheHash.set(kunci, await hitungSha256(berkas));
  }
  return {
    versionCode: meta.versionCode,
    versionName: String(meta.versionName || ""),
    wajib: meta.wajib === true,
    catatan: String(meta.catatan || ""),
    ukuran: stat.size,
    sha256: cacheHash.get(kunci),
  };
};

const getBerkas = async () => {
  const rilis = await bacaRilis();
  return rilis
    ? { berkas: rilis.berkas, nama: path.basename(rilis.berkas) }
    : null;
};

module.exports = { getInfo, getBerkas };
