/**
 * ctrl_data.gs | Phase 4
 * Endpoint data (rekening, kategori, transaksi). Semua melewati apiCall: autentikasi + izin dicek SEBELUM handler.
 * Izin: baca = data.read; transaksi = tx.write; rekening & kategori = master.write (OWNER).
 */
function idOf_(p, key) {
  const v = p ? p[key] : null;
  if (typeof v !== 'string' || !v) fail_('VALIDATION', key + ' wajib diisi.');
  return v;
}
function without_(p, key) { const o = Object.assign({}, p); delete o[key]; return o; }
function ctxOf_(rc) { return { userId: rc.userId, requestId: rc.requestId, origin: rc.origin }; }

function getDataEndpoints_() {
  return {
    'master.list': { permission: 'data.read', handler: function () { return listMaster_(); } },

    'accounts.create': { permission: 'master.write', handler: function (p, rc) { return createAccount_(p, ctxOf_(rc)); } },
    'accounts.update': { permission: 'master.write', handler: function (p, rc) { return updateAccount_(idOf_(p, 'account_id'), without_(p, 'account_id'), ctxOf_(rc)); } },

    'categories.create': { permission: 'master.write', handler: function (p, rc) { return createCategory_(p, ctxOf_(rc)); } },
    'categories.update': { permission: 'master.write', handler: function (p, rc) { return updateCategory_(idOf_(p, 'category_id'), without_(p, 'category_id'), ctxOf_(rc)); } },
    'subcategories.create': { permission: 'master.write', handler: function (p, rc) { return createSubcategory_(p, ctxOf_(rc)); } },
    'subcategories.update': { permission: 'master.write', handler: function (p, rc) { return updateSubcategory_(idOf_(p, 'subcategory_id'), without_(p, 'subcategory_id'), ctxOf_(rc)); } },

    'transactions.create': { permission: 'tx.write', handler: function (p, rc) { return createTransaction_(p, ctxOf_(rc)); } },
    'transactions.update': { permission: 'tx.write', handler: function (p, rc) { return updateTransaction_(idOf_(p, 'transaction_id'), without_(p, 'transaction_id'), ctxOf_(rc)); } },
    'transactions.void': { permission: 'tx.write', handler: function (p, rc) { return setTransactionStatus_(idOf_(p, 'transaction_id'), 'VOID', p.reason === undefined ? null : p.reason, ctxOf_(rc)); } },
    'transactions.restore': { permission: 'tx.write', handler: function (p, rc) { return setTransactionStatus_(idOf_(p, 'transaction_id'), 'ACTIVE', p.reason === undefined ? null : p.reason, ctxOf_(rc)); } },
    'transactions.list': { permission: 'data.read', handler: function (p) { return listTransactions_(p); } },
    'transactions.get': { permission: 'data.read', handler: function (p) { return getTransaction_(p.transaction_id); } },
    'transactions.summary': { permission: 'data.read', handler: function (p) { return summaryForRange_(p); } }
  };
}