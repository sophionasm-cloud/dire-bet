-- 50 Birr welcome bonus (5,000 santim) in the demo wallet, once per account.
-- Existing players who already shared their contact receive it during this migration.
INSERT OR IGNORE INTO wallets (id, user_id, wallet_kind, balance_santim)
SELECT 'demo-' || c.user_id, c.user_id, 'demo', 0
FROM user_contacts c;

INSERT OR IGNORE INTO wallet_transactions
  (id, wallet_id, wallet_kind, category, amount_santim, balance_after_santim,
   idempotency_key, actor_type, reference)
SELECT lower(hex(randomblob(16))), w.id, 'demo', 'promo_credit', 5000,
  w.balance_santim + 5000, 'welcome-bonus:' || w.user_id, 'system', 'registration'
FROM user_contacts c
JOIN wallets w ON w.user_id = c.user_id AND w.wallet_kind = 'demo';

-- New players receive the bonus exactly once, when their contact is first stored.
CREATE TRIGGER welcome_bonus_on_contact
AFTER INSERT ON user_contacts
BEGIN
  INSERT OR IGNORE INTO wallets (id, user_id, wallet_kind, balance_santim)
    VALUES ('demo-' || NEW.user_id, NEW.user_id, 'demo', 0);
  INSERT OR IGNORE INTO wallet_transactions
    (id, wallet_id, wallet_kind, category, amount_santim, balance_after_santim,
     idempotency_key, actor_type, reference)
  SELECT lower(hex(randomblob(16))), w.id, 'demo', 'promo_credit', 5000,
    w.balance_santim + 5000, 'welcome-bonus:' || w.user_id, 'system', 'registration'
  FROM wallets w WHERE w.user_id = NEW.user_id AND w.wallet_kind = 'demo';
END;
