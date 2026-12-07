import { z } from 'zod';
import { IsoDateTime } from './primitives.js';

/** Cookie and header names shared by the backend and every client (Backend PRD §5.1). */
export const SESSION_COOKIE = 'wp_session';
export const CSRF_COOKIE = 'wp_csrf';
export const DEVICE_COOKIE = 'wp_device';
export const CSRF_HEADER = 'X-CSRF-Token';

export const SESSION_CHANNELS = ['minipay', 'web', 'admin'] as const;
export const SessionChannel = z.enum(SESSION_CHANNELS);
export type SessionChannel = z.output<typeof SessionChannel>;

/**
 * The caller's current session. `csrfToken` is also in the readable `wp_csrf` cookie, but
 * clients on another site cannot read that cookie, so they keep this value in memory and
 * send it as `X-CSRF-Token` on every state-changing request.
 */
export const SessionView = z.object({
  channel: SessionChannel,
  expiresAt: IsoDateTime,
  csrfToken: z.string().min(1),
});
export type SessionView = z.output<typeof SessionView>;
