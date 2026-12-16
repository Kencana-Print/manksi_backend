-- Harga include PPN yang diketik user di PO Bahan MMT.
-- NULL = tidak diketik (ditampilkan dari pod_harga x (1 + PPN)).
-- pod_harga (DPP) tetap menjadi dasar semua perhitungan.
-- Aman dijalankan sebelum atau sesudah backend baru: backend memeriksa kolom ini.
ALTER TABLE tpo_mmt_dtl
  ADD COLUMN pod_harga_inc DOUBLE NULL DEFAULT NULL AFTER pod_harga;
