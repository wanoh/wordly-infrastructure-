import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  Address,
  CreateGameSessionRequest,
  RecentResult,
  RecentResultsQuery,
  GuessRequest,
  Bytes32,
  ChainId,
  DecimalString,
  ERROR_CODES,
  ErrorCode,
  ErrorEnvelope,
  FeatureKey,
  FeedbackWire,
  Hex,
  IsoDateTime,
  TileFeedback,
  Uuid,
  parseDecimalString,
  socketAck,
  socketEnvelope,
  toDecimalString,
} from '../src/index.js';

describe('Address', () => {
  it('normalizes to lowercase', () => {
    expect(Address.parse('0xAbCdEf0123456789aBcDeF0123456789AbCdEf01')).toBe(
      '0xabcdef0123456789abcdef0123456789abcdef01',
    );
  });
  it.each(['0x123', 'abcdef0123456789abcdef0123456789abcdef01', `0x${'g'.repeat(40)}`, ''])(
    'rejects %j',
    (value) => {
      expect(Address.safeParse(value).success).toBe(false);
    },
  );
});

describe('Hex / Bytes32', () => {
  it('accepts even-length hex', () => {
    expect(Hex.parse('0xDEADbeef')).toBe('0xdeadbeef');
    expect(Hex.parse('0x')).toBe('0x');
  });
  it('rejects odd-length hex', () => {
    expect(Hex.safeParse('0xabc').success).toBe(false);
  });
  it('Bytes32 requires exactly 32 bytes', () => {
    expect(Bytes32.safeParse(`0x${'a'.repeat(64)}`).success).toBe(true);
    expect(Bytes32.safeParse(`0x${'a'.repeat(62)}`).success).toBe(false);
  });
});

describe('DecimalString', () => {
  it.each(['0', '1', '1000000', '9'.repeat(78)])('accepts %s', (value) => {
    expect(DecimalString.parse(value)).toBe(value);
  });
  it.each(['-1', '01', '1.5', '1e18', '', ' 1', '9'.repeat(79)])('rejects %j', (value) => {
    expect(DecimalString.safeParse(value).success).toBe(false);
  });
  it('round-trips bigint beyond Number precision', () => {
    const value = 123456789012345678901234567890n;
    expect(parseDecimalString(toDecimalString(value))).toBe(value);
  });
  it('refuses negative bigint', () => {
    expect(() => toDecimalString(-1n)).toThrow(RangeError);
  });
});

describe('enums', () => {
  it('ChainId allows only Celo mainnet and Celo Sepolia', () => {
    expect(ChainId.parse(42220)).toBe(42220);
    expect(ChainId.parse(11142220)).toBe(11142220);
    expect(ChainId.safeParse(44787).success).toBe(false); // Alfajores (retired)
  });
  it('error codes are unique and complete', () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(ERROR_CODES).toHaveLength(26);
    expect(ErrorCode.safeParse('NOT_A_CODE').success).toBe(false);
  });
  it('feature keys', () => {
    expect(FeatureKey.parse('practice.daily_limit')).toBe('practice.daily_limit');
    expect(FeatureKey.safeParse('practice.unlimited').success).toBe(false);
  });
  it('tile feedback', () => {
    expect(TileFeedback.options).toEqual(['correct', 'present', 'absent']);
    expect(FeedbackWire.safeParse('CPAAC').success).toBe(true);
    expect(FeedbackWire.safeParse('CPXAC').success).toBe(false);
    expect(FeedbackWire.safeParse('').success).toBe(false);
  });
  it('uuid and datetime', () => {
    expect(Uuid.safeParse('01934f6e-7c3a-7cc2-9a4e-1f2b3c4d5e6f').success).toBe(true);
    expect(IsoDateTime.safeParse('2026-12-02T10:00:00.000Z').success).toBe(true);
    expect(IsoDateTime.safeParse('2026-12-02').success).toBe(false);
  });
});

