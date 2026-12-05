/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CHECKER_SETTINGS,
  evaluateReceipt,
  parseCheckerSettingsInput,
  runDepositCheck,
  type CheckerSettings,
} from './deposit-checker';
import {
  extractReceiptUrl,
  normalizeAmountSantim,
  normalizePhone,
  parseReceiptDate,
  parseReceiptHtml,
  validateReceiptUrl,
  type ParsedReceipt,
} from './receipt-parser';
import { notifyNewDeposit, type DepositNotice } from './deposit-notifications';

const FIXTURES = new URL('./fixtures/receipts/', import.meta.url);
const NOW = Date.parse('2026-12-05T12:00:00+03:00');
const RECEIPT_HOSTS = ['transactioninfo.ethiotelecom.et'];

function fixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), 'utf8');
}

function settings(overrides: Partial<CheckerSettings> = {}): CheckerSettings {
  return {
    ...DEFAULT_CHECKER_SETTINGS,
    receivingAccounts: ['0911111111'],
    allowedReceiptHosts: RECEIPT_HOSTS,
    ...overrides,
  };
}

function smsWith(url: string | null, reference = 'FT2512345678'): string {
  return `Dear customer, you have transferred ETB 500.00 to DIRE BET. Trans ID: ${reference} on 2026-12-05 10:30:00. Completed.${url ? ` Receipt: ${url}` : ''}`;
}

type StoredDeposit = {
  id: string; user_id: number; provider: 'telebirr' | 'ebirr'; amount_santim: number;
  provider_reference: string | null; status: string; verification_status: string; created_at: string;
  confirmation_sms_ciphertext: string | null; sender_phone_ciphertext: string | null;
  wallet_kind: string; simulation_only: number; first_name: string; username: string | null; web_username: string | null;
};

class FakeDb {
  deposit: StoredDeposit = {
    id: 'DP-TEST-1', user_id: 7, provider: 'telebirr', amount_santim: 50_000,
    provider_reference: 'FT2512345678', status: 'pending', verification_status: 'pending_check',
    created_at: '2026-12-05 10:35:00', confirmation_sms_ciphertext: null, sender_phone_ciphertext: null,
    wallet_kind: 'demo', simulation_only: 1, first_name: 'Test', username: null, web_username: 'test_player',
  };
  mode: 'off' | 'shadow' | 'auto' = 'shadow';
  referenceUsed = false;
  dailyTotal = 0;
  approvedUpdates = 0;
  verification: Record<string, unknown> | null = null;

