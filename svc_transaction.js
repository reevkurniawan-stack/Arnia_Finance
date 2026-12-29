/**
 * svc_transaction.gs | Phase 4
 * Modul transaksi. Semua tulis: withWriteLock_ -> validasi (validators_tx.gs) -> repository -> audit otomatis.
 *  - Tidak ada hapus fisik: koreksi lewat ubah, atau BATALKAN (VOID) / PULIHKAN (RESTORE) yang teraudit.
 *  - TRANSFER bukan pemasukan/pengeluaran; tidak pernah masuk total.
 *  - Duplikat: peringatan DUPLICATE_WARNING (boleh dikonfirmasi); idempotency_key: pengiriman ulang tidak membuat baris baru.
 */

function loadRefs_() {
  const by = function (rows, key) { const m = {}; rows.forEach(function (r) { m[r[key]] = r; }); return m; };
  return {
    accounts: by(readAllRows_('ACCOUNTS'), 'account_id'),
    categories: by(readAllRows_('CATEGORIES'), 'category_id'),
    subcategories: by(readAllRows_('SUBCATEGORIES'), 'subcategory_id'),
    beneficiaries: by(readAllRows_('BENEFICIARIES'), 'beneficiary_id')
  };
}

function txToPlain_(r) {
  return {
    transaction_date: isDateObject_(r.transaction_date) ? isoDate_(r.transaction_date) : '', transaction_type: r.transaction_type,
    account_id: r.account_id, to_account_id: r.to_account_id || null, category_id: r.category_id || null, subcategory_id: r.subcategory_id || null,
    amount: Number(r.amount), description: r.description, beneficiary_id: r.beneficiary_id || null, payment_method: r.payment_method,
    reference_id: r.reference_id || null
  };
}

function txToDto_(r) {
  const p = txToPlain_(r);
  p.transaction_id = r.transaction_id;
  p.source = r.source;
  p.status = r.status;
  p.created_at = isDateObject_(r.created_at) ? r.created_at.toISOString() : '';
  p.updated_at = isDateObject_(r.updated_at) ? r.updated_at.toISOString() : '';
  p.created_by = r.created_by || '';
  return p; // dedupe_hash dan idempotency_key sengaja tidak dikirim ke klien
}

function negativeBalanceWarnings_(accountIds) {
  const accounts = readAllRows_('ACCOUNTS');
  const bal = computeBalances_(accounts, readAllRows_('TRANSACTIONS'), null);
  const w = [];
  accountIds.forEach(function (id) {
    if (id && bal[id] && bal[id].balance < 0) {
      const name = accounts.filter(function (a) { return a.account_id === id; })[0].account_name;
      w.push({ code: 'SALDO_NEGATIF', message: 'Saldo rekening "' + name + '" menjadi negatif (' + bal[id].balance + ').' });
    }
  });
  return w;
}

function findDuplicates_(hash, excludeId) {
  return readAllRows_('TRANSACTIONS').filter(function (r) {
    return r.status === 'ACTIVE' && r.dedupe_hash === hash && r.transaction_id !== excludeId;
  }).map(function (r) { return r.transaction_id; });
}

function duplicateError_(ids) {
  return new AppError('DUPLICATE_WARNING', 'Transaksi serupa (tanggal, jenis, rekening, nominal, dan keterangan sama) sudah ada: ' + ids.join(', ') +
    '. Kirim ulang dengan konfirmasi bila ini memang transaksi terpisah.', ids);
}

