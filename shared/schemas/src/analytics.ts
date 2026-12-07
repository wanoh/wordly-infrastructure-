import { z } from 'zod';

/**
 * First-party, pseudonymous analytics events (General PRD §13). Apps never use raw event
 * names (Shared PRD §2). Properties must never carry personal data, answers, free text,
 * addresses or error messages: only fixed enums, counts and opaque ids.
 * Events are added here as the features that emit them land.
 */
export const ANALYTICS_EVENT_NAMES = ['landing_viewed', 'play_cta_tapped', 'client_error'] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENT_NAMES)[number];

/** Where an app runs (UX bucket only, never a security signal). */
export const AnalyticsChannel = z.enum(['minipay', 'web']);
export type AnalyticsChannel = z.output<typeof AnalyticsChannel>;

const noProps = z.strictObject({});

export const AnalyticsEvent = z.discriminatedUnion('name', [
  z.strictObject({ name: z.literal('landing_viewed'), props: noProps }),
  z.strictObject({ name: z.literal('play_cta_tapped'), props: noProps }),
  z.strictObject({
    name: z.literal('client_error'),
    props: z.strictObject({
      /** `render` = caught by an error boundary; `unhandled` = window error/rejection. */
      kind: z.enum(['render', 'unhandled']),
      /** Next.js error digest (an opaque hash), never the message. */
      digest: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,64}$/)
        .optional(),
      /** Route pattern (e.g. `/match/[id]`), never the concrete URL. */
      route: z
        .string()
        .regex(/^\/[A-Za-z0-9_\-/[\]]{0,99}$/)
        .optional(),
    }),
  }),
]);
export type AnalyticsEvent = z.output<typeof AnalyticsEvent>;