  prepare(sql: string) {
    const db = this;
    const statement = {
      sql,
      values: [] as unknown[],
      bind(...values: unknown[]) {
        this.values = values;
        return this;
      },
      async first<T>(): Promise<T | null> {
        if (sql.includes('FROM deposit_checker_settings')) {
          return {
            mode: db.mode,
            max_auto_approve_santim: 50_000,
            daily_user_cap_santim: 100_000,
            window_hours: 24,
            receiving_accounts: '0911111111',
            allowed_receipt_hosts: RECEIPT_HOSTS.join(','),
          } as T;
        }
        if (sql.includes('FROM deposit_requests d JOIN users u')) {
          return db.deposit.id === this.values[0] ? db.deposit as T : null;
        }
        if (sql.includes('FROM deposit_verifications WHERE deposit_id')) {
          return db.verification as T | null;
        }
        if (sql.includes('provider_reference_normalized = ?')) {
          return (db.referenceUsed ? { id: 'DP-OTHER' } : null) as T | null;
        }
        if (sql.includes('COALESCE(SUM(amount_santim), 0)')) {
          return { total: db.dailyTotal } as T;
        }
        return null;
      },
      async run(): Promise<D1Result> {
        if (sql.includes('INSERT INTO deposit_verifications')) {
          const v = this.values;
          db.verification = {
            id: v[0], deposit_id: v[1], provider: v[2], receipt_url: v[3], fetched_at: v[4],
            http_status: v[5], parsed_json: v[6], checks_json: v[7], verdict: v[8],
            reason_codes: v[9], attempts: v[10], raw_excerpt: v[11], created_at: '', updated_at: '',
          };
          return { success: true, meta: { changes: 1 } } as unknown as D1Result;
        }
        if (sql.includes('SET verification_status = ?')) {
          if (['pending', 'needs_info'].includes(db.deposit.status)) {
            db.deposit.verification_status = String(this.values[0]);
            return { success: true, meta: { changes: 1 } } as unknown as D1Result;
          }
          return { success: true, meta: { changes: 0 } } as unknown as D1Result;
        }
        if (sql.includes("SET status = 'approved'")) {
          if (['pending', 'needs_info'].includes(db.deposit.status)) {
            db.deposit.status = 'approved';
            db.deposit.verification_status = 'auto_approved';
            db.approvedUpdates += 1;
            return { success: true, meta: { changes: 1 } } as unknown as D1Result;
          }
          return { success: true, meta: { changes: 0 } } as unknown as D1Result;
        }
        return { success: true, meta: { changes: 1 } } as unknown as D1Result;
      },
      async all<T>(): Promise<D1Result<T>> {
        return { success: true, results: [], meta: { changes: 0 } } as unknown as D1Result<T>;
      },
    };
    return statement;
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

function runEnv(db: FakeDb, extra: Record<string, unknown> = {}) {
  return {
    DB: db.asD1(),
    SESSION_SECRET: 'test-secret',
    TELEGRAM_BOT_TOKEN: undefined,
    ...extra,
  } as never;
}

let telebirr: ParsedReceipt;
let telebirrAmharic: ParsedReceipt;
let ebirr: ParsedReceipt;
let failedReceipt: ParsedReceipt;
let telebirrReal: ParsedReceipt;
let ebirrReal: ParsedReceipt;

beforeAll(async () => {
  telebirr = await parseReceiptHtml(fixture('telebirr-success.html'), 'telebirr');
  telebirrAmharic = await parseReceiptHtml(fixture('telebirr-amharic.html'), 'telebirr');
  ebirr = await parseReceiptHtml(fixture('ebirr-success.html'), 'ebirr');
  failedReceipt = await parseReceiptHtml(fixture('telebirr-failed.html'), 'telebirr');
  telebirrReal = await parseReceiptHtml(fixture('telebirr-real.html'), 'telebirr');
  ebirrReal = await parseReceiptHtml(fixture('ebirr-real-kaafi.html'), 'ebirr');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('receipt parser fixtures', () => {
  it('reads the English telebirr receipt', () => {
    expect(telebirr.recognized).toBe(true);
    expect(telebirr.reference).toBe('FT2512345678');
    expect(telebirr.status).toBe('success');
    expect(telebirr.amountSantim).toBe(50_000);
    expect(telebirr.payerPhone).toBe('0911223344');
    expect(telebirr.receiverPhone).toBe('0911111111');
    expect(telebirr.dateTime).toBe('2026-12-05T07:30:00.000Z');
  });

  it('reads the Amharic telebirr receipt', () => {
    expect(telebirrAmharic.recognized).toBe(true);
    expect(telebirrAmharic.reference).toBe('FT2598765432');
    expect(telebirrAmharic.status).toBe('success');
    expect(telebirrAmharic.amountSantim).toBe(75_000);
    expect(telebirrAmharic.payerPhone).toBe('0912345678');
    expect(telebirrAmharic.receiverPhone).toBe('0911111111');
  });

  it('reads the eBirr receipt and normalises its amount and date', () => {
    expect(ebirr.recognized).toBe(true);
    expect(ebirr.reference).toBe('EB2512345678');
    expect(ebirr.status).toBe('success');
    expect(ebirr.amountSantim).toBe(125_000);
    expect(ebirr.dateTime).toBe('2026-12-05T09:15:00.000Z');
  });

  it('marks a failed receipt as failed', () => {
    expect(failedReceipt.status).toBe('failed');
  });

  it('reads a real telebirr receipt with two-row labels', () => {
    expect(telebirrReal.recognized).toBe(true);
    expect(telebirrReal.reference).toBe('DLTEST1234');
    expect(telebirrReal.status).toBe('success');
    expect(telebirrReal.amountSantim).toBe(3_000);
    expect(telebirrReal.payerName).toBe('Test Payer');
    expect(telebirrReal.receiverName).toBe('Test Receiver');
    expect(telebirrReal.payerPhone).toBe('2519****1111');
    expect(telebirrReal.receiverPhone).toBe('2519****1111');
    expect(telebirrReal.dateTime).toBe('2026-12-04T08:58:58.000Z');
    expect(telebirrReal.serviceFeeSantim).toBe(87);
  });

  it('reads a real eBirr receipt with bilingual labels', () => {
    expect(ebirrReal.recognized).toBe(true);
    expect(ebirrReal.reference).toBe('802900570999');
    expect(ebirrReal.status).toBe('success');
    expect(ebirrReal.amountSantim).toBe(6_000);
    expect(ebirrReal.payerName).toBe('Test Sender');
    expect(ebirrReal.receiverName).toBe('Test Receiver');
    expect(ebirrReal.payerPhone).toBe('251911111111');
    expect(ebirrReal.receiverPhone).toBe('251922222222');
    expect(ebirrReal.dateTime).toBe('2026-12-05T08:18:51.000Z');
    expect(ebirrReal.serviceFeeSantim).toBe(60);
  });

  it('normalises amounts, phones and dates', () => {
    expect(normalizeAmountSantim('ETB 1,250.00')).toBe(125_000);
    expect(normalizeAmountSantim('1.250,50')).toBe(125_050);
    expect(normalizePhone('+251911223344')).toBe('0911223344');
    expect(normalizePhone('911223344')).toBe('0911223344');
    expect(parseReceiptDate('05/12/2026', '10:30')).toBe('2026-12-05T07:30:00.000Z');
  });
});

describe('receipt URL rules', () => {
  it('accepts an allowlisted https receipt host', () => {
    const result = validateReceiptUrl('https://transactioninfo.ethiotelecom.et/receipt/FT1', RECEIPT_HOSTS);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.provider).toBe('telebirr');
  });

  it('rejects http, credentials, IPs, custom ports and unknown hosts', () => {
    expect(validateReceiptUrl('http://transactioninfo.ethiotelecom.et/x', RECEIPT_HOSTS).ok).toBe(false);
    expect(validateReceiptUrl('https://user:pass@transactioninfo.ethiotelecom.et/x', RECEIPT_HOSTS).ok).toBe(false);
    expect(validateReceiptUrl('https://127.0.0.1/x', RECEIPT_HOSTS).ok).toBe(false);
    expect(validateReceiptUrl('https://transactioninfo.ethiotelecom.et:8443/x', RECEIPT_HOSTS).ok).toBe(false);
    expect(validateReceiptUrl('https://evil.example/receipt', RECEIPT_HOSTS).ok).toBe(false);
  });

  it('extracts the first usable link from an SMS', () => {
    expect(extractReceiptUrl('Pay here: https://transactioninfo.ethiotelecom.et/r/1. Thanks')).toBe('https://transactioninfo.ethiotelecom.et/r/1');
    expect(extractReceiptUrl('No link in this message')).toBeNull();
  });

  it('accepts the real eBirr receipt host', () => {
    const result = validateReceiptUrl('https://receipt.ebirr.com/kaafimf/Dmv5jkoS99mE0PP41iBJwA', DEFAULT_CHECKER_SETTINGS.allowedReceiptHosts);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.provider).toBe('ebirr');
  });
});

describe('receipt comparison', () => {
  function evaluate(overrides: {
    receipt?: ParsedReceipt;
    reference?: string | null;
    amountSantim?: number;
    senderPhone?: string | null;
    smsReference?: string | null;
    referenceAlreadyUsed?: boolean;
    dailyAutoApprovedSantim?: number;
    mode?: 'off' | 'shadow' | 'auto';
    now?: number;
    settings?: CheckerSettings;
  } = {}) {
    return evaluateReceipt({
      receipt: overrides.receipt || telebirr,
      submitted: {
        reference: overrides.reference === undefined ? 'FT2512345678' : overrides.reference,
        amountSantim: overrides.amountSantim ?? 50_000,
        senderPhone: overrides.senderPhone === undefined ? '0911223344' : overrides.senderPhone,
        smsReference: overrides.smsReference === undefined ? 'FT2512345678' : overrides.smsReference,
      },
      settings: overrides.settings || settings(),
      referenceAlreadyUsed: overrides.referenceAlreadyUsed || false,
      dailyAutoApprovedSantim: overrides.dailyAutoApprovedSantim || 0,
      mode: overrides.mode || 'shadow',
      now: overrides.now ?? NOW,
    });
  }

  it('passes every hard and soft check for a perfect receipt', () => {
    const result = evaluate();
    expect(result.hardFailures).toEqual([]);
    expect(result.softFailures).toEqual([]);
    expect(result.verdict).toBe('would_auto_approve');
  });

  it('flags a wrong amount', () => {
    expect(evaluate({ amountSantim: 49_900 }).hardFailures).toContain('AMOUNT_MISMATCH');
  });

  it('flags a wrong receiver account', () => {
    expect(evaluate({ settings: settings({ receivingAccounts: ['0999999999'] }) }).hardFailures).toContain('RECEIVER_MISMATCH');
  });

  it('flags an already-used reference', () => {
    expect(evaluate({ referenceAlreadyUsed: true }).hardFailures).toContain('REF_ALREADY_USED');
  });

  it('flags an old receipt', () => {
    expect(evaluate({ now: NOW + 25 * 60 * 60 * 1000 }).hardFailures).toContain('TOO_OLD');
  });

  it('flags a future receipt', () => {
    expect(evaluate({ now: NOW - 2 * 60 * 60 * 1000 }).hardFailures).toContain('DATE_IN_FUTURE');
  });

  it('flags a failed payment', () => {
    expect(evaluate({ receipt: failedReceipt }).hardFailures).toContain('STATUS_NOT_SUCCESS');
  });

  it('enforces both caps in auto mode', () => {
    expect(evaluate({ mode: 'auto', amountSantim: 60_000 }).hardFailures).toContain('AMOUNT_ABOVE_AUTO_CAP');
    expect(evaluate({ mode: 'auto', dailyAutoApprovedSantim: 60_000 }).hardFailures).toContain('DAILY_CAP_REACHED');
  });

  it('keeps sender and SMS reference problems soft', () => {
    const result = evaluate({ senderPhone: '0999999999', smsReference: 'FT0000000000' });
    expect(result.hardFailures).toEqual([]);
    expect(result.softFailures).toContain('SENDER_PHONE_MISMATCH');
    expect(result.softFailures).toContain('SMS_REF_MISMATCH');
    expect(result.verdict).toBe('would_auto_approve');
  });

  it('passes all checks for a real eBirr receipt paid to the platform account', () => {
    const result = evaluate({
      receipt: ebirrReal,
      reference: '802900570999',
      amountSantim: 6_000,
      senderPhone: '0911111111',
      smsReference: '802900570999',
      settings: settings({ receivingAccounts: ['0922222222'] }),
    });
    expect(result.hardFailures).toEqual([]);
    expect(result.softFailures).toEqual([]);
    expect(result.verdict).toBe('would_auto_approve');
  });
});

describe('checker settings validation', () => {
  it('rejects invalid limits and hosts', () => {
    expect(parseCheckerSettingsInput({ mode: 'auto', maxAutoApproveSantim: 0, dailyUserCapSantim: 100, windowHours: 24, receivingAccounts: ['0911111111'], allowedReceiptHosts: RECEIPT_HOSTS }).ok).toBe(false);
    expect(parseCheckerSettingsInput({ mode: 'shadow', maxAutoApproveSantim: 100, dailyUserCapSantim: 50, windowHours: 24, receivingAccounts: ['0911111111'], allowedReceiptHosts: RECEIPT_HOSTS }).ok).toBe(false);
    expect(parseCheckerSettingsInput({ mode: 'shadow', maxAutoApproveSantim: 100, dailyUserCapSantim: 200, windowHours: 24, receivingAccounts: [], allowedReceiptHosts: RECEIPT_HOSTS }).ok).toBe(false);
    expect(parseCheckerSettingsInput({ mode: 'shadow', maxAutoApproveSantim: 100, dailyUserCapSantim: 200, windowHours: 24, receivingAccounts: ['0911111111'], allowedReceiptHosts: ['not a host'] }).ok).toBe(false);
  });

  it('accepts a complete settings object', () => {
    const parsed = parseCheckerSettingsInput({ mode: 'auto', maxAutoApproveSantim: 50_000, dailyUserCapSantim: 100_000, windowHours: 24, receivingAccounts: ['0911111111'], allowedReceiptHosts: ['https://transactioninfo.ethiotelecom.et/'] });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.settings.allowedReceiptHosts).toEqual(RECEIPT_HOSTS);
  });
});

describe('runDepositCheck pipeline', () => {
  it('records a shadow result without crediting', async () => {
    const db = new FakeDb();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(fixture('telebirr-success.html'), { status: 200, headers: { 'content-type': 'text/html' } })));
    const outcome = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW });
    expect(outcome.verdict).toBe('would_auto_approve');
    expect(db.deposit.status).toBe('pending');
    expect(db.deposit.verification_status).toBe('would_auto_approve');
    expect(db.verification?.verdict).toBe('would_auto_approve');
  });

  it('credits exactly once in auto mode', async () => {
    const db = new FakeDb();
    db.mode = 'auto';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(fixture('telebirr-success.html'), { status: 200, headers: { 'content-type': 'text/html' } })));
    const first = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW });
    const second = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW });
    expect(first.verdict).toBe('auto_approved');
    expect(second.verdict).toBe('already_decided');
    expect(db.deposit.status).toBe('approved');
    expect(db.approvedUpdates).toBe(1);
  });

  it('routes a missing link to manual review', async () => {
    const db = new FakeDb();
    const outcome = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith(null), now: NOW });
    expect(outcome.verdict).toBe('needs_review');
    expect(outcome.reasonCodes).toContain('NO_LINK');
    expect(db.deposit.verification_status).toBe('needs_review');
  });

  it('routes a fake receipt host to manual review', async () => {
    const db = new FakeDb();
    const outcome = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://evil.example/receipt'), now: NOW });
    expect(outcome.verdict).toBe('needs_review');
    expect(outcome.reasonCodes).toContain('LINK_NOT_ALLOWED');
  });

  it('retries a failing receipt site three times, then asks for review', async () => {
    const db = new FakeDb();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const first = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW });
    const second = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW });
    const third = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW });
    expect(first.verdict).toBe('retry');
    expect(second.verdict).toBe('retry');
    expect(third.verdict).toBe('needs_review');
    expect(third.reasonCodes).toContain('FETCH_FAILED');
    expect(db.verification?.attempts).toBe(3);
  });

  it('routes an unrecognised receipt page to manual review', async () => {
    const db = new FakeDb();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html><body><h1>Hello</h1></body></html>', { status: 200, headers: { 'content-type': 'text/html' } })));
    const outcome = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW });
    expect(outcome.verdict).toBe('needs_review');
    expect(outcome.reasonCodes).toContain('PARSE_FAILED');
  });

  it('never auto-approves while the checker is off, even when forced', async () => {
    const db = new FakeDb();
    db.mode = 'off';
    const skipped = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW });
    expect(skipped.verdict).toBe('skipped');
    expect(db.deposit.status).toBe('pending');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(fixture('telebirr-success.html'), { status: 200, headers: { 'content-type': 'text/html' } })));
    const forced = await runDepositCheck(runEnv(db), db.deposit.id, { smsText: smsWith('https://transactioninfo.ethiotelecom.et/receipt/FT2512345678'), now: NOW, force: true });
    expect(forced.verdict).toBe('would_auto_approve');
    expect(db.deposit.status).toBe('pending');
  });
});

