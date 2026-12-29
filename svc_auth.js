/**
 * svc_auth.gs | Phase 3
 * Autentikasi tingkat aplikasi (Opsi 1): Web App berjalan sebagai pemilik, jadi identitas ditentukan
 * oleh email + kata sandi yang divalidasi di server.
 *
 *  - Kata sandi disimpan sebagai PBKDF2-SHA256 + salt (CREDENTIALS). Tidak pernah teks asli, tidak masuk audit.
 *  - Sesi: token acak 96 heks; yang disimpan di cache hanya HASH token. Masa berlaku <= 6 jam (batas CacheService).
 *  - Pembatasan percobaan gagal per akun dan global; kunci sementara.
 *  - Pesan galat login selalu generik; ada pekerjaan hash tiruan agar waktu respons tidak membocorkan keberadaan akun.
 *  - token_epoch: ganti sandi / reset menaikkan epoch sehingga semua sesi lama batal.
 *  - Kode setup/reset (sekali pakai, berbatas waktu) memaksa ganti kata sandi pada login pertama.
 */

function getCache_() { return CacheService.getScriptCache(); }
function normalizeEmail_(e) { return String(e === null || e === undefined ? '' : e).trim().toLowerCase(); }
function hasPermission_(role, perm) { return !!ROLE_PERMISSIONS[role] && ROLE_PERMISSIONS[role].indexOf(perm) >= 0; }

function newToken_() { return bytesToHex_(randomBytes_(48)); } // 96 heks
function tokenKey_(token) { return CACHE_PREFIX.SESSION + sha256Hex_(token); }
function failKey_(email) { return CACHE_PREFIX.FAIL + sha256Hex_('u:' + email).slice(0, 32); }
function cacheTtl_(seconds) { return Math.max(1, Math.min(Math.floor(seconds), CACHE_MAX_TTL_SECONDS)); }

function getFailCount_(key) { const v = getCache_().get(key); return v ? Number(v) || 0 : 0; }
function bumpFail_(key, ttl) { getCache_().put(key, String(getFailCount_(key) + 1), cacheTtl_(ttl)); }

function findUserByEmail_(email) {
  const rows = readAllRows_('USERS');
  for (let i = 0; i < rows.length; i++) if (normalizeEmail_(rows[i].email) === email) return rows[i];
  return null;
}

// ------------------------------------------------------------- konteks pengguna
function loadUserContext_(uid) {
  const user = findRowById_('USERS', uid);
  const cred = findRowById_('CREDENTIALS', uid);
  if (!user || !cred) return null;
  return {
    user_id: user.user_id, email: user.email, display_name: user.display_name, role: user.role,
    is_active: truthy_(user.is_active), epoch: Number(cred.token_epoch) || 1, must_change: truthy_(cred.must_change)
  };
}
function getUserContext_(uid) {
  const cache = getCache_();
  const key = CACHE_PREFIX.CTX + uid;
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const c = loadUserContext_(uid);
  if (c) cache.put(key, JSON.stringify(c), cacheTtl_(getConfigValue_('auth_user_context_cache_seconds')));
  return c;
}
function bustUserContext_(uid) { getCache_().remove(CACHE_PREFIX.CTX + uid); }

// ------------------------------------------------------------------ sesi
function createSession_(uid, epoch) {
  const token = newToken_();
  const ttl = cacheTtl_(getConfigValue_('auth_session_ttl_seconds'));
  const exp = new Date(nowDate_().getTime() + ttl * 1000);
  getCache_().put(tokenKey_(token), JSON.stringify({ uid: uid, epoch: epoch, exp: exp.getTime() }), ttl);
  return { token: token, expiresAt: exp };
}

/** Validasi token sesi. Mengembalikan {userId, email, displayName, role, mustChange} atau melempar UNAUTHENTICATED. */
function authenticate_(token) {
  const denied = function () { return new AppError('UNAUTHENTICATED', 'Sesi berakhir atau tidak valid. Silakan masuk lagi.'); };
  if (typeof token !== 'string' || !/^[0-9a-f]{96}$/.test(token)) throw denied();
  const cache = getCache_();
  const key = tokenKey_(token);
  const raw = cache.get(key);
  if (!raw) throw denied();
  let rec;
  try { rec = JSON.parse(raw); } catch (e) { cache.remove(key); throw denied(); }
  if (!(rec.exp > nowDate_().getTime())) { cache.remove(key); throw denied(); }
  const ctx = getUserContext_(rec.uid);
  if (!ctx || !ctx.is_active || ctx.epoch !== rec.epoch || !ROLE_PERMISSIONS[ctx.role]) { cache.remove(key); throw denied(); }
  return { userId: ctx.user_id, email: ctx.email, displayName: ctx.display_name, role: ctx.role, mustChange: ctx.must_change };
}

