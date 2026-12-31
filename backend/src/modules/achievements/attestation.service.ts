import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { zeroAddress, type Address, type Hex } from 'viem';
import {
  achievementAttestations,
  achievements,
  chainTransactions,
  consents,
  playerAchievements,
} from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';
import type { AttestationSender } from '../blockchain/attestation-sender.ts';
import { RelayerBudgetError } from '../blockchain/relayer.ts';
import { attestationsEnabled, type AchievementService } from './achievement.service.ts';

const hex = (b: Buffer): Hex => `0x${b.toString('hex')}`;
const errText = (err: unknown) =>
  (err instanceof Error
    ? ((err as { shortMessage?: string }).shortMessage ?? err.message)
    : 'error'
  ).slice(0, 300);

export interface AttestationRunResult {
  revoked: number;
  confirmed: number;
  requeued: number;
  failed: number;
  queued: number;
  sent: number;
  alreadyOnChain: number;
  /** 1 when the daily relayer budget stopped this run's batch. */
  budgetBlocked: number;
}

/**
 * Moves attestations along (Backend PRD §12), one pass per `achievements.attest` job:
 * 1. Revocations seen by the indexer (`AttestationRevoked`) → `revoked`.
 * 2. `submitted` → `confirmed` when a broadcast of its nonce is confirmed; back to
 *    `queued` (or `failed` after `maxAttempts`) when every broadcast of it failed.
 * With `attestations.enabled` on (else stop here):
 * 3. Queue eligible awards of opted-in players that have no row yet (a player who became
 *    eligible by age, or awards made while the flag was off).
 * 4. Send the oldest ≤ 50 `queued` through the relayer; claims already on-chain →
 *    `confirmed`. A budget stop leaves them queued for tomorrow.
 */
export class AttestationProcessor {
  readonly #db: Database;
  readonly #achievements: Pick<AchievementService, 'queueIfAllowed'>;
  readonly #sender: Pick<AttestationSender, 'send'> | undefined;
  readonly #chainId: number;
  readonly #maxAttempts: number;
  readonly #batchSize: number;

  constructor(options: {
    db: Database;
    achievements: Pick<AchievementService, 'queueIfAllowed'>;
    sender?: Pick<AttestationSender, 'send'> | undefined;
    chainId: number;
    maxAttempts: number;
    batchSize?: number;
  }) {
    this.#db = options.db;
    this.#achievements = options.achievements;
    this.#sender = options.sender;
    this.#chainId = options.chainId;
    this.#maxAttempts = options.maxAttempts;
    this.#batchSize = Math.min(options.batchSize ?? 50, 50);
  }

