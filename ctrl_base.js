/**
 * ctrl_base.gs | Phase 3
 * Satu-satunya pintu data dari browser: apiCall(endpoint, token, payload).
 *  - Registri endpoint (daftar putih). Endpoint tidak dikenal ditolak.
 *  - Autentikasi (token sesi) dan otorisasi (izin per role) dilakukan sebelum handler berjalan.
 *  - Respons selalu {ok, data | error, requestId}; galat internal tidak membocorkan detail ke klien.
 * Handler mendapat (payload, reqCtx, token); reqCtx = {requestId, userId, origin, auth}.
 */

function getEndpoints_() {
  return {
    'system.ping': { auth: false, handler: function () { return { status: 'ok' }; } },
    'auth.login': { auth: false, handler: function (p, rc) { return authLogin_(p, rc); } },
    'auth.logout': { allowMustChange: true, handler: function (p, rc, token) { return authLogout_(token, rc.auth, rc); } },
    'auth.changePassword': { allowMustChange: true, handler: function (p, rc, token) { return authChangePassword_(rc.auth, p, token, rc); } },
    'system.me': { allowMustChange: true, handler: function (p, rc) { return authMe_(rc.auth); } }
  };
}

function newRequestId_() { return 'req-' + bytesToHex_(randomBytes_(6)); }

function errorResponse_(e, requestId, endpoint) {
  if (e instanceof AppError) {
    const err = { code: e.code, message: e.message };
    if (e.code === 'VALIDATION' && e.details) err.details = e.details;
    return { ok: false, error: err, requestId: requestId };
  }
  Logger.log('INTERNAL [' + requestId + '] ' + endpoint + ': ' + (e && e.stack ? e.stack : e));
  return { ok: false, error: { code: 'INTERNAL', message: 'Terjadi kesalahan internal. Sebutkan kode ini: ' + requestId }, requestId: requestId };
}

/** PUBLIK (dipanggil browser). Jangan menambah logika di sini; tambahkan endpoint di getEndpoints_(). */
function apiCall(endpoint, token, payload) {
  const requestId = newRequestId_();
  const name = typeof endpoint === 'string' ? endpoint : '';
  try {
    resetRuntimeCaches_(); // tiap eksekusi mulai bersih
    const defs = getEndpoints_();
    if (!Object.prototype.hasOwnProperty.call(defs, name)) fail_('NOT_FOUND', 'Endpoint tidak dikenal.');
    const def = defs[name];

    let data = payload;
    if (data === undefined || data === null) data = {};
    if (typeof data !== 'object' || Array.isArray(data)) fail_('VALIDATION', 'Payload harus berupa objek.');
    if (JSON.stringify(data).length > 20000) fail_('VALIDATION', 'Payload terlalu besar.');

    let auth = null;
    if (def.auth !== false) {
      auth = authenticate_(token);
      if (auth.mustChange && !def.allowMustChange) fail_('PASSWORD_CHANGE_REQUIRED', 'Anda harus mengganti kata sandi terlebih dahulu.');
      if (def.permission && !hasPermission_(auth.role, def.permission)) fail_('FORBIDDEN', 'Anda tidak memiliki izin untuk tindakan ini.');
    }
    const reqCtx = { requestId: requestId, userId: auth ? auth.userId : SYSTEM_ACTOR, origin: 'UI', auth: auth };
    return { ok: true, data: def.handler(data, reqCtx, token), requestId: requestId };
  } catch (e) {
    return errorResponse_(e, requestId, name);
  }
}
