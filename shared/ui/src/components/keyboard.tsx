'use client';

import type { TileFeedback } from '@wordplay/schemas';
import { useMemo } from 'react';
import { usePhysicalKeyboard } from '../hooks.js';
import { chars, cx } from '../lib/cx.js';
import type { GameKey } from '../lib/keys.js';
import { FeedbackMark } from './tile.js';

export const QWERTY_LAYOUT: readonly (readonly GameKey[])[] = [
  chars('QWERTYUIOP'),
  chars('ASDFGHJKL'),
  ['ENTER', ...chars('ZXCVBNM'), 'BACKSPACE'],
];

export interface KeyboardLabels {
  keyboard: string;
  enter: string;
  backspace: string;
  states: Record<TileFeedback, string>;
}

export const KEYBOARD_LABELS_EN: KeyboardLabels = {
  keyboard: 'Keyboard',
  enter: 'Enter',
  backspace: 'Delete letter',
  states: { correct: 'correct', present: 'in the word, wrong spot', absent: 'not in the word' },
};

const KEY_FILLS: Record<TileFeedback | 'unknown', string> = {
  unknown: 'bg-line text-ink active:bg-ink-muted/30',
  correct: 'bg-tile-correct text-on-tile',
  present: 'bg-tile-present text-on-tile',
  absent: 'bg-tile-absent text-on-tile opacity-80',
};

export interface KeyboardProps {
  onKey: (key: GameKey) => void;
  /** From `keyStates(guesses)`: server feedback history only. */
  keyStates?: Partial<Record<string, TileFeedback>>;
  layout?: readonly (readonly GameKey[])[];
  /** E.g. while a guess is submitting or the game is over. */
  disabled?: boolean;
  /** Also listen to a physical keyboard (default true). */
  physical?: boolean;
  labels?: KeyboardLabels;
  className?: string;
}

/**
 * On-screen keyboard. Keys are 52 px tall and share the row width; on a 360 px screen a
 * 10-key row cannot reach 44 px width (DECISIONS_LOG M3-2).
 */
export function Keyboard({
  onKey,
  keyStates = {},
  layout = QWERTY_LAYOUT,
  disabled = false,
  physical = true,
  labels = KEYBOARD_LABELS_EN,
  className,
}: KeyboardProps) {
  const alphabet = useMemo(
    () => new Set(layout.flat().filter((k) => k !== 'ENTER' && k !== 'BACKSPACE')),
    [layout],
  );
  usePhysicalKeyboard(onKey, { enabled: physical && !disabled, alphabet });
  return (
    <div
      role="group"
      aria-label={labels.keyboard}
      className={cx('flex flex-col gap-1.5', className)}
    >
      {layout.map((row, r) => (
        <div key={r} className="flex justify-center gap-1.5">
          {row.map((key) => {
            const special = key === 'ENTER' || key === 'BACKSPACE';
            const state = special ? undefined : keyStates[key];
            const label = special
              ? key === 'ENTER'
                ? labels.enter
                : labels.backspace
              : state
                ? `${key}, ${labels.states[state]}`
                : undefined;
            return (
              <button
                key={key}
                type="button"
                disabled={disabled}
                aria-label={label}
                data-key={key}
                data-state={state ?? 'unknown'}
                onClick={() => {
                  onKey(key);
                }}
                className={cx(
                  'relative flex h-[3.25rem] min-w-0 items-center justify-center rounded-md font-bold uppercase select-none',
                  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand',
                  'disabled:opacity-50 touch-manipulation',
                  special ? 'flex-[1.5] px-1 text-xs' : 'flex-1 text-base',
                  KEY_FILLS[state ?? 'unknown'],
                )}
              >
                {key === 'BACKSPACE' ? (
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6">
                    <path
                      d="M9 5h11v14H9l-6-7zM12 9l5 6M17 9l-5 6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinejoin="round"
                    />
                  </svg>
                ) : key === 'ENTER' ? (
                  labels.enter
                ) : (
                  key
                )}
                {state && (
                  <FeedbackMark state={state} className="absolute top-0.5 right-0.5 size-2.5" />
                )}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
