/**
 * ctrl_web.gs | Phase 3
 * Pintu masuk Web App. Halaman dilayani untuk siapa pun yang punya akun Google; data hanya dapat diakses
 * setelah login aplikasi (apiCall). Halaman TIDAK memuat data apa pun dan tidak menampilkan ID spreadsheet.
 */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('ui_app')
    .setTitle('Keuangan Rumah Tangga')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
