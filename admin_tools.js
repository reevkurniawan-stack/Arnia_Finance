/**
 * admin_tools.gs | Phase 3
 * Fungsi untuk dijalankan pemilik dari editor Apps Script.
 *
 * PENTING: fungsi publik dapat dipanggil dari browser oleh pengunjung Web App (berjalan sebagai pemilik).
 * Semua fungsi di sini wajib memanggil assertOwnerCaller_() PERTAMA. Pada akun Gmail pribadi, email pengunjung
 * non-pemilik kosong (terbukti di uji akses), sedangkan pemilik yang menjalankan dari editor punya email yang
 * sama dengan akun efektif; pemeriksaan ini menolak semua pemanggil lain.
 */

function assertOwnerCaller_() {
  let active = '', effective = '';
  try {
    active = Session.getActiveUser().getEmail();
    effective = Session.getEffectiveUser().getEmail();
  } catch (e) { fail_('FORBIDDEN', 'Identitas pemanggil tidak dapat diverifikasi.'); }
  if (!active || !effective || active !== effective) fail_('FORBIDDEN', 'Fungsi ini hanya untuk pemilik skrip.');
}

// ----------------------------------------------------------- kode setup / reset
function adminIssueSetupCodes() { return adminIssueCodes_(false); }
function adminIssueResetCodes() { return adminIssueCodes_(true); }

function adminIssueCodes_(resetAll) {
  assertOwnerCaller_();
  resetRuntimeCaches_();
  const issued = issueSetupCodes_(resetAll);
  const lines = ['Kode setup (tampil SEKALI di log ini; berlaku terbatas; wajib diganti saat login pertama):'];
  issued.forEach(function (r) { lines.push('  ' + r.user_id + ' | ' + r.email + ' | ' + r.code + ' | berlaku s/d ' + r.expires_at); });
  if (!issued.length) lines.push('  (tidak ada pengguna yang perlu kode. Gunakan adminIssueResetCodes() untuk mengatur ulang semua pengguna aktif.)');
  Logger.log(lines.join('\n'));
  return { issued: issued.length }; // kode TIDAK ikut dikembalikan
}

// ---------------------------------------------------------------- benchmark
function benchmarkPasswordHash() {
  assertOwnerCaller_();
  const out = [];
  [10000, 30000, 50000, 100000].forEach(function (it) {
    const t0 = Date.now();
    pbkdf2Sha256_(utf8Bytes_('benchmark-password'), utf8Bytes_('benchmark-salt-0001'), it, 32);
    out.push(it + ' iterasi: ' + (Date.now() - t0) + ' ms');
  });
  Logger.log('benchmarkPasswordHash (satu verifikasi login = satu kali hash):\n  ' + out.join('\n  ') +
    '\nBila 50.000 iterasi > 2000 ms, turunkan auth_pbkdf2_iterations di CONFIG.');
  return out;
}

// ---------------------------------------------------------- uji langsung Sheets
/**
 * Memverifikasi asumsi yang tidak bisa diuji di luar Google: perilaku sel teks, boolean, tanggal, cache, lock,
 * dan kecepatan hash. Membuat sheet sementara "_SELFTEST" di DB lalu menghapusnya. Tidak menyentuh data lain.
 */
