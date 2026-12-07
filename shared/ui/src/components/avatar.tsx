import { cx } from '../lib/cx.js';

/** Background tokens that all keep white text at ≥ 4.5:1 in both palettes. */
const BACKGROUNDS = [
  'bg-brand',
  'bg-brand-strong',
  'bg-tile-correct',
  'bg-tile-present',
  'bg-tile-absent',
  'bg-ink',
] as const;

const SIZES = {
  sm: 'size-10 text-base',
  md: 'size-14 text-xl',
  lg: 'size-20 text-3xl',
} as const;

/** Stable index from any string (FNV-1a), so a player keeps the same colour everywhere. */
export function avatarTone(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % BACKGROUNDS.length;
}

/** First letter or number of a name, upper-cased; `?` when there is none yet. */
export function avatarInitial(name: string | null | undefined): string {
  const first = Array.from(name ?? '').find((c) => /[\p{L}\p{N}]/u.test(c));
  return first === undefined ? '?' : first.toLocaleUpperCase();
}

export interface AvatarProps {
  /** Nickname (or handle) the initial is taken from. */
  name: string | null | undefined;
  /** Stable id for the colour, e.g. the public handle. */
  seed: string;
  size?: keyof typeof SIZES;
  /** Spoken name when the avatar stands alone; omit when the name is shown next to it. */
  label?: string;
  className?: string;
}

/**
 * The default avatar: an initial on a colour picked from the handle. Preset and shop
 * avatars (General PRD C7, cosmetics) replace it once inventory exists.
 */
export function Avatar({ name, seed, size = 'md', label, className }: AvatarProps) {
  return (
    <span
      {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-full font-bold text-on-brand select-none',
        BACKGROUNDS[avatarTone(seed)],
        SIZES[size],
        className,
      )}
    >
      {avatarInitial(name)}
    </span>
  );
}
