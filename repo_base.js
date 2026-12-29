/**
 * repo_base.gs | Phase 3
 * Satu-satunya lapisan yang menyentuh sheet pada runtime aplikasi (selain setup_database.gs).
 *
 * Jaminan:
 *  - Semua tulis lewat withWriteLock_() (LockService), reentrant.
 *  - Setiap insert/update divalidasi: skema, referensi (FK), nilai unik, dan hook bisnis opsional.
 *  - Tidak ada hapus fisik. Data tidak pernah dihapus oleh repository.
 *  - Audit ditulis di dalam lock yang sama, SETELAH data berhasil ditulis, satu kali per operasi.
 *    Bila penulisan audit gagal, pemanggil menerima AUDIT_FAILED (data sudah tersimpan; lihat log).
 */

let _dbCache_ = null;
let _writeLockHeld_ = false;
let _auditQueue_ = [];
let _configCache_ = null;

function resetRuntimeCaches_() { _dbCache_ = null; _configCache_ = null; _auditQueue_ = []; _writeLockHeld_ = false; }

// ------------------------------------------------------------------ akses DB
function getDb_() {
  if (_dbCache_) return _dbCache_;
  const id = PropertiesService.getScriptProperties().getProperty(DB_SPREADSHEET_ID_KEY);
  if (!id) fail_('DB_NOT_READY', 'Database belum disiapkan. Jalankan setupDatabase().');
  _dbCache_ = SpreadsheetApp.openById(id);
  return _dbCache_;
}
function getSheet_(name) {
  const sh = getDb_().getSheetByName(name);
  if (!sh) fail_('DB_NOT_READY', 'Sheet tidak ada: ' + name + '. Jalankan setupDatabase().');
  return sh;
}

function readAllRows_(name) {
  const headers = schemaHeaders_(name);
  const sh = getSheet_(name);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, headers.length).getValues();
  const rows = [];
  vals.forEach(function (arr, i) {
    if (arr.every(isEmptyValue_)) return;
    const o = { __row: i + 2 };
    headers.forEach(function (h, j) { o[h] = arr[j]; });
    rows.push(o);
  });
  return rows;
}
function readColumnValues_(name, colName) {
  const idx = schemaColIndex_(name, colName);
  const sh = getSheet_(name);
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, idx + 1, last - 1, 1).getValues().map(function (r) { return r[0]; });
}
function findRowById_(name, id) {
  const pk = SCHEMA[name].pk[0];
  const rows = readAllRows_(name);
  for (let i = 0; i < rows.length; i++) if (rows[i][pk] === id) return rows[i];
  return null;
}
function stripMeta_(row) { const o = Object.assign({}, row); delete o.__row; return o; }

// ------------------------------------------------------------------- lock
function withWriteLock_(fn) {
  if (_writeLockHeld_) return fn(); // reentrant
  const lock = LockService.getScriptLock();
  try { lock.waitLock(getConfigValue_('write_lock_timeout_ms')); }
  catch (e) { fail_('BUSY', 'Sistem sedang sibuk. Coba lagi sebentar.'); }
  _writeLockHeld_ = true;
  _auditQueue_ = [];
  let result, primary = null, auditErr = null;
  try { result = fn(); } catch (e) { primary = e; }
  try { flushAudit_(); } catch (e) { auditErr = e; Logger.log('AUDIT_WRITE_FAILED: ' + e.message); }
  _auditQueue_ = [];
  _writeLockHeld_ = false;
  lock.releaseLock();
  if (primary) throw primary;
  if (auditErr) fail_('AUDIT_FAILED', 'Perubahan tersimpan tetapi catatan audit gagal ditulis. Hubungi pemilik sistem.');
  return result;
}
function requireLock_() { if (!_writeLockHeld_) fail_('INTERNAL', 'Operasi tulis harus berada di dalam withWriteLock_()'); }

