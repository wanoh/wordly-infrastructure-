import { RoomStateView } from '@wordplay/schemas';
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
  matches,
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
import { requireCustomization, requireFormat } from '../subscriptions/gates.ts';
import { generateRoomCode, hashInviteToken, inviteTokenFor } from './room-codes.ts';

export interface RoomServiceOptions {
  db: Database;
  /** `rooms.create_daily_limit` (Backend PRD §5.4). */
  entitlements: Pick<Entitlements, 'feature' | 'consumeLimit'>;
  /** Derives invite tokens (see `inviteTokenFor`). */
  inviteSecret: string;
  /** Players per room (D-06 default 2). */
  capacity: number;
  /** A room with no activity for this long expires (M4-1: 30 minutes). */
  idleTtlSeconds: number;
  /** Called after each committed change, e.g. to broadcast `room:state` (M4-2). */
  onChange?: (change: RoomChange) => void;
  /**
   * Leaving during a match forfeits it (M4-3). Runs inside the leave transaction with the
   * room row locked; returns the step that publishes its events after commit.
   */
  onLeaveDuringMatch?: (tx: Transaction, roomId: string, playerId: string) => Promise<() => void>;
  now?: () => Date;
}

/** One committed change to a room. */
export interface RoomChange {
  roomId: string;
  /** Players who stopped being members in this change. */
  left: string[];
  /** The room closed or expired: nobody is a member any more. */
  ended: boolean;
}

/** Bumps the room sequence number; every write to a room or its members uses it. */
const nextSeq = sql`${rooms.seq} + 1`;

type RoomRow = typeof rooms.$inferSelect;
type Db = Database | Transaction;

/** Fresh codes tried before giving up; a clash needs ~1 in 10^4 rooms live at once. */
const CODE_ATTEMPTS = 5;

const ONE_ROOM_INDEX = 'room_members_one_room_key';

const isLive = (status: RoomStatus) => (LIVE_ROOM_STATUSES as readonly string[]).includes(status);

async function releaseMembers(tx: Transaction, roomIds: string[], now: Date) {
  return tx
    .update(roomMembers)
    .set({ leftAt: now, ready: false })
    .where(and(inArray(roomMembers.roomId, roomIds), isNull(roomMembers.leftAt)))
    .returning({ roomId: roomMembers.roomId, playerId: roomMembers.playerId });
}

/** Ends a room (closed or expired) and releases every member, in one change. */
async function endRoom(
  tx: Transaction,
  roomId: string,
  status: 'closed' | 'expired',
  now: Date,
): Promise<RoomChange> {
  await tx.update(rooms).set({ status, seq: nextSeq }).where(eq(rooms.id, roomId));
  const released = await releaseMembers(tx, [roomId], now);
  return { roomId, left: released.map((m) => m.playerId), ended: true };
}

/**
 * Expiry job (`rooms.expire`): open rooms idle past `expires_at` become `expired` and their
 * members are released, oldest first, at most `limit` per run. Rooms in a match are left
 * to the match service. Rows another node is changing are skipped until the next run.
 * Returns the changes (one per expired room) for broadcasting.
 */
export async function expireIdleRooms(db: Database, now: Date, limit = 500): Promise<RoomChange[]> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: rooms.id })
      .from(rooms)
      .where(and(eq(rooms.status, 'open'), lte(rooms.expiresAt, now)))
      .orderBy(asc(rooms.expiresAt))
      .limit(limit)
      .for('update', { skipLocked: true });
    if (due.length === 0) return [];
    const ids = due.map((r) => r.id);
    await tx.update(rooms).set({ status: 'expired', seq: nextSeq }).where(inArray(rooms.id, ids));
    const released = await releaseMembers(tx, ids, now);
    return ids.map((roomId) => ({
      roomId,
      left: released.filter((m) => m.roomId === roomId).map((m) => m.playerId),
      ended: true,
    }));
  });
}

/**
 * Private rooms (Backend PRD §4.3, §5.4): create, join by code or invite, leave, close and
 * idle expiry. Each change locks the room row (`FOR UPDATE`), so capacity, host hand-over
 * and closing are decided by one transaction at a time on any API node.
 */
export class RoomService {
  readonly #db: Database;
  readonly #entitlements: Pick<Entitlements, 'feature' | 'consumeLimit'>;
  readonly #secret: string;
  readonly #capacity: number;
  readonly #idleMs: number;
  readonly #now: () => Date;
  readonly #onChange: (change: RoomChange) => void;
  readonly #onLeaveDuringMatch: RoomServiceOptions['onLeaveDuringMatch'];

