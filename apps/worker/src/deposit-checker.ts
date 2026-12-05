import { parseTransactionSms } from '@dire-bet/shared';
import {
  notifyAutoApproved,
  notifyNeedsReview,
  type CheckLine,
  type CheckNotice,
  type DepositNotice,
  type DepositNotificationEnv,
} from './deposit-notifications';
import {
  extractReceiptUrl,
  fetchReceiptPage,
  normalizeReference,
  parseReceiptHtml,
  phonesMatch,
  safeHtmlExcerpt,
  validateReceiptUrl,
  type ParsedReceipt,
  type ReceiptProviderId,
} from './receipt-parser';

export type CheckerMode = 'off' | 'shadow' | 'auto';

export type CheckerSettings = {
  mode: CheckerMode;
  maxAutoApproveSantim: number;
  dailyUserCapSantim: number;
  windowHours: number;
  receivingAccounts: string[];
  allowedReceiptHosts: string[];
};

export type CheckerEnv = DepositNotificationEnv & {
  DB: D1Database;
  SESSION_SECRET?: string;
};

export type DepositRow = {
  id: string;
  user_id: number;
  provider: 'telebirr' | 'ebirr';
  amount_santim: number;
  provider_reference: string | null;
  status: string;
  verification_status: string;
  created_at: string;
  confirmation_sms_ciphertext: string | null;
  sender_phone_ciphertext: string | null;
  wallet_kind: string;
  simulation_only: number;
  first_name: string;
  username: string | null;
  web_username: string | null;
};

export type VerificationRecord = {
  id: string;
  deposit_id: string;
  provider: string;
  receipt_url: string | null;
  fetched_at: string | null;
  http_status: number | null;
  parsed_json: string | null;
  checks_json: string | null;
  verdict: string;
  reason_codes: string | null;
  attempts: number;
  raw_excerpt: string | null;
  created_at: string;
  updated_at: string;
};

export type RunCheckOutcome = {
  ok: boolean;
  verdict: 'auto_approved' | 'would_auto_approve' | 'needs_review' | 'retry' | 'skipped' | 'already_decided' | 'error';
  reasonCodes: string[];
  parsed?: ParsedReceipt | null;
  receiptUrl?: string | null;
  error?: string;
};

export type ReceiptEvaluationInput = {
  receipt: ParsedReceipt;
  submitted: {
    reference: string | null;
    amountSantim: number;
    senderPhone: string | null;
    smsReference: string | null;
  };
  settings: CheckerSettings;
  referenceAlreadyUsed: boolean;
  dailyAutoApprovedSantim: number;
  mode: CheckerMode;
  now?: number;
};

export type ReceiptEvaluation = {
  checks: CheckLine[];
  hardFailures: string[];
  softFailures: string[];
  verdict: 'would_auto_approve' | 'needs_review';
};

export const DEFAULT_CHECKER_SETTINGS: CheckerSettings = {
  mode: 'shadow',
  maxAutoApproveSantim: 50_000,
  dailyUserCapSantim: 100_000,
  windowHours: 24,
  receivingAccounts: [],
  allowedReceiptHosts: ['transactioninfo.ethiotelecom.et', 'receipt.ebirr.com'],
};

const MAX_RECEIVING_ACCOUNTS = 20;
const MAX_ALLOWED_HOSTS = 10;

function clampInt(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) return fallback;
  return Math.min(Math.max(number, minimum), maximum);
}

function splitList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  if (typeof value === 'string') return value.split(',');
  return [];
}

function cleanAccounts(value: unknown, fallback: string[] = []): string[] {
  const list = splitList(value)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => item.replace(/\s+/g, ' ').slice(0, 64));
  const unique = [...new Set(list)];
  return unique.length ? unique.slice(0, MAX_RECEIVING_ACCOUNTS) : fallback;
}

function cleanHosts(value: unknown, fallback: string[] = DEFAULT_CHECKER_SETTINGS.allowedReceiptHosts): string[] {
  const list = splitList(value)
    .map((item) => item.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/\.$/, ''))
    .filter(Boolean);
  const unique = [...new Set(list)];
  return unique.length ? unique.slice(0, MAX_ALLOWED_HOSTS) : fallback;
}

