/**
 * setup_database.gs | Phase 2
 *
 * Entry point yang dijalankan manual dari editor Apps Script (dijaga assertOwnerCaller_: hanya pemilik):
 *   setupDatabase()  - membuat / melengkapi database (idempotent, aman diulang)
 *   verifySchema()   - memeriksa skema + integritas data seed; hasil di log eksekusi
 *
 * Jaminan keselamatan:
 *  - TIDAK pernah membuka atau mengubah file Excel / Sheets legacy.
 *  - Spreadsheet database dibuat BARU; ID disimpan di Script Properties (tidak di frontend).
 *  - Tidak menimpa data. Seed hanya ke sheet yang masih kosong.
 *  - Jika header sheet menyimpang dari skema: dilaporkan sebagai error, sheet itu TIDAK disentuh.
 *    Kolom yang hanya kurang di ujung kanan ditambahkan (backward-compatible).
 *  - Seed ditulis SEBELUM validasi dipasang (dan menghapus validasi di area tulis bila sudah ada),
 *    karena Sheets menolak nilai yang melanggar validasi "tolak input", termasuk placeholder.
 *  - Tidak memakai checkbox validation: checkbox mengisi sel kosong dengan FALSE sehingga
 *    getLastRow() menjadi tidak akurat. BOOL divalidasi dengan formula kustom.
 */

const DB_SPREADSHEET_ID_KEY = 'DB_SPREADSHEET_ID';
const DB_SPREADSHEET_NAME = 'Keuangan Rumah Tangga - DB';
const PROTECTION_DESCRIPTION = 'KRT-DB: tulis hanya lewat aplikasi (agar tercatat di audit)';
const HEADER_BG = '#1F3A5F';
const HEADER_FG = '#FFFFFF';
const TAB_COLORS = {
  SYSTEM: '#9E9E9E', MASTER: '#1E88E5', LEDGER: '#2E7D32', PLANNING: '#F9A825',
  LEGACY: '#8D6E63', DERIVED: '#6A1B9A', AI: '#00897B', AUDIT: '#C62828', SECURITY: '#000000'
};

// ============================================================ setupDatabase

function setupDatabase(options) {
  assertOwnerCaller_();
  const opts = Object.assign({ protect: true, seed: true }, options || {});

  const defErrors = validateSchemaDefinition_();
  if (defErrors.length) throw new Error('Definisi skema tidak valid:\n' + defErrors.join('\n'));

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  const report = { ok: true, created: false, spreadsheetUrl: '', sheets: {}, seeded: {}, errors: [], warnings: [] };
  try {
    const db = getOrCreateDb_();
    const ss = db.ss;
    report.created = db.created;
    report.spreadsheetUrl = ss.getUrl();

    // Urutan penting: header -> seed -> format/validasi/proteksi.
    // Sheets menolak penulisan nilai yang melanggar validasi "tolak input", dan seed memuat
    // placeholder ([PERLU DIISI]) yang memang bukan nilai enum valid.
    const drift = {};
    const sheets = {};
    Object.keys(SCHEMA).forEach(function (name) {
      const r = ensureSheet_(ss, name);
      report.sheets[name] = r.status;
      if (r.error) { report.errors.push(r.error); drift[name] = true; return; }
      sheets[name] = r.sheet;
    });

    if (opts.seed) seedAll_(ss, report, drift);
    if (!drift.CONFIG && !drift.AUDIT_LOG) ensureConfigDefaults_(ss, report);
    resetRuntimeCaches_();

    Object.keys(sheets).forEach(function (name) {
      applyFormatting_(sheets[name], name);
      if (opts.protect) ensureProtection_(sheets[name]);
    });

    if (db.created) removeNonSchemaSheets_(ss);
  } finally {
    lock.releaseLock();
  }

  report.ok = report.errors.length === 0;
  Logger.log('setupDatabase selesai:\n' + JSON.stringify(report, null, 2));
  return report;
}

function getOrCreateDb_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(DB_SPREADSHEET_ID_KEY);
  if (id) {
    try {
      return { ss: SpreadsheetApp.openById(id), created: false };
    } catch (e) {
      throw new Error('DB_SPREADSHEET_ID tersimpan tetapi spreadsheet tidak dapat dibuka (' + e.message +
        '). DB baru TIDAK dibuat otomatis agar tidak ada dua database. Periksa akses, atau hapus properti secara manual bila disengaja.');
    }
  }
  const ss = SpreadsheetApp.create(DB_SPREADSHEET_NAME);
  ss.setSpreadsheetTimeZone(DEFAULT_TIMEZONE);
  props.setProperty(DB_SPREADSHEET_ID_KEY, ss.getId());
  return { ss: ss, created: true };
}

