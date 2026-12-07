import { NICKNAME_BLOCKLIST } from './blocklist.ts';

export const NICKNAME_MIN = 3;
export const NICKNAME_MAX = 20;

export type NicknameRejection =
  'too_short' | 'too_long' | 'invalid_characters' | 'mixed_scripts' | 'blocked';

export type NicknameCheck =
  { ok: true; nickname: string; skeleton: string } | { ok: false; reason: NicknameRejection };

/** PRD §5.2 charset: letters, numbers, `_`, space, `.`, `-`. Marks (\p{M}) are excluded. */
const ALLOWED = /^[\p{L}\p{N}_ .-]+$/u;
const HAS_ALNUM = /[\p{L}\p{N}]/u;
const SEPARATORS = /[ _.-]/gu;

/**
 * Scripts a single nickname may draw from. Japanese mixes three scripts and Korean two, so
 * those count as one. Common characters (ASCII digits, separators) belong to every set.
 */
const SCRIPT_GROUPS: readonly (readonly string[])[] = [
  ['Latin'],
  ['Cyrillic'],
  ['Greek'],
  ['Arabic'],
  ['Hebrew'],
  ['Han', 'Hiragana', 'Katakana'],
  ['Han', 'Hangul'],
  ['Devanagari'],
  ['Bengali'],
  ['Ethiopic'],
  ['Thai'],
  ['Georgian'],
  ['Armenian'],
];
const SCRIPTS = [...new Set(SCRIPT_GROUPS.flat())];
const SCRIPT_RE = new Map(SCRIPTS.map((s) => [s, new RegExp(`^\\p{Script=${s}}$`, 'u')]));
const COMMON = /^[\p{Script=Common}\p{Script=Inherited}]$/u;

function scriptOf(char: string): string {
  if (COMMON.test(char)) return 'Common';
  for (const [name, re] of SCRIPT_RE) if (re.test(char)) return name;
  return 'Other';
}

function isSingleScript(value: string): boolean {
  const used = new Set<string>();
  for (const char of value) {
    const script = scriptOf(char);
    if (script !== 'Common') used.add(script);
  }
  if (used.size <= 1) return true;
  return SCRIPT_GROUPS.some((group) => [...used].every((s) => group.includes(s)));
}

/** Lowercase look-alikes → Latin (subset of Unicode TR39 confusables relevant to names). */
const CONFUSABLES: Readonly<Record<string, string>> = {
  // Cyrillic (lowercase forms of letters whose capitals also look Latin)
  а: 'a',
  в: 'b',
  е: 'e',
  ё: 'e',
  з: '3',
  і: 'i',
  ї: 'i',
  ј: 'j',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  п: 'n',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  ѕ: 's',
  ԁ: 'd',
  һ: 'h',
  ӏ: 'l',
  // Greek
  α: 'a',
  β: 'b',
  γ: 'y',
  ε: 'e',
  ζ: 'z',
  η: 'n',
  ι: 'i',
  κ: 'k',
  μ: 'u',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
  ω: 'w',
  ς: 's',
  σ: 'o',
  // Latin folds
  ß: 'ss',
  ı: 'i',
  ł: 'l',
  ø: 'o',
  đ: 'd',
  ħ: 'h',
  // Digits used as letters
  '0': 'o',
  '1': 'l',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '|': 'l',
};

/** Variant used only for blocklist checks: `1`, `l` and `i` all read as `i`. */
const I_VARIANT: Readonly<Record<string, string>> = { l: 'i' };

function fold(value: string): string {
  // Strip Latin/Greek/Cyrillic diacritics only (U+0300–036F); Japanese voicing marks stay.
  const base = value.normalize('NFKC').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/gu, '');
  let out = '';
  for (const char of base.normalize('NFC')) out += CONFUSABLES[char] ?? char;
  return out;
}

/**
 * Uniqueness key stored in `player_profiles.nickname_norm`: case, look-alikes, diacritics
 * and separators folded, so "Paul", "pau1" and "P.a.u.l" are the same nickname.
 */
export function nicknameSkeleton(nickname: string): string {
  return fold(nickname).replace(SEPARATORS, '');
}

const iVariant = (skeleton: string) => Array.from(skeleton, (c) => I_VARIANT[c] ?? c).join('');

function words(nickname: string): string[] {
  return nickname
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(SEPARATORS)
    .map((w) => w.replace(/^\p{N}+|\p{N}+$/gu, ''))
    .filter((w) => w.length > 0);
}

function isBlocked(nickname: string): boolean {
  const compact = nicknameSkeleton(nickname);
  const compactVariants = [compact, iVariant(compact)];
  for (const term of NICKNAME_BLOCKLIST.anywhere) {
    const t = nicknameSkeleton(term);
    if (compactVariants.some((v, i) => v.includes(i === 0 ? t : iVariant(t)))) return true;
  }
  for (const word of words(nickname)) {
    const w = nicknameSkeleton(word);
    for (const term of NICKNAME_BLOCKLIST.wholeWord) {
      const t = nicknameSkeleton(term);
      if (w === t || iVariant(w) === iVariant(t)) return true;
    }
  }
  return false;
}

/** Display form: NFKC, trimmed, inner whitespace runs collapsed to one space. */
export function normalizeNickname(input: string): string {
  return input.normalize('NFKC').trim().replace(/ {2,}/gu, ' ');
}

/** Backend PRD §5.2 nickname rules. Order matters: the first failing rule is reported. */
export function checkNickname(input: string): NicknameCheck {
  const nickname = normalizeNickname(input);
  const length = Array.from(nickname).length;
  if (length === 0) return { ok: false, reason: 'too_short' };
  if (!ALLOWED.test(nickname) || (length > 0 && !HAS_ALNUM.test(nickname))) {
    return length < NICKNAME_MIN && ALLOWED.test(nickname)
      ? { ok: false, reason: 'too_short' }
      : { ok: false, reason: 'invalid_characters' };
  }
  if (length < NICKNAME_MIN) return { ok: false, reason: 'too_short' };
  if (length > NICKNAME_MAX) return { ok: false, reason: 'too_long' };
  if (!isSingleScript(nickname)) return { ok: false, reason: 'mixed_scripts' };
  if (isBlocked(nickname)) return { ok: false, reason: 'blocked' };
  return { ok: true, nickname, skeleton: nicknameSkeleton(nickname) };
}
