import { createHash } from 'node:crypto';
import {
  GEM_BUCKETS,
  GEM_SPEND_ORDER,
  type GemActorType,
  type GemBucket,
  type GemTransactionType,
} from '@wordplay/schemas';
import { AppError } from '../../http/errors.ts';

/** Pure rules of the gem ledger (Backend PRD §4.4 / §9); `ledger.service.ts` applies them. */

export type GemBalance = Record<GemBucket, bigint>;

export interface GemEntry {
  bucket: GemBucket;
  amount: bigint;
}

export interface GemActor {
  type: GemActorType;
  /** Admin or player id; absent for the system. */
  id?: string;
}

export interface GemReference {
  type: string;
  id: string;
}

export const ZERO_BALANCE: GemBalance = { purchased: 0n, earned: 0n, promo: 0n };

/**
 * Largest amount one entry may move. Far above any real price or reward, far below the
 * int64 range, so sums of many entries cannot overflow.
 */
export const MAX_GEM_ENTRY = 1_000_000_000_000n;

export const totalOf = (balance: GemBalance): bigint =>
  balance.purchased + balance.earned + balance.promo;

/** Buckets each type may touch, and the sign its entries must have. */
const RULES: Record<GemTransactionType, { buckets: readonly GemBucket[]; sign: 1 | -1 | 0 }> = {
  purchase_credit: { buckets: ['purchased'], sign: 1 },
  reward_credit: { buckets: ['earned', 'promo'], sign: 1 },
  promo_credit: { buckets: ['promo'], sign: 1 },
  spend: { buckets: GEM_BUCKETS, sign: -1 },
  // D-11: a refund takes back purchased gems only; if they were spent, finance decides.
  refund_reversal: { buckets: ['purchased'], sign: -1 },
  // Either way, per entry (sign 0 = any non-zero).
  admin_adjustment: { buckets: GEM_BUCKETS, sign: 0 },
};

const invalid = (message: string) => new AppError('VALIDATION_FAILED', message);

/** Refuses a posting the ledger must never hold (before anything is written). */
export function validatePosting(input: {
  type: GemTransactionType;
  entries: readonly GemEntry[];
  actor: GemActor;
  idempotencyKey: string;
  reversesId?: string | undefined;
}): void {
  const rule = RULES[input.type];
  if (input.entries.length === 0) throw invalid('a gem posting needs at least one entry');
  const seen = new Set<GemBucket>();
  for (const entry of input.entries) {
    if (!rule.buckets.includes(entry.bucket)) {
      throw invalid(`${input.type} cannot touch the ${entry.bucket} bucket`);
    }
    if (seen.has(entry.bucket)) throw invalid(`bucket ${entry.bucket} appears twice`);
    seen.add(entry.bucket);
    if (entry.amount === 0n) throw invalid('a gem entry cannot be zero');
    if (entry.amount > MAX_GEM_ENTRY || entry.amount < -MAX_GEM_ENTRY) {
      throw invalid('a gem entry is out of range');
    }
    if (rule.sign !== 0 && (entry.amount > 0n ? 1 : -1) !== rule.sign) {
      throw invalid(`${input.type} entries must be ${rule.sign > 0 ? 'positive' : 'negative'}`);
    }
  }
  if (input.type === 'admin_adjustment' && input.actor.type !== 'admin') {
    throw invalid('only an admin can adjust gems');
  }
  if ((input.actor.type === 'system') !== (input.actor.id === undefined)) {
    throw invalid('admins and players are named; the system is not');
  }
  if (input.type === 'refund_reversal' && input.reversesId === undefined) {
    throw invalid('a refund reversal names the posting it reverses');
  }
  if (input.idempotencyKey.length === 0 || input.idempotencyKey.length > 200) {
    throw invalid('an idempotency key is 1 to 200 characters');
  }
}

/**
 * Splits a spend across buckets in the D-11 order (promo → earned → purchased), as negative
 * entries; null when the balance does not cover it.
 */
export function splitSpend(balance: GemBalance, amount: bigint): GemEntry[] | null {
  if (amount <= 0n) throw invalid('a spend is a positive amount');
  if (amount > MAX_GEM_ENTRY) throw invalid('a gem entry is out of range');
  if (totalOf(balance) < amount) return null;
  const entries: GemEntry[] = [];
  let left = amount;
  for (const bucket of GEM_SPEND_ORDER) {
    if (left === 0n) break;
    const take = balance[bucket] < left ? balance[bucket] : left;
    if (take > 0n) {
      entries.push({ bucket, amount: -take });
      left -= take;
    }
  }
  return entries;
}

/** Adds entries to a balance (no checks: the database refuses a negative bucket). */
export function applyEntries(balance: GemBalance, entries: readonly GemEntry[]): GemBalance {
  const next = { ...balance };
  for (const e of entries) next[e.bucket] += e.amount;
  return next;
}

/**
 * Fingerprint of a request, stored with its idempotency key: replaying the key with a
 * different request is `IDEMPOTENCY_CONFLICT`. Keys sorted, bigints as decimal strings.
 */
export function requestHash(request: Record<string, unknown>): string {
  const canonical = (value: unknown): unknown => {
    if (typeof value === 'bigint') return value.toString();
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, canonical(v)]),
      );
    }
    return value;
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical(request)))
    .digest('hex');
}
