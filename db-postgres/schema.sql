-- Lược đồ PostgreSQL (Neon) cho ứng dụng quản lý heo nái.
-- Script này chạy lại an toàn mỗi lần khởi động (idempotent).

CREATE OR REPLACE FUNCTION now_utc_text() RETURNS TEXT AS $$
  SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS');
$$ LANGUAGE sql STABLE;

CREATE TABLE IF NOT EXISTS farms (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  archived_at TEXT,
  archived_by INTEGER,
  created_at TEXT NOT NULL DEFAULT now_utc_text()
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT,
  address TEXT,
  phone TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin','staff','viewer','market_staff','farm_owner')),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')) DEFAULT 'pending',
  farm_id INTEGER REFERENCES farms(id) ON DELETE SET NULL,
  can_care BOOLEAN NOT NULL DEFAULT FALSE,
  can_manage_farm BOOLEAN NOT NULL DEFAULT FALSE,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT now_utc_text()
);

CREATE TABLE IF NOT EXISTS sows (
  id SERIAL PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  stt INTEGER,
  ma_so_nai TEXT NOT NULL,
  dong_nai TEXT,
  lua INTEGER,
  ngay_phoi TEXT,
  duc_phoi TEXT,
  log_ky1 TEXT,
  log_ky2 TEXT,
  log_ky3 TEXT,
  ngay_du_kien_de TEXT,
  sieu_am TEXT,
  ngay_de TEXT,
  so_con_so_sinh INTEGER,
  song INTEGER,
  chet INTEGER,
  so_con_cai_sua INTEGER,
  ngay_cai_sua TEXT,
  ngay_phoi_lai TEXT,
  ghi_chu TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text()
);

-- Nhật ký chăm sóc hàng ngày, ghi nhận theo thời gian thực khi nhân viên đến chăm sóc
CREATE TABLE IF NOT EXISTS sow_care_logs (
  id SERIAL PRIMARY KEY,
  sow_id INTEGER NOT NULL REFERENCES sows(id) ON DELETE CASCADE,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  status TEXT,
  note TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text()
);

-- Lưu vết dữ liệu heo nái bị xoá để admin tra soát (không xoá cascade theo sows)
CREATE TABLE IF NOT EXISTS sow_deletions (
  id SERIAL PRIMARY KEY,
  sow_id INTEGER,
  farm_id INTEGER,
  ma_so_nai TEXT,
  snapshot TEXT NOT NULL,
  deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_by_name TEXT,
  deleted_at TEXT NOT NULL DEFAULT now_utc_text()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  action TEXT NOT NULL,
  before_snapshot TEXT,
  after_snapshot TEXT,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT,
  created_at TEXT NOT NULL DEFAULT now_utc_text()
);

CREATE TABLE IF NOT EXISTS breeding_animals (
  id SERIAL PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  ma_so_nai TEXT NOT NULL,
  dong_nai TEXT,
  weight_kg NUMERIC(6,2) NOT NULL CHECK (weight_kg >= 90 AND weight_kg <= 170),
  source TEXT,
  arrival_date TEXT NOT NULL,
  breeding_date TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text(),
  UNIQUE (farm_id, ma_so_nai)
);

CREATE TABLE IF NOT EXISTS vaccination_events (
  id SERIAL PRIMARY KEY,
  animal_id INTEGER NOT NULL REFERENCES breeding_animals(id) ON DELETE CASCADE,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  phase TEXT NOT NULL CHECK (phase IN ('heifer', 'pregnant')),
  vaccine_name TEXT NOT NULL,
  day_offset INTEGER NOT NULL,
  scheduled_date TEXT NOT NULL,
  administered_at TEXT,
  administered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT now_utc_text()
);

-- An toàn cho lược đồ cũ hơn (thêm cột nếu còn thiếu khi nâng cấp).
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_care BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_manage_farm BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ALTER COLUMN can_care SET DEFAULT FALSE;
ALTER TABLE users ALTER COLUMN can_manage_farm SET DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE farms ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE farms ADD COLUMN IF NOT EXISTS archived_at TEXT;
ALTER TABLE farms ADD COLUMN IF NOT EXISTS archived_by INTEGER;

