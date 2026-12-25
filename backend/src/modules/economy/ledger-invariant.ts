import { sql } from 'drizzle-orm';
import type { Database } from '../../infra/db.ts';

/**
 * Nightly ledger check (Backend PRD §4.4, §13 "ledger invariant failures (page)"): every
 * account equals the sum of its entries per bucket, and every posting's entries add up to
 * its total. The commit-time triggers of migration 0010 should make this always pass; the
 * job is there to notice if they were ever bypassed or dropped.
 */
export interface LedgerDiscrepancy {
  kind: 'account' | 'transaction';
  playerId: string;
  transactionId: string | null;
}

export interface LedgerCheck {
  accounts: number;
  transactions: number;
  discrepancies: LedgerDiscrepancy[];
}

/** At most this many discrepancies are returned (the count of the rest is not needed). */
export const DISCREPANCY_LIMIT = 100;

export async function checkLedgerInvariant(db: Database): Promise<LedgerCheck> {
  const counts = await db.execute<{ accounts: string; transactions: string }>(sql`
    select (select count(*) from gem_accounts) as accounts,
           (select count(*) from gem_transactions) as transactions`);
  const rows = await db.execute<{
    kind: 'account' | 'transaction';
    player_id: string;
    transaction_id: string | null;
  }>(sql`
    with sums as (
      select player_id,
             coalesce(sum(amount) filter (where bucket = 'purchased'), 0) as purchased,
             coalesce(sum(amount) filter (where bucket = 'earned'), 0) as earned,
             coalesce(sum(amount) filter (where bucket = 'promo'), 0) as promo
      from gem_ledger_entries group by player_id
    )
    (select 'account' as kind, coalesce(a.player_id, s.player_id) as player_id,
            null::uuid as transaction_id
     from gem_accounts a full join sums s on s.player_id = a.player_id
     where coalesce(a.purchased, 0) <> coalesce(s.purchased, 0)
        or coalesce(a.earned, 0) <> coalesce(s.earned, 0)
        or coalesce(a.promo, 0) <> coalesce(s.promo, 0)
        or a.purchased < 0 or a.earned < 0 or a.promo < 0)
    union all
    (select 'transaction', t.player_id, t.id
     from gem_transactions t left join gem_ledger_entries e on e.transaction_id = t.id
     group by t.id, t.player_id, t.total
     having coalesce(sum(e.amount), 0) <> t.total or count(e.id) = 0)
    limit ${DISCREPANCY_LIMIT}`);
  const [count] = counts.rows;
  return {
    accounts: Number(count?.accounts ?? 0),
    transactions: Number(count?.transactions ?? 0),
    discrepancies: rows.rows.map((r) => ({
      kind: r.kind,
      playerId: r.player_id,
      transactionId: r.transaction_id,
    })),
  };
}