export async function loadCheckerSettings(env: Pick<CheckerEnv, 'DB'>): Promise<CheckerSettings> {
  try {
    const row = await env.DB.prepare(`SELECT mode, max_auto_approve_santim, daily_user_cap_santim, window_hours,
      receiving_accounts, allowed_receipt_hosts FROM deposit_checker_settings WHERE id = 1`)
      .first<{
        mode: string | null;
        max_auto_approve_santim: number | null;
        daily_user_cap_santim: number | null;
        window_hours: number | null;
        receiving_accounts: string | null;
        allowed_receipt_hosts: string | null;
      }>();
    if (!row) return { ...DEFAULT_CHECKER_SETTINGS, receivingAccounts: [], allowedReceiptHosts: [...DEFAULT_CHECKER_SETTINGS.allowedReceiptHosts] };
    return {
      mode: row.mode === 'off' || row.mode === 'auto' ? row.mode : 'shadow',
      maxAutoApproveSantim: clampInt(row.max_auto_approve_santim, DEFAULT_CHECKER_SETTINGS.maxAutoApproveSantim, 1, 10_000_000),
      dailyUserCapSantim: clampInt(row.daily_user_cap_santim, DEFAULT_CHECKER_SETTINGS.dailyUserCapSantim, 1, 100_000_000),
      windowHours: clampInt(row.window_hours, DEFAULT_CHECKER_SETTINGS.windowHours, 1, 168),
      receivingAccounts: cleanAccounts(row.receiving_accounts),
      allowedReceiptHosts: cleanHosts(row.allowed_receipt_hosts),
    };
  } catch {
    return { ...DEFAULT_CHECKER_SETTINGS, receivingAccounts: [], allowedReceiptHosts: [...DEFAULT_CHECKER_SETTINGS.allowedReceiptHosts] };
  }
}

export function parseCheckerSettingsInput(input: unknown): { ok: true; settings: CheckerSettings } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Checker settings are missing.' };
  const row = input as Record<string, unknown>;
  const mode = row.mode;
  if (mode !== 'off' && mode !== 'shadow' && mode !== 'auto') return { ok: false, error: 'Choose off, shadow or auto mode.' };
  const maxAutoApproveSantim = Number(row.maxAutoApproveSantim);
  const dailyUserCapSantim = Number(row.dailyUserCapSantim);
  const windowHours = Number(row.windowHours);
  if (!Number.isSafeInteger(maxAutoApproveSantim) || maxAutoApproveSantim < 1 || maxAutoApproveSantim > 10_000_000) {
    return { ok: false, error: 'The per-deposit automatic limit must be between 1 and 10,000,000 santim.' };
  }
  if (!Number.isSafeInteger(dailyUserCapSantim) || dailyUserCapSantim < maxAutoApproveSantim || dailyUserCapSantim > 100_000_000) {
    return { ok: false, error: 'The daily automatic limit must be at least the per-deposit limit and no more than 100,000,000 santim.' };
  }
  if (!Number.isSafeInteger(windowHours) || windowHours < 1 || windowHours > 168) {
    return { ok: false, error: 'The receipt time window must be between 1 and 168 hours.' };
  }
  const rawAccounts = splitList(row.receivingAccounts).map((item) => item.trim()).filter(Boolean);
  if (rawAccounts.length === 0) return { ok: false, error: 'Add at least one platform receiving account.' };
  if (rawAccounts.length > MAX_RECEIVING_ACCOUNTS || rawAccounts.some((item) => item.length > 64 || /[\r\n]/.test(item))) {
    return { ok: false, error: 'Use at most 20 receiving accounts, each under 64 characters.' };
  }
  const rawHosts = splitList(row.allowedReceiptHosts).map((item) => item.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]).filter(Boolean);
  if (rawHosts.length === 0) return { ok: false, error: 'Add at least one allowed receipt host.' };
  if (rawHosts.length > MAX_ALLOWED_HOSTS || rawHosts.some((host) => !/^[a-z0-9.*-]+$/.test(host) || !host.includes('.'))) {
    return { ok: false, error: 'Allowed hosts must be plain hostnames such as transactioninfo.ethiotelecom.et.' };
  }
  return {
    ok: true,
    settings: {
      mode,
      maxAutoApproveSantim,
      dailyUserCapSantim,
      windowHours,
      receivingAccounts: [...new Set(rawAccounts.map((item) => item.replace(/\s+/g, ' ').slice(0, 64)))],
      allowedReceiptHosts: [...new Set(rawHosts)],
    },
  };
}

