import type { TileFeedback } from '@wordplay/schemas';

/**
 * Score a normalized guess against a normalized answer (General PRD §7.1, normative).
 *
 * Pass 1 marks exact matches `correct` and counts the answer letters left unmatched.
 * Pass 2 marks a letter `present` only while its remaining count is > 0, else `absent`.
 */
export function evaluate(guess: string, answer: string): TileFeedback[] {
  if (guess.length !== answer.length || answer.length === 0) {
    throw new RangeError('evaluate: guess and answer must be non-empty and equal length');
  }

  const feedback: TileFeedback[] = new Array<TileFeedback>(answer.length).fill('absent');
  const remaining = new Map<string, number>();

  for (let i = 0; i < answer.length; i++) {
    const a = answer.charAt(i);
    if (guess.charAt(i) === a) {
      feedback[i] = 'correct';
    } else {
      remaining.set(a, (remaining.get(a) ?? 0) + 1);
    }
  }

  for (let i = 0; i < guess.length; i++) {
    if (feedback[i] === 'correct') continue;
    const g = guess.charAt(i);
    const left = remaining.get(g) ?? 0;
    if (left > 0) {
      feedback[i] = 'present';
      remaining.set(g, left - 1);
    }
  }

  return feedback;
}

export function isWin(feedback: readonly TileFeedback[]): boolean {
  return feedback.length > 0 && feedback.every((f) => f === 'correct');
}

const TO_WIRE: Record<TileFeedback, string> = { correct: 'C', present: 'P', absent: 'A' };
const FROM_WIRE: Readonly<Record<string, TileFeedback>> = {
  C: 'correct',
  P: 'present',
  A: 'absent',
};

/** `['correct','present','absent']` → `"CPA"` (Shared PRD §3 wire format). */
export function toFeedbackWire(feedback: readonly TileFeedback[]): string {
  return feedback.map((f) => TO_WIRE[f]).join('');
}

export function fromFeedbackWire(wire: string): TileFeedback[] {
  const feedback: TileFeedback[] = [];
  for (let i = 0; i < wire.length; i++) {
    const f = FROM_WIRE[wire.charAt(i)];
    if (f === undefined) throw new RangeError(`fromFeedbackWire: invalid character at ${i}`);
    feedback.push(f);
  }
  return feedback;
}
