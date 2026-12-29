/**
 * utils_schema.gs | Phase 2
 * Fungsi bantu skema. Sebagian besar murni (tanpa SpreadsheetApp) sehingga dapat diuji lokal.
 * Tidak menggunakan eval(). Tidak menggunakan optional chaining / nullish coalescing.
 */

function schemaColumns_(sheetName) {
  const s = SCHEMA[sheetName];
  if (!s) throw new Error('Sheet tidak dikenal di skema: ' + sheetName);
  return s.columns;
}

function schemaHeaders_(sheetName) {
  return schemaColumns_(sheetName).map(function (c) { return c.name; });
}

function schemaColIndex_(sheetName, colName) {
  const i = schemaHeaders_(sheetName).indexOf(colName);
  if (i < 0) throw new Error('Kolom tidak dikenal: ' + sheetName + '.' + colName);
  return i;
}

function isEmptyValue_(v) {
  return v === '' || v === null || v === undefined;
}

function isPlaceholder_(v) {
  return typeof v === 'string' && v.indexOf(PLACEHOLDER_PREFIX) === 0;
}

function isDateObject_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

/** 1 -> A, 26 -> Z, 27 -> AA */
function colLetter_(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function trimTrailingEmpty_(arr) {
  const out = arr.slice();
  while (out.length && isEmptyValue_(out[out.length - 1])) out.pop();
  return out;
}

/** Ubah nilai seed/objek menjadi nilai sel sesuai tipe kolom. */
function toCellValue_(type, v) {
  if (v === null || v === undefined || v === '') return ''; // string kosong tetap kosong (bukan Invalid Date)
  if (type === 'DATE' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const p = v.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  if (type === 'DATETIME' && typeof v === 'string') return new Date(v);
  if (type === 'JSON' && typeof v === 'object' && !isDateObject_(v)) return JSON.stringify(v);
  return v;
}

/**
 * Objek {kolom: nilai} -> array sel berurutan sesuai skema.
 * sanitize (default true): teks pada kolom STR diawali apostrof bila berawalan = + - @ tab CR.
 * TERBUKTI di Google Sheets (selfTestLive): setValues menafsirkan "=..." sebagai RUMUS walau sel berformat teks,
 * sedangkan apostrof di depan dibuang Sheets dan nilai yang terbaca tetap teks asli. Karena nilai yang dibaca
 * tidak lagi memuat apostrof, sanitasi harus diterapkan pada SETIAP penulisan (termasuk menulis ulang baris saat update).
 */
function rowToCells_(sheetName, obj, sanitize) {
  const doSanitize = sanitize !== false;
  return schemaColumns_(sheetName).map(function (c) {
    const v = toCellValue_(c.type, obj[c.name]);
    return (doSanitize && c.type === 'STR' && !c.secret && !c.noSanitize) ? sanitizeText_(v) : v;
  });
}

/**
 * Validasi satu baris (objek) terhadap skema: kunci tak dikenal, wajib isi, tipe, enum, batas angka.
 * Placeholder ('[PERLU ...') lolos dari cek tipe/enum tetapi dilaporkan.
 * Mengembalikan { errors: [], placeholders: [kolom] }.
 */
function validateRowAgainstSchema_(sheetName, obj) {
  const errors = [];
  const placeholders = [];
  const cols = schemaColumns_(sheetName);
  const known = {};
  cols.forEach(function (c) { known[c.name] = true; });
  Object.keys(obj).forEach(function (k) {
    if (!known[k]) errors.push(sheetName + ': kolom tidak dikenal "' + k + '"');
  });

  cols.forEach(function (c) {
    const v = obj[c.name];
    const where = sheetName + '.' + c.name;
    if (isEmptyValue_(v)) {
      if (c.req) errors.push(where + ': wajib diisi');
      return;
    }
    if (isPlaceholder_(v)) { placeholders.push(c.name); return; }

    switch (c.type) {
      case 'STR':
        if (typeof v !== 'string') errors.push(where + ': harus teks');
        break;
      case 'INT':
        if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v) errors.push(where + ': harus bilangan bulat');
        break;
      case 'NUM':
        if (typeof v !== 'number' || !isFinite(v)) errors.push(where + ': harus angka');
        break;
      case 'BOOL':
        if (typeof v !== 'boolean') errors.push(where + ': harus TRUE/FALSE');
        break;
      case 'DATE':
        if (!(isDateObject_(v) || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)))) errors.push(where + ': tanggal tidak valid');
        break;
      case 'DATETIME':
        if (!(isDateObject_(v) || (typeof v === 'string' && !isNaN(new Date(v).getTime())))) errors.push(where + ': tanggal-waktu tidak valid');
        break;
      case 'ENUM':
        if (ENUMS[c.enum].indexOf(v) < 0) errors.push(where + ': nilai "' + v + '" tidak ada di enum ' + c.enum);
        break;
      case 'JSON':
        if (typeof v === 'string') {
          try { JSON.parse(v); } catch (e) { errors.push(where + ': JSON tidak valid'); }
        }
        break;
      default:
        errors.push(where + ': tipe tidak dikenal ' + c.type);
    }

    if ((c.type === 'INT' || c.type === 'NUM') && typeof v === 'number') {
      if (c.gt !== undefined && !(v > c.gt)) errors.push(where + ': harus > ' + c.gt);
      if (c.min !== undefined && !(v >= c.min)) errors.push(where + ': harus >= ' + c.min);
      if (c.max !== undefined && !(v <= c.max)) errors.push(where + ': harus <= ' + c.max);
    }
  });
  return { errors: errors, placeholders: placeholders };
}

