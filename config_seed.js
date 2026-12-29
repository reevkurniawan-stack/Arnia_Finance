/**
 * config_seed.gs | Phase 2
 * Data master awal. Hanya ditulis ke sheet yang MASIH KOSONG (idempotent).
 *
 * Prinsip:
 *  - Tidak ada transaksi, anggaran, atau angka keuangan di sini (itu tugas Phase 4-5).
 *  - Kategori/subkategori diturunkan dari data legacy dan berstatus PROPOSED sampai dikonfirmasi.
 *  - Data yang belum diketahui memakai placeholder "[PERLU DIISI] ..." (bukan karangan).
 *  - Relasi penerima manfaat dinyatakan relatif terhadap Arif (pengguna utama); berstatus PROPOSED
 *    kecuali yang disebut langsung oleh pengguna.
 */

function cfg_(key, value, type, description, now) {
  return {
    config_key: key,
    config_value: String(value),
    value_type: type,
    description: description,
    updated_at: now,
    updated_by: SYSTEM_ACTOR
  };
}

function getSeedData_(now) {
  const t = now || new Date();

  const proposedCat = function (id, name, legacy, order) {
    return {
      category_id: id, category_name: name, category_type: 'EXPENSE', legacy_label: legacy || '',
      status: 'PROPOSED', sort_order: order, is_active: true
    };
  };
  const proposedSub = function (id, catId, name, legacy) {
    return {
      subcategory_id: id, category_id: catId, subcategory_name: name, legacy_label: legacy || '',
      status: 'PROPOSED', is_active: true
    };
  };

  // Urutan kunci = urutan penyemaian
  return {
    CONFIG: [
      cfg_('db_version', DB_VERSION, 'STRING', 'Versi skema database', t),
      cfg_('timezone', DEFAULT_TIMEZONE, 'STRING', 'Zona waktu aplikasi', t),
      cfg_('currency', 'IDR', 'STRING', 'Mata uang; nominal bilangan bulat Rupiah', t),
      cfg_('legacy_cutover_period', '2027-01', 'STRING', 'Periode pertama yang realisasinya berasal dari TRANSACTIONS; sebelumnya dari LEGACY_LINES', t),
      cfg_('budget_warning_threshold', 0.8, 'NUMBER', 'Utilisasi budget yang memicu status WARNING (usulan, dapat diubah)', t),
      cfg_('max_future_days', 7, 'NUMBER', 'Default sementara: batas tanggal transaksi ke depan (hari); tinjau di Phase 4', t),
      cfg_('health_weight_cashflow', 0.25, 'NUMBER', 'Bobot Financial Health: Cashflow (usulan)', t),
      cfg_('health_weight_savings_rate', 0.20, 'NUMBER', 'Bobot Financial Health: Savings Rate (usulan)', t),
      cfg_('health_weight_budget_discipline', 0.20, 'NUMBER', 'Bobot Financial Health: Budget Discipline (usulan)', t),
      cfg_('health_weight_emergency_fund', 0.20, 'NUMBER', 'Bobot Financial Health: Emergency Fund (usulan)', t),
      cfg_('health_weight_debt_burden', 0.15, 'NUMBER', 'Bobot Financial Health: Debt Burden (usulan)', t),
      cfg_('ai_model', '[PERLU DIISI]', 'STRING', 'Nama model OpenAI; diverifikasi ke dokumentasi terbaru di Phase 9', t)
    ],

    USERS: [
      { user_id: 'USR-001', email: '[PERLU DIISI] email Arif', display_name: 'Arif', role: '[PERLU DIISI]', is_active: false, created_at: t, updated_at: t },
      { user_id: 'USR-002', email: '[PERLU DIISI] email Nia', display_name: 'Nia', role: '[PERLU DIISI]', is_active: false, created_at: t, updated_at: t }
    ],

    BENEFICIARIES: [
      { beneficiary_id: 'BEN-001', beneficiary_name: 'Nia', relationship: 'SPOUSE', linked_user_id: 'USR-002', status: 'CONFIRMED', is_active: true, created_at: t, updated_at: t },
      { beneficiary_id: 'BEN-002', beneficiary_name: '[PERLU DIISI] Nama Ibu mertua (rumah Ngering)', relationship: 'PARENT_IN_LAW', status: 'PROPOSED', is_active: true, created_at: t, updated_at: t },
      { beneficiary_id: 'BEN-003', beneficiary_name: '[PERLU DIISI] Nama Ibu (rumah Prambanan)', relationship: 'PARENT', status: 'PROPOSED', is_active: true, created_at: t, updated_at: t }
    ],

    CATEGORIES: [
      proposedCat('CAT-001', 'Listrik', 'Listrik', 1),
      proposedCat('CAT-002', 'Air', 'Air', 2),
      proposedCat('CAT-003', 'Kesehatan', 'Kesehatan', 3),
      proposedCat('CAT-004', 'BBM', 'BBM', 4),
      proposedCat('CAT-005', 'Belanja online', 'Belanja online', 5),
      proposedCat('CAT-006', 'Skincare', 'Skincare Nia', 6),
      proposedCat('CAT-007', 'Perkopian', 'Perkopian', 7),
      proposedCat('CAT-008', 'Peralatan Rumah Tangga', 'Mesin cuci', 8),
      proposedCat('CAT-009', 'Makanan & Minuman', '', 9),
      proposedCat('CAT-010', 'Kebutuhan Rumah Tangga', '', 10),
      proposedCat('CAT-011', 'Lain-lain', '', 11)
    ],

    SUBCATEGORIES: [
      proposedSub('SUB-001', 'CAT-001', 'Liman Mukti', 'Listrik Liman Mukti'),
      proposedSub('SUB-002', 'CAT-001', 'Ibu Ngering', 'Listrik Ibu Ngering'),
      proposedSub('SUB-003', 'CAT-001', 'Ibu Prambanan', 'Listrik Ibu Prambanan'),
      proposedSub('SUB-004', 'CAT-004', 'Mobil', 'BBM Mobil'),
      proposedSub('SUB-005', 'CAT-004', 'Motor', 'BBM Motor'),
      proposedSub('SUB-006', 'CAT-003', 'BPJS', 'BPJS Ibu'),
      proposedSub('SUB-007', 'CAT-007', 'Minuman', 'Minuman'),
      proposedSub('SUB-008', 'CAT-007', 'Bahan kopi', 'bahan kopi'),
      proposedSub('SUB-009', 'CAT-009', 'Makan harian', 'Makanan (70.000x30 hari)')
    ]
  };
}