// ------------------------------------------------------------------- audit
function auditStr_(v) {
  if (v === null || v === undefined) return '';
  if (isDateObject_(v)) return v.toISOString();
  let s = (typeof v === 'object') ? JSON.stringify(v) : String(v);
  if (s.length > 2000) s = s.slice(0, 2000) + '...(dipotong)';
  return s;
}
function redactedRecord_(name, rec) {
  const o = Object.assign({}, rec);
  schemaColumns_(name).forEach(function (c) { if (c.secret && !isEmptyValue_(o[c.name])) o[c.name] = '(rahasia)'; });
  return o;
}
function queueAudit_(ctx, action, module, recordId, field, oldV, newV) {
  _auditQueue_.push({
    user_id: (ctx && ctx.userId) || SYSTEM_ACTOR, action: action, module: module, record_id: String(recordId),
    field_name: field || '', old_value: auditStr_(oldV), new_value: auditStr_(newV),
    request_id: (ctx && ctx.requestId) || '', origin: (ctx && ctx.origin) || 'UI'
  });
}
function flushAudit_() {
  if (!_auditQueue_.length) return;
  const q = _auditQueue_;
  _auditQueue_ = [];
  const now = nowDate_();
  const ids = computeNextIds_(SCHEMA.AUDIT_LOG.idGen, readColumnValues_('AUDIT_LOG', 'audit_id'), q.length, now);
  const rows = q.map(function (e, i) {
    const rec = Object.assign({ audit_id: ids[i], timestamp: now }, e);
    const v = validateRowAgainstSchema_('AUDIT_LOG', rec);
    if (v.errors.length) fail_('INTERNAL', 'Baris audit tidak valid: ' + v.errors.join('; '));
    return rowToCells_('AUDIT_LOG', rec, getConfigValue_('sanitize_formula_prefix'));
  });
  const sh = getSheet_('AUDIT_LOG');
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

// ------------------------------------------------------------ validasi umum
function setAuditColumns_(name, rec, ctx, now, isInsert) {
  const has = function (n) { return schemaHeaders_(name).indexOf(n) >= 0; };
  const actor = (ctx && ctx.userId) || SYSTEM_ACTOR;
  if (isInsert) {
    if (has('created_at') && isEmptyValue_(rec.created_at)) rec.created_at = now;
    if (has('created_by') && isEmptyValue_(rec.created_by)) rec.created_by = actor;
  }
  if (has('updated_at')) rec.updated_at = now;
  if (has('updated_by')) rec.updated_by = actor;
}

function checkReferences_(name, rec, onlyCols) {
  schemaColumns_(name).forEach(function (c) {
    if (!c.ref) return;
    if (onlyCols && onlyCols.indexOf(c.name) < 0) return;
    const v = rec[c.name];
    if (isEmptyValue_(v)) return;
    if (c.actor && v === SYSTEM_ACTOR) return;
    const p = c.ref.split('.');
    if (readColumnValues_(p[0], p[1]).indexOf(v) < 0) {
      fail_('VALIDATION', 'Referensi tidak ditemukan: ' + c.name + ' = "' + v + '"', [name + '.' + c.name + ' -> ' + c.ref]);
    }
  });
}

function checkUniques_(name, rec, excludeId) {
  const s = SCHEMA[name];
  (s.uniques || []).forEach(function (u) {
    const vals = u.map(function (k) { return isEmptyValue_(rec[k]) ? '' : rec[k]; });
    if (u.length === 1 && vals[0] === '') return;
    if (vals.some(isPlaceholder_)) return;
    const key = JSON.stringify(vals);
    readAllRows_(name).forEach(function (r) {
      if (excludeId !== null && excludeId !== undefined && r[s.pk[0]] === excludeId) return;
      const other = JSON.stringify(u.map(function (k) { return isEmptyValue_(r[k]) ? '' : r[k]; }));
      if (other === key) fail_('VALIDATION', 'Nilai sudah dipakai: ' + u.join(', '), [name + ': unik (' + u.join(', ') + ')']);
    });
  });
}

// ------------------------------------------------------------------ insert
/** ctx: {userId, requestId, origin}. opts: {validate(rec), allowPlaceholders}. Harus di dalam withWriteLock_. */
function repoInsert_(name, input, ctx, opts) {
  requireLock_();
  opts = opts || {};
  const s = SCHEMA[name];
  const pk = s.pk[0];
  const now = nowDate_();
  const rec = Object.assign({}, input);

  if (isEmptyValue_(rec[pk])) {
    if (!s.idGen) fail_('VALIDATION', name + ': ' + pk + ' wajib diisi');
    rec[pk] = computeNextId_(s.idGen, readColumnValues_(name, pk), now);
  } else if (readColumnValues_(name, pk).indexOf(rec[pk]) >= 0) {
    fail_('VALIDATION', name + ': ' + pk + ' sudah ada', [rec[pk]]);
  }
  setAuditColumns_(name, rec, ctx, now, true);

  const v = validateRowAgainstSchema_(name, rec);
  if (v.errors.length) fail_('VALIDATION', 'Data tidak valid.', v.errors);
  if (v.placeholders.length && !opts.allowPlaceholders) fail_('VALIDATION', 'Nilai placeholder tidak boleh disimpan.', v.placeholders);
  if (s.idPattern && !new RegExp(s.idPattern).test(String(rec[pk]))) fail_('VALIDATION', name + ': format ' + pk + ' tidak sesuai');
  checkReferences_(name, rec);
  checkUniques_(name, rec, null);
  if (opts.validate) opts.validate(rec);

  const cells = rowToCells_(name, rec, getConfigValue_('sanitize_formula_prefix'));
  const sh = getSheet_(name);
  const row = sh.getLastRow() + 1;
  sh.getRange(row, 1, 1, cells.length).setValues([cells]);
  queueAudit_(ctx, 'CREATE', name, rec[pk], '*', '', JSON.stringify(redactedRecord_(name, rec)));
  return Object.assign({ __row: row }, rec);
}

// ------------------------------------------------------------------ update
const IMMUTABLE_COLUMNS_ = ['created_at', 'created_by'];

function repoUpdate_(name, id, patch, ctx, opts) {
  requireLock_();
  opts = opts || {};
  const s = SCHEMA[name];
  const pk = s.pk[0];
  const cur = findRowById_(name, id);
  if (!cur) fail_('NOT_FOUND', name + ': data tidak ditemukan', [id]);

  const known = schemaHeaders_(name);
  Object.keys(patch).forEach(function (k) {
    if (known.indexOf(k) < 0) fail_('VALIDATION', name + ': kolom tidak dikenal "' + k + '"');
    if (k === pk || IMMUTABLE_COLUMNS_.indexOf(k) >= 0) fail_('VALIDATION', name + ': kolom tidak boleh diubah "' + k + '"');
  });

  const now = nowDate_();
  const next = Object.assign({}, stripMeta_(cur), patch);

  const changes = [];
  known.forEach(function (col) {
    if (col === 'updated_at' || col === 'updated_by') return;
    if (!valuesEqual_(cur[col], next[col])) changes.push(col);
  });
  if (!changes.length) return Object.assign({ __row: cur.__row }, stripMeta_(cur));

  setAuditColumns_(name, next, ctx, now, false);
  const v = validateRowAgainstSchema_(name, next);
  if (v.errors.length) fail_('VALIDATION', 'Data tidak valid.', v.errors);
  if (v.placeholders.length && !opts.allowPlaceholders) fail_('VALIDATION', 'Nilai placeholder tidak boleh disimpan.', v.placeholders);
  checkReferences_(name, next, changes);
  checkUniques_(name, next, id);
  if (opts.validate) opts.validate(next, stripMeta_(cur));

  const cells = rowToCells_(name, next, getConfigValue_('sanitize_formula_prefix'));
  getSheet_(name).getRange(cur.__row, 1, 1, cells.length).setValues([cells]);

  const colMap = {};
  schemaColumns_(name).forEach(function (c) { colMap[c.name] = c; });
  changes.forEach(function (col) {
    const secret = colMap[col].secret;
    queueAudit_(ctx, 'UPDATE', name, id, col, secret ? '(rahasia)' : cur[col], secret ? '(rahasia diubah)' : next[col]);
  });
  return Object.assign({ __row: cur.__row }, next);
}