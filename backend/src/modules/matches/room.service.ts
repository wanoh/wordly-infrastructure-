import type {
  CreateRoomRequest,
  JoinRoomRequest,
  RoomMemberView,
  RoomStatus,
  RoomView,
} from '@wordplay/schemas';
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import {
  LIVE_ROOM_STATUSES,
  games,
  playerProfiles,
  players,
  roomMembers,
  rooms,
} from '../../db/schema/index.ts';
import { isConstraintViolation, PG_UNIQUE_VIOLATION } from '../../db/pg-error.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import { uuidv7 } from '../../lib/uuid.ts';
import type { Entitlements } from '../subscriptions/entitlements.service.ts';
import { generateRoomCode, hashInviteToken, inviteTokenFor } from './room-codes.ts';

export interface RoomServiceOptions {
  db: Database;
  /** `rooms.create_daily_limit` (Backend PRD §5.4). */
  entitlements: Pick<Entitlements, 'consumeLimit'>;
  /** Derives invite tokens (see `inviteTokenFor`). */
  inviteSecret: string;
  /** Players per room (D-06 default 2). */
  capacity: number;
  /** A room with no activity for this long expires (M4-1: 30 minutes). */
  idleTtlSeconds: number;
  now?: () => Date;
}

type RoomRow = typeof rooms.$inferSelect;
type Db = Database | Transaction;

/** Fresh codes tried before giving up; a clash needs ~1 in 10^4 rooms live at once. */
const CODE_ATTEMPTS = 5;

const ONE_ROOM_INDEX = 'room_members_one_room_key';

const isLive = (status: RoomStatus) => (LIVE_ROOM_STATUSES as readonly string[]).includes(status);

async function releaseMembers(tx: Transaction, roomIds: string[], now: Date): Promise<void> {
  await tx
    .update(roomMembers)
    .set({ leftAt: now, ready: false })
    .where(and(inArray(roomMembers.roomId, roomIds), isNull(roomMembers.leftAt)));
}

/**
 * Expiry job (`rooms.expire`): open rooms idle past `expires_at` become `expired` and their
 * members are released, oldest first, at most `limit` per run. Rooms in a match are left
 * to the match service. Rows another node is changing are skipped until the next run.
 * Returns how many rooms expired.
 */
export async function expireIdleRooms(db: Database, now: Date, limit = 500): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: rooms.id })
      .from(rooms)
      .where(and(eq(rooms.status, 'open'), lte(rooms.expiresAt, now)))
      .orderBy(asc(rooms.expiresAt))
      .limit(limit)
      .for('update', { skipLocked: true });
    if (due.length === 0) return 0;
    const ids = due.map((r) => r.id);
    await tx.update(rooms).set({ status: 'expired' }).where(inArray(rooms.id, ids));
    await releaseMembers(tx, ids, now);
    return ids.length;
  });
}

/**
 * Private rooms (Backend PRD §4.3, §5.4): create, join by code or invite, leave, close and
 * idle expiry. Each change locks the room row (`FOR UPDATE`), so capacity, host hand-over
 * and closing are decided by one transaction at a time on any API node.
 */
export class RoomService {
  readonly #db: Database;
  readonly #entitlements: Pick<Entitlements, 'consumeLimit'>;
  readonly #secret: string;
  readonly #capacity: number;
  readonly #idleMs: number;
  readonly #now: () => Date;

  constructor(options: RoomServiceOptions) {
    this.#db = options.db;
    this.#entitlements = options.entitlements;
    this.#secret = options.inviteSecret;
    this.#capacity = options.capacity;
    this.#idleMs = options.idleTtlSeconds * 1000;
    this.#now = options.now ?? (() => new Date());
  }

