import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { isConstraintViolation, PG_CHECK_VIOLATION, pgErrorOf } from '../../src/db/pg-error.ts';
import {
  gemAccounts,
  gemLedgerEntries,
  gemTransactions,
  players,
} from '../../src/db/schema/index.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { checkLedgerInvariant } from '../../src/modules/economy/ledger-invariant.ts';
import { LedgerService } from '../../src/modules/economy/ledger.service.ts';
import type { GemActor } from '../../src/modules/economy/ledger-rules.ts';

const { pool, db } = createDatabase(inject('databaseUrl'));
const ledger = new LedgerService(db);
const system: GemActor = { type: 'system' };

afterAll(async () => {
  await pool.end();
});

async function newPlayer(): Promise<string> {
  const [player] = await db
    .insert(players)
    .values({ publicHandle: `g-${randomBytes(6).toString('hex')}` })
    .returning({ id: players.id });
  if (!player) throw new Error('insert failed');
  return player.id;
}

const key = () => `test:${randomUUID()}`;

/** Gives a player gems in each bucket (system credits). */
async function fund(playerId: string, purchased: bigint, earned: bigint, promo: bigint) {
  if (purchased > 0n) {
    await ledger.post({
      playerId,
      type: 'purchase_credit',
      entries: [{ bucket: 'purchased', amount: purchased }],
      idempotencyKey: key(),
      ref: { type: 'purchase_order', id: randomUUID() },
      actor: system,
    });
  }
  const reward = [
    ...(earned > 0n ? [{ bucket: 'earned' as const, amount: earned }] : []),
    ...(promo > 0n ? [{ bucket: 'promo' as const, amount: promo }] : []),
  ];
  if (reward.length > 0) {
    await ledger.post({
      playerId,
      type: 'reward_credit',
      entries: reward,
      idempotencyKey: key(),
      actor: system,
    });
  }
}

const codeOf = (err: unknown) =>
  typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

describe('ledger.post / ledger.spend', () => {
  it('credits buckets and spends promo → earned → purchased (D-11)', async () => {
    const playerId = await newPlayer();
    expect(await ledger.balance(playerId)).toEqual({ purchased: 0n, earned: 0n, promo: 0n });
    await fund(playerId, 100n, 20n, 5n);

    const ref = { type: 'cosmetic', id: randomUUID() };
    const spent = await ledger.spend({
      playerId,
      amount: 30n,
      idempotencyKey: key(),
      ref,
      actor: { type: 'player', id: playerId },
    });
    expect(spent.replayed).toBe(false);
    expect(spent.balance).toEqual({ purchased: 95n, earned: 0n, promo: 0n });
    expect(spent.posting).toMatchObject({ type: 'spend', total: -30n, ref });
    expect(spent.posting.entries).toEqual([
      { bucket: 'purchased', amount: -5n },
      { bucket: 'earned', amount: -20n },
      { bucket: 'promo', amount: -5n },
    ]);
    expect(await ledger.balance(playerId)).toEqual(spent.balance);
  });

  it('refuses a spend the balance does not cover, writing nothing', async () => {
    const playerId = await newPlayer();
    await fund(playerId, 0n, 10n, 0n);
    const err = await rejection(
      ledger.spend({ playerId, amount: 11n, idempotencyKey: key(), actor: system }),
    );
    expect(codeOf(err)).toBe('INSUFFICIENT_GEMS');
    const rows = await db
      .select()
      .from(gemTransactions)
      .where(eq(gemTransactions.playerId, playerId));
    expect(rows.map((r) => r.type)).toEqual(['reward_credit']);
    expect(await ledger.balance(playerId)).toEqual({ purchased: 0n, earned: 10n, promo: 0n });
  });

  it('replays a key with the same request and refuses it with another', async () => {
    const playerId = await newPlayer();
    await fund(playerId, 0n, 0n, 50n);
    const k = key();
    const input = { playerId, amount: 10n, idempotencyKey: k, actor: system };
    const first = await ledger.spend(input);
    const again = await ledger.spend(input);
    expect(again.replayed).toBe(true);
    expect(again.posting).toEqual(first.posting);
    expect(again.balance).toEqual({ purchased: 0n, earned: 0n, promo: 40n });

    expect(codeOf(await rejection(ledger.spend({ ...input, amount: 11n })))).toBe(
      'IDEMPOTENCY_CONFLICT',
    );
    expect(
      codeOf(
        await rejection(
          ledger.post({
            playerId,
            type: 'promo_credit',
            entries: [{ bucket: 'promo', amount: 10n }],
            idempotencyKey: k,
            actor: system,
          }),
        ),
      ),
    ).toBe('IDEMPOTENCY_CONFLICT');
    // Another player cannot reuse the key either.
    const other = await newPlayer();
    await fund(other, 0n, 0n, 50n);
    expect(codeOf(await rejection(ledger.spend({ ...input, playerId: other })))).toBe(
      'IDEMPOTENCY_CONFLICT',
    );
  });

  it("is part of the caller's transaction when given one", async () => {
    const playerId = await newPlayer();
    await fund(playerId, 0n, 0n, 20n);
    const err = await rejection(
      db.transaction(async (tx) => {
        await ledger.spend({ playerId, amount: 20n, idempotencyKey: key(), actor: system }, tx);
        expect(await ledger.balance(playerId, tx)).toEqual({
          purchased: 0n,
          earned: 0n,
          promo: 0n,
        });
        throw new Error('grant failed');
      }),
    );
    expect((err as Error).message).toBe('grant failed');
    expect(await ledger.balance(playerId)).toEqual({ purchased: 0n, earned: 0n, promo: 20n });
  });

  it('reverses a purchase at most once, and only while the gems are unspent (D-11)', async () => {
    const playerId = await newPlayer();
    const purchase = await ledger.post({
      playerId,
      type: 'purchase_credit',
      entries: [{ bucket: 'purchased', amount: 100n }],
      idempotencyKey: key(),
      actor: system,
    });
    const reverse = (amount: bigint, reversesId = purchase.posting.id) =>
      ledger.post({
        playerId,
        type: 'refund_reversal',
        entries: [{ bucket: 'purchased', amount: -amount }],
        idempotencyKey: key(),
        reversesId,
        actor: { type: 'admin', id: 'finance-1' },
      });

    await reverse(60n);
    expect(codeOf(await rejection(reverse(41n)))).toBe('VALIDATION_FAILED');
    await ledger.spend({ playerId, amount: 30n, idempotencyKey: key(), actor: system });
    // 40 left to reverse, but only 10 purchased gems remain unspent.
    expect(codeOf(await rejection(reverse(40n)))).toBe('INSUFFICIENT_GEMS');
    await reverse(10n);
    expect(await ledger.balance(playerId)).toEqual({ purchased: 0n, earned: 0n, promo: 0n });

    // Only a purchase credit of the same player can be refunded.
    const reward = await ledger.post({
      playerId,
      type: 'reward_credit',
      entries: [{ bucket: 'earned', amount: 5n }],
      idempotencyKey: key(),
      actor: system,
    });
    expect(codeOf(await rejection(reverse(1n, reward.posting.id)))).toBe('VALIDATION_FAILED');
    expect(codeOf(await rejection(reverse(1n, randomUUID())))).toBe('VALIDATION_FAILED');
  });
});