function recordAuthEvent_(action, actorId, recordId, note, reqCtx) {
  withWriteLock_(function () {
    queueAudit_({ userId: actorId, requestId: reqCtx && reqCtx.requestId, origin: 'UI' }, action, 'AUTH', recordId, '', '', note);
  });
}

// ------------------------------------------------------------------ login
function authLogin_(payload, reqCtx) {
  const generic = function () { return new AppError('INVALID_CREDENTIALS', 'Email atau kata sandi salah.'); };
  const email = normalizeEmail_(payload.email);
  const pw = typeof payload.password === 'string' ? payload.password : '';
  if (!email || email.length > 254 || !pw || pw.length > 128) throw generic();

  const maxFail = getConfigValue_('auth_max_failed_attempts');
  const lockSec = getConfigValue_('auth_lockout_seconds');
  const iterations = getConfigValue_('auth_pbkdf2_iterations');
  const ukey = failKey_(email);
  const gkey = CACHE_PREFIX.FAIL + 'global';
  if (getFailCount_(ukey) >= maxFail || getFailCount_(gkey) >= maxFail * 10) {
    throw new AppError('LOCKED', 'Terlalu banyak percobaan gagal. Coba lagi beberapa menit lagi.');
  }

  const user = findUserByEmail_(email);
  const cred = user ? findRowById_('CREDENTIALS', user.user_id) : null;
  const eligible = !!(user && cred && truthy_(user.is_active) && ROLE_PERMISSIONS[user.role]);
  let ok = false, viaCode = false, hashed = false;

  if (eligible) {
    if (!isEmptyValue_(cred.password_hash)) { hashed = true; ok = verifyPassword_(pw, cred.password_hash); }
    if (!ok && !isEmptyValue_(cred.setup_code_hash) && isDateObject_(cred.setup_code_expires_at) &&
        cred.setup_code_expires_at.getTime() > nowDate_().getTime()) {
      hashed = true;
      if (verifyPassword_(normalizeSetupCode_(pw), cred.setup_code_hash)) { ok = true; viaCode = true; }
    }
  }
  if (!hashed) dummyVerify_(pw, iterations);

  if (!ok) {
    bumpFail_(ukey, lockSec);
    bumpFail_(gkey, lockSec);
    try {
      recordAuthEvent_('LOGIN_FAILED', user ? user.user_id : SYSTEM_ACTOR, user ? user.user_id : 'unknown-user',
        user ? 'login gagal' : 'login gagal; email_hash=' + sha256Hex_('u:' + email).slice(0, 12), reqCtx);
    } catch (e) { Logger.log('Audit LOGIN_FAILED gagal: ' + e.message); }
    throw generic();
  }

  getCache_().remove(ukey);
  const epoch = Number(cred.token_epoch) || 1;
  const mustChange = truthy_(cred.must_change) || viaCode;
  const sess = createSession_(user.user_id, epoch);
  recordAuthEvent_('LOGIN', user.user_id, user.user_id, viaCode ? 'login dengan kode setup' : 'login berhasil', reqCtx);
  return {
    token: sess.token, expires_at: sess.expiresAt.toISOString(), must_change: mustChange,
    user: { user_id: user.user_id, display_name: user.display_name, role: user.role }
  };
}

function authLogout_(token, auth, reqCtx) {
  getCache_().remove(tokenKey_(token));
  recordAuthEvent_('LOGOUT', auth.userId, auth.userId, 'logout', reqCtx);
  return { logged_out: true };
}

