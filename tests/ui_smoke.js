'use strict';
/**
 * Uji UI end-to-end: ui_app.html dijalankan di jsdom, google.script.run
 * dihubungkan ke backend (apiCall) di atas simulasi Sheets.
 *
 * Prasyarat:
 *   npm install
 *   node tests/ui_smoke.js
 *
 * Catatan:
 *   tests/mock_gas.js harus tersedia di working tree. Smoke test ini sengaja
 *   menggunakan backend asli dari source repository, bukan mock API frontend.
 */
let JSDOM;
try {
  ({ JSDOM } = require('jsdom'));
} catch (e) {
  console.log('jsdom belum terpasang: jalankan npm install.');
  process.exit(0);
}

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { createGasMock } = require('./mock_gas');

const ROOT = path.join(__dirname, '..');
const FILES = [
  'config_schema.js',
  'config_app.js',
  'config_seed.js',
  'utils_schema.js',
  'utils_core.js',
  'validators_auth.js',
  'validators_tx.js',
  'repo_base.js',
  'svc_config.js',
  'svc_auth.js',
  'svc_account.js',
  'svc_master.js',
  'svc_transaction.js',
  'ctrl_base.js',
  'ctrl_data.js',
  'ctrl_web.js',
  'admin_tools.js',
  'setup_database.js'
];

const gas = createGasMock();
const ctx = vm.createContext(Object.assign({ __off: 0 }, gas.globals));
FILES.forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f }));
const run = (c) => vm.runInContext(c, ctx);
const callApi = (ep, tok, p) =>
  JSON.parse(run('JSON.stringify(apiCall(' +
    JSON.stringify(ep) + ',' +
    JSON.stringify(tok === undefined ? null : tok) + ',' +
    JSON.stringify(p === undefined ? null : p) + '))'));

assert.strictEqual(JSON.parse(run('JSON.stringify(setupDatabase())')).ok, true);
const ss = gas.spreadsheets[gas.props.DB_SPREADSHEET_ID];
const raw = (sh, r, c, v) => {
  if (v === '' || v == null) sh.cells.delete(r + ',' + c);
  else sh.cells.set(r + ',' + c, v);
};

const cfg = ss.getSheetByName('CONFIG');
for (let r = 2; r <= cfg.getLastRow(); r++) {
  if (cfg.getRange(r, 1).getValue() === 'auth_pbkdf2_iterations') {
    raw(cfg, r, 2, '1000');
  }
}

const us = ss.getSheetByName('USERS');
raw(us, 2, 2, 'arif@example.com');
raw(us, 2, 4, 'OWNER');
raw(us, 2, 5, true);
raw(us, 3, 2, 'nia@example.com');
raw(us, 3, 4, 'MEMBER');
raw(us, 3, 5, true);

gas.logs.length = 0;
run('adminIssueSetupCodes()');
const codeLog = gas.logs.filter((l) => /Kode setup/.test(l)).pop();
assert(codeLog, 'kode setup tidak ditemukan di log');
const match = codeLog.match(/USR-001 \| \S+ \| ([A-Z2-9-]{14})/);
assert(match, 'format kode setup tidak sesuai');
const CODE = match[1];

const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'ui_app.html'), 'utf8'), {
  runScripts: 'dangerously',
  url: 'https://app.example.test/',
  pretendToBeVisual: true,
  beforeParse(window) {
    window.scrollTo = () => {};
    window.google = {
      script: {
        run: (function make(h) {
          return {
            withSuccessHandler(fn) {
              return Object.assign(make(h), { _ok: fn, _fail: h._fail });
            },
            withFailureHandler(fn) {
              return Object.assign(make(h), { _ok: h._ok, _fail: fn });
            },
            apiCall(ep, tok, p) {
              const self = this;
              setTimeout(() => {
                try {
                  self._ok(JSON.parse(JSON.stringify(callApi(ep, tok, p))));
                } catch (e) {
                  if (self._fail) self._fail(e);
                }
              }, 0);
            }
          };
        })({})
      }
    };
  }
});

