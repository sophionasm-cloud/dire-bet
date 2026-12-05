import { formatRequestAmount, parseChatIds } from './money-notifications';
import { reasonLines } from './deposit-reasons';
import { telegramApi } from './telegram';

// Telegram messages for the automatic deposit checker. Admin recipients get
// request details and Approve / Reject / View receipt buttons; notify-only
// recipients get a short plain-text update without buttons or player details.

export type DepositNotificationEnv = {
  TELEGRAM_BOT_TOKEN?: string;
  NOTIFY_CHAT_IDS?: string;
  SUPER_ADMIN_TELEGRAM_ID?: string;
  PUBLIC_ORIGIN?: string;
};

export type CheckLine = {
  code: string;
  type: 'hard' | 'soft';
  pass: boolean;
  expected: string | null;
  found: string | null;
  label: string;
};

export type DepositNotice = {
  depositId: string;
  userId: number;
  player: string;
  amountSantim: number;
  provider: string;
  reference: string | null;
  createdAt: string;
};

export type CheckNotice = DepositNotice & {
  receiptUrl: string | null;
  checks: CheckLine[];
  reasonCodes: string[];
};

export type DepositTelegramSender = (token: string, method: string, body: unknown) => Promise<unknown>;

const defaultSender: DepositTelegramSender = (token, method, body) => telegramApi<unknown>(token, method, body);

function amountText(santim: number): string {
  return `${formatRequestAmount(santim / 100)} Birr`;
}

function publicOrigin(env: DepositNotificationEnv): string {
  return (env.PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
}

function modeText(mode: string): string {
  if (mode === 'auto') return 'automatic approval';
  if (mode === 'off') return 'off (manual review)';
  return 'shadow (records only)';
}

function adminPanelUrl(env: DepositNotificationEnv): string | null {
  const origin = publicOrigin(env);
  return origin ? `${origin}/admin` : null;
}

async function deliver(sender: DepositTelegramSender, token: string, chatId: number, method: string, body: Record<string, unknown>): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await sender(token, method, { chat_id: chatId, ...body });
      return true;
    } catch {
      // Retried once; a Telegram failure never changes the saved deposit.
    }
  }
  return false;
}

function newDepositAdminText(notice: DepositNotice, mode: string): string {
  return [
    'New deposit request',
    `Player: ${notice.player}`,
    `Amount: ${amountText(notice.amountSantim)}`,
    `Provider: ${notice.provider}`,
    `Reference: ${notice.reference || 'not provided'}`,
    `Deposit ID: ${notice.depositId}`,
    `Checker: ${modeText(mode)}`,
  ].join('\n');
}

function newDepositNotifyText(notice: DepositNotice): string {
  return `New deposit request: ${amountText(notice.amountSantim)}.`;
}

function resultHeadline(verdict: string, shadow: boolean): string {
  if (verdict === 'auto_approved') return 'Deposit auto-approved';
  if (verdict === 'would_auto_approve') return shadow ? 'Deposit would be auto-approved (shadow mode)' : 'Deposit matched every check';
  return 'Deposit needs review';
}

function checkResultText(notice: CheckNotice, verdict: string, shadow: boolean): string {
  const lines = [
    resultHeadline(verdict, shadow),
    `Player: ${notice.player}`,
    `Amount: ${amountText(notice.amountSantim)}`,
    `Reference: ${notice.reference || 'not provided'}`,
    `Deposit ID: ${notice.depositId}`,
  ];
  if (notice.receiptUrl) lines.push(`Receipt: ${notice.receiptUrl}`);
  const reasons = reasonLines(notice.reasonCodes);
  if (verdict === 'needs_review' && reasons.length) {
    lines.push('Problems found:');
    for (const reason of reasons) lines.push(`- ${reason}`);
  } else if (reasons.length) {
    lines.push('Soft warnings:');
    for (const reason of reasons) lines.push(`- ${reason}`);
  }
  return lines.join('\n');
}

function resultNotifyText(notice: CheckNotice, verdict: string, shadow: boolean): string {
  const label = verdict === 'auto_approved'
    ? 'approved automatically'
    : verdict === 'would_auto_approve'
      ? (shadow ? 'would be approved automatically in shadow mode' : 'matched every check')
      : 'needs manual review';
  return `Deposit result: ${amountText(notice.amountSantim)} — ${label}.`;
}

export function depositDecisionText(notice: DepositNotice, status: 'approved' | 'rejected', adminName: string, reason: string): string {
  return [
    status === 'approved' ? 'Deposit approved manually' : 'Deposit rejected',
    `Player: ${notice.player}`,
    `Amount: ${amountText(notice.amountSantim)}`,
    `Reference: ${notice.reference || 'not provided'}`,
    `Deposit ID: ${notice.depositId}`,
    `Admin: ${adminName}`,
    ...(reason ? [`Reason: ${reason}`] : []),
  ].join('\n');
}

function decisionKeyboard(notice: DepositNotice, env: DepositNotificationEnv): { inline_keyboard: Array<Array<Record<string, unknown>>> } | undefined {
  const rows: Array<Array<Record<string, unknown>>> = [
    [
      { text: '✅ Approve', callback_data: `dep:approve:${notice.depositId}` },
      { text: '❌ Reject', callback_data: `dep:reject:${notice.depositId}` },
    ],
  ];
  const panel = adminPanelUrl(env);
  if (panel) rows.push([{ text: 'Open admin deposits', url: `${panel}?page=deposits` }]);
  return { inline_keyboard: rows };
}

