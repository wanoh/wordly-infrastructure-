/** Languages with a defined alphabet. English (A–Z) only in MVP (General PRD §7.1). */
export type Language = 'en';

export type NormalizeError = 'VALIDATION_FAILED' | 'INVALID_GUESS_LENGTH';

export type NormalizeResult =
  | { readonly ok: true; readonly word: string }
  | { readonly ok: false; readonly error: NormalizeError };

const ALPHABET: Record<Language, RegExp> = {
  en: /^[A-Za-z]+$/,
};

/**
 * Normalize raw player input: trim, NFC, validate alphabet, uppercase, check length.
 *
 * The alphabet is checked *before* uppercasing so that characters which expand or fold
 * into A–Z under `toUpperCase` (e.g. `ß` → `SS`, `ﬁ` → `FI`, dotless `ı` → `I`) are
 * rejected instead of silently becoming a different guess.
 */
export function normalize(
  input: string,
  options: { readonly wordLength: number; readonly language?: Language },
): NormalizeResult {
  const nfc = input.trim().normalize('NFC');
  if (!ALPHABET[options.language ?? 'en'].test(nfc)) {
    return { ok: false, error: 'VALIDATION_FAILED' };
  }
  const word = nfc.toUpperCase();
  if (word.length !== options.wordLength) {
    return { ok: false, error: 'INVALID_GUESS_LENGTH' };
  }
  return { ok: true, word };
}
