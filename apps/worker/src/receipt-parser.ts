// Receipt link extraction, strict URL validation and tolerant receipt parsing.
// The parser is provider-registered by hostname and uses HTMLRewriter in the
// Worker. A small structural fallback keeps unit tests (Node) deterministic.

export type ReceiptProviderId = 'telebirr' | 'ebirr' | 'generic';
export type ReceiptStatus = 'success' | 'failed' | 'pending' | 'unknown';

export type ParsedReceipt = {
  provider: ReceiptProviderId;
  reference: string | null;
  status: ReceiptStatus;
  statusText: string | null;
  amountSantim: number | null;
  payerName: string | null;
  payerPhone: string | null;
  receiverName: string | null;
  receiverPhone: string | null;
  dateText: string | null;
  dateTime: string | null;
  serviceFeeSantim: number | null;
  recognized: boolean;
};

export type UrlValidation =
  | { ok: true; url: URL; provider: ReceiptProviderId }
  | { ok: false; reason: 'NO_LINK' | 'LINK_NOT_ALLOWED'; detail: string };

type CollectedDocument = { text: string; pairs: Array<{ label: string; value: string }>; rows: string[][] };

type FieldKey =
  | 'reference' | 'status' | 'amount' | 'payerName' | 'payerPhone'
  | 'receiverName' | 'receiverPhone' | 'date' | 'time' | 'serviceFee';

const FIELD_ALIASES: Record<FieldKey, string[]> = {
  reference: [
    'transaction id', 'transaction number', 'transaction no', 'trans id', 'trans number',
    'txn id', 'trx id', 'reference', 'reference number', 'ref no', 'ref number',
    'receipt no', 'receipt number', 'receipt id', 'invoice no', 'invoice number',
    'የግብይት ቁጥር', 'የትራንዛክሽን ቁጥር', 'የክፍያ ቁጥር', 'የደረሰኝ ቁጥር', 'ማጣቀሻ', 'የማጣቀሻ ቁጥር',
  ],
  status: ['status', 'transaction status', 'payment status', 'ሁኔታ', 'የግብይት ሁኔታ', 'የክፍያ ሁኔታ'],
  // Deliberately no "total amount paid" alias: receipts list the transferred
  // amount next to fees, and the fee-inclusive total must not win the match.
  amount: ['amount', 'paid amount', 'total amount', 'transaction amount', 'settled amount', 'መጠን', 'የተከፈለ መጠን', 'የተከፈለው መጠን', 'ጠቅላላ መጠን'],
  payerName: ['payer name', 'sender name', 'from name', 'customer name', 'የላኪ ስም', 'የከፋይ ስም', 'የደንበኛ ስም'],
  payerPhone: [
    'payer phone', 'sender phone', 'from phone', 'from', 'payer telebirr no', 'payer telebirr number',
    'sender ebirr no', 'sender ebirr number', 'sender account', 'sender mobile', 'sender no',
    'የላኪ ስልክ', 'የላኪ ቁጥር', 'የከፋይ ኢ-ብር ቁጥር', 'ከ',
  ],
  receiverName: [
    'receiver name', 'recipient name', 'to name', 'merchant name', 'credited party name', 'credited name',
    'የተቀባይ ስም', 'የነጋዴ ስም',
  ],
  receiverPhone: [
    'receiver phone', 'recipient phone', 'to phone', 'credited account', 'receiver account',
    'receiver account mobile', 'receiver mobile', 'receiver no', 'credited party account no',
    'credited party account', 'credited account no', 'የተቀባይ ስልክ', 'የተቀባይ ቁጥር', 'ወደ',
  ],
  date: ['date', 'transaction date', 'payment date', 'ቀን', 'የግብይት ቀን'],
  time: ['time', 'transaction time', 'payment time', 'ሰዓት', 'የግብይት ሰዓት'],
  serviceFee: ['service fee', 'transaction fee', 'fee', 'charge', 'charges', 'አገልግሎት ክፍያ', 'ክፍያዎች', 'ክፍያ'],
};

