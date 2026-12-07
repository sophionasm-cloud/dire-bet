-- Transparent practice opponents. These accounts are only used in practice rooms,
-- are clearly labelled in the UI, and never touch real or demo wallet funds.

ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0,1));

INSERT OR IGNORE INTO users (id, telegram_id, username, first_name, language, status, is_bot) VALUES
  (900001, -900001, 'practice_addis', 'addis', 'en', 'active', 1),
  (900002, -900002, 'practice_chala', 'chala@z', 'en', 'active', 1),
  (900003, -900003, 'practice_abel', 'abel_f', 'en', 'active', 1),
  (900004, -900004, 'practice_abdla', 'abdlaaaaaa', 'en', 'active', 1),
  (900005, -900005, 'practice_jojo', 'jojo', 'en', 'active', 1);

INSERT OR IGNORE INTO user_profiles (user_id, display_name, age_eligibility)
SELECT id, first_name, 'verified' FROM users
WHERE id BETWEEN 900001 AND 900005 AND is_bot = 1;

CREATE TABLE IF NOT EXISTS practice_bot_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  settings_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO practice_bot_settings (singleton, settings_json)
VALUES (1, '{"enabled":true,"games":["ludo","checkers","xo"],"amounts":[30,50,100],"maxRoomsPerGame":1,"botIds":[900001,900002,900003,900004,900005],"turnDelayMinMs":6000,"turnDelayMaxMs":9000,"skill":40,"waitingSeconds":300}');