  /**
   * Runs inside the caller's (idempotency) transaction. Uses one unit of the daily
   * room allowance; the unit comes back if anything after it fails.
   */
  async create(
    tx: Transaction,
    playerId: string,
    input: CreateRoomRequest,
  ): Promise<{ status: 201; body: RoomView }> {
    const [game] = await tx
      .select({ id: games.id, modes: games.modes })
      .from(games)
      .where(and(eq(games.id, input.gameId), eq(games.active, true)))
      .limit(1);
    if (game === undefined) throw new AppError('NOT_FOUND', 'Unknown game');
    if (!game.modes.includes('match')) {
      throw new AppError('VALIDATION_FAILED', 'This game has no head-to-head mode');
    }
    await this.#refuseIfInAnotherRoom(tx, playerId, null);
    await this.#entitlements.consumeLimit(tx, playerId, 'rooms.create_daily_limit');

    const now = this.#now();
    const id = uuidv7(now.getTime());
    let room: RoomRow | undefined;
    for (let attempt = 0; attempt < CODE_ATTEMPTS && room === undefined; attempt++) {
      // The only unique index a fresh row can clash on is the live-code one.
      [room] = await tx
        .insert(rooms)
        .values({
          id,
          code: generateRoomCode(),
          inviteTokenHash: hashInviteToken(inviteTokenFor(this.#secret, id)),
          hostPlayerId: playerId,
          gameId: game.id,
          capacity: this.#capacity,
          settings: input.settings,
          createdAt: now,
          expiresAt: this.#expiry(now),
        })
        .onConflictDoNothing()
        .returning();
    }
    if (room === undefined) throw new Error('could not find a free room code');
    await this.#insertMember(tx, { roomId: room.id, playerId, role: 'host', joinedAt: now });
    return { status: 201, body: await this.#view(tx, room, playerId) };
  }

  /**
   * Joins by code (live rooms only) or by invite token. Joining a room you are already in
   * returns it; a player who left may come back while there is space. NOT_FOUND here is
   * what the join lockout counts.
   */
  async join(playerId: string, input: JoinRoomRequest): Promise<RoomView> {
    return this.#db.transaction(async (tx) => {
      const where =
        'code' in input
          ? and(eq(rooms.code, input.code), inArray(rooms.status, [...LIVE_ROOM_STATUSES]))
          : eq(rooms.inviteTokenHash, hashInviteToken(input.inviteToken));
      const [room] = await tx.select().from(rooms).where(where).limit(1).for('update');
      if (room === undefined) throw new AppError('NOT_FOUND', 'Room not found');
      const now = this.#now();
      if (this.#statusAt(room, now) !== 'open' && room.status !== 'in_match') {
        throw new AppError('ROOM_CLOSED', 'This room has closed');
      }

      const members = await this.#currentMembers(tx, room.id);
      if (members.some((m) => m.playerId === playerId)) return this.#view(tx, room, playerId);
      if (room.status === 'in_match' || members.length >= room.capacity) {
        throw new AppError('ROOM_FULL', 'This room is full');
      }
      await this.#refuseIfInAnotherRoom(tx, playerId, room.id);

      await this.#insertMember(tx, { roomId: room.id, playerId, role: 'player', joinedAt: now });
      const touched = await this.#touch(tx, room.id, now);
      return this.#view(tx, touched, playerId);
    });
  }

  /** Members and past members may read a room; anyone else gets NOT_FOUND. */
  async get(playerId: string, roomId: string): Promise<RoomView> {
    const [row] = await this.#db
      .select({ room: rooms })
      .from(rooms)
      .innerJoin(roomMembers, eq(roomMembers.roomId, rooms.id))
      .where(and(eq(rooms.id, roomId), eq(roomMembers.playerId, playerId)))
      .limit(1);
    if (row === undefined) throw new AppError('NOT_FOUND', 'Room not found');
    return this.#view(this.#db, row.room, playerId);
  }

  /** The live room the player is a member of now, if any. */
  async current(playerId: string): Promise<RoomView | null> {
    const [row] = await this.#db
      .select({ room: rooms })
      .from(roomMembers)
      .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
      .where(
        and(
          eq(roomMembers.playerId, playerId),
          isNull(roomMembers.leftAt),
          inArray(rooms.status, [...LIVE_ROOM_STATUSES]),
        ),
      )
      .limit(1);
    if (row === undefined || !isLive(this.#statusAt(row.room, this.#now()))) return null;
    return this.#view(this.#db, row.room, playerId);
  }

  /**
   * Leaves the room. The last member out closes it; if the host leaves, the longest-present
   * member becomes host. Leaving again is a no-op. Refused during a match until forfeits
   * exist (M4-3).
   */
  async leave(playerId: string, roomId: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const room = await this.#lockForMember(tx, playerId, roomId);
      const members = await this.#currentMembers(tx, room.id);
      const me = members.find((m) => m.playerId === playerId);
      if (me === undefined) return;
      if (room.status === 'in_match') {
        throw new AppError('CONFLICT', 'You cannot leave during a match');
      }
      const now = this.#now();
      if (this.#statusAt(room, now) === 'expired') {
        // Idle past its expiry: finish the job's work rather than reviving the room.
        await tx.update(rooms).set({ status: 'expired' }).where(eq(rooms.id, room.id));
        await releaseMembers(tx, [room.id], now);
        return;
      }
      await tx
        .update(roomMembers)
        .set({ leftAt: now, ready: false })
        .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.playerId, playerId)));
      const [next] = members.filter((m) => m.playerId !== playerId);
      if (next === undefined) {
        await tx.update(rooms).set({ status: 'closed' }).where(eq(rooms.id, room.id));
        return;
      }
      if (me.role === 'host') {
        await tx
          .update(roomMembers)
          .set({ role: 'host' })
          .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.playerId, next.playerId)));
        await tx.update(rooms).set({ hostPlayerId: next.playerId }).where(eq(rooms.id, room.id));
      }
      await this.#touch(tx, room.id, now);
    });
  }

  /** Host only. Everyone leaves and the code becomes free. Closing again is a no-op. */
  async close(playerId: string, roomId: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const room = await this.#lockForMember(tx, playerId, roomId);
      if (!isLive(room.status)) return;
      if (room.hostPlayerId !== playerId) {
        throw new AppError('FORBIDDEN', 'Only the host can close the room');
      }
      if (room.status === 'in_match') {
        throw new AppError('CONFLICT', 'The room cannot close during a match');
      }
      const now = this.#now();
      await tx.update(rooms).set({ status: 'closed' }).where(eq(rooms.id, room.id));
      await releaseMembers(tx, [room.id], now);
    });
  }

  // -------------------------------------------------------------------------------------

  #expiry(now: Date): Date {
    return new Date(now.getTime() + this.#idleMs);
  }

  /** An open room past its expiry is expired, even before the job has run. */
  #statusAt(room: RoomRow, now: Date): RoomStatus {
    return room.status === 'open' && room.expiresAt <= now ? 'expired' : room.status;
  }

  async #touch(tx: Transaction, roomId: string, now: Date): Promise<RoomRow> {
    const [room] = await tx
      .update(rooms)
      .set({ expiresAt: this.#expiry(now) })
      .where(eq(rooms.id, roomId))
      .returning();
    if (room === undefined) throw new Error('room vanished inside its transaction');
    return room;
  }

  async #lockForMember(tx: Transaction, playerId: string, roomId: string): Promise<RoomRow> {
    const [room] = await tx.select().from(rooms).where(eq(rooms.id, roomId)).for('update');
    const [membership] =
      room === undefined
        ? []
        : await tx
            .select({ playerId: roomMembers.playerId })
            .from(roomMembers)
            .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.playerId, playerId)))
            .limit(1);
    if (room === undefined || membership === undefined) {
      throw new AppError('NOT_FOUND', 'Room not found');
    }
    return room;
  }

  /**
   * One live room per player (`room_members_one_room_key`). A membership left behind in
   * an idle room that the job has not expired yet is expired here instead of blocking.
   */
  async #refuseIfInAnotherRoom(
    tx: Transaction,
    playerId: string,
    exceptRoomId: string | null,
  ): Promise<void> {
    const [current] = await tx
      .select({ room: rooms })
      .from(roomMembers)
      .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
      .where(and(eq(roomMembers.playerId, playerId), isNull(roomMembers.leftAt)))
      .limit(1);
    if (current === undefined || current.room.id === exceptRoomId) return;
    const now = this.#now();
    if (!isLive(this.#statusAt(current.room, now))) {
      const [stale] = await tx
        .select({ id: rooms.id, status: rooms.status, expiresAt: rooms.expiresAt })
        .from(rooms)
        .where(eq(rooms.id, current.room.id))
        .for('update');
      if (stale?.status === 'open' && stale.expiresAt <= now) {
        await tx.update(rooms).set({ status: 'expired' }).where(eq(rooms.id, stale.id));
      }
      await releaseMembers(tx, [current.room.id], now);
      return;
    }
    throw new AppError('CONFLICT', 'You are already in a room', {
      details: { roomId: current.room.id },
    });
  }

  /** Inserts the membership, or brings back a player who left (same primary key). */
  async #insertMember(
    tx: Transaction,
    member: { roomId: string; playerId: string; role: 'host' | 'player'; joinedAt: Date },
  ): Promise<void> {
    try {
      await tx
        .insert(roomMembers)
        .values({ ...member, ready: false })
        .onConflictDoUpdate({
          target: [roomMembers.roomId, roomMembers.playerId],
          set: { role: member.role, ready: false, joinedAt: member.joinedAt, leftAt: null },
        });
    } catch (err) {
      // A concurrent create/join for the same player won the one-room index.
      if (isConstraintViolation(err, PG_UNIQUE_VIOLATION, ONE_ROOM_INDEX)) {
        throw new AppError('CONFLICT', 'You are already in a room');
      }
      throw err;
    }
  }

  async #currentMembers(db: Db, roomId: string) {
    return db
      .select({
        playerId: roomMembers.playerId,
        role: roomMembers.role,
        ready: roomMembers.ready,
        joinedAt: roomMembers.joinedAt,
        handle: players.publicHandle,
        nickname: playerProfiles.nickname,
        avatarItemId: playerProfiles.avatarItemId,
        moderationStatus: playerProfiles.moderationStatus,
      })
      .from(roomMembers)
      .innerJoin(players, eq(players.id, roomMembers.playerId))
      .leftJoin(playerProfiles, eq(playerProfiles.playerId, roomMembers.playerId))
      .where(and(eq(roomMembers.roomId, roomId), isNull(roomMembers.leftAt)))
      .orderBy(sql`${roomMembers.role} = 'host' desc`, asc(roomMembers.joinedAt));
  }

  async #view(db: Db, room: RoomRow, viewerId: string): Promise<RoomView> {
    const members = await this.#currentMembers(db, room.id);
    const me = members.find((m) => m.playerId === viewerId);
    const status = this.#statusAt(room, this.#now());
    const shareable = me !== undefined && isLive(status);
    return {
      id: room.id,
      gameId: room.gameId,
      capacity: room.capacity,
      status,
      members: members.map((m): RoomMemberView => ({
        handle: m.handle,
        nickname: m.moderationStatus === 'hidden' ? null : (m.nickname ?? null),
        avatarItemId: m.avatarItemId ?? null,
        role: m.role,
        ready: m.ready,
        joinedAt: m.joinedAt.toISOString(),
      })),
      myRole: me?.role ?? null,
      ...(shareable && {
        code: room.code,
        inviteToken: inviteTokenFor(this.#secret, room.id),
      }),
      createdAt: room.createdAt.toISOString(),
      expiresAt: room.expiresAt.toISOString(),
    };
  }
}
