/**
 * svc_config.gs | Phase 3
 * Membaca CONFIG (bertipe). Bila kunci belum ada di sheet, memakai CONFIG_DEFAULTS.
 * Placeholder ([PERLU ...]) dan sel kosong dianggap belum diisi.
 */

function loadConfigMap_() {
  if (_configCache_) return _configCache_;
  const m = {};
  readAllRows_('CONFIG').forEach(function (r) { m[r.config_key] = r; });
  _configCache_ = m;
  return m;
}

function parseConfigValue_(type, raw) {
  const s = String(raw);
  switch (type) {
    case 'NUMBER': {
      const n = Number(s);
      if (!isFinite(n)) fail_('CONFIG_INVALID', 'Nilai konfigurasi bukan angka: ' + s);
      return n;
    }
    case 'BOOL': return s.toUpperCase() === 'TRUE';
    case 'JSON':
      try { return JSON.parse(s); } catch (e) { fail_('CONFIG_INVALID', 'Nilai konfigurasi bukan JSON valid'); }
      break;
    default: return s;
  }
}

function getConfigValue_(key) {
  let row = null;
  try { row = loadConfigMap_()[key] || null; }
  catch (e) { if (!(e instanceof AppError) || e.code !== 'DB_NOT_READY') throw e; }
  if (row && !isEmptyValue_(row.config_value) && !isPlaceholder_(row.config_value)) {
    return parseConfigValue_(row.value_type, row.config_value);
  }
  if (Object.prototype.hasOwnProperty.call(CONFIG_DEFAULTS, key)) return CONFIG_DEFAULTS[key].value;
  return fail_('CONFIG_MISSING', 'Konfigurasi tidak ditemukan: ' + key);
}
