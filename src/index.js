const express = require("express");
const cors = require("cors");
require("dotenv").config();
const path = require("path");
const axios = require("axios");
const https = require("https");
const fs = require("fs");
const http = require("http");
const { initSocket } = require("./socket");

const authRoutes = require("./routes/authRoute");
const lookupRoutes = require("./routes/lookupRoutes");

// ── Dashboard ──
const dashboardRoutes = require("./routes/dashboard/dashboardRoutes");
const dashboardDireksiRoutes = require("./routes/dashboard/dashboardDireksiRoutes");
const aiChatRoutes = require("./routes/aiChat/aiChatRoutes");

// Master Routes
const bahanRoutes = require("./routes/master/bahanRoutes");
const jenisBahanRoutes = require("./routes/master/jenisBahanRoutes");
const warnaBahanRoutes = require("./routes/master/warnaBahanRoutes");
const gramasiBahanRoutes = require("./routes/master/gramasiBahanRoutes");
const settingBahanRoutes = require("./routes/master/settingBahanRoutes");
const garmenBrgRoutes = require("./routes/master/garmenBrgRoutes");
const accesoriesRoutes = require("./routes/master/accesoriesRoutes");
const accBarangRoutes = require("./routes/master/accBarangRoutes");
const accWarnaRoutes = require("./routes/master/accWarnaRoutes");
const accUkuranRoutes = require("./routes/master/accUkuranRoutes");
const accKetRoutes = require("./routes/master/accKetRoutes");
const sparepartRoutes = require("./routes/master/sparepartRoutes");
const obatRoutes = require("./routes/master/obatRoutes");
const komponenRoutes = require("./routes/master/komponenRoutes");
const komponenSpkRoutes = require("./routes/master/komponenSpkRoutes");
const komponenSpkFormRoutes = require("./routes/master/komponenSpkFormRoutes");
const stdOutputRoutes = require("./routes/master/stdOutputRoutes");
const supplierRoutes = require("./routes/master/supplierRoutes");
const barangGarmenRoutes = require("./routes/master/barangGarmenRoutes");
const jenisBarangRoutes = require("./routes/master/jenisBarangRoutes");
const customerRoutes = require("./routes/master/customerRoutes");
const jenisOrderRoutes = require("./routes/master/jenisOrderRoutes");
const smvRoutes = require("./routes/master/smvRoutes");
const uomRoutes = require("./routes/master/uomRoutes");
const uomFormRoutes = require("./routes/master/uomFormRoutes");
const tarifUpahRoutes = require("./routes/master/tarifUpahRoutes");
const tarifUpahFormRoutes = require("./routes/master/tarifUpahFormRoutes");
const nilaiQcRoutes = require("./routes/master/nilaiQcRoutes");
const nilaiQcFormRoutes = require("./routes/master/nilaiQcFormRoutes");
const kapasitasMingguanRoutes = require("./routes/master/kapasitasMingguanRoutes");
const salesRoutes = require("./routes/master/salesRoutes");
const masterCostCenterRoutes = require("./routes/master/costCenterRoutes");
const masterAccountRoutes = require("./routes/master/accountRoutes");
const masterKelompokRoutes = require("./routes/master/kelompokRoutes");
const masterJenisPembayaranRoutes = require("./routes/master/jenisPembayaranRoutes");
const bapProduksiRoutes = require("./routes/master/bapProduksiRoutes");
const bapProduksiFormRoutes = require("./routes/master/bapProduksiFormRoutes");
const complainCustomerRoutes = require("./routes/master/complainCustomerRoutes");
const complainCustomerFormRoutes = require("./routes/master/complainCustomerFormRoutes");
const kendalaRoutes = require("./routes/master/kendalaRoutes");
const kendalaFormRoutes = require("./routes/master/kendalaFormRoutes");

// PPIC Routes
const proofRoutes = require("./routes/ppic/proofRoutes");
const proofFormRoutes = require("./routes/ppic/proofFormRoutes");
const bastRoutes = require("./routes/garmen/bastRoutes");
const spkPpicRoutes = require("./routes/ppic/spkRoutes");
const spkPpicFormRoutes = require("./routes/ppic/spkFormRoutes");
const planningSpkRoutes = require("./routes/ppic/planningSpkRoutes");
const planningSpkFormRoutes = require("./routes/ppic/planningSpkFormRoutes");
const penjadwalanPpicRoutes = require("./routes/ppic/penjadwalanPpicRoutes");
const penjadwalanPpicFormRoutes = require("./routes/ppic/penjadwalanPpicFormRoutes");
const lhkMarkerRoutes = require("./routes/ppic/lhkMarkerRoutes");
const lhkMarkerFormRoutes = require("./routes/ppic/lhkMarkerFormRoutes");
const konfirmasiPraOrderRoutes = require("./routes/ppic/konfirmasiPraOrderRoutes");

// Spanduk Routes
const spandukMasterBahanRoutes = require("./routes/spanduk/daftar/masterBahanRoutes");
const spandukBahanPenolongRoutes = require("./routes/spanduk/daftar/bahanPenolongRoutes");
const spandukToleransiRoutes = require("./routes/spanduk/daftar/toleransiRoutes");
const spandukHargaObatRoutes = require("./routes/spanduk/daftar/hargaObatRoutes");
const masterBsRoutes = require("./routes/master/masterBsRoutes");
const spandukLhkDesignRoutes = require("./routes/spanduk/lhk/lhkDesignRoutes");
const spandukLhkDesignFormRoutes = require("./routes/spanduk/lhk/lhkDesignFormRoutes");
const spandukLhkHapusPlankanRoutes = require("./routes/spanduk/lhk/lhkHapusPlankanRoutes");
const spandukLhkHapusPlankanFormRoutes = require("./routes/spanduk/lhk/lhkHapusPlankanFormRoutes");
const spandukLhkAfdrukRoutes = require("./routes/spanduk/lhk/lhkAfdrukRoutes");
const spandukLhkAfdrukFormRoutes = require("./routes/spanduk/lhk/lhkAfdrukFormRoutes");
const spandukLhkTintaRoutes = require("./routes/spanduk/lhk/lhkTintaRoutes");
const spandukLhkTintaFormRoutes = require("./routes/spanduk/lhk/lhkTintaFormRoutes");
const spandukLhkCetakRoutes = require("./routes/spanduk/lhk/lhkCetakRoutes");
const spandukLhkCetakFormRoutes = require("./routes/spanduk/lhk/lhkCetakFormRoutes");
const spandukLhkQuiringRoutes = require("./routes/spanduk/lhk/lhkQuiringRoutes");
const spandukLhkQuiringFormRoutes = require("./routes/spanduk/lhk/lhkQuiringFormRoutes");
const spandukLhkJahitRoutes = require("./routes/spanduk/lhk/lhkJahitRoutes");
const spandukLhkJahitFormRoutes = require("./routes/spanduk/lhk/lhkJahitFormRoutes");
const spandukLhkLipatRoutes = require("./routes/spanduk/lhk/lhkLipatRoutes");
const spandukLhkLipatFormRoutes = require("./routes/spanduk/lhk/lhkLipatFormRoutes");
const spandukLhkProofRoutes = require("./routes/spanduk/lhk/lhkProofRoutes");
const spandukLhkProofFormRoutes = require("./routes/spanduk/lhk/lhkProofFormRoutes");
const spandukLhkKoliRoutes = require("./routes/spanduk/lhk/lhkKoliRoutes");
const spandukLhkKoliFormRoutes = require("./routes/spanduk/lhk/lhkKoliFormRoutes");
const spandukLhkBsRoutes = require("./routes/spanduk/lhk/lhkBsRoutes");
const spandukLhkBsFormRoutes = require("./routes/spanduk/lhk/lhkBsFormRoutes");
const spandukBastMapRoutes = require("./routes/spanduk/bastMapSpandukRoutes");
const spandukBastMapFormRoutes = require("./routes/spanduk/bastMapSpandukFormRoutes");
const mutasiMarketingSpandukRoutes = require("./routes/spanduk/mutasiMarketingSpandukRoutes");
const mutasiMarketingSpandukFormRoutes = require("./routes/spanduk/mutasiMarketingSpandukFormRoutes");
const spandukPemakaianBahanRoutes = require("./routes/spanduk/pemakaianBahanRoutes");
const spandukInputQcRoutes = require("./routes/spanduk/inputQcRoutes");
const spandukInputQcFormRoutes = require("./routes/spanduk/inputQcFormRoutes");
const spandukPemakaianBahanFormRoutes = require("./routes/spanduk/pemakaianBahanFormRoutes");
const upahBoronganRoutes = require("./routes/spanduk/upahBoronganRoutes");
const upahBoronganFormRoutes = require("./routes/spanduk/upahBoronganFormRoutes");
const insentifSpvRoutes = require("./routes/spanduk/insentifSpvRoutes");
const pengajuanGajiBoronganRoutes = require("./routes/spanduk/pengajuanGajiBoronganRoutes");

// Garmen Routes
const mintaBahanRoutes = require("./routes/garmen/mintaBahanRoutes");
const realisasiBahanRoutes = require("./routes/garmen/realisasiBahanRoutes");
const realisasiBahanFormRoutes = require("./routes/garmen/realisasiBahanFormRoutes");
const permintaanPembelianBahanRoutes = require("./routes/garmen/permintaanPembelianBahanRoutes");
const permintaanPembelianBahanFormRoutes = require("./routes/garmen/permintaanPembelianBahanFormRoutes");
const returBahanRoutes = require("./routes/garmen/returBahanRoutes");
const returBahanFormRoutes = require("./routes/garmen/returBahanFormRoutes");
const approveReturBahanRoutes = require("./routes/garmen/approveReturBahanRoutes");
const approveReturBahanFormRoutes = require("./routes/garmen/approveReturBahanFormRoutes");
const koreksiStokBahanRoutes = require("./routes/garmen/koreksiStokBahanRoutes");
const koreksiStokBahanFormRoutes = require("./routes/garmen/koreksiStokBahanFormRoutes");
const qcBahanRoutes = require("./routes/garmen/qcBahanRoutes");
const qcBahanFormRoutes = require("./routes/garmen/qcBahanFormRoutes");
const bpbBahanRoutes = require("./routes/garmen/bpbBahanRoutes");
const bpbBahanFormRoutes = require("./routes/garmen/bpbBahanFormRoutes");
const returBeliBahanRoutes = require("./routes/garmen/returBeliBahanRoutes");
const returBeliBahanFormRoutes = require("./routes/garmen/returBeliBahanFormRoutes");
const returQcFormRoutes = require("./routes/garmen/returQcFormRoutes");
const pembuatanBarcodeBahanRoutes = require("./routes/garmen/pembuatanBarcodeBahanRoutes");
const cetakBarcodeBahanRoutes = require("./routes/garmen/cetakBarcodeBahanRoutes");
const cetakBarcodeBahanFormRoutes = require("./routes/garmen/cetakBarcodeBahanFormRoutes");
const pembuatanBarcodeBahanFormRoutes = require("./routes/garmen/pembuatanBarcodeBahanFormRoutes");

const cetakBarcodeKaosanRoutes = require("./routes/garmen/cetakBarcodeKaosanRoutes");
const cetakBarcodeKaosanFormRoutes = require("./routes/garmen/cetakBarcodeKaosanFormRoutes");
const cetakBarcodeKoliRoutes = require("./routes/garmen/cetakBarcodeKoliRoutes");
const cetakBarcodeKoliFormRoutes = require("./routes/garmen/cetakBarcodeKoliFormRoutes");
const stbjRoutes = require("./routes/garmen/stbjRoutes");
const stbjFormRoutes = require("./routes/garmen/stbjFormRoutes");
const cetakBkbjRoutes = require("./routes/garmen/cetakBkbjRoutes");
const koreksiStokBarangJadiRoutes = require("./routes/garmen/koreksiStokBarangJadiRoutes");
const koreksiStokBarangJadiFormRoutes = require("./routes/garmen/koreksiStokBarangJadiFormRoutes");

const mintaBarangRoutes = require("./routes/garmen/mintaBarangRoutes");
const mintaBarangFormRoutes = require("./routes/garmen/mintaBarangFormRoutes");
const realisasiBarangRoutes = require("./routes/garmen/realisasiBarangRoutes");
const realisasiBarangFormRoutes = require("./routes/garmen/realisasiBarangFormRoutes");
const returBarangRoutes = require("./routes/garmen/returBarangRoutes");
const returBarangFormRoutes = require("./routes/garmen/returBarangFormRoutes");
const approveReturBarangRoutes = require("./routes/garmen/approveReturBarangRoutes");
const koreksiStokBarangRoutes = require("./routes/garmen/koreksiStokBarangRoutes");
const koreksiStokFormRoutes = require("./routes/garmen/koreksiStokBarangFormRoutes");
const permintaanPembelianRoutes = require("./routes/garmen/permintaanPembelianRoutes");
const permintaanPembelianFormRoutes = require("./routes/garmen/permintaanPembelianFormRoutes");
const mutasiOutBarangRoutes = require("./routes/garmen/mutasiOutBarangRoutes");
const mutasiOutBarangFormRoutes = require("./routes/garmen/mutasiOutBarangFormRoutes");
const mutasiInBarangRoutes = require("./routes/garmen/mutasiInBarangRoutes");
const poNonBahanRoutes = require("./routes/garmen/poNonBahanRoutes");
const poNonBahanFormRoutes = require("./routes/garmen/poNonBahanFormRoutes");
const bpbNonBahanRoutes = require("./routes/garmen/bpbNonBahanRoutes");
const bpbNonBahanFormRoutes = require("./routes/garmen/bpbNonBahanFormRoutes");
const returPembelianBarangRoutes = require("./routes/garmen/returPembelianBarangRoutes");
const returPembelianFormRoutes = require("./routes/garmen/returPembelianFormRoutes");