export async function saveCheckerSettings(env: Pick<CheckerEnv, 'DB'>, settings: CheckerSettings, adminId: string): Promise<void> {
  await env.DB.prepare(`INSERT INTO deposit_checker_settings
    (id, mode, max_auto_approve_santim, daily_user_cap_santim, window_hours, receiving_accounts, allowed_receipt_hosts, updated_at, updated_by)
    VALUES (1, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)
    ON CONFLICT(id) DO UPDATE SET
      mode = excluded.mode,
      max_auto_approve_santim = excluded.max_auto_approve_santim,
      daily_user_cap_santim = excluded.daily_user_cap_santim,
      window_hours = excluded.window_hours,
      receiving_accounts = excluded.receiving_accounts,
      allowed_receipt_hosts = excluded.allowed_receipt_hosts,
      updated_at = CURRENT_TIMESTAMP,
      updated_by = excluded.updated_by`)
    .bind(
      settings.mode,
      settings.maxAutoApproveSantim,
      settings.dailyUserCapSantim,
      settings.windowHours,
      settings.receivingAccounts.join(','),
      settings.allowedReceiptHosts.join(','),
      adminId,
    )
    .run();
}

function checkLine(
  code: string,
  type: 'hard' | 'soft',
  pass: boolean,
  expected: string | null,
  found: string | null,
  label: string,
): CheckLine {
  return { code, type, pass, expected, found, label };
}

function amountText(santim: number | null): string | null {
  return santim === null ? null : `${(santim / 100).toFixed(2)} Birr`;
}

