/**
 * config_schema.gs | Phase 3 | Skema database v1.2.0 (v1.1.0 + sheet CREDENTIALS, enum audit auth, idGen)
 *
 * SATU-SATUNYA sumber definisi skema Google Sheets (18 sheet).
 * Dipakai oleh setup_database.gs sekarang, dan oleh validators/repositories di Phase 3+.
 *
 * Aturan lintas-file Apps Script: urutan muat file tidak dijamin, jadi file ini tidak
 * merujuk konstanta file lain di level atas. Rujukan lintas-file hanya di dalam fungsi.
 *
 * Notasi tipe: STR, INT (Rupiah bulat), NUM, DATE, DATETIME, BOOL, ENUM, JSON
 * Opsi kolom : req, pk, ref ('SHEET.kolom'), actor (FK ke USERS, boleh 'SYSTEM'),
 *              enum (nama di ENUMS), gt / min / max (batas angka), note,
 *              secret (nilai rahasia: disamarkan di audit), noSanitize (lewati sanitasi awalan rumus)
 * Opsi sheet: idGen { prefix, width, scope: 'YEAR' opsional } untuk pembuatan ID otomatis
 */

const DB_VERSION = '1.2.0';
const DEFAULT_TIMEZONE = 'Asia/Jakarta';
const PLACEHOLDER_PREFIX = '[PERLU';
const SYSTEM_ACTOR = 'SYSTEM';

const ENUMS = {
  CONFIG_VALUE_TYPE: ['STRING', 'NUMBER', 'BOOL', 'JSON'],
  USER_ROLE: ['OWNER', 'MEMBER', 'VIEWER'],
  RELATIONSHIP: ['SPOUSE', 'PARENT', 'PARENT_IN_LAW', 'CHILD', 'OTHER'],
  ACCOUNT_TYPE: ['CASH', 'BANK', 'EWALLET', 'SAVINGS', 'INVESTMENT', 'OTHER'],
  CATEGORY_TYPE: ['INCOME', 'EXPENSE'],
  MASTER_STATUS: ['CONFIRMED', 'PROPOSED'],
  TRANSACTION_TYPE: ['INCOME', 'EXPENSE', 'TRANSFER'],
  PAYMENT_METHOD: ['CASH', 'TRANSFER', 'DEBIT', 'CREDIT', 'QRIS', 'EWALLET', 'AUTODEBIT', 'OTHER', 'UNKNOWN'],
  TRANSACTION_SOURCE: ['MANUAL', 'AI_ASSISTED', 'RECURRING', 'BILL_PAYMENT', 'LEGACY_IMPORT'],
  RECORD_STATUS: ['ACTIVE', 'VOID'],
  BUDGET_LINE_KIND: ['REGULAR', 'ONE_OFF'],
  BUDGET_SOURCE: ['MANUAL', 'COPIED_FROM_PREVIOUS', 'LEGACY_BUDGET'],
  FREQUENCY: ['WEEKLY', 'MONTHLY', 'YEARLY'],
  BILL_STATUS: ['ACTIVE', 'PAUSED', 'CLOSED'],
  GOAL_TYPE: ['EMERGENCY_FUND', 'SAVINGS', 'PURCHASE', 'EDUCATION', 'OTHER'],
  GOAL_TRACKING_MODE: ['ACCOUNT_BALANCE', 'CONTRIBUTIONS'],
  GOAL_STATUS: ['ACTIVE', 'ACHIEVED', 'CANCELLED'],
  ASSET_TYPE: ['VEHICLE', 'PROPERTY', 'APPLIANCE', 'ELECTRONICS', 'JEWELRY_GOLD', 'OTHER'],
  LIABILITY_TYPE: ['LOAN', 'CREDIT_CARD', 'PAYLATER', 'PERSONAL', 'OTHER'],
  LIABILITY_STATUS: ['ACTIVE', 'PAID_OFF'],
  SUMMARY_SCOPE: ['TOTAL', 'CATEGORY'],
  DATA_ORIGIN: ['LEDGER', 'LEGACY'],
  REALIZATION_STATUS: ['RECORDED', 'BLANK_UNKNOWN', 'BACKFILLED', 'PLAN_COPY'],
  MAPPING_STATUS: ['ORIGINAL', 'PROPOSED', 'UNMAPPED'],
  PROMOTION_STATUS: ['NOT_PROMOTED', 'CANDIDATE', 'PROMOTED'],
  AI_REQUEST_TYPE: ['CHAT', 'PARSE_TRANSACTION', 'INSIGHT'],
  AI_LOG_STATUS: ['OK', 'ERROR', 'BLOCKED', 'RATE_LIMITED'],
  AI_INTENT: ['CREATE_TRANSACTION', 'UPDATE_TRANSACTION'],
  VALIDATION_STATUS: ['VALID', 'INVALID', 'NEEDS_CLARIFICATION'],
  PROPOSAL_STATUS: ['PENDING', 'CONFIRMED', 'REJECTED', 'EXPIRED'],
  AUDIT_ACTION: ['CREATE', 'UPDATE', 'VOID', 'IMPORT', 'CONFIRM_AI', 'RESTORE', 'LOGIN', 'LOGIN_FAILED', 'LOGOUT', 'PASSWORD_CHANGE', 'ISSUE_SETUP_CODE'],
  AUDIT_ORIGIN: ['UI', 'AI', 'TRIGGER', 'MIGRATION', 'SETUP']
};