function ensureSheet_(ss, name) {
  const headers = schemaHeaders_(name);
  const n = headers.length;
  let sh = ss.getSheetByName(name);
  let status = 'UNCHANGED';
  let fresh = false;

  if (!sh) { sh = ss.insertSheet(name); status = 'CREATED'; fresh = true; }

  const lastCol = sh.getLastColumn();
  if (sh.getLastRow() === 0 || lastCol === 0) {
    fresh = true;
    if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns());
    if (sh.getMaxColumns() > n && status === 'CREATED') sh.deleteColumns(n + 1, sh.getMaxColumns() - n);
    sh.getRange(1, 1, 1, n).setValues([headers]);
    if (status !== 'CREATED') status = 'HEADERS_WRITTEN';
    return { sheet: sh, status: status };
  }

  const existing = trimTrailingEmpty_(sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String));
  if (JSON.stringify(existing) === JSON.stringify(headers)) return { sheet: sh, status: status };

  const isPrefix = existing.length < n && JSON.stringify(headers.slice(0, existing.length)) === JSON.stringify(existing);
  if (isPrefix) {
    if (sh.getMaxColumns() < n) sh.insertColumnsAfter(sh.getMaxColumns(), n - sh.getMaxColumns());
    sh.getRange(1, existing.length + 1, 1, n - existing.length).setValues([headers.slice(existing.length)]);
    return { sheet: sh, status: 'COLUMNS_APPENDED(+' + (n - existing.length) + ')' };
  }

  return {
    sheet: sh,
    status: 'SCHEMA_DRIFT',
    error: name + ': header menyimpang dari skema v' + DB_VERSION + '. Ada: [' + existing.join(', ') +
      '] | Seharusnya: [' + headers.join(', ') + ']. Sheet tidak diubah.'
  };
}