export function evaluateReceipt(input: ReceiptEvaluationInput): ReceiptEvaluation {
  const { receipt, submitted, settings } = input;
  const now = input.now ?? Date.now();
  const checks: CheckLine[] = [];

  const submittedRef = normalizeReference(submitted.reference);
  const receiptRef = normalizeReference(receipt.reference);
  checks.push(checkLine(
    'REF_MATCH', 'hard', Boolean(submittedRef && receiptRef && submittedRef === receiptRef),
    submittedRef || 'a typed or SMS reference', receiptRef || 'not found on receipt', 'Transaction reference matches',
  ));

  checks.push(checkLine(
    'STATUS_NOT_SUCCESS', 'hard', receipt.status === 'success',
    'successful payment', receipt.statusText || receipt.status, 'Payment status is successful',
  ));

  checks.push(checkLine(
    'AMOUNT_MISMATCH', 'hard', receipt.amountSantim !== null && receipt.amountSantim === submitted.amountSantim,
    amountText(submitted.amountSantim), amountText(receipt.amountSantim) || 'not found on receipt', 'Amount matches',
  ));

  const receiverFound = receipt.receiverPhone || receipt.receiverName;
  const receiverPass = settings.receivingAccounts.length > 0
    && Boolean(receipt.receiverPhone)
    && settings.receivingAccounts.some((account) => phonesMatch(receipt.receiverPhone, account));
  checks.push(checkLine(
    'RECEIVER_MISMATCH', 'hard', receiverPass,
    settings.receivingAccounts.join(', ') || 'no platform account configured', receiverFound || 'not found on receipt',
    'Receiving account is one of ours',
  ));

  const receiptTime = receipt.dateTime ? Date.parse(receipt.dateTime) : Number.NaN;
  const earliest = now - settings.windowHours * 60 * 60 * 1000;
  const latest = now + 5 * 60 * 1000;
  const datePass = Number.isFinite(receiptTime) && receiptTime >= earliest && receiptTime <= latest;
  const dateCode = Number.isFinite(receiptTime) && receiptTime > latest ? 'DATE_IN_FUTURE' : 'TOO_OLD';
  checks.push(checkLine(
    dateCode, 'hard', datePass,
    `between ${settings.windowHours} hours ago and now`, receipt.dateTime || receipt.dateText || 'not found on receipt',
    datePass ? 'Receipt is inside the time window' : dateCode === 'DATE_IN_FUTURE' ? 'Receipt date is not in the future' : 'Receipt is inside the time window',
  ));

  checks.push(checkLine(
    'REF_ALREADY_USED', 'hard', !input.referenceAlreadyUsed,
    'a reference that has never been used', input.referenceAlreadyUsed ? 'already used by another deposit' : 'not used before',
    'Reference has not been used before',
  ));

  if (input.mode === 'auto') {
    checks.push(checkLine(
      'AMOUNT_ABOVE_AUTO_CAP', 'hard', submitted.amountSantim <= settings.maxAutoApproveSantim,
      `at most ${amountText(settings.maxAutoApproveSantim)}`, amountText(submitted.amountSantim), 'Amount is inside the auto-approval limit',
    ));
    checks.push(checkLine(
      'DAILY_CAP_REACHED', 'hard', input.dailyAutoApprovedSantim + submitted.amountSantim <= settings.dailyUserCapSantim,
      `at most ${amountText(settings.dailyUserCapSantim)} auto-approved today`,
      `${amountText(input.dailyAutoApprovedSantim)} already auto-approved today`, 'Player is inside the daily auto-approval limit',
    ));
  }

  const senderPass = Boolean(submitted.senderPhone && receipt.payerPhone && phonesMatch(submitted.senderPhone, receipt.payerPhone));
  checks.push(checkLine(
    'SENDER_PHONE_MISMATCH', 'soft', senderPass,
    submitted.senderPhone || 'sender phone not provided', receipt.payerPhone || 'not found on receipt', 'Sender phone matches (soft check)',
  ));

  const smsRef = normalizeReference(submitted.smsReference);
  const smsRefPass = Boolean(smsRef && submittedRef && smsRef === submittedRef);
  checks.push(checkLine(
    'SMS_REF_MISMATCH', 'soft', smsRefPass,
    smsRef || 'reference not found in SMS', submittedRef || 'reference not typed', 'SMS reference matches the typed reference (soft check)',
  ));

  const hardFailures = checks.filter((check) => check.type === 'hard' && !check.pass).map((check) => check.code);
  const softFailures = checks.filter((check) => check.type === 'soft' && !check.pass).map((check) => check.code);
  return {
    checks,
    hardFailures,
    softFailures,
    verdict: hardFailures.length === 0 ? 'would_auto_approve' : 'needs_review',
  };
}

function playerName(row: DepositRow): string {
  return row.web_username || (row.username ? `@${row.username}` : row.first_name);
}

export function depositNotice(row: DepositRow): DepositNotice {
  return {
    depositId: row.id,
    userId: row.user_id,
    player: playerName(row),
    amountSantim: row.amount_santim,
    provider: row.provider,
    reference: row.provider_reference,
    createdAt: row.created_at,
  };
}

function checkNotice(row: DepositRow, receiptUrl: string | null, checks: CheckLine[], reasonCodes: string[]): CheckNotice {
  return {
    ...depositNotice(row),
    receiptUrl,
    checks,
    reasonCodes,
  };
}

async function loadDepositRow(env: Pick<CheckerEnv, 'DB'>, depositId: string): Promise<DepositRow | null> {
  return env.DB.prepare(`SELECT d.id, d.user_id, d.provider, d.amount_santim, d.provider_reference, d.status,
    d.verification_status, d.created_at, d.confirmation_sms_ciphertext, d.sender_phone_ciphertext,
    d.wallet_kind, d.simulation_only, u.first_name, u.username, u.web_username
    FROM deposit_requests d JOIN users u ON u.id = d.user_id WHERE d.id = ?`)
    .bind(depositId)
    .first<DepositRow>();
}