// ------------------------------------------------------------------ buat
function createTransaction_(input, ctx, options) {
  options = options || {};
  const picked = pickInput_(input, TX_CREATE_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Transaksi tidak valid.', picked.errors);
  const confirmDup = picked.values.confirm_duplicate === true;
  if (picked.values.confirm_duplicate !== undefined && picked.values.confirm_duplicate !== null && typeof picked.values.confirm_duplicate !== 'boolean') fail_('VALIDATION', 'confirm_duplicate harus true/false.');

  return withWriteLock_(function () {
    const t = {};
    TX_CREATE_KEYS_.forEach(function (k) { if (k !== 'confirm_duplicate') t[k] = picked.values[k] === undefined ? null : picked.values[k]; });

    if (t.idempotency_key) {
      const prior = readAllRows_('TRANSACTIONS').filter(function (r) { return r.idempotency_key === t.idempotency_key; })[0];
      if (prior) return { transaction: txToDto_(prior), idempotent_replay: true, warnings: [] };
    }
    const errs = validateTransaction_(t, loadRefs_(), { today: isoDate_(nowDate_()), maxFutureDays: getConfigValue_('max_future_days') });
    if (errs.length) fail_('VALIDATION', 'Transaksi tidak valid.', errs);

    const hash = txDedupeHash_(t);
    const dups = findDuplicates_(hash, null);
    if (dups.length && !confirmDup) throw duplicateError_(dups);

    const rec = repoInsert_('TRANSACTIONS', {
      transaction_date: t.transaction_date, transaction_type: t.transaction_type, account_id: t.account_id,
      to_account_id: t.to_account_id || '', category_id: t.category_id || '', subcategory_id: t.subcategory_id || '',
      amount: t.amount, description: t.description, beneficiary_id: t.beneficiary_id || '', payment_method: t.payment_method,
      source: options.source || 'MANUAL', reference_id: t.reference_id || '', is_recurring: false, dedupe_hash: hash,
      idempotency_key: t.idempotency_key || '', status: 'ACTIVE'
    }, ctx);
    const fresh = readAllRows_('TRANSACTIONS').filter(function (r) { return r.transaction_id === rec.transaction_id; })[0];
    return {
      transaction: txToDto_(fresh), idempotent_replay: false,
      warnings: t.transaction_type === 'INCOME' ? [] : negativeBalanceWarnings_([t.account_id])
    };
  });
}

// ------------------------------------------------------------------ ubah
function updateTransaction_(id, input, ctx) {
  const picked = pickInput_(input, TX_UPDATE_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Transaksi tidak valid.', picked.errors);
  const confirmDup = picked.values.confirm_duplicate === true;
  const keys = Object.keys(picked.values).filter(function (k) { return k !== 'confirm_duplicate'; });
  if (!keys.length) fail_('VALIDATION', 'Tidak ada perubahan yang dikirim.');

  return withWriteLock_(function () {
    const cur = findRowById_('TRANSACTIONS', id);
    if (!cur) fail_('NOT_FOUND', 'Transaksi tidak ditemukan.');
    if (cur.status !== 'ACTIVE') fail_('VALIDATION', 'Transaksi sudah dibatalkan. Pulihkan dulu sebelum mengubah.');

    const merged = txToPlain_(cur);
    keys.forEach(function (k) { merged[k] = picked.values[k]; });
    if (merged.transaction_type === 'TRANSFER') { if (keys.indexOf('category_id') < 0) merged.category_id = null; if (keys.indexOf('subcategory_id') < 0) merged.subcategory_id = null; }
    else if (keys.indexOf('to_account_id') < 0) merged.to_account_id = null;
    if (keys.indexOf('category_id') >= 0 && keys.indexOf('subcategory_id') < 0 && cur.category_id !== merged.category_id) merged.subcategory_id = null;

    const errs = validateTransaction_(merged, loadRefs_(), { today: isoDate_(nowDate_()), maxFutureDays: getConfigValue_('max_future_days') });
    if (errs.length) fail_('VALIDATION', 'Transaksi tidak valid.', errs);

    const hash = txDedupeHash_(merged);
    if (hash !== cur.dedupe_hash) {
      const dups = findDuplicates_(hash, id);
      if (dups.length && !confirmDup) throw duplicateError_(dups);
    }
    const patch = { dedupe_hash: hash };
    ['transaction_type', 'account_id', 'to_account_id', 'category_id', 'subcategory_id', 'amount', 'description', 'beneficiary_id', 'payment_method', 'reference_id'].forEach(function (k) {
      patch[k] = merged[k] === null ? '' : merged[k];
    });
    patch.transaction_date = parseIsoDate_(merged.transaction_date);
    repoUpdate_('TRANSACTIONS', id, patch, ctx);
    const fresh = readAllRows_('TRANSACTIONS').filter(function (r) { return r.transaction_id === id; })[0];
    return { transaction: txToDto_(fresh), warnings: merged.transaction_type === 'INCOME' ? [] : negativeBalanceWarnings_([merged.account_id]) };
  });
}

// ------------------------------------------------------------ batal / pulihkan
function setTransactionStatus_(id, target, reason, ctx) {
  if (target !== 'VOID' && target !== 'ACTIVE') fail_('INTERNAL', 'Status tujuan tidak valid.');
  if (reason !== null && reason !== undefined && (typeof reason !== 'string' || reason.length > 200 || /[\u0000-\u001f\u007f]/.test(reason))) fail_('VALIDATION', 'Alasan maksimal 200 karakter tanpa karakter kontrol.');
  return withWriteLock_(function () {
    const cur = findRowById_('TRANSACTIONS', id);
    if (!cur) fail_('NOT_FOUND', 'Transaksi tidak ditemukan.');
    if (cur.status === target) return { transaction: txToDto_(cur), changed: false, warnings: [] };

    if (target === 'ACTIVE') { // pulihkan: rujukan harus masih valid
      const errs = validateTransaction_(txToPlain_(cur), loadRefs_(), { today: isoDate_(nowDate_()), maxFutureDays: getConfigValue_('max_future_days'), skipFuture: true });
      if (errs.length) fail_('VALIDATION', 'Transaksi tidak dapat dipulihkan.', errs);
    }
    repoUpdate_('TRANSACTIONS', id, { status: target }, ctx, { auditAction: target === 'VOID' ? 'VOID' : 'RESTORE' });
    const note = trimOrNull_(reason);
    if (note) queueAudit_(ctx, target === 'VOID' ? 'VOID' : 'RESTORE', 'TRANSACTIONS', id, 'alasan', '', note);
    const fresh = readAllRows_('TRANSACTIONS').filter(function (r) { return r.transaction_id === id; })[0];
    return { transaction: txToDto_(fresh), changed: true, warnings: target === 'ACTIVE' && fresh.transaction_type !== 'INCOME' ? negativeBalanceWarnings_([fresh.account_id]) : [] };
  });
}

// ------------------------------------------------------------------ daftar
const TX_LIST_KEYS_ = ['date_from', 'date_to', 'transaction_type', 'account_id', 'category_id', 'beneficiary_id', 'status', 'q', 'limit', 'offset'];

function listTransactions_(input) {
  const picked = pickInput_(input, TX_LIST_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Filter tidak valid.', picked.errors);
  const f = picked.values;
  const errs = [];
  if (f.date_from && !parseIsoDate_(f.date_from)) errs.push('date_from: tanggal tidak valid.');
  if (f.date_to && !parseIsoDate_(f.date_to)) errs.push('date_to: tanggal tidak valid.');
  if (f.transaction_type && ENUMS.TRANSACTION_TYPE.indexOf(f.transaction_type) < 0) errs.push('transaction_type: tidak valid.');
  const status = f.status || 'ACTIVE';
  if (['ACTIVE', 'VOID', 'ALL'].indexOf(status) < 0) errs.push('status: ACTIVE, VOID, atau ALL.');
  const limit = f.limit === null || f.limit === undefined ? 100 : f.limit;
  const offset = f.offset === null || f.offset === undefined ? 0 : f.offset;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) errs.push('limit: 1-500.');
  if (!Number.isInteger(offset) || offset < 0) errs.push('offset: bilangan bulat >= 0.');
  if (f.q && (typeof f.q !== 'string' || f.q.length > 60)) errs.push('q: maksimal 60 karakter.');
  if (errs.length) fail_('VALIDATION', 'Filter tidak valid.', errs);

  const q = f.q ? f.q.toLowerCase() : null;
  const rows = readAllRows_('TRANSACTIONS').filter(function (r) {
    if (status !== 'ALL' && r.status !== status) return false;
    const iso = isoDate_(r.transaction_date);
    if (f.date_from && iso < f.date_from) return false;
    if (f.date_to && iso > f.date_to) return false;
    if (f.transaction_type && r.transaction_type !== f.transaction_type) return false;
    if (f.account_id && r.account_id !== f.account_id && r.to_account_id !== f.account_id) return false;
    if (f.category_id && r.category_id !== f.category_id) return false;
    if (f.beneficiary_id && r.beneficiary_id !== f.beneficiary_id) return false;
    if (q && String(r.description).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) {
    const da = isoDate_(a.transaction_date), db = isoDate_(b.transaction_date);
    return da < db ? 1 : da > db ? -1 : (a.transaction_id < b.transaction_id ? 1 : -1);
  });
  return { items: rows.slice(offset, offset + limit).map(txToDto_), total: rows.length, limit: limit, offset: offset };
}

function getTransaction_(id) {
  if (typeof id !== 'string') fail_('VALIDATION', 'transaction_id wajib diisi.');
  const r = findRowById_('TRANSACTIONS', id);
  if (!r) fail_('NOT_FOUND', 'Transaksi tidak ditemukan.');
  return txToDto_(r);
}

// ---------------------------------------------------------------- ringkasan
/** Total pemasukan/pengeluaran rentang tanggal (inklusif). TRANSFER dilaporkan terpisah, TIDAK masuk total. Hanya ACTIVE. */
function summarizeTransactions_(txRows, dateFrom, dateTo) {
  const out = { income_total: 0, expense_total: 0, net: 0, transfer_total: 0, transfer_count: 0, income_count: 0, expense_count: 0, by_category: { INCOME: {}, EXPENSE: {} } };
  txRows.forEach(function (r) {
    if (r.status !== 'ACTIVE') return;
    const iso = isoDate_(r.transaction_date);
    if ((dateFrom && iso < dateFrom) || (dateTo && iso > dateTo)) return;
    const amt = Number(r.amount) || 0;
    if (r.transaction_type === 'INCOME') { out.income_total += amt; out.income_count++; out.by_category.INCOME[r.category_id] = (out.by_category.INCOME[r.category_id] || 0) + amt; }
    else if (r.transaction_type === 'EXPENSE') { out.expense_total += amt; out.expense_count++; out.by_category.EXPENSE[r.category_id] = (out.by_category.EXPENSE[r.category_id] || 0) + amt; }
    else if (r.transaction_type === 'TRANSFER') { out.transfer_total += amt; out.transfer_count++; }
  });
  out.net = out.income_total - out.expense_total;
  return out;
}

function summaryForRange_(input) {
  const picked = pickInput_(input, ['date_from', 'date_to']);
  if (picked.errors.length) fail_('VALIDATION', 'Filter tidak valid.', picked.errors);
  const f = picked.values;
  if (!f.date_from || !parseIsoDate_(f.date_from) || !f.date_to || !parseIsoDate_(f.date_to)) fail_('VALIDATION', 'date_from dan date_to wajib (YYYY-MM-DD).');
  if (f.date_from > f.date_to) fail_('VALIDATION', 'date_from tidak boleh setelah date_to.');
  const s = summarizeTransactions_(readAllRows_('TRANSACTIONS'), f.date_from, f.date_to);
  s.date_from = f.date_from; s.date_to = f.date_to;
  return s;
}