function removeNonSchemaSheets_(ss) {
  ss.getSheets().forEach(function (sh) {
    if (!SCHEMA[sh.getName()] && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
}

// ---------------------------------------------------------------- formatting

function numberFormatFor_(type) {
  switch (type) {
    case 'INT': return '#,##0';
    case 'NUM': return '0.00';
    case 'DATE': return 'yyyy-mm-dd';
    case 'DATETIME': return 'yyyy-mm-dd hh:mm:ss';
    case 'BOOL': return 'General';
    default: return '@'; // STR, ENUM, JSON: teks polos (cegah "2026-12" berubah menjadi tanggal)
  }
}

function describeColumn_(c) {
  const parts = [c.type, c.req ? 'wajib' : 'opsional'];
  if (c.pk) parts.push('PK');
  if (c.ref) parts.push('FK -> ' + c.ref + (c.actor ? ' (atau SYSTEM)' : ''));
  if (c.enum) parts.push(ENUMS[c.enum].join(' / '));
  if (c.gt !== undefined) parts.push('> ' + c.gt);
  if (c.min !== undefined) parts.push('>= ' + c.min);
  if (c.max !== undefined) parts.push('<= ' + c.max);
  return parts.join(' | ') + (c.note ? '\n' + c.note : '');
}

function buildValidationRule_(c, colIndex1) {
  const b = SpreadsheetApp.newDataValidation();
  const help = c.name + ': ' + describeColumn_(c).split('\n')[0];
  switch (c.type) {
    case 'ENUM':
      b.requireValueInList(ENUMS[c.enum], true).setAllowInvalid(false);
      break;
    case 'BOOL': {
      const L = colLetter_(colIndex1);
      b.requireFormulaSatisfied('=OR(ISBLANK(' + L + '2),ISLOGICAL(' + L + '2))').setAllowInvalid(false);
      break;
    }
    case 'INT':
    case 'NUM':
      if (c.gt !== undefined) b.requireNumberGreaterThan(c.gt);
      else if (c.min !== undefined && c.max !== undefined) b.requireNumberBetween(c.min, c.max);
      else if (c.min !== undefined) b.requireNumberGreaterThanOrEqualTo(c.min);
      else if (c.max !== undefined) b.requireNumberLessThanOrEqualTo(c.max);
      else return null;
      b.setAllowInvalid(false);
      break;
    case 'DATE':
    case 'DATETIME':
      b.requireDate().setAllowInvalid(false);
      break;
    default:
      return null;
  }
  return b.setHelpText(help).build();
}

function applyFormatting_(sh, name) {
  const cols = schemaColumns_(name);
  const n = cols.length;
  const dataRows = Math.max(sh.getMaxRows() - 1, 1);

  sh.getRange(1, 1, 1, n).setFontWeight('bold').setBackground(HEADER_BG).setFontColor(HEADER_FG);
  sh.setFrozenRows(1);
  sh.setTabColor(TAB_COLORS[SCHEMA[name].group]);
  sh.getRange(1, 1, 1, n).setNotes([cols.map(describeColumn_)]);

  const fmtRow = cols.map(function (c) { return numberFormatFor_(c.type); });
  const ruleRow = cols.map(function (c, i) { return buildValidationRule_(c, i + 1); });
  const fmts = [];
  const rules = [];
  for (let r = 0; r < dataRows; r++) { fmts.push(fmtRow); rules.push(ruleRow); }
  sh.getRange(2, 1, dataRows, n).setNumberFormats(fmts);
  sh.getRange(2, 1, dataRows, n).setDataValidations(rules);
}

function ensureProtection_(sh) {
  const existing = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).filter(function (p) {
    return p.getDescription() === PROTECTION_DESCRIPTION;
  });
  if (existing.length) return 'EXISTS';
  const p = sh.protect().setDescription(PROTECTION_DESCRIPTION);
  const me = Session.getEffectiveUser();
  p.addEditor(me);
  p.removeEditors(p.getEditors().filter(function (u) { return u.getEmail() !== me.getEmail(); }));
  if (p.canDomainEdit()) p.setDomainEdit(false);
  return 'CREATED';
}

// ---------------------------------------------------------------------- seed

function seedAll_(ss, report, drift) {
  const now = new Date();
  const seeds = getSeedData_(now);
  Object.keys(seeds).forEach(function (name) {
    if (drift[name]) { report.seeded[name] = 'SKIPPED_SCHEMA_DRIFT'; return; }
    const sh = ss.getSheetByName(name);

    const rows = seeds[name];
    const problems = [];
    rows.forEach(function (r, i) {
      validateRowAgainstSchema_(name, r).errors.forEach(function (e) { problems.push('baris ' + (i + 1) + ': ' + e); });
    });
    if (problems.length) throw new Error('Seed ' + name + ' melanggar skema:\n' + problems.join('\n'));
    const values = rows.map(function (r) { return rowToCells_(name, r); });

    if (sh.getLastRow() <= 1) {
      writeRowsBypassingValidation_(sh, 2, values);
      report.seeded[name] = 'SEEDED(' + values.length + ')';
      auditSeed_(ss, drift, report, name, 'seed ' + values.length + ' baris (db_version ' + DB_VERSION + ')', now);
      return;
    }

    // Sheet sudah berisi data. Lanjutkan HANYA bila seed sebelumnya terputus di tengah jalan:
    // tidak ada catatan audit SETUP untuk sheet ini DAN semua PK yang ada berasal dari seed.
    // (Penulisan Sheets tidak atomik: sebagian kolom bisa sempat tertulis sebelum galat.)
    const resumed = resumeInterruptedSeed_(ss, sh, name, values, drift);
    if (!resumed) { report.seeded[name] = 'SKIPPED_NOT_EMPTY'; return; }
    report.seeded[name] = 'RESUMED(dilengkapi=' + resumed.filled + ',ditambah=' + resumed.added + ')';
    auditSeed_(ss, drift, report, name, 'seed dilanjutkan: ' + resumed.filled + ' baris dilengkapi, ' + resumed.added + ' baris ditambah (db_version ' + DB_VERSION + ')', now);
  });
}

function auditSeed_(ss, drift, report, name, text, now) {
  if (drift.AUDIT_LOG) report.warnings.push('AUDIT_LOG menyimpang dari skema; seed ' + name + ' tidak tercatat di audit.');
  else appendSetupAudit_(ss, name, text, now);
}

function hasSetupAudit_(ss, sheetName) {
  const a = ss.getSheetByName('AUDIT_LOG');
  const last = a.getLastRow();
  if (last < 2) return false;
  const vals = a.getRange(2, 1, last - 1, schemaHeaders_('AUDIT_LOG').length).getValues();
  const iMod = schemaColIndex_('AUDIT_LOG', 'module');
  const iRec = schemaColIndex_('AUDIT_LOG', 'record_id');
  return vals.some(function (r) { return r[iMod] === 'SETUP' && r[iRec] === sheetName; });
}

/**
 * Melengkapi seed yang terputus. Hanya mengisi sel KOSONG dan menambah baris seed yang hilang;
 * sel yang sudah terisi tidak pernah ditimpa. Mengembalikan {filled, added} atau null bila tidak berlaku.
 */
function resumeInterruptedSeed_(ss, sh, name, seedValues, drift) {
  if (drift.AUDIT_LOG) return null;
  if (hasSetupAudit_(ss, name)) return null;

  const n = schemaHeaders_(name).length;
  const pkIdx = schemaColIndex_(name, SCHEMA[name].pk[0]);
  const existing = sh.getRange(2, 1, sh.getLastRow() - 1, n).getValues()
    .filter(function (r) { return !r.every(isEmptyValue_); });
  const seedPks = {};
  seedValues.forEach(function (r) { seedPks[r[pkIdx]] = true; });
  const safe = existing.every(function (r) { return !isEmptyValue_(r[pkIdx]) && seedPks[r[pkIdx]]; });
  if (!safe) return null;

  const byPk = {};
  existing.forEach(function (r, i) { byPk[r[pkIdx]] = i; });
  const merged = existing.map(function (r) { return r.slice(); });
  const appended = [];
  let filled = 0;
  seedValues.forEach(function (sv) {
    const at = byPk[sv[pkIdx]];
    if (at === undefined) { appended.push(sv); return; }
    let changed = false;
    for (let c = 0; c < n; c++) {
      if (isEmptyValue_(merged[at][c]) && !isEmptyValue_(sv[c])) { merged[at][c] = sv[c]; changed = true; }
    }
    if (changed) filled++;
  });
  if (!filled && !appended.length) return null;

  writeRowsBypassingValidation_(sh, 2, merged.concat(appended));
  return { filled: filled, added: appended.length };
}

function appendSetupAudit_(ss, sheetName, text, now) {
  appendSetupAuditRow_(ss, { action: 'IMPORT', record_id: sheetName, new_value: text }, now);
}

function appendSetupAuditRow_(ss, fields, now) {
  const sh = ss.getSheetByName('AUDIT_LOG');
  const id = computeNextId_(SCHEMA.AUDIT_LOG.idGen, readColumnValuesRaw_(sh, 'AUDIT_LOG', 'audit_id'), now);
  const row = rowToCells_('AUDIT_LOG', Object.assign({
    audit_id: id, timestamp: now, user_id: SYSTEM_ACTOR, action: 'IMPORT', module: 'SETUP',
    request_id: 'setup-' + now.getTime(), origin: 'SETUP'
  }, fields));
  writeRowsBypassingValidation_(sh, sh.getLastRow() + 1, [row]);
}

function readColumnValuesRaw_(sh, name, colName) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, schemaColIndex_(name, colName) + 1, last - 1, 1).getValues().map(function (r) { return r[0]; });
}

