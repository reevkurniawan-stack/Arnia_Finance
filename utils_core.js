/**
 * utils_core.gs | Phase 3
 * Utilitas inti. Kriptografi ditulis murni JavaScript (tanpa panggilan layanan Apps Script) agar:
 *  (1) cepat untuk ribuan iterasi PBKDF2, dan (2) dapat diverifikasi terhadap crypto Node di tes lokal.
 * Tidak menggunakan eval(), optional chaining, atau nullish coalescing.
 */

function nowDate_() { return new Date(); } // dapat diganti di tes

class AppError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details || null;
  }
}
function fail_(code, message, details) { throw new AppError(code, message, details); }

// ------------------------------------------------------------------ ID
function padLeft_(n, width) { let s = String(n); while (s.length < width) s = '0' + s; return s; }

function formatId_(gen, n, now) {
  return gen.prefix + '-' + (gen.scope === 'YEAR' ? now.getFullYear() + '-' : '') + padLeft_(n, gen.width);
}

/** Daftar `count` ID berikutnya = nomor tertinggi yang ada + 1, dst. Dipanggil hanya di dalam lock. */
function computeNextIds_(gen, existingIds, count, now) {
  const head = gen.prefix + '-' + (gen.scope === 'YEAR' ? now.getFullYear() + '-' : '');
  let max = 0;
  existingIds.forEach(function (id) {
    if (typeof id === 'string' && id.indexOf(head) === 0) {
      const tail = id.slice(head.length);
      if (/^\d+$/.test(tail)) max = Math.max(max, Number(tail));
    }
  });
  const out = [];
  for (let i = 1; i <= count; i++) out.push(formatId_(gen, max + i, now));
  return out;
}
function computeNextId_(gen, existingIds, now) { return computeNextIds_(gen, existingIds, 1, now)[0]; }

function isoDate_(d) { return d.getFullYear() + '-' + padLeft_(d.getMonth() + 1, 2) + '-' + padLeft_(d.getDate(), 2); }

// ------------------------------------------------------------ byte helpers
function utf8Bytes_(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}
function bytesToHex_(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return s;
}
function hexToBytes_(hex) {
  const out = [];
  for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  return out;
}
function constantTimeEquals_(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

// ------------------------------------------------------------------ SHA-256
const SHA256_K_ = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];
const SHA256_INIT_ = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