const poJasaRoutes = require("./routes/garmen/poJasaRoutes");
const poJasaFormRoutes = require("./routes/garmen/poJasaFormRoutes");
const approvePoJasaRoutes = require("./routes/garmen/approvePoJasaRoutes");
const bpbJasaRoutes = require("./routes/garmen/bpbJasaRoutes");
const bpbJasaFormRoutes = require("./routes/garmen/bpbJasaFormRoutes");

const mkaGarmenRoutes = require("./routes/garmen/mkaRoutes");
const mkaFormRoutes = require("./routes/garmen/mkaFormRoutes");
const spkGudangRoutes = require("./routes/garmen/spkGudangRoutes");
const spkGudangFormRoutes = require("./routes/garmen/spkGudangFormRoutes");
const permintaanMarkerRoutes = require("./routes/garmen/permintaanMarkerRoutes");
const permintaanMarkerFormRoutes = require("./routes/garmen/permintaanMarkerFormRoutes");
const maklonBarangRoutes = require("./routes/garmen/maklonBarangRoutes");
const maklonBarangFormRoutes = require("./routes/garmen/maklonBarangFormRoutes");
const sjHasilMakloonRoutes = require("./routes/garmen/sjHasilMakloonRoutes");
const maklonTerimaRoutes = require("./routes/garmen/maklonTerimaRoutes");

const poInternalMapRoutes = require("./routes/garmen/poInternalMapRoutes");
const poInternalMapSjRoutes = require("./routes/garmen/poInternalMapSjRoutes");
const approveSjRoutes = require("./routes/garmen/poInternalMapApproveRoutes");
const poInternalSpkRoutes = require("./routes/garmen/poInternalSpkRoutes");
const poInternalSpkFormRoutes = require("./routes/garmen/poInternalSpkFormRoutes");
const sjPoInternalSpkRoutes = require("./routes/garmen/sjPoInternalSpkRoutes");
const sjPoInternalSpkFormRoutes = require("./routes/garmen/sjPoInternalSpkFormRoutes");
const approvePoInternalSpkRoutes = require("./routes/garmen/approvePoInternalSpkRoutes");
const approvePoInternalSpkFormRoutes = require("./routes/garmen/approvePoInternalSpkFormRoutes");
const inputPlanningSpkRoutes = require("./routes/garmen/inputPlanningSpkRoutes");
const inputPlanningSpkFormRoutes = require("./routes/garmen/inputPlanningSpkFormRoutes");
const planningPerTanggalRoutes = require("./routes/garmen/planningPerTanggalRoutes");
const planSpkVsRealisasiRoutes = require("./routes/garmen/planSpkVsRealisasiRoutes");
const mutasiProduksiRoutes = require("./routes/garmen/mutasiProduksiRoutes");
const mutasiProduksiFormRoutes = require("./routes/garmen/mutasiProduksiFormRoutes");
const praLhkSewingRoutes = require("./routes/garmen/praLhkSewingRoutes");
const pemakaianObatRoutes = require("./routes/garmen/pemakaianObatRoutes");
const pemakaianObatFormRoutes = require("./routes/garmen/pemakaianObatFormRoutes");
const soDtfRoutes = require("./routes/garmen/soDtfRoutes");
const lhkSoDtfRoutes = require("./routes/garmen/lhkSoDtfRoutes");
const lhkSoDtfFormRoutes = require("./routes/garmen/lhkSoDtfFormRoutes");
const poPaperprintRoutes = require("./routes/garmen/poPaperprintRoutes");
const poPaperprintFormRoutes = require("./routes/garmen/poPaperprintFormRoutes");
const poDtfRoutes = require("./routes/garmen/poDtfRoutes");
const poDtfFormRoutes = require("./routes/garmen/poDtfFormRoutes");

const lhkPolaRoutes = require("./routes/garmen/lhkPolaRoutes");
const lhkPolaFormRoutes = require("./routes/garmen/lhkPolaFormRoutes");

// Gudang Routes
const validasiTerimaStbjRoutes = require("./routes/gudang/validasiTerimaStbjRoutes");
const validasiTerimaStbjFormRoutes = require("./routes/gudang/validasiTerimaStbjFormRoutes");
const koreksiFgRoutes = require("./routes/gudang/koreksiFgRoutes");
const koreksiFgFormRoutes = require("./routes/gudang/koreksiFgFormRoutes");

// Pembelian Routes
const mkbRoutes = require("./routes/pembelian/mkbRoutes");
const mkbFormRoutes = require("./routes/pembelian/mkbFormRoutes");
const poBahanRoutes = require("./routes/pembelian/poBahanRoutes");
const poBahanFormRoutes = require("./routes/pembelian/poBahanFormRoutes");
const poExternalGarmenRoutes = require("./routes/pembelian/poExternalGarmenRoutes");
const poExternalGarmenFormRoutes = require("./routes/pembelian/poExternalGarmenFormRoutes");
const uangMukaRoutes = require("./routes/pembelian/uangMukaRoutes");
const pengajuanUangMukaRoutes = require("./routes/pembelian/pengajuanUangMukaRoutes");
const uangMukaRealisasiRoutes = require("./routes/pembelian/uangMukaRealisasiRoutes");
const uangMukaPenyelesaianRoutes = require("./routes/pembelian/uangMukaPenyelesaianRoutes");
const pengajuanTransferRoutes = require("./routes/pembelian/pengajuanTransferRoutes");
const pengajuanTransferFormRoutes = require("./routes/pembelian/pengajuanTransferFormRoutes");
const inputFakturVoucherRoutes = require("./routes/pembelian/inputFakturVoucherRoutes");
const tindakLanjutQcRoutes = require("./routes/pembelian/tindakLanjutQcRoutes");

// Penjualan Routes
const mppbRoutes = require("./routes/penjualan/mppbRoutes");
const mppbFormRoutes = require("./routes/penjualan/mppbFormRoutes");
const praOrderRoutes = require("./routes/penjualan/praOrderRoutes");
const praOrderFormRoutes = require("./routes/penjualan/praOrderFormRoutes");
const mintaHargaRoutes = require("./routes/penjualan/mintaHargaRoutes");
const mintaHargaFormRoutes = require("./routes/penjualan/mintaHargaFormRoutes");
const penawaranRoutes = require("./routes/penjualan/penawaranRoutes");
const penawaranFormRoutes = require("./routes/penjualan/penawaranFormRoutes");
const permintaanDesainRoutes = require("./routes/penjualan/permintaanDesainRoutes");
const permintaanDesainFormRoutes = require("./routes/penjualan/permintaanDesainFormRoutes");
const permintaanDesainLampiranRoutes = require("./routes/penjualan/permintaanDesainLampiranRoutes");
const lhkDesainRoutes = require("./routes/penjualan/lhkDesainRoutes");
const salesOrderRoutes = require("./routes/penjualan/salesOrderRoutes");
const salesOrderFormRoutes = require("./routes/penjualan/salesOrderFormRoutes");
const alokasiSoRoutes = require("./routes/penjualan/alokasiSoRoutes");
const praSuratJalanRoutes = require("./routes/penjualan/praSuratJalanRoutes");
const praSuratJalanFormRoutes = require("./routes/penjualan/praSuratJalanFormRoutes");
const suratJalanRoutes = require("./routes/penjualan/suratJalanRoutes");
const sjFormRoutes = require("./routes/penjualan/suratJalanFormRoutes");
const sjTakNormalRoutes = require("./routes/penjualan/sjTakNormalRoutes");
const sjTakNormalFormRoutes = require("./routes/penjualan/sjTakNormalFormRoutes");
const updateStatusSjRoutes = require("./routes/penjualan/updateStatusSjRoutes");
const approvalSjRoutes = require("./routes/penjualan/approvalSjRoutes");
const invoiceRoutes = require("./routes/penjualan/invoiceRoutes");
const invoiceFormRoutes = require("./routes/penjualan/invoiceFormRoutes");
const invoiceProformaRoutes = require("./routes/penjualan/invoiceProformaRoutes");
const invoiceProformaFormRoutes = require("./routes/penjualan/invoiceProformaFormRoutes");
const invoiceTakNormalRoutes = require("./routes/penjualan/invoiceTakNormalRoutes");
const invoiceTakNormalFormRoutes = require("./routes/penjualan/invoiceTakNormalFormRoutes");
const cetakKuitansiRoutes = require("./routes/penjualan/cetakKuitansiRoutes");
const cetakFakturPajakRoutes = require("./routes/penjualan/cetakFakturPajakRoutes");
const exportCsvPajakRoutes = require("./routes/penjualan/exportCsvPajakRoutes");
const mapRoutes = require("./routes/penjualan/mapRoutes");
const mapFormRoutes = require("./routes/penjualan/mapFormRoutes");
const sjMapRoutes = require("./routes/penjualan/sjMapRoutes");
const updateSjMapRoutes = require("./routes/penjualan/updateSjMapRoutes");
const insentifRoutes = require("./routes/penjualan/insentifRoutes");
const insentifFormRoutes = require("./routes/penjualan/insentifFormRoutes");
const jadwalKirimRoutes = require("./routes/penjualan/jadwalKirimRoutes");
const jadwalKirimFormRoutes = require("./routes/penjualan/jadwalKirimFormRoutes");
const permintaanDriverRoutes = require("./routes/penjualan/permintaanDriverRoutes");
const gaPermintaanDriverRoutes = require("./routes/ga/permintaanDriverRoutes");
const terimaMutasiDariProduksiRoutes = require("./routes/penjualan/terimaMutasiDariProduksiRoutes");
const gaKendaraanRoutes = require("./routes/ga/kendaraanRoutes");
const gaPenggunaRoutes = require("./routes/ga/penggunaRoutes");
const gaPerawatanRoutes = require("./routes/ga/perawatanRoutes");
const gaAmbilVoucherRoutes = require("./routes/ga/ambilVoucherRoutes");
const gaLaporanPengajuanPerbaikanRoutes = require("./routes/ga/laporanPengajuanPerbaikanRoutes");

//Piutang Routes
const giroRoutes = require("./routes/piutang/penerimaan/giroRoutes");
const giroFormRoutes = require("./routes/piutang/penerimaan/giroFormRoutes");
const cashRoutes = require("./routes/piutang/penerimaan/cashRoutes");
const cashFormRoutes = require("./routes/piutang/penerimaan/cashFormRoutes");
const transferRoutes = require("./routes/piutang/penerimaan/transferRoutes");
const transferFormRoutes = require("./routes/piutang/penerimaan/transferFormRoutes");
const potonganRoutes = require("./routes/piutang/penerimaan/potonganRoutes");
const potonganFormRoutes = require("./routes/piutang/penerimaan/potonganFormRoutes");
const pelunasanPiutangRoutes = require("./routes/piutang/pelunasanRoutes");
const pelunasanFormRoutes = require("./routes/piutang/pelunasanFormRoutes");
const pengajuanDanaRoutes = require("./routes/piutang/pengajuanDanaRoutes");
const pengajuanDanaFormRoutes = require("./routes/piutang/pengajuanDanaFormRoutes");
const costCenterRoutes = require("./routes/piutang/costCenterRoutes");
const bkmRoutes = require("./routes/piutang/bkmRoutes");
const bkmFormRoutes = require("./routes/piutang/bkmFormRoutes");
const bkkRoutes = require("./routes/piutang/bkkRoutes");
const bkkFormRoutes = require("./routes/piutang/bkkFormRoutes");
const bbmRoutes = require("./routes/piutang/bbmRoutes");
const bbmFormRoutes = require("./routes/piutang/bbmFormRoutes");
const bbkRoutes = require("./routes/piutang/bbkRoutes");
const bbkFormRoutes = require("./routes/piutang/bbkFormRoutes");
const klaimKasKecilRoutes = require("./routes/piutang/klaimKasKecilRoutes");
const klaimKasKecilFormRoutes = require("./routes/piutang/klaimKasKecilFormRoutes");
const jurnalUmumRoutes = require("./routes/piutang/jurnalUmumRoutes");
const jurnalUmumFormRoutes = require("./routes/piutang/jurnalUmumFormRoutes");
const rekonsiliasiBankRoutes = require("./routes/piutang/rekonsiliasiBankRoutes");
const terimaSetoranRoutes = require("./routes/piutang/terimaSetoranRoutes");
const terimaSetoranFormRoutes = require("./routes/piutang/terimaSetoranFormRoutes");
const rekapPembayaranRoutes = require("./routes/piutang/rekapPembayaranRoutes");
const rekapPembayaranFormRoutes = require("./routes/piutang/rekapPembayaranFormRoutes");
const voucherPembayaranRoutes = require("./routes/piutang/voucherPembayaranRoutes");
const voucherPembayaranFormRoutes = require("./routes/piutang/voucherPembayaranFormRoutes");

