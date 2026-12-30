/**
 * svc_account.gs | Phase 4
 * Saldo rekening TIDAK disimpan: selalu dihitung = saldo awal + pemasukan - pengeluaran + transfer masuk - transfer keluar
 * (hanya transaksi ACTIVE). Transfer tidak pernah dihitung sebagai pemasukan/pengeluaran rumah tangga.
 */

/** Fungsi murni. accounts: baris ACCOUNTS; txRows: baris TRANSACTIONS; asOfIso opsional (YYYY-MM-DD, inklusif). */
function computeBalances_(accounts, txRows, asOfIso) {
  const m = {};
  accounts.forEach(function (a) {
    m[a.account_id] = { account_id: a.account_id, opening: Number(a.opening_balance) || 0, income: 0, expense: 0, transfer_in: 0, transfer_out: 0, balance: 0 };
  });
  txRows.forEach(function (t) {
    if (t.status !== 'ACTIVE') return;
    if (asOfIso && isoDate_(t.transaction_date) > asOfIso) return;
    const amt = Number(t.amount) || 0;
    const src = m[t.account_id];
    if (t.transaction_type === 'INCOME' && src) src.income += amt;
    else if (t.transaction_type === 'EXPENSE' && src) src.expense += amt;
    else if (t.transaction_type === 'TRANSFER') {
      if (src) src.transfer_out += amt;
      const dst = m[t.to_account_id];
      if (dst) dst.transfer_in += amt;
    }
  });
  Object.keys(m).forEach(function (id) {
    const b = m[id];
    b.balance = b.opening + b.income - b.expense + b.transfer_in - b.transfer_out;
  });
  return m;
}

function accountToDto_(a, bal) {
  return {
    account_id: a.account_id, account_name: a.account_name, account_type: a.account_type, institution: a.institution || '',
    opening_balance: Number(a.opening_balance) || 0,
    opening_balance_date: isDateObject_(a.opening_balance_date) ? isoDate_(a.opening_balance_date) : '',
    is_liquid: truthy_(a.is_liquid), owner_user_id: a.owner_user_id || '', is_active: truthy_(a.is_active),
    balance: bal ? bal.balance : null
  };
}

function listAccountsWithBalance_(asOfIso) {
  const accounts = readAllRows_('ACCOUNTS');
  const balances = computeBalances_(accounts, readAllRows_('TRANSACTIONS'), asOfIso);
  return accounts.map(function (a) { return accountToDto_(a, balances[a.account_id]); });
}

const ACCOUNT_CREATE_KEYS_ = ['account_name', 'account_type', 'institution', 'opening_balance', 'opening_balance_date', 'is_liquid', 'owner_user_id'];
const ACCOUNT_UPDATE_KEYS_ = ['account_name', 'account_type', 'institution', 'opening_balance', 'opening_balance_date', 'is_liquid', 'owner_user_id', 'is_active'];

function validateAccountFields_(f, isCreate, ctxInfo) {
  const errs = [];
  const has = function (k) { return Object.prototype.hasOwnProperty.call(f, k); };
  if (isCreate || has('account_name')) {
    if (typeof f.account_name !== 'string' || !f.account_name) errs.push('account_name: wajib diisi.');
    else if (f.account_name.length > 60 || /[\u0000-\u001f\u007f]/.test(f.account_name)) errs.push('account_name: maksimal 60 karakter tanpa karakter kontrol.');
  }
  if ((isCreate || has('account_type')) && ENUMS.ACCOUNT_TYPE.indexOf(f.account_type) < 0) errs.push('account_type: tidak valid.');
  if (has('institution') && f.institution !== null && (typeof f.institution !== 'string' || f.institution.length > 60)) errs.push('institution: maksimal 60 karakter.');
  if (isCreate || has('opening_balance')) {
    if (typeof f.opening_balance !== 'number' || !isFinite(f.opening_balance) || Math.floor(f.opening_balance) !== f.opening_balance) errs.push('opening_balance: harus bilangan bulat.');
    else if (f.opening_balance < 0 || f.opening_balance > MAX_AMOUNT_) errs.push('opening_balance: harus 0 atau lebih dan dalam batas wajar.');
  }
  if (isCreate || has('opening_balance_date')) {
    const d = parseIsoDate_(f.opening_balance_date);
    if (!d) errs.push('opening_balance_date: tanggal tidak valid (YYYY-MM-DD).');
    else if (f.opening_balance_date > addDaysIso_(ctxInfo.today, ctxInfo.maxFutureDays)) errs.push('opening_balance_date: terlalu jauh di masa depan.');
  }
  if ((isCreate || has('is_liquid')) && typeof f.is_liquid !== 'boolean') errs.push('is_liquid: harus true/false.');
  if (has('is_active') && typeof f.is_active !== 'boolean') errs.push('is_active: harus true/false.');
  return errs;
}