  constructor(options: RoomServiceOptions) {
    this.#db = options.db;
    this.#entitlements = options.entitlements;
    this.#secret = options.inviteSecret;
    this.#capacity = options.capacity;
    this.#idleMs = options.idleTtlSeconds * 1000;
    this.#now = options.now ?? (() => new Date());
    this.#onChange = options.onChange ?? (() => undefined);
    this.#onLeaveDuringMatch = options.onLeaveDuringMatch;
  }

  /** Reports committed changes. Never throws: a failed broadcast must not fail a request. */
  publish(changes: readonly RoomChange[]): void {
    for (const change of changes) {
      try {
        this.#onChange(change);
      } catch {
        // The listener logs its own failures.
      }
    }
  }

  /** Runs `fn` in a transaction and publishes its changes once it has committed. */
  async #mutate<T>(
    fn: (tx: Transaction, changes: RoomChange[], after: (() => void)[]) => Promise<T>,
  ): Promise<T> {
    const changes: RoomChange[] = [];
    const after: (() => void)[] = [];
    const result = await this.#db.transaction((tx) => fn(tx, changes, after));
    for (const step of after) step();
    this.publish(changes);
    return result;
  }

  /**
   * Runs inside the caller's (idempotency) transaction. Uses one unit of the daily
   * room allowance; the unit comes back if anything after it fails. Changes to other rooms
   * (an idle room left behind) go into `changes`: `publish` them after the commit.
   */
  async create(
    tx: Transaction,
    playerId: string,
    input: CreateRoomRequest,
    changes: RoomChange[] = [],
  ): Promise<{ status: 201; body: RoomView }> {
    const [game] = await tx
      .select({ id: games.id, modes: games.modes, minTier: games.minTier })
      .from(games)
      .where(and(eq(games.id, input.gameId), eq(games.active, true)))
      .limit(1);
    if (game === undefined) throw new AppError('NOT_FOUND', 'Unknown game');
    if (!game.modes.includes('match')) {
      throw new AppError('VALIDATION_FAILED', 'This game has no head-to-head mode');
    }
    // Joining is open to every plan; the host's plan decides the format and settings.
    await requireFormat(this.#entitlements, playerId, game.minTier);
    await requireCustomization(this.#entitlements, playerId, input.settings);
    await this.#refuseIfInAnotherRoom(tx, playerId, null, changes);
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
          seq: 1,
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
    return this.#mutate(async (tx, changes) => {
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
      await this.#refuseIfInAnotherRoom(tx, playerId, room.id, changes);

      await this.#insertMember(tx, { roomId: room.id, playerId, role: 'player', joinedAt: now });
      const touched = await this.#touch(tx, room.id, now);
      changes.push({ roomId: room.id, left: [], ended: false });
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
   * member becomes host. Leaving again is a no-op. Leaving during a match forfeits it.
   * Returns the room sequence number after the change.
   */
  async leave(playerId: string, roomId: string): Promise<{ seq: number }> {
    return this.#mutate(async (tx, changes, after) => {
      let room = await this.#lockForMember(tx, playerId, roomId);
      const members = await this.#currentMembers(tx, room.id);
      const me = members.find((m) => m.playerId === playerId);
      if (me === undefined) return { seq: room.seq };
      if (room.status === 'in_match') {
        if (this.#onLeaveDuringMatch === undefined) {
          throw new AppError('CONFLICT', 'You cannot leave during a match');
        }
        after.push(await this.#onLeaveDuringMatch(tx, room.id, playerId));
        // The forfeit may have ended the match and changed the room.
        const [reread] = await tx.select().from(rooms).where(eq(rooms.id, room.id));
        if (reread !== undefined) room = reread;
      }
      const now = this.#now();
      if (this.#statusAt(room, now) === 'expired') {
        // Idle past its expiry: finish the job's work rather than reviving the room.
        changes.push(await endRoom(tx, room.id, 'expired', now));
        return { seq: room.seq + 1 };
      }
      await tx
        .update(roomMembers)
        .set({ leftAt: now, ready: false })
        .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.playerId, playerId)));
      const [next] = members.filter((m) => m.playerId !== playerId);
      if (next === undefined) {
        changes.push(await endRoom(tx, room.id, 'closed', now));
        return { seq: room.seq + 1 };
      }
      if (me.role === 'host') {
        await tx
          .update(roomMembers)
          .set({ role: 'host' })
          .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.playerId, next.playerId)));
        await tx.update(rooms).set({ hostPlayerId: next.playerId }).where(eq(rooms.id, room.id));
      }
      const touched = await this.#touch(tx, room.id, now);
      changes.push({ roomId: room.id, left: [playerId], ended: false });
      return { seq: touched.seq };
    });
  }

  /**
   * Sets the caller's ready flag in an open room. Setting the same value again changes
   * nothing (same seq). Returns the room sequence number.
   */
  async setReady(playerId: string, roomId: string, ready: boolean): Promise<{ seq: number }> {
    return this.#mutate(async (tx, changes) => {
      const room = await this.#lockForMember(tx, playerId, roomId);
      const [me] = await tx
        .select({ ready: roomMembers.ready })
        .from(roomMembers)
        .where(
          and(
            eq(roomMembers.roomId, room.id),
            eq(roomMembers.playerId, playerId),
            isNull(roomMembers.leftAt),
          ),
        );
      const now = this.#now();
      if (me === undefined || !isLive(this.#statusAt(room, now))) {
        throw new AppError('ROOM_CLOSED', 'You are not in this room');
      }
      if (room.status !== 'open') throw new AppError('CONFLICT', 'A match is in progress');
      if (me.ready === ready) return { seq: room.seq };
      await tx
        .update(roomMembers)
        .set({ ready })
        .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.playerId, playerId)));
      const touched = await this.#touch(tx, room.id, now);
      changes.push({ roomId: room.id, left: [], ended: false });
      return { seq: touched.seq };
    });
  }

  /** The room as every member sees it, for `room:state`; null if there is no such room. */
  async state(roomId: string): Promise<RoomStateView | null> {
    const [room] = await this.#db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
    if (room === undefined) return null;
    return RoomStateView.parse(await this.#view(this.#db, room, null));
  }

  /** The room's current sequence number (0 if there is no such room). */
  async seqOf(roomId: string): Promise<number> {
    const [row] = await this.#db
      .select({ seq: rooms.seq })
      .from(rooms)
      .where(eq(rooms.id, roomId))
      .limit(1);
    return row?.seq ?? 0;
  }

  /** Whether the player is a current member of this live room (for `room:join`). */
  async isCurrentMember(playerId: string, roomId: string): Promise<boolean> {
    const view = await this.get(playerId, roomId).catch((err: unknown) => {
      if (err instanceof AppError && err.code === 'NOT_FOUND') return null;
      throw err;
    });
    return view?.myRole != null && isLive(view.status);
  }

  /** Host only. Everyone leaves and the code becomes free. Closing again is a no-op. */
  async close(playerId: string, roomId: string): Promise<void> {
    await this.#mutate(async (tx, changes) => {
      const room = await this.#lockForMember(tx, playerId, roomId);
      if (!isLive(room.status)) return;
      if (room.hostPlayerId !== playerId) {
        throw new AppError('FORBIDDEN', 'Only the host can close the room');
      }
      if (room.status === 'in_match') {
        throw new AppError('CONFLICT', 'The room cannot close during a match');
      }
      changes.push(await endRoom(tx, room.id, 'closed', this.#now()));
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
      .set({ expiresAt: this.#expiry(now), seq: nextSeq })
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
    changes: RoomChange[],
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
        changes.push(await endRoom(tx, stale.id, 'expired', now));
      } else {
        await releaseMembers(tx, [current.room.id], now);
      }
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

  /** `viewerId` null = the shared view sent to the room (every receiver is a member). */
  async #view(db: Db, room: RoomRow, viewerId: string | null): Promise<RoomView> {
    const members = await this.#currentMembers(db, room.id);
    const me = members.find((m) => m.playerId === viewerId);
    const status = this.#statusAt(room, this.#now());
    const shareable = (viewerId === null || me !== undefined) && isLive(status);
    const [running] =
      status === 'in_match'
        ? await db
            .select({ id: matches.id })
            .from(matches)
            .where(and(eq(matches.roomId, room.id), inArray(matches.status, ['pending', 'active'])))
            .limit(1)
        : [];
    return {
      id: room.id,
      gameId: room.gameId,
      capacity: room.capacity,
      status,
      seq: room.seq,
      currentMatchId: running?.id ?? null,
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
