import type { AnalyticsEvent } from '@wordplay/schemas';

/**
 * Analytics stub (Implementation Plan M3-1). Events are typed by `@wordplay/schemas`
 * (type-only import: zod stays out of the bundle) and buffered in memory; nothing leaves
 * the device until the first-party collection endpoint exists. Never add personal data.
 */
const MAX_BUFFER = 50;
const buffer: AnalyticsEvent[] = [];

export function track(event: AnalyticsEvent): void {
  if (buffer.length >= MAX_BUFFER) buffer.shift();
  buffer.push(event);
}

/** Test/debug seam: returns and clears the buffered events. */
export function drainEvents(): AnalyticsEvent[] {
  return buffer.splice(0, buffer.length);
}