//Laporan Routes
//Laporan Gudang Garmen
const lapStokBahanBarcodeRoutes = require("./routes/laporan/gudang-garmen/laporanStokBahanBarcodeRoutes");
const kartuStokBahanRoutes = require("./routes/laporan/gudang-garmen/kartuStokBahanRoutes");
const realisasiKeluarBahanRoutes = require("./routes/laporan/gudang-garmen/realisasiKeluarBahanRoutes");
const umurStokBahanRoutes = require("./routes/laporan/gudang-garmen/umurStokBahanRoutes");
const kartuStokBarangRoutes = require("./routes/laporan/gudang-garmen/kartuStokGarmenRoutes");
const mutasiStokBahanRoutes = require("./routes/laporan/gudang-garmen/mutasiStokBahanRoutes");
const stokAccVsMkaRoutes = require("./routes/laporan/gudang-garmen/stokAccVsMkaRoutes");
const monitoringMakloonRoutes = require("./routes/laporan/gudang-garmen/monitoringMakloonRoutes");
const stokDcRoutes = require("./routes/laporan/gudang-garmen/stokDcRoutes");
const stokBarangJadiRoutes = require("./routes/laporan/gudang-garmen/stokBarangJadiRoutes");
const stokFgRoutes = require("./routes/laporan/gudang-garmen/stokFgRoutes");
const kartuStokBarangJadiRoutes = require("./routes/laporan/gudang-garmen/kartuStokBarangJadiRoutes");
const mutasiStokBarangJadiRoutes = require("./routes/laporan/gudang-garmen/mutasiStokBarangJadiRoutes");
const standartBabaranVsRealisasiRoutes = require("./routes/laporan/gudang-garmen/standartBabaranVsRealisasiRoutes");
const spkBelumMkbRoutes = require("./routes/laporan/gudang-garmen/spkBelumMkbRoutes");
const poBahanVsMkbRoutes = require("./routes/laporan/gudang-garmen/poBahanVsMkbRoutes");
const poBahanVsBpbRoutes = require("./routes/laporan/gudang-garmen/poBahanVsBpbRoutes");
const pojVsBpjRoutes = require("./routes/laporan/gudang-garmen/pojVsBpjRoutes");
const outstandingPoMitraRoutes = require("./routes/laporan/gudang-garmen/outstandingPoMitraRoutes");
const realisasiMintaBahanRoutes = require("./routes/laporan/gudang-garmen/realisasiMintaBahanRoutes");
const realisasiMintaVsLhkCuttRoutes = require("./routes/laporan/gudang-garmen/realisasiMintaVsLhkCuttRoutes");
const spkDtfBelumPoRoutes = require("./routes/laporan/gudang-garmen/spkDtfBelumPoRoutes");
const spkVsRealisasiVsLhkCuttRoutes = require("./routes/laporan/gudang-garmen/spkVsRealisasiVsLhkCuttRoutes");
const spkVsStbjVsSjRoutes = require("./routes/laporan/gudang-garmen/spkVsStbjVsSjRoutes");
const spkMkbVsPoBpbRoutes = require("./routes/laporan/gudang-garmen/spkMkbVsPoBpbRoutes");
const spkVsPoRoutes = require("./routes/laporan/gudang-garmen/spkVsPoRoutes");
const spkVsBpbRoutes = require("./routes/laporan/gudang-garmen/spkVsBpbRoutes");
const spkVsBpbNonPoRoutes = require("./routes/laporan/gudang-garmen/spkVsBpbNonPoRoutes");
const spkCloseStbjRoutes = require("./routes/laporan/gudang-garmen/spkCloseStbjRoutes");
const laporanMutasiProduksiRoutes = require("./routes/laporan/gudang-garmen/laporanMutasiProduksiRoutes");
const laporanKekuranganProduksiRoutes = require("./routes/laporan/gudang-garmen/laporanKekuranganProduksiRoutes");
const laporanOutstandingSpkRoutes = require("./routes/laporan/gudang-garmen/laporanOutstandingSpkRoutes");
const browseSpkRoutes = require("./routes/laporan/gudang-garmen/browseSpkRoutes");
const browseMapRoutes = require("./routes/laporan/gudang-garmen/browseMapRoutes");

// Laporan Produksi Garmen
const monitoringProofRoutes = require("./routes/laporan/produksi-garmen/monitoringProofRoutes");
const monitoringProduksiRoutes = require("./routes/laporan/produksi-garmen/monitoringProduksiRoutes");
const monitoringKekuranganProduksiRoutes = require("./routes/laporan/produksi-garmen/monitoringKekuranganProduksiRoutes");
const monitoringKekuranganProduksiJahitRoutes = require("./routes/laporan/produksi-garmen/monitoringKekuranganProduksiJahitRoutes");
const monitoringKekuranganProduksiV2Routes = require("./routes/laporan/produksi-garmen/monitoringKekuranganProduksiV2Routes");
const monitoringKedatanganBahanRoutes = require("./routes/laporan/produksi-garmen/monitoringKedatanganBahanRoutes");
const monitoringBsRoutes = require("./routes/laporan/produksi-garmen/monitoringBsRoutes");
const stokProduksibyLineRoutes = require("./routes/laporan/produksi-garmen/stokProduksibyLineRoutes");
const outstandingBordirRoutes = require("./routes/laporan/produksi-garmen/outstandingBordirRoutes");
const standarBabaranProofRoutes = require("./routes/laporan/produksi-garmen/standarBabaranProofRoutes");
const studyTimeProofJahitRoutes = require("./routes/laporan/produksi-garmen/studyTimeProofJahitRoutes");
const studyTimeProofCetakRoutes = require("./routes/laporan/produksi-garmen/studyTimeProofCetakRoutes");
const studyTimeProofBordirRoutes = require("./routes/laporan/produksi-garmen/studyTimeProofBordirRoutes");
const laporanPemakaianObatRoutes = require("./routes/laporan/produksi-garmen/laporanPemakaianObatRoutes");

// Laporan PPIC Garmen
const keberhasilanKomitmenKirimRoutes = require("./routes/laporan/ppic/keberhasilanKomitmenKirimRoutes");

// Laporan Produksi Spanduk
const laporanSpandukOutputBySpkRoutes = require("./routes/laporan/spanduk/outputBySpkRoutes");
const laporanSpandukKekuranganProduksiRoutes = require("./routes/laporan/spanduk/kekuranganProduksiRoutes");
const laporanSpandukMonitoringProofRoutes = require("./routes/laporan/spanduk/monitoringProofRoutes");
const laporanSpandukMonitoringProofFormRoutes = require("./routes/laporan/spanduk/monitoringProofFormRoutes");
const laporanSpandukResumeProofRoutes = require("./routes/laporan/spanduk/resumeProofRoutes");
const laporanSpandukMonitoringCetakRoutes = require("./routes/laporan/spanduk/monitoringCetakRoutes");
const laporanSpandukMonitoringJahitRoutes = require("./routes/laporan/spanduk/monitoringJahitRoutes");
const laporanSpandukMonitoringLipatRoutes = require("./routes/laporan/spanduk/monitoringLipatRoutes");
const laporanSpandukMonitoringCuiringRoutes = require("./routes/laporan/spanduk/monitoringCuiringRoutes");
const laporanSpandukMonitoringHapusPlangkanRoutes = require("./routes/laporan/spanduk/monitoringHapusPlangkanRoutes");
const laporanSpandukMonitoringAfdrukRoutes = require("./routes/laporan/spanduk/monitoringAfdrukRoutes");
const laporanSpandukMonitoringPemakaianObatRoutes = require("./routes/laporan/spanduk/monitoringPemakaianObatRoutes");
const laporanSpandukMonitoringKoliRoutes = require("./routes/laporan/spanduk/monitoringKoliRoutes");
const laporanSpandukBsTusirRoutes = require("./routes/laporan/spanduk/bsTusirRoutes");
const laporanSpandukMonitoringHasilProofRoutes = require("./routes/laporan/spanduk/monitoringHasilProofRoutes");
const laporanSpandukRekapMonitoringBySpkRoutes = require("./routes/laporan/spanduk/rekapMonitoringBySpkRoutes");
const laporanSpandukRekapMonitoringByGudangRoutes = require("./routes/laporan/spanduk/rekapMonitoringByGudangRoutes");
const laporanSpandukPemakaianBahanRoutes = require("./routes/laporan/spanduk/pemakaianBahanRoutes");
const laporanSpandukStokBarangJadiRoutes = require("./routes/laporan/spanduk/stokBarangJadiRoutes");
const laporanSpandukKetercapaianKomitmenKirimRoutes = require("./routes/laporan/spanduk/ketercapaianKomitmenKirimRoutes");
const laporanSpandukMonitoringPenggajianRoutes = require("./routes/laporan/spanduk/monitoringPenggajianRoutes");
const laporanSpandukQcRoutes = require("./routes/laporan/spanduk/laporanQcRoutes");
const laporanPersediaanSpandukRoutes = require("./routes/laporan/spanduk/laporanPersediaanRoutes");
const kartuStokKainSpandukRoutes = require("./routes/laporan/spanduk/kartuStokKainRoutes");
const kartuStokBahanPenolongSpandukRoutes = require("./routes/laporan/spanduk/kartuStokBahanPenolongRoutes");
const laporanLpkBulananRoutes = require("./routes/laporan/spanduk/laporanLpkBulananRoutes");

// Laporan Penjualan
const penawaranVsSpkRoutes = require("./routes/laporan/penjualan/penawaranVsSpkRoutes");
const realisasiPenawaranRoutes = require("./routes/laporan/penjualan/realisasiPenawaranRoutes");
const spkVsStbjRoutes = require("./routes/laporan/penjualan/spkVsStbjRoutes");
const spkVsSjRoutes = require("./routes/laporan/penjualan/spkVsSjRoutes");
const spkVsSjVsInvRoutes = require("./routes/laporan/penjualan/spkVsSjVsInvRoutes");
const mapVsSjRoutes = require("./routes/laporan/penjualan/mapVsSjRoutes");
const mapVsSpkRoutes = require("./routes/laporan/penjualan/mapVsSpkRoutes");

// Laporan Marketing
const laporanDesainMarketingRoutes = require("./routes/laporan/marketing/laporanDesainMarketingRoutes");
const soBelumKomitmenRoutes = require("./routes/laporan/marketing/soBelumKomitmenRoutes");
const penawaranVsMapRoutes = require("./routes/laporan/marketing/penawaranVsMapRoutes");
const targetSpkRoutes = require("./routes/laporan/marketing/targetSpkRoutes");
const targetVsRealisasiRoutes = require("./routes/laporan/marketing/targetVsRealisasiRoutes");
const proyeksiVsRealisasiRoutes = require("./routes/laporan/marketing/proyeksiVsRealisasiRoutes");
const mapBelumRealisasiRoutes = require("./routes/laporan/marketing/mapBelumRealisasiRoutes");
const spkBelumClosingRoutes = require("./routes/laporan/marketing/spkBelumClosingRoutes");
const realisasiPenjualanRoutes = require("./routes/laporan/marketing/realisasiPenjualanRoutes");
const rekapMapRoutes = require("./routes/laporan/marketing/rekapMapRoutes");
const rekapPenawaranRoutes = require("./routes/laporan/marketing/rekapPenawaranRoutes");
const revisiMemoSpkRoutes = require("./routes/laporan/marketing/revisiMemoSpkRoutes");
const realisasiPengirimanSpkRoutes = require("./routes/laporan/marketing/realisasiPengirimanSpkRoutes");
const realisasiPengirimanMemoRoutes = require("./routes/laporan/marketing/realisasiPengirimanMemoRoutes");
const proyeksiBulananRoutes = require("./routes/laporan/marketing/proyeksiBulananRoutes");
const kunjunganSalesRoutes = require("./routes/laporan/marketing/kunjunganSalesRoutes");
const targetVsAchievementRoutes = require("./routes/laporan/marketing/targetVsAchievementRoutes");
const achievementPoRoutes = require("./routes/laporan/marketing/achievementPoRoutes");

// Laporan Piutang
const detailPiutangRoutes = require("./routes/laporan/piutang/detailPiutangRoutes");
const rekapPiutangRoutes = require("./routes/laporan/piutang/rekapPiutangRoutes");
const kartuPiutangRoutes = require("./routes/laporan/piutang/kartuPiutangRoutes");
const daftarPenerimaanRoutes = require("./routes/laporan/piutang/daftarPenerimaanRoutes");
const cekGagalLinkRoutes = require("./routes/laporan/piutang/cekGagalLinkRoutes");
const spkTerkirimBelumInvoiceRoutes = require("./routes/laporan/piutang/spkTerkirimBelumInvoiceRoutes");

// Laporan Finance
const listJurnalRoutes = require("./routes/laporan/finance/listJurnalRoutes");
const bukuBesarRoutes = require("./routes/laporan/finance/bukuBesarRoutes");
const kasbonBelumSelesaiRoutes = require("./routes/laporan/finance/kasbonBelumSelesaiRoutes");
const rekonsiliasiBankLaporanRoutes = require("./routes/laporan/finance/rekonsiliasiBankRoutes");
const stokFinanceRoutes = require("./routes/laporan/finance/stokFinanceRoutes");
const daftarHutangRoutes = require("./routes/laporan/finance/daftarHutangRoutes");
const biayaPerDivisiRoutes = require("./routes/laporan/finance/biayaPerDivisiRoutes");

// Laporan Pembelian
const poOutstandingRoutes = require("./routes/laporan/pembelian/poOutstandingRoutes");
const rekapBelumRealisasiRoutes = require("./routes/laporan/pembelian/rekapBelumRealisasiRoutes");
const kartuHutangRoutes = require("./routes/laporan/pembelian/kartuHutangRoutes");
const rekapHutangRoutes = require("./routes/laporan/pembelian/rekapHutangRoutes");
const penyelesaianDanaBelanjaRoutes = require("./routes/laporan/pembelian/penyelesaianDanaBelanjaRoutes");

// Tools Routes
const userRoutes = require("./routes/tools/userRoutes");
const userFormRoutes = require("./routes/tools/userFormRoutes");
const approvalRoutes = require("./routes/tools/approvalRoutes");
const relationshipMapRoutes = require("./routes/tools/relationshipMapRoutes");
const informasiBahanRoutes = require("./routes/tools/informasiBahanRoutes");
const agendaKerjaRoutes = require("./routes/tools/agendaKerjaRoutes");
const agendaPicRoutes = require("./routes/tools/agendaPicRoutes");
const notulensiMeetingRoutes = require("./routes/tools/notulensiMeetingRoutes");
const notulensiMeetingFormRoutes = require("./routes/tools/notulensiMeetingFormRoutes");
const pengajuanSistemRoutes = require("./routes/tools/pengajuanSistemRoutes");
const pengajuanSistemFormRoutes = require("./routes/tools/pengajuanSistemFormRoutes");
const memoInternalRoutes = require("./routes/tools/memoInternalRoutes");