function selfTestLive() {
  assertOwnerCaller_();
  resetRuntimeCaches_();
  const results = [];
  const rec = function (name, ok, detail) { results.push((ok ? 'LULUS  ' : 'GAGAL  ') + name + (detail ? ' | ' + detail : '')); };
  const ss = getDb_();
  let sh = ss.getSheetByName('_SELFTEST');
  if (sh) ss.deleteSheet(sh);
  sh = ss.insertSheet('_SELFTEST');
  try {
    // 1. Teks berawalan rumus. Tanpa sanitasi Sheets mengeksekusinya sebagai rumus walau sel berformat teks.
    sh.getRange(1, 1, 1, 1).setNumberFormats([['@']]);
    sh.getRange(1, 1, 1, 1).setValues([['=1+1']]);
    const unsanFormula = sh.getRange(1, 1, 1, 1).getFormulas()[0][0];
    rec('INFO: "=1+1" ditulis TANPA sanitasi ke sel format teks', true, unsanFormula ? 'dieksekusi sebagai rumus (sanitasi wajib)' : 'tetap teks');

    const probes = ['=1+1', '=HYPERLINK("http://x","y")', '-5 diskon', '+62812', '@SUM(1,1)', 'biasa'];
    sh.getRange(2, 1, 1, probes.length).setNumberFormats([probes.map(function () { return '@'; })]);
    sh.getRange(2, 1, 1, probes.length).setValues([probes.map(sanitizeText_)]);
    const back = sh.getRange(2, 1, 1, probes.length).getValues()[0];
    const fms = sh.getRange(2, 1, 1, probes.length).getFormulas()[0];
    rec('sanitizeText_: semua nilai kembali persis sama dan tidak ada rumus', probes.every(function (p, i) { return back[i] === p && fms[i] === ''; }),
      'terbaca=' + JSON.stringify(back) + ' rumus=' + JSON.stringify(fms));
    // jalur update: nilai yang dibaca (tanpa apostrof) disanitasi ulang lalu ditulis lagi
    sh.getRange(3, 1, 1, probes.length).setNumberFormats([probes.map(function () { return '@'; })]);
    sh.getRange(3, 1, 1, probes.length).setValues([back.map(sanitizeText_)]);
    const back2 = sh.getRange(3, 1, 1, probes.length).getValues()[0];
    const fms2 = sh.getRange(3, 1, 1, probes.length).getFormulas()[0];
    rec('tulis ulang nilai hasil baca (jalur update) tetap teks', probes.every(function (p, i) { return back2[i] === p && fms2[i] === ''; }),
      'terbaca=' + JSON.stringify(back2));

    // 2. Boolean, tanggal, angka
    sh.getRange(4, 1, 1, 3).setValues([[true, new Date(2026, 11, 22, 10, 30, 0), 1234567]]);
    const t = sh.getRange(4, 1, 1, 3).getValues()[0];
    rec('boolean kembali sebagai boolean', t[0] === true, typeof t[0]);
    rec('tanggal kembali sebagai Date', Object.prototype.toString.call(t[1]) === '[object Date]', String(t[1]));
    rec('angka kembali sebagai number', t[2] === 1234567, typeof t[2]);

    // 3. getLastRow tidak tercemar
    rec('getLastRow sesuai (4)', sh.getLastRow() === 4, String(sh.getLastRow()));
  } finally {
    ss.deleteSheet(sh);
  }

  // 4. CacheService
  const cache = CacheService.getScriptCache();
  const k = 'selftest:' + Utilities.getUuid();
  cache.put(k, 'x', 30);
  rec('CacheService put/get', cache.get(k) === 'x');
  cache.remove(k);
  rec('CacheService remove', cache.get(k) === null);

  // 5. LockService
  const lock = LockService.getScriptLock();
  const got = lock.tryLock(5000);
  if (got) lock.releaseLock();
  rec('LockService tryLock/release', got);

  // 6. UUID
  const seen = {};
  let uniq = true;
  for (let i = 0; i < 100; i++) { const u = Utilities.getUuid(); if (seen[u]) uniq = false; seen[u] = true; }
  rec('Utilities.getUuid unik (100x)', uniq);

  // 7. Kecepatan hash dan kebenaran
  const iter = getConfigValue_('auth_pbkdf2_iterations');
  const t0 = Date.now();
  const h = hashPassword_('Uji-selftest-123', iter);
  const tHash = Date.now() - t0;
  const t1 = Date.now();
  const okv = verifyPassword_('Uji-selftest-123', h) && !verifyPassword_('salah', h);
  const tVer = Date.now() - t1;
  rec('hash+verifikasi kata sandi benar (' + iter + ' iterasi)', okv, 'hash ' + tHash + ' ms, verifikasi 2x ' + tVer + ' ms');
  // vektor uji baku RFC 6070-style untuk PBKDF2-HMAC-SHA256 (password/salt, 1 iterasi)
  const vec = bytesToHex_(pbkdf2Sha256_(utf8Bytes_('password'), utf8Bytes_('salt'), 1, 32));
  rec('PBKDF2-SHA256 cocok vektor baku', vec === '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b', vec.slice(0, 16) + '...');

  const failed = results.filter(function (r) { return r.indexOf('GAGAL') === 0; }).length;
  Logger.log('selfTestLive: ' + (failed ? failed + ' GAGAL' : 'SEMUA LULUS') + '\n  ' + results.join('\n  '));
  return { failed: failed, total: results.length };
}