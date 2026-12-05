-- Automatic receipt checker for deposits. Backward-compatible: the existing
-- deposit_requests.status lifecycle stays unchanged, and verification_status
-- carries the new checker state alongside it.

ALTER TABLE deposit_requests ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'not_checked';
ALTER TABLE deposit_requests ADD COLUMN provider_reference_normalized TEXT;
ALTER TABLE deposit_requests ADD COLUMN decided_by TEXT;
ALTER TABLE deposit_requests ADD COLUMN decided_at TEXT;
ALTER TABLE deposit_requests ADD COLUMN decision_note TEXT;

-- Normalise one row per existing reference. Older duplicates stay NULL so the
-- unique index can be created without deleting or rewriting historical rows;
-- the checker still refuses a receipt whose reference is already in use.
UPDATE deposit_requests
SET provider_reference_normalized = upper(trim(provider_reference))
WHERE provider_reference IS NOT NULL
  AND trim(provider_reference) != ''
  AND id IN (
    SELECT MIN(id) FROM deposit_requests
    WHERE provider_reference IS NOT NULL AND trim(provider_reference) != ''
    GROUP BY upper(trim(provider_reference))
  );

CREATE UNIQUE INDEX IF NOT EXISTS deposits_reference_normalized_once
  ON deposit_requests(provider_reference_normalized)
  WHERE provider_reference_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS deposits_verification_status
  ON deposit_requests(verification_status, created_at DESC);

CREATE TABLE IF NOT EXISTS deposit_verifications (
  id TEXT PRIMARY KEY,
  deposit_id TEXT NOT NULL UNIQUE REFERENCES deposit_requests(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  receipt_url TEXT,
  fetched_at TEXT,
  http_status INTEGER,
  parsed_json TEXT,
  checks_json TEXT,
  verdict TEXT NOT NULL DEFAULT 'pending',
  reason_codes TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  raw_excerpt TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS deposit_verifications_verdict
  ON deposit_verifications(verdict, updated_at DESC);

CREATE TABLE IF NOT EXISTS deposit_checker_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL DEFAULT 'shadow' CHECK (mode IN ('off','shadow','auto')),
  max_auto_approve_santim INTEGER NOT NULL DEFAULT 50000 CHECK (max_auto_approve_santim > 0),
  daily_user_cap_santim INTEGER NOT NULL DEFAULT 100000 CHECK (daily_user_cap_santim > 0),
  window_hours INTEGER NOT NULL DEFAULT 24 CHECK (window_hours BETWEEN 1 AND 168),
  receiving_accounts TEXT NOT NULL DEFAULT '',
  allowed_receipt_hosts TEXT NOT NULL DEFAULT 'transactioninfo.ethiotelecom.et',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by TEXT
);

INSERT OR IGNORE INTO deposit_checker_settings
  (id, mode, max_auto_approve_santim, daily_user_cap_santim, window_hours, receiving_accounts, allowed_receipt_hosts)
VALUES
  (1, 'shadow', 50000, 100000, 24,
   COALESCE((SELECT group_concat(account_number, ',') FROM payment_settings
     WHERE account_number IS NOT NULL AND trim(account_number) != ''), ''),
   'transactioninfo.ethiotelecom.et');
