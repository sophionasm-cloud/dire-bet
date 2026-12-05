// Shared Telegram Bot API caller. Every bot message goes through here so the
// token stays in one place and behaviour (JSON body, ok/error handling) matches.
// Telegram rate limits are respected with a short retry on HTTP 429.

type TelegramResponse<T> = {
  ok?: boolean;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
};

function retryDelaySeconds(value: unknown): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return 1;
  return Math.min(Math.max(Math.ceil(seconds), 1), 5);
}

export async function telegramApi<T>(token: string, method: string, body: unknown): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    let result: TelegramResponse<T> | null = null;
    try { result = await response.json() as TelegramResponse<T>; } catch { /* The status code below is enough. */ }
    if (response.status === 429) {
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, retryDelaySeconds(result?.parameters?.retry_after) * 1000));
        continue;
      }
      throw new Error('Telegram rate limited');
    }
    if (!response.ok) throw new Error('Telegram request failed');
    if (!result?.ok) throw new Error('Telegram request rejected');
    return result.result as T;
  }
  throw new Error('Telegram request failed');
}
