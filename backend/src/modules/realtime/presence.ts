import type { Redis } from 'ioredis';

export interface PresenceEntry {
  playerId: string;
  handle: string;
  socketId: string;
}

export interface Presence {
  /** Marks a socket live in a room. `first` = the player had no live socket there before. */
  connect(roomId: string, entry: PresenceEntry): Promise<{ first: boolean }>;
  /** Heartbeat: keeps the socket live for another TTL. */
  refresh(roomId: string, entry: PresenceEntry): Promise<void>;
  /** Removes a socket. `last` = the player has no live socket left there. */
  disconnect(roomId: string, entry: PresenceEntry): Promise<{ last: boolean }>;
  /** Removes every socket of a player (they left the room). */
  clear(roomId: string, playerId: string): Promise<void>;
  /** Handles of players with at least one live socket in the room. */
  connectedHandles(roomId: string): Promise<string[]>;
  /** Whether this player has at least one live socket in the room. */
  isConnected(roomId: string, playerId: string): Promise<boolean>;
}

const key = (roomId: string) => `wordplay:presence:v1:${roomId}`;
const memberOf = (e: PresenceEntry) => `${e.playerId}|${e.handle}|${e.socketId}`;
const parse = (member: string) => {
  const [playerId = '', handle = '', socketId = ''] = member.split('|');
  return { playerId, handle, socketId };
};

/**
 * Presence in Redis with a TTL (Backend PRD §8), shared by every API node. One sorted set
 * per room; each member is one socket scored by the time it stops counting. Sockets of a
 * node that dies simply age out after the TTL. Player ids and public handles only.
 */
export class RedisPresence implements Presence {
  readonly #redis: Redis;
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(redis: Redis, ttlSeconds: number, now: () => number = Date.now) {
    this.#redis = redis;
    this.#ttlMs = ttlSeconds * 1000;
    this.#now = now;
  }

  async #live(roomId: string): Promise<ReturnType<typeof parse>[]> {
    const now = this.#now();
    const results = await this.#redis
      .multi()
      .zremrangebyscore(key(roomId), '-inf', now)
      .zrangebyscore(key(roomId), now, '+inf')
      .exec();
    const members = (results?.[1]?.[1] ?? []) as string[];
    return members.map(parse);
  }

  async #add(roomId: string, entry: PresenceEntry): Promise<void> {
    const until = this.#now() + this.#ttlMs;
    await this.#redis
      .multi()
      .zadd(key(roomId), until, memberOf(entry))
      .pexpire(key(roomId), this.#ttlMs * 2)
      .exec();
  }

  async connect(roomId: string, entry: PresenceEntry): Promise<{ first: boolean }> {
    const live = await this.#live(roomId);
    const first = !live.some((m) => m.playerId === entry.playerId);
    await this.#add(roomId, entry);
    return { first };
  }

  async refresh(roomId: string, entry: PresenceEntry): Promise<void> {
    await this.#add(roomId, entry);
  }

  async disconnect(roomId: string, entry: PresenceEntry): Promise<{ last: boolean }> {
    await this.#redis.zrem(key(roomId), memberOf(entry));
    const live = await this.#live(roomId);
    return { last: !live.some((m) => m.playerId === entry.playerId) };
  }

  async clear(roomId: string, playerId: string): Promise<void> {
    const all = (await this.#redis.zrange(key(roomId), 0, -1)).filter(
      (m) => parse(m).playerId === playerId,
    );
    if (all.length > 0) await this.#redis.zrem(key(roomId), ...all);
  }

  async connectedHandles(roomId: string): Promise<string[]> {
    return [...new Set((await this.#live(roomId)).map((m) => m.handle))];
  }

  async isConnected(roomId: string, playerId: string): Promise<boolean> {
    return (await this.#live(roomId)).some((m) => m.playerId === playerId);
  }
}
