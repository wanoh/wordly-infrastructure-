import { createHmac } from 'node:crypto';
import { claimIdOf } from '@wordplay/contracts';
import {
  ONCHAIN_PUBLISH_CONSENT_VERSION,
  type AchievementView,
  type MyAchievementItem,
  type OnchainPublishView,
} from '@wordplay/schemas';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Hex } from 'viem';
import {
  achievementAttestations,
  achievementRules,
  achievements,
  chainTransactions,
  consents,
  cosmeticItems,
  featureFlags,
  matchPlayers,
  matches,
  playerAchievements,
  playerInventory,
  players,
  playerStats,
  wallets,
} from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';
import {
  AchievementRule,
  eligibleFrom,
  qualifiesAsH2hWin,
  ruleMet,
  type AchievementEvent,
} from './rules.ts';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Db = Database | Tx;

/** Feature flag gating every new attestation (General PRD §13, D-09: off at launch). */
export const ATTESTATIONS_FLAG = 'attestations.enabled';

/** `playerRef = HMAC-SHA256(PLAYER_REF_SECRET, playerId)` (Contracts PRD §5). */
export function playerRefOf(secret: string, playerId: string): Buffer {
  return createHmac('sha256', secret).update(playerId, 'utf8').digest();
}

const hex = (b: Buffer): Hex => `0x${b.toString('hex')}`;

/** The flag's value; a missing row is off. */
export async function attestationsEnabled(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ value: featureFlags.value })
    .from(featureFlags)
    .where(eq(featureFlags.key, ATTESTATIONS_FLAG));
  return row?.value === true;
}

export interface AchievementServiceOptions {
  db: Database;
  playerRefSecret: string;
  /** Chain attestations go to (CHAIN_ID); wallets are looked up on it. */
  chainId: number;
  /** Players without a verified wallet become eligible after this many days (7). */
  minAccountAgeDays: number;
  now?: () => Date;
}

interface CatalogueEntry {
  id: string;
  key: string;
  onchainEligible: boolean;
  onchainId: Buffer;
  cosmeticItemId: string | null;
  rule: AchievementRule;
  ruleVersion: number;
}

export interface Award {
  playerAchievementId: string;
  key: string;
}

/**
 * The achievements engine (Backend PRD §12). `onDaily` / `onMatch` run inside the
 * transaction that finishes the game, right after rewards, so an award commits with the
 * result it rests on. An award inserts `player_achievements` (unique per period), grants
 * the linked cosmetic, and queues an attestation when everything allows it: the
 * achievement is `onchain_eligible`, `attestations.enabled` is on, the player opted in
 * (`onchain_publish`) and is eligible (verified wallet, or account ≥ N days old).
 * Achievements never pay gems (PO decision 2026-12-31).
 */
export class AchievementService {
  readonly #o: AchievementServiceOptions;
  readonly #now: () => Date;

  constructor(options: AchievementServiceOptions) {
    this.#o = options;
    this.#now = options.now ?? (() => new Date());
  }

