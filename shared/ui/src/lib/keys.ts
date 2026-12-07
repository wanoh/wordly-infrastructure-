/** `ENTER`, `BACKSPACE`, or one uppercase letter of the game's alphabet. */
export type GameKey = string;

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  /** The element that has focus; typing into a form field is never a game key. */
  target?: { tagName?: string; isContentEditable?: boolean } | null;
}

const EDITABLE = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * Maps a physical key press to a game key, or null to ignore it. Only single letters of
 * the given alphabet count; held keys repeat for Backspace only.
 */
export function keyFromEvent(event: KeyLike, alphabet: ReadonlySet<string>): GameKey | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const target = event.target;
  if (target && (target.isContentEditable || EDITABLE.has(target.tagName ?? ''))) return null;
  if (event.key === 'Backspace') return 'BACKSPACE';
  if (event.repeat) return null;
  if (event.key === 'Enter') return 'ENTER';
  if (Array.from(event.key).length !== 1) return null;
  const letter = event.key.toLocaleUpperCase('en');
  return alphabet.has(letter) ? letter : null;
}