async function loadVerification(env: Pick<CheckerEnv, 'DB'>, depositId: string): Promise<VerificationRecord | null> {
  return env.DB.prepare(`SELECT id, deposit_id, provider, receipt_url, fetched_at, http_status, parsed_json, checks_json,
    verdict, reason_codes, attempts, raw_excerpt, created_at, updated_at
    FROM deposit_verifications WHERE deposit_id = ?`)
    .bind(depositId)
    .first<VerificationRecord>();
}

type VerificationWrite = {
  provider: ReceiptProviderId | string;
  receiptUrl: string | null;
  fetchedAt: string | null;
  httpStatus: number | null;
  parsed: ParsedReceipt | null;
  checks: CheckLine[];
  verdict: string;
  reasonCodes: string[];
  attempts: number;
  rawExcerpt: string | null;
};

async function writeVerification(env: Pick<CheckerEnv, 'DB'>, depositId: string, write: VerificationWrite): Promise<void> {
  await env.DB.prepare(`INSERT INTO deposit_verifications
    (id, deposit_id, provider, receipt_url, fetched_at, http_status, parsed_json, checks_json, verdict, reason_codes, attempts, raw_excerpt, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(deposit_id) DO UPDATE SET
      provider = excluded.provider,
      receipt_url = excluded.receipt_url,
      fetched_at = excluded.fetched_at,
      http_status = excluded.http_status,
      parsed_json = excluded.parsed_json,
      checks_json = excluded.checks_json,
      verdict = excluded.verdict,
      reason_codes = excluded.reason_codes,
      attempts = excluded.attempts,
      raw_excerpt = excluded.raw_excerpt,
      updated_at = CURRENT_TIMESTAMP`)
    .bind(
      crypto.randomUUID(),
      depositId,
      write.provider,
      write.receiptUrl,
      write.fetchedAt,
      write.httpStatus,
      write.parsed ? JSON.stringify(write.parsed) : null,
      JSON.stringify(write.checks),
      write.verdict,
      write.reasonCodes.length ? JSON.stringify(write.reasonCodes) : null,
      write.attempts,
      write.rawExcerpt,
    )
    .run();
}

async function markDepositVerification(
  env: Pick<CheckerEnv, 'DB'>,
  depositId: string,
  verificationStatus: string,
): Promise<void> {
  await env.DB.prepare(`UPDATE deposit_requests SET verification_status = ?
    WHERE id = ? AND status IN ('pending','needs_info')`)
    .bind(verificationStatus, depositId)
    .run();
}