const versionRoutes = require("./routes/system/versionRoutes");
const appMobileRoutes = require("./routes/system/appMobileRoutes");
const settingHargaBahanRoutes = require("./routes/pembelian/settingHargaBahanRoutes");

// ==========================================
// MMT ROUTES (Struktur 1-to-1 Tab Transaksi)
// ==========================================

// 1. Daftar
const mmtMasterBahanRoutes = require("./routes/mmt/daftar/masterBahanRoutes");
const mmtOperatorRoutes = require("./routes/mmt/daftar/operatorRoutes");
const mmtMesinRoutes = require("./routes/mmt/daftar/mesinMmtRoutes");
const mmtLookupGdgMesinRoutes = require("./routes/mmt/daftar/lookupGdgMesinRoutes");
const mmtLookupPabrikRoutes = require("./routes/mmt/daftar/lookupPabrikRoutes");
const mmtMasterObatRoutes = require("./routes/mmt/daftar/masterObatRoutes");

// 2. Finance (Khusus PO Bahan MMT, PO External MMT, Retur Beli, Invoice, Voucher)
const mmtPoBahanRoutes = require("./routes/mmt/finance/poBahanMmtRoutes");
const mmtPoExtRoutes = require("./routes/mmt/finance/poExtMmtRoutes");
const mmtPoJasaRoutes = require("./routes/mmt/finance/poJasaMmtRoutes");
const mmtReturBeliRoutes = require("./routes/mmt/finance/returBeliRoutes");
const mmtInvoicePembelianRoutes = require("./routes/mmt/finance/invoicePembelianRoutes");
const mmtVoucherPelunasanRoutes = require("./routes/mmt/finance/voucherPelunasanRoutes");

// 3. Bahan Baku & Produksi
const mmtPermintaanPembelianRoutes = require("./routes/mmt/bahan-baku-produksi/permintaanPembelianRoutes");
const mmtPurchaseRequestRoutes = mmtPermintaanPembelianRoutes;
const mmtPengajuanPermintaanRoutes = mmtPermintaanPembelianRoutes;
const mmtMppbRoutes = require("./routes/mmt/mppbRoutes");
const mmtPermintaanBahanRoutes = require("./routes/mmt/bahan-baku-produksi/permintaanBahanRoutes");
const mmtPenerimaanBahanRoutes = require("./routes/mmt/bahan-baku-produksi/penerimaanBahanRoutes");
const mmtMutasiGudangRoutes = require("./routes/mmt/bahan-baku-produksi/mutasiGudangRoutes");
const mmtKoreksiStokRoutes = require("./routes/mmt/bahan-baku-produksi/koreksiStokMmtRoutes");
const mmtPengajuanKoreksiStokRoutes = require("./routes/mmt/bahan-baku-produksi/pengajuanKoreksiStokRoutes");
const mmtStokOpnameRoutes = require("./routes/mmt/bahan-baku-produksi/stokOpnameGudangRoutes");
const mmtPermintaanProduksiBahanRoutes = require("./routes/mmt/bahan-baku-produksi/permintaanProduksiBahanRoutes");
const mmtPermintaanProduksiRoutes = require("./routes/mmt/bahan-baku-produksi/permintaanProduksiRoutes");
const mmtPinjamRoutes = require("./routes/mmt/bahan-baku-produksi/mmtPinjamRoutes");
const mmtReturProduksiRoutes = require("./routes/mmt/bahan-baku-produksi/returProduksiRoutes");
const mmtStokGudangRoutes = require("./routes/mmt/bahan-baku-produksi/stokGudangMmtRoutes");

// 3b. Barcode
const mmtCreateBarcodeRoutes = require("./routes/mmt/bahan-baku-produksi/barcode/createBarcodeRoutes");
const mmtSearchBarcodeRoutes = require("./routes/mmt/bahan-baku-produksi/barcode/searchBarcodeRoutes");
const mmtKartuBarcodeRoutes = require("./routes/mmt/bahan-baku-produksi/barcode/kartuBarcodeRoutes");

// 4. LHK
const mmtLhkMesinCetakRoutes = require("./routes/mmt/lhk/lhkMesinCetakRoutes");
const mmtLhkCetakMmtRoutes = require("./routes/mmt/lhk/lhkCetakMmtRoutes");
const mmtLhkTekstilMmtRoutes = require("./routes/mmt/lhk/lhkTekstilMmtRoutes");
const mmtLhkFinishingRoutes = require("./routes/mmt/lhk/lhkFinishingRoutes");
const mmtLhkProofRoutes = require("./routes/mmt/lhk/lhkProofRoutes");
const mmtLhkPaperprintRoutes = require("./routes/mmt/lhk/lhkPaperprintRoutes");
const mmtLhkSublimRoutes = require("./routes/mmt/lhk/lhkSublimRoutes");
const mmtLhkLayoutRoutes = require("./routes/mmt/lhk/lhkLayoutRoutes");
const mmtLhkPolaRoutes = require("./routes/mmt/lhk/lhkPolaRoutes");

// 5. Transaksi Khusus
// 5a. Maklon
const mmtMaklonBarangRoutes = require("./routes/mmt/transaksi-khusus/maklon/maklonBarangRoutes");
const mmtSjHasilMaklonRoutes = require("./routes/mmt/transaksi-khusus/maklon/sjHasilMaklonRoutes");

// 5b. MAP
const mmtMapRoutes = require("./routes/mmt/transaksi-khusus/map/mapRoutes");
const mmtBastMapRoutes = require("./routes/mmt/transaksi-khusus/map/bastMapRoutes");
const mmtRelationshipMapRoutes = require("./routes/mmt/transaksi-khusus/map/relationshipMapMmtRoutes");

// 5c. SPK & Order Terkait
const mmtSoToSpkRoutes = require("./routes/mmt/transaksi-khusus/spk-order/soToSpkRoutes");
const mmtSpkRoutes = require("./routes/mmt/transaksi-khusus/spk-order/spkRoutes");
const mmtPlanningProduksiRoutes = require("./routes/mmt/transaksi-khusus/spk-order/planningProduksiRoutes");
const mmtKomitmenKirimRoutes = require("./routes/mmt/transaksi-khusus/spk-order/komitmenKirimRoutes");
const mmtMutasiInternalRoutes = require("./routes/mmt/transaksi-khusus/spk-order/mutasiInternalRoutes");
const mmtPoPaperprintRoutes = require("./routes/mmt/transaksi-khusus/spk-order/poPaperprintRoutes");
const mmtPoInternalRoutes = require("./routes/mmt/transaksi-khusus/spk-order/poInternalRoutes");
const mmtPenerimaanPoExtRoutes = require("./routes/mmt/transaksi-khusus/spk-order/penerimaanPoExtMmtRoutes");

// 5d. Pengiriman
const mmtStbjRoutes = require("./routes/mmt/transaksi-khusus/pengiriman/stbjRoutes");
const mmtStbjMmtRoutes = require("./routes/mmt/transaksi-khusus/pengiriman/stbjMmtRoutes");
const mmtSuratJalanRoutes = require("./routes/mmt/transaksi-khusus/pengiriman/suratJalanRoutes");
const mmtSuratJalanMapRoutes = require("./routes/mmt/transaksi-khusus/pengiriman/suratJalanMapRoutes");
const mmtJadwalKirimRoutes = require("./routes/mmt/transaksi-khusus/pengiriman/jadwalKirimRoutes");

// 6. Laporan MMT
const mmtLaporanSpkRoutes = require("./routes/mmt/laporan/laporanSpkRoutes");
const mmtLaporanLmkpRoutes = require("./routes/mmt/laporan/laporanLmkpRoutes");
const mmtMonitoringFinishingRoutes = require("./routes/mmt/laporan/monitoringFinishingRoutes");
const mmtMonitoringBsRoutes = require("./routes/mmt/laporan/monitoringBsRoutes");
const mmtMonitoringCetakRoutes = require("./routes/mmt/laporan/monitoringCetakRoutes");
const mmtMonitoringTekstilRoutes = require("./routes/mmt/laporan/monitoringTekstilRoutes");
const mmtMonitoringProofRoutes = require("./routes/mmt/laporan/monitoringProofRoutes");
const mmtMonitoringSublimRoutes = require("./routes/mmt/laporan/monitoringSublimRoutes");
const mmtMonitoringPaperprintRoutes = require("./routes/mmt/laporan/monitoringPaperprintRoutes");
const mmtMonitoringJadwalKirimRoutes = require("./routes/mmt/laporan/monitoringJadwalKirimRoutes");
const mmtLsBahanUtamaRoutes = require("./routes/mmt/laporan/lsBahanUtamaRoutes");
const mmtLsBahanPenolongRoutes = require("./routes/mmt/laporan/lsBahanPenolongRoutes");
const mmtBarangJadiRoutes = require("./routes/mmt/laporan/barangJadiRoutes");
const mmtPlanVsLhkRoutes = require("./routes/mmt/laporan/planVsLhkRoutes");
const mmtLaporanLhkRoutes = require("./routes/mmt/laporan/laporanLhkRoutes");
const mmtKirimanRoutes = require("./routes/mmt/laporan/kirimanRoutes");
const mmtPemakaianBahanRoutes = require("./routes/mmt/laporan/pemakaianBahanRoutes");

const app = express();
// KONFIGURASI CORS SUPER AMAN & ANTI WILDCARD
app.use(
  cors({
    origin: function (origin, callback) {
      // Jika tidak ada origin (misal via curl/postman), izinkan saja
      if (!origin) return callback(null, true);

      // Izinkan SEMUA origin dengan menggemakan kembali origin yang me-request.
      // Ini memastikan header 'Access-Control-Allow-Origin' SELALU berisi URL spesifik, bukan '*'.
      callback(null, origin);
    },
    credentials: true, // Wajib di-set true jika frontend mengirim cookie/token
  }),
);

const compression = require("compression");
app.use(compression());

app.use(express.json());
app.use("/file-gambar", express.static("/mnt/image"));
app.use("/images", express.static(path.join(process.cwd(), "public/images")));
// Lokal saja (isi IMAGE_FALLBACK_URL di .env): gambar yang tidak ada di komputer
// ini diambil dari server. Cek hostname mencegah server me-redirect ke dirinya.
const IMAGE_FALLBACK_URL = process.env.IMAGE_FALLBACK_URL;
if (IMAGE_FALLBACK_URL) {
  app.use("/images", (req, res, next) => {
    if (req.hostname === new URL(IMAGE_FALLBACK_URL).hostname) return next();
    res.redirect(`${IMAGE_FALLBACK_URL}/images${req.url}`);
  });
}
app.use("/uploads", express.static(path.join(process.cwd(), "public/uploads")));
const RETAIL_HOST = "retail.kaosanofficial.com";
const CERT_PATH =
  process.env.RETAIL_MTLS_CERT || "/home/kencana/sertifikat_retail/client.crt";
const KEY_PATH =
  process.env.RETAIL_MTLS_KEY || "/home/kencana/sertifikat_retail/client.key";

// Pakai sertifikat klien bila ada; kalau tidak ada, lanjut tanpa mTLS
let retailAgent;
try {
  retailAgent = new https.Agent({
    cert: fs.readFileSync(CERT_PATH),
    key: fs.readFileSync(KEY_PATH),
  });
  console.log("[proxy-image] mTLS aktif");
} catch (e) {
  console.warn(
    `[proxy-image] Sertifikat mTLS tidak ditemukan (${e.code}) — request ke retail dikirim tanpa sertifikat klien.`,
  );
  retailAgent = new https.Agent();
}

const parseRetailUrl = (raw) => {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.hostname !== RETAIL_HOST) return null;
    if (u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
};

app.get("/api/proxy-image", async (req, res) => {
  const target = parseRetailUrl(req.query.url);
  if (!target) {
    return res.status(400).send("URL tidak valid.");
  }

  try {
    const response = await axios({
      method: "get",
      url: target.href,
      responseType: "stream",
      httpsAgent: retailAgent,
      maxRedirects: 0,
      timeout: 15000,
      headers: {
        Accept:
          "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      },
    });

    const contentType = response.headers["content-type"] || "";
    if (!contentType.startsWith("image/")) {
      console.warn(`Bukan gambar (${contentType}) dari:`, target.href);
      response.data.destroy();
      return res.status(404).send("Gambar tidak ditemukan di server retail.");
    }

    res.setHeader("Content-Type", contentType);
    response.data.pipe(res);
  } catch (error) {
    console.error(
      "Gagal proxy gambar:",
      error.response?.status || error.code || error.message,
    );
    res.status(404).send("Gambar tidak ditemukan atau gagal diakses.");
  }
});

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/lookups", lookupRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/dashboard-direksi", dashboardDireksiRoutes);
app.use("/api/ai-chat", aiChatRoutes);

app.use("/api/master/bahan/mmt", mmtMasterBahanRoutes);
app.use("/api/master/bahan/obat", mmtMasterObatRoutes);