  async process(): Promise<AttestationRunResult> {
    const result: AttestationRunResult = {
      revoked: await this.#applyRevocations(),
      confirmed: 0,
      requeued: 0,
      failed: 0,
      queued: 0,
      sent: 0,
      alreadyOnChain: 0,
      budgetBlocked: 0,
    };
    Object.assign(result, await this.#settleSubmitted());
    if (!(await attestationsEnabled(this.#db))) return result;
    result.queued = await this.#backfill();
    if (this.#sender !== undefined) await this.#sendBatch(this.#sender, result);
    return result;
  }

  async #applyRevocations(): Promise<number> {
    const revoked = await this.#db.execute(sql`
      update ${achievementAttestations} a
      set status = 'revoked', updated_at = now()
      from chain_events e
      where e.chain_id = ${this.#chainId}
        and e.event_name = 'AttestationRevoked'
        and e.removed = false
        and e.args->>'claimId' = '0x' || encode(a.claim_id, 'hex')
        and a.status in ('submitted', 'confirmed')`);
    return revoked.rowCount ?? 0;
  }

  async #settleSubmitted(): Promise<
    Pick<AttestationRunResult, 'confirmed' | 'requeued' | 'failed'>
  > {
    const out = { confirmed: 0, requeued: 0, failed: 0 };
    const submitted = await this.#db
      .select({
        id: achievementAttestations.id,
        attempts: achievementAttestations.attempts,
        from: chainTransactions.fromAddress,
        nonce: chainTransactions.nonce,
      })
      .from(achievementAttestations)
      .innerJoin(chainTransactions, eq(chainTransactions.id, achievementAttestations.chainTxId))
      .where(eq(achievementAttestations.status, 'submitted'))
      .limit(1000);
    const groups = new Map<string, typeof submitted>();
    for (const s of submitted) {
      const k = `${s.from}:${String(s.nonce)}`;
      groups.set(k, [...(groups.get(k) ?? []), s]);
    }
    for (const rows of groups.values()) {
      const [first] = rows;
      if (first === undefined) continue;
      // Every broadcast of this nonce (fee bumps are new rows with the same nonce).
      const siblings = await this.#db
        .select({
          id: chainTransactions.id,
          status: chainTransactions.status,
          lastError: chainTransactions.lastError,
        })
        .from(chainTransactions)
        .where(
          and(
            eq(chainTransactions.chainId, this.#chainId),
            eq(chainTransactions.fromAddress, first.from),
            eq(chainTransactions.nonce, first.nonce),
          ),
        );
      const confirmed = siblings.find((s) => s.status === 'confirmed');
      const ids = rows.map((r) => r.id);
      if (confirmed !== undefined) {
        await this.#db
          .update(achievementAttestations)
          .set({
            status: 'confirmed',
            chainTxId: confirmed.id,
            lastError: null,
            updatedAt: sql`now()`,
          })
          .where(inArray(achievementAttestations.id, ids));
        out.confirmed += ids.length;
        continue;
      }
      if (siblings.some((s) => s.status === 'pending' || s.status === 'mined')) continue;
      // Every broadcast failed (reverted, or the nonce was taken): try again, a few times.
      const reason = siblings.find((s) => s.status === 'failed')?.lastError ?? 'transaction failed';
      for (const r of rows) {
        const exhausted = r.attempts >= this.#maxAttempts;
        await this.#db
          .update(achievementAttestations)
          .set({
            status: exhausted ? 'failed' : 'queued',
            lastError: reason,
            updatedAt: sql`now()`,
          })
          .where(eq(achievementAttestations.id, r.id));
        if (exhausted) out.failed += 1;
        else out.requeued += 1;
      }
    }
    return out;
  }

  /** Opted-in players with eligible awards and no attestation row yet. */
  async #backfill(): Promise<number> {
    const playerIds = await this.#db
      .selectDistinct({ playerId: playerAchievements.playerId })
      .from(playerAchievements)
      .innerJoin(achievements, eq(achievements.id, playerAchievements.achievementId))
      .innerJoin(
        consents,
        and(
          eq(consents.playerId, playerAchievements.playerId),
          eq(consents.kind, 'onchain_publish'),
          isNull(consents.revokedAt),
        ),
      )
      .leftJoin(
        achievementAttestations,
        eq(achievementAttestations.playerAchievementId, playerAchievements.id),
      )
      .where(and(eq(achievements.onchainEligible, true), isNull(achievementAttestations.id)))
      .limit(200);
    let queued = 0;
    for (const { playerId } of playerIds) {
      queued += await this.#achievements.queueIfAllowed(this.#db, playerId);
    }
    return queued;
  }

  async #sendBatch(
    sender: Pick<AttestationSender, 'send'>,
    result: AttestationRunResult,
  ): Promise<void> {
    const queued = await this.#db
      .select({
        id: achievementAttestations.id,
        claimId: achievementAttestations.claimId,
        playerRef: achievementAttestations.playerRef,
        subject: achievementAttestations.subjectAddress,
        attempts: achievementAttestations.attempts,
        onchainId: achievements.onchainId,
        periodKey: playerAchievements.periodKey,
      })
      .from(achievementAttestations)
      .innerJoin(
        playerAchievements,
        eq(playerAchievements.id, achievementAttestations.playerAchievementId),
      )
      .innerJoin(achievements, eq(achievements.id, playerAchievements.achievementId))
      .where(eq(achievementAttestations.status, 'queued'))
      .orderBy(asc(achievementAttestations.createdAt))
      .limit(this.#batchSize);
    if (queued.length === 0) return;
    const byClaim = new Map(queued.map((q) => [hex(q.claimId), q]));
    try {
      const sent = await sender.send(
        queued.map((q) => ({
          playerRef: hex(q.playerRef),
          achievementId: hex(q.onchainId),
          periodKey: q.periodKey,
          subject: (q.subject ?? zeroAddress) as Address,
        })),
      );
      const ids = (claims: readonly Hex[]) =>
        claims.map((c) => byClaim.get(c)?.id).filter((id): id is string => id !== undefined);
      if (sent.tx !== null && sent.sent.length > 0) {
        await this.#db
          .update(achievementAttestations)
          .set({
            status: 'submitted',
            chainTxId: sent.tx.id,
            attempts: sql`${achievementAttestations.attempts} + 1`,
            lastError: null,
            updatedAt: sql`now()`,
          })
          .where(inArray(achievementAttestations.id, ids(sent.sent)));
      }
      if (sent.alreadyOnChain.length > 0) {
        await this.#db
          .update(achievementAttestations)
          .set({ status: 'confirmed', updatedAt: sql`now()` })
          .where(inArray(achievementAttestations.id, ids(sent.alreadyOnChain)));
      }
      result.sent = sent.sent.length;
      result.alreadyOnChain = sent.alreadyOnChain.length;
    } catch (err) {
      if (err instanceof RelayerBudgetError) {
        result.budgetBlocked = 1;
        return;
      }
      // The estimate reverted or the RPC failed: nothing was recorded on-chain.
      for (const q of queued) {
        const exhausted = q.attempts + 1 >= this.#maxAttempts;
        await this.#db
          .update(achievementAttestations)
          .set({
            status: exhausted ? 'failed' : 'queued',
            attempts: q.attempts + 1,
            lastError: errText(err),
            updatedAt: sql`now()`,
          })
          .where(eq(achievementAttestations.id, q.id));
        if (exhausted) result.failed += 1;
      }
    }
  }
}
