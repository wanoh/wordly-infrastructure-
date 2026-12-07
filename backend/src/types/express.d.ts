import type { Logger } from 'pino';
import type { AuthSession } from '../modules/identity/session.service.ts';

declare global {
  namespace Express {
    interface Request {
      /** Request id (validated inbound `X-Request-Id` or generated). */
      id: string;
      /** Logger bound to this request's id. */
      log: Logger;
      /** Set by `loadSession` when the `wp_session` cookie is valid. */
      auth?: AuthSession;
    }
  }
}

export {};