describe('envelopes', () => {
  it('error envelope round-trips', () => {
    const body = {
      error: { code: 'ROOM_FULL', message: 'Room is full', details: {}, requestId: 'req-1' },
    };
    expect(ErrorEnvelope.parse(JSON.parse(JSON.stringify(body)))).toEqual(body);
  });

  it('socket envelope validates payload and seq', () => {
    const Progress = socketEnvelope(
      z.object({ playerHandle: z.string(), attemptsUsed: z.number(), status: z.string() }),
    );
    const event = {
      type: 'match:progress',
      roomId: '01934f6e-7c3a-7cc2-9a4e-1f2b3c4d5e6f',
      seq: 3,
      serverTime: '2026-12-02T10:00:00.000Z',
      payload: { playerHandle: 'ada', attemptsUsed: 2, status: 'active' },
    };
    expect(Progress.parse(event)).toEqual(event);
    expect(Progress.safeParse({ ...event, seq: -1 }).success).toBe(false);
    expect(Progress.safeParse({ ...event, type: 'match:unknown' }).success).toBe(false);
  });

  it('socket ack is a discriminated union', () => {
    const Ack = socketAck(z.object({ attemptNo: z.number() }));
    expect(Ack.parse({ ok: true, data: { attemptNo: 1 } })).toEqual({
      ok: true,
      data: { attemptNo: 1 },
    });
    expect(Ack.parse({ ok: false, error: { code: 'SESSION_FINISHED' } }).ok).toBe(false);
    expect(Ack.safeParse({ ok: false, error: { code: 'NOPE' } }).success).toBe(false);
  });
});

describe('sessions', () => {
  it('only daily and practice can be started over REST; unknown keys are refused', () => {
    expect(CreateGameSessionRequest.safeParse({ gameId: 'classic5', mode: 'daily' }).success).toBe(
      true,
    );
    expect(CreateGameSessionRequest.safeParse({ gameId: 'classic5', mode: 'match' }).success).toBe(
      false,
    );
    expect(
      CreateGameSessionRequest.safeParse({ gameId: 'classic5', mode: 'practice', answer: 'X' })
        .success,
    ).toBe(false);
  });

  it('recent results carry an outcome but never an answer or guesses', () => {
    const result = {
      id: '0190f4a2-5d1e-7c3b-8a9f-0123456789ab',
      gameId: 'classic5',
      mode: 'daily',
      puzzleDate: '2026-12-07',
      status: 'won',
      attemptsUsed: 3,
      maxAttempts: 6,
      endedAt: '2026-12-07T10:00:00.000Z',
    };
    expect(RecentResult.safeParse(result).success).toBe(true);
    expect(RecentResult.parse({ ...result, answer: 'CRANE', guesses: [] })).not.toHaveProperty(
      'answer',
    );
    expect(RecentResult.safeParse({ ...result, status: 'active' }).success).toBe(false);
    expect(RecentResult.safeParse({ ...result, mode: 'match' }).success).toBe(false);
  });

  it('recent results limit is a bounded digit string', () => {
    expect(RecentResultsQuery.parse({ limit: '5' })).toEqual({ limit: '5' });
    expect(RecentResultsQuery.parse({ limit: '20' })).toEqual({ limit: '20' });
    expect(RecentResultsQuery.parse({})).toEqual({});
    expect(RecentResultsQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(RecentResultsQuery.safeParse({ limit: '21' }).success).toBe(false);
    expect(RecentResultsQuery.safeParse({ limit: '2.5' }).success).toBe(false);
    expect(RecentResultsQuery.safeParse({ limit: '05' }).success).toBe(false);
  });

  it('a guess needs a UUID clientGuessId and bounded input', () => {
    const clientGuessId = '0190f4a2-5d1e-7c3b-8a9f-0123456789ab';
    expect(GuessRequest.safeParse({ guess: 'crane', clientGuessId }).success).toBe(true);
    expect(GuessRequest.safeParse({ guess: 'crane', clientGuessId: 'x' }).success).toBe(false);
    expect(GuessRequest.safeParse({ guess: 'a'.repeat(33), clientGuessId }).success).toBe(false);
  });
});
