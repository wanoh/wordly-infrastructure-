import { ApiError, NetworkError, SocketAckError } from '@wordplay/api-client';
import { describe, expect, it } from 'vitest';
import { inviteUrl, isRoomCode, normalizeRoomCode } from '../src/rooms/invite';
import { pickMatchGame } from '../src/rooms/match-game';
import { roomsProblem } from '../src/rooms/problems';

describe('inviteUrl', () => {
  it('links to the app join page, optionally wrapped by the configured template', () => {
    expect(inviteUrl('https://app.example.com', 'tok_en-1')).toBe(
      'https://app.example.com/join/tok_en-1',
    );
    expect(inviteUrl('https://app.example.com', 'a/b')).toBe('https://app.example.com/join/a%2Fb');
    expect(inviteUrl('https://app.example.com', 't', 'https://link.example/open?url={url}')).toBe(
      'https://link.example/open?url=https%3A%2F%2Fapp.example.com%2Fjoin%2Ft',
    );
  });
});

describe('room codes', () => {
  it('normalizes what people type and checks alphabet and length', () => {
    expect(normalizeRoomCode(' ab-c d ef ')).toBe('ABCDEF');
    expect(isRoomCode('ABCDEF')).toBe(true);
    expect(isRoomCode('ABCDE')).toBe(false);
    // 0, 1, I, L, O, U are not in the alphabet.
    expect(isRoomCode('ABCDE0')).toBe(false);
    expect(isRoomCode('ABCDEI')).toBe(false);
  });
});

describe('pickMatchGame', () => {
  it('takes the first game that offers head-to-head', () => {
    const games = [
      { id: 'a', modes: ['daily'] },
      { id: 'b', modes: ['practice', 'match'] },
    ] as unknown as Parameters<typeof pickMatchGame>[0];
    expect(pickMatchGame(games)?.id).toBe('b');
    expect(pickMatchGame([])).toBeUndefined();
  });
});

describe('roomsProblem', () => {
  const api = (
    code: ConstructorParameters<typeof ApiError>[0]['code'],
    details?: Record<string, unknown>,
  ) => new ApiError({ code, status: 409, message: code, envelope: true, details });

  it.each([
    [api('LIMIT_REACHED'), 'limit_reached'],
    [api('ROOM_FULL'), 'room_full'],
    [api('ROOM_CLOSED'), 'room_closed'],
    [api('NOT_FOUND'), 'bad_code'],
    [api('RATE_LIMITED'), 'too_many_codes'],
    [api('MAINTENANCE'), 'unavailable'],
    [api('CONFLICT', { roomId: '00000000-0000-4000-8000-000000000001' }), 'already_in_room'],
    [new SocketAckError('match:start', 'CONFLICT'), 'not_ready'],
    [new NetworkError('offline', { cause: null, timedOut: false, aborted: false }), 'offline'],
    [new Error('room:join timed out'), 'offline'],
    [new Error('boom'), 'unknown'],
  ] as const)('%s → %s', (err, problem) => {
    expect(roomsProblem(err)).toBe(problem);
  });
});
