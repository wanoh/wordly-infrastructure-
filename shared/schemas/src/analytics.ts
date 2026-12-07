import { z } from 'zod';

/**
 * First-party, pseudonymous analytics events (General PRD §13). Apps never use raw event
 * names (Shared PRD §2). Properties must never carry personal data, answers, free text,
 * addresses or error messages: only fixed enums, counts and opaque ids.
 * Events are added here as the features that emit them land.
 */
export const ANALYTICS_EVENT_NAMES = [
  'landing_viewed',
  'play_cta_tapped',
  'client_error',
  'auth_result',
  'proof_result',
  'game_started',
  'game_finished',
  'result_shared',
] as const;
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
  /** Where automatic sign-in ended up (PRD metric: wallet-connect success). */
  z.strictObject({
    name: z.literal('auth_result'),
    props: z.strictObject({
      result: z.enum([
        'authenticated',
        'proof_required',
        'unsupported',
        'network_mismatch',
        'error',
      ]),
      /** Error kind or unsupported reason, from fixed lists. */
      detail: z
        .string()
        .regex(/^[a-z_]{1,32}$/)
        .optional(),
    }),
  }),
  /** Outcome of a wallet proof the player started (PRD metric: wallet-proof completion). */
  z.strictObject({
    name: z.literal('proof_result'),
    props: z.strictObject({
      result: z.enum([
        'confirmed',
        'rejected',
        'wallet_error',
        'expired',
        'tx_failed',
        'proof_mismatch',
        'timeout',
        'unavailable',
      ]),
    }),
  }),
  // Gameplay funnel (General PRD §13). Never the guesses, the answer or the session id.
  z.strictObject({
    name: z.literal('game_started'),
    props: z.strictObject({ mode: z.enum(['daily', 'practice']), resumed: z.boolean() }),
  }),
  z.strictObject({
    name: z.literal('game_finished'),
    props: z.strictObject({
      mode: z.enum(['daily', 'practice']),
      result: z.enum(['won', 'lost', 'expired']),
      attempts: z.int().min(0).max(10),
    }),
  }),
  z.strictObject({
    name: z.literal('result_shared'),
    props: z.strictObject({
      mode: z.enum(['daily', 'practice']),
      method: z.enum(['share_sheet', 'clipboard']),
    }),
  }),
]);
export type AnalyticsEvent = z.output<typeof AnalyticsEvent>;
