import { createHash } from 'node:crypto';
import { normalize, type Language } from '@wordplay/game-engine';

export interface WordListProblem {
  line: number;
  reason: 'duplicate' | 'VALIDATION_FAILED' | 'INVALID_GUESS_LENGTH';
}

export interface ParsedWordList {
  /** Normalized (uppercase A–Z), unique, sorted. */
  words: string[];
  problems: WordListProblem[];
}

/**
 * Parses a one-word-per-line file with the same normalization players' guesses get
 * (General PRD §7.1). Blank lines and `#` comments are skipped. Nothing is silently fixed:
 * every rejected line is reported so imports can refuse dirty sources.
 */
export function parseWordList(
  content: string,
  options: { wordLength: number; language: Language },
): ParsedWordList {
  const seen = new Set<string>();
  const problems: WordListProblem[] = [];
  const lines = content.replace(/^\uFEFF/u, '').split(/\r?\n/u);
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) return;
    const result = normalize(line, options);
    if (!result.ok) {
      problems.push({ line: index + 1, reason: result.error });
      return;
    }
    if (seen.has(result.word)) {
      problems.push({ line: index + 1, reason: 'duplicate' });
      return;
    }
    seen.add(result.word);
  });
  return { words: [...seen].sort(), problems };
}

/** SHA-256 over sorted unique words joined by "\n": stable across formatting changes. */
export function canonicalChecksum(words: readonly string[]): string {
  return createHash('sha256')
    .update([...new Set(words)].sort().join('\n'))
    .digest('hex');
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}