/**
 * Menambah kunci CONFIG yang belum ada (nilai bawaan dari CONFIG_DEFAULTS) dan menyelaraskan db_version.
 * TIDAK menimpa nilai lain yang sudah ada/diubah pengguna. Setiap perubahan dicatat di audit.
 */
function ensureConfigDefaults_(ss, report) {
  const sh = ss.getSheetByName('CONFIG');
  const now = new Date();
  const n = schemaHeaders_('CONFIG').length;
  const last = sh.getLastRow();
  const rows = last >= 2 ? sh.getRange(2, 1, last - 1, n).getValues() : [];
  const keyIdx = schemaColIndex_('CONFIG', 'config_key');
  const valIdx = schemaColIndex_('CONFIG', 'config_value');
  const updIdx = schemaColIndex_('CONFIG', 'updated_at');
  const byKey = {};
  rows.forEach(function (r, i) { byKey[r[keyIdx]] = i; });

  const added = [];
  Object.keys(CONFIG_DEFAULTS).forEach(function (k) {
    if (byKey[k] !== undefined) return;
    const d = CONFIG_DEFAULTS[k];
    added.push(rowToCells_('CONFIG', { config_key: k, config_value: String(d.value), value_type: d.type, description: d.desc, updated_at: now, updated_by: SYSTEM_ACTOR }));
  });
  if (added.length) {
    writeRowsBypassingValidation_(sh, sh.getLastRow() + 1, added);
    appendSetupAudit_(ss, 'CONFIG', added.length + ' kunci konfigurasi bawaan ditambahkan (db_version ' + DB_VERSION + ')', now);
  }

  if (byKey.db_version !== undefined) {
    const at = byKey.db_version;
    const old = String(rows[at][valIdx]);
    if (old !== DB_VERSION) {
      const rowNo = at + 2;
      const cell = sh.getRange(rowNo, valIdx + 1, 1, 1);
      cell.clearDataValidations();
      cell.setValues([[DB_VERSION]]);
      sh.getRange(rowNo, updIdx + 1, 1, 1).setValues([[now]]);
      appendSetupAuditRow_(ss, { action: 'UPDATE', record_id: 'db_version', field_name: 'config_value', old_value: old, new_value: DB_VERSION }, now);
      report.warnings.push('db_version diperbarui: ' + old + ' -> ' + DB_VERSION);
    }
  }
  report.configAdded = added.length;
}

