/**
 * validators_auth.gs | Phase 3
 * Validasi sisi-server untuk input autentikasi.
 */

function validateEmailFormat_(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

const COMMON_PASSWORDS_ = ['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwertyui', 'qwerty123',
  'iloveyou', 'admin123', 'abc12345', '11111111', '00000000', 'kataSandi', 'katasandi', 'rahasia123', 'indonesia', 'sayangku'];

/** Kembalikan array pesan galat (kosong = lolos). user: {email, display_name} untuk mencegah sandi yang mudah ditebak. */
function validatePasswordPolicy_(password, user) {
  const errs = [];
  const min = getConfigValue_('auth_min_password_length');
  if (typeof password !== 'string') return ['Kata sandi harus berupa teks.'];
  if (password.length < min) errs.push('Kata sandi minimal ' + min + ' karakter.');
  if (password.length > 128) errs.push('Kata sandi maksimal 128 karakter.');
  if (/^(.)\1*$/.test(password)) errs.push('Kata sandi tidak boleh berupa satu karakter yang diulang.');
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS_.some(function (c) { return c.toLowerCase() === lower; })) errs.push('Kata sandi terlalu umum.');
  if (user) {
    const local = String(user.email || '').toLowerCase().split('@')[0];
    const name = String(user.display_name || '').toLowerCase();
    if (local.length >= 4 && lower.indexOf(local) >= 0) errs.push('Kata sandi tidak boleh memuat bagian dari email.');
    if (name.length >= 3 && lower.indexOf(name) >= 0) errs.push('Kata sandi tidak boleh memuat nama Anda.');
  }
  return errs;
}

/** Kode setup: huruf besar tanpa 0/O/1/I; tanda hubung dan spasi diabaikan. */
function normalizeSetupCode_(s) {
  return String(s || '').toUpperCase().replace(/[\s-]/g, '');
}
