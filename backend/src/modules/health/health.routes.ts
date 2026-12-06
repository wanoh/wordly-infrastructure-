import { HealthLiveResponse, HealthReadyResponse, type HealthCheckStatus } from '@wordplay/schemas';
import { Router } from 'express';
import { sendJson } from '../../http/respond.ts';

/** A dependency probe: resolves when healthy, rejects otherwise. */
export type ReadinessCheck = () => Promise<unknown>;

const CHECK_TIMEOUT_MS = 2000;

async function probe(check: ReadinessCheck): Promise<HealthCheckStatus> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('timeout'));
    }, CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([check(), timeout]);
    return 'ok';
  } catch {
    return 'fail';
  } finally {
    clearTimeout(timer);
  }
}

/** Backend PRD §5.10. Mounted at the root (not `/v1`) for load balancer probes. */
export function healthRouter(
  checks: Readonly<Record<string, ReadinessCheck>>,
  version: string,
): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/health/live', (_req, res) => {
    sendJson(res, HealthLiveResponse, { status: 'ok', version });
  });

  router.get('/health/ready', async (req, res) => {
    const entries = await Promise.all(
      Object.entries(checks).map(async ([name, check]) => [name, await probe(check)] as const),
    );
    const results = Object.fromEntries(entries);
    const ok = entries.every(([, status]) => status === 'ok');
    if (!ok) req.log.warn({ checks: results }, 'readiness check failed');
    sendJson(
      res,
      HealthReadyResponse,
      { status: ok ? 'ok' : 'unavailable', checks: results },
      ok ? 200 : 503,
    );
  });

  return router;
}