/** 100 transactions on one account lock: slow when the whole suite shares one Postgres. */
const SLOW = { timeout: 120_000 };

describe('concurrency (Backend PRD §15 item 7)', () => {
  it('100 parallel spends with one idempotency key make one posting', SLOW, async () => {
    const playerId = await newPlayer();
    await fund(playerId, 1_000n, 0n, 0n);
    const k = key();
    const results = await Promise.all(
      Array.from({ length: 100 }, () =>
        ledger.spend({ playerId, amount: 7n, idempotencyKey: k, actor: system }),
      ),
    );
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.posting.id)).size).toBe(1);
    const spends = await db
      .select()
      .from(gemTransactions)
      .where(eq(gemTransactions.idempotencyKey, k));
    expect(spends).toHaveLength(1);
    expect(await ledger.balance(playerId)).toEqual({ purchased: 993n, earned: 0n, promo: 0n });
  });

  it(
    '100 parallel distinct spends beyond the balance never leave a bucket negative',
    SLOW,
    async () => {
      const playerId = await newPlayer();
      await fund(playerId, 100n, 100n, 100n);
      const settled = await Promise.allSettled(
        Array.from({ length: 100 }, () =>
          ledger.spend({ playerId, amount: 7n, idempotencyKey: key(), actor: system }),
        ),
      );
      const ok = settled.filter((s) => s.status === 'fulfilled');
      const refused = settled.filter((s) => s.status === 'rejected');
      expect(ok).toHaveLength(42); // floor(300 / 7)
      expect(refused.every((s) => codeOf(s.reason) === 'INSUFFICIENT_GEMS')).toBe(true);
      const balance = await ledger.balance(playerId);
      expect(balance.purchased + balance.earned + balance.promo).toBe(6n);
      expect(balance).toEqual({ purchased: 6n, earned: 0n, promo: 0n });
    },
  );

  it('parallel credits and spends add up', SLOW, async () => {
    const playerId = await newPlayer();
    await Promise.all([
      ...Array.from({ length: 50 }, () => fund(playerId, 0n, 2n, 0n)),
      ...Array.from({ length: 50 }, () =>
        ledger
          .spend({ playerId, amount: 1n, idempotencyKey: key(), actor: system })
          .catch((err: unknown) => {
            if (codeOf(err) !== 'INSUFFICIENT_GEMS') throw err;
          }),
      ),
    ]);
    const balance = await ledger.balance(playerId);
    const spends = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(gemTransactions)
      .where(sql`${gemTransactions.playerId} = ${playerId} and ${gemTransactions.type} = 'spend'`);
    expect(balance.earned).toBe(100n - BigInt(spends[0]?.n ?? 0));
  });
});

