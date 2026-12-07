-- Expand house bot roster to 8 accounts, update bot identities, raise skill to 85,
-- and create + fund demo and real house wallets for all 8 bots (900001-900008).

INSERT INTO users (id, telegram_id, username, first_name, language, status, is_bot) VALUES
  (900001, -900001, 'practice_abdosh', 'Abdosh 💪💪🫵', 'en', 'active', 1),
  (900002, -900002, 'practice_allah', 'Allah 🕌🕋', 'en', 'active', 1),
  (900003, -900003, 'practice_dagmawi', 'Dagmawi 🇪🇹🇪🇹🇪🇹', 'en', 'active', 1),
  (900004, -900004, 'practice_ashu', 'Ashu', 'en', 'active', 1),
  (900005, -900005, 'practice_hamzex', 'Hámžéx Hàbîbíi', 'en', 'active', 1),
  (900006, -900006, 'practice_addis', 'addis', 'en', 'active', 1),
  (900007, -900007, 'practice_abel', 'abel', 'en', 'active', 1),
  (900008, -900008, 'practice_hanah', 'hanah a', 'en', 'active', 1)
ON CONFLICT(id) DO UPDATE SET
  username = excluded.username,
  first_name = excluded.first_name,
  status = 'active',
  is_bot = 1,
  updated_at = CURRENT_TIMESTAMP;

INSERT INTO user_profiles (user_id, display_name, age_eligibility)
SELECT id, first_name, 'verified' FROM users
WHERE id BETWEEN 900001 AND 900008 AND is_bot = 1
ON CONFLICT(user_id) DO UPDATE SET
  display_name = excluded.display_name,
  age_eligibility = 'verified',
  updated_at = CURRENT_TIMESTAMP;

-- Remove any cached avatar URLs for bot accounts so only the 5 static Ludo house photos apply.
DELETE FROM user_avatars WHERE user_id BETWEEN 900001 AND 900008;

UPDATE practice_bot_settings
SET settings_json = json_set(
      settings_json,
      '$.botIds', json('[900001,900002,900003,900004,900005,900006,900007,900008]'),
      '$.skill', 85,
      '$.waitingSeconds', 90
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE singleton = 1;

INSERT OR IGNORE INTO wallets (id, user_id, wallet_kind, balance_santim)
SELECT 'demo-' || id, id, 'demo', 0 FROM users
WHERE id BETWEEN 900001 AND 900008 AND is_bot = 1;

INSERT OR IGNORE INTO wallets (id, user_id, wallet_kind, balance_santim)
SELECT 'real-' || id, id, 'real', 0 FROM users
WHERE id BETWEEN 900001 AND 900008 AND is_bot = 1;

INSERT INTO wallet_transactions
  (id, wallet_id, wallet_kind, category, amount_santim, balance_after_santim, idempotency_key, actor_type, actor_id, reference)
SELECT lower(hex(randomblob(16))), w.id, 'demo', 'adjustment', 5000000,
  w.balance_santim + 5000000, 'practice-house-bankroll:demo:' || w.user_id, 'system', 'migration-0022', 'house-table-bankroll'
FROM wallets w
WHERE w.user_id BETWEEN 900001 AND 900008
  AND w.wallet_kind = 'demo'
  AND NOT EXISTS (
    SELECT 1 FROM wallet_transactions t
    WHERE t.idempotency_key = 'practice-house-bankroll:demo:' || w.user_id
  );

INSERT INTO wallet_transactions
  (id, wallet_id, wallet_kind, category, amount_santim, balance_after_santim, idempotency_key, actor_type, actor_id, reference)
SELECT lower(hex(randomblob(16))), w.id, 'real', 'adjustment', 500000,
  w.balance_santim + 500000, 'practice-house-bankroll:real:' || w.user_id, 'system', 'migration-0022', 'house-table-bankroll'
FROM wallets w
WHERE w.user_id BETWEEN 900001 AND 900008
  AND w.wallet_kind = 'real'
  AND NOT EXISTS (
    SELECT 1 FROM wallet_transactions t
    WHERE t.idempotency_key = 'practice-house-bankroll:real:' || w.user_id
  );
