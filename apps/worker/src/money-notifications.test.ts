import { describe, expect, it } from 'vitest';
import {
  adminMoneyRequestText,
  formatRequestAmount,
  moneyRequestText,
  notifyNewMoneyRequest,
  parseChatIds,
  type TelegramSender,
} from './money-notifications';

function recorder() {
  const sent: Array<{ token: string; chatId: number; text: string }> = [];
  const sender: TelegramSender = async (token, chatId, text) => { sent.push({ token, chatId, text }); };
  return { sent, sender };
}

describe('money request notifications', () => {
  it('formats the amount like the app money formatter', () => {
    expect(formatRequestAmount(1500)).toBe('1,500.00');
    expect(formatRequestAmount(1)).toBe('1.00');
  });

  it('uses the deposit texts for a deposit', () => {
    const text = moneyRequestText('deposit', 1500);
    expect(text).toContain('ማስገባት');
    expect(text).toContain('New deposit request: 1,500.00 Birr.');
  });

  it('uses the withdraw texts for a withdrawal', () => {
    const text = moneyRequestText('withdraw', 250);
    expect(text).toContain('ማውጣት');
    expect(text).toContain('New withdraw request: 250.00 Birr.');
  });

  it('sends the notify-only recipient plain text with no request id', async () => {
    const { sent, sender } = recorder();
    await notifyNewMoneyRequest({ TELEGRAM_BOT_TOKEN: 'bot-token', NOTIFY_CHAT_IDS: '5499729749' }, { type: 'deposit', amount: 1500, requestId: 'DP-SECRET-ID' }, sender);
    expect(sent).toHaveLength(1);
    expect(sent[0].chatId).toBe(5499729749);
    expect(sent[0].text).toContain('1,500.00');
    expect(sent[0].text).not.toContain('DP-SECRET-ID');
  });

  it('sends admins the request id and the admin panel hint', async () => {
    const { sent, sender } = recorder();
    await notifyNewMoneyRequest({ TELEGRAM_BOT_TOKEN: 'bot-token', SUPER_ADMIN_TELEGRAM_ID: '777', NOTIFY_CHAT_IDS: '5499729749' }, { type: 'withdraw', amount: 300, requestId: 'WD-TEST-1' }, sender);
    expect(sent).toHaveLength(2);
    const admin = sent.find((message) => message.chatId === 777);
    expect(admin?.text).toContain('New withdraw request: 300.00 Birr.');
    expect(admin?.text).toContain('WD-TEST-1');
    expect(admin?.text).toContain('/admin');
    expect(adminMoneyRequestText('deposit', 1, 'DP-1')).toContain('DP-1');
  });

  it('never throws when Telegram keeps failing', async () => {
    let attempts = 0;
    const failing: TelegramSender = async () => { attempts += 1; throw new Error('bot was blocked'); };
    await expect(notifyNewMoneyRequest({ TELEGRAM_BOT_TOKEN: 'bot-token', NOTIFY_CHAT_IDS: '5499729749' }, { type: 'deposit', amount: 1, requestId: 'DP-1' }, failing)).resolves.toBeUndefined();
    expect(attempts).toBe(2);
  });

  it('retries once and succeeds on the second attempt', async () => {
    let attempts = 0;
    const { sent, sender } = recorder();
    const flaky: TelegramSender = async (token, chatId, text) => {
      attempts += 1;
      if (attempts === 1) throw new Error('temporary');
      await sender(token, chatId, text);
    };
    await notifyNewMoneyRequest({ TELEGRAM_BOT_TOKEN: 'bot-token', NOTIFY_CHAT_IDS: '5499729749' }, { type: 'deposit', amount: 5, requestId: 'DP-2' }, flaky);
    expect(attempts).toBe(2);
    expect(sent).toHaveLength(1);
  });

  it('skips notify-only recipients silently when NOTIFY_CHAT_IDS is missing', async () => {
    const { sent, sender } = recorder();
    await notifyNewMoneyRequest({ TELEGRAM_BOT_TOKEN: 'bot-token' }, { type: 'deposit', amount: 10, requestId: 'DP-3' }, sender);
    expect(sent).toHaveLength(0);
  });

  it('parses comma separated chat ids', () => {
    expect(parseChatIds(' 5499729749, 777 ,bad,0,-4')).toEqual([5499729749, 777]);
    expect(parseChatIds(undefined)).toEqual([]);
  });
});
