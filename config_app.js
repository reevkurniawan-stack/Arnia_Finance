/**
 * config_app.gs | Phase 3
 * Konstanta aplikasi. Tidak ada rahasia di sini.
 *
 * ATURAN KEAMANAN APPS SCRIPT: fungsi global TANPA akhiran "_" dapat dipanggil dari browser
 * (google.script.run) oleh siapa pun yang bisa membuka Web App, dan berjalan sebagai pemilik.
 * Karena itu semua fungsi pembantu berakhiran "_". Fungsi publik hanya:
 *   doGet, apiCall                                  (pintu masuk Web App)
 *   setupDatabase, verifySchema,
 *   adminIssueSetupCodes, adminIssueResetCodes,
 *   benchmarkPasswordHash, selfTestLive             (khusus pemilik: dijaga assertOwnerCaller_())
 */

// Matriks izin (usulan; dapat diubah). Izin = string; role -> daftar izin.
const ROLE_PERMISSIONS = {
  OWNER: ['data.read', 'tx.write', 'plan.write', 'master.write', 'audit.read', 'ai.use', 'user.manage', 'config.write', 'backup.run'],
  MEMBER: ['data.read', 'tx.write', 'plan.write', 'ai.use'],
  VIEWER: ['data.read']
};

const CACHE_PREFIX = { SESSION: 'sess:', FAIL: 'fail:', CTX: 'ctx:' };
const CACHE_MAX_TTL_SECONDS = 21600; // batas CacheService (6 jam)

// Nilai bawaan CONFIG. Dipakai bila kunci belum ada di sheet; setupDatabase() menambahkan kunci yang hilang
// (tidak pernah menimpa nilai yang sudah diubah pengguna).
const CONFIG_DEFAULTS = {
  auth_pbkdf2_iterations: { value: 50000, type: 'NUMBER', desc: 'Iterasi PBKDF2-SHA256 untuk hash kata sandi (jalankan benchmarkPasswordHash untuk menyetel)' },
  auth_min_password_length: { value: 8, type: 'NUMBER', desc: 'Panjang minimum kata sandi' },
  auth_max_failed_attempts: { value: 5, type: 'NUMBER', desc: 'Batas percobaan login gagal per akun sebelum dikunci sementara' },
  auth_lockout_seconds: { value: 900, type: 'NUMBER', desc: 'Lama kunci sementara (detik)' },
  auth_session_ttl_seconds: { value: 21600, type: 'NUMBER', desc: 'Masa berlaku sesi (detik; maksimum 21600)' },
  auth_setup_code_ttl_hours: { value: 24, type: 'NUMBER', desc: 'Masa berlaku kode setup/reset kata sandi (jam)' },
  auth_user_context_cache_seconds: { value: 60, type: 'NUMBER', desc: 'Cache data pengguna per permintaan (detik); perubahan role/aktif berlaku maksimal setelah ini' },
  write_lock_timeout_ms: { value: 30000, type: 'NUMBER', desc: 'Batas tunggu LockService untuk operasi tulis (ms)' },
  sanitize_formula_prefix: { value: true, type: 'BOOL', desc: 'Awali teks berawalan = + - @ dengan apostrof saat menulis ke Sheets agar tidak dieksekusi sebagai rumus (JANGAN dimatikan)' }
};