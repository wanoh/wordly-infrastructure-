import type { TileFeedback } from '@wordplay/schemas';
import { chars } from './cx.js';

const FROM_WIRE: Record<string, TileFeedback> = { C: 'correct', P: 'present', A: 'absent' };

/**
 * Decodes the `C|P|A` wire string (Shared PRD §3) the server sends. Display only: the
 * client never evaluates guesses itself (CLAUDE.md rule 1).
 */
export function parseFeedbackWire(wire: string): TileFeedback[] {
  return chars(wire).map((ch) => {
    const value = FROM_WIRE[ch];
    if (value === undefined) throw new Error(`invalid feedback character: ${ch}`);
    return value;
  });
}

const RANK: Record<TileFeedback, number> = { absent: 0, present: 1, correct: 2 };

export interface EvaluatedGuess {
  guess: string;
  feedback: readonly TileFeedback[];
}

/**
 * Keyboard colours from the server's feedback history (MiniPay PRD §5): each letter shows
 * the best state it has had (correct > present > absent).
 */
export function keyStates(
  guesses: readonly EvaluatedGuess[],
): Partial<Record<string, TileFeedback>> {
  const states: Partial<Record<string, TileFeedback>> = {};
  for (const { guess, feedback } of guesses) {
    chars(guess.toUpperCase()).forEach((letter, i) => {
      const next = feedback[i];
      if (next === undefined) return;
      const prev = states[letter];
      if (prev === undefined || RANK[next] > RANK[prev]) states[letter] = next;
    });
  }
  return states;
}