async function referenceUsed(env: Pick<CheckerEnv, 'DB'>, reference: string, depositId: string): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT id FROM deposit_requests
    WHERE id != ? AND (provider_reference_normalized = ? OR upper(trim(provider_reference)) = ?) LIMIT 1`)
    .bind(depositId, reference, reference)
    .first<{ id: string }>();
  return Boolean(row);
}

async function dailyAutoApprovedSantim(env: Pick<CheckerEnv, 'DB'>, row: DepositRow): Promise<number> {
  const result = await env.DB.prepare(`SELECT COALESCE(SUM(amount_santim), 0) AS total FROM deposit_requests
    WHERE user_id = ? AND wallet_kind = ? AND simulation_only = ? AND status = 'approved'
      AND COALESCE(decided_by, '') = 'auto'
      AND date(COALESCE(decided_at, reviewed_at, created_at)) = date('now')`)
    .bind(row.user_id, row.wallet_kind, row.simulation_only)
    .first<{ total: number | null }>();
  return Number(result?.total || 0);
}

async function decryptProtected(env: Pick<CheckerEnv, 'SESSION_SECRET'>, ciphertext: string | null): Promise<string | null> {
  if (!ciphertext || !env.SESSION_SECRET) return null;
  try {
    const normalized = ciphertext.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
    const packed = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    if (packed.byteLength < 29) return null;
    const encoder = new TextEncoder();
    const keyMaterial = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`dire-bet-contact-v1:${env.SESSION_SECRET}`)));
    const copy = new Uint8Array(keyMaterial.length);
    copy.set(keyMaterial);
    const key = await crypto.subtle.importKey('raw', copy, { name: 'AES-GCM' }, false, ['decrypt']);
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: packed.slice(0, 12) }, key, packed.slice(12));
    return new TextDecoder().decode(clear);
  } catch { return null; }
}

type FinishInput = {
  provider: ReceiptProviderId | string;
  receiptUrl: string | null;
  fetchedAt: string | null;
  httpStatus: number | null;
  parsed: ParsedReceipt | null;
  checks: CheckLine[];
  reasonCodes: string[];
  attempts: number;
  rawExcerpt: string | null;
  notify: boolean;
  shadow?: boolean;
};

async function finishNeedsReview(
  env: CheckerEnv,
  row: DepositRow,
  input: FinishInput,
): Promise<RunCheckOutcome> {
  await writeVerification(env, row.id, {
    provider: input.provider,
    receiptUrl: input.receiptUrl,
    fetchedAt: input.fetchedAt,
    httpStatus: input.httpStatus,
    parsed: input.parsed,
    checks: input.checks,
    verdict: 'needs_review',
    reasonCodes: input.reasonCodes,
    attempts: input.attempts,
    rawExcerpt: input.rawExcerpt,
  });
  await markDepositVerification(env, row.id, 'needs_review');
  if (input.notify) {
    await notifyNeedsReview(env, checkNotice(row, input.receiptUrl, input.checks, input.reasonCodes), { shadow: input.shadow });
  }
  return {
    ok: true,
    verdict: 'needs_review',
    reasonCodes: input.reasonCodes,
    parsed: input.parsed,
    receiptUrl: input.receiptUrl,
  };
}

async function finishFetchRetry(
  env: CheckerEnv,
  row: DepositRow,
  input: { provider: ReceiptProviderId | string; receiptUrl: string | null; httpStatus: number | null; attempts: number; detail: string },
): Promise<RunCheckOutcome> {
  await writeVerification(env, row.id, {
    provider: input.provider,
    receiptUrl: input.receiptUrl,
    fetchedAt: new Date().toISOString(),
    httpStatus: input.httpStatus,
    parsed: null,
    checks: [checkLine('FETCH_FAILED', 'hard', false, 'an open receipt page', input.detail, 'Receipt page opens')],
    verdict: 'retry',
    reasonCodes: ['FETCH_FAILED'],
    attempts: input.attempts,
    rawExcerpt: null,
  });
  await markDepositVerification(env, row.id, 'pending_check');
  return { ok: false, verdict: 'retry', reasonCodes: ['FETCH_FAILED'], error: input.detail };
}

export async function runDepositCheck(
  env: CheckerEnv,
  depositId: string,
  options: { force?: boolean; notify?: boolean; smsText?: string; now?: number } = {},
): Promise<RunCheckOutcome> {
  const notify = options.notify !== false;
  try {
    const settings = await loadCheckerSettings(env);
    if (settings.mode === 'off' && !options.force) {
      await markDepositVerification(env, depositId, 'not_checked');
      return { ok: true, verdict: 'skipped', reasonCodes: ['NOT_CHECKED'] };
    }
    const row = await loadDepositRow(env, depositId);
    if (!row) return { ok: false, verdict: 'error', reasonCodes: ['CHECK_ERROR'], error: 'Deposit not found.' };
    if (!options.force && !['pending', 'needs_info'].includes(row.status)) {
      return { ok: true, verdict: 'already_decided', reasonCodes: [] };
    }
    const existing = await loadVerification(env, depositId);
    const attempts = options.force ? 1 : (existing?.attempts || 0) + 1;
    const mode: CheckerMode = settings.mode === 'off' ? 'shadow' : settings.mode;
    const smsText = options.smsText ?? await decryptProtected(env, row.confirmation_sms_ciphertext);
    const senderPhone = await decryptProtected(env, row.sender_phone_ciphertext);
    if (!smsText) {
      return await finishNeedsReview(env, row, {
        provider: row.provider,
        receiptUrl: null,
        fetchedAt: null,
        httpStatus: null,
        parsed: null,
        checks: [checkLine('CHECK_ERROR', 'hard', false, 'a readable payment SMS', 'the saved SMS could not be opened', 'Payment SMS is readable')],
        reasonCodes: ['CHECK_ERROR'],
        attempts,
        rawExcerpt: null,
        notify,
      });
    }

    const extractedSms = parseTransactionSms(smsText, row.provider);
    const receiptUrl = extractReceiptUrl(smsText);
    const validation = validateReceiptUrl(receiptUrl, settings.allowedReceiptHosts);
    if (!validation.ok) {
      return await finishNeedsReview(env, row, {
        provider: row.provider,
        receiptUrl,
        fetchedAt: null,
        httpStatus: null,
        parsed: null,
        checks: [checkLine(
          validation.reason, 'hard', false,
          'an https link from an approved receipt host', receiptUrl || 'no link found', validation.detail,
        )],
        reasonCodes: [validation.reason],
        attempts,
        rawExcerpt: null,
        notify,
      });
    }

    const fetched = await fetchReceiptPage(validation.url, settings.allowedReceiptHosts);
    if (!fetched.ok) {
      if (attempts < 3 && !options.force) {
        return await finishFetchRetry(env, row, {
          provider: validation.provider,
          receiptUrl: validation.url.toString(),
          httpStatus: fetched.httpStatus,
          attempts,
          detail: fetched.detail,
        });
      }
      return await finishNeedsReview(env, row, {
        provider: validation.provider,
        receiptUrl: validation.url.toString(),
        fetchedAt: new Date().toISOString(),
        httpStatus: fetched.httpStatus,
        parsed: null,
        checks: [checkLine('FETCH_FAILED', 'hard', false, 'an open receipt page', fetched.detail, 'Receipt page opens')],
        reasonCodes: ['FETCH_FAILED'],
        attempts,
        rawExcerpt: null,
        notify,
      });
    }

    const parsed = await parseReceiptHtml(fetched.html, validation.provider);
    if (!parsed.recognized) {
      return await finishNeedsReview(env, row, {
        provider: validation.provider,
        receiptUrl: fetched.finalUrl,
        fetchedAt: new Date().toISOString(),
        httpStatus: fetched.httpStatus,
        parsed,
        checks: [checkLine('PARSE_FAILED', 'hard', false, 'a recognised receipt page', 'the page layout was not recognised', 'Receipt page is recognised')],
        reasonCodes: ['PARSE_FAILED'],
        attempts,
        rawExcerpt: safeHtmlExcerpt(fetched.html),
        notify,
      });
    }

    const parsedReference = normalizeReference(parsed.reference);
    const used = parsedReference ? await referenceUsed(env, parsedReference, row.id) : false;
    const dailyTotal = mode === 'auto' ? await dailyAutoApprovedSantim(env, row) : 0;
    const evaluation = evaluateReceipt({
      receipt: parsed,
      submitted: {
        reference: row.provider_reference,
        amountSantim: row.amount_santim,
        senderPhone,
        smsReference: extractedSms?.reference || null,
      },
      settings,
      referenceAlreadyUsed: used,
      dailyAutoApprovedSantim: dailyTotal,
      mode,
      now: options.now,
    });

    if (evaluation.hardFailures.length > 0) {
      return await finishNeedsReview(env, row, {
        provider: validation.provider,
        receiptUrl: fetched.finalUrl,
        fetchedAt: new Date().toISOString(),
        httpStatus: fetched.httpStatus,
        parsed,
        checks: evaluation.checks,
        reasonCodes: evaluation.hardFailures,
        attempts,
        rawExcerpt: null,
        notify,
      });
    }

    if (mode === 'shadow') {
      await writeVerification(env, row.id, {
        provider: validation.provider,
        receiptUrl: fetched.finalUrl,
        fetchedAt: new Date().toISOString(),
        httpStatus: fetched.httpStatus,
        parsed,
        checks: evaluation.checks,
        verdict: 'would_auto_approve',
        reasonCodes: evaluation.softFailures,
        attempts,
        rawExcerpt: null,
      });
      await markDepositVerification(env, row.id, 'would_auto_approve');
      if (notify) {
        await notifyNeedsReview(env, checkNotice(row, fetched.finalUrl, evaluation.checks, evaluation.softFailures), { shadow: true });
      }
      return { ok: true, verdict: 'would_auto_approve', reasonCodes: evaluation.softFailures, parsed, receiptUrl: fetched.finalUrl };
    }

    const decisionNote = `Automatic receipt check passed (${settings.receivingAccounts.join(', ')})`;
    const update = await env.DB.prepare(`UPDATE deposit_requests
      SET status = 'approved', verification_status = 'auto_approved', decided_by = 'auto',
        decided_at = CURRENT_TIMESTAMP, decision_note = ?, reviewed_by = 'system:auto-checker', reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status IN ('pending','needs_info')`)
      .bind(decisionNote, row.id)
      .run();
    if (!update.meta.changes) {
      return { ok: true, verdict: 'already_decided', reasonCodes: [], parsed, receiptUrl: fetched.finalUrl };
    }
    await writeVerification(env, row.id, {
      provider: validation.provider,
      receiptUrl: fetched.finalUrl,
      fetchedAt: new Date().toISOString(),
      httpStatus: fetched.httpStatus,
      parsed,
      checks: evaluation.checks,
      verdict: 'auto_approved',
      reasonCodes: evaluation.softFailures,
      attempts,
      rawExcerpt: null,
    });
    if (notify) {
      await notifyAutoApproved(env, checkNotice(row, fetched.finalUrl, evaluation.checks, evaluation.softFailures));
    }
    return { ok: true, verdict: 'auto_approved', reasonCodes: evaluation.softFailures, parsed, receiptUrl: fetched.finalUrl };
  } catch (cause) {
    console.warn(`Deposit check ${depositId} failed:`, cause instanceof Error ? cause.message : 'unknown error');
    return { ok: false, verdict: 'error', reasonCodes: ['CHECK_ERROR'], error: 'The checker could not finish.' };
  }
}

export async function runPendingDepositChecks(env: CheckerEnv): Promise<number> {
  try {
    const settings = await loadCheckerSettings(env);
    if (settings.mode === 'off') return 0;
    const rows = await env.DB.prepare(`SELECT d.id FROM deposit_requests d
      LEFT JOIN deposit_verifications v ON v.deposit_id = d.id
      WHERE d.verification_status = 'pending_check' AND d.status IN ('pending','needs_info')
        AND COALESCE(v.attempts, 0) < 3
        AND (v.updated_at IS NULL OR v.updated_at <= datetime('now', '-1 minute'))
      ORDER BY d.created_at ASC LIMIT 8`)
      .all<{ id: string }>();
    let checked = 0;
    for (const row of rows.results) {
      await runDepositCheck(env, row.id).catch(() => undefined);
      checked += 1;
    }
    return checked;
  } catch {
    return 0;
  }
}

export type ReceiptTestResult = {
  ok: boolean;
  provider?: ReceiptProviderId;
  url?: string;
  httpStatus?: number | null;
  parsed?: ParsedReceipt;
  excerpt?: string | null;
  reasonCodes?: string[];
  error?: string;
};

export async function testReceiptLink(env: CheckerEnv, rawUrl: string): Promise<ReceiptTestResult> {
  const settings = await loadCheckerSettings(env);
  const validation = validateReceiptUrl(rawUrl, settings.allowedReceiptHosts);
  if (!validation.ok) return { ok: false, reasonCodes: [validation.reason], error: validation.detail };
  const fetched = await fetchReceiptPage(validation.url, settings.allowedReceiptHosts);
  if (!fetched.ok) return { ok: false, url: validation.url.toString(), httpStatus: fetched.httpStatus, reasonCodes: ['FETCH_FAILED'], error: fetched.detail };
  const parsed = await parseReceiptHtml(fetched.html, validation.provider);
  return {
    ok: parsed.recognized,
    provider: validation.provider,
    url: fetched.finalUrl,
    httpStatus: fetched.httpStatus,
    parsed,
    excerpt: parsed.recognized ? null : safeHtmlExcerpt(fetched.html),
    reasonCodes: parsed.recognized ? [] : ['PARSE_FAILED'],
    error: parsed.recognized ? undefined : 'The receipt page layout was not recognised.',
  };
}