  /** Active achievements with their latest rule version. */
  async #catalogue(db: Db): Promise<CatalogueEntry[]> {
    const rows = await db
      .select({
        id: achievements.id,
        key: achievements.key,
        onchainEligible: achievements.onchainEligible,
        onchainId: achievements.onchainId,
        cosmeticItemId: achievements.cosmeticItemId,
        rule: achievementRules.rule,
        version: achievementRules.version,
      })
      .from(achievements)
      .innerJoin(achievementRules, eq(achievementRules.achievementId, achievements.id))
      .where(eq(achievements.active, true))
      .orderBy(asc(achievements.sort), desc(achievementRules.version));
    const latest = new Map<string, CatalogueEntry>();
    for (const r of rows) {
      if (latest.has(r.id)) continue;
      const rule = AchievementRule.safeParse(r.rule);
      // A rule this code does not understand never awards (it is not silently "met").
      if (!rule.success) continue;
      latest.set(r.id, { ...r, rule: rule.data, ruleVersion: r.version });
    }
    return [...latest.values()];
  }

  /** A daily puzzle just finished. `streak` counts only if it is the player's latest daily. */
  async onDaily(
    tx: Tx,
    input: { playerId: string; sessionId: string; status: string; streak: number },
  ): Promise<Award[]> {
    if (input.status !== 'won') return [];
    const [totals] = await tx
      .select({ won: sql<number>`coalesce(sum(${playerStats.won}), 0)::int` })
      .from(playerStats)
      .where(eq(playerStats.playerId, input.playerId));
    const event: AchievementEvent = {
      kind: 'daily_won',
      dailyWins: totals?.won ?? 0,
      streak: input.streak,
    };
    return this.#evaluate(tx, input.playerId, event, {
      source: 'game_session',
      id: input.sessionId,
    });
  }

  /** A match just completed (ranks written). Each qualifying winner is evaluated. */
  async onMatch(
    tx: Tx,
    input: {
      matchId: string;
      players: readonly {
        playerId: string;
        rank: number | null;
        status: string;
        attemptsUsed: number;
      }[];
    },
  ): Promise<Map<string, Award[]>> {
    const out = new Map<string, Award[]>();
    for (const p of input.players) {
      const opponents = input.players.filter((o) => o.playerId !== p.playerId);
      if (!qualifiesAsH2hWin(p, opponents)) continue;
      const event: AchievementEvent = {
        kind: 'h2h_won',
        h2hWins: await this.#h2hWins(tx, p.playerId),
      };
      const awards = await this.#evaluate(tx, p.playerId, event, {
        source: 'match',
        id: input.matchId,
      });
      if (awards.length > 0) out.set(p.playerId, awards);
    }
    return out;
  }

  /** Completed matches the player won against an opponent who guessed (this one included). */
  async #h2hWins(tx: Tx, playerId: string): Promise<number> {
    const result = await tx.execute<{ wins: number }>(sql`
      select count(*)::int as wins
      from ${matchPlayers} mp
      join ${matches} m on m.id = mp.match_id
      where mp.player_id = ${playerId}
        and m.status = 'completed'
        and mp.rank = 1
        and mp.status = 'solved'
        and exists (
          select 1 from ${matchPlayers} o
          where o.match_id = mp.match_id and o.player_id <> mp.player_id and o.attempts_used > 0
        )`);
    return result.rows[0]?.wins ?? 0;
  }

  async #evaluate(
    tx: Tx,
    playerId: string,
    event: AchievementEvent,
    source: { source: 'game_session' | 'match'; id: string },
  ): Promise<Award[]> {
    const awards: Award[] = [];
    for (const a of await this.#catalogue(tx)) {
      if (!ruleMet(a.rule, event)) continue;
      // Launch achievements are one-time (period 'none' → 0); periods come with their rules.
      const [award] = await tx
        .insert(playerAchievements)
        .values({
          playerId,
          achievementId: a.id,
          periodKey: 0n,
          awardedAt: this.#now(),
          evidence: { ...source, ruleVersion: a.ruleVersion },
        })
        .onConflictDoNothing()
        .returning({ id: playerAchievements.id });
      if (award === undefined) continue;
      if (a.cosmeticItemId !== null) {
        await tx
          .insert(playerInventory)
          .values({
            playerId,
            itemId: a.cosmeticItemId,
            source: 'achievement',
            acquiredAt: this.#now(),
          })
          .onConflictDoNothing();
      }
      if (a.onchainEligible) await this.queueIfAllowed(tx, playerId, [award.id]);
      awards.push({ playerAchievementId: award.id, key: a.key });
    }
    return awards;
  }

  /** The player's on-chain standing: consent, flag, eligibility and the wallet to publish. */
  async onchainStatus(
    db: Db,
    playerId: string,
  ): Promise<{ view: OnchainPublishView; wallet: string | null }> {
    const [consent] = await db
      .select({ grantedAt: consents.grantedAt })
      .from(consents)
      .where(
        and(
          eq(consents.playerId, playerId),
          eq(consents.kind, 'onchain_publish'),
          isNull(consents.revokedAt),
        ),
      )
      .orderBy(desc(consents.grantedAt))
      .limit(1);
    const [wallet] = await db
      .select({ address: wallets.address })
      .from(wallets)
      .where(
        and(
          eq(wallets.playerId, playerId),
          eq(wallets.chainId, this.#o.chainId),
          eq(wallets.verification, 'onchain_verified'),
          isNull(wallets.unlinkedAt),
        ),
      )
      .orderBy(desc(wallets.verifiedAt))
      .limit(1);
    const [player] = await db
      .select({ createdAt: players.createdAt })
      .from(players)
      .where(eq(players.id, playerId));
    const from =
      player === undefined ? null : eligibleFrom(player.createdAt, this.#o.minAccountAgeDays);
    const byAge = from !== null && from <= this.#now();
    const eligible = wallet !== undefined || byAge;
    return {
      view: {
        granted: consent !== undefined,
        grantedAt: consent?.grantedAt.toISOString() ?? null,
        attestationsEnabled: await attestationsEnabled(db),
        eligible,
        eligibleFrom: eligible || from === null ? null : from.toISOString(),
        includesWallet: wallet !== undefined,
      },
      wallet: wallet?.address ?? null,
    };
  }

  /**
   * Queues attestations for these awards (or, with no ids, every eligible award of the
   * player without one) when the flag, consent and eligibility all allow it. Idempotent:
   * an award has at most one attestation row.
   */
  async queueIfAllowed(
    db: Db,
    playerId: string,
    playerAchievementIds?: readonly string[],
  ): Promise<number> {
    const { view: status, wallet } = await this.onchainStatus(db, playerId);
    if (!status.attestationsEnabled || !status.granted || !status.eligible) return 0;
    const candidates = await db
      .select({
        id: playerAchievements.id,
        periodKey: playerAchievements.periodKey,
        onchainId: achievements.onchainId,
      })
      .from(playerAchievements)
      .innerJoin(achievements, eq(achievements.id, playerAchievements.achievementId))
      .leftJoin(
        achievementAttestations,
        eq(achievementAttestations.playerAchievementId, playerAchievements.id),
      )
      .where(
        and(
          eq(playerAchievements.playerId, playerId),
          eq(achievements.onchainEligible, true),
          isNull(achievementAttestations.id),
          ...(playerAchievementIds === undefined
            ? []
            : [inArray(playerAchievements.id, [...playerAchievementIds])]),
        ),
      );
    if (candidates.length === 0) return 0;
    const ref = playerRefOf(this.#o.playerRefSecret, playerId);
    const rows = candidates.map((c) => ({
      playerAchievementId: c.id,
      claimId: Buffer.from(claimIdOf(hex(ref), hex(c.onchainId), c.periodKey).slice(2), 'hex'),
      playerRef: ref,
      subjectAddress: wallet,
      status: 'queued' as const,
    }));
    const inserted = await db
      .insert(achievementAttestations)
      .values(rows)
      .onConflictDoNothing()
      .returning({ id: achievementAttestations.id });
    return inserted.length;
  }

  /** `GET /achievements`: the active catalogue. */
  async list(): Promise<AchievementView[]> {
    const rows = await this.#o.db
      .select({
        key: achievements.key,
        name: achievements.name,
        description: achievements.description,
        icon: achievements.icon,
        onchainEligible: achievements.onchainEligible,
        repeatable: achievements.repeatable,
        period: achievements.period,
        cosmeticSku: cosmeticItems.sku,
      })
      .from(achievements)
      .leftJoin(cosmeticItems, eq(cosmeticItems.id, achievements.cosmeticItemId))
      .where(eq(achievements.active, true))
      .orderBy(asc(achievements.sort), asc(achievements.key));
    return rows.map((r) => ({ ...r, cosmeticSku: r.cosmeticSku ?? null }));
  }

  /** `GET /me/achievements`: earned achievements with their attestation, and consent state. */
  async mine(
    playerId: string,
  ): Promise<{ achievements: MyAchievementItem[]; onchain: OnchainPublishView }> {
    const rows = await this.#o.db
      .select({
        key: achievements.key,
        periodKey: playerAchievements.periodKey,
        awardedAt: playerAchievements.awardedAt,
        status: achievementAttestations.status,
        claimId: achievementAttestations.claimId,
        subject: achievementAttestations.subjectAddress,
        txHash: chainTransactions.txHash,
      })
      .from(playerAchievements)
      .innerJoin(achievements, eq(achievements.id, playerAchievements.achievementId))
      .leftJoin(
        achievementAttestations,
        eq(achievementAttestations.playerAchievementId, playerAchievements.id),
      )
      .leftJoin(chainTransactions, eq(chainTransactions.id, achievementAttestations.chainTxId))
      .where(eq(playerAchievements.playerId, playerId))
      .orderBy(desc(playerAchievements.awardedAt));
    const { view: onchain } = await this.onchainStatus(this.#o.db, playerId);
    return {
      achievements: rows.map((r) => ({
        key: r.key,
        periodKey: r.periodKey.toString(),
        awardedAt: r.awardedAt.toISOString(),
        attestation:
          r.status === null || r.claimId === null
            ? null
            : {
                status: r.status,
                claimId: hex(r.claimId),
                chainId: this.#o.chainId as 42220 | 11142220,
                txHash: (r.txHash as Hex | null) ?? null,
                includesWallet: r.subject !== null,
              },
      })),
      onchain,
    };
  }

  /**
   * `PUT /me/consents/onchain` (Backend PRD §5.8). Granting records the current
   * explanation version and queues eligible past awards; withdrawing stops what has not
   * been sent yet (`queued` → `skipped`). Anything already on Celo stays there: it is
   * public and permanent, as the opt-in explains.
   */
  async setConsent(playerId: string, granted: boolean): Promise<OnchainPublishView> {
    await this.#o.db.transaction(async (tx) => {
      if (granted) {
        await tx
          .insert(consents)
          .values({
            playerId,
            kind: 'onchain_publish',
            version: ONCHAIN_PUBLISH_CONSENT_VERSION,
            grantedAt: this.#now(),
          })
          .onConflictDoNothing();
        // Rows skipped by an earlier withdrawal never reached the chain: queue them afresh
        // (with today's wallet, if verified since).
        await tx
          .delete(achievementAttestations)
          .where(
            and(
              eq(achievementAttestations.status, 'skipped'),
              isNull(achievementAttestations.chainTxId),
              inArray(
                achievementAttestations.playerAchievementId,
                tx
                  .select({ id: playerAchievements.id })
                  .from(playerAchievements)
                  .where(eq(playerAchievements.playerId, playerId)),
              ),
            ),
          );
        await this.queueIfAllowed(tx, playerId);
      } else {
        await tx
          .update(consents)
          .set({ revokedAt: this.#now() })
          .where(
            and(
              eq(consents.playerId, playerId),
              eq(consents.kind, 'onchain_publish'),
              isNull(consents.revokedAt),
            ),
          );
        await tx
          .update(achievementAttestations)
          .set({ status: 'skipped', lastError: 'consent withdrawn', updatedAt: sql`now()` })
          .where(
            and(
              eq(achievementAttestations.status, 'queued'),
              inArray(
                achievementAttestations.playerAchievementId,
                tx
                  .select({ id: playerAchievements.id })
                  .from(playerAchievements)
                  .where(eq(playerAchievements.playerId, playerId)),
              ),
            ),
          );
      }
    });
    return (await this.onchainStatus(this.#o.db, playerId)).view;
  }
}
