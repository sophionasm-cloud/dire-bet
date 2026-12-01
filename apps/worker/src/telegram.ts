// Shared Telegram Bot API caller. Every bot message goes through here so the
// token stays in one place and behaviour (JSON body, ok/error handling) matches.
export async function telegramApi<T>(token: string, method: string, body: unknown): Promise<T> {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Telegram request failed');
  const result = await response.json() as { ok?: boolean; result?: T };
  if (!result.ok) throw new Error('Telegram request rejected');
  return result.result as T;
}
