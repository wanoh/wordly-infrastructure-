import type { Logger } from 'pino';

declare global {
  namespace Express {
    interface Request {
      /** Request id (validated inbound `X-Request-Id` or generated). */
      id: string;
      /** Logger bound to this request's id. */
      log: Logger;
    }
  }
}

export {};