describe('database guarantees (L23)', () => {
  it('refuses UPDATE, DELETE and TRUNCATE on the ledger', async () => {
    const playerId = await newPlayer();
    await fund(playerId, 0n, 0n, 3n);
    const attempts = [
      db.update(gemTransactions).set({ total: 1n }).where(eq(gemTransactions.playerId, playerId)),
      db.delete(gemTransactions).where(eq(gemTransactions.playerId, playerId)),
      db
        .update(gemLedgerEntries)
        .set({ amount: 1n })
        .where(eq(gemLedgerEntries.playerId, playerId)),
      db.delete(gemLedgerEntries).where(eq(gemLedgerEntries.playerId, playerId)),
      db.delete(gemAccounts).where(eq(gemAccounts.playerId, playerId)),
      // Tables that reference gem_transactions must be named too; the triggers refuse it all.
      db.execute(
        sql`truncate refund_records, player_inventory, reward_claims, gem_ledger_entries, gem_transactions, gem_accounts`,
      ),
    ];
    for (const attempt of attempts) {
      const err = await rejection(attempt);
      expect(pgErrorOf(err)?.code).toBe('23001'); // restrict_violation
    }
    expect(await ledger.balance(playerId)).toEqual({ purchased: 0n, earned: 0n, promo: 3n });
  });

  it('refuses a negative bucket, a balance that differs from the entries, and an unbalanced posting', async () => {
    const playerId = await newPlayer();
    await fund(playerId, 0n, 5n, 0n);
    const negative = await rejection(
      db.update(gemAccounts).set({ earned: -1n }).where(eq(gemAccounts.playerId, playerId)),
    );
    expect(isConstraintViolation(negative, PG_CHECK_VIOLATION, 'gem_accounts_earned_check')).toBe(
      true,
    );

    const drift = await rejection(
      db.update(gemAccounts).set({ earned: 500n }).where(eq(gemAccounts.playerId, playerId)),
    );
    expect(pgErrorOf(drift)?.code).toBe(PG_CHECK_VIOLATION);

    const unbalanced = await rejection(
      db.transaction(async (tx) => {
        const [row] = await tx
          .insert(gemTransactions)
          .values({
            playerId,
            type: 'promo_credit',
            total: 10n,
            idempotencyKey: key(),
            requestHash: 'x',
            actorType: 'system',
          })
          .returning({ id: gemTransactions.id });
        await tx.insert(gemLedgerEntries).values({
          transactionId: row?.id ?? '',
          playerId,
          bucket: 'promo',
          amount: 9n,
        });
        await tx.update(gemAccounts).set({ promo: 9n }).where(eq(gemAccounts.playerId, playerId));
      }),
    );
    expect(pgErrorOf(unbalanced)?.code).toBe(PG_CHECK_VIOLATION);

    // An entry cannot point at another player's posting.
    const other = await newPlayer();
    const [theirs] = await db
      .select({ id: gemTransactions.id })
      .from(gemTransactions)
      .where(eq(gemTransactions.playerId, playerId));
    const foreign = await rejection(
      db.insert(gemLedgerEntries).values({
        transactionId: theirs?.id ?? '',
        playerId: other,
        bucket: 'promo',
        amount: 1n,
      }),
    );
    expect(pgErrorOf(foreign)?.code).toBe('23503');
    expect(await ledger.balance(playerId)).toEqual({ purchased: 0n, earned: 5n, promo: 0n });
  });
});

describe('invariant check', () => {
  it('finds no discrepancy, and reports one made behind the triggers', async () => {
    const playerId = await newPlayer();
    await fund(playerId, 0n, 4n, 0n);
    expect((await checkLedgerInvariant(db)).discrepancies).toEqual([]);

    // Triggers off for one transaction (superuser only): the job must notice the drift.
    const setEarned = (earned: bigint) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx.update(gemAccounts).set({ earned }).where(eq(gemAccounts.playerId, playerId));
      });
    await setEarned(7n);
    try {
      const check = await checkLedgerInvariant(db);
      expect(check.discrepancies).toContainEqual({
        kind: 'account',
        playerId,
        transactionId: null,
      });
    } finally {
      await setEarned(4n);
    }
    expect((await checkLedgerInvariant(db)).discrepancies).toEqual([]);
  });
});
