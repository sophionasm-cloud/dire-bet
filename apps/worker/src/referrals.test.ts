import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { get(...values: unknown[]): Record<string, unknown> | undefined; run(...values: unknown[]): unknown };
    close(): void;
  };
};

const migrationSql = readFileSync(new URL('../../../migrations/0019_referrals.sql', import.meta.url), 'utf8');
const triggerStart = migrationSql.indexOf('CREATE TRIGGER IF NOT EXISTS referral_bonus_on_first_deposit');
const triggerEnd = migrationSql.indexOf('END;', triggerStart);
if (triggerStart < 0 || triggerEnd < 0) throw new Error('Referral bonus trigger is missing from migration 0019.');
const referralTrigger = migrationSql.slice(triggerStart, triggerEnd + 4);

const schema = `
  CREATE TABLE users (id INTEGER PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active', referral_code TEXT);
  CREATE TABLE wallets (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    wallet_kind TEXT NOT NULL CHECK (wallet_kind IN ('demo','promo','real')),
    balance_santim INTEGER NOT NULL DEFAULT 0 CHECK (balance_santim >= 0),
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, wallet_kind)
  );
  CREATE TABLE wallet_transactions (
    id TEXT PRIMARY KEY,
    wallet_id TEXT NOT NULL REFERENCES wallets(id),
    wallet_kind TEXT NOT NULL CHECK (wallet_kind IN ('demo','promo','real')),
    category TEXT NOT NULL,
    amount_santim INTEGER NOT NULL CHECK (amount_santim != 0),
    balance_after_santim INTEGER NOT NULL CHECK (balance_after_santim >= 0),
    idempotency_key TEXT NOT NULL UNIQUE,
    actor_type TEXT NOT NULL,
    actor_id TEXT,
    reference TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TRIGGER wallet_transaction_balance_check BEFORE INSERT ON wallet_transactions
  WHEN NEW.balance_after_santim != (SELECT balance_santim + NEW.amount_santim FROM wallets WHERE id = NEW.wallet_id)
  BEGIN SELECT RAISE(ABORT, 'wallet_balance_mismatch'); END;
  CREATE TRIGGER wallet_transaction_update_balance AFTER INSERT ON wallet_transactions
  BEGIN UPDATE wallets SET balance_santim = NEW.balance_after_santim, updated_at = CURRENT_TIMESTAMP WHERE id = NEW.wallet_id; END;
  CREATE TABLE payment_settings (provider TEXT PRIMARY KEY, minimum_santim INTEGER);
  CREATE TABLE application_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE referrals (
    id TEXT PRIMARY KEY,
    referrer_user_id INTEGER,
    referred_user_id INTEGER NOT NULL UNIQUE,
    agent_id TEXT,
    source_code TEXT,
    bonus_paid_at TEXT,
    bonus_deposit_id TEXT,
    bonus_amount_santim INTEGER,
    bonus_notified_at TEXT
  );
  CREATE UNIQUE INDEX referrals_bonus_deposit_once ON referrals(bonus_deposit_id) WHERE bonus_deposit_id IS NOT NULL;
  CREATE TABLE deposit_requests (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    wallet_kind TEXT NOT NULL DEFAULT 'demo',
    simulation_only INTEGER NOT NULL DEFAULT 0,
    provider TEXT NOT NULL,
    amount_santim INTEGER NOT NULL,
    provider_reference TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    idempotency_key TEXT NOT NULL UNIQUE,
    reviewed_by TEXT,
    review_reason TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_at TEXT
  );
  INSERT INTO application_settings (key, value) VALUES ('referral_bonus_santim', '2000');
  INSERT INTO payment_settings (provider, minimum_santim) VALUES ('telebirr', 5000);
  INSERT INTO users (id, status) VALUES (1, 'active'), (2, 'active');
  INSERT INTO referrals (id, referrer_user_id, referred_user_id) VALUES ('REF-1', 1, 2);
`;

function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  db.exec(referralTrigger);
  return db;
}

function addDeposit(db: ReturnType<typeof database>, id: string, status = 'pending', options: { walletKind?: string; simulationOnly?: number; amountSantim?: number } = {}) {
  db.prepare(`INSERT INTO deposit_requests (id, user_id, wallet_kind, simulation_only, provider, amount_santim, status, idempotency_key)
    VALUES (?, 2, ?, ?, 'telebirr', ?, ?, ?)`)
    .run(id, options.walletKind || 'real', options.simulationOnly || 0, options.amountSantim ?? 10000, status, `deposit-${id}`);
}

function balance(db: ReturnType<typeof database>): number {
  const row = db.prepare("SELECT balance_santim FROM wallets WHERE user_id = 1 AND wallet_kind = 'real'").get();
  return Number(row?.balance_santim || 0);
}

describe('referral bonus on first deposit', () => {
  it('pays once and keeps a unique ledger key when the same user deposits again', () => {
    const db = database();
    addDeposit(db, 'DP-1');
    db.prepare("UPDATE deposit_requests SET status = 'approved' WHERE id = 'DP-1'").run();

    expect(balance(db)).toBe(2000);
    const bonus = db.prepare('SELECT * FROM referrals WHERE referred_user_id = 2').get();
    expect(bonus?.bonus_paid_at).toBeTruthy();
    expect(bonus?.bonus_deposit_id).toBe('DP-1');
    expect(bonus?.bonus_amount_santim).toBe(2000);

    addDeposit(db, 'DP-2');
    db.prepare("UPDATE deposit_requests SET status = 'approved' WHERE id = 'DP-2'").run();
    db.prepare("UPDATE deposit_requests SET status = 'approved' WHERE id = 'DP-2'").run();

    const transactions = db.prepare("SELECT idempotency_key, amount_santim FROM wallet_transactions WHERE idempotency_key = 'referral-bonus:2'").get();
    expect(transactions).toMatchObject({ idempotency_key: 'referral-bonus:2', amount_santim: 2000 });
    const count = db.prepare('SELECT COUNT(*) AS count FROM wallet_transactions').get();
    expect(Number(count?.count)).toBe(1);
    expect(balance(db)).toBe(2000);
    expect(db.prepare('SELECT bonus_deposit_id FROM referrals WHERE referred_user_id = 2').get()?.bonus_deposit_id).toBe('DP-1');
  });

  it('does not pay for simulated, demo or below-minimum deposits', () => {
    const simulated = database();
    addDeposit(simulated, 'DP-SIM', 'pending', { simulationOnly: 1 });
    simulated.prepare("UPDATE deposit_requests SET status = 'approved' WHERE id = 'DP-SIM'").run();
    expect(balance(simulated)).toBe(0);
    expect(simulated.prepare('SELECT COUNT(*) AS count FROM wallet_transactions').get()?.count).toBe(0);

    const demo = database();
    addDeposit(demo, 'DP-DEMO', 'pending', { walletKind: 'demo' });
    demo.prepare("UPDATE deposit_requests SET status = 'approved' WHERE id = 'DP-DEMO'").run();
    expect(demo.prepare('SELECT COUNT(*) AS count FROM wallet_transactions').get()?.count).toBe(0);

    const low = database();
    addDeposit(low, 'DP-LOW', 'pending', { amountSantim: 4999 });
    low.prepare("UPDATE deposit_requests SET status = 'approved' WHERE id = 'DP-LOW'").run();
    expect(balance(low)).toBe(0);
    expect(low.prepare('SELECT COUNT(*) AS count FROM wallet_transactions').get()?.count).toBe(0);
  });
});
