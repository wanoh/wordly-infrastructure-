import type { TileFeedback } from '@wordplay/schemas';

export interface ShareTextInput {
  /** Brand/game title from config (never hardcoded in the engine). */
  readonly title: string;
  /** e.g. "#42" or "Practice". */
  readonly puzzleLabel: string;
  /** Feedback rows only: the share text can never contain letters or the answer. */
  readonly feedback: readonly (readonly TileFeedback[])[];
  readonly maxAttempts: number;
  readonly won: boolean;
  /** Colour-blind palette (orange/blue). */
  readonly highContrast?: boolean;
}

const PALETTE: Record<'standard' | 'highContrast', Record<TileFeedback, string>> = {
  standard: { correct: '🟩', present: '🟨', absent: '⬛' },
  highContrast: { correct: '🟧', present: '🟦', absent: '⬛' },
};

/** Emoji result grid for sharing. Safe for frontends: takes feedback, not guesses. */
export function formatShareText(input: ShareTextInput): string {
  if (input.won && input.feedback.length === 0) {
    throw new RangeError('formatShareText: a win needs at least one row');
  }
  const palette = PALETTE[input.highContrast === true ? 'highContrast' : 'standard'];
  const score = input.won ? String(input.feedback.length) : 'X';
  const grid = input.feedback.map((row) => row.map((f) => palette[f]).join('')).join('\n');
  return `${input.title} ${input.puzzleLabel} ${score}/${input.maxAttempts}\n\n${grid}`;
}