function createAccount_(input, ctx) {
  const picked = pickInput_(input, ACCOUNT_CREATE_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Rekening tidak valid.', picked.errors);
  return withWriteLock_(function () {
    const f = picked.values;
    const info = { today: isoDate_(nowDate_()), maxFutureDays: getConfigValue_('max_future_days') };
    const errs = validateAccountFields_(f, true, info);
    if (f.owner_user_id && !findRowById_('USERS', f.owner_user_id)) errs.push('owner_user_id: pengguna tidak ditemukan.');
    const lower = String(f.account_name || '').toLowerCase();
    if (lower && readAllRows_('ACCOUNTS').some(function (a) { return String(a.account_name).toLowerCase() === lower; })) errs.push('account_name: nama rekening sudah dipakai.');
    if (errs.length) fail_('VALIDATION', 'Rekening tidak valid.', errs);
    const rec = repoInsert_('ACCOUNTS', {
      account_name: f.account_name, account_type: f.account_type, institution: f.institution || '',
      opening_balance: f.opening_balance, opening_balance_date: f.opening_balance_date, is_liquid: f.is_liquid,
      owner_user_id: f.owner_user_id || '', is_active: true
    }, ctx);
    const rows = readAllRows_('ACCOUNTS');
    const fresh = rows.filter(function (a) { return a.account_id === rec.account_id; })[0];
    return accountToDto_(fresh, computeBalances_(rows, readAllRows_('TRANSACTIONS'), null)[rec.account_id]);
  });
}

function updateAccount_(id, input, ctx) {
  const picked = pickInput_(input, ACCOUNT_UPDATE_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Rekening tidak valid.', picked.errors);
  if (!Object.keys(picked.values).length) fail_('VALIDATION', 'Tidak ada perubahan yang dikirim.');
  return withWriteLock_(function () {
    const cur = findRowById_('ACCOUNTS', id);
    if (!cur) fail_('NOT_FOUND', 'Rekening tidak ditemukan.');
    const f = picked.values;
    const info = { today: isoDate_(nowDate_()), maxFutureDays: getConfigValue_('max_future_days') };
    const errs = validateAccountFields_(f, false, info);
    if (f.owner_user_id && !findRowById_('USERS', f.owner_user_id)) errs.push('owner_user_id: pengguna tidak ditemukan.');
    if (f.account_name) {
      const lower = f.account_name.toLowerCase();
      if (readAllRows_('ACCOUNTS').some(function (a) { return a.account_id !== id && String(a.account_name).toLowerCase() === lower; })) errs.push('account_name: nama rekening sudah dipakai.');
    }
    const txs = readAllRows_('TRANSACTIONS');
    const balances = computeBalances_(readAllRows_('ACCOUNTS'), txs, null);
    if (f.opening_balance_date) {
      let earliest = null;
      txs.forEach(function (t) {
        if (t.account_id !== id && t.to_account_id !== id) return;
        const iso = isoDate_(t.transaction_date);
        if (!earliest || iso < earliest) earliest = iso;
      });
      if (earliest && f.opening_balance_date > earliest) errs.push('opening_balance_date: ada transaksi pada ' + earliest + ' (tanggal saldo awal tidak boleh setelahnya).');
    }
    if (f.is_active === false && balances[id].balance !== 0) errs.push('is_active: saldo rekening harus nol sebelum dinonaktifkan (pindahkan dengan transfer).');
    if (errs.length) fail_('VALIDATION', 'Rekening tidak valid.', errs);

    const patch = {};
    Object.keys(f).forEach(function (k) {
      if (k === 'institution' || k === 'owner_user_id') patch[k] = f[k] === null ? '' : f[k];
      else patch[k] = f[k];
    });
    if (patch.opening_balance_date) patch.opening_balance_date = parseIsoDate_(patch.opening_balance_date);
    const upd = repoUpdate_('ACCOUNTS', id, patch, ctx);
    const rows = readAllRows_('ACCOUNTS');
    const fresh = rows.filter(function (a) { return a.account_id === id; })[0] || upd;
    return accountToDto_(fresh, computeBalances_(rows, readAllRows_('TRANSACTIONS'), null)[id]);
  });
}