function writeRowsBypassingValidation_(sh, startRow, values) {
  const rng = sh.getRange(startRow, 1, values.length, values[0].length);
  rng.clearDataValidations();
  rng.setValues(values);
}

// =============================================================== verifySchema

function verifySchema() {
  assertOwnerCaller_();
  const report = { ok: true, errors: [], warnings: [], info: [] };
  validateSchemaDefinition_().forEach(function (e) { report.errors.push('DEF: ' + e); });

  const id = PropertiesService.getScriptProperties().getProperty(DB_SPREADSHEET_ID_KEY);
  if (!id) {
    report.errors.push('Database belum dibuat. Jalankan setupDatabase() lebih dulu.');
    return finishReport_(report);
  }
  let ss;
  try { ss = SpreadsheetApp.openById(id); } catch (e) {
    report.errors.push('Database tidak dapat dibuka: ' + e.message);
    return finishReport_(report);
  }

  const data = {};
  Object.keys(SCHEMA).forEach(function (name) {
    const sh = ss.getSheetByName(name);
    if (!sh) { report.errors.push(name + ': sheet tidak ada'); return; }

    const headers = schemaHeaders_(name);
    const lastCol = sh.getLastColumn();
    const existing = lastCol ? trimTrailingEmpty_(sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String)) : [];
    if (JSON.stringify(existing) !== JSON.stringify(headers)) {
      report.errors.push(name + ': header tidak sesuai skema');
      return;
    }
    if (sh.getFrozenRows() !== 1) report.warnings.push(name + ': baris header belum dibekukan');
    checkValidations_(sh, name, report);
    const prot = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).filter(function (p) {
      return p.getDescription() === PROTECTION_DESCRIPTION;
    });
    if (!prot.length) report.warnings.push(name + ': proteksi sheet tidak aktif');

    data[name] = readRows_(sh, name);
    checkRows_(name, data[name], report);
  });

  checkForeignKeys_(data, report);

  if (data.AUDIT_LOG) {
    data.AUDIT_LOG.forEach(function (r) {
      if (/pbkdf2\$/.test(String(r.old_value) + String(r.new_value))) report.errors.push('AUDIT_LOG baris ' + r.__row + ': memuat hash kata sandi (kebocoran rahasia)');
    });
  }
  if (data.USERS && data.CREDENTIALS) {
    const credBy = {};
    data.CREDENTIALS.forEach(function (c) { credBy[c.user_id] = c; });
    data.USERS.forEach(function (u) {
      if (!truthy_(u.is_active)) return;
      const c = credBy[u.user_id];
      if (!c || (isEmptyValue_(c.password_hash) && isEmptyValue_(c.setup_code_hash))) {
        report.warnings.push('Pengguna aktif ' + u.user_id + ' belum punya kata sandi/kode setup: jalankan adminIssueSetupCodes().');
      }
    });
  }
  if (data.ACCOUNTS && data.ACCOUNTS.length === 0) {
    report.warnings.push('ACCOUNTS kosong: rekening dan saldo awal belum diisi (dibutuhkan sebelum Phase 4).');
  }
  report.info.push('Sheet terverifikasi: ' + Object.keys(data).length + ' dari ' + Object.keys(SCHEMA).length);
  return finishReport_(report);
}