const { window } = dom;
const doc = window.document;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, what) {
  for (let i = 0; i < 200; i++) {
    let v;
    try {
      v = fn();
    } catch (e) {
      v = null;
    }
    if (v) return v;
    await sleep(10);
  }
  throw new Error('timeout menunggu: ' + what);
}

const $$ = (sel) => Array.from(doc.querySelectorAll(sel));
const btn = (label) =>
  $$('button').find((b) => b.textContent.trim() === label && !b.classList.contains('hidden'));
const type = (el, value) => {
  assert(el, 'elemen input tidak ditemukan');
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
  el.dispatchEvent(new window.Event('change', { bubbles: true }));
};
const labelInput = (label) => {
  const l = $$('label').find((x) => x.textContent.trim().startsWith(label));
  return l && l.nextElementSibling;
};
const text = () => doc.body.textContent;

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log('  PASS  ' + name);
  } catch (e) {
    results.push(false);
    console.log(
      '  FAIL  ' + name + '\n        ' +
      String(e.stack || e).split('\n').slice(0, 5).join('\n        ')
    );
  }
}

(async () => {
  console.log('\n== UI end-to-end (jsdom + backend + simulasi Sheets) ==');

  await step('layar login tampil; navigasi dan header tersembunyi', async () => {
    await waitFor(() => labelInput('Email'), 'form login');
    assert(doc.getElementById('nav').classList.contains('hidden'));
    assert(doc.getElementById('hdr').classList.contains('hidden'));
  });

  await step('login dengan kode setup -> wajib buat kata sandi baru -> masuk ke beranda', async () => {
    type(labelInput('Email'), 'arif@example.com');
    type(labelInput('Kata sandi atau kode setup'), CODE);
    btn('Masuk').click();

    await waitFor(() => text().includes('Buat kata sandi baru'), 'layar ganti sandi');

    type(labelInput('Kata sandi saat ini'), CODE);
    type(labelInput('Kata sandi baru'), 'Kopi-Hangat-Pagi-77');
    type(labelInput('Ulangi kata sandi baru'), 'Kopi-Hangat-Pagi-76');
    btn('Simpan kata sandi').click();

    await waitFor(() => text().includes('tidak sama'), 'pesan ulangi tidak sama');

    type(labelInput('Ulangi kata sandi baru'), 'Kopi-Hangat-Pagi-77');
    btn('Simpan kata sandi').click();

    await waitFor(() => text().includes('Total saldo semua rekening aktif'), 'beranda');
    assert(text().includes('Belum ada rekening'));
    assert(!doc.getElementById('nav').classList.contains('hidden'));
  });

  await step('tambah rekening BCA (saldo awal Rp1.000.000) -> muncul dengan saldo', async () => {
    btn('Rekening').click();
    await waitFor(() => text().includes('Tambah rekening'), 'tab rekening');
    type(labelInput('Nama rekening'), 'BCA');
    type(labelInput('Saldo awal'), '1000000');

    const dateIn = labelInput('Tanggal saldo awal');
    type(dateIn, run('addDaysIso_(isoDate_(nowDate_()), -10)'));

    btn('Tambah rekening').click();
    await waitFor(() => text().includes('Rp1.000.000') && text().includes('BCA'), 'rekening baru');
  });

  await step('tambah kategori pemasukan "Gaji" lewat tab Lainnya', async () => {
    btn('Lainnya').click();
    await waitFor(() => text().includes('Tambah kategori'), 'tab lainnya');
    type(labelInput('Nama'), 'Gaji');
    const sel = labelInput('Jenis');
    sel.value = 'INCOME';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    btn('Tambah kategori').click();
    await waitFor(() => text().includes('Gaji'), 'kategori Gaji');
  });

  await step('catat pengeluaran Rp100.000: tersimpan, tampil bertanda minus, saldo menjadi Rp900.000', async () => {
    btn('Transaksi').click();
    await waitFor(() => btn('+ Transaksi'), 'tab transaksi');
    btn('+ Transaksi').click();
    await waitFor(() => labelInput('Nominal'), 'formulir');

    type(labelInput('Nominal'), '100000');
    assert.strictEqual(labelInput('Nominal').value, '100.000');

    const cat = labelInput('Kategori');
    cat.value = 'CAT-004';
    cat.dispatchEvent(new window.Event('change', { bubbles: true }));
    type(labelInput('Keterangan'), 'Bensin Pertamax');
    btn('Simpan').click();

    await waitFor(
      () => text().includes('Bensin Pertamax') && text().includes('-Rp100.000'),
      'transaksi di daftar'
    );

    btn('Beranda').click();
    await waitFor(() => text().includes('Rp900.000'), 'saldo beranda');
    assert(text().includes('Transfer antar rekening'));
  });

  await step('transaksi serupa memunculkan peringatan duplikat; "Tetap simpan" menyimpannya', async () => {
    btn('Transaksi').click();
    await waitFor(() => btn('+ Transaksi'), 'tab');
    btn('+ Transaksi').click();
    await waitFor(() => labelInput('Nominal'), 'formulir');

    type(labelInput('Nominal'), '100000');
    const cat = labelInput('Kategori');
    cat.value = 'CAT-004';
    cat.dispatchEvent(new window.Event('change', { bubbles: true }));
    type(labelInput('Keterangan'), 'Bensin Pertamax');
    btn('Simpan').click();

    await waitFor(() => btn('Tetap simpan (ini transaksi terpisah)'), 'tombol konfirmasi duplikat');
    btn('Tetap simpan (ini transaksi terpisah)').click();

    await waitFor(
      () => $$('.item .t').filter((e) => e.textContent.includes('Bensin Pertamax')).length === 2,
      'dua transaksi'
    );
  });

  await step('batalkan butuh konfirmasi dua langkah; transaksi hilang dari daftar dan saldo kembali', async () => {
    btn('Batalkan').click();
    await waitFor(() => btn('Ya'), 'konfirmasi');
    btn('Ya').click();

    await waitFor(
      () => $$('.item .t').filter((e) => e.textContent.includes('Bensin Pertamax')).length === 1,
      'satu transaksi tersisa'
    );

    btn('Beranda').click();
    await waitFor(() => text().includes('Rp900.000'), 'saldo setelah batal');
  });

  await step('isi keterangan berbahaya tampil sebagai teks dan tidak dieksekusi', async () => {
    const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2<\\/script>';
    const r = JSON.parse(
      run('JSON.stringify(apiCall("auth.login", null, {email:"arif@example.com", password:"Kopi-Hangat-Pagi-77"}))')
    );
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const tok = r.data.token;

    const t = callApi('transactions.create', tok, {
      transaction_date: run('isoDate_(nowDate_())'),
      transaction_type: 'EXPENSE',
      account_id: 'ACC-001',
      category_id: 'CAT-004',
      amount: 5000,
      description: evil,
      payment_method: 'CASH'
    });
    assert.strictEqual(t.ok, true, JSON.stringify(t));

    btn('Transaksi').click();
    await waitFor(() => text().includes('onerror'), 'teks berbahaya tampil sebagai teks');
    await sleep(30);

    assert.strictEqual(doc.querySelectorAll('main img, main script').length, 0);
    assert.strictEqual(window.__pwned, undefined);
  });

  await step('keluar -> kembali ke login; token dibuang dari sessionStorage; tidak ada data di layar', async () => {
    btn('Lainnya').click();
    await waitFor(() => btn('Keluar'), 'tombol keluar');
    btn('Keluar').click();

    await waitFor(() => text().includes('Anda sudah keluar'), 'layar login');
    assert.strictEqual(window.sessionStorage.getItem('krt_t'), null);
    assert(!text().includes('Bensin'));
  });

  const failed = results.filter((x) => !x).length;
  console.log(
    '\n' + (results.length - failed) + '/' + results.length +
    ' langkah UI lulus' + (failed ? ' | GAGAL: ' + failed : '')
  );
  process.exit(failed ? 1 : 0);
})();
