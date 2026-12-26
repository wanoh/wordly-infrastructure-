import { and, eq, inArray, isNull, lt, lte, gte, ne, or, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import {
  paymentScanCursors,
  purchaseEvents,
  purchaseOrders,
  unmatchedPayments,
  usedPaymentTxs,
  wallets,
} from '../../db/schema/index.ts';
import type { PaymentChainReader, TransferLog } from '../../infra/chain.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import type { LedgerService } from '../economy/ledger.service.ts';
import {
  assessPayment,
  type MatchedTransfer,
  type PaymentAssessment,
} from './payment-assessment.ts';
import type { ApplyOutcome } from '../subscriptions/subscription.service.ts';
import type { PaymentTokens } from './payment-tokens.ts';

/** `subscriptions.applyPaidPeriod` (Backend PRD §10 fulfil step), inside our transaction. */
export interface SubscriptionFulfiller {
  applyPaidPeriod(
    tx: Transaction,
    order: typeof purchaseOrders.$inferSelect,
  ): Promise<ApplyOutcome>;
}

export interface PaymentVerifierOptions {
  db: Database;
  ledger: LedgerService;
  chain: PaymentChainReader;
  chainId: number;
  /** Accepted tokens (the reconciliation scan reads their logs once they are verified). */
  tokens: PaymentTokens;
  treasury: `0x${string}`;
  logger: Logger;
  /** Pass orders; without it they go to review. */
  subscriptions?: SubscriptionFulfiller;
  /** After a pass order's transaction commits (entitlement cache invalidation). */
  onSubscriptionChanged?: (playerId: string) => Promise<void>;
  rules: {
    confirmations: number;
    receiptTimeoutSeconds: number;
    lateGraceSeconds: number;
    reconcileMaxBlocks: number;
    reconcileLookbackBlocks: number;
    matchWindowSeconds: number;
  };
  now?: () => Date;
}

/**
 * `pending`: try again later (no receipt yet, or not enough confirmations).
 * `skipped`: nothing to do (already decided, or no hash).
 */
export type VerifyOutcome = 'fulfilled' | 'failed' | 'review' | 'pending' | 'skipped';

type OrderRow = typeof purchaseOrders.$inferSelect;

/** Orders the verifier may still move. `expired` takes a late hash (it goes to review). */
const OPEN_FOR_VERIFY = ['submitted', 'confirming'] as const;

/** Tolerance between our clock and block timestamps when matching by time. */
const CLOCK_SKEW_MS = 60_000;

const lower = (value: string) => value.toLowerCase() as `0x${string}`;

/**
 * Payment verification and reconciliation (Backend PRD §10).
 *
 * - Chain reads happen before the order's transaction opens; the transaction re-reads the
 *   order under `FOR UPDATE` and applies the decision only if it is still open.
 * - Fulfilment, the `used_payment_txs` claim, the wallet upgrade and the gem credit commit
 *   together; the credit's key `order:<id>` makes a replay a no-op.
 * - Never partial credit; money that reached the treasury is never dropped (review).
 */
export class PaymentVerifier {
  readonly #db: Database;
  readonly #o: PaymentVerifierOptions;
  readonly #now: () => Date;

  constructor(options: PaymentVerifierOptions) {
    this.#db = options.db;
    this.#o = options;
    this.#now = options.now ?? (() => new Date());
  }

  async verify(orderId: string): Promise<VerifyOutcome> {
    const [order] = await this.#db
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, orderId));
    if (order === undefined || !this.#open(order) || order.txHash === null) return 'skipped';
    const hash = lower(order.txHash);

    const receipt = await this.#o.chain.receipt(hash);
    const head = receipt === null ? 0n : await this.#o.chain.blockNumber();
    const blockTime = receipt === null ? null : await this.#o.chain.blockTime(receipt.blockNumber);
    const assessment = assessPayment(
      {
        token: lower(order.tokenAddress ?? '0x'),
        payer: lower(order.payerAddress ?? '0x'),
        treasury: lower(order.treasuryAddress ?? '0x'),
        amountUnits: order.amountUnits ?? 0n,
        expiresAt: order.expiresAt,
      },
      receipt,
      { head, blockTime },
      {
        confirmations: this.#o.rules.confirmations,
        lateGraceMs: this.#o.rules.lateGraceSeconds * 1000,
      },
    );

    const outcome = await this.#db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(purchaseOrders)
        .where(eq(purchaseOrders.id, orderId))
        .for('update');
      if (current === undefined || !this.#open(current) || current.txHash !== order.txHash) {
        return 'skipped';
      }
      return this.#apply(tx, current, hash, assessment, blockTime);
    });
    if (outcome === 'fulfilled' && order.kind === 'subscription') {
      await this.#o.onSubscriptionChanged?.(order.playerId).catch((err: unknown) => {
        this.#o.logger.warn({ err, orderId }, 'entitlements cache not invalidated');
      });
    }
    return outcome;
  }

  #open(order: OrderRow): boolean {
    return order.rail === 'erc20' && (OPEN_FOR_VERIFY as readonly string[]).includes(order.status);
  }

  async #apply(
    tx: Transaction,
    order: OrderRow,
    hash: `0x${string}`,
    a: PaymentAssessment,
    blockTime: Date | null,
  ): Promise<VerifyOutcome> {
    const now = this.#now();
    switch (a.kind) {
      case 'not_found': {
        const since = order.submittedAt ?? order.updatedAt;
        if (now.getTime() - since.getTime() < this.#o.rules.receiptTimeoutSeconds * 1000) {
          return 'pending';
        }
        await this.#setStatus(tx, order, 'review', { reason: 'receipt_not_found' });
        return 'review';
      }
      case 'confirming': {
        if (order.status !== 'confirming') {
          await this.#setStatus(tx, order, 'confirming', { confirmations: a.confirmations });
        }
        return 'pending';
      }
      case 'failed': {
        await this.#setStatus(tx, order, 'failed', { reason: a.reason });
        return 'failed';
      }
      case 'review': {
        const claimed =
          a.transfer === undefined ? true : await this.#claim(tx, order, hash, a.transfer);
        await this.#setStatus(tx, order, 'review', {
          reason: claimed ? a.reason : 'tx_already_used',
          ...(a.transfer && {
            logIndex: a.transfer.logIndex,
            valueUnits: a.transfer.value.toString(),
          }),
        });
        return 'review';
      }
      case 'paid': {
        if (!(await this.#claim(tx, order, hash, a.transfer))) {
          await this.#setStatus(tx, order, 'review', { reason: 'tx_already_used' });
          return 'review';
        }
        return this.#fulfil(tx, order, hash, a.transfer, a.surplus, blockTime ?? now);
      }
    }
  }

  /** Records that this transfer pays this order; false if another order already has it. */
  async #claim(
    tx: Transaction,
    order: OrderRow,
    hash: `0x${string}`,
    transfer: MatchedTransfer,
  ): Promise<boolean> {
    const chainId = order.chainId ?? this.#o.chainId;
    await tx
      .insert(usedPaymentTxs)
      .values({ chainId, txHash: hash, logIndex: transfer.logIndex, orderId: order.id })
      .onConflictDoNothing();
    const [row] = await tx
      .select({ orderId: usedPaymentTxs.orderId })
      .from(usedPaymentTxs)
      .where(
        and(
          eq(usedPaymentTxs.chainId, chainId),
          eq(usedPaymentTxs.txHash, hash),
          eq(usedPaymentTxs.logIndex, transfer.logIndex),
        ),
      );
    if (row?.orderId !== order.id) return false;
    // Support's queue no longer needs this transfer once an order owns it.
    await tx
      .update(unmatchedPayments)
      .set({ status: 'resolved', resolvedAt: this.#now() })
      .where(
        and(
          eq(unmatchedPayments.chainId, chainId),
          eq(unmatchedPayments.txHash, hash),
          eq(unmatchedPayments.logIndex, transfer.logIndex),
          eq(unmatchedPayments.status, 'open'),
        ),
      );
    return true;
  }

  async #fulfil(
    tx: Transaction,
    order: OrderRow,
    hash: `0x${string}`,
    transfer: MatchedTransfer,
    surplus: bigint,
    paidAt: Date,
  ): Promise<VerifyOutcome> {
    const now = this.#now();
    const isPack = order.kind === 'gem_pack' && order.gems !== null;
    if (!isPack && (order.kind !== 'subscription' || this.#o.subscriptions === undefined)) {
      await this.#setStatus(tx, order, 'review', { reason: 'unsupported_kind' });
      return 'review';
    }
    // A transfer from the wallet proves control of it (Backend PRD §10).
    if (order.payerAddress !== null) {
      await tx
        .update(wallets)
        .set({ verification: 'onchain_verified', verifiedAt: now, verifiedRef: hash })
        .where(
          and(
            eq(wallets.playerId, order.playerId),
            eq(wallets.chainId, order.chainId ?? this.#o.chainId),
            eq(wallets.address, order.payerAddress),
            isNull(wallets.unlinkedAt),
            ne(wallets.verification, 'onchain_verified'),
          ),
        );
    }
    let fulfilment: Record<string, unknown>;
    if (isPack && order.gems !== null) {
      await this.#o.ledger.post(
        {
          playerId: order.playerId,
          type: 'purchase_credit',
          entries: [{ bucket: 'purchased', amount: order.gems }],
          idempotencyKey: `order:${order.id}`,
          ref: { type: 'purchase_order', id: order.id },
          actor: { type: 'system' },
        },
        tx,
      );
      fulfilment = { gems: order.gems.toString() };
    } else {
      // Money in, pass not applicable (queue full, version gone): a person decides.
      const applied = await this.#o.subscriptions?.applyPaidPeriod(tx, order);
      if (applied?.applied !== true) {
        await this.#setStatus(tx, order, 'review', {
          reason: applied?.reason ?? 'unsupported_kind',
          logIndex: transfer.logIndex,
          valueUnits: transfer.value.toString(),
        });
        return 'review';
      }
      fulfilment = { effect: applied.effect, subscriptionId: applied.subscriptionId };
    }
    await tx
      .update(purchaseOrders)
      .set({ status: 'fulfilled', paidAt, fulfilledAt: now, updatedAt: now })
      .where(eq(purchaseOrders.id, order.id));
    const events: (typeof purchaseEvents.$inferInsert)[] = [
      {
        orderId: order.id,
        type: 'fulfilled',
        data: {
          logIndex: transfer.logIndex,
          valueUnits: transfer.value.toString(),
          ...fulfilment,
        },
        createdAt: now,
      },
    ];
    if (surplus > 0n) {
      // Overpayment: fulfilled as ordered; support decides about the surplus.
      events.push({
        orderId: order.id,
        type: 'overpaid',
        data: { surplusUnits: surplus.toString() },
        createdAt: now,
      });
      this.#o.logger.warn({ orderId: order.id }, 'payment overpaid; surplus recorded for support');
    }
    await tx.insert(purchaseEvents).values(events);
    return 'fulfilled';
  }

  async #setStatus(
    tx: Transaction,
    order: OrderRow,
    status: OrderRow['status'],
    data: Record<string, unknown>,
  ): Promise<void> {
    const now = this.#now();
    await tx
      .update(purchaseOrders)
      .set({ status, updatedAt: now })
      .where(eq(purchaseOrders.id, order.id));
    await tx
      .insert(purchaseEvents)
      .values({ orderId: order.id, type: status, data, createdAt: now });
    if (status === 'review') {
      // Support's queue (Backend PRD §13); ids only, no amounts or addresses.
      this.#o.logger.warn({ orderId: order.id, reason: data['reason'] }, 'payment needs review');
    }
  }

  // ---------------------------------------------------------------------------------------
  // Reconciliation (every PAYMENT_RECONCILE_SECONDS).

  /**
   * 1. `created` orders past expiry → `expired`.
   * 2. Re-verifies open orders whose job may have been lost.
   * 3. Scans `Transfer(to = treasury)` since the cursor and attaches a transfer to the one
   *    order it fits; no fit or several → `unmatched_payments` for support.
   */
  async reconcile(): Promise<{
    expired: number;
    reverified: number;
    scanned: number;
    matched: number;
    unmatched: number;
  }> {
    const expired = await this.expireUnpaid();
    const reverified = await this.#reverifyStale();
    const scan = await this.#scan();
    return { expired, reverified, ...scan };
  }

  async expireUnpaid(): Promise<number> {
    const now = this.#now();
    return this.#db.transaction(async (tx) => {
      const rows = await tx
        .update(purchaseOrders)
        .set({ status: 'expired', updatedAt: now })
        .where(and(eq(purchaseOrders.status, 'created'), lt(purchaseOrders.expiresAt, now)))
        .returning({ id: purchaseOrders.id });
      if (rows.length > 0) {
        await tx
          .insert(purchaseEvents)
          .values(rows.map((r) => ({ orderId: r.id, type: 'expired', data: {}, createdAt: now })));
      }
      return rows.length;
    });
  }

  async #reverifyStale(): Promise<number> {
    const before = new Date(this.#now().getTime() - 60_000);
    const stale = await this.#db
      .select({ id: purchaseOrders.id })
      .from(purchaseOrders)
      .where(
        and(
          inArray(purchaseOrders.status, OPEN_FOR_VERIFY),
          eq(purchaseOrders.chainId, this.#o.chainId),
          lt(purchaseOrders.updatedAt, before),
        ),
      )
      .limit(50);
    let done = 0;
    for (const { id } of stale) {
      try {
        await this.verify(id);
        done += 1;
      } catch (err) {
        this.#o.logger.warn({ err, orderId: id }, 'payment re-verification failed; will retry');
      }
    }
    return done;
  }

  async #scan(): Promise<{ scanned: number; matched: number; unmatched: number }> {
    const none = { scanned: 0, matched: 0, unmatched: 0 };
    const tokens = await this.#o.tokens.usable();
    if (tokens === null) return none;
    const head = await this.#o.chain.blockNumber();
    // Only blocks with enough confirmations, so a reorg cannot change what was matched.
    const safe = head - BigInt(this.#o.rules.confirmations - 1);
    const [cursor] = await this.#db
      .select()
      .from(paymentScanCursors)
      .where(eq(paymentScanCursors.chainId, this.#o.chainId));
    const lookback = BigInt(this.#o.rules.reconcileLookbackBlocks);
    const from =
      cursor === undefined ? (safe > lookback ? safe - lookback : 0n) : cursor.lastBlock + 1n;
    if (from > safe) return none;
    const maxTo = from + BigInt(this.#o.rules.reconcileMaxBlocks) - 1n;
    const to = maxTo < safe ? maxTo : safe;

    const logs: { token: `0x${string}`; log: TransferLog }[] = [];
    for (const token of tokens) {
      const found = await this.#o.chain.transfersTo({
        token: token.address,
        to: this.#o.treasury,
        fromBlock: from,
        toBlock: to,
      });
      for (const log of found) logs.push({ token: token.address, log });
    }

    let matched = 0;
    let unmatched = 0;
    const times = new Map<bigint, Date>();
    for (const { token, log } of logs) {
      const outcome = await this.#reconcileTransfer(token, log, times);
      if (outcome === 'matched') matched += 1;
      if (outcome === 'unmatched') unmatched += 1;
    }
    // Every log of the range was handled (each step is idempotent), so move on.
    await this.#db
      .insert(paymentScanCursors)
      .values({ chainId: this.#o.chainId, lastBlock: to, updatedAt: this.#now() })
      .onConflictDoUpdate({
        target: paymentScanCursors.chainId,
        set: { lastBlock: to, updatedAt: this.#now() },
      });
    return { scanned: logs.length, matched, unmatched };
  }

  async #reconcileTransfer(
    token: `0x${string}`,
    log: TransferLog,
    times: Map<bigint, Date>,
  ): Promise<'known' | 'matched' | 'unmatched'> {
    const hash = lower(log.txHash);
    const [used] = await this.#db
      .select({ orderId: usedPaymentTxs.orderId })
      .from(usedPaymentTxs)
      .where(
        and(
          eq(usedPaymentTxs.chainId, this.#o.chainId),
          eq(usedPaymentTxs.txHash, hash),
          eq(usedPaymentTxs.logIndex, log.logIndex),
        ),
      );
    if (used !== undefined) return 'known';
    const [submitted] = await this.#db
      .select({ id: purchaseOrders.id })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.txHash, hash));
    if (submitted !== undefined) return 'known';

    let blockTime = times.get(log.blockNumber);
    if (blockTime === undefined) {
      blockTime = await this.#o.chain.blockTime(log.blockNumber);
      times.set(log.blockNumber, blockTime);
    }
    const windowMs = this.#o.rules.matchWindowSeconds * 1000;
    // created_at ≤ block time ≤ expires_at + window (Backend PRD §10).
    const candidates = await this.#db
      .select({ id: purchaseOrders.id })
      .from(purchaseOrders)
      .where(
        and(
          inArray(purchaseOrders.status, ['created', 'expired']),
          isNull(purchaseOrders.txHash),
          eq(purchaseOrders.chainId, this.#o.chainId),
          eq(purchaseOrders.tokenAddress, token),
          eq(purchaseOrders.payerAddress, lower(log.from)),
          eq(purchaseOrders.treasuryAddress, lower(this.#o.treasury)),
          sql`${purchaseOrders.amountUnits} = ${log.value.toString()}::numeric`,
          // Block times have 1 s granularity and clocks drift: allow a minute of skew.
          lte(purchaseOrders.createdAt, new Date(blockTime.getTime() + CLOCK_SKEW_MS)),
          gte(purchaseOrders.expiresAt, new Date(blockTime.getTime() - windowMs)),
        ),
      );

    if (candidates.length === 1 && candidates[0] !== undefined) {
      const orderId = candidates[0].id;
      const attached = await this.#db.transaction(async (tx) => {
        const now = this.#now();
        const rows = await tx
          .update(purchaseOrders)
          .set({ txHash: hash, status: 'submitted', submittedAt: now, updatedAt: now })
          .where(
            and(
              eq(purchaseOrders.id, orderId),
              isNull(purchaseOrders.txHash),
              or(eq(purchaseOrders.status, 'created'), eq(purchaseOrders.status, 'expired')),
            ),
          )
          .returning({ id: purchaseOrders.id });
        if (rows.length === 0) return false;
        await tx.insert(purchaseEvents).values({
          orderId,
          type: 'submitted',
          data: { txHash: hash, by: 'reconciliation' },
          createdAt: now,
        });
        return true;
      });
      // Not attached: a submit took the order meanwhile; that hash decides it.
      if (!attached) return 'known';
      await this.verify(orderId).catch((err: unknown) => {
        this.#o.logger.warn({ err, orderId }, 'matched payment not verified yet; will retry');
      });
      return 'matched';
    }

    await this.#db
      .insert(unmatchedPayments)
      .values({
        chainId: this.#o.chainId,
        txHash: hash,
        logIndex: log.logIndex,
        tokenAddress: lower(token),
        fromAddress: lower(log.from),
        valueUnits: log.value,
        blockNumber: log.blockNumber,
        blockTime,
        reason: candidates.length === 0 ? 'no_order' : 'ambiguous',
        candidateOrderIds: candidates.map((c) => c.id),
      })
      .onConflictDoNothing();
    this.#o.logger.warn(
      { reason: candidates.length === 0 ? 'no_order' : 'ambiguous', candidates: candidates.length },
      'treasury transfer needs review',
    );
    return 'unmatched';
  }
}
