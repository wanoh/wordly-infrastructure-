import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Logger } from 'pino';

const INBOUND_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Assigns `req.id` (accepting a well-formed inbound `X-Request-Id`), echoes it, binds a
 * child logger, and logs one line per request. Query strings, headers, bodies and IPs
 * are never logged (CLAUDE.md rule 11).
 */
export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const inbound = req.get('x-request-id');
    req.id = inbound !== undefined && INBOUND_ID.test(inbound) ? inbound : randomUUID();
    req.log = logger.child({ requestId: req.id });
    res.setHeader('X-Request-Id', req.id);

    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      req.log.info(
        {
          method: req.method,
          path: req.originalUrl.split('?')[0],
          status: res.statusCode,
          durationMs: Math.round(durationMs * 10) / 10,
        },
        'request',
      );
    });
    next();
  };
}