function sha256Compress_(H, W) {
  const w = new Array(64);
  for (let i = 0; i < 16; i++) w[i] = W[i] | 0;
  for (let i = 16; i < 64; i++) {
    const w15 = w[i - 15], w2 = w[i - 2];
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }
  let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + S1 + ch + SHA256_K_[i] + w[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
  H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
}

function wordsAt_(buf, offset) {
  const W = new Array(16);
  for (let i = 0; i < 16; i++) {
    const j = offset + i * 4;
    W[i] = (buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3];
  }
  return W;
}

/** Lanjutkan hash dari state H (setelah `prefixLen` byte, kelipatan 64) dengan `bytes`; kembalikan 32 byte. */
function sha256Continue_(Hstate, bytes, prefixLen) {
  const H = Hstate.slice();
  const len = bytes.length;
  const padded = ((len + 9 + 63) >> 6) << 6;
  const buf = new Array(padded);
  for (let i = 0; i < padded; i++) buf[i] = i < len ? bytes[i] : 0;
  buf[len] = 0x80;
  const bits = (prefixLen + len) * 8;
  const hi = Math.floor(bits / 4294967296), lo = bits >>> 0;
  buf[padded - 8] = (hi >>> 24) & 255; buf[padded - 7] = (hi >>> 16) & 255; buf[padded - 6] = (hi >>> 8) & 255; buf[padded - 5] = hi & 255;
  buf[padded - 4] = (lo >>> 24) & 255; buf[padded - 3] = (lo >>> 16) & 255; buf[padded - 2] = (lo >>> 8) & 255; buf[padded - 1] = lo & 255;
  for (let off = 0; off < padded; off += 64) sha256Compress_(H, wordsAt_(buf, off));
  const out = new Array(32);
  for (let i = 0; i < 8; i++) { out[i * 4] = (H[i] >>> 24) & 255; out[i * 4 + 1] = (H[i] >>> 16) & 255; out[i * 4 + 2] = (H[i] >>> 8) & 255; out[i * 4 + 3] = H[i] & 255; }
  return out;
}
function sha256Bytes_(bytes) { return sha256Continue_(SHA256_INIT_, bytes, 0); }
function sha256Hex_(str) { return bytesToHex_(sha256Bytes_(utf8Bytes_(String(str)))); }

function hmacMid_(keyBytes) {
  let key = keyBytes.length > 64 ? sha256Bytes_(keyBytes) : keyBytes.slice();
  while (key.length < 64) key.push(0);
  const ipad = key.map(function (b) { return b ^ 0x36; });
  const opad = key.map(function (b) { return b ^ 0x5c; });
  const inner = SHA256_INIT_.slice(); sha256Compress_(inner, wordsAt_(ipad, 0));
  const outer = SHA256_INIT_.slice(); sha256Compress_(outer, wordsAt_(opad, 0));
  return { inner: inner, outer: outer };
}
function hmacFromMid_(mid, msg) {
  return sha256Continue_(mid.outer, sha256Continue_(mid.inner, msg, 64), 64);
}
function hmacSha256_(keyBytes, msgBytes) { return hmacFromMid_(hmacMid_(keyBytes), msgBytes); }

function pbkdf2Sha256_(passBytes, saltBytes, iterations, dkLen) {
  const mid = hmacMid_(passBytes);
  const blocks = Math.ceil(dkLen / 32);
  const out = [];
  for (let i = 1; i <= blocks; i++) {
    let u = hmacFromMid_(mid, saltBytes.concat([(i >>> 24) & 255, (i >>> 16) & 255, (i >>> 8) & 255, i & 255]));
    const t = u.slice();
    for (let it = 1; it < iterations; it++) {
      u = hmacFromMid_(mid, u);
      for (let k = 0; k < 32; k++) t[k] ^= u[k];
    }
    for (let k = 0; k < 32; k++) out.push(t[k]);
  }
  return out.slice(0, dkLen);
}

// --------------------------------------------------------------- acak & hash
/** Byte acak dari beberapa UUID v4 (acak) yang diratakan lewat SHA-256. */
function randomBytes_(n) {
  const out = [];
  let counter = 0;
  while (out.length < n) {
    const seed = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + ':' + (counter++);
    const h = sha256Bytes_(utf8Bytes_(seed));
    for (let i = 0; i < h.length && out.length < n; i++) out.push(h[i]);
  }
  return out;
}

function hashPassword_(password, iterations) {
  const salt = randomBytes_(16);
  const dk = pbkdf2Sha256_(utf8Bytes_(password), salt, iterations, 32);
  return ['pbkdf2', 'sha256', iterations, bytesToHex_(salt), bytesToHex_(dk)].join('$');
}
function verifyPassword_(password, stored) {
  const p = String(stored).split('$');
  if (p.length !== 5 || p[0] !== 'pbkdf2' || p[1] !== 'sha256') return false;
  const iter = Number(p[2]);
  if (!(iter >= 1000 && iter <= 2000000)) return false;
  const dk = pbkdf2Sha256_(utf8Bytes_(password), hexToBytes_(p[3]), iter, 32);
  return constantTimeEquals_(bytesToHex_(dk), p[4]);
}
/** Pekerjaan hash tiruan agar waktu respons login tidak membedakan akun ada / tidak ada. */
function dummyVerify_(password, iterations) {
  pbkdf2Sha256_(utf8Bytes_(password), utf8Bytes_('krt-dummy-salt-0001'), iterations, 32);
}

// ----------------------------------------------------------------- teks & data
/** Awali apostrof bila teks berawalan karakter rumus (= + - @ tab CR). Idempoten. */
function sanitizeText_(v) {
  if (typeof v !== 'string') return v;
  return /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
}

function normalizeDescription_(s) {
  return String(s === null || s === undefined ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Hash deteksi duplikat (Phase 4 memakai). Tanggal harus string YYYY-MM-DD. */
function dedupeHash_(dateStr, type, accountId, amount, description) {
  return sha256Hex_(['TRX', dateStr, type, accountId, String(amount), normalizeDescription_(description)].join('|'));
}

function valuesEqual_(a, b) {
  if (isEmptyValue_(a) && isEmptyValue_(b)) return true;
  if (isDateObject_(a) && isDateObject_(b)) return a.getTime() === b.getTime();
  return a === b;
}
function truthy_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
