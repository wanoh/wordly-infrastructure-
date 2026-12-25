import { toDecimalString, type RewardGrantView } from '@wordplay/schemas';
import { and, asc, eq, inArray, like, ne, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { gemTransactions, matchPlayers, rewardClaims, rewardRules } from '../../db/schema/index.ts';
import type { Transaction } from '../../infra/db.ts';
import type { LedgerService } from './ledger.service.ts';
import {
  dailyEligible,
  matchVerdict,
  parseConditions,
  periodOf,
  periodSlot,
  type DailyFacts,
  type RewardConditions,
} from './reward-rules.ts';

/**
 * Rewards (Backend PRD §9): granted automatically inside the transaction of the action that
 * earns them (the guess that finishes the daily, the match completion), through the ledger.
 * A claim is unique per period slot (cap) and per source (a session or match pays a rule at
 * most once). The player's gem account is locked while caps are counted.
 */

export interface RewardSource {
  type: 'game_session' | 'match';
  id: string;
}

interface Rule {
  id: string;
  key: string;
  gems: bigint;
  bucket: 'earned' | 'promo';
  period: 'day' | 'week' | 'lifetime';
  capPerPeriod: number;
  conditions: RewardConditions;
}

export interface MatchRewardInput {
  matchId: string;
  startedAt: Date;
  endedAt: Date;
  /** Puzzle date of the end (D-07 time zone): the day of day-period caps. */
  puzzleDate: string;
  players: readonly {
    playerId: string;
    rank: number;
    status: string;
    attemptsUsed: number;
  }[];
}

export interface RewardServiceOptions {
  ledger: Pick<LedgerService, 'lock' | 'post'>;
  logger?: Pick<Logger, 'warn'>;
}

export class RewardService {
  readonly #ledger: RewardServiceOptions['ledger'];
  readonly #logger: RewardServiceOptions['logger'];

  constructor(options: RewardServiceOptions) {
    this.#ledger = options.ledger;
    this.#logger = options.logger;
  }

  /** A daily puzzle just finished (won or lost): completion and streak milestones. */
  async forDaily(
    tx: Transaction,
    input: { playerId: string; sessionId: string; puzzleDate: string } & DailyFacts,
  ): Promise<RewardGrantView[]> {
    const rules = (await this.#rules(tx)).filter((r) => dailyEligible(r.conditions, input));
    if (rules.length === 0) return [];
    await this.#ledger.lock(input.playerId, tx);
    const grants: RewardGrantView[] = [];
    for (const rule of rules) {
      const grant = await this.#grant(tx, rule, input.playerId, input.puzzleDate, {
        type: 'game_session',
        id: input.sessionId,
      });
      if (grant) grants.push(grant);
    }
    return grants;
  }

  /** A match just completed: winners (rank 1, solved) may earn the win reward. */
  async forMatch(
    tx: Transaction,
    input: MatchRewardInput,
  ): Promise<Map<string, RewardGrantView[]>> {
    const out = new Map<string, RewardGrantView[]>();
    const rules = (await this.#rules(tx)).filter((r) => r.conditions.trigger === 'match_won');
    if (rules.length === 0) return out;
    // Sorted, so two matches with the same players lock their accounts in the same order.
    const winners = input.players
      .filter((p) => p.rank === 1 && p.status === 'solved')
      .sort((a, b) => (a.playerId < b.playerId ? -1 : 1));
    for (const winner of winners) {
      await this.#ledger.lock(winner.playerId, tx);
      const opponents = input.players.filter((p) => p.playerId !== winner.playerId);
      for (const rule of rules) {
        const verdict = matchVerdict(rule.conditions, {
          startedAt: input.startedAt,
          endedAt: input.endedAt,
          opponents,
          paidAgainst: await this.#paidAgainst(tx, rule, winner.playerId, input.puzzleDate),
        });
        if (verdict !== 'eligible') continue;
        const grant = await this.#grant(tx, rule, winner.playerId, input.puzzleDate, {
          type: 'match',
          id: input.matchId,
        });
        if (grant) out.set(winner.playerId, [...(out.get(winner.playerId) ?? []), grant]);
      }
    }
    return out;
  }

  /** What a source already paid the player (a replayed guess shows the same rewards). */
  async grantedFor(
    tx: Transaction,
    playerId: string,
    source: RewardSource,
  ): Promise<RewardGrantView[]> {
    // The amount paid is the ledger's (a rule's amount may change later).
    const rows = await tx
      .select({ key: rewardRules.key, gems: gemTransactions.total, bucket: rewardRules.bucket })
      .from(rewardClaims)
      .innerJoin(rewardRules, eq(rewardRules.id, rewardClaims.ruleId))
      .innerJoin(gemTransactions, eq(gemTransactions.id, rewardClaims.transactionId))
      .where(
        and(
          eq(rewardClaims.playerId, playerId),
          eq(rewardClaims.sourceType, source.type),
          eq(rewardClaims.sourceId, source.id),
        ),
      )
      .orderBy(asc(rewardRules.key));
    return rows.map((r) => ({ ruleKey: r.key, gems: toDecimalString(r.gems), bucket: r.bucket }));
  }

  async #rules(tx: Transaction): Promise<Rule[]> {
    const rows = await tx
      .select()
      .from(rewardRules)
      .where(eq(rewardRules.active, true))
      .orderBy(asc(rewardRules.key));
    const rules: Rule[] = [];
    for (const row of rows) {
      const conditions = parseConditions(row.conditions);
      if (conditions === null) {
        this.#logger?.warn({ rule: row.key }, 'reward rule has invalid conditions; skipped');
        continue;
      }
      rules.push({ ...row, conditions });
    }
    return rules;
  }

  /** Today's paid wins of `rule` by the player, per opponent who was in those matches. */
  async #paidAgainst(
    tx: Transaction,
    rule: Rule,
    playerId: string,
    puzzleDate: string,
  ): Promise<Map<string, number>> {
    const day = periodOf('day', puzzleDate);
    const claims = await tx
      .select({ sourceId: rewardClaims.sourceId })
      .from(rewardClaims)
      .where(
        and(
          eq(rewardClaims.playerId, playerId),
          eq(rewardClaims.ruleId, rule.id),
          eq(rewardClaims.sourceType, 'match'),
          like(rewardClaims.periodKey, `${day}#%`),
        ),
      );
    const out = new Map<string, number>();
    if (claims.length === 0) return out;
    const rows = await tx
      .select({ playerId: matchPlayers.playerId, n: sql<number>`count(*)::int` })
      .from(matchPlayers)
      .where(
        and(
          inArray(
            matchPlayers.matchId,
            claims.map((c) => c.sourceId),
          ),
          ne(matchPlayers.playerId, playerId),
        ),
      )
      .groupBy(matchPlayers.playerId);
    for (const r of rows) out.set(r.playerId, r.n);
    return out;
  }

  /** Pays `rule` once for `source`, in the next free slot of its period; null if capped. */
  async #grant(
    tx: Transaction,
    rule: Rule,
    playerId: string,
    puzzleDate: string,
    source: RewardSource,
  ): Promise<RewardGrantView | null> {
    const [already] = await tx
      .select({ id: rewardClaims.id })
      .from(rewardClaims)
      .where(
        and(
          eq(rewardClaims.playerId, playerId),
          eq(rewardClaims.ruleId, rule.id),
          eq(rewardClaims.sourceType, source.type),
          eq(rewardClaims.sourceId, source.id),
        ),
      );
    if (already !== undefined) return null;
    const period = periodOf(rule.period, puzzleDate);
    const [{ used } = { used: 0 }] = await tx
      .select({ used: sql<number>`count(*)::int` })
      .from(rewardClaims)
      .where(
        and(
          eq(rewardClaims.playerId, playerId),
          eq(rewardClaims.ruleId, rule.id),
          like(rewardClaims.periodKey, `${period}#%`),
        ),
      );
    if (used >= rule.capPerPeriod) return null;
    const periodKey = periodSlot(period, used + 1);
    const { posting } = await this.#ledger.post(
      {
        playerId,
        type: 'reward_credit',
        entries: [{ bucket: rule.bucket, amount: rule.gems }],
        idempotencyKey: `reward:${rule.key}:${playerId}:${periodKey}`,
        ref: { type: source.type, id: source.id },
        actor: { type: 'system' },
      },
      tx,
    );
    await tx.insert(rewardClaims).values({
      playerId,
      ruleId: rule.id,
      periodKey,
      transactionId: posting.id,
      sourceType: source.type,
      sourceId: source.id,
    });
    return { ruleKey: rule.key, gems: toDecimalString(rule.gems), bucket: rule.bucket };
  }
}