app.use("/api/master/bahan", bahanRoutes);
app.use("/api/master/jenis-bahan", jenisBahanRoutes);
app.use("/api/master/warna-bahan", warnaBahanRoutes);
app.use("/api/master/gramasi", gramasiBahanRoutes);
app.use("/api/master/setting", settingBahanRoutes);
app.use("/api/master/barang-garmen", garmenBrgRoutes);
app.use("/api/master/accesories", accesoriesRoutes);
app.use("/api/master/acc-barang", accBarangRoutes);
app.use("/api/master/acc-warna", accWarnaRoutes);
app.use("/api/master/acc-ukuran", accUkuranRoutes);
app.use("/api/master/acc-keterangan", accKetRoutes);
app.use("/api/master/sparepart", sparepartRoutes);
app.use("/api/master/obat", obatRoutes);
app.use("/api/master/komponen", komponenRoutes);
app.use("/api/master/komponen-spk", komponenSpkRoutes);
app.use("/api/master/komponen-spk-form", komponenSpkFormRoutes);
app.use("/api/master/standart-output", stdOutputRoutes);
app.use("/api/master/supplier", supplierRoutes);
app.use("/api/master/barang", barangGarmenRoutes);
app.use("/api/master/jenis-barang", jenisBarangRoutes);
app.use("/api/master/customer", customerRoutes);
app.use("/api/master/jenis-order", jenisOrderRoutes);
app.use("/api/master/smv", smvRoutes);
app.use("/api/master/kapasitas-mingguan", kapasitasMingguanRoutes);
app.use("/api/master/uom", uomRoutes);
app.use("/api/master/uom-form", uomFormRoutes);
app.use("/api/master/tarif-upah", tarifUpahRoutes);
app.use("/api/master/tarif-upah-form", tarifUpahFormRoutes);
app.use("/api/master/nilai-qc", nilaiQcRoutes);
app.use("/api/master/nilai-qc-form", nilaiQcFormRoutes);
app.use("/api/master/sales", salesRoutes);
app.use("/api/master/cost-center", masterCostCenterRoutes);
app.use("/api/master/account", masterAccountRoutes);
app.use("/api/master/kelompok", masterKelompokRoutes);
app.use("/api/master/jenis-pembayaran", masterJenisPembayaranRoutes);
app.use("/api/master/bap-produksi", bapProduksiRoutes);
app.use("/api/master/bap-produksi-form", bapProduksiFormRoutes);
app.use("/api/master/complain-customer", complainCustomerRoutes);
app.use("/api/master/complain-customer-form", complainCustomerFormRoutes);
app.use("/api/master/kendala", kendalaRoutes);
app.use("/api/master/kendala-form", kendalaFormRoutes);

app.use("/api/pembelian/mkb/form", mkbFormRoutes);
app.use("/api/pembelian/mkb", mkbRoutes);
app.use("/api/pembelian/po-bahan", poBahanRoutes);
app.use("/api/pembelian/po-bahan/form", poBahanFormRoutes);
app.use("/api/pembelian/po-external-garmen", poExternalGarmenRoutes);
app.use("/api/pembelian/po-external-garmen/form", poExternalGarmenFormRoutes);
app.use("/api/pembelian/setting-harga-bahan", settingHargaBahanRoutes);
app.use("/api/pembelian/uang-muka", uangMukaRoutes);
app.use("/api/pembelian/pengajuan-uang-muka", pengajuanUangMukaRoutes);
app.use("/api/pembelian/uang-muka-realisasi", uangMukaRealisasiRoutes);
app.use("/api/pembelian/uang-muka-penyelesaian", uangMukaPenyelesaianRoutes);
app.use("/api/pembelian/pengajuan-transfer", pengajuanTransferRoutes);
app.use("/api/pembelian/pengajuan-transfer-form", pengajuanTransferFormRoutes);
app.use("/api/pembelian/input-faktur-pajak", inputFakturVoucherRoutes);
app.use("/api/pembelian/tindak-lanjut-qc", tindakLanjutQcRoutes);

app.use("/api/ppic/proof", proofRoutes);
app.use("/api/ppic/proof-form", proofFormRoutes);
app.use("/api/garmen/cetak-bast", bastRoutes);
app.use("/api/ppic/spk", spkPpicRoutes);
app.use("/api/ppic/spk/form", spkPpicFormRoutes);
app.use("/api/ppic/planning-spk", planningSpkRoutes);
app.use("/api/ppic/planning-spk-form", planningSpkFormRoutes);
app.use("/api/ppic/penjadwalan", penjadwalanPpicRoutes);
app.use("/api/ppic/penjadwalan-form", penjadwalanPpicFormRoutes);
app.use("/api/ppic/lhk-marker", lhkMarkerRoutes);
app.use("/api/ppic/lhk-marker-form", lhkMarkerFormRoutes);
app.use("/api/ppic/konfirmasi-pra-order", konfirmasiPraOrderRoutes);

app.use("/api/spanduk/daftar/master-bahan", spandukMasterBahanRoutes);
app.use("/api/spanduk/daftar/bahan-penolong", spandukBahanPenolongRoutes);
app.use("/api/spanduk/daftar/toleransi", spandukToleransiRoutes);
app.use("/api/spanduk/daftar/harga-obat", spandukHargaObatRoutes);
app.use("/api/master/bs", masterBsRoutes);
app.use("/api/spanduk/lhk/lhk-design", spandukLhkDesignRoutes);
app.use("/api/spanduk/lhk/lhk-design-form", spandukLhkDesignFormRoutes);
app.use("/api/spanduk/lhk/lhk-hapus-plankan", spandukLhkHapusPlankanRoutes);
app.use(
  "/api/spanduk/lhk/lhk-hapus-plankan-form",
  spandukLhkHapusPlankanFormRoutes,
);
app.use("/api/spanduk/lhk/lhk-afdruk", spandukLhkAfdrukRoutes);
app.use("/api/spanduk/lhk/lhk-afdruk-form", spandukLhkAfdrukFormRoutes);
app.use("/api/spanduk/lhk/lhk-tinta", spandukLhkTintaRoutes);
app.use("/api/spanduk/lhk/lhk-tinta-form", spandukLhkTintaFormRoutes);
app.use("/api/spanduk/lhk/lhk-cetak", spandukLhkCetakRoutes);
app.use("/api/spanduk/lhk/lhk-cetak-form", spandukLhkCetakFormRoutes);
app.use("/api/spanduk/lhk/lhk-quiring", spandukLhkQuiringRoutes);
app.use("/api/spanduk/lhk/lhk-quiring-form", spandukLhkQuiringFormRoutes);
app.use("/api/spanduk/lhk/lhk-jahit", spandukLhkJahitRoutes);
app.use("/api/spanduk/lhk/lhk-jahit-form", spandukLhkJahitFormRoutes);
app.use("/api/spanduk/lhk/lhk-lipat", spandukLhkLipatRoutes);
app.use("/api/spanduk/lhk/lhk-lipat-form", spandukLhkLipatFormRoutes);
app.use("/api/spanduk/lhk/lhk-proof", spandukLhkProofRoutes);
app.use("/api/spanduk/lhk/lhk-proof-form", spandukLhkProofFormRoutes);
app.use("/api/spanduk/lhk/lhk-koli", spandukLhkKoliRoutes);
app.use("/api/spanduk/lhk/lhk-koli-form", spandukLhkKoliFormRoutes);
app.use("/api/spanduk/lhk/lhk-bs", spandukLhkBsRoutes);
app.use("/api/spanduk/lhk/lhk-bs-form", spandukLhkBsFormRoutes);
app.use("/api/spanduk/bast-map", spandukBastMapRoutes);
app.use("/api/spanduk/bast-map-form", spandukBastMapFormRoutes);
app.use("/api/spanduk/mutasi-marketing", mutasiMarketingSpandukRoutes);
app.use("/api/spanduk/mutasi-marketing-form", mutasiMarketingSpandukFormRoutes);
app.use("/api/spanduk/pemakaian-bahan", spandukPemakaianBahanRoutes);
app.use("/api/spanduk/input-qc", spandukInputQcRoutes);
app.use("/api/spanduk/input-qc-form", spandukInputQcFormRoutes);
app.use("/api/spanduk/pemakaian-bahan-form", spandukPemakaianBahanFormRoutes);
app.use("/api/upah-borongan", upahBoronganRoutes);
app.use("/api/upah-borongan-form", upahBoronganFormRoutes);
app.use("/api/insentif-spv", insentifSpvRoutes);
app.use("/api/pengajuan-gaji-borongan", pengajuanGajiBoronganRoutes);

app.use("/api/garmen/bahan-baku/minta-bahan", mintaBahanRoutes);
app.use("/api/garmen/bahan-baku/realisasi-minta", realisasiBahanRoutes);
app.use(
  "/api/garmen/bahan-baku/realisasi-minta-form",
  realisasiBahanFormRoutes,
);
app.use(
  "/api/garmen/permintaan-pembelian-bahan",
  permintaanPembelianBahanRoutes,
);
app.use(
  "/api/garmen/permintaan-pembelian-bahan-form",
  permintaanPembelianBahanFormRoutes,
);
app.use("/api/garmen/bahan-baku/retur-bahan", returBahanRoutes);
app.use("/api/garmen/bahan-baku/retur-bahan/form", returBahanFormRoutes);
app.use("/api/garmen/bahan-baku/approve-retur", approveReturBahanRoutes);
app.use(
  "/api/garmen/bahan-baku/approve-retur/form",
  approveReturBahanFormRoutes,
);
app.use("/api/garmen/bahan-baku/koreksi-stok", koreksiStokBahanRoutes);
app.use("/api/garmen/bahan-baku/koreksi-stok/form", koreksiStokBahanFormRoutes);
app.use("/api/garmen/bahan-baku/qc-bahan/form", qcBahanFormRoutes);
app.use("/api/garmen/bahan-baku/qc-bahan", qcBahanRoutes);
app.use("/api/garmen/bahan-baku/bpb-bahan", bpbBahanRoutes);
app.use("/api/garmen/bahan-baku/bpb-bahan/form", bpbBahanFormRoutes);
app.use("/api/garmen/bahan-baku/retur-pembelian-bahan", returBeliBahanRoutes);
app.use(
  "/api/garmen/bahan-baku/retur-pembelian-bahan/form",
  returBeliBahanFormRoutes,
);
app.use("/api/garmen/bahan-baku/retur-pembelian-bahan-qc", returQcFormRoutes);
app.use(
  "/api/garmen/bahan-baku/pembuatan-barcode-bahan",
  pembuatanBarcodeBahanRoutes,
);
app.use(
  "/api/garmen/bahan-baku/pembuatan-barcode-bahan/form",
  pembuatanBarcodeBahanFormRoutes,
);
app.use("/api/garmen/bahan-baku/cetak-barcode-bahan", cetakBarcodeBahanRoutes);
app.use(
  "/api/garmen/bahan-baku/cetak-barcode-bahan/form",
  cetakBarcodeBahanFormRoutes,
);

app.use(
  "/api/garmen/bahan-jadi/cetak-barcode-kaosan",
  cetakBarcodeKaosanRoutes,
);
app.use(
  "/api/garmen/bahan-jadi/cetak-barcode-kaosan/form",
  cetakBarcodeKaosanFormRoutes,
);
app.use("/api/garmen/bahan-jadi/cetak-barcode-koli", cetakBarcodeKoliRoutes);
app.use(
  "/api/garmen/bahan-jadi/cetak-barcode-koli/form",
  cetakBarcodeKoliFormRoutes,
);
app.use("/api/garmen/stbj", stbjRoutes);
app.use("/api/garmen/stbj-form", stbjFormRoutes);
app.use("/api/garmen/bahan-jadi/cetak-bkbj", cetakBkbjRoutes);
app.use("/api/garmen/bahan-jadi/koreksi-stok", koreksiStokBarangJadiRoutes);
app.use(
  "/api/garmen/bahan-jadi/koreksi-stok/form",
  koreksiStokBarangJadiFormRoutes,
);

app.use("/api/garmen/barang/permintaan", mintaBarangRoutes);
app.use("/api/garmen/barang/permintaan/form", mintaBarangFormRoutes);
app.use("/api/garmen/barang/realisasi", realisasiBarangRoutes);
app.use("/api/garmen/barang/realisasi/form", realisasiBarangFormRoutes);
app.use("/api/garmen/barang/retur-barang", returBarangRoutes);
app.use("/api/garmen/barang/retur-barang/form", returBarangFormRoutes);
app.use("/api/garmen/barang/approve-retur-barang", approveReturBarangRoutes);
app.use("/api/garmen/barang/koreksi-stok", koreksiStokBarangRoutes);
app.use("/api/garmen/barang/koreksi-stok/form", koreksiStokFormRoutes);
app.use("/api/garmen/barang/permintaan-pembelian", permintaanPembelianRoutes);
app.use(
  "/api/garmen/barang/permintaan-pembelian/form",
  permintaanPembelianFormRoutes,
);
app.use("/api/garmen/barang/mutasi-out", mutasiOutBarangRoutes);
app.use("/api/garmen/barang/mutasi-out/form", mutasiOutBarangFormRoutes);
app.use("/api/garmen/barang/mutasi-in", mutasiInBarangRoutes);
app.use("/api/garmen/barang/po-nonbahan", poNonBahanRoutes);
app.use("/api/garmen/barang/po-nonbahan-form", poNonBahanFormRoutes);
app.use("/api/garmen/barang/bpb-nonbahan", bpbNonBahanRoutes);
app.use("/api/garmen/barang/bpb-nonbahan/form", bpbNonBahanFormRoutes);
app.use("/api/garmen/barang/retur-pembelian", returPembelianBarangRoutes);
app.use("/api/garmen/barang/retur-pembelian/form", returPembelianFormRoutes);

app.use("/api/garmen/po-jasa", poJasaRoutes);
app.use("/api/garmen/po-jasa-form", poJasaFormRoutes);
app.use("/api/garmen/approve-po-jasa", approvePoJasaRoutes);
app.use("/api/garmen/bpb-jasa", bpbJasaRoutes);
app.use("/api/garmen/bpb-jasa-form", bpbJasaFormRoutes);