function checkKeyboard(notice: CheckNotice, env: DepositNotificationEnv): { inline_keyboard: Array<Array<Record<string, unknown>>> } | undefined {
  const keyboard = decisionKeyboard(notice, env);
  if (!keyboard) return undefined;
  if (notice.receiptUrl) keyboard.inline_keyboard.splice(1, 0, [{ text: '🧾 View receipt', url: notice.receiptUrl }]);
  return keyboard;
}

async function sendToAdmins(
  env: DepositNotificationEnv,
  text: string,
  keyboard: { inline_keyboard: Array<Array<Record<string, unknown>>> } | undefined,
  sender: DepositTelegramSender,
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  const adminIds = parseChatIds(env.SUPER_ADMIN_TELEGRAM_ID);
  await Promise.all(adminIds.map(async (chatId) => {
    const sent = await deliver(sender, token, chatId, 'sendMessage', {
      text,
      ...(keyboard ? { reply_markup: keyboard } : {}),
    });
    if (!sent) console.warn(`Deposit notification could not be delivered to admin chat ${chatId}.`);
  }));
}

async function sendToNotifyOnly(
  env: DepositNotificationEnv,
  text: string,
  sender: DepositTelegramSender,
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  const notifyIds = parseChatIds(env.NOTIFY_CHAT_IDS);
  const adminIds = new Set(parseChatIds(env.SUPER_ADMIN_TELEGRAM_ID));
  await Promise.all(notifyIds.filter((chatId) => !adminIds.has(chatId)).map(async (chatId) => {
    const sent = await deliver(sender, token, chatId, 'sendMessage', { text });
    if (!sent) console.warn(`Deposit notification could not be delivered to chat ${chatId}.`);
  }));
}

function warnMissing(env: DepositNotificationEnv): boolean {
  if (!env.TELEGRAM_BOT_TOKEN) {
    console.warn('Deposit notification skipped: TELEGRAM_BOT_TOKEN is not set.');
    return true;
  }
  if (parseChatIds(env.NOTIFY_CHAT_IDS).length === 0) {
    console.warn('Deposit notification skipped for notify-only recipients: NOTIFY_CHAT_IDS is not set.');
  }
  return false;
}

export async function notifyNewDeposit(
  env: DepositNotificationEnv,
  notice: DepositNotice,
  mode: string,
  sender: DepositTelegramSender = defaultSender,
): Promise<void> {
  if (warnMissing(env)) return;
  await Promise.all([
    sendToAdmins(env, newDepositAdminText(notice, mode), decisionKeyboard(notice, env), sender),
    sendToNotifyOnly(env, newDepositNotifyText(notice), sender),
  ]).catch(() => undefined);
}

export async function notifyAutoApproved(
  env: DepositNotificationEnv,
  notice: CheckNotice,
  sender: DepositTelegramSender = defaultSender,
): Promise<void> {
  if (warnMissing(env)) return;
  await Promise.all([
    sendToAdmins(env, checkResultText(notice, 'auto_approved', false), undefined, sender),
    sendToNotifyOnly(env, resultNotifyText(notice, 'auto_approved', false), sender),
  ]).catch(() => undefined);
}

export async function notifyNeedsReview(
  env: DepositNotificationEnv,
  notice: CheckNotice,
  options: { shadow?: boolean } = {},
  sender: DepositTelegramSender = defaultSender,
): Promise<void> {
  if (warnMissing(env)) return;
  const verdict = options.shadow ? 'would_auto_approve' : 'needs_review';
  await Promise.all([
    sendToAdmins(env, checkResultText(notice, verdict, Boolean(options.shadow)), checkKeyboard(notice, env), sender),
    sendToNotifyOnly(env, resultNotifyText(notice, verdict, Boolean(options.shadow)), sender),
  ]).catch(() => undefined);
}

export async function notifyManualDepositDecision(
  env: DepositNotificationEnv,
  notice: DepositNotice,
  status: 'approved' | 'rejected',
  adminName: string,
  reason: string,
  sender: DepositTelegramSender = defaultSender,
): Promise<void> {
  if (warnMissing(env)) return;
  const text = depositDecisionText(notice, status, adminName, reason);
  await Promise.all([
    sendToAdmins(env, text, undefined, sender),
    sendToNotifyOnly(env, `Deposit ${status}: ${amountText(notice.amountSantim)}.`, sender),
  ]).catch(() => undefined);
}

export async function answerDepositCallback(
  env: DepositNotificationEnv,
  callbackQueryId: string,
  text: string,
  showAlert = false,
  sender: DepositTelegramSender = defaultSender,
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  try {
    await sender(token, 'answerCallbackQuery', { callback_query_id: callbackQueryId, text, show_alert: showAlert });
  } catch {
    // The callback answer is cosmetic; the decision is already saved.
  }
}

export async function editDepositMessage(
  env: DepositNotificationEnv,
  chatId: number,
  messageId: number,
  text: string,
  sender: DepositTelegramSender = defaultSender,
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  try {
    await sender(token, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      reply_markup: { inline_keyboard: [] },
    });
  } catch {
    // Editing can fail after the message is too old; the decision still stands.
  }
}