describe('deposit notifications', () => {
  const notice: DepositNotice = {
    depositId: 'DP-TEST-1', userId: 7, player: '@test_player', amountSantim: 50_000,
    provider: 'telebirr', reference: 'FT2512345678', createdAt: '2026-12-05T10:35:00.000Z',
  };
  const env = {
    TELEGRAM_BOT_TOKEN: 'token',
    SUPER_ADMIN_TELEGRAM_ID: '123',
    NOTIFY_CHAT_IDS: '456',
    PUBLIC_ORIGIN: 'https://dire-bet.test',
  };

  it('sends buttons to admins and plain text to notify-only recipients', async () => {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    await notifyNewDeposit(env, notice, 'shadow', async (_token, method, body) => {
      calls.push({ method, body: body as Record<string, unknown> });
      return {};
    });
    expect(calls).toHaveLength(2);
    const admin = calls.find((call) => call.body.chat_id === 123);
    const notify = calls.find((call) => call.body.chat_id === 456);
    expect(admin?.body.reply_markup).toBeTruthy();
    expect(JSON.stringify(admin?.body.reply_markup)).toContain('dep:approve:DP-TEST-1');
    expect(notify?.body.reply_markup).toBeUndefined();
    expect(String(notify?.body.text)).not.toContain('@test_player');
  });

  it('swallows Telegram failures without affecting the deposit', async () => {
    await expect(notifyNewDeposit(env, notice, 'shadow', async () => { throw new Error('Telegram down'); })).resolves.toBeUndefined();
  });
});
