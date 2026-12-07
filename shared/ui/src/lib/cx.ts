/** Joins class names, skipping falsy values. */
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/** Replaces `{name}` placeholders (labels stay plain, serializable strings). */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/gu, (whole, key: string) =>
    key in values ? String(values[key]) : whole,
  );
}

/**
 * Letters of a word as code points. Game words are normalized server-side to one code
 * point per letter, so this matches the server's indexing.
 */
export function chars(word: string): string[] {
  return Array.from(word);
}
