import type { GemBucket, GemTransactionType } from '@wordplay/schemas';
import { and, asc, eq, sql } from 'drizzle-orm';
import { gemAccounts, gemLedgerEntries, gemTransactions } from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import {
  applyEntries,
  requestHash,
  splitSpend,
  validatePosting,
  ZERO_BALANCE,
  type GemActor,
  type GemBalance,
  type GemEntry,
  type GemReference,
} from './ledger-rules.ts';

/**
 * The only code that changes gem balances (CLAUDE.md rule 5, Backend PRD §9). Every posting
 * is one `gem_transactions` row, its `gem_ledger_entries` and the matching `gem_accounts`
 * update, in one database transaction, under a row lock on the player's account. Each
 * posting has an idempotency key: the same key with the same request returns the first
 * posting; with a different request it is `IDEMPOTENCY_CONFLICT`.
 *
 * Methods take an optional transaction so a caller can make a posting part of its own
 * change (e.g. buy a cosmetic: spend + grant). A refusal (`INSUFFICIENT_GEMS`, validation)
 * is thrown before anything is written.
 */

export interface PostInput {
  playerId: string;
  type: Exclude<GemTransactionType, 'spend'>;
  entries: readonly GemEntry[];
  idempotencyKey: string;
  ref?: GemReference | undefined;
  /** The posting this one corrects (required for `refund_reversal`). */
  reversesId?: string | undefined;
  actor: GemActor;
}

export interface SpendInput {
  playerId: string;
  /** Gems to take, positive; split promo → earned → purchased (D-11). */
  amount: bigint;
  idempotencyKey: string;
  ref?: GemReference | undefined;
  actor: GemActor;
}

export interface GemPosting {
  id: string;
  playerId: string;
  type: GemTransactionType;
  total: bigint;
  entries: GemEntry[];
  idempotencyKey: string;
  ref: GemReference | null;
  reversesId: string | null;
  actor: GemActor;
  createdAt: Date;
}

export interface PostingResult {
  posting: GemPosting;
  /** The balance after the posting (on a replay: now). */
  balance: GemBalance;
  /** True when the key had been used: nothing was written. */
  replayed: boolean;
}

const BUCKET_ORDER: Record<GemBucket, number> = { purchased: 0, earned: 1, promo: 2 };
const sortEntries = (entries: readonly GemEntry[]) =>
  [...entries].sort((a, b) => BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket]);

const insufficient = () => new AppError('INSUFFICIENT_GEMS', 'not enough gems');
const conflict = () =>
  new AppError('IDEMPOTENCY_CONFLICT', 'idempotency key already used for a different posting');

export class LedgerService {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** Credits, reversals and adjustments: the caller names each bucket's amount. */
  post(input: PostInput, tx?: Transaction): Promise<PostingResult> {
    return this.#within(tx, (t) => this.#post(t, input));
  }

  /** Takes `amount` gems in the D-11 order, or refuses with `INSUFFICIENT_GEMS`. */
  spend(input: SpendInput, tx?: Transaction): Promise<PostingResult> {
    return this.#within(tx, (t) => this.#spend(t, input));
  }

  /** The player's balance (zero before their first posting). */
  async balance(playerId: string, tx?: Transaction): Promise<GemBalance> {
    const [row] = await (tx ?? this.#db)
      .select({
        purchased: gemAccounts.purchased,
        earned: gemAccounts.earned,
        promo: gemAccounts.promo,
      })
      .from(gemAccounts)
      .where(eq(gemAccounts.playerId, playerId));
    return row ?? { ...ZERO_BALANCE };
  }

  /**
   * Locks the player's account (creating it if needed) for the rest of `tx` and returns
   * the balance: a caller that checks a limit before posting (reward caps) holds this so
   * concurrent postings for the player wait.
   */
  lock(playerId: string, tx: Transaction): Promise<GemBalance> {
    return this.#lockAccount(tx, playerId);
  }

  #within<T>(tx: Transaction | undefined, fn: (tx: Transaction) => Promise<T>): Promise<T> {
    return tx === undefined ? this.#db.transaction(fn) : fn(tx);
  }

