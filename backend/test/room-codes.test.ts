import { InviteToken, ROOM_CODE_ALPHABET, RoomCode } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import {
  generateRoomCode,
  hashInviteToken,
  inviteTokenFor,
} from '../src/modules/matches/room-codes.ts';

describe('generateRoomCode', () => {
  it('makes valid 6-character codes', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateRoomCode();
      expect(RoomCode.parse(code)).toBe(code);
    }
  });

  it('redraws biased bytes', () => {
    // 240..255 would favour the first 16 characters, so they must be skipped.
    const bytes = [255, 240, 0, 241, 1, 29, 30, 59, 239];
    const random = (size: number) => Buffer.from(bytes.splice(0, size));
    expect(generateRoomCode(random)).toBe(
      [0, 1, 29, 0, 29, 29].map((i) => ROOM_CODE_ALPHABET[i]).join(''),
    );
  });

  it('uses every character of the alphabet roughly evenly', () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 5000; i++) {
      for (const c of generateRoomCode()) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    expect(counts.size).toBe(30);
    const expected = (5000 * 6) / 30;
    for (const n of counts.values()) {
      expect(n).toBeGreaterThan(expected * 0.8);
      expect(n).toBeLessThan(expected * 1.2);
    }
  });
});

describe('invite tokens', () => {
  const roomId = '01900000-0000-7000-8000-000000000001';

  it('are 128-bit base64url, stable per room and secret', () => {
    const token = inviteTokenFor('s'.repeat(32), roomId);
    expect(InviteToken.parse(token)).toBe(token);
    expect(Buffer.from(token, 'base64url')).toHaveLength(16);
    expect(inviteTokenFor('s'.repeat(32), roomId)).toBe(token);
    expect(inviteTokenFor('t'.repeat(32), roomId)).not.toBe(token);
    expect(inviteTokenFor('s'.repeat(32), roomId.replace(/1$/u, '2'))).not.toBe(token);
  });

  it('hash to 32 bytes for lookup', () => {
    const token = inviteTokenFor('s'.repeat(32), roomId);
    expect(hashInviteToken(token)).toHaveLength(32);
    expect(hashInviteToken(token).equals(hashInviteToken(token))).toBe(true);
  });
});