app.use("/api/garmen/mka", mkaGarmenRoutes);
app.use("/api/garmen/mka-form", mkaFormRoutes);
app.use("/api/garmen/spk-gudang", spkGudangRoutes);
app.use("/api/garmen/spk-gudang/form", spkGudangFormRoutes);
app.use("/api/garmen/permintaan-marker", permintaanMarkerRoutes);
app.use("/api/garmen/permintaan-marker-form", permintaanMarkerFormRoutes);
app.use("/api/garmen/maklon/makloon-barang", maklonBarangRoutes);
app.use("/api/garmen/maklon/makloon-barang/form", maklonBarangFormRoutes);
app.use("/api/garmen/makloon/sj-hasil-makloon", sjHasilMakloonRoutes);
app.use("/api/garmen/maklon/terima", maklonTerimaRoutes);

app.use("/api/garmen/po-internal-map", poInternalMapRoutes);
app.use("/api/garmen/po-internal-map/surat-jalan", poInternalMapSjRoutes);
app.use("/api/garmen/po-internal-map/approve", approveSjRoutes);
app.use("/api/garmen/po-internal-spk/po-internal", poInternalSpkRoutes);
app.use(
  "/api/garmen/po-internal-spk/po-internal-form",
  poInternalSpkFormRoutes,
);
app.use("/api/garmen/po-internal-spk/sj-po-internal", sjPoInternalSpkRoutes);
app.use(
  "/api/garmen/po-internal-spk/sj-po-internal-form",
  sjPoInternalSpkFormRoutes,
);
app.use("/api/garmen/po-internal-spk/approve-sj", approvePoInternalSpkRoutes);
app.use(
  "/api/garmen/po-internal-spk/approve-sj-form",
  approvePoInternalSpkFormRoutes,
);
app.use("/api/garmen/planning-per-spk/input-planning", inputPlanningSpkRoutes);
app.use(
  "/api/garmen/planning-per-spk/input-planning-form",
  inputPlanningSpkFormRoutes,
);
app.use(
  "/api/garmen/planning-per-spk/planning-per-tgl",
  planningPerTanggalRoutes,
);
app.use(
  "/api/garmen/planning-per-spk/plan-vs-realisasi",
  planSpkVsRealisasiRoutes,
);
app.use("/api/garmen/mutasi-produksi", mutasiProduksiRoutes);
app.use("/api/garmen/mutasi-produksi-form", mutasiProduksiFormRoutes);
app.use("/api/garmen/pra-lhk-sewing", praLhkSewingRoutes);
app.use("/api/garmen/pemakaian-obat", pemakaianObatRoutes);
app.use("/api/garmen/pemakaian-obat/form", pemakaianObatFormRoutes);
app.use("/api/garmen/dtf/so-dtf", soDtfRoutes);
app.use("/api/garmen/dtf/lhk-so-dtf", lhkSoDtfRoutes);
app.use("/api/garmen/dtf/lhk-so-dtf-form", lhkSoDtfFormRoutes);
app.use("/api/garmen/po-paperprint", poPaperprintRoutes);
app.use("/api/garmen/po-paperprint/form", poPaperprintFormRoutes);
app.use("/api/garmen/po-dtf", poDtfRoutes);
app.use("/api/garmen/po-dtf/form", poDtfFormRoutes);
app.use("/api/garmen/lhk-pola", lhkPolaRoutes);
app.use("/api/garmen/lhk-pola-form", lhkPolaFormRoutes);

app.use("/api/gudang/validasi-terima-stbj", validasiTerimaStbjRoutes);
app.use("/api/gudang/validasi-terima-stbj-form", validasiTerimaStbjFormRoutes);
app.use("/api/gudang/koreksi-fg", koreksiFgRoutes);
app.use("/api/gudang/koreksi-fg-form", koreksiFgFormRoutes);

app.use("/api/penjualan/mppb", mppbRoutes);
app.use("/api/penjualan/mppb/form", mppbFormRoutes);
app.use("/api/penjualan/pra-order", praOrderRoutes);
app.use("/api/penjualan/pra-order-form", praOrderFormRoutes);
app.use("/api/penjualan/minta-harga", mintaHargaRoutes);
app.use("/api/penjualan/minta-harga-form", mintaHargaFormRoutes);
app.use("/api/penjualan/penawaran", penawaranRoutes);
app.use("/api/penjualan/penawaran-form", penawaranFormRoutes);
app.use("/api/penjualan/permintaan-desain", permintaanDesainRoutes);
app.use("/api/penjualan/permintaan-desain", permintaanDesainFormRoutes);
app.use("/api/penjualan/permintaan-desain", permintaanDesainLampiranRoutes);
app.use("/api/penjualan/lhk-desain", lhkDesainRoutes);
app.use("/api/penjualan/sales-order", salesOrderRoutes);
app.use("/api/penjualan/sales-order/form", salesOrderFormRoutes);
app.use("/api/penjualan/alokasi-so", alokasiSoRoutes);
app.use("/api/penjualan/pra-sj", praSuratJalanRoutes);
app.use("/api/penjualan/pra-sj-form", praSuratJalanFormRoutes);
app.use("/api/penjualan/surat-jalan", suratJalanRoutes);
app.use("/api/penjualan/surat-jalan-form", sjFormRoutes);
app.use("/api/penjualan/sj-tak-normal", sjTakNormalRoutes);
app.use("/api/penjualan/sj-tak-normal-form", sjTakNormalFormRoutes);
app.use("/api/penjualan/update-status-sj", updateStatusSjRoutes);
app.use("/api/penjualan/approval-sj", approvalSjRoutes);
app.use("/api/penjualan/invoice", invoiceRoutes);
app.use("/api/penjualan/invoice-form", invoiceFormRoutes);
app.use("/api/penjualan/invoice-proforma", invoiceProformaRoutes);
app.use("/api/penjualan/invoice-proforma/form", invoiceProformaFormRoutes);
app.use("/api/penjualan/invoice-tak-normal", invoiceTakNormalRoutes);
app.use("/api/penjualan/invoice-tak-normal-form", invoiceTakNormalFormRoutes);
app.use("/api/penjualan/cetak-kuitansi", cetakKuitansiRoutes);
app.use("/api/penjualan/cetak-faktur-pajak", cetakFakturPajakRoutes);
app.use("/api/penjualan/export-csv-pajak", exportCsvPajakRoutes);
app.use("/api/penjualan/map", mapRoutes);
app.use("/api/penjualan/map-form", mapFormRoutes);
app.use("/api/penjualan/sj-map", sjMapRoutes);
app.use("/api/penjualan/update-sj-map", updateSjMapRoutes);
app.use("/api/penjualan/insentif", insentifRoutes);
app.use("/api/penjualan/insentif/form", insentifFormRoutes);
app.use("/api/penjualan/jadwal-kirim", jadwalKirimRoutes);
app.use("/api/penjualan/jadwal-kirim-form", jadwalKirimFormRoutes);
app.use("/api/penjualan/permintaan-driver", permintaanDriverRoutes);
app.use("/api/penjualan/terima-mutasi", terimaMutasiDariProduksiRoutes);
app.use("/api/ga/permintaan-driver", gaPermintaanDriverRoutes);
app.use("/api/ga/master-kendaraan", gaKendaraanRoutes);
app.use("/api/ga/master-pengguna", gaPenggunaRoutes);
app.use("/api/ga/perawatan", gaPerawatanRoutes);
app.use("/api/ga/ambil-voucher", gaAmbilVoucherRoutes);
app.use(
  "/api/ga/laporan-pengajuan-perbaikan",
  gaLaporanPengajuanPerbaikanRoutes,
);

app.use("/api/piutang/penerimaan/giro", giroRoutes);
app.use("/api/piutang/penerimaan/giro-form", giroFormRoutes);
app.use("/api/piutang/penerimaan/cash", cashRoutes);
app.use("/api/piutang/penerimaan/cash-form", cashFormRoutes);
app.use("/api/piutang/penerimaan/transfer", transferRoutes);
app.use("/api/piutang/penerimaan/transfer-form", transferFormRoutes);
app.use("/api/piutang/penerimaan/potongan", potonganRoutes);
app.use("/api/piutang/penerimaan/potongan-form", potonganFormRoutes);
app.use("/api/piutang/pelunasan", pelunasanPiutangRoutes);
app.use("/api/piutang/pelunasan-form", pelunasanFormRoutes);
app.use("/api/piutang/pengajuan-dana", pengajuanDanaRoutes);
app.use("/api/piutang/pengajuan-dana-form", pengajuanDanaFormRoutes);
app.use("/api/piutang/cost-center", costCenterRoutes);
app.use("/api/piutang/bkm", bkmRoutes);
app.use("/api/piutang/bkm-form", bkmFormRoutes);
app.use("/api/piutang/bkk", bkkRoutes);
app.use("/api/piutang/bkk-form", bkkFormRoutes);
app.use("/api/piutang/bbm", bbmRoutes);
app.use("/api/piutang/bbm-form", bbmFormRoutes);
app.use("/api/piutang/bbk", bbkRoutes);
app.use("/api/piutang/bbk-form", bbkFormRoutes);
app.use("/api/piutang/klaim-kas-kecil", klaimKasKecilRoutes);
app.use("/api/piutang/klaim-kas-kecil-form", klaimKasKecilFormRoutes);
app.use("/api/piutang/jurnal-umum", jurnalUmumRoutes);
app.use("/api/piutang/jurnal-umum-form", jurnalUmumFormRoutes);
app.use("/api/piutang/rekonsiliasi-bank", rekonsiliasiBankRoutes);
app.use("/api/piutang/terima-setoran", terimaSetoranRoutes);
app.use("/api/piutang/terima-setoran-form", terimaSetoranFormRoutes);
app.use("/api/piutang/rekap-pembayaran", rekapPembayaranRoutes);
app.use("/api/piutang/rekap-pembayaran-form", rekapPembayaranFormRoutes);
app.use("/api/piutang/voucher-pembayaran", voucherPembayaranRoutes);
app.use("/api/piutang/voucher-pembayaran-form", voucherPembayaranFormRoutes);

app.use(
  "/api/laporan/gudang-garmen/stok-bahan-barcode",
  lapStokBahanBarcodeRoutes,
);
app.use("/api/laporan/gudang-garmen/kartu-stok-bahan", kartuStokBahanRoutes);
app.use("/api/laporan/gudang-garmen/kartu-stok-barang", kartuStokBarangRoutes);
app.use("/api/laporan/gudang-garmen/mutasi-stok-bahan", mutasiStokBahanRoutes);
app.use(
  "/api/laporan/gudang-garmen/realisasi-keluar-bahan",
  realisasiKeluarBahanRoutes,
);
app.use("/api/laporan/gudang-garmen/umur-stok-bahan", umurStokBahanRoutes);
app.use("/api/laporan/gudang-garmen/stok-acc-vs-mka", stokAccVsMkaRoutes);
app.use(
  "/api/laporan/gudang-garmen/monitoring-makloon",
  monitoringMakloonRoutes,
);
app.use("/api/laporan/gudang-garmen/stok-dc", stokDcRoutes);
app.use("/api/laporan/gudang-garmen/stok-barang-jadi", stokBarangJadiRoutes);
app.use("/api/laporan/gudang-garmen/stok-fg", stokFgRoutes);
app.use(
  "/api/laporan/gudang-garmen/kartu-stok-barangjadi",
  kartuStokBarangJadiRoutes,
);
app.use(
  "/api/laporan/gudang-garmen/mutasi-stok-barang-jadi",
  mutasiStokBarangJadiRoutes,
);
app.use(
  "/api/laporan/gudang-garmen/standart-babaran-vs-realisasi",
  standartBabaranVsRealisasiRoutes,
);
app.use("/api/laporan/gudang-garmen/spk-belum-mkb", spkBelumMkbRoutes);
app.use("/api/laporan/gudang-garmen/po-bahan-vs-mkb", poBahanVsMkbRoutes);
app.use("/api/laporan/gudang-garmen/po-bahan-vs-bpb", poBahanVsBpbRoutes);
app.use("/api/laporan/gudang-garmen/poj-vs-bpj", pojVsBpjRoutes);
app.use(
  "/api/laporan/gudang-garmen/outstanding-po-mitra",
  outstandingPoMitraRoutes,
);
app.use(
  "/api/laporan/gudang-garmen/realisasi-minta-bahan",
  realisasiMintaBahanRoutes,
);
app.use(
  "/api/laporan/gudang-garmen/realisasi-minta-vs-lhk-cutt",
  realisasiMintaVsLhkCuttRoutes,
);
app.use("/api/laporan/gudang-garmen/spk-dtf-belum-po", spkDtfBelumPoRoutes);
app.use(
  "/api/laporan/gudang-garmen/spkv-realisasiv-lhkcutt",
  spkVsRealisasiVsLhkCuttRoutes,
);
app.use("/api/laporan/gudang-garmen/spk-vs-stbj-vs-sj", spkVsStbjVsSjRoutes);
app.use("/api/laporan/gudang-garmen/spk-mkb-vs-po-bpb", spkMkbVsPoBpbRoutes);
app.use("/api/laporan/gudang-garmen/spk-vs-po", spkVsPoRoutes);
app.use("/api/laporan/gudang-garmen/spk-vs-bpb", spkVsBpbRoutes);
app.use("/api/laporan/gudang-garmen/spk-vs-bpb-non-po", spkVsBpbNonPoRoutes);
app.use("/api/laporan/gudang-garmen/spk-close-stbj", spkCloseStbjRoutes);
app.use(
  "/api/laporan/gudang-garmen/mutasi-prod-detail",
  laporanMutasiProduksiRoutes,
);
app.use(
  "/api/laporan/gudang-garmen/kekurangan-produksi",
  laporanKekuranganProduksiRoutes,
);
app.use(
  "/api/laporan/gudang-garmen/lap-outstanding-spk",
  laporanOutstandingSpkRoutes,
);
app.use("/api/laporan/gudang-garmen/browse-spk", browseSpkRoutes);
app.use("/api/laporan/gudang-garmen/browse-map", browseMapRoutes);

