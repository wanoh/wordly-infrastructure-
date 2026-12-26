import {
  toDecimalString,
  type ApproveRefundInput,
  type RecordRefundExecutionInput,
  type RefundRecordView,
  type RefundRequestInput,
  type RefundStatus,
} from '@wordplay/schemas';
import { and, desc, eq } from 'drizzle-orm';
import { PG_UNIQUE_VIOLATION, isConstraintViolation } from '../../db/pg-error.ts';
import {
  auditLogs,
  gemTransactions,
  purchaseEvents,
  purchaseOrders,
  refundRecords,
} from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import type { LedgerService } from '../economy/ledger.service.ts';

/**
 * Who acts: an admin user id (the admin identity and role checks arrive with M9), or the
 * player asking for their own order (`POST /subscriptions/me/refund-request`).
 */
export type RefundActor = { adminId: string } | { playerId: string };

/** Stored in `requested_by` / audit: admins by id, players as `player:<id>`. */
const actorOf = (a: RefundActor) =>
  'adminId' in a
    ? { type: 'admin' as const, id: a.adminId, label: a.adminId }
    : { type: 'player' as const, id: a.playerId, label: `player:${a.playerId}` };

/** Approvals, executions and rejections are finance's (admin) only. */
export interface AdminActor {
  adminId: string;
}

type RefundRow = typeof refundRecords.$inferSelect;
type OrderRow = typeof purchaseOrders.$inferSelect;

/** Orders whose money reached the treasury: fulfilled, or held in review. */
const REFUNDABLE_ORDER_STATUSES = ['fulfilled', 'review'] as const;

/**
 * Refund flow, backend side (Backend PRD §10, D-11, L7):
 *
 * 1. `request` (support or finance, or the player for their own order): the order must have
 *    been paid (fulfilled, or in review). Pass orders can be requested, but approving one
 *    waits for a pass refund policy (D-11: what happens to the pass and its days).
 * 2. `approve` (finance, never the requester): posts a `refund_reversal` of the pack's gems
 *    from the purchased bucket. If they were spent the ledger refuses (`INSUFFICIENT_GEMS`)
 *    and finance decides: reject, or approve a smaller `gems` amount.
 * 3. Finance pays back from the treasury Safe (outside the backend) and `recordExecution`
 *    stores the tx hash; the order becomes `refunded`.
 *
 * Every step is one transaction with an audit record and an order event. Role checks belong
 * to the admin routes (M9-2); the service enforces the two-person rule on approval.
 */
export class RefundService {
  readonly #db: Database;
  readonly #ledger: LedgerService;
  readonly #now: () => Date;

  constructor(options: { db: Database; ledger: LedgerService; now?: () => Date }) {
    this.#db = options.db;
    this.#ledger = options.ledger;
    this.#now = options.now ?? (() => new Date());
  }

