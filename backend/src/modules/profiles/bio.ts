import { BIO_MAX } from '@wordplay/schemas';

export { BIO_MAX };

export type BioRejection = 'too_long' | 'contains_url' | 'contains_email' | 'contains_phone';
export type BioCheck = { ok: true; bio: string | null } | { ok: false; reason: BioRejection };

/** Control (except newline), format (zero-width, bidi overrides, BOM) characters. */
const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

const TLDS =
  'com|net|org|info|biz|io|co|me|app|dev|xyz|link|ly|gg|tv|to|cc|ws|site|online|store|shop|club|top|live|fun|vip|pro|page|blog|cash|money|finance|crypto|eth|ke|ng|gh|za|ug|tz|rw|uk|fr|de|pt|br|es|it|nl|eu|us|ca|in|ru|cn';
const URL_PATTERNS: readonly RegExp[] = [
  /\b[a-z][a-z0-9+.-]*:\/\//iu, // any scheme
  /\bwww\s*\.\s*\S/iu,
  new RegExp(
    `\\b[\\p{L}\\p{N}-]+\\s*(?:\\.|\\[\\.\\]|\\(\\.\\)|\\s+dot\\s+)\\s*(?:${TLDS})\\b`,
    'iu',
  ),
  /\b(?:t\.me|wa\.me|bit\.ly|tinyurl|linktr\.ee)\b/iu,
];
const EMAIL_PATTERNS: readonly RegExp[] = [
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/iu,
  /\b[\p{L}\p{N}._%+-]+\s+(?:at|\[at\]|\(at\))\s+[\p{L}\p{N}-]+\s+(?:dot|\.)\s+[a-z]{2,}\b/iu,
];
/** Runs of digits joined by spaces, dots, dashes or parentheses, optionally with `+`. */
const PHONE_CANDIDATE = /\+?[\d(][\d\s().-]{5,}\d/gu;
const PHONE_MIN_DIGITS = 7;

function cleanup(input: string): string {
  return input
    .replace(/\r\n?/gu, '\n')
    .replace(INVISIBLE, (c) => (c === '\n' ? c : ''))
    .normalize('NFC')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function hasPhone(text: string): boolean {
  for (const match of text.matchAll(PHONE_CANDIDATE)) {
    const digits = match[0].replace(/\D/gu, '');
    // Years and scores like "1994" or "4.5" stay below the digit threshold.
    if (digits.length >= PHONE_MIN_DIGITS) return true;
  }
  return false;
}

/** Backend PRD §5.2 bio rules: ≤160 chars, control chars stripped, no URLs/emails/phones. */
export function checkBio(input: string): BioCheck {
  const bio = cleanup(input);
  if (bio.length === 0) return { ok: true, bio: null };
  if (Array.from(bio).length > BIO_MAX) return { ok: false, reason: 'too_long' };
  if (EMAIL_PATTERNS.some((re) => re.test(bio))) return { ok: false, reason: 'contains_email' };
  if (URL_PATTERNS.some((re) => re.test(bio))) return { ok: false, reason: 'contains_url' };
  if (hasPhone(bio)) return { ok: false, reason: 'contains_phone' };
  return { ok: true, bio };
}
