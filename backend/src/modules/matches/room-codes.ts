import { createHash, createHmac, randomBytes } from 'node:crypto';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '@wordplay/schemas';

/** Largest multiple of the alphabet size below 256: bytes at or above it are redrawn. */
const UNBIASED_LIMIT = 256 - (256 % ROOM_CODE_ALPHABET.length);

/**
 * A short room code from a CSPRNG, uniform over the 30-character alphabet (rejection
 * sampling, so no character is more likely than another). 30^6 ≈ 729 million codes.
 */
export function generateRoomCode(random: (size: number) => Buffer = randomBytes): string {
  let code = '';
  while (code.length < ROOM_CODE_LENGTH) {
    for (const byte of random(ROOM_CODE_LENGTH * 2)) {
      if (byte >= UNBIASED_LIMIT) continue;
      code += ROOM_CODE_ALPHABET.charAt(byte % ROOM_CODE_ALPHABET.length);
      if (code.length === ROOM_CODE_LENGTH) break;
    }
  }
  return code;
}

/**
 * The room's invite token: 128 bits of HMAC-SHA256 over the room id (General PRD §8). Derived
 * rather than stored, so any current member can share the link again while only its hash
 * sits in the database. Unguessable without the secret.
 */
export function inviteTokenFor(secret: string, roomId: string): string {
  return createHmac('sha256', secret)
    .update(`wordplay:room-invite:v1:${roomId}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');
}

/** Lookup key stored in `rooms.invite_token_hash`. */
export function hashInviteToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}