app.use("/api/laporan/produksi-garmen/monitoring-proof", monitoringProofRoutes);
app.use(
  "/api/laporan/produksi-garmen/monitoring-produksi",
  monitoringProduksiRoutes,
);
app.use(
  "/api/laporan/produksi-garmen/monitoring-kurang-prod",
  monitoringKekuranganProduksiRoutes,
);
app.use(
  "/api/laporan/produksi-garmen/monitoring-kurang-prod-jahit",
  monitoringKekuranganProduksiJahitRoutes,
);
app.use(
  "/api/laporan/produksi-garmen/monitoring-kurang-prodv2",
  monitoringKekuranganProduksiV2Routes,
);
app.use(
  "/api/laporan/produksi-garmen/monitoring-bhn-datang",
  monitoringKedatanganBahanRoutes,
);
app.use("/api/laporan/produksi-garmen/monitoring-bs", monitoringBsRoutes);
app.use("/api/laporan/produksi-garmen/stok-by-line", stokProduksibyLineRoutes);
app.use(
  "/api/laporan/produksi-garmen/outstanding-bordir",
  outstandingBordirRoutes,
);
app.use(
  "/api/laporan/produksi-garmen/std-babaran-proof",
  standarBabaranProofRoutes,
);
app.use(
  "/api/laporan/produksi-garmen/study-time-proof-jahit",
  studyTimeProofJahitRoutes,
);
app.use(
  "/api/laporan/produksi-garmen/study-time-proof-cetak",
  studyTimeProofCetakRoutes,
);
app.use(
  "/api/laporan/produksi-garmen/study-time-proof-bordir",
  studyTimeProofBordirRoutes,
);
app.use(
  "/api/laporan/produksi-garmen/pemakaian-obat",
  laporanPemakaianObatRoutes,
);

app.use(
  "/api/laporan/ppic/keberhasilan-komitmen-kirim",
  keberhasilanKomitmenKirimRoutes,
);

app.use("/api/laporan/spanduk/output-by-spk", laporanSpandukOutputBySpkRoutes);
app.use(
  "/api/laporan/spanduk/kekurangan-produksi",
  laporanSpandukKekuranganProduksiRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-proof",
  laporanSpandukMonitoringProofRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-proof-form",
  laporanSpandukMonitoringProofFormRoutes,
);
app.use("/api/laporan/spanduk/resume-proof", laporanSpandukResumeProofRoutes);
app.use(
  "/api/laporan/spanduk/monitoring-cetak",
  laporanSpandukMonitoringCetakRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-jahit",
  laporanSpandukMonitoringJahitRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-lipat",
  laporanSpandukMonitoringLipatRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-cuiring",
  laporanSpandukMonitoringCuiringRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-penggajian",
  laporanSpandukMonitoringPenggajianRoutes,
);
app.use("/api/laporan/spanduk/laporan-qc", laporanSpandukQcRoutes);
app.use(
  "/api/laporan/spanduk/monitoring-hapus-plangkan",
  laporanSpandukMonitoringHapusPlangkanRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-afdruk",
  laporanSpandukMonitoringAfdrukRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-pemakaian-obat",
  laporanSpandukMonitoringPemakaianObatRoutes,
);
app.use(
  "/api/laporan/spanduk/monitoring-koli",
  laporanSpandukMonitoringKoliRoutes,
);
app.use("/api/laporan/spanduk/bs-tusir", laporanSpandukBsTusirRoutes);
app.use(
  "/api/laporan/spanduk/monitoring-hasil-proof",
  laporanSpandukMonitoringHasilProofRoutes,
);
app.use(
  "/api/laporan/spanduk/rekap-monitoring-by-spk",
  laporanSpandukRekapMonitoringBySpkRoutes,
);
app.use(
  "/api/laporan/spanduk/rekap-monitoring-by-gudang",
  laporanSpandukRekapMonitoringByGudangRoutes,
);
app.use(
  "/api/laporan/spanduk/pemakaian-bahan",
  laporanSpandukPemakaianBahanRoutes,
);
app.use(
  "/api/laporan/spanduk/stok-barang-jadi",
  laporanSpandukStokBarangJadiRoutes,
);
app.use(
  "/api/laporan/spanduk/ketercapaian-komitmen-kirim",
  laporanSpandukKetercapaianKomitmenKirimRoutes,
);
app.use(
  "/api/laporan/spanduk/laporan-persediaan",
  laporanPersediaanSpandukRoutes,
);
app.use("/api/laporan/spanduk/kartu-stok-kain", kartuStokKainSpandukRoutes);
app.use(
  "/api/laporan/spanduk/kartu-stok-bahan-penolong",
  kartuStokBahanPenolongSpandukRoutes,
);
app.use("/api/laporan/spanduk/laporan-lpk-bulanan", laporanLpkBulananRoutes);

app.use("/api/laporan/penjualan/penawaran-vs-spk", penawaranVsSpkRoutes);
app.use("/api/laporan/penjualan/realisasi-penawaran", realisasiPenawaranRoutes);
app.use("/api/laporan/penjualan/spk-vs-stbj", spkVsStbjRoutes);
app.use("/api/laporan/penjualan/spk-vs-sj", spkVsSjRoutes);
app.use("/api/laporan/penjualan/spk-vs-sj-vs-inv", spkVsSjVsInvRoutes);
app.use("/api/laporan/penjualan/map-vs-sj", mapVsSjRoutes);
app.use("/api/laporan/penjualan/map-vs-spk", mapVsSpkRoutes);

app.use(
  "/api/laporan/marketing/laporan-desain-marketing",
  laporanDesainMarketingRoutes,
);
app.use("/api/laporan/marketing/so-belum-komitmen", soBelumKomitmenRoutes);
app.use("/api/laporan/marketing/penawaran-vs-map", penawaranVsMapRoutes);
app.use("/api/laporan/marketing/target-spk", targetSpkRoutes);
app.use("/api/laporan/marketing/target-vs-realisasi", targetVsRealisasiRoutes);
app.use(
  "/api/laporan/marketing/proyeksi-vs-realisasi",
  proyeksiVsRealisasiRoutes,
);
app.use("/api/laporan/marketing/map-belum-realisasi", mapBelumRealisasiRoutes);
app.use("/api/laporan/marketing/spk-belum-closing", spkBelumClosingRoutes);
app.use("/api/laporan/marketing/realisasi-penjualan", realisasiPenjualanRoutes);
app.use("/api/laporan/marketing/rekap-map", rekapMapRoutes);
app.use("/api/laporan/marketing/rekap-penawaran", rekapPenawaranRoutes);
app.use("/api/laporan/marketing/revisi-map", revisiMemoSpkRoutes);
app.use(
  "/api/laporan/marketing/realisasi-kirim-spk",
  realisasiPengirimanSpkRoutes,
);
app.use(
  "/api/laporan/marketing/realisasi-kirim-memo",
  realisasiPengirimanMemoRoutes,
);
app.use("/api/laporan/marketing/proyeksi-bulanan", proyeksiBulananRoutes);
app.use("/api/laporan/marketing/kunjungan-sales", kunjunganSalesRoutes);
app.use(
  "/api/laporan/marketing/target-vs-achievement",
  targetVsAchievementRoutes,
);
app.use("/api/laporan/marketing/achievement-po", achievementPoRoutes);

app.use("/api/laporan/piutang/detail-piutang", detailPiutangRoutes);
app.use("/api/laporan/piutang/rekap-piutang", rekapPiutangRoutes);
app.use("/api/laporan/piutang/kartu-piutang", kartuPiutangRoutes);
app.use("/api/laporan/piutang/daftar-penerimaan", daftarPenerimaanRoutes);
app.use("/api/laporan/piutang/cek-gagal-link", cekGagalLinkRoutes);
app.use(
  "/api/laporan/piutang/spk-terkirim-belum-invoice",
  spkTerkirimBelumInvoiceRoutes,
);

app.use("/api/laporan/finance/list-jurnal", listJurnalRoutes);
app.use("/api/laporan/finance/buku-besar", bukuBesarRoutes);
app.use("/api/laporan/finance/kasbon-belum-selesai", kasbonBelumSelesaiRoutes);
app.use(
  "/api/laporan/finance/rekonsiliasi-bank",
  rekonsiliasiBankLaporanRoutes,
);
app.use("/api/laporan/finance/stok-finance", stokFinanceRoutes);
app.use("/api/laporan/finance/daftar-hutang", daftarHutangRoutes);
app.use("/api/laporan/finance/biaya-per-divisi", biayaPerDivisiRoutes);

app.use("/api/laporan/pembelian/po-outstanding", poOutstandingRoutes);
app.use(
  "/api/laporan/pembelian/rekap-belum-realisasi",
  rekapBelumRealisasiRoutes,
);
app.use("/api/laporan/pembelian/kartu-hutang", kartuHutangRoutes);
app.use("/api/laporan/pembelian/rekap-hutang", rekapHutangRoutes);
app.use(
  "/api/laporan/pembelian/penyelesaian-dana-belanja",
  penyelesaianDanaBelanjaRoutes,
);

app.use("/api/tools/users", userRoutes);
app.use("/api/tools/user-form", userFormRoutes);
app.use("/api/tools/approval", approvalRoutes);
app.use("/api/tools/relationship-map", relationshipMapRoutes);
app.use("/api/tools/sistem-informasi-bahan", informasiBahanRoutes);
app.use("/api/tools/agenda-kerja", agendaKerjaRoutes);
app.use("/api/tools/agenda-pic", agendaPicRoutes);
app.use("/api/tools/notulensi-meeting", notulensiMeetingRoutes);
app.use("/api/tools/notulensi-meeting-form", notulensiMeetingFormRoutes);
app.use("/api/tools/pengajuan-sistem", pengajuanSistemRoutes);
app.use("/api/tools/pengajuan-sistem-form", pengajuanSistemFormRoutes);
app.use("/api/tools/memo-internal", memoInternalRoutes);

app.use("/api/system/version", versionRoutes);
app.use("/api/mobile/update", appMobileRoutes);

// ── MMT LHK Routes ──
app.use("/api/mmt/lhk/mesin-cetak", mmtLhkMesinCetakRoutes);
app.use("/api/mmt/lhk-cetak", mmtLhkMesinCetakRoutes);

app.use("/api/mmt/lhk/cetak-mmt", mmtLhkCetakMmtRoutes);
app.use("/api/mmt/lhk-cetak-mmt", mmtLhkCetakMmtRoutes);

app.use("/api/mmt/lhk/tekstil", mmtLhkTekstilMmtRoutes);
app.use("/api/mmt/lhk-tekstil-mmt", mmtLhkTekstilMmtRoutes);

app.use("/api/mmt/lhk/finishing", mmtLhkFinishingRoutes);
app.use("/api/mmt/lhk-finishing", mmtLhkFinishingRoutes);

app.use("/api/mmt/lhk/proof", mmtLhkProofRoutes);
app.use("/api/mmt/lhk-proof", mmtLhkProofRoutes);

app.use("/api/mmt/lhk/paperprint", mmtLhkPaperprintRoutes);
app.use("/api/mmt/lhk-paperprint", mmtLhkPaperprintRoutes);

app.use("/api/mmt/lhk/sublim", mmtLhkSublimRoutes);
app.use("/api/mmt/lhk-sublim", mmtLhkSublimRoutes);

app.use("/api/mmt/lhk/layout", mmtLhkLayoutRoutes);
app.use("/api/mmt/lhk-layout", mmtLhkLayoutRoutes);

app.use("/api/mmt/lhk/pola", mmtLhkPolaRoutes);
app.use("/api/mmt/lhk-pola", mmtLhkPolaRoutes);

// ==========================================
// MMT ROUTES (Struktur 1-to-1 Tab Transaksi)
// ==========================================

// 1. Daftar
app.use("/api/mmt/daftar/bahan", mmtMasterBahanRoutes);
app.use("/api/mmt/master-bahan", mmtMasterBahanRoutes);
app.use("/api/mmt/daftar/operator", mmtOperatorRoutes);
app.use("/api/mmt/operator", mmtOperatorRoutes);
app.use("/api/mmt/daftar/mesin", mmtMesinRoutes);
app.use("/api/mmt/mesin", mmtMesinRoutes);
app.use("/api/mmt/daftar/lookup", mmtLookupGdgMesinRoutes);
app.use("/api/mmt/lookup", mmtLookupGdgMesinRoutes);
app.use("/api/mmt/daftar/lookup-pabrik", mmtLookupPabrikRoutes);
app.use("/api/mmt/lookup-pabrik", mmtLookupPabrikRoutes);
app.use("/api/mmt/daftar/master-obat", mmtMasterObatRoutes);
app.use("/api/mmt/master-obatt", mmtMasterObatRoutes);

// 2. Finance
app.use("/api/mmt/finance/po-bahan-mmt", mmtPoBahanRoutes);
app.use("/api/mmt/po-bahan-mmt", mmtPoBahanRoutes);
app.use("/api/mmt/finance/po-external-mmt", mmtPoExtRoutes);
app.use("/api/mmt/po-external-mmt", mmtPoExtRoutes);
app.use("/api/mmt/finance/po-jasa-mmt", mmtPoJasaRoutes);
app.use("/api/mmt/po-jasa-mmt", mmtPoJasaRoutes);
app.use("/api/mmt/finance/retur-beli", mmtReturBeliRoutes);
app.use("/api/mmt/retur-beli", mmtReturBeliRoutes);
app.use("/api/mmt/finance/invoice-pembelian", mmtInvoicePembelianRoutes);
app.use("/api/mmt/invoice", mmtInvoicePembelianRoutes);
app.use("/api/mmt/finance/voucher-pelunasan", mmtVoucherPelunasanRoutes);
app.use("/api/mmt/voucher-pelunasan", mmtVoucherPelunasanRoutes);

