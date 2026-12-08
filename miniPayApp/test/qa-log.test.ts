import { describe, expect, it } from 'vitest';
import { appendEvent, parseLog, QA_LOG_MAX, qaReport, type QaEvent } from '../src/qa/qa-log';

const e = (i: number): QaEvent => ({
  at: `2026-12-08T10:00:${String(i % 60).padStart(2, '0')}Z`,
  event: `e${String(i)}`,
  auth: 'authenticated',
});

describe('qa log', () => {
  it('parses a stored log and survives damage', () => {
    expect(parseLog(null)).toEqual([]);
    expect(parseLog('not json')).toEqual([]);
    expect(parseLog('{"a":1}')).toEqual([]);
    expect(parseLog(JSON.stringify([e(1), { at: 1 }, e(2)]))).toEqual([e(1), e(2)]);
  });

  it('keeps the newest entries only', () => {
    let log: QaEvent[] = [];
    for (let i = 0; i < QA_LOG_MAX + 5; i++) log = appendEvent(log, e(i));
    expect(log).toHaveLength(QA_LOG_MAX);
    expect(log[0]).toEqual(e(5));
    expect(parseLog(JSON.stringify([...log, e(999)]))).toHaveLength(QA_LOG_MAX);
  });

  it('report lists facts and events, and has no wallet address', () => {
    const text = qaReport(
      {
        deployEnv: 'local',
        expectedChainId: '11142220',
        apiSameOrigin: true,
        isMiniPay: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14)',
        auth: 'authenticated',
        chainId: 11142220,
        newPlayer: false,
        csrfCookie: true,
        session: 'minipay, expires 2027-01-07T10:00:00.000Z',
      },
      [e(1)],
      new Date('2026-12-08T10:01:00Z'),
    );
    expect(text).toContain('auth: authenticated (chain 11142220), returning player');
    expect(text).toContain('API same origin: yes');
    expect(text).toContain('  2026-12-08T10:00:01Z e1 [authenticated]');
    expect(text).not.toMatch(/0x[0-9a-f]{40}/i);
  });
});
