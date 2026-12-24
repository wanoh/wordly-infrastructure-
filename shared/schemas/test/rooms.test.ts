import { describe, expect, it } from 'vitest';
import {
  CreateRoomRequest,
  JoinRoomRequest,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  RoomCode,
} from '../src/index.js';

describe('room code alphabet', () => {
  it('has 30 unique characters with no look-alikes', () => {
    expect(ROOM_CODE_ALPHABET).toHaveLength(30);
    expect(new Set(ROOM_CODE_ALPHABET).size).toBe(30);
    for (const ambiguous of ['0', 'O', '1', 'I', 'L', 'U']) {
      expect(ROOM_CODE_ALPHABET).not.toContain(ambiguous);
    }
    expect(ROOM_CODE_LENGTH).toBe(6);
  });
});

describe('RoomCode', () => {
  it.each([
    ['ABC234', 'ABC234'],
    ['abc234', 'ABC234'],
    [' abc-234 ', 'ABC234'],
    ['ab c2 34', 'ABC234'],
  ])('normalizes %j to %s', (input, expected) => {
    expect(RoomCode.parse(input)).toBe(expected);
  });

  it.each(['ABC23', 'ABC2345', 'ABC0DE', 'ABCIDE', 'ABCUDE', 'ABC!DE', ''])(
    'rejects %j',
    (input) => {
      expect(RoomCode.safeParse(input).success).toBe(false);
    },
  );
});

describe('JoinRoomRequest', () => {
  it('accepts a code or an invite token', () => {
    expect(JoinRoomRequest.parse({ code: 'abc234' })).toEqual({ code: 'ABC234' });
    const token = 'A'.repeat(21) + '_';
    expect(JoinRoomRequest.parse({ inviteToken: token })).toEqual({ inviteToken: token });
  });

  it('rejects both at once, neither, and malformed tokens', () => {
    expect(JoinRoomRequest.safeParse({ code: 'ABC234', inviteToken: 'A'.repeat(22) }).success).toBe(
      false,
    );
    expect(JoinRoomRequest.safeParse({}).success).toBe(false);
    expect(JoinRoomRequest.safeParse({ inviteToken: 'short' }).success).toBe(false);
    expect(JoinRoomRequest.safeParse({ inviteToken: 'A'.repeat(21) + '=' }).success).toBe(false);
  });
});

describe('CreateRoomRequest', () => {
  it('defaults settings and refuses unknown settings', () => {
    expect(CreateRoomRequest.parse({ gameId: 'classic5' })).toEqual({
      gameId: 'classic5',
      settings: {},
    });
    expect(
      CreateRoomRequest.safeParse({ gameId: 'classic5', settings: { capacity: 8 } }).success,
    ).toBe(false);
  });
});