// 3. Bahan Baku & Produksi
app.use(
  "/api/mmt/bahan-baku-produksi/permintaan-pembelian",
  mmtPermintaanPembelianRoutes,
);
app.use("/api/mmt/permintaan-pembelian", mmtPermintaanPembelianRoutes);
app.use(
  "/api/mmt/bahan-baku-produksi/pengajuan-permintaan",
  mmtPermintaanPembelianRoutes,
);
app.use("/api/mmt/pengajuan-permintaan", mmtPermintaanPembelianRoutes);

app.use(
  "/api/mmt/bahan-baku-produksi/purchase-request",
  mmtPermintaanBahanRoutes,
);
app.use("/api/mmt/purchase-request", mmtPermintaanBahanRoutes);
app.use(
  "/api/mmt/bahan-baku-produksi/permintaan-bahan",
  mmtPermintaanBahanRoutes,
);
app.use("/api/mmt/permintaan-bahan", mmtPermintaanBahanRoutes);
app.use(
  "/api/mmt/bahan-baku-produksi/permintaan-bahan-gudang-utama",
  mmtPermintaanBahanRoutes,
);

app.use(
  "/api/mmt/bahan-baku-produksi/penerimaan-bahan",
  mmtPenerimaanBahanRoutes,
);
app.use("/api/mmt/penerimaan-bahan", mmtPenerimaanBahanRoutes);

app.use("/api/mmt/bahan-baku-produksi/mutasi-bahan", mmtMutasiGudangRoutes);
app.use("/api/mmt/mutasi-gudang", mmtMutasiGudangRoutes);

app.use("/api/mmt/bahan-baku-produksi/koreksi-stok", mmtKoreksiStokRoutes);
app.use("/api/mmt/koreksi-stok", mmtKoreksiStokRoutes);

app.use(
  "/api/mmt/bahan-baku-produksi/pengajuan-koreksi-stok",
  mmtPengajuanKoreksiStokRoutes,
);
app.use("/api/mmt/pengajuan-koreksi-stok", mmtPengajuanKoreksiStokRoutes);

app.use("/api/mmt/bahan-baku-produksi/stok-opname", mmtStokOpnameRoutes);
app.use("/api/mmt/stok-opname", mmtStokOpnameRoutes);

app.use(
  "/api/mmt/bahan-baku-produksi/permintaan-produksi",
  mmtPermintaanProduksiBahanRoutes,
);
app.use("/api/mmt/permintaan-produksi-bahan", mmtPermintaanProduksiBahanRoutes);

app.use(
  "/api/mmt/bahan-baku-produksi/realisasi-produksi",
  mmtPermintaanProduksiRoutes,
);
app.use("/api/mmt/permintaan-produksi", mmtPermintaanProduksiRoutes);

app.use("/api/mmt/bahan-baku-produksi/pinjam", mmtPinjamRoutes);
app.use("/api/mmt/request-pinjam", mmtPinjamRoutes);

app.use("/api/mmt/bahan-baku-produksi/retur-produksi", mmtReturProduksiRoutes);
app.use("/api/mmt/retur-produksi", mmtReturProduksiRoutes);

app.use("/api/mmt/bahan-baku-produksi/stok-gudang", mmtStokGudangRoutes);
app.use("/api/mmt/stok-gudang", mmtStokGudangRoutes);

// 3b. Barcode
app.use("/api/mmt/bahan-baku-produksi/barcode/create", mmtCreateBarcodeRoutes);
app.use("/api/mmt/create-barcode", mmtCreateBarcodeRoutes);
app.use("/api/mmt/recreate-barcode", mmtCreateBarcodeRoutes);

app.use("/api/mmt/bahan-baku-produksi/barcode/search", mmtSearchBarcodeRoutes);
app.use("/api/mmt/search-barcode", mmtSearchBarcodeRoutes);

app.use(
  "/api/mmt/bahan-baku-produksi/barcode/kartu-stok",
  mmtKartuBarcodeRoutes,
);
app.use("/api/mmt/kartu-barcode", mmtKartuBarcodeRoutes);
app.use("/api/mmt/lap-kartu-stok", mmtKartuBarcodeRoutes);

// 4. Transaksi Khusus - Maklon
app.use("/api/mmt/transaksi-khusus/maklon/barang", mmtMaklonBarangRoutes);
app.use("/api/mmt/maklon/barang", mmtMaklonBarangRoutes);
app.use("/api/mmt/maklon-barang", mmtMaklonBarangRoutes);

app.use(
  "/api/mmt/transaksi-khusus/maklon/sj-hasil-maklon",
  mmtSjHasilMaklonRoutes,
);
app.use("/api/mmt/sj-hasil-maklon", mmtSjHasilMaklonRoutes);

// 4b. Transaksi Khusus - MAP
app.use("/api/mmt/transaksi-khusus/map/memo", mmtMapRoutes);
app.use("/api/mmt/map", mmtMapRoutes);

app.use("/api/mmt/transaksi-khusus/map/bast", mmtBastMapRoutes);
app.use("/api/mmt/bast-map", mmtBastMapRoutes);

app.use("/api/mmt/transaksi-khusus/map/relationship", mmtRelationshipMapRoutes);
app.use("/api/mmt/relationship-map", mmtRelationshipMapRoutes);

// 4c. Transaksi Khusus - SPK & Order Terkait
app.use("/api/mmt/transaksi-khusus/spk-order/so-to-spk", mmtSoToSpkRoutes);
app.use("/api/mmt/so-to-spk", mmtSoToSpkRoutes);
app.use("/api/mmt/so-spk", mmtSoToSpkRoutes);

app.use("/api/mmt/transaksi-khusus/spk-order/spk", mmtSpkRoutes);
app.use("/api/mmt/spk", mmtSpkRoutes);

app.use(
  "/api/mmt/transaksi-khusus/spk-order/planning-produksi",
  mmtPlanningProduksiRoutes,
);
app.use("/api/mmt/planning-produksi", mmtPlanningProduksiRoutes);

app.use(
  "/api/mmt/transaksi-khusus/spk-order/komitmen-kirim",
  mmtKomitmenKirimRoutes,
);
app.use("/api/mmt/komitmen-kirim", mmtKomitmenKirimRoutes);

app.use(
  "/api/mmt/transaksi-khusus/spk-order/mutasi-internal",
  mmtMutasiInternalRoutes,
);
app.use("/api/mmt/mutasi-internal", mmtMutasiInternalRoutes);

app.use(
  "/api/mmt/transaksi-khusus/spk-order/po-paperprint",
  mmtPoPaperprintRoutes,
);
app.use("/api/mmt/po-paperprint", mmtPoPaperprintRoutes);

app.use("/api/mmt/transaksi-khusus/spk-order/po-internal", mmtPoInternalRoutes);
app.use("/api/mmt/po-internal", mmtPoInternalRoutes);

app.use(
  "/api/mmt/transaksi-khusus/spk-order/penerimaan-po-external",
  mmtPenerimaanPoExtRoutes,
);
app.use("/api/mmt/penerimaan-po-external", mmtPenerimaanPoExtRoutes);
// Alias kanonis frontend (selaras sistem MMT standalone): FE memanggil
// /api/mmt/penerimaan-po-ext-mmt/* — tanpa mount ini semua request 404.
app.use("/api/mmt/penerimaan-po-ext-mmt", mmtPenerimaanPoExtRoutes);

// 4d. Transaksi Khusus - Pengiriman
app.use("/api/mmt/transaksi-khusus/pengiriman/stbj", mmtStbjRoutes);
app.use("/api/mmt/stbj", mmtStbjRoutes);

app.use("/api/mmt/transaksi-khusus/pengiriman/stbj-mmt", mmtStbjMmtRoutes);
app.use("/api/mmt/daftar/stbj", mmtStbjMmtRoutes);
app.use("/api/mmt/laporan-stbj", mmtStbjMmtRoutes);

app.use(
  "/api/mmt/transaksi-khusus/pengiriman/surat-jalan",
  mmtSuratJalanRoutes,
);
app.use("/api/mmt/surat-jalan", mmtSuratJalanRoutes);

app.use(
  "/api/mmt/transaksi-khusus/pengiriman/surat-jalan-map",
  mmtSuratJalanMapRoutes,
);
app.use("/api/mmt/surat-jalan-map", mmtSuratJalanMapRoutes);

app.use(
  "/api/mmt/transaksi-khusus/pengiriman/jadwal-kirim",
  mmtJadwalKirimRoutes,
);
app.use("/api/mmt/jadwal-kirim", mmtJadwalKirimRoutes);

// 5. Laporan MMT
app.use("/api/mmt/laporan/spk-mmt", mmtLaporanSpkRoutes);
app.use("/api/mmt/laporan-spk-mmt", mmtLaporanSpkRoutes);

app.use("/api/mmt/laporan/lmkp-mmt", mmtLaporanLmkpRoutes);
app.use("/api/mmt/monitoring/laporan-lmkp", mmtLaporanLmkpRoutes);

app.use("/api/mmt/laporan/monitoring-finishing", mmtMonitoringFinishingRoutes);
app.use("/api/mmt/monitoring-finishing", mmtMonitoringFinishingRoutes);

app.use("/api/mmt/laporan/monitoring-bs", mmtMonitoringBsRoutes);
app.use("/api/mmt/laporan-bs", mmtMonitoringBsRoutes);

app.use("/api/mmt/laporan/monitoring-cetak", mmtMonitoringCetakRoutes);
app.use("/api/mmt/monitoring-cetak", mmtMonitoringCetakRoutes);

app.use("/api/mmt/laporan/monitoring-tekstil", mmtMonitoringTekstilRoutes);
app.use("/api/mmt/monitoring-tekstil", mmtMonitoringTekstilRoutes);

app.use("/api/mmt/laporan/monitoring-proof", mmtMonitoringProofRoutes);
app.use("/api/mmt/monitoring-proof", mmtMonitoringProofRoutes);

app.use("/api/mmt/laporan/monitoring-sublim", mmtMonitoringSublimRoutes);
app.use("/api/mmt/monitoring-sublim", mmtMonitoringSublimRoutes);

app.use(
  "/api/mmt/laporan/monitoring-paperprint",
  mmtMonitoringPaperprintRoutes,
);
app.use("/api/mmt/monitoring-paperprint", mmtMonitoringPaperprintRoutes);

app.use(
  "/api/mmt/laporan/monitoring-jadwal-kirim",
  mmtMonitoringJadwalKirimRoutes,
);
app.use("/api/mmt/monitoring-jadwal-kirim", mmtMonitoringJadwalKirimRoutes);

app.use("/api/mmt/laporan/ls-bahan-utama", mmtLsBahanUtamaRoutes);
app.use("/api/mmt/laporan-ls-bahan-utama", mmtLsBahanUtamaRoutes);
app.use("/api/report/produksi-mmt/ls-bahan-utama", mmtLsBahanUtamaRoutes);

app.use("/api/mmt/laporan/ls-bahan-penolong", mmtLsBahanPenolongRoutes);
app.use("/api/mmt/laporan-ls-bahan-penolong", mmtLsBahanPenolongRoutes);

app.use("/api/mmt/laporan/barang-jadi", mmtBarangJadiRoutes);
app.use("/api/mmt/laporan-barang-jadi", mmtBarangJadiRoutes);

app.use("/api/mmt/laporan/plan-vs-lhk", mmtPlanVsLhkRoutes);
app.use("/api/mmt/laporan-plan-vs-lhk", mmtPlanVsLhkRoutes);

app.use("/api/mmt/laporan/lhk", mmtLaporanLhkRoutes);
app.use("/api/mmt/laporan-lhk", mmtLaporanLhkRoutes);

app.use("/api/mmt/laporan/kirim", mmtKirimanRoutes);
app.use("/api/mmt/laporan-kirim", mmtKirimanRoutes);

app.use("/api/mmt/laporan/pemakaian-bahan", mmtPemakaianBahanRoutes);
app.use("/api/mmt/lap-pemakaian-bahan", mmtPemakaianBahanRoutes);

// 6. Shared ERP Aliases for MMT compatibility
app.use("/api/mmt/customer", customerRoutes);
app.use("/api/mmt/dashboard", dashboardRoutes);
app.use("/api/mmt/mppb", mmtMppbRoutes);
app.use("/api/mmt/bahan-baku-produksi/mppb", mmtMppbRoutes);
app.use("/api/mmt/sales-order", salesOrderRoutes);
app.use("/api/mmt/manage-user", userRoutes);

const httpServer = http.createServer(app);
const io = initSocket(httpServer);

// Supaya controller/service lain bisa akses instance io kalau perlu
// broadcast dari REST endpoint (dipakai di Fase 2/3 nanti)
app.set("io", io);

const PORT = process.env.PORT || 3088;
httpServer.listen(PORT, () => {
  console.log(`Server Manksi running on port ${PORT}`);
});
require("./services/tools/notifikasiService").mulaiPengirim();

// ── Scheduler Komitmen Kirim Kaosan ──
const cron = require("node-cron");
const penjadwalanPpicFormService = require("./services/ppic/penjadwalanPpicFormService");

cron.schedule(
  "10 1 * * *",
  async () => {
    try {
      console.log(
        "[cron] Header Kaosan:",
        await penjadwalanPpicFormService.jalankanHeaderKaosan(),
      );
    } catch (e) {
      console.error("[cron] Header Kaosan gagal:", e);
    }
    try {
      console.log(
        "[cron] Snapshot Konseling:",
        await penjadwalanPpicFormService.jalankanSnapshotKonselingKaosan(),
      );
    } catch (e) {
      console.error("[cron] Snapshot Konseling gagal:", e);
    }
  },
  { timezone: "Asia/Jakarta" },
);
