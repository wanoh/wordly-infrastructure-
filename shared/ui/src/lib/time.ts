/** Milliseconds until `targetMs`, using the server clock (`serverOffsetMs` = server − client). */
export function remainingMs(targetMs: number, clientNowMs: number, serverOffsetMs = 0): number {
  return Math.max(0, targetMs - (clientNowMs + serverOffsetMs));
}

/** `H:MM:SS` (hours unpadded, may exceed 24) or `M:SS` under an hour; rounds up. */
export function formatCountdown(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${String(h)}:${pad(m)}:${pad(s)}` : `${String(m)}:${pad(s)}`;
}

/** ISO 8601 duration for `<time dateTime>`, e.g. `PT3H4M5S`. */
export function isoDuration(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `PT${String(h)}H${String(m)}M${String(s)}S`;
}
