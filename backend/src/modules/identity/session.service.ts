import type { SessionChannel } from '@wordplay/schemas';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { players, sessions } from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';
import {
  csrfTokenFor,
  generateSessionToken,
  hashSessionToken,
  isWellFormedSessionToken,
} from './session-tokens.ts';

/** An authenticated session as seen by middleware and handlers. Never contains the token. */
export interface AuthSession {
  sessionId: string;
  playerId: string;
  deviceId: string | null;
  channel: SessionChannel;
  expiresAt: Date;
  /** True when this request slid the expiry forward: cookies must be re-sent. */
  refreshed: boolean;
}

export interface IssuedSession {
  /** Raw token: goes into the `wp_session` cookie only, never logged or stored. */
  token: string;
  csrfToken: string;
  session: AuthSession;
}

/** What the HTTP layer needs. Lets unit tests run the app without a database. */
export interface SessionAuthenticator {
  authenticate(token: string): Promise<AuthSession | null>;
  revoke(sessionId: string): Promise<void>;
  csrfTokenFor(sessionId: string): string;
}

export interface SessionServiceOptions {
  db: Database;
  secret: string;
  ttlSeconds: number;
  touchSeconds: number;
  now?: () => Date;
}

/**
 * Backend PRD §5.1 sessions: opaque token, keyed hash stored, sliding expiry.
 * Issuing is called by auth strategies (M2-2 MiniPay, M8 web); this module never decides
 * who a caller is.
 */
export class SessionService implements SessionAuthenticator {
  readonly #db: Database;
  readonly #secret: string;
  readonly #ttlMs: number;
  readonly #touchMs: number;
  readonly #now: () => Date;

  constructor(options: SessionServiceOptions) {
    this.#db = options.db;
    this.#secret = options.secret;
    this.#ttlMs = options.ttlSeconds * 1000;
    this.#touchMs = options.touchSeconds * 1000;
    this.#now = options.now ?? (() => new Date());
  }

  async issue(input: {
    playerId: string;
    channel: SessionChannel;
    deviceId?: string | null;
  }): Promise<IssuedSession> {
    const token = generateSessionToken();
    const now = this.#now();
    const expiresAt = new Date(now.getTime() + this.#ttlMs);
    const [row] = await this.#db
      .insert(sessions)
      .values({
        playerId: input.playerId,
        deviceId: input.deviceId ?? null,
        tokenHash: hashSessionToken(this.#secret, token),
        channel: input.channel,
        createdAt: now,
        lastSeenAt: now,
        expiresAt,
      })
      .returning({ id: sessions.id });
    if (!row) throw new Error('session insert returned no row');
    return {
      token,
      csrfToken: this.csrfTokenFor(row.id),
      session: {
        sessionId: row.id,
        playerId: input.playerId,
        deviceId: input.deviceId ?? null,
        channel: input.channel,
        expiresAt,
        refreshed: false,
      },
    };
  }

  /**
   * Resolves a raw token to a live session, or null when it is unknown, revoked, expired
   * or belongs to a player who is not active. Slides the expiry at most once per
   * `touchSeconds`.
   */
  async authenticate(token: string): Promise<AuthSession | null> {
    if (!isWellFormedSessionToken(token)) return null;
    const [row] = await this.#db
      .select({
        sessionId: sessions.id,
        playerId: sessions.playerId,
        deviceId: sessions.deviceId,
        channel: sessions.channel,
        expiresAt: sessions.expiresAt,
        lastSeenAt: sessions.lastSeenAt,
        revokedAt: sessions.revokedAt,
        playerStatus: players.status,
      })
      .from(sessions)
      .innerJoin(players, eq(players.id, sessions.playerId))
      .where(eq(sessions.tokenHash, hashSessionToken(this.#secret, token)))
      .limit(1);

    if (row === undefined) return null;
    const now = this.#now();
    if (row.revokedAt !== null || row.expiresAt <= now || row.playerStatus !== 'active') {
      return null;
    }

    const session: AuthSession = {
      sessionId: row.sessionId,
      playerId: row.playerId,
      deviceId: row.deviceId,
      channel: row.channel,
      expiresAt: row.expiresAt,
      refreshed: false,
    };
    if (now.getTime() - row.lastSeenAt.getTime() < this.#touchMs) return session;

    const expiresAt = new Date(now.getTime() + this.#ttlMs);
    const touched = await this.#db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt })
      .where(
        and(
          eq(sessions.id, row.sessionId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, now),
        ),
      )
      .returning({ id: sessions.id });
    // Revoked between the read and the write (e.g. a concurrent logout): not authenticated.
    if (touched.length === 0) return null;
    return { ...session, expiresAt, refreshed: true };
  }

  /** Idempotent. */
  async revoke(sessionId: string): Promise<void> {
    await this.#db
      .update(sessions)
      .set({ revokedAt: this.#now() })
      .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
  }

  csrfTokenFor(sessionId: string): string {
    return csrfTokenFor(this.#secret, sessionId);
  }
}
