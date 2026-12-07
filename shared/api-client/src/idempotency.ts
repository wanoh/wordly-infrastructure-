/**
 * Idempotency-Key helper (Backend PRD §5). Create one key per user intent (e.g. one tap on
 * "Play") and pass it again on your own retries; the server then replays the first result
 * instead of acting twice. The client sends a fresh key when none is given, and reuses it
 * for its automatic network retries.
 */
export function newIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}