  async #post(tx: Transaction, input: PostInput): Promise<PostingResult> {
    validatePosting(input);
    const entries = sortEntries(input.entries);
    const hash = requestHash({
      op: 'post',
      playerId: input.playerId,
      type: input.type,
      entries,
      ref: input.ref,
      reversesId: input.reversesId,
      actor: input.actor,
    });
    const balance = await this.#lockAccount(tx, input.playerId);
    const replay = await this.#replay(tx, input.idempotencyKey, hash, balance);
    if (replay) return replay;
    if (input.reversesId !== undefined) {
      await this.#checkReversal(tx, input.playerId, input.reversesId, input.type, entries);
    }
    return this.#write(tx, balance, { ...input, entries, hash });
  }

  async #spend(tx: Transaction, input: SpendInput): Promise<PostingResult> {
    const hash = requestHash({
      op: 'spend',
      playerId: input.playerId,
      amount: input.amount,
      ref: input.ref,
      actor: input.actor,
    });
    const balance = await this.#lockAccount(tx, input.playerId);
    const replay = await this.#replay(tx, input.idempotencyKey, hash, balance);
    if (replay) return replay;
    const entries = splitSpend(balance, input.amount);
    if (entries === null) throw insufficient();
    validatePosting({ ...input, type: 'spend', entries });
    return this.#write(tx, balance, { ...input, type: 'spend', entries, hash });
  }

  /** Creates the account if needed and locks it: postings for one player run one by one. */
  async #lockAccount(tx: Transaction, playerId: string): Promise<GemBalance> {
    await tx.insert(gemAccounts).values({ playerId }).onConflictDoNothing();
    const [row] = await tx
      .select({
        purchased: gemAccounts.purchased,
        earned: gemAccounts.earned,
        promo: gemAccounts.promo,
      })
      .from(gemAccounts)
      .where(eq(gemAccounts.playerId, playerId))
      .for('update');
    if (row === undefined) throw new Error('gem account vanished under lock');
    return row;
  }

  async #replay(
    tx: Transaction,
    key: string,
    hash: string,
    balance: GemBalance,
  ): Promise<PostingResult | null> {
    const posting = await this.#find(tx, key, hash);
    return posting === null ? null : { posting, balance, replayed: true };
  }

  /** The posting stored under `key`, if any; a different request under it is a conflict. */
  async #find(tx: Transaction, key: string, hash: string): Promise<GemPosting | null> {
    const [row] = await tx
      .select()
      .from(gemTransactions)
      .where(eq(gemTransactions.idempotencyKey, key));
    if (row === undefined) return null;
    if (row.requestHash !== hash) throw conflict();
    const entries = await tx
      .select({ bucket: gemLedgerEntries.bucket, amount: gemLedgerEntries.amount })
      .from(gemLedgerEntries)
      .where(eq(gemLedgerEntries.transactionId, row.id))
      .orderBy(asc(gemLedgerEntries.bucket));
    return toPosting(row, sortEntries(entries));
  }

  /**
   * A reversal names a posting of the same player, and never takes back more than it gave
   * per bucket across all reversals of it (no double refund).
   */
  async #checkReversal(
    tx: Transaction,
    playerId: string,
    reversesId: string,
    type: GemTransactionType,
    entries: readonly GemEntry[],
  ): Promise<void> {
    const [original] = await tx
      .select({ type: gemTransactions.type })
      .from(gemTransactions)
      .where(and(eq(gemTransactions.id, reversesId), eq(gemTransactions.playerId, playerId)));
    if (original === undefined) {
      throw new AppError('VALIDATION_FAILED', 'the reversed posting does not exist');
    }
    if (type === 'refund_reversal' && original.type !== 'purchase_credit') {
      throw new AppError('VALIDATION_FAILED', 'a refund reversal reverses a purchase credit');
    }
    const rows = await tx
      .select({
        bucket: gemLedgerEntries.bucket,
        given: sql<string>`coalesce(sum(${gemLedgerEntries.amount}) filter (where ${gemLedgerEntries.transactionId} = ${reversesId}), 0)`,
        reversed: sql<string>`coalesce(sum(${gemLedgerEntries.amount}) filter (where ${gemLedgerEntries.transactionId} <> ${reversesId}), 0)`,
      })
      .from(gemLedgerEntries)
      .innerJoin(gemTransactions, eq(gemTransactions.id, gemLedgerEntries.transactionId))
      .where(
        and(
          eq(gemLedgerEntries.playerId, playerId),
          sql`(${gemTransactions.id} = ${reversesId} or ${gemTransactions.reversesId} = ${reversesId})`,
        ),
      )
      .groupBy(gemLedgerEntries.bucket);
    for (const entry of entries) {
      const row = rows.find((r) => r.bucket === entry.bucket);
      const given = BigInt(row?.given ?? '0');
      const reversed = BigInt(row?.reversed ?? '0');
      // Credits are positive, reversals negative: what is left to take back is given + reversed.
      if (given <= 0n || -entry.amount > given + reversed) {
        throw new AppError('VALIDATION_FAILED', 'the reversal exceeds what the posting gave');
      }
    }
  }

  async #write(
    tx: Transaction,
    balance: GemBalance,
    input: {
      playerId: string;
      type: GemTransactionType;
      entries: readonly GemEntry[];
      idempotencyKey: string;
      hash: string;
      ref?: GemReference | undefined;
      reversesId?: string | undefined;
      actor: GemActor;
    },
  ): Promise<PostingResult> {
    const next = applyEntries(balance, input.entries);
    if (next.purchased < 0n || next.earned < 0n || next.promo < 0n) throw insufficient();
    const total = input.entries.reduce((sum, e) => sum + e.amount, 0n);
    const [row] = await tx
      .insert(gemTransactions)
      .values({
        playerId: input.playerId,
        type: input.type,
        total,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.hash,
        referenceType: input.ref?.type ?? null,
        referenceId: input.ref?.id ?? null,
        reversesId: input.reversesId ?? null,
        actorType: input.actor.type,
        actorId: input.actor.id ?? null,
      })
      .onConflictDoNothing({ target: gemTransactions.idempotencyKey })
      .returning();
    if (row === undefined) {
      // The key was taken meanwhile by another player's posting (ours are serialised by
      // the account lock): the same request is impossible, so this is a conflict.
      const posting = await this.#find(tx, input.idempotencyKey, input.hash);
      if (posting === null) throw new Error('gem idempotency key vanished');
      return { posting, balance, replayed: true };
    }
    await tx.insert(gemLedgerEntries).values(
      input.entries.map((e) => ({
        transactionId: row.id,
        playerId: input.playerId,
        bucket: e.bucket,
        amount: e.amount,
      })),
    );
    await tx
      .update(gemAccounts)
      .set({ ...next, updatedAt: sql`now()` })
      .where(eq(gemAccounts.playerId, input.playerId));
    return { posting: toPosting(row, sortEntries(input.entries)), balance: next, replayed: false };
  }
}

function toPosting(row: typeof gemTransactions.$inferSelect, entries: GemEntry[]): GemPosting {
  return {
    id: row.id,
    playerId: row.playerId,
    type: row.type,
    total: row.total,
    entries,
    idempotencyKey: row.idempotencyKey,
    ref:
      row.referenceType !== null && row.referenceId !== null
        ? { type: row.referenceType, id: row.referenceId }
        : null,
    reversesId: row.reversesId,
    actor:
      row.actorId === null ? { type: row.actorType } : { type: row.actorType, id: row.actorId },
    createdAt: row.createdAt,
  };
}