// ---------------------------------------------------------------- ganti sandi
function authChangePassword_(auth, payload, token, reqCtx) {
  const current = typeof payload.current_password === 'string' ? payload.current_password : '';
  const next = typeof payload.new_password === 'string' ? payload.new_password : '';
  const maxFail = getConfigValue_('auth_max_failed_attempts');
  const lockSec = getConfigValue_('auth_lockout_seconds');
  const ukey = failKey_(normalizeEmail_(auth.email));
  if (getFailCount_(ukey) >= maxFail) throw new AppError('LOCKED', 'Terlalu banyak percobaan gagal. Coba lagi beberapa menit lagi.');

  const policy = validatePasswordPolicy_(next, { email: auth.email, display_name: auth.displayName });
  if (policy.length) fail_('VALIDATION', 'Kata sandi baru belum memenuhi syarat.', policy);
  if (next === current) fail_('VALIDATION', 'Kata sandi baru harus berbeda dari yang lama.');

  const result = withWriteLock_(function () {
    const cred = findRowById_('CREDENTIALS', auth.userId);
    if (!cred) fail_('NOT_FOUND', 'Kredensial tidak ditemukan.');
    let ok = false;
    if (!isEmptyValue_(cred.password_hash)) ok = verifyPassword_(current, cred.password_hash);
    if (!ok && !isEmptyValue_(cred.setup_code_hash) && isDateObject_(cred.setup_code_expires_at) &&
        cred.setup_code_expires_at.getTime() > nowDate_().getTime()) {
      ok = verifyPassword_(normalizeSetupCode_(current), cred.setup_code_hash);
    }
    if (!ok) { bumpFail_(ukey, lockSec); fail_('INVALID_CREDENTIALS', 'Kata sandi saat ini salah.'); }

    const epoch = (Number(cred.token_epoch) || 1) + 1;
    const ctx = { userId: auth.userId, requestId: reqCtx && reqCtx.requestId, origin: 'UI' };
    repoUpdate_('CREDENTIALS', auth.userId, {
      password_hash: hashPassword_(next, getConfigValue_('auth_pbkdf2_iterations')),
      must_change: false, token_epoch: epoch, setup_code_hash: '', setup_code_expires_at: '', password_updated_at: nowDate_()
    }, ctx);
    queueAudit_(ctx, 'PASSWORD_CHANGE', 'AUTH', auth.userId, '', '', 'kata sandi diganti; semua sesi lama dibatalkan');
    return epoch;
  });

  getCache_().remove(ukey);
  getCache_().remove(tokenKey_(token));
  bustUserContext_(auth.userId);
  const sess = createSession_(auth.userId, result);
  return { token: sess.token, expires_at: sess.expiresAt.toISOString(), must_change: false };
}

function authMe_(auth) {
  return {
    user_id: auth.userId, display_name: auth.displayName, role: auth.role, must_change: auth.mustChange,
    permissions: ROLE_PERMISSIONS[auth.role].slice()
  };
}

// ------------------------------------------------------------- kode setup/reset
const SETUP_CODE_ALPHABET_ = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 karakter, tanpa 0/O/1/I

function generateSetupCode_() {
  const b = randomBytes_(12);
  let s = '';
  for (let i = 0; i < 12; i++) s += SETUP_CODE_ALPHABET_.charAt(b[i] % 32); // 256 habis dibagi 32: tanpa bias
  return s;
}
function formatSetupCode_(c) { return c.slice(0, 4) + '-' + c.slice(4, 8) + '-' + c.slice(8, 12); }

/**
 * Terbitkan kode setup untuk pengguna aktif. resetAll=false: hanya yang belum punya kata sandi.
 * Mengembalikan [{user_id, email, code, expires_at}]. Kode hanya ada di nilai kembalian (jangan dikirim ke klien).
 */
function issueSetupCodes_(resetAll) {
  const out = [];
  withWriteLock_(function () {
    const ctx = { userId: SYSTEM_ACTOR, requestId: 'admin-' + nowDate_().getTime(), origin: 'SETUP' };
    const hours = getConfigValue_('auth_setup_code_ttl_hours');
    const iterations = getConfigValue_('auth_pbkdf2_iterations');
    readAllRows_('USERS').forEach(function (u) {
      if (!truthy_(u.is_active) || !ROLE_PERMISSIONS[u.role]) return;
      const cred = findRowById_('CREDENTIALS', u.user_id);
      if (cred && !isEmptyValue_(cred.password_hash) && !resetAll) return;
      const code = generateSetupCode_();
      const expires = new Date(nowDate_().getTime() + hours * 3600 * 1000);
      const fields = { setup_code_hash: hashPassword_(code, iterations), setup_code_expires_at: expires, must_change: true };
      if (cred) {
        fields.token_epoch = (Number(cred.token_epoch) || 1) + 1;
        repoUpdate_('CREDENTIALS', u.user_id, fields, ctx);
      } else {
        repoInsert_('CREDENTIALS', Object.assign({ user_id: u.user_id, password_hash: '', token_epoch: 1 }, fields), ctx);
      }
      queueAudit_(ctx, 'ISSUE_SETUP_CODE', 'AUTH', u.user_id, '', '', 'kode setup diterbitkan (berlaku ' + hours + ' jam)');
      out.push({ user_id: u.user_id, email: u.email, code: formatSetupCode_(code), expires_at: expires.toISOString() });
      bustUserContext_(u.user_id);
    });
  });
  return out;
}