const PROVIDER_BY_HOST: Array<{ test: (host: string) => boolean; provider: ReceiptProviderId }> = [
  { test: (host) => host === 'transactioninfo.ethiotelecom.et' || host.endsWith('.ethiotelecom.et'), provider: 'telebirr' },
  { test: (host) => host.includes('ebirr'), provider: 'ebirr' },
];

export function providerFromHost(hostname: string): ReceiptProviderId {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return PROVIDER_BY_HOST.find((entry) => entry.test(host))?.provider || 'generic';
}

export function extractReceiptUrl(smsText: string): string | null {
  const matches = smsText.match(/https?:\/\/[^\s<>"'`]+/gi) || [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?)\]}»"']+$/g, '');
    if (cleaned.length > 12) return cleaned;
  }
  return null;
}

export function normalizeReference(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().replace(/\s+/g, '').toUpperCase();
  return normalized || null;
}

function isIpAddress(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (/^\d+$/.test(host)) return true;
  return host.includes(':');
}

function hostAllowed(hostname: string, allowedHosts: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return allowedHosts
    .map((value) => value.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean)
    .some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

export function validateReceiptUrl(raw: string | null, allowedHosts: string[]): UrlValidation {
  if (!raw) return { ok: false, reason: 'NO_LINK', detail: 'No receipt link was found.' };
  let url: URL;
  try { url = new URL(raw); } catch { return { ok: false, reason: 'LINK_NOT_ALLOWED', detail: 'The receipt link is not a valid URL.' }; }
  if (url.protocol !== 'https:') return { ok: false, reason: 'LINK_NOT_ALLOWED', detail: 'Only https receipt links are allowed.' };
  if (url.username || url.password) return { ok: false, reason: 'LINK_NOT_ALLOWED', detail: 'Receipt links cannot contain credentials.' };
  if (url.port && url.port !== '443') return { ok: false, reason: 'LINK_NOT_ALLOWED', detail: 'Receipt links cannot use a custom port.' };
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || isIpAddress(host) || host === 'localhost' || host.endsWith('.local')) {
    return { ok: false, reason: 'LINK_NOT_ALLOWED', detail: 'Receipt links must use an approved provider hostname.' };
  }
  if (!hostAllowed(host, allowedHosts)) {
    return { ok: false, reason: 'LINK_NOT_ALLOWED', detail: 'The receipt host is not on the approved list.' };
  }
  return { ok: true, url, provider: providerFromHost(host) };
}

export function normalizeAmountSantim(value: string | null | undefined): number | null {
  if (!value) return null;
  let text = value.replace(/[^\d.,-]/g, '').trim();
  if (!text) return null;
  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    text = lastComma > lastDot
      ? text.replace(/\./g, '').replace(',', '.')
      : text.replace(/,/g, '');
  } else if (lastComma >= 0) {
    const decimals = text.length - lastComma - 1;
    text = decimals === 1 || decimals === 2 ? text.replace(',', '.') : text.replace(/,/g, '');
  }
  const amount = Number(text);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) return null;
  return Math.round(amount * 100);
}

export function normalizePhone(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, '');
  if (/^251[79]\d{8}$/.test(digits)) return `0${digits.slice(3)}`;
  if (/^[79]\d{8}$/.test(digits)) return `0${digits}`;
  if (/^0[79]\d{8}$/.test(digits)) return digits;
  return null;
}

export function phoneLastDigits(value: string | null | undefined, count = 4): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, '');
  return digits.length >= count ? digits.slice(-count) : null;
}