  async request(input: RefundRequestInput, actor: RefundActor): Promise<RefundRecordView> {
    try {
      return await this.#db.transaction(async (tx) => {
        const order = await this.#lockOrder(tx, input.orderId);
        const who = actorOf(actor);
        if (who.type === 'player' && order.playerId !== who.id) {
          throw new AppError('NOT_FOUND', 'Order not found');
        }
        if (!(REFUNDABLE_ORDER_STATUSES as readonly string[]).includes(order.status)) {
          throw new AppError('CONFLICT', 'Only paid orders can be refunded', {
            details: { status: order.status },
          });
        }
        const now = this.#now();
        const [row] = await tx
          .insert(refundRecords)
          .values({
            orderId: order.id,
            reason: input.reason,
            requestedBy: who.label,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        if (row === undefined) throw new Error('refund insert returned nothing');
        await this.#record(tx, row, order.id, 'refund.requested', actor, null, {
          reason: input.reason,
        });
        return this.#view(tx, row);
      });
    } catch (err) {
      if (isConstraintViolation(err, PG_UNIQUE_VIOLATION, 'refund_records_open_order_key')) {
        throw new AppError('CONFLICT', 'This order already has a refund in progress');
      }
      throw err;
    }
  }

  async approve(
    refundId: string,
    input: ApproveRefundInput,
    actor: AdminActor,
  ): Promise<RefundRecordView> {
    return this.#db.transaction(async (tx) => {
      const refund = await this.#lockRefund(tx, refundId, 'requested');
      if (refund.requestedBy === actor.adminId) {
        throw new AppError('FORBIDDEN', 'A refund is approved by someone other than who asked');
      }
      const order = await this.#lockOrder(tx, refund.orderId);
      if (order.kind !== 'gem_pack') {
        // Open (D-11): whether a pass ends, keeps its days or is pro-rated on refund.
        throw new AppError('CONFLICT', 'Pass refunds wait for a refund policy', {
          details: { reason: 'policy_pending' },
        });
      }
      const credit = await this.#creditOf(tx, order);
      const credited = credit?.total ?? 0n;
      const gems = input.gems === undefined ? credited : BigInt(input.gems);
      if (gems < 0n || gems > credited) {
        throw new AppError(
          'VALIDATION_FAILED',
          'gems must be between 0 and what the order credited',
          {
            details: { credited: credited.toString() },
          },
        );
      }
      let reversalId: string | null = null;
      if (gems > 0n && credit !== undefined) {
        // INSUFFICIENT_GEMS here (spent gems) rolls everything back: finance decides.
        const posted = await this.#ledger.post(
          {
            playerId: order.playerId,
            type: 'refund_reversal',
            entries: [{ bucket: 'purchased', amount: -gems }],
            idempotencyKey: `refund:${refund.id}`,
            ref: { type: 'refund', id: refund.id },
            reversesId: credit.id,
            actor: { type: 'admin', id: actor.adminId },
          },
          tx,
        );
        reversalId = posted.posting.id;
      }
      const now = this.#now();
      const [row] = await tx
        .update(refundRecords)
        .set({
          status: 'approved',
          gemsReversed: gems,
          reversalTransactionId: reversalId,
          approvedBy: actor.adminId,
          decisionNote: input.note ?? null,
          decidedAt: now,
          updatedAt: now,
        })
        .where(eq(refundRecords.id, refund.id))
        .returning();
      if (row === undefined) throw new Error('refund update returned nothing');
      await this.#record(tx, row, order.id, 'refund.approved', actor, refund, {
        gemsReversed: gems.toString(),
        credited: credited.toString(),
      });
      return this.#view(tx, row);
    });
  }

  async reject(refundId: string, note: string, actor: AdminActor): Promise<RefundRecordView> {
    return this.#db.transaction(async (tx) => {
      const refund = await this.#lockRefund(tx, refundId, 'requested');
      const now = this.#now();
      const [row] = await tx
        .update(refundRecords)
        .set({
          status: 'rejected',
          rejectedBy: actor.adminId,
          decisionNote: note,
          decidedAt: now,
          updatedAt: now,
        })
        .where(eq(refundRecords.id, refund.id))
        .returning();
      if (row === undefined) throw new Error('refund update returned nothing');
      await this.#record(tx, row, refund.orderId, 'refund.rejected', actor, refund, { note });
      return this.#view(tx, row);
    });
  }

  /** Finance paid back (or nothing was owed): the refund is done and the order `refunded`. */
  async recordExecution(
    refundId: string,
    input: RecordRefundExecutionInput,
    actor: AdminActor,
  ): Promise<RefundRecordView> {
    try {
      return await this.#db.transaction(async (tx) => {
        const refund = await this.#lockRefund(tx, refundId, 'approved');
        const order = await this.#lockOrder(tx, refund.orderId);
        const now = this.#now();
        const txHash = input.method === 'onchain' ? input.txHash.toLowerCase() : null;
        const [row] = await tx
          .update(refundRecords)
          .set({
            status: 'executed',
            method: input.method,
            refundTxHash: txHash,
            executedBy: actor.adminId,
            executedAt: now,
            updatedAt: now,
            ...(input.method === 'none' && {
              decisionNote: [refund.decisionNote, input.note].filter(Boolean).join(' / '),
            }),
          })
          .where(eq(refundRecords.id, refund.id))
          .returning();
        if (row === undefined) throw new Error('refund update returned nothing');
        await tx
          .update(purchaseOrders)
          .set({ status: 'refunded', updatedAt: now })
          .where(eq(purchaseOrders.id, order.id));
        await this.#record(tx, row, order.id, 'refund.executed', actor, refund, {
          method: input.method,
          refundTxHash: txHash,
          orderStatusBefore: order.status,
        });
        return this.#view(tx, row);
      });
    } catch (err) {
      if (isConstraintViolation(err, PG_UNIQUE_VIOLATION, 'refund_records_refund_tx_hash_unique')) {
        throw new AppError('TX_ALREADY_USED', 'That refund transaction is already recorded');
      }
      throw err;
    }
  }

  async get(refundId: string): Promise<RefundRecordView> {
    const [row] = await this.#db.select().from(refundRecords).where(eq(refundRecords.id, refundId));
    if (row === undefined) throw new AppError('NOT_FOUND', 'Refund not found');
    return this.#view(this.#db, row);
  }

  /** Finance's queue (newest first). */
  async list(status?: RefundStatus, limit = 50): Promise<RefundRecordView[]> {
    const rows = await this.#db
      .select()
      .from(refundRecords)
      .where(status === undefined ? undefined : eq(refundRecords.status, status))
      .orderBy(desc(refundRecords.createdAt))
      .limit(limit);
    return Promise.all(rows.map((r) => this.#view(this.#db, r)));
  }

  // ---------------------------------------------------------------------------------------

  async #lockOrder(tx: Transaction, orderId: string): Promise<OrderRow> {
    const [order] = await tx
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, orderId))
      .for('update');
    if (order === undefined) throw new AppError('NOT_FOUND', 'Order not found');
    return order;
  }

  async #lockRefund(tx: Transaction, refundId: string, expected: RefundStatus): Promise<RefundRow> {
    const [refund] = await tx
      .select()
      .from(refundRecords)
      .where(eq(refundRecords.id, refundId))
      .for('update');
    if (refund === undefined) throw new AppError('NOT_FOUND', 'Refund not found');
    if (refund.status !== expected) {
      throw new AppError('CONFLICT', `This refund is ${refund.status}, not ${expected}`, {
        details: { status: refund.status },
      });
    }
    return refund;
  }

  /** The order's gem credit (verifier key `order:<id>`), if it was fulfilled. */
  async #creditOf(
    db: Database | Transaction,
    order: Pick<OrderRow, 'id' | 'playerId'>,
  ): Promise<{ id: string; total: bigint } | undefined> {
    const [credit] = await db
      .select({ id: gemTransactions.id, total: gemTransactions.total })
      .from(gemTransactions)
      .where(
        and(
          eq(gemTransactions.playerId, order.playerId),
          eq(gemTransactions.idempotencyKey, `order:${order.id}`),
          eq(gemTransactions.type, 'purchase_credit'),
        ),
      );
    return credit;
  }

  async #record(
    tx: Transaction,
    row: RefundRow,
    orderId: string,
    action: string,
    actor: RefundActor,
    before: RefundRow | null,
    data: Record<string, unknown>,
  ): Promise<void> {
    const now = this.#now();
    await tx.insert(purchaseEvents).values({
      orderId,
      type: action,
      data: { refundId: row.id, ...data },
      createdAt: now,
    });
    const who = actorOf(actor);
    await tx.insert(auditLogs).values({
      actorType: who.type,
      actorId: who.id,
      action,
      targetType: 'refund',
      targetId: row.id,
      before: before === null ? null : { status: before.status },
      after: { status: row.status, orderId, ...data },
      createdAt: now,
    });
  }

  async #view(db: Database | Transaction, r: RefundRow): Promise<RefundRecordView> {
    const [order] = await db
      .select({ id: purchaseOrders.id, playerId: purchaseOrders.playerId })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, r.orderId));
    const credit = order === undefined ? undefined : await this.#creditOf(db, order);
    return {
      id: r.id,
      orderId: r.orderId,
      status: r.status,
      method: r.method,
      gemsReversed: toDecimalString(r.gemsReversed),
      gemsCredited: toDecimalString(credit?.total ?? 0n),
      refundTxHash: (r.refundTxHash?.toLowerCase() as `0x${string}` | undefined) ?? null,
      reason: r.reason,
      decisionNote: r.decisionNote,
      requestedBy: r.requestedBy,
      approvedBy: r.approvedBy,
      rejectedBy: r.rejectedBy,
      executedBy: r.executedBy,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      executedAt: r.executedAt?.toISOString() ?? null,
    };
  }
}
