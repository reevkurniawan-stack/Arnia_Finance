'use strict';

/**
 * mock_gas.js
 * -------------------------------------------------------------
 * Simulasi minimal Google Apps Script untuk menjalankan
 * tests/ui_smoke.js di Node.js/jsdom.
 *
 * Prinsip:
 * - Tidak terhubung ke Google.
 * - Spreadsheet disimpan in-memory.
 * - API yang disediakan hanya yang dibutuhkan source + smoke test.
 * - Bentuk data dibuat semirip mungkin dengan SpreadsheetApp/CacheService/
 *   PropertiesService/LockService/Utilities/Logger.
 */

const crypto = require('crypto');

function createGasMock() {
  const spreadsheets = Object.create(null);
  const props = Object.create(null);
  const cacheStore = new Map();
  const logs = [];

  let spreadsheetSeq = 0;

  function cloneValue(v) {
    if (v instanceof Date) return new Date(v.getTime());
    if (Array.isArray(v)) return v.map(cloneValue);
    if (v && typeof v === 'object') {
      const o = {};
      Object.keys(v).forEach((k) => { o[k] = cloneValue(v[k]); });
      return o;
    }
    return v;
  }

  function colLetterToNumber_(letters) {
    let n = 0;
    for (let i = 0; i < letters.length; i++) n = n * 26 + letters.charCodeAt(i) - 64;
    return n;
  }

  class MockRange {
    constructor(sheet, row, col, numRows, numCols) {
      this.sheet = sheet;
      this.row = row;
      this.col = col;
      this.numRows = numRows || 1;
      this.numCols = numCols || 1;
    }

    _get(r, c) {
      return this.sheet._getCell(this.row + r, this.col + c);
    }

    _set(r, c, value) {
      this.sheet._setCell(this.row + r, this.col + c, value);
    }

    getValues() {
      const out = [];
      for (let r = 0; r < this.numRows; r++) {
        const row = [];
        for (let c = 0; c < this.numCols; c++) row.push(cloneValue(this._get(r, c)));
        out.push(row);
      }
      return out;
    }

    setValues(values) {
      if (!Array.isArray(values) || values.length !== this.numRows) {
        throw new Error('setValues: jumlah baris tidak sesuai');
      }
      for (let r = 0; r < this.numRows; r++) {
        if (!Array.isArray(values[r]) || values[r].length !== this.numCols) {
          throw new Error('setValues: jumlah kolom tidak sesuai');
        }
        for (let c = 0; c < this.numCols; c++) this._set(r, c, values[r][c]);
      }
      return this;
    }

    getValue() {
      return this._get(0, 0);
    }

    setValue(value) {
      this._set(0, 0, value);
      return this;
    }

    clearContent() {
      for (let r = 0; r < this.numRows; r++) {
        for (let c = 0; c < this.numCols; c++) this._set(r, c, '');
      }
      return this;
    }

    clearDataValidations() {
      return this;
    }

    setNumberFormats() { return this; }
    setDataValidations() { return this; }
    setFontWeight() { return this; }
    setBackground() { return this; }
    setFontColor() { return this; }
    setNotes() { return this; }

    getDataValidation() {
      return this.sheet._validation;
    }

    getFormulas() {
      return this.getValues().map((row) => row.map((v) => {
        if (typeof v === 'string' && /^=/.test(v)) return v;
        return '';
      }));
    }
  }

  class MockProtection {
    constructor() {
      this.description = '';
      this.editors = [];
      this.domainEdit = false;
    }
    getDescription() { return this.description; }
    setDescription(v) { this.description = String(v); return this; }
    addEditor(user) { this.editors.push(user); return this; }
    removeEditors() { this.editors = []; return this; }
    getEditors() { return this.editors.slice(); }
    canDomainEdit() { return this.domainEdit; }
    setDomainEdit(v) { this.domainEdit = !!v; return this; }
  }

  class MockSheet {
    constructor(name) {
      this.name = name;
      this.cells = new Map();
      this.maxRows = 1000;
      this.maxColumns = 26;
      this.frozenRows = 0;
      this.tabColor = null;
      this.protections = [];
      this._validation = null;
    }

    getName() { return this.name; }

    _key(r, c) { return r + ',' + c; }

    _getCell(r, c) {
      const v = this.cells.get(this._key(r, c));
      return v === undefined ? '' : v;
    }

    _setCell(r, c, value) {
      const key = this._key(r, c);
      if (value === '' || value === null || value === undefined) this.cells.delete(key);
      else this.cells.set(key, cloneValue(value));
    }

    getRange(row, col, numRows, numCols) {
      // Supports A1 notation for simple A1 / A1:B2 ranges.
      if (typeof row === 'string') {
        const m = row.match(/^([A-Z]+)(\\d+)(?::([A-Z]+)(\\d+))?$/i);
        if (!m) throw new Error('Mock getRange: A1 notation tidak didukung: ' + row);
        const c1 = colLetterToNumber_(m[1].toUpperCase());
        const r1 = Number(m[2]);
        const c2 = m[3] ? colLetterToNumber_(m[3].toUpperCase()) : c1;
        const r2 = m[4] ? Number(m[4]) : r1;
        return new MockRange(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
      }
      return new MockRange(this, row, col, numRows || 1, numCols || 1);
    }

    getLastRow() {
      let max = 0;
      this.cells.forEach((v, key) => {
        if (v === '' || v === null || v === undefined) return;
        const r = Number(key.split(',')[0]);
        if (r > max) max = r;
      });
      return max;
    }

    getLastColumn() {
      let max = 0;
      this.cells.forEach((v, key) => {
        if (v === '' || v === null || v === undefined) return;
        const c = Number(key.split(',')[1]);
        if (c > max) max = c;
      });
      return max;
    }

    getMaxRows() { return this.maxRows; }
    getMaxColumns() { return this.maxColumns; }

    insertRowsAfter(after, howMany) {
      this.maxRows += howMany;
      return this;
    }

    insertColumnsAfter(after, howMany) {
      this.maxColumns += howMany;
      return this;
    }

    deleteColumns(start, howMany) {
      const end = start + howMany - 1;
      const next = new Map();
      this.cells.forEach((v, key) => {
        const parts = key.split(',').map(Number);
        const r = parts[0], c = parts[1];
        if (c >= start && c <= end) return;
        const nc = c > end ? c - howMany : c;
        next.set(this._key(r, nc), v);
      });
      this.cells = next;
      this.maxColumns = Math.max(1, this.maxColumns - howMany);
      return this;
    }

    setFrozenRows(n) { this.frozenRows = n; return this; }
    getFrozenRows() { return this.frozenRows; }
    setTabColor(v) { this.tabColor = v; return this; }

    getProtections() { return this.protections.slice(); }

    protect() {
      const p = new MockProtection();
      this.protections.push(p);
      return p;
    }
  }

  class MockSpreadsheet {
    constructor(id, name) {
      this.id = id;
      this.name = name;
      this.sheets = [];
      this.timeZone = 'Asia/Jakarta';
      this.insertSheet('Sheet1');
    }

    getId() { return this.id; }
    getName() { return this.name; }
    getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id + '/edit'; }

    setSpreadsheetTimeZone(tz) { this.timeZone = tz; return this; }
    getSpreadsheetTimeZone() { return this.timeZone; }

    getSheets() { return this.sheets.slice(); }

    getSheetByName(name) {
      return this.sheets.find((s) => s.getName() === name) || null;
    }

    insertSheet(name) {
      if (this.getSheetByName(name)) throw new Error('Sheet sudah ada: ' + name);
      const sh = new MockSheet(name);
      this.sheets.push(sh);
      return sh;
    }

    deleteSheet(sheet) {
      const idx = this.sheets.indexOf(sheet);
      if (idx >= 0) this.sheets.splice(idx, 1);
      return sheet;
    }
  }

  const SpreadsheetApp = {
    ProtectionType: { SHEET: 'SHEET' },
    DataValidationCriteria: { VALUE_IN_LIST: 'VALUE_IN_LIST' },

    create(name) {
      const id = 'mock-spreadsheet-' + (++spreadsheetSeq);
      const ss = new MockSpreadsheet(id, name);
      spreadsheets[id] = ss;
      return ss;
    },

    openById(id) {
      const ss = spreadsheets[id];
      if (!ss) throw new Error('Spreadsheet tidak ditemukan: ' + id);
      return ss;
    },

    newDataValidation() {
      const rule = {
        criteriaType: null,
        criteriaValues: null,
        allowInvalid: true,
        helpText: ''
      };
      return {
        requireValueInList(list) {
          rule.criteriaType = 'VALUE_IN_LIST';
          rule.criteriaValues = [list.slice()];
          return this;
        },
        requireFormulaSatisfied(formula) {
          rule.criteriaType = 'CUSTOM_FORMULA';
          rule.criteriaValues = [formula];
          return this;
        },
        requireNumberGreaterThan(n) {
          rule.criteriaType = 'NUMBER_GREATER';
          rule.criteriaValues = [n];
          return this;
        },
        requireNumberBetween(a, b) {
          rule.criteriaType = 'NUMBER_BETWEEN';
          rule.criteriaValues = [a, b];
          return this;
        },
        requireNumberGreaterThanOrEqualTo(n) {
          rule.criteriaType = 'NUMBER_GREATER_OR_EQUAL';
          rule.criteriaValues = [n];
          return this;
        },
        requireNumberLessThanOrEqualTo(n) {
          rule.criteriaType = 'NUMBER_LESS_OR_EQUAL';
          rule.criteriaValues = [n];
          return this;
        },
        requireDate() {
          rule.criteriaType = 'DATE';
          rule.criteriaValues = [];
          return this;
        },
        setAllowInvalid(v) { rule.allowInvalid = !!v; return this; },
        setHelpText(v) { rule.helpText = String(v); return this; },
        build() {
          return {
            getCriteriaType: () => rule.criteriaType,
            getCriteriaValues: () => rule.criteriaValues
          };
        }
      };
    }
  };

  // Pastikan data validation yang dibangun setupDatabase tidak mengganggu smoke test.
  // MockRange menyimpan rule terakhir secara sederhana.
  const originalGetRange = MockSheet.prototype.getRange;
  MockSheet.prototype.getRange = function () {
    const range = originalGetRange.apply(this, arguments);
    const originalSetDataValidations = range.setDataValidations.bind(range);
    range.setDataValidations = (rules) => {
      if (rules && rules.length && rules[0] && rules[0][0]) this._validation = rules[0][0];
      return originalSetDataValidations(rules);
    };
    return range;
  };

  const PropertiesService = {
    getScriptProperties() {
      return {
        getProperty(key) { return Object.prototype.hasOwnProperty.call(props, key) ? props[key] : null; },
        setProperty(key, value) { props[key] = String(value); return this; },
        deleteProperty(key) { delete props[key]; return this; },
        getProperties() { return Object.assign({}, props); }
      };
    }
  };

  function cachePut(key, value, ttl) {
    cacheStore.set(String(key), {
      value: String(value),
      expires: Date.now() + Math.max(1, Number(ttl) || 1) * 1000
    });
  }

  const CacheService = {
    getScriptCache() {
      return {
        get(key) {
          const item = cacheStore.get(String(key));
          if (!item) return null;
          if (item.expires <= Date.now()) {
            cacheStore.delete(String(key));
            return null;
          }
          return item.value;
        },
        put(key, value, ttl) { cachePut(key, value, ttl); },
        remove(key) { cacheStore.delete(String(key)); },
        removeAll(keys) { keys.forEach((k) => cacheStore.delete(String(k))); }
      };
    }
  };

  const lock = {
    waitLock() { return true; },
    tryLock() { return true; },
    releaseLock() {}
  };

  const LockService = {
    getScriptLock() { return lock; }
  };

  const Utilities = {
    getUuid() {
      if (crypto.randomUUID) return crypto.randomUUID();
      return [1, 2, 3, 4].map(() => Math.random().toString(16).slice(2)).join('');
    },
    sleep(ms) {
      const until = Date.now() + Number(ms || 0);
      while (Date.now() < until) {}
    }
  };

  const user = { getEmail: () => 'owner@example.com' };
  const Session = {
    getActiveUser() { return user; },
    getEffectiveUser() { return user; }
  };

  const Logger = {
    log(value) {
      const message = String(value);
      logs.push(message);
      return message;
    }
  };

  return {
    spreadsheets,
    props,
    logs,
    globals: {
      SpreadsheetApp,
      PropertiesService,
      CacheService,
      LockService,
      Utilities,
      Session,
      Logger
    }
  };
}

module.exports = { createGasMock };