function checkValidations_(sh, name, report) {
  schemaColumns_(name).forEach(function (c, i) {
    if (c.type !== 'ENUM') return;
    const rule = sh.getRange(2, i + 1).getDataValidation();
    if (!rule || String(rule.getCriteriaType()) !== String(SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST)) {
      report.errors.push(name + '.' + c.name + ': dropdown enum tidak terpasang');
      return;
    }
    const list = rule.getCriteriaValues()[0];
    if (JSON.stringify(list) !== JSON.stringify(ENUMS[c.enum])) {
      report.errors.push(name + '.' + c.name + ': isi dropdown berbeda dari enum ' + c.enum);
    }
  });
}

function readRows_(sh, name) {
  const headers = schemaHeaders_(name);
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const values = sh.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const rows = [];
  values.forEach(function (arr, i) {
    if (arr.every(isEmptyValue_)) return;
    const o = { __row: i + 2 };
    headers.forEach(function (h, j) { o[h] = arr[j]; });
    rows.push(o);
  });
  return rows;
}

function checkRows_(name, rows, report) {
  const s = SCHEMA[name];
  const cols = s.columns;
  const idRe = s.idPattern ? new RegExp(s.idPattern) : null;
  const pkSeen = {};
  const placeholders = {};

  rows.forEach(function (r) {
    const pk = r[s.pk[0]];
    if (!isEmptyValue_(pk)) {
      if (pkSeen[pk]) report.errors.push(name + ': PK ganda "' + pk + '" (baris ' + pkSeen[pk] + ' dan ' + r.__row + ')');
      pkSeen[pk] = r.__row;
      if (idRe && !isPlaceholder_(pk) && !idRe.test(String(pk))) report.errors.push(name + ' baris ' + r.__row + ': format ID tidak sesuai "' + pk + '"');
    }
    cols.forEach(function (c) {
      const v = r[c.name];
      if (isEmptyValue_(v)) {
        if (c.req) report.errors.push(name + ' baris ' + r.__row + ': kolom wajib kosong "' + c.name + '"');
        return;
      }
      if (isPlaceholder_(v)) {
        (placeholders[c.name] = placeholders[c.name] || []).push(r.__row);
        return;
      }
      if (c.type === 'ENUM' && ENUMS[c.enum].indexOf(v) < 0) {
        report.errors.push(name + ' baris ' + r.__row + ': nilai enum tidak valid "' + v + '" pada ' + c.name);
      }
    });
  });

  (s.uniques || []).forEach(function (u) {
    const seen = {};
    rows.forEach(function (r) {
      const vals = u.map(function (k) { return r[k]; });
      if (vals.some(isPlaceholder_)) return;
      if (u.length === 1 && isEmptyValue_(vals[0])) return; // unique opsional boleh kosong
      const key = JSON.stringify(vals);
      if (seen[key]) report.errors.push(name + ': nilai unik ganda (' + u.join(', ') + ') = ' + key + ' pada baris ' + seen[key] + ' dan ' + r.__row);
      seen[key] = r.__row;
    });
  });

  Object.keys(placeholders).forEach(function (k) {
    report.warnings.push('PLACEHOLDER ' + name + '.' + k + ' (baris ' + placeholders[k].join(', ') + ') masih perlu diisi');
  });
}

function checkForeignKeys_(data, report) {
  Object.keys(SCHEMA).forEach(function (name) {
    if (!data[name]) return;
    schemaColumns_(name).forEach(function (c) {
      if (!c.ref) return;
      const parts = c.ref.split('.');
      const targetRows = data[parts[0]];
      if (!targetRows) return; // sheet target bermasalah; sudah dilaporkan
      const ids = {};
      targetRows.forEach(function (t) { ids[t[parts[1]]] = true; });
      data[name].forEach(function (r) {
        const v = r[c.name];
        if (isEmptyValue_(v) || isPlaceholder_(v)) return;
        if (c.actor && v === SYSTEM_ACTOR) return;
        if (!ids[v]) report.errors.push(name + ' baris ' + r.__row + ': FK ' + c.name + ' = "' + v + '" tidak ditemukan di ' + c.ref);
      });
    });
  });
}

function finishReport_(report) {
  report.ok = report.errors.length === 0;
  const lines = [
    'verifySchema: ' + (report.ok ? 'LULUS' : 'GAGAL') + ' | error ' + report.errors.length + ' | peringatan ' + report.warnings.length
  ];
  report.errors.forEach(function (e) { lines.push('  [ERROR] ' + e); });
  report.warnings.forEach(function (w) { lines.push('  [WARN]  ' + w); });
  report.info.forEach(function (i) { lines.push('  [INFO]  ' + i); });
  Logger.log(lines.join('\n'));
  return report;
}
