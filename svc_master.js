/**
 * svc_master.gs | Phase 4
 * Data master untuk formulir (rekening, kategori, subkategori, penerima manfaat) + pengelolaan kategori.
 * Kategori yang dibuat pengguna lewat aplikasi berstatus CONFIRMED (keputusan pengguna sendiri).
 * Kategori turunan data legacy berstatus PROPOSED sampai dikonfirmasi lewat categories.update.
 */

function categoryToDto_(c) {
  return {
    category_id: c.category_id, category_name: c.category_name, category_type: c.category_type,
    is_essential: isEmptyValue_(c.is_essential) ? null : truthy_(c.is_essential), legacy_label: c.legacy_label || '',
    status: c.status, sort_order: isEmptyValue_(c.sort_order) ? 0 : Number(c.sort_order), is_active: truthy_(c.is_active)
  };
}
function subcategoryToDto_(s) {
  return { subcategory_id: s.subcategory_id, category_id: s.category_id, subcategory_name: s.subcategory_name, legacy_label: s.legacy_label || '', status: s.status, is_active: truthy_(s.is_active) };
}
function beneficiaryToDto_(b) {
  return { beneficiary_id: b.beneficiary_id, beneficiary_name: b.beneficiary_name, relationship: b.relationship, is_active: truthy_(b.is_active) };
}

function listMaster_() {
  const today = isoDate_(nowDate_());
  return {
    today: today,
    max_future_days: getConfigValue_('max_future_days'),
    accounts: listAccountsWithBalance_(null),
    categories: readAllRows_('CATEGORIES').map(categoryToDto_).sort(function (a, b) { return a.sort_order - b.sort_order || a.category_name.localeCompare(b.category_name); }),
    subcategories: readAllRows_('SUBCATEGORIES').map(subcategoryToDto_),
    beneficiaries: readAllRows_('BENEFICIARIES').map(beneficiaryToDto_),
    enums: {
      payment_method: ENUMS.PAYMENT_METHOD.slice(), account_type: ENUMS.ACCOUNT_TYPE.slice(),
      transaction_type: ENUMS.TRANSACTION_TYPE.slice(), category_type: ENUMS.CATEGORY_TYPE.slice()
    }
  };
}

const CATEGORY_CREATE_KEYS_ = ['category_name', 'category_type', 'is_essential', 'sort_order'];
const CATEGORY_UPDATE_KEYS_ = ['category_name', 'is_essential', 'status', 'sort_order', 'is_active'];
const SUBCATEGORY_CREATE_KEYS_ = ['category_id', 'subcategory_name'];
const SUBCATEGORY_UPDATE_KEYS_ = ['subcategory_name', 'status', 'is_active'];

function validName_(v, label, errs) {
  if (typeof v !== 'string' || !v) errs.push(label + ': wajib diisi.');
  else if (v.length > 60 || /[\u0000-\u001f\u007f]/.test(v)) errs.push(label + ': maksimal 60 karakter tanpa karakter kontrol.');
}

