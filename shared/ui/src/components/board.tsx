import type { TileFeedback } from '@wordplay/schemas';
import { chars, cx, fill } from '../lib/cx.js';
import type { EvaluatedGuess } from '../lib/feedback.js';
import { Tile, type TileState } from './tile.js';

export interface BoardLabels {
  board: string;
  /** `{n}` = row number, `{total}` = rows. */
  row: string;
  empty: string;
  states: Record<TileFeedback, string>;
}

export const BOARD_LABELS_EN: BoardLabels = {
  board: 'Game board',
  row: 'Guess {n} of {total}',
  empty: 'empty',
  states: { correct: 'correct', present: 'in the word, wrong spot', absent: 'not in the word' },
};

/** Column/row counts as classes (no inline styles under the CSP). Lengths 4–8, rows 4–8. */
const COLS: Record<number, { grid: string; size: string }> = {
  4: { grid: 'grid-cols-4', size: '[--cols:4]' },
  5: { grid: 'grid-cols-5', size: '[--cols:5]' },
  6: { grid: 'grid-cols-6', size: '[--cols:6]' },
  7: { grid: 'grid-cols-7', size: '[--cols:7]' },
  8: { grid: 'grid-cols-8', size: '[--cols:8]' },
};
const ROWS: Record<number, string> = {
  4: '[--rows:4]',
  5: '[--rows:5]',
  6: '[--rows:6]',
  7: '[--rows:7]',
  8: '[--rows:8]',
};

export interface BoardProps {
  wordLength: number;
  maxAttempts: number;
  /** Server-evaluated guesses, oldest first (MiniPay PRD §5: feedback only from the server). */
  guesses: readonly EvaluatedGuess[];
  /** Letters typed in the current row (optimistic typing only). */
  current?: string;
  /** Change this value to shake the current row (e.g. on NOT_IN_WORD_LIST). */
  shakeKey?: number;
  /** Flip the last evaluated row (set right after a guess response). */
  revealLast?: boolean;
  labels?: BoardLabels;
  className?: string;
}

/**
 * Board width: as wide as the container allows, unless the height runs out first. Square
 * tiles with 0.375 rem gaps: width = (H − (rows−1)·gap) · cols/rows + (cols−1)·gap.
 */
const FIT_WIDTH =
  'w-[min(100cqw,calc((100cqh_-_(var(--rows)_-_1)_*_0.375rem)_*_var(--cols)_/_var(--rows)_+_(var(--cols)_-_1)_*_0.375rem))]';

/**
 * The guess grid. Sizes itself to fit its container in both directions (container query
 * units), so board + keyboard fit 360×640 without scrolling when the parent gives it the
 * remaining height (`flex-1 min-h-0`).
 */
export function Board({
  wordLength,
  maxAttempts,
  guesses,
  current = '',
  shakeKey,
  revealLast = false,
  labels = BOARD_LABELS_EN,
  className,
}: BoardProps) {
  const cols = COLS[wordLength];
  const rows = ROWS[maxAttempts];
  if (cols === undefined || rows === undefined) {
    throw new RangeError('Board supports word lengths and attempts from 4 to 8');
  }
  const typing = guesses.length < maxAttempts;
  return (
    <div
      className={cx('flex size-full items-center justify-center [container-type:size]', className)}
    >
      <div
        role="group"
        aria-label={labels.board}
        className={cx('grid gap-1.5', rows, cols.size, FIT_WIDTH)}
      >
        {Array.from({ length: maxAttempts }, (_, r) => {
          const evaluated = guesses[r];
          const isCurrent = typing && r === guesses.length;
          const letters = evaluated
            ? evaluated.guess.toUpperCase()
            : isCurrent
              ? current.toUpperCase()
              : '';
          const rowLabel = fill(labels.row, { n: r + 1, total: maxAttempts });
          const description = evaluated
            ? chars(letters)
                .map((l, i) => {
                  const state = evaluated.feedback[i];
                  return state ? `${l} ${labels.states[state]}` : l;
                })
                .join(', ')
            : letters.length > 0
              ? chars(letters).join(' ')
              : labels.empty;
          return (
            <div
              key={
                isCurrent && shakeKey !== undefined
                  ? `r${String(r)}-${String(shakeKey)}`
                  : `r${String(r)}`
              }
              role="group"
              aria-label={`${rowLabel}: ${description}`}
              className={cx(
                'grid gap-1.5',
                cols.grid,
                isCurrent &&
                  shakeKey !== undefined &&
                  shakeKey > 0 &&
                  'motion-safe:animate-row-shake',
              )}
            >
              {Array.from({ length: wordLength }, (_, i) => {
                const letter = letters[i] ?? '';
                const feedback = evaluated?.feedback[i];
                const state: TileState = feedback ?? (letter ? 'filled' : 'empty');
                return (
                  <Tile
                    key={i}
                    letter={letter}
                    state={state}
                    index={i}
                    reveal={revealLast && evaluated !== undefined && r === guesses.length - 1}
                    pop={isCurrent && letter !== '' && i === letters.length - 1}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