export function phonesMatch(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false;
  const a = normalizePhone(left);
  const b = normalizePhone(right);
  if (a && b) return a === b;
  const lastA = phoneLastDigits(left);
  const lastB = phoneLastDigits(right);
  return Boolean(lastA && lastB && lastA === lastB);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function parseReceiptDate(dateValue: string | null, timeValue: string | null): string | null {
  const dateText = (dateValue || '').trim();
  const timeText = (timeValue || '').trim();
  const dateAlreadyHasTime = /\b\d{1,2}:\d{2}/.test(dateText);
  const raw = `${dateText}${!dateAlreadyHasTime && timeText ? ` ${timeText}` : ''}`
    .replace(/\bat\b/gi, ' ')
    .replace(/\b(?:EAT|UTC|GMT)\b/gi, ' ')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return null;

  let zone = '+03:00';
  let body = raw;
  const zoneMatch = body.match(/(?:^|\s)(Z|[+-]\d{2}:?\d{2})(?:\s|$)/i);
  if (zoneMatch) {
    zone = zoneMatch[1].toUpperCase() === 'Z' ? 'Z' : zoneMatch[1].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
    body = body.replace(zoneMatch[0], ' ').replace(/\s+/g, ' ').trim();
  }

  let year: number; let month: number; let day: number; let hour = 0; let minute = 0; let second = 0;
  let match = body.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (match) {
    year = Number(match[1]); month = Number(match[2]); day = Number(match[3]);
    hour = Number(match[4] || 0); minute = Number(match[5] || 0); second = Number(match[6] || 0);
  } else {
    match = body.match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (match) {
      const firstNumber = Number(match[1]); const secondNumber = Number(match[2]);
      year = Number(match[3]);
      if (year < 100) year += 2000;
      if (firstNumber > 12 && secondNumber <= 12) { day = firstNumber; month = secondNumber; }
      else if (secondNumber > 12 && firstNumber <= 12) { month = firstNumber; day = secondNumber; }
      else { day = firstNumber; month = secondNumber; }
      hour = Number(match[4] || 0); minute = Number(match[5] || 0); second = Number(match[6] || 0);
    } else {
      match = body.match(/(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/i);
      if (match) {
        day = Number(match[1]); month = MONTHS.indexOf(match[2].toLowerCase()) + 1; year = Number(match[3]);
        hour = Number(match[4] || 0); minute = Number(match[5] || 0); second = Number(match[6] || 0);
      } else {
        match = body.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\s+(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/i);
        if (!match) return null;
        month = MONTHS.indexOf(match[1].toLowerCase()) + 1; day = Number(match[2]); year = Number(match[3]);
        hour = Number(match[4] || 0); minute = Number(match[5] || 0); second = Number(match[6] || 0);
      }
    }
  }
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  const iso = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}${zone}`;
  const timestamp = Date.parse(iso);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export function normalizeReceiptStatus(value: string | null, fullText: string): { status: ReceiptStatus; text: string | null } {
  const source = (value || '').trim();
  const text = (source || fullText || '').toLowerCase();
  if (/(failed|unsuccessful|not successful|cancelled|canceled|reversed|declined|አልተሳካም|ውድቅ|ተሰርዟል)/i.test(text)) return { status: 'failed', text: source || null };
  if (/(pending|processing|in progress|በሂደት)/i.test(text)) return { status: 'pending', text: source || null };
  if (/(success|successful|completed|complete|approved|paid|transferred|ተሳክቷል|ተጠናቋል|ተከናውኗል|አስተላልፈዋል)/i.test(text)) return { status: 'success', text: source || null };
  return { status: 'unknown', text: source || null };
}

function normalizeLabel(value: string): string {
  return value.toLowerCase().replace(/[:፡]/g, ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, number: string) => String.fromCodePoint(Number.parseInt(number, 10)));
}

function stripTags(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function collectFallback(html: string): CollectedDocument {
  const cleaned = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ');
  const pairs: Array<{ label: string; value: string }> = [];
  const rows: string[][] = [];
  for (const row of cleaned.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((cell) => stripTags(cell[2]));
    if (cells.length >= 2 && cells[0] && cells[1]) pairs.push({ label: cells[0], value: cells.slice(1).join(' ') });
    if (cells.some((cell) => cell.trim())) rows.push(cells);
  }
  for (const list of cleaned.matchAll(/<dl\b[^>]*>([\s\S]*?)<\/dl>/gi)) {
    let pending = '';
    for (const item of list[1].matchAll(/<(dt|dd)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      const value = stripTags(item[2]);
      if (item[1].toLowerCase() === 'dt') pending = value;
      else if (pending && value) { pairs.push({ label: pending, value }); pending = ''; }
    }
  }
  const text = decodeHtmlEntities(
    cleaned
      .replace(/<\/(td|th)>/gi, '\t')
      .replace(/<\/(tr|div|p|li|h[1-6]|section|article|header|footer|table|dl|dt|dd|form)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return { text, pairs, rows };
}

async function collectWithHtmlRewriter(html: string): Promise<CollectedDocument> {
  let text = '';
  const pairs: Array<{ label: string; value: string }> = [];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let cellOpen = false;
  let dt = '';
  let dtOpen = false;
  let ddValue = '';
  let ddOpen = false;
  const rewriter = new HTMLRewriter()
    .on('script, style, noscript', { element(element) { element.remove(); } })
    .on('body', { text(chunk) { text += `${chunk.text} `; } })
    .on('div, p, li, h1, h2, h3, h4, h5, h6, tr, section, article, header, footer, table, dl', {
      element(element) { element.onEndTag(() => { text += '\n'; }); },
    })
    .on('td, th', {
      element(element) {
        cell = '';
        cellOpen = true;
        element.onEndTag(() => { row.push(cell.trim()); cellOpen = false; text += '\t'; });
      },
      text(chunk) { if (cellOpen) cell += chunk.text; },
    })
    .on('tr', {
      element(element) {
        row = [];
        element.onEndTag(() => {
          const cells = row.map((item) => item.trim());
          if (cells.some(Boolean)) rows.push(cells);
          if (cells.length >= 2 && cells[0] && cells[1]) pairs.push({ label: cells[0], value: cells.slice(1).join(' ') });
        });
      },
    })
    .on('dt', {
      element(element) {
        dt = '';
        dtOpen = true;
        element.onEndTag(() => { dtOpen = false; text += '\n'; });
      },
      text(chunk) { if (dtOpen) dt += chunk.text; },
    })
    .on('dd', {
      element(element) {
        ddValue = '';
        ddOpen = true;
        element.onEndTag(() => {
          if (dt && ddValue.trim()) pairs.push({ label: dt.trim(), value: ddValue.trim() });
          ddOpen = false;
          text += '\n';
        });
      },
      text(chunk) { if (ddOpen) ddValue += chunk.text; },
    });
  await rewriter.transform(new Response(html)).text();
  return {
    text: text.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').replace(/[ \t]{2,}/g, ' ').trim(),
    pairs,
    rows,
  };
}

function labelParts(label: string): string[] {
  const whole = normalizeLabel(label);
  const parts = label.split(/[\/.]/).map((part) => normalizeLabel(part)).filter(Boolean);
  return whole && !parts.includes(whole) ? [whole, ...parts] : parts;
}

function labelMatchesAlias(label: string, alias: string): boolean {
  const normalizedAlias = normalizeLabel(alias);
  if (!normalizedAlias) return false;
  return labelParts(label).some((part) => part === normalizedAlias || part.endsWith(` ${normalizedAlias}`));
}

function looksLikeLabel(line: string): boolean {
  return Object.values(FIELD_ALIASES).some((aliases) => aliases.some((alias) => labelMatchesAlias(line, alias)));
}

function readFollowingValue(lines: string[], index: number): string | null {
  const parts: string[] = [];
  for (let next = index + 1; next < lines.length && next <= index + 3; next += 1) {
    const candidate = lines[next];
    if (looksLikeLabel(candidate)) break;
    parts.push(candidate);
    const joined = parts.join(' ').trim();
    if (joined && !/^(?:etb|birr|ብር)$/i.test(candidate.trim())) return joined;
  }
  return parts.join(' ').trim() || null;
}

function aliasScore(label: string, aliases: string[]): number {
  let best = 0;
  for (const alias of aliases) {
    const normalizedAlias = normalizeLabel(alias);
    if (!normalizedAlias) continue;
    for (const part of labelParts(label)) {
      if (part === normalizedAlias) best = Math.max(best, 10_000 + normalizedAlias.length);
      else if (part.endsWith(` ${normalizedAlias}`)) best = Math.max(best, 500 + normalizedAlias.length);
    }
  }
  return best;
}

function findField(document: CollectedDocument, key: FieldKey): string | null {
  const aliases = FIELD_ALIASES[key];
  const lines = document.text.split('\n').map((line) => line.trim()).filter(Boolean);
  const candidates: Array<{ value: string; score: number; order: number }> = [];
  let order = 0;
  const add = (value: string | null | undefined, score: number) => {
    const clean = (value || '').trim();
    if (clean) candidates.push({ value: clean, score, order: order++ });
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    // Some receipts use <span>Label</span><span>Value</span>; tag stripping
    // leaves "Label Value" (or "LabelValue") on one line. Accept an alias that
    // starts the line and is followed by a value after optional punctuation.
    for (const alias of aliases) {
      if (alias.length < 3 || !line.toLowerCase().startsWith(alias.toLowerCase())) continue;
      const rest = line.slice(alias.length).replace(/^[\s:፡\t.,-]+/, '').trim();
      if (!rest) continue;
      const score = aliasScore(alias, aliases);
      if (score) add(rest, score - 1);
    }

    const segments = line.split('\t').map((item) => item.trim()).filter(Boolean);
    for (let position = 0; position < segments.length; position += 1) {
      const segment = segments[position];
      const label = (segment.split(/[:፡\t]/)[0] || segment).trim();
      const score = aliasScore(label, aliases);
      if (!score) continue;
      const rest = segment.slice(label.length).replace(/^[\s:፡\t]+/, '').trim();
      if (rest) add(rest, score);
      else if (position + 1 < segments.length && !looksLikeLabel(segments[position + 1])) {
        add(segments[position + 1], score);
      }
    }
    if (segments.length === 1) {
      const label = (line.split(/[:፡\t]/)[0] || line).trim();
      const score = aliasScore(label, aliases);
      if (score) add(readFollowingValue(lines, index), score);
    }
  }

  // Two-row tables: a header row of labels followed by a row of values.
  for (let rowIndex = 0; rowIndex < document.rows.length - 1; rowIndex += 1) {
    const header = document.rows[rowIndex];
    const values = document.rows[rowIndex + 1];
    if (header.length < 2 || values.length !== header.length) continue;
    // Only treat a row as a header when every filled cell is a known label.
    // Otherwise a normal label/value row would feed its next label into the
    // previous row's value slot (e.g. "Payer telebirr no." -> "Payer account type").
    const filledHeader = header.map((cell) => cell.trim()).filter(Boolean);
    if (filledHeader.length < 2 || !filledHeader.every(looksLikeLabel)) continue;
    for (let column = 0; column < header.length; column += 1) {
      const score = aliasScore(header[column], aliases);
      const value = values[column];
      // Column mapping beats flat-text guessing: the next line after a header
      // row is the first column's value, not the value under this label.
      if (score && value && !looksLikeLabel(value)) add(value, score + 100);
    }
  }

  // Structured <tr>/<dt><dd> pairs are the last resort; skip values that are
  // themselves labels because nested tables can merge several header cells.
  for (const pair of document.pairs) {
    const score = aliasScore(pair.label, aliases);
    if (score && !looksLikeLabel(pair.value)) add(pair.value, score - 1_000);
  }

  candidates.sort((left, right) => right.score - left.score || left.order - right.order);
  return candidates[0]?.value || null;
}

function firstMatch(text: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function parseTolerant(html: string, provider: ReceiptProviderId, document: CollectedDocument): ParsedReceipt {
  const text = document.text;
  const referenceRaw = findField(document, 'reference')
    || firstMatch(text, [
      /\b(FT[A-Z0-9]{6,24})\b/i,
      /\b(EB[A-Z0-9]{6,24})\b/i,
      /\b(?:receipt|invoice)\s*no\.?\s*[:፡]?\s*([A-Z0-9]{6,30})\b/i,
      /\b([A-Z]{2,4}\d{8,24})\b/,
    ]);
  const statusRaw = findField(document, 'status');
  const status = normalizeReceiptStatus(statusRaw, text);
  const amountRaw = findField(document, 'amount')
    || firstMatch(text, [/(?:ETB|Birr|ብር)\s*([\d,]+(?:\.\d{1,2})?)/i, /([\d,]+(?:\.\d{1,2})?)\s*(?:ETB|Birr|ብር)/i]);
  const dateRaw = findField(document, 'date')
    || firstMatch(text, [/\b(\d{4}-\d{1,2}-\d{1,2})\b/, /\b(\d{1,2}[\/-]\d{1,2}[\/-]\d{4})\b/, /\b(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4})\b/i]);
  const timeRaw = findField(document, 'time')
    || firstMatch(text, [/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/]);
  const reference = referenceRaw ? referenceRaw.replace(/\s+/g, '').toUpperCase() : null;
  const amountSantim = normalizeAmountSantim(amountRaw);
  const dateTime = parseReceiptDate(dateRaw, timeRaw);
  const dateText = dateRaw
    ? /\b\d{1,2}:\d{2}/.test(dateRaw) || !timeRaw ? dateRaw : `${dateRaw} ${timeRaw}`
    : timeRaw;
  return {
    provider,
    reference,
    status: status.status,
    statusText: status.text || statusRaw || null,
    amountSantim,
    payerName: findField(document, 'payerName'),
    payerPhone: findField(document, 'payerPhone'),
    receiverName: findField(document, 'receiverName'),
    receiverPhone: findField(document, 'receiverPhone'),
    dateText,
    dateTime,
    serviceFeeSantim: normalizeAmountSantim(findField(document, 'serviceFee')),
    recognized: Boolean(reference || amountSantim !== null || status.status !== 'unknown' || dateTime),
  };
}

const PARSERS: Record<ReceiptProviderId, (html: string, provider: ReceiptProviderId, document: CollectedDocument) => ParsedReceipt> = {
  telebirr: parseTolerant,
  ebirr: parseTolerant,
  generic: parseTolerant,
};

export async function parseReceiptHtml(html: string, provider: ReceiptProviderId): Promise<ParsedReceipt> {
  const document = typeof HTMLRewriter === 'undefined' ? collectFallback(html) : await collectWithHtmlRewriter(html);
  return PARSERS[provider](html, provider, document);
}

/** A short, readable snapshot for the admin page when a page cannot be parsed. */
export function safeHtmlExcerpt(html: string, limit = 1200): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

export type FetchReceiptResult =
  | { ok: true; html: string; httpStatus: number; finalUrl: string }
  | { ok: false; httpStatus: number | null; detail: string };

async function readLimited(response: Response, limit: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (text.length > limit) throw new Error('Receipt page is too large.');
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error('Receipt page is too large.');
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(merged);
}

export async function fetchReceiptPage(
  initial: URL,
  allowedHosts: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<FetchReceiptResult> {
  const deadline = Date.now() + 10_000;
  let current = initial;
  for (let redirects = 0; redirects <= 2; redirects += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { ok: false, httpStatus: null, detail: 'Receipt page timed out.' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      const response = await fetchImpl(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.8' },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) return { ok: false, httpStatus: response.status, detail: 'Receipt redirect has no destination.' };
        const validation = validateReceiptUrl(new URL(location, current).toString(), allowedHosts);
        if (!validation.ok) return { ok: false, httpStatus: response.status, detail: validation.detail };
        current = validation.url;
        continue;
      }
      if (!response.ok) return { ok: false, httpStatus: response.status, detail: `Receipt page returned HTTP ${response.status}.` };
      const contentType = response.headers.get('content-type') || '';
      if (contentType && !/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)) {
        return { ok: false, httpStatus: response.status, detail: 'Receipt page is not HTML.' };
      }
      const html = await readLimited(response, 1024 * 1024);
      return { ok: true, html, httpStatus: response.status, finalUrl: current.toString() };
    } catch (cause) {
      return { ok: false, httpStatus: null, detail: cause instanceof Error ? cause.message : 'Receipt page could not be fetched.' };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, httpStatus: null, detail: 'Too many receipt redirects.' };
}
