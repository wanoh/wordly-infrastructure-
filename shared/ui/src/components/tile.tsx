import type { TileFeedback } from '@wordplay/schemas';
import { cx } from '../lib/cx.js';

export type TileState = 'empty' | 'filled' | TileFeedback;

const FILLS: Record<TileState, string> = {
  empty: 'border-2 border-line bg-surface text-ink',
  filled: 'border-2 border-ink-muted bg-surface text-ink',
  correct: 'bg-tile-correct text-on-tile',
  present: 'bg-tile-present text-on-tile',
  absent: 'bg-tile-absent text-on-tile',
};

/** Staggered reveal delays (classes, not inline styles: the CSP forbids style attributes). */
const REVEAL_DELAYS = [
  '[animation-delay:0ms]',
  '[animation-delay:120ms]',
  '[animation-delay:240ms]',
  '[animation-delay:360ms]',
  '[animation-delay:480ms]',
  '[animation-delay:600ms]',
  '[animation-delay:720ms]',
  '[animation-delay:840ms]',
] as const;

/**
 * Corner mark so feedback is never colour-only (General PRD §7, WCAG 1.4.1): a check for
 * correct, a two-way arrow for present, nothing for absent.
 */
export function FeedbackMark({ state, className }: { state: TileState; className?: string }) {
  if (state === 'correct') {
    return (
      <svg aria-hidden="true" viewBox="0 0 12 12" className={className} data-mark="correct">
        <path d="M2 6.5 5 9.5 10 3" fill="none" stroke="currentColor" strokeWidth="2" />
      </svg>
    );
  }
  if (state === 'present') {
    return (
      <svg aria-hidden="true" viewBox="0 0 12 12" className={className} data-mark="present">
        <path
          d="M1 6h10M3.5 3.5 1 6l2.5 2.5M8.5 3.5 11 6 8.5 8.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        />
      </svg>
    );
  }
  return null;
}

export interface TileProps {
  letter?: string;
  state: TileState;
  /** Position in the row, for the staggered flip when `reveal` is set. */
  index?: number;
  /** Play the flip animation (only for the row the server just evaluated). */
  reveal?: boolean;
  /** Pop when a letter is typed. */
  pop?: boolean;
}

/** One letter square. Decorative for assistive tech: the Board row carries the label. */
export function Tile({ letter = '', state, index = 0, reveal = false, pop = false }: TileProps) {
  return (
    <div
      aria-hidden="true"
      data-state={state}
      className={cx(
        'relative flex aspect-square w-full items-center justify-center rounded-md',
        'text-[length:min(8cqw,2rem)] leading-none font-bold uppercase select-none',
        FILLS[state],
        reveal && 'motion-safe:animate-tile-flip',
        reveal && REVEAL_DELAYS[Math.min(index, REVEAL_DELAYS.length - 1)],
        pop && 'motion-safe:animate-tile-pop',
      )}
    >
      {letter}
      <FeedbackMark state={state} className="absolute top-0.5 right-0.5 size-[28%] max-w-3.5" />
    </div>
  );
}