function createCategory_(input, ctx) {
  const picked = pickInput_(input, CATEGORY_CREATE_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Kategori tidak valid.', picked.errors);
  return withWriteLock_(function () {
    const f = picked.values;
    const errs = [];
    validName_(f.category_name, 'category_name', errs);
    if (ENUMS.CATEGORY_TYPE.indexOf(f.category_type) < 0) errs.push('category_type: INCOME atau EXPENSE.');
    if (f.is_essential !== null && f.is_essential !== undefined && typeof f.is_essential !== 'boolean') errs.push('is_essential: harus true/false.');
    if (f.sort_order !== null && f.sort_order !== undefined && (!Number.isInteger(f.sort_order) || f.sort_order < 0 || f.sort_order > 9999)) errs.push('sort_order: bilangan bulat 0-9999.');
    const lower = String(f.category_name || '').toLowerCase();
    if (lower && readAllRows_('CATEGORIES').some(function (c) { return c.category_type === f.category_type && String(c.category_name).toLowerCase() === lower; })) errs.push('category_name: nama kategori sudah dipakai pada jenis yang sama.');
    if (errs.length) fail_('VALIDATION', 'Kategori tidak valid.', errs);
    const rec = { category_name: f.category_name, category_type: f.category_type, status: 'CONFIRMED', sort_order: f.sort_order === null || f.sort_order === undefined ? 100 : f.sort_order, is_active: true };
    if (typeof f.is_essential === 'boolean') rec.is_essential = f.is_essential;
    const ins = repoInsert_('CATEGORIES', rec, ctx);
    return categoryToDto_(ins);
  });
}

function updateCategory_(id, input, ctx) {
  const picked = pickInput_(input, CATEGORY_UPDATE_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Kategori tidak valid.', picked.errors);
  if (!Object.keys(picked.values).length) fail_('VALIDATION', 'Tidak ada perubahan yang dikirim.');
  return withWriteLock_(function () {
    const cur = findRowById_('CATEGORIES', id);
    if (!cur) fail_('NOT_FOUND', 'Kategori tidak ditemukan.');
    const f = picked.values;
    const errs = [];
    if (Object.prototype.hasOwnProperty.call(f, 'category_name')) {
      validName_(f.category_name, 'category_name', errs);
      const lower = String(f.category_name || '').toLowerCase();
      if (lower && readAllRows_('CATEGORIES').some(function (c) { return c.category_id !== id && c.category_type === cur.category_type && String(c.category_name).toLowerCase() === lower; })) errs.push('category_name: nama kategori sudah dipakai pada jenis yang sama.');
    }
    if (Object.prototype.hasOwnProperty.call(f, 'status') && ENUMS.MASTER_STATUS.indexOf(f.status) < 0) errs.push('status: CONFIRMED atau PROPOSED.');
    ['is_essential', 'is_active'].forEach(function (k) { if (Object.prototype.hasOwnProperty.call(f, k) && f[k] !== null && typeof f[k] !== 'boolean') errs.push(k + ': harus true/false.'); });
    if (Object.prototype.hasOwnProperty.call(f, 'is_active') && f.is_active === null) errs.push('is_active: wajib true/false.');
    if (Object.prototype.hasOwnProperty.call(f, 'sort_order') && (!Number.isInteger(f.sort_order) || f.sort_order < 0 || f.sort_order > 9999)) errs.push('sort_order: bilangan bulat 0-9999.');
    if (errs.length) fail_('VALIDATION', 'Kategori tidak valid.', errs);
    const patch = {};
    Object.keys(f).forEach(function (k) { patch[k] = f[k] === null ? '' : f[k]; });
    repoUpdate_('CATEGORIES', id, patch, ctx);
    return categoryToDto_(findRowById_('CATEGORIES', id));
  });
}

function createSubcategory_(input, ctx) {
  const picked = pickInput_(input, SUBCATEGORY_CREATE_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Subkategori tidak valid.', picked.errors);
  return withWriteLock_(function () {
    const f = picked.values;
    const errs = [];
    validName_(f.subcategory_name, 'subcategory_name', errs);
    if (!f.category_id || !findRowById_('CATEGORIES', f.category_id)) errs.push('category_id: kategori tidak ditemukan.');
    const lower = String(f.subcategory_name || '').toLowerCase();
    if (lower && readAllRows_('SUBCATEGORIES').some(function (s) { return s.category_id === f.category_id && String(s.subcategory_name).toLowerCase() === lower; })) errs.push('subcategory_name: nama sudah dipakai pada kategori ini.');
    if (errs.length) fail_('VALIDATION', 'Subkategori tidak valid.', errs);
    return subcategoryToDto_(repoInsert_('SUBCATEGORIES', { category_id: f.category_id, subcategory_name: f.subcategory_name, status: 'CONFIRMED', is_active: true }, ctx));
  });
}

function updateSubcategory_(id, input, ctx) {
  const picked = pickInput_(input, SUBCATEGORY_UPDATE_KEYS_);
  if (picked.errors.length) fail_('VALIDATION', 'Subkategori tidak valid.', picked.errors);
  if (!Object.keys(picked.values).length) fail_('VALIDATION', 'Tidak ada perubahan yang dikirim.');
  return withWriteLock_(function () {
    const cur = findRowById_('SUBCATEGORIES', id);
    if (!cur) fail_('NOT_FOUND', 'Subkategori tidak ditemukan.');
    const f = picked.values;
    const errs = [];
    if (Object.prototype.hasOwnProperty.call(f, 'subcategory_name')) {
      validName_(f.subcategory_name, 'subcategory_name', errs);
      const lower = String(f.subcategory_name || '').toLowerCase();
      if (lower && readAllRows_('SUBCATEGORIES').some(function (s) { return s.subcategory_id !== id && s.category_id === cur.category_id && String(s.subcategory_name).toLowerCase() === lower; })) errs.push('subcategory_name: nama sudah dipakai pada kategori ini.');
    }
    if (Object.prototype.hasOwnProperty.call(f, 'status') && ENUMS.MASTER_STATUS.indexOf(f.status) < 0) errs.push('status: CONFIRMED atau PROPOSED.');
    if (Object.prototype.hasOwnProperty.call(f, 'is_active') && typeof f.is_active !== 'boolean') errs.push('is_active: harus true/false.');
    if (errs.length) fail_('VALIDATION', 'Subkategori tidak valid.', errs);
    repoUpdate_('SUBCATEGORIES', id, f, ctx);
    return subcategoryToDto_(findRowById_('SUBCATEGORIES', id));
  });
}