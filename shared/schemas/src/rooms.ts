import { z } from 'zod';
import { GameId } from './games.js';
import { IsoDateTime, Uuid } from './primitives.js';

// ---------------------------------------------------------------------------------------
// Private rooms (General PRD §8, Backend PRD §4.3 / §5.4).

/**
 * Short room code alphabet: 30 characters with no look-alikes (no 0/O, 1/I/L, U/V).
 * Digits 2–9 plus 22 letters (Crockford base32 without 0 and 1).
 */
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ROOM_CODE_LENGTH = 6;

/** Upper-cases and drops spaces and dashes, so "abc-def" and "ABC DEF" both work. */
export function normalizeRoomCode(input: string): string {
  return input.replace(/[\s-]+/gu, '').toUpperCase();
}

const ROOM_CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${String(ROOM_CODE_LENGTH)}}$`, 'u');

/** A room code as typed by a player; normalized before it is checked. */
export const RoomCode = z
  .string()
  .max(32)
  .transform(normalizeRoomCode)
  .pipe(z.string().regex(ROOM_CODE_PATTERN, 'Room codes are 6 letters and digits'));
export type RoomCode = z.output<typeof RoomCode>;

/** Invite token: 128 bits, base64url without padding (22 characters). */
export const InviteToken = z.string().regex(/^[A-Za-z0-9_-]{22}$/u, 'Invalid invite');
export type InviteToken = z.output<typeof InviteToken>;

export const ROOM_STATUSES = ['open', 'in_match', 'closed', 'expired'] as const;
export const RoomStatus = z.enum(ROOM_STATUSES);
export type RoomStatus = z.output<typeof RoomStatus>;

export const ROOM_ROLES = ['host', 'player'] as const;
export const RoomRole = z.enum(ROOM_ROLES);
export type RoomRole = z.output<typeof RoomRole>;

/**
 * Room settings chosen by the host. Empty for now: capacity and match rules come from
 * server config (D-06). Customization (`rooms.customization`) adds fields later.
 */
export const RoomSettings = z.strictObject({});
export type RoomSettings = z.output<typeof RoomSettings>;

/** `POST /v1/rooms` (requires `Idempotency-Key`; uses one `rooms.create_daily_limit`). */
export const CreateRoomRequest = z.strictObject({
  gameId: GameId,
  settings: RoomSettings.default({}),
});
export type CreateRoomRequest = z.output<typeof CreateRoomRequest>;

/** `POST /v1/rooms/join`: by short code or by invite token, never both. */
export const JoinRoomRequest = z.union([
  z.strictObject({ code: RoomCode }),
  z.strictObject({ inviteToken: InviteToken }),
]);
export type JoinRoomRequest = z.output<typeof JoinRoomRequest>;

/** What other members see of a player in a room (like `PublicProfileView`'s game fields). */
export const RoomMemberView = z.object({
  handle: z.string().min(1),
  /** Null before onboarding or while hidden by a moderator. */
  nickname: z.string().nullable(),
  avatarItemId: Uuid.nullable(),
  role: RoomRole,
  ready: z.boolean(),
  joinedAt: IsoDateTime,
});
export type RoomMemberView = z.output<typeof RoomMemberView>;

export const RoomView = z.object({
  id: Uuid,
  gameId: GameId,
  capacity: z.int().min(2),
  status: RoomStatus,
  /**
   * Room sequence number: rises with every change to the room (members, ready flags,
   * status). The same number orders REST answers and `room:state` events; keep the highest.
   */
  seq: z.int().min(0),
  /**
   * The match being played here (pending or active), else null: a client that reconnects
   * or reloads mid-match sends `match:resync` for it.
   */
  currentMatchId: Uuid.nullable(),
  /** Current members, host first, then in joining order. */
  members: z.array(RoomMemberView),
  /** The caller's role while a member; null once they have left. */
  myRole: RoomRole.nullable(),
  /** Code and invite token are shown only to current members of an open or playing room. */
  code: z.string().length(ROOM_CODE_LENGTH).optional(),
  inviteToken: InviteToken.optional(),
  createdAt: IsoDateTime,
  /** The room expires at this time unless something happens in it first. */
  expiresAt: IsoDateTime,
});
export type RoomView = z.output<typeof RoomView>;

/**
 * The room as every member sees it (`room:state` event, `room:join` ack): a `RoomView`
 * without the per-viewer `myRole`.
 */
export const RoomStateView = RoomView.omit({ myRole: true });
export type RoomStateView = z.output<typeof RoomStateView>;

/** `GET /v1/rooms/current`: the room the player is in now, if any. */
export const CurrentRoomResponse = z.object({ room: RoomView.nullable() });
export type CurrentRoomResponse = z.output<typeof CurrentRoomResponse>;
