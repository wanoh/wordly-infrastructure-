import { formatShareText } from '@wordplay/game-engine/share';
import type { EvaluatedGuess } from '@wordplay/ui';

/**
 * Emoji grid for sharing (MiniPay PRD §5). Built from feedback only, so it can never carry
 * letters or the answer.
 */
export function resultShareText(input: {
  title: string;
  /** Puzzle date for the daily, a label such as "Practice" otherwise. */
  puzzleLabel: string;
  rows: readonly EvaluatedGuess[];
  maxAttempts: number;
  won: boolean;
  highContrast: boolean;
}): string {
  return formatShareText({
    title: input.title,
    puzzleLabel: input.puzzleLabel,
    feedback: input.rows.map((r) => r.feedback),
    maxAttempts: input.maxAttempts,
    won: input.won,
    highContrast: input.highContrast,
  });
}

export type ShareOutcome = 'share_sheet' | 'clipboard' | 'cancelled' | 'failed';

interface ShareHost {
  share?: (data: { text: string }) => Promise<void>;
  clipboard?: { writeText(text: string): Promise<void> };
}

/** Web Share API when the WebView has it, else copy to the clipboard. */
export async function shareResult(
  text: string,
  host: ShareHost = navigator,
): Promise<ShareOutcome> {
  if (typeof host.share === 'function') {
    try {
      await host.share({ text });
      return 'share_sheet';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return 'cancelled';
      // Some WebViews expose share() but refuse it: fall back to copying.
    }
  }
  try {
    if (!host.clipboard) return 'failed';
    await host.clipboard.writeText(text);
    return 'clipboard';
  } catch {
    return 'failed';
  }
}
