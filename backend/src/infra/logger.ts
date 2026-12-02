import { pino, type Logger } from 'pino';
import type { Config } from '../config/env.ts';

/**
 * Structured logger. CLAUDE.md rule 11: never log tokens, credentials, answers or full IPs.
 * Redaction is a safety net; callers must still not pass such values.
 */
export function createLogger(config: Pick<Config, 'LOG_LEVEL' | 'PROCESS_TYPE'>): Logger {
  return pino({
    level: config.LOG_LEVEL,
    base: { service: 'wordplay-backend', process: config.PROCESS_TYPE },
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        'res.headers["set-cookie"]',
        '*.password',
        '*.token',
        '*.sessionToken',
        '*.deviceCredential',
        '*.answer',
        'answer',
      ],
      censor: '[redacted]',
    },
  });
}