function col_(name, type, opts) {
  return Object.assign({ name: name, type: type, req: false }, opts || {});
}

// Kolom aktor: FK ke USERS, atau aktor sistem reservasi 'SYSTEM'
const ACTOR_REF = { ref: 'USERS.user_id', actor: true };

const SCHEMA = {
  // ---------------------------------------------------------------- SISTEM
  CONFIG: {
    group: 'SYSTEM',
    idPattern: '^[a-z][a-z0-9_]*$',
    description: 'Konfigurasi non-rahasia. Rahasia (API key, spreadsheet ID) hanya di Script Properties.',
    pk: ['config_key'],
    uniques: [],
    columns: [
      col_('config_key', 'STR', { req: true, pk: true }),
      col_('config_value', 'STR', { req: true, noSanitize: true }),
      col_('value_type', 'ENUM', { req: true, enum: 'CONFIG_VALUE_TYPE' }),
      col_('description', 'STR'),
      col_('updated_at', 'DATETIME', { req: true }),
      col_('updated_by', 'STR', { req: true, note: 'user_id atau SYSTEM' })
    ]
  },

  // ------------------------------------------------------------- KEAMANAN
  CREDENTIALS: {
    group: 'SECURITY',
    idPattern: '^USR-\\d{3,}$',
    description: 'Kredensial login aplikasi. Hanya hash; tidak pernah teks asli; nilai rahasia disamarkan di audit.',
    pk: ['user_id'],
    uniques: [],
    columns: [
      col_('user_id', 'STR', { req: true, pk: true, ref: 'USERS.user_id' }),
      col_('password_hash', 'STR', { secret: true, noSanitize: true, note: 'pbkdf2$sha256$iterasi$salt$hash; kosong = belum ada kata sandi' }),
      col_('must_change', 'BOOL', { req: true, note: 'TRUE = wajib ganti kata sandi saat login berikutnya' }),
      col_('token_epoch', 'INT', { req: true, min: 1, note: 'Dinaikkan untuk membatalkan semua sesi pengguna' }),
      col_('setup_code_hash', 'STR', { secret: true, noSanitize: true }),
      col_('setup_code_expires_at', 'DATETIME'),
      col_('password_updated_at', 'DATETIME'),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  // ---------------------------------------------------------------- MASTER
  USERS: {
    group: 'MASTER',
    idPattern: '^USR-\\d{3,}$',
    idGen: { prefix: 'USR', width: 3 },
    description: 'Pengguna sistem (pemegang akses aplikasi).',
    pk: ['user_id'],
    uniques: [['email']],
    columns: [
      col_('user_id', 'STR', { req: true, pk: true }),
      col_('email', 'STR', { req: true }),
      col_('display_name', 'STR', { req: true }),
      col_('role', 'ENUM', { req: true, enum: 'USER_ROLE' }),
      col_('is_active', 'BOOL', { req: true, note: 'FALSE = tidak punya akses' }),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  BENEFICIARIES: {
    group: 'MASTER',
    idPattern: '^BEN-\\d{3,}$',
    idGen: { prefix: 'BEN', width: 3 },
    description: 'Penerima manfaat pengeluaran. Bukan pengguna sistem (kecuali linked_user_id terisi).',
    pk: ['beneficiary_id'],
    uniques: [],
    columns: [
      col_('beneficiary_id', 'STR', { req: true, pk: true }),
      col_('beneficiary_name', 'STR', { req: true }),
      col_('relationship', 'ENUM', { req: true, enum: 'RELATIONSHIP', note: 'Relatif terhadap pengguna utama' }),
      col_('linked_user_id', 'STR', { ref: 'USERS.user_id' }),
      col_('status', 'ENUM', { req: true, enum: 'MASTER_STATUS' }),
      col_('is_active', 'BOOL', { req: true }),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  ACCOUNTS: {
    group: 'MASTER',
    idPattern: '^ACC-\\d{3,}$',
    idGen: { prefix: 'ACC', width: 3 },
    description: 'Rekening / sumber dana. Saldo berjalan TIDAK disimpan; dihitung dari transaksi.',
    pk: ['account_id'],
    uniques: [['account_name']],
    columns: [
      col_('account_id', 'STR', { req: true, pk: true }),
      col_('account_name', 'STR', { req: true }),
      col_('account_type', 'ENUM', { req: true, enum: 'ACCOUNT_TYPE' }),
      col_('institution', 'STR'),
      col_('opening_balance', 'INT', { req: true, min: 0, note: 'Input sekali; perubahan diaudit' }),
      col_('opening_balance_date', 'DATE', { req: true }),
      col_('is_liquid', 'BOOL', { req: true }),
      col_('owner_user_id', 'STR', { ref: 'USERS.user_id', note: 'Kosong = milik bersama' }),
      col_('is_active', 'BOOL', { req: true }),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  CATEGORIES: {
    group: 'MASTER',
    idPattern: '^CAT-\\d{3,}$',
    idGen: { prefix: 'CAT', width: 3 },
    description: 'Kategori. Kategori turunan data legacy berstatus PROPOSED sampai dikonfirmasi.',
    pk: ['category_id'],
    uniques: [['category_name', 'category_type']],
    columns: [
      col_('category_id', 'STR', { req: true, pk: true }),
      col_('category_name', 'STR', { req: true }),
      col_('category_type', 'ENUM', { req: true, enum: 'CATEGORY_TYPE' }),
      col_('is_essential', 'BOOL', { note: 'Kosong = belum ditentukan (dipakai untuk dana darurat)' }),
      col_('legacy_label', 'STR', { note: 'Teks kategori asli di file legacy' }),
      col_('status', 'ENUM', { req: true, enum: 'MASTER_STATUS' }),
      col_('sort_order', 'INT', { min: 0 }),
      col_('is_active', 'BOOL', { req: true })
    ]
  },

  SUBCATEGORIES: {
    group: 'MASTER',
    idPattern: '^SUB-\\d{3,}$',
    idGen: { prefix: 'SUB', width: 3 },
    description: 'Subkategori, anak dari satu kategori.',
    pk: ['subcategory_id'],
    uniques: [['category_id', 'subcategory_name']],
    columns: [
      col_('subcategory_id', 'STR', { req: true, pk: true }),
      col_('category_id', 'STR', { req: true, ref: 'CATEGORIES.category_id' }),
      col_('subcategory_name', 'STR', { req: true }),
      col_('legacy_label', 'STR'),
      col_('status', 'ENUM', { req: true, enum: 'MASTER_STATUS' }),
      col_('is_active', 'BOOL', { req: true })
    ]
  },

  // ---------------------------------------------------------------- LEDGER
  TRANSACTIONS: {
    group: 'LEDGER',
    idPattern: '^TRX-\\d{4}-\\d{5,}$',
    idGen: { prefix: 'TRX', width: 5, scope: 'YEAR' },
    description: 'Sumber kebenaran utama. TRANSFER tidak dihitung sebagai pemasukan/pengeluaran.',
    pk: ['transaction_id'],
    uniques: [['idempotency_key']],
    columns: [
      col_('transaction_id', 'STR', { req: true, pk: true }),
      col_('transaction_date', 'DATE', { req: true }),
      col_('transaction_type', 'ENUM', { req: true, enum: 'TRANSACTION_TYPE' }),
      col_('account_id', 'STR', { req: true, ref: 'ACCOUNTS.account_id', note: 'EXPENSE/TRANSFER: sumber. INCOME: penerima.' }),
      col_('to_account_id', 'STR', { ref: 'ACCOUNTS.account_id', note: 'Wajib hanya untuk TRANSFER; harus berbeda dari account_id' }),
      col_('category_id', 'STR', { ref: 'CATEGORIES.category_id', note: 'Wajib untuk INCOME/EXPENSE; kosong untuk TRANSFER' }),
      col_('subcategory_id', 'STR', { ref: 'SUBCATEGORIES.subcategory_id' }),
      col_('amount', 'INT', { req: true, gt: 0, note: 'Selalu positif; arah ditentukan transaction_type' }),
      col_('description', 'STR', { req: true }),
      col_('beneficiary_id', 'STR', { ref: 'BENEFICIARIES.beneficiary_id', note: 'Kosong = seluruh rumah tangga' }),
      col_('payment_method', 'ENUM', { req: true, enum: 'PAYMENT_METHOD' }),
      col_('source', 'ENUM', { req: true, enum: 'TRANSACTION_SOURCE' }),
      col_('reference_id', 'STR', { note: 'Nomor struk / referensi eksternal' }),
      col_('is_recurring', 'BOOL', { req: true }),
      col_('recurring_id', 'STR', { ref: 'RECURRING_TRANSACTIONS.recurring_id' }),
      col_('bill_id', 'STR', { ref: 'BILLS.bill_id' }),
      col_('goal_id', 'STR', { ref: 'GOALS.goal_id' }),
      col_('liability_id', 'STR', { ref: 'LIABILITIES.liability_id' }),
      col_('legacy_line_id', 'STR', { ref: 'LEGACY_LINES.legacy_line_id' }),
      col_('dedupe_hash', 'STR', { req: true }),
      col_('idempotency_key', 'STR'),
      col_('status', 'ENUM', { req: true, enum: 'RECORD_STATUS' }),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true }),
      col_('created_by', 'STR', Object.assign({ req: true }, ACTOR_REF)),
      col_('updated_by', 'STR', Object.assign({ req: true }, ACTOR_REF))
    ]
  },

  // ------------------------------------------------------------- PERENCANAAN
  BUDGETS: {
    group: 'PLANNING',
    idPattern: '^BUD-\\d{3,}$',
    idGen: { prefix: 'BUD', width: 3 },
    description: 'Anggaran per periode. Realisasi TIDAK disimpan di sini.',
    pk: ['budget_id'],
    uniques: [['period', 'category_id', 'subcategory_id', 'line_label']],
    columns: [
      col_('budget_id', 'STR', { req: true, pk: true }),
      col_('period', 'STR', { req: true, note: 'Format YYYY-MM' }),
      col_('category_id', 'STR', { req: true, ref: 'CATEGORIES.category_id' }),
      col_('subcategory_id', 'STR', { ref: 'SUBCATEGORIES.subcategory_id' }),
      col_('beneficiary_id', 'STR', { ref: 'BENEFICIARIES.beneficiary_id' }),
      col_('line_label', 'STR', { note: 'Teks item asli, mis. Listrik Liman Mukti' }),
      col_('budget_amount', 'INT', { req: true, min: 0 }),
      col_('line_kind', 'ENUM', { req: true, enum: 'BUDGET_LINE_KIND' }),
      col_('basis_note', 'STR', { note: 'Dasar perhitungan, mis. 70.000 x 30 hari' }),
      col_('source', 'ENUM', { req: true, enum: 'BUDGET_SOURCE' }),
      col_('legacy_line_id', 'STR', { ref: 'LEGACY_LINES.legacy_line_id' }),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true }),
      col_('created_by', 'STR', Object.assign({ req: true }, ACTOR_REF)),
      col_('updated_by', 'STR', Object.assign({ req: true }, ACTOR_REF))
    ]
  },

  RECURRING_TRANSACTIONS: {
    group: 'PLANNING',
    idPattern: '^REC-\\d{3,}$',
    idGen: { prefix: 'REC', width: 3 },
    description: 'Template transaksi berulang. Pembuatan transaksi idempotent per (recurring_id, run_date).',
    pk: ['recurring_id'],
    uniques: [],
    columns: [
      col_('recurring_id', 'STR', { req: true, pk: true }),
      col_('transaction_type', 'ENUM', { req: true, enum: 'TRANSACTION_TYPE' }),
      col_('account_id', 'STR', { req: true, ref: 'ACCOUNTS.account_id' }),
      col_('to_account_id', 'STR', { ref: 'ACCOUNTS.account_id' }),
      col_('category_id', 'STR', { ref: 'CATEGORIES.category_id' }),
      col_('subcategory_id', 'STR', { ref: 'SUBCATEGORIES.subcategory_id' }),
      col_('amount', 'INT', { req: true, gt: 0 }),
      col_('description', 'STR', { req: true }),
      col_('beneficiary_id', 'STR', { ref: 'BENEFICIARIES.beneficiary_id' }),
      col_('frequency', 'ENUM', { req: true, enum: 'FREQUENCY' }),
      col_('day_of_month', 'INT', { min: 1, max: 31 }),
      col_('start_date', 'DATE', { req: true }),
      col_('end_date', 'DATE'),
      col_('next_run_date', 'DATE', { req: true }),
      col_('auto_post', 'BOOL', { req: true, note: 'FALSE = hanya pengingat' }),
      col_('is_active', 'BOOL', { req: true }),
      col_('last_run_at', 'DATETIME'),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  BILLS: {
    group: 'PLANNING',
    idPattern: '^BIL-\\d{3,}$',
    idGen: { prefix: 'BIL', width: 3 },
    description: 'Tagihan rutin. Status bayar per periode dihitung dari TRANSACTIONS.bill_id.',
    pk: ['bill_id'],
    uniques: [],
    columns: [
      col_('bill_id', 'STR', { req: true, pk: true }),
      col_('bill_name', 'STR', { req: true }),
      col_('category_id', 'STR', { req: true, ref: 'CATEGORIES.category_id' }),
      col_('subcategory_id', 'STR', { ref: 'SUBCATEGORIES.subcategory_id' }),
      col_('beneficiary_id', 'STR', { ref: 'BENEFICIARIES.beneficiary_id' }),
      col_('expected_amount', 'INT', { min: 0, note: 'Kosong untuk tagihan variabel' }),
      col_('due_day', 'INT', { req: true, min: 1, max: 31 }),
      col_('frequency', 'ENUM', { req: true, enum: 'FREQUENCY' }),
      col_('default_account_id', 'STR', { ref: 'ACCOUNTS.account_id' }),
      col_('reminder_days_before', 'INT', { min: 0 }),
      col_('recurring_id', 'STR', { ref: 'RECURRING_TRANSACTIONS.recurring_id' }),
      col_('status', 'ENUM', { req: true, enum: 'BILL_STATUS' }),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  GOALS: {
    group: 'PLANNING',
    idPattern: '^GOL-\\d{3,}$',
    idGen: { prefix: 'GOL', width: 3 },
    description: 'Target keuangan. Progres dihitung, tidak diketik manual.',
    pk: ['goal_id'],
    uniques: [],
    columns: [
      col_('goal_id', 'STR', { req: true, pk: true }),
      col_('goal_name', 'STR', { req: true }),
      col_('goal_type', 'ENUM', { req: true, enum: 'GOAL_TYPE' }),
      col_('target_amount', 'INT', { req: true, gt: 0 }),
      col_('target_date', 'DATE'),
      col_('tracking_mode', 'ENUM', { req: true, enum: 'GOAL_TRACKING_MODE' }),
      col_('linked_account_id', 'STR', { ref: 'ACCOUNTS.account_id', note: 'Wajib bila tracking_mode = ACCOUNT_BALANCE' }),
      col_('status', 'ENUM', { req: true, enum: 'GOAL_STATUS' }),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  ASSETS: {
    group: 'PLANNING',
    idPattern: '^AST-\\d{3,}$',
    idGen: { prefix: 'AST', width: 3 },
    description: 'Aset di luar rekening. current_value adalah penilaian manual, makanya bertanggal.',
    pk: ['asset_id'],
    uniques: [],
    columns: [
      col_('asset_id', 'STR', { req: true, pk: true }),
      col_('asset_name', 'STR', { req: true }),
      col_('asset_type', 'ENUM', { req: true, enum: 'ASSET_TYPE' }),
      col_('acquisition_date', 'DATE'),
      col_('acquisition_cost', 'INT', { min: 0 }),
      col_('current_value', 'INT', { min: 0 }),
      col_('valuation_date', 'DATE'),
      col_('source_transaction_id', 'STR', { ref: 'TRANSACTIONS.transaction_id' }),
      col_('notes', 'STR'),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  LIABILITIES: {
    group: 'PLANNING',
    idPattern: '^LIA-\\d{3,}$',
    idGen: { prefix: 'LIA', width: 3 },
    description: 'Kewajiban / utang. Sisa utang adalah nilai turunan.',
    pk: ['liability_id'],
    uniques: [],
    columns: [
      col_('liability_id', 'STR', { req: true, pk: true }),
      col_('liability_name', 'STR', { req: true }),
      col_('liability_type', 'ENUM', { req: true, enum: 'LIABILITY_TYPE' }),
      col_('lender', 'STR'),
      col_('principal_amount', 'INT', { req: true, gt: 0 }),
      col_('start_date', 'DATE'),
      col_('interest_rate_pct', 'NUM', { min: 0 }),
      col_('monthly_payment', 'INT', { min: 0 }),
      col_('due_day', 'INT', { min: 1, max: 31 }),
      col_('tenor_months', 'INT', { min: 1 }),
      col_('status', 'ENUM', { req: true, enum: 'LIABILITY_STATUS' }),
      col_('created_at', 'DATETIME', { req: true }),
      col_('updated_at', 'DATETIME', { req: true })
    ]
  },

  // ----------------------------------------------------------------- TURUNAN
  MONTHLY_SUMMARY: {
    group: 'DERIVED',
    idPattern: '^SUM-\\d{3,}$',
    idGen: { prefix: 'SUM', width: 3 },
    description: 'Cache turunan. Boleh dihapus dan dibangun ulang; bukan sumber kebenaran.',
    pk: ['summary_id'],
    uniques: [],
    columns: [
      col_('summary_id', 'STR', { req: true, pk: true }),
      col_('period', 'STR', { req: true, note: 'Format YYYY-MM' }),
      col_('scope', 'ENUM', { req: true, enum: 'SUMMARY_SCOPE' }),
      col_('category_id', 'STR', { ref: 'CATEGORIES.category_id' }),
      col_('total_income', 'INT'),
      col_('total_expense', 'INT'),
      col_('net_cashflow', 'INT'),
      col_('budget_total', 'INT'),
      col_('actual_total', 'INT'),
      col_('data_origin', 'ENUM', { req: true, enum: 'DATA_ORIGIN' }),
      col_('source_row_count', 'INT', { min: 0 }),
      col_('checksum', 'STR'),
      col_('generated_at', 'DATETIME', { req: true })
    ]
  },

  // ------------------------------------------------------------------ LEGACY
  LEGACY_LINES: {
    group: 'LEGACY',
    idPattern: '^LEG-\\d{4}-\\d{2}-\\d{3,}$',
    description: 'Staging data legacy. Hampir tidak berubah setelah impor. Nilai target hidup di BUDGETS.',
    pk: ['legacy_line_id'],
    uniques: [],
    columns: [
      col_('legacy_line_id', 'STR', { req: true, pk: true }),
      col_('import_batch_id', 'STR', { req: true }),
      col_('source_file', 'STR', { req: true }),
      col_('source_sheet', 'STR', { req: true }),
      col_('source_row_no', 'INT', { min: 1 }),
      col_('period', 'STR', { req: true, note: 'YYYY-MM; diinferensi dari header kolom' }),
      col_('raw_date', 'STR'),
      col_('raw_category', 'STR'),
      col_('raw_detail', 'STR', { req: true }),
      col_('raw_target_text', 'STR'),
      col_('raw_realization_text', 'STR'),
      col_('realization_amount', 'INT', { min: 0, note: 'Kosong = tidak diketahui, BUKAN nol' }),
      col_('realization_status', 'ENUM', { req: true, enum: 'REALIZATION_STATUS' }),
      col_('category_id', 'STR', { ref: 'CATEGORIES.category_id' }),
      col_('subcategory_id', 'STR', { ref: 'SUBCATEGORIES.subcategory_id' }),
      col_('beneficiary_id', 'STR', { ref: 'BENEFICIARIES.beneficiary_id' }),
      col_('mapping_status', 'ENUM', { req: true, enum: 'MAPPING_STATUS' }),
      col_('data_flags', 'STR'),
      col_('promotion_status', 'ENUM', { req: true, enum: 'PROMOTION_STATUS' }),
      col_('imported_at', 'DATETIME', { req: true })
    ]
  },

  // ---------------------------------------------------------------------- AI
  AI_PROPOSALS: {
    group: 'AI',
    idPattern: '^PRP-\\d{3,}$',
    idGen: { prefix: 'PRP', width: 3 },
    description: 'Usulan transaksi dari AI yang menunggu konfirmasi pengguna. AI tidak pernah menyimpan langsung.',
    pk: ['proposal_id'],
    uniques: [],
    columns: [
      col_('proposal_id', 'STR', { req: true, pk: true }),
      col_('ai_log_id', 'STR', { req: true, ref: 'AI_LOG.ai_log_id' }),
      col_('user_id', 'STR', { req: true, ref: 'USERS.user_id' }),
      col_('intent', 'ENUM', { req: true, enum: 'AI_INTENT' }),
      col_('payload_json', 'JSON', { req: true }),
      col_('validation_status', 'ENUM', { req: true, enum: 'VALIDATION_STATUS' }),
      col_('status', 'ENUM', { req: true, enum: 'PROPOSAL_STATUS' }),
      col_('expires_at', 'DATETIME', { req: true }),
      col_('confirmed_at', 'DATETIME'),
      col_('resulting_record_id', 'STR'),
      col_('created_at', 'DATETIME', { req: true })
    ]
  },

  AI_LOG: {
    group: 'AI',
    idPattern: '^AIL-\\d{6}$',
    idGen: { prefix: 'AIL', width: 6 },
    description: 'Log pemanggilan AI. Tidak menyimpan API key maupun payload keuangan penuh.',
    pk: ['ai_log_id'],
    uniques: [],
    columns: [
      col_('ai_log_id', 'STR', { req: true, pk: true }),
      col_('timestamp', 'DATETIME', { req: true }),
      col_('user_id', 'STR', { req: true, ref: 'USERS.user_id' }),
      col_('session_id', 'STR'),
      col_('request_type', 'ENUM', { req: true, enum: 'AI_REQUEST_TYPE' }),
      col_('model', 'STR'),
      col_('tools_called', 'JSON'),
      col_('prompt_tokens', 'INT', { min: 0 }),
      col_('completion_tokens', 'INT', { min: 0 }),
      col_('latency_ms', 'INT', { min: 0 }),
      col_('status', 'ENUM', { req: true, enum: 'AI_LOG_STATUS' }),
      col_('error_code', 'STR'),
      col_('proposal_id', 'STR', { ref: 'AI_PROPOSALS.proposal_id' }),
      col_('input_preview', 'STR', { note: 'Tersamarkan dan dipotong' })
    ]
  },

  // ------------------------------------------------------------------- AUDIT
  AUDIT_LOG: {
    group: 'AUDIT',
    idPattern: '^AUD-\\d{6}$',
    idGen: { prefix: 'AUD', width: 6 },
    description: 'Append-only. Satu baris per field yang berubah.',
    pk: ['audit_id'],
    uniques: [],
    columns: [
      col_('audit_id', 'STR', { req: true, pk: true }),
      col_('timestamp', 'DATETIME', { req: true }),
      col_('user_id', 'STR', Object.assign({ req: true }, ACTOR_REF)),
      col_('action', 'ENUM', { req: true, enum: 'AUDIT_ACTION' }),
      col_('module', 'STR', { req: true }),
      col_('record_id', 'STR', { req: true }),
      col_('field_name', 'STR'),
      col_('old_value', 'STR'),
      col_('new_value', 'STR'),
      col_('request_id', 'STR'),
      col_('origin', 'ENUM', { req: true, enum: 'AUDIT_ORIGIN' })
    ]
  }
};
