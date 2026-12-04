const pool = require('../src/config/database');

async function migrate() {
  const [cols] = await pool.query('SHOW COLUMNS FROM tgarmenminta_hdr');
  const hasMintaKe = cols.some(c => c.Field === 'min_mintake');

  if (hasMintaKe) {
    console.log('Column tgarmenminta_hdr.min_mintake already exists. Skipping.');
  } else {
    console.log('Adding tgarmenminta_hdr.min_mintake...');
    await pool.query(
      'ALTER TABLE tgarmenminta_hdr ADD COLUMN min_mintake VARCHAR(10) NULL DEFAULT NULL AFTER min_cab'
    );
    console.log('Column tgarmenminta_hdr.min_mintake added.');
  }

  const [verify] = await pool.query(
    "SHOW COLUMNS FROM tgarmenminta_hdr LIKE 'min_mintake'"
  );
  console.log(verify);
  pool.end();
}

migrate().catch(e => {
  console.error(e);
  pool.end();
});