/**
 * Validasi DEFINISI skema (bukan data). Mengembalikan array pesan error; kosong = valid.
 * Parameter opsional memudahkan pengujian dengan skema rusak.
 */
function validateSchemaDefinition_(schema, enums) {
  schema = schema || SCHEMA;
  enums = enums || ENUMS;
  const errs = [];
  const TYPES = ['STR', 'INT', 'NUM', 'DATE', 'DATETIME', 'BOOL', 'ENUM', 'JSON'];

  Object.keys(schema).forEach(function (sn) {
    const s = schema[sn];
    const seen = {};
    if (!s.columns || !s.columns.length) { errs.push(sn + ': tidak ada kolom'); return; }

    s.columns.forEach(function (c) {
      const where = sn + '.' + c.name;
      if (!/^[a-z][a-z0-9_]*$/.test(c.name)) errs.push(where + ': nama kolom harus snake_case');
      if (seen[c.name]) errs.push(where + ': nama kolom ganda');
      seen[c.name] = true;
      if (TYPES.indexOf(c.type) < 0) errs.push(where + ': tipe tidak dikenal "' + c.type + '"');

      if (c.type === 'ENUM') {
        if (!c.enum || !enums[c.enum]) errs.push(where + ': enum "' + c.enum + '" tidak terdefinisi');
      } else if (c.enum) {
        errs.push(where + ': properti enum hanya untuk tipe ENUM');
      }

      if ((c.gt !== undefined || c.min !== undefined || c.max !== undefined) && c.type !== 'INT' && c.type !== 'NUM') {
        errs.push(where + ': batas angka hanya untuk INT/NUM');
      }

      if (c.ref) {
        const parts = String(c.ref).split('.');
        const target = schema[parts[0]];
        if (parts.length !== 2 || !target) {
          errs.push(where + ': ref tidak valid "' + c.ref + '"');
        } else {
          const hasCol = target.columns.some(function (tc) { return tc.name === parts[1]; });
          if (!hasCol) errs.push(where + ': kolom target tidak ada "' + c.ref + '"');
          else if (!(target.pk.length === 1 && target.pk[0] === parts[1])) errs.push(where + ': ref harus menunjuk PK tunggal "' + c.ref + '"');
        }
      }
    });

    if (!s.pk || !s.pk.length) errs.push(sn + ': PK belum didefinisikan');
    (s.pk || []).forEach(function (p) {
      if (!seen[p]) errs.push(sn + ': kolom PK tidak ada "' + p + '"');
      else {
        const pc = s.columns.filter(function (x) { return x.name === p; })[0];
        if (!pc.req) errs.push(sn + '.' + p + ': PK harus req');
      }
    });
    (s.uniques || []).forEach(function (u) {
      u.forEach(function (n) { if (!seen[n]) errs.push(sn + ': kolom unique tidak ada "' + n + '"'); });
    });
    if (s.idPattern) {
      try { new RegExp(s.idPattern); } catch (e) { errs.push(sn + ': idPattern tidak valid'); }
    }
    if (s.idGen) {
      if (!s.idPattern) errs.push(sn + ': idGen membutuhkan idPattern');
      else if (!s.idGen.prefix || !s.idGen.width) errs.push(sn + ': idGen harus punya prefix dan width');
      else {
        const sample = formatId_(s.idGen, 1, new Date(2026, 0, 1));
        if (!new RegExp(s.idPattern).test(sample)) errs.push(sn + ': ID hasil idGen "' + sample + '" tidak cocok dengan idPattern');
      }
    }
  });
  return errs;
}