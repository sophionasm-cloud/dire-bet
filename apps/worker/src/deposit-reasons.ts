// Plain-language descriptions for every code the deposit checker can return.
// The admin page and Telegram messages use the same text so an operator never
// has to decode an internal identifier.

const REASON_LABELS: Record<string, string> = {
  NO_LINK: 'No receipt link was found in the SMS.',
  LINK_NOT_ALLOWED: 'The receipt link is not from an approved payment host.',
  FETCH_FAILED: 'The receipt page could not be opened.',
  PARSE_FAILED: 'The receipt page could not be read.',
  CHECK_ERROR: 'The automatic check could not finish.',
  NOT_CHECKED: 'The automatic checker is turned off.',
  REF_MATCH: 'The transaction reference does not match the receipt.',
  STATUS_NOT_SUCCESS: 'The payment is not marked successful on the receipt.',
  AMOUNT_MISMATCH: 'The receipt amount is different from the deposit amount.',
  RECEIVER_MISMATCH: 'The receiving account on the receipt is not one of the platform accounts.',
  DATE_IN_FUTURE: 'The receipt date is in the future.',
  TOO_OLD: 'The receipt is older than the allowed time window.',
  REF_ALREADY_USED: 'This transaction reference was already used by another deposit.',
  AMOUNT_ABOVE_AUTO_CAP: 'The amount is above the automatic approval limit.',
  DAILY_CAP_REACHED: 'The player reached the daily automatic approval limit.',
  SENDER_PHONE_MISMATCH: 'The sender phone number on the receipt does not match the player.',
  SMS_REF_MISMATCH: 'The reference inside the SMS does not match the typed reference.',
};

export function reasonLabel(code: string): string {
  return REASON_LABELS[code] || `Unrecognised check result (${code}).`;
}

export function reasonLines(codes: string[]): string[] {
  return [...new Set(codes.filter(Boolean))].map((code) => reasonLabel(code));
}

export function reasonSummary(codes: string[]): string {
  const lines = reasonLines(codes);
  return lines.length ? lines.join('\n') : 'No problems were found.';
}
