-- Extend the existing referrals table instead of creating a second referral system.
-- Every player receives one stable referral code. The 20 Birr bonus is credited
-- once per referred user by the deposit-approval trigger below, using the
-- existing wallet ledger and its unique idempotency key.

ALTER TABLE users ADD COLUMN referral_code TEXT;

UPDATE users
SET referral_code = 'R' || printf('%08d', id)
WHERE referral_code IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_referral_code_unique
  ON users(referral_code) WHERE referral_code IS NOT NULL;

ALTER TABLE referrals ADD COLUMN bonus_paid_at TEXT;
ALTER TABLE referrals ADD COLUMN bonus_deposit_id TEXT;
ALTER TABLE referrals ADD COLUMN bonus_amount_santim INTEGER;
ALTER TABLE referrals ADD COLUMN bonus_notified_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS referrals_bonus_deposit_once
  ON referrals(bonus_deposit_id) WHERE bonus_deposit_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS referrals_referrer_time
  ON referrals(referrer_user_id, created_at DESC);

INSERT OR IGNORE INTO application_settings (key, value)
VALUES ('referral_bonus_santim', '2000');

CREATE INDEX IF NOT EXISTS deposits_review_queue
  ON deposit_requests(wallet_kind, simulation_only, status, verification_status, created_at);

CREATE INDEX IF NOT EXISTS deposits_user_approved
  ON deposit_requests(user_id, status, amount_santim);

-- First confirmed deposit meeting the provider's existing minimum pays the
-- referrer once. The ledger key is unique, the bonus row is unique per referred
-- user, and a crash between the ledger write and the referral update still
-- reconciles because the UPDATE checks for the ledger key.
CREATE TRIGGER IF NOT EXISTS referral_bonus_on_first_deposit
AFTER UPDATE OF status ON deposit_requests
WHEN OLD.status IN ('pending','needs_info') AND NEW.status = 'approved'
  AND NEW.wallet_kind = 'real' AND NEW.simulation_only = 0
  AND NEW.amount_santim >= COALESCE((SELECT minimum_santim FROM payment_settings WHERE provider = NEW.provider), 5000)
  AND COALESCE((SELECT CAST(value AS INTEGER) FROM application_settings WHERE key = 'referral_bonus_santim'), 2000) > 0
BEGIN
  INSERT OR IGNORE INTO wallets (id, user_id, wallet_kind, balance_santim)
  SELECT NEW.wallet_kind || '-' || r.referrer_user_id, r.referrer_user_id, NEW.wallet_kind, 0
  FROM referrals r
  JOIN users ru ON ru.id = r.referrer_user_id AND ru.status = 'active'
  WHERE r.referred_user_id = NEW.user_id
    AND r.referrer_user_id IS NOT NULL
    AND r.bonus_paid_at IS NULL;

  INSERT OR IGNORE INTO wallet_transactions
    (id, wallet_id, wallet_kind, category, amount_santim, balance_after_santim,
     idempotency_key, actor_type, actor_id, reference)
  SELECT lower(hex(randomblob(16))), w.id, NEW.wallet_kind, 'promo_credit',
    COALESCE((SELECT CAST(value AS INTEGER) FROM application_settings WHERE key = 'referral_bonus_santim'), 2000),
    w.balance_santim + COALESCE((SELECT CAST(value AS INTEGER) FROM application_settings WHERE key = 'referral_bonus_santim'), 2000),
    'referral-bonus:' || NEW.user_id, 'system', 'referral', NEW.id
  FROM referrals r
  JOIN users ru ON ru.id = r.referrer_user_id AND ru.status = 'active'
  JOIN wallets w ON w.user_id = r.referrer_user_id AND w.wallet_kind = NEW.wallet_kind
  WHERE r.referred_user_id = NEW.user_id
    AND r.referrer_user_id IS NOT NULL
    AND r.bonus_paid_at IS NULL;

  UPDATE referrals
  SET bonus_paid_at = CURRENT_TIMESTAMP,
      bonus_deposit_id = NEW.id,
      bonus_amount_santim = COALESCE((SELECT CAST(value AS INTEGER) FROM application_settings WHERE key = 'referral_bonus_santim'), 2000)
  WHERE referred_user_id = NEW.user_id
    AND referrer_user_id IS NOT NULL
    AND bonus_paid_at IS NULL
    AND EXISTS (
      SELECT 1 FROM wallet_transactions
      WHERE idempotency_key = 'referral-bonus:' || NEW.user_id
    );
END;
