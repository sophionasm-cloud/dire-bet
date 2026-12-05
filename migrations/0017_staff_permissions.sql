-- Restricted staff accounts. The main owner remains the SUPER_ADMIN_TELEGRAM_ID
-- environment account; this table only grants the two limited staff permissions.

CREATE TABLE IF NOT EXISTS staff_members (
  id TEXT PRIMARY KEY,
  telegram_id INTEGER NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'sub_admin' CHECK (role IN ('admin','sub_admin')),
  permissions TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  added_by INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS staff_members_active ON staff_members(active, role);

-- First sub admin. This is the single place the seed Telegram ID is stored.
INSERT OR IGNORE INTO staff_members (id, telegram_id, role, permissions, active)
VALUES ('staff-seed-5499729749', 5499729749, 'sub_admin', '["payments.review","content.manage"]', 1);

-- Audit rows now record the acting Telegram ID and role as well as the local user ID.
ALTER TABLE audit_logs ADD COLUMN actor_telegram_id INTEGER;
ALTER TABLE audit_logs ADD COLUMN actor_role TEXT;

CREATE INDEX IF NOT EXISTS audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_time ON audit_logs(actor_telegram_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_entity_time ON audit_logs(entity_type, entity_id, created_at DESC);