-- Mở rộng role an toàn, giữ nguyên các tài khoản hiện hữu.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'staff', 'viewer', 'market_staff', 'farm_owner'));

CREATE TABLE IF NOT EXISTS farm_owners (
  id SERIAL PRIMARY KEY,
  full_name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  archived_at TEXT,
  archived_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text()
);

ALTER TABLE farm_owners ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE farm_owners ADD COLUMN IF NOT EXISTS archived_at TEXT;
ALTER TABLE farm_owners ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS farm_owner_id INTEGER REFERENCES farm_owners(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_farm_owner_id ON users(farm_owner_id) WHERE farm_owner_id IS NOT NULL;
ALTER TABLE farms ADD COLUMN IF NOT EXISTS owner_id INTEGER REFERENCES farm_owners(id) ON DELETE SET NULL;
ALTER TABLE farms ADD COLUMN IF NOT EXISTS market_staff_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS barns (
  id SERIAL PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  capacity INTEGER CHECK (capacity IS NULL OR capacity > 0),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  archived_at TEXT,
  archived_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text(),
  UNIQUE (farm_id, code)
);

CREATE TABLE IF NOT EXISTS fattening_batches (
  id SERIAL PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE RESTRICT,
  barn_id INTEGER REFERENCES barns(id) ON DELETE SET NULL,
  batch_code TEXT NOT NULL,
  batch_type TEXT NOT NULL DEFAULT 'fattening' CHECK (batch_type IN ('fattening', 'piglet')),
  arrival_date DATE,
  initial_count INTEGER CHECK (initial_count IS NULL OR initial_count > 0),
  purchase_weight_kg NUMERIC(14,3) CHECK (purchase_weight_kg IS NULL OR purchase_weight_kg > 0),
  farm_weight_kg NUMERIC(14,3) CHECK (farm_weight_kg IS NULL OR farm_weight_kg > 0),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text(),
  confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  confirmed_at TEXT,
  closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  closed_at TEXT,
  closed_note TEXT,
  archived_at TEXT,
  archived_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (farm_id, batch_code)
);

CREATE TABLE IF NOT EXISTS fattening_sales (
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES fattening_batches(id) ON DELETE RESTRICT,
  sale_date DATE NOT NULL,
  pig_count INTEGER NOT NULL CHECK (pig_count > 0),
  total_weight_kg NUMERIC(14,3) NOT NULL CHECK (total_weight_kg > 0),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text(),
  cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TEXT,
  cancellation_reason TEXT
);

CREATE TABLE IF NOT EXISTS fattening_feed_records (
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES fattening_batches(id) ON DELETE RESTRICT,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  bags NUMERIC(14,3) NOT NULL CHECK (bags > 0),
  bag_weight_kg NUMERIC(8,3) NOT NULL DEFAULT 25 CHECK (bag_weight_kg > 0),
  brand TEXT,
  note TEXT,
  is_summary BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text(),
  cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TEXT,
  cancellation_reason TEXT
);

CREATE TABLE IF NOT EXISTS fattening_feed_receipts (
  id SERIAL PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE RESTRICT,
  entry_date DATE NOT NULL,
  bags NUMERIC(14,3) NOT NULL CHECK (bags > 0),
  bag_weight_kg NUMERIC(8,3) NOT NULL DEFAULT 25 CHECK (bag_weight_kg > 0),
  brand TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text(),
  cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TEXT,
  cancellation_reason TEXT
);

CREATE TABLE IF NOT EXISTS fattening_mortalities (
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES fattening_batches(id) ON DELETE RESTRICT,
  death_date DATE NOT NULL,
  pig_count INTEGER NOT NULL CHECK (pig_count > 0),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text(),
  cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TEXT,
  cancellation_reason TEXT
);

CREATE TABLE IF NOT EXISTS fattening_reopen_logs (
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES fattening_batches(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT,
  created_at TEXT NOT NULL DEFAULT now_utc_text()
);

CREATE TABLE IF NOT EXISTS fattening_ledger_entries (
  id SERIAL PRIMARY KEY,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE RESTRICT,
  batch_id INTEGER REFERENCES fattening_batches(id) ON DELETE SET NULL,
  entry_date DATE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
  amount BIGINT NOT NULL CHECK (amount > 0 AND amount <= 9007199254740991),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  updated_at TEXT NOT NULL DEFAULT now_utc_text(),
  cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TEXT,
  cancellation_reason TEXT
);

ALTER TABLE fattening_ledger_entries
  ADD COLUMN IF NOT EXISTS farm_id INTEGER REFERENCES farms(id) ON DELETE RESTRICT;
UPDATE fattening_ledger_entries l
SET farm_id = b.farm_id
FROM fattening_batches b
WHERE l.batch_id = b.id AND l.farm_id IS NULL;
ALTER TABLE fattening_ledger_entries ALTER COLUMN farm_id SET NOT NULL;
ALTER TABLE fattening_ledger_entries ALTER COLUMN batch_id DROP NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'fattening_ledger_entries'::regclass
      AND conname = 'fattening_ledger_entries_batch_id_fkey'
      AND confdeltype = 'n'
  ) THEN
    ALTER TABLE fattening_ledger_entries
      DROP CONSTRAINT IF EXISTS fattening_ledger_entries_batch_id_fkey;
    ALTER TABLE fattening_ledger_entries
      ADD CONSTRAINT fattening_ledger_entries_batch_id_fkey
      FOREIGN KEY (batch_id) REFERENCES fattening_batches(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS farm_feature_permissions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  farm_id INTEGER NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  feature TEXT NOT NULL CHECK (feature IN ('fattening')),
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT now_utc_text(),
  PRIMARY KEY (user_id, farm_id, feature)
);

ALTER TABLE fattening_batches ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE fattening_batches ADD COLUMN IF NOT EXISTS closed_note TEXT;
ALTER TABLE fattening_batches ADD COLUMN IF NOT EXISTS archived_at TEXT;
ALTER TABLE fattening_batches ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE barns ADD COLUMN IF NOT EXISTS archived_at TEXT;
ALTER TABLE barns ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE fattening_sales ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE fattening_feed_records ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE fattening_mortalities ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_users_farm_id ON users(farm_id);
CREATE INDEX IF NOT EXISTS idx_sows_farm_id ON sows(farm_id);
CREATE INDEX IF NOT EXISTS idx_sow_care_logs_sow_id ON sow_care_logs(sow_id);
CREATE INDEX IF NOT EXISTS idx_sow_care_logs_farm_id ON sow_care_logs(farm_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sow_deletions_deleted_at ON sow_deletions(deleted_at DESC);
CREATE INDEX IF NOT EXISTS idx_breeding_animals_farm_id ON breeding_animals(farm_id);
CREATE INDEX IF NOT EXISTS idx_vaccination_events_animal_id ON vaccination_events(animal_id);
CREATE INDEX IF NOT EXISTS idx_vaccination_events_scheduled_date ON vaccination_events(scheduled_date);
CREATE INDEX IF NOT EXISTS idx_farms_owner_id ON farms(owner_id);
CREATE INDEX IF NOT EXISTS idx_farms_market_staff_id ON farms(market_staff_id);
CREATE INDEX IF NOT EXISTS idx_barns_farm_id_status ON barns(farm_id, status);
CREATE INDEX IF NOT EXISTS idx_fattening_batches_farm_status_date ON fattening_batches(farm_id, status, arrival_date);
CREATE INDEX IF NOT EXISTS idx_fattening_sales_batch_date ON fattening_sales(batch_id, sale_date) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_fattening_feed_batch_date ON fattening_feed_records(batch_id, from_date) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_fattening_feed_receipts_farm_date ON fattening_feed_receipts(farm_id, entry_date, id);
CREATE INDEX IF NOT EXISTS idx_fattening_mortality_batch_date ON fattening_mortalities(batch_id, death_date) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_fattening_ledger_batch_date ON fattening_ledger_entries(batch_id, entry_date, id);
CREATE INDEX IF NOT EXISTS idx_fattening_ledger_farm_date ON fattening_ledger_entries(farm_id, entry_date, id);
CREATE INDEX IF NOT EXISTS idx_farm_feature_permissions_farm ON farm_feature_permissions(farm_id, feature);
