import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { runIndexer, type StreamTick } from '../src/modules/blockchain/indexer.ts';

const tick = (lag: bigint, behind: boolean, events = 0): StreamTick => ({
  stream: 'walletProof',
  status: 'indexed',
  events,
  lastBlock: 100n,
  head: 100n + lag,
  lag,
  behind,
});

interface Line {
  level: number;
  msg: string;
  lag?: number;
  errName?: string;
}

function logger() {
  const lines: Line[] = [];
  const log = pino({ level: 'debug' }, { write: (s: string) => lines.push(JSON.parse(s) as Line) });
  return { log, lines };
}

describe('runIndexer (M7-2)', () => {
  it('catches up without sleeping, warns on lag, survives errors and stops', async () => {
    const results: (StreamTick[] | Error)[] = [
      [tick(500n, true, 3)],
      [tick(130n, true)],
      new Error('rpc down'),
      [tick(3n, false)],
    ];
    let calls = 0;
    const indexer = {
      tick: vi.fn(() => {
        const next = results[calls] ?? [tick(3n, false)];
        calls += 1;
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      }),
    };
    const { log, lines } = logger();
    const running = runIndexer({ indexer, pollMs: 20, lagAlertBlocks: 120, logger: log });
    await vi.waitFor(() => {
      expect(calls).toBeGreaterThanOrEqual(5);
    });
    await running.stop();
    const after = calls;
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toBe(after);

    const lagWarnings = lines.filter((l) => l.msg === 'indexer lag');
    expect(lagWarnings.map((l) => l.lag)).toEqual([500, 130]);
    const failed = lines.find((l) => l.msg === 'indexer tick failed');
    expect(failed).toMatchObject({ errName: 'Error' });
    expect(JSON.stringify(lines)).not.toContain('rpc down');
  });

  it('stop() wakes a sleeping loop at once', async () => {
    const indexer = { tick: vi.fn(() => Promise.resolve([tick(3n, false)])) };
    const running = runIndexer({
      indexer,
      pollMs: 60_000,
      lagAlertBlocks: 120,
      logger: logger().log,
    });
    await vi.waitFor(() => {
      expect(indexer.tick).toHaveBeenCalledTimes(1);
    });
    const started = Date.now();
    await running.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
