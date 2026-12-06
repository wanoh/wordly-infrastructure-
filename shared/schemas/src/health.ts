import { z } from 'zod';

/** `GET /health/live` (Backend PRD §5.10). */
export const HealthLiveResponse = z.object({
  status: z.literal('ok'),
  /** Deployed commit (or "dev"). Lets deploy jobs confirm the new release is live. */
  version: z.string().min(1),
});
export type HealthLiveResponse = z.output<typeof HealthLiveResponse>;

export const HealthCheckStatus = z.enum(['ok', 'fail']);
export type HealthCheckStatus = z.output<typeof HealthCheckStatus>;

/** `GET /health/ready`: DB and Redis are fatal; chain (added in M5/M7) is reported only. */
export const HealthReadyResponse = z.object({
  status: z.enum(['ok', 'unavailable']),
  checks: z.record(z.string(), HealthCheckStatus),
});
export type HealthReadyResponse = z.output<typeof HealthReadyResponse>;
