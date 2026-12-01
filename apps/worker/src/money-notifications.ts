import { telegramApi } from './telegram';

// Telegram notifications for NEW deposit / withdraw requests.
// Plain text only: no parse_mode, no reply_markup, no buttons, no links.
// A notification failure never affects the saved request.

export type MoneyRequestType = 'deposit' | 'withdraw';

export type MoneyNotificationEnv = {
  TELEGRAM_BOT_TOKEN?: string;
  NOTIFY_CHAT_IDS?: string;
  SUPER_ADMIN_TELEGRAM_ID?: string;
};

export type MoneyRequestDetails = {
  type: MoneyRequestType;
  /** Amount in whole Birr, as stored on the request. */
  amount: number;
  requestId: string;
};

export type TelegramSender = (token: string, chatId: number, text: string) => Promise<unknown>;

/** Edit these texts here; {amount} is replaced with the formatted Birr amount. */
export const MONEY_REQUEST_MESSAGES: Record<MoneyRequestType, { am: string; en: string }> = {
  deposit: {
    am: 'አዲስ የገንዘብ ማስገባት ጥያቄ፦ {amount} ብር። አድሚኑ እንዲያጸድቅ ወይም ውድቅ እንዲያደርግ ይንገሩት።',
    en: 'New deposit request: {amount} Birr. Tell the admin to approve or reject it.',
  },
  withdraw: {
    am: 'አዲስ የገንዘብ ማውጣት ጥያቄ፦ {amount} ብር። አድሚኑ እንዲያጸድቅ ወይም ውድቅ እንዲያደርግ ይንገሩት።',
    en: 'New withdraw request: {amount} Birr. Tell the admin to approve or reject it.',
  },
};

export const ADMIN_PANEL_PATH = '/admin';

const moneyFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Same money shape the wallet screens use, for example 1,500.00. */
export function formatRequestAmount(amount: number): string {
  return moneyFormat.format(amount);
}

function fillAmount(template: string, amount: string): string {
  return template.replace('{amount}', amount);
}

/** Notify-only recipients: type and amount only, never the request ID or player details. */
export function moneyRequestText(type: MoneyRequestType, amount: number): string {
  const message = MONEY_REQUEST_MESSAGES[type];
  const formatted = formatRequestAmount(amount);
  return `${fillAmount(message.am, formatted)}\n${fillAmount(message.en, formatted)}`;
}

/** Admin recipients: type, amount, request ID and where to review it. */
export function adminMoneyRequestText(type: MoneyRequestType, amount: number, requestId: string): string {
  const headline = type === 'deposit' ? 'New deposit request' : 'New withdraw request';
  return `${headline}: ${formatRequestAmount(amount)} Birr.\nRequest ID: ${requestId}\nOpen the DIRE BET admin panel (${ADMIN_PANEL_PATH}) to approve or reject it.`;
}

export function parseChatIds(raw?: string): number[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
}

const defaultSender: TelegramSender = (token, chatId, text) => telegramApi<unknown>(token, 'sendMessage', { chat_id: chatId, text });

async function deliver(sender: TelegramSender, token: string, chatId: number, text: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await sender(token, chatId, text);
      return true;
    } catch {
      // Retried once below; the request itself is already saved either way.
    }
  }
  return false;
}

export async function notifyNewMoneyRequest(
  env: MoneyNotificationEnv,
  request: MoneyRequestDetails,
  sender: TelegramSender = defaultSender,
): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn('Money request notification skipped: TELEGRAM_BOT_TOKEN is not set.');
    return;
  }
  const notifyIds = parseChatIds(env.NOTIFY_CHAT_IDS);
  const adminIds = parseChatIds(env.SUPER_ADMIN_TELEGRAM_ID);
  if (notifyIds.length === 0) console.warn('Money request notification skipped for notify-only recipients: NOTIFY_CHAT_IDS is not set.');
  if (notifyIds.length === 0 && adminIds.length === 0) return;

  const notifyText = moneyRequestText(request.type, request.amount);
  const adminText = adminMoneyRequestText(request.type, request.amount, request.requestId);
  const deliveries = [
    ...notifyIds.map((chatId) => ({ chatId, text: notifyText })),
    ...adminIds.map((chatId) => ({ chatId, text: adminText })),
  ].map(async ({ chatId, text }) => {
    const sent = await deliver(sender, token, chatId, text);
    if (!sent) console.warn(`Money request notification for ${request.type} request ${request.requestId} could not be delivered to chat ${chatId}.`);
  });
  await Promise.all(deliveries).catch(() => undefined);
}

/** Fire-and-forget: the player's response never waits for Telegram. */
export function scheduleMoneyRequestNotification(
  ctx: ExecutionContext | undefined,
  env: MoneyNotificationEnv,
  request: MoneyRequestDetails,
): void {
  const task = notifyNewMoneyRequest(env, request).catch(() => undefined);
  if (ctx) ctx.waitUntil(task);
  else void task;
}
