import { randomBytes, randomUUID } from 'node:crypto';
import { RefundRecordView } from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import { afterAll, describe, expect, inject, it } from 'vitest';
import {
  auditLogs,
  gemTransactions,
  players,
  purchaseEvents,
  purchaseOrders,
  refundRecords,
} from '../../src/db/schema/index.ts';
import { AppError } from '../../src/http/errors.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { LedgerService } from '../../src/modules/economy/ledger.service.ts';
import { RefundService } from '../../src/modules/payments/refund.service.ts';

const { pool, db } = createDatabase(inject('databaseUrl'));
const ledger = new LedgerService(db);
const refunds = new RefundService({ db, ledger });
afterAll(() => pool.end());

const SUPPORT = { adminId: 'admin-support-1' };
const FINANCE = { adminId: 'admin-finance-1' };
const hex = (bytes: number): `0x${string}` => `0x${randomBytes(bytes).toString('hex')}`;

/** A player with a paid gem pack: `fulfilled` (credited) or `review` (money in, no gems). */
async function paidOrder(status: 'fulfilled' | 'review' | 'created' = 'fulfilled', gems = 550n) {
  const [player] = await db
    .insert(players)
    .values({ publicHandle: `refund_${randomBytes(4).toString('hex')}` })
    .returning({ id: players.id });
  const playerId = player?.id ?? '';
  const [order] = await db
    .insert(purchaseOrders)
    .values({
      playerId,
      kind: 'gem_pack',
      productRef: randomUUID(),
      priceMinor: 499,
      gems,
      channel: 'minipay',
      rail: 'erc20',
      chainId: 11142220,
      tokenAddress: hex(20),
      tokenSymbol: 'USDC',
      tokenDecimals: 6,
      amountUnits: 4_990_000n,
      treasuryAddress: hex(20),
      payerAddress: hex(20),
      status,
      txHash: status === 'created' ? null : hex(32),
      idempotencyKey: randomUUID(),
      expiresAt: new Date(Date.now() + 900_000),
    })
    .returning({ id: purchaseOrders.id });
  const orderId = order?.id ?? '';
  if (status === 'fulfilled') {
    await ledger.post({
      playerId,
      type: 'purchase_credit',
      entries: [{ bucket: 'purchased', amount: gems }],
      idempotencyKey: `order:${orderId}`,
      ref: { type: 'purchase_order', id: orderId },
      actor: { type: 'system' },
    });
  }
  return { playerId, orderId };
}

const codeOf = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AppError);
  return (err as AppError).code;
};

describe('refund flow', () => {
  it('request → approve (gems reversed) → execute on-chain (order refunded), all audited', async () => {
    const { playerId, orderId } = await paidOrder();
    const requested = RefundRecordView.parse(
      await refunds.request({ orderId, reason: 'Bought by mistake' }, SUPPORT),
    );
    expect(requested).toMatchObject({
      status: 'requested',
      gemsCredited: '550',
      gemsReversed: '0',
      requestedBy: SUPPORT.adminId,
    });

    const approved = await refunds.approve(requested.id, { note: 'unspent' }, FINANCE);
    expect(approved).toMatchObject({
      status: 'approved',
      gemsReversed: '550',
      approvedBy: FINANCE.adminId,
    });
    expect(await ledger.balance(playerId)).toEqual({ purchased: 0n, earned: 0n, promo: 0n });
    const [reversal] = await db
      .select()
      .from(gemTransactions)
      .where(
        and(eq(gemTransactions.playerId, playerId), eq(gemTransactions.type, 'refund_reversal')),
      );
    expect(reversal).toMatchObject({
      total: -550n,
      idempotencyKey: `refund:${requested.id}`,
      actorType: 'admin',
      actorId: FINANCE.adminId,
    });

    const refundTx = hex(32);
    const executed = await refunds.recordExecution(
      requested.id,
      { method: 'onchain', txHash: refundTx },
      FINANCE,
    );
    expect(executed).toMatchObject({
      status: 'executed',
      method: 'onchain',
      refundTxHash: refundTx,
    });
    const [order] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, orderId));
    expect(order?.status).toBe('refunded');

    const events = await db
      .select({ type: purchaseEvents.type })
      .from(purchaseEvents)
      .where(eq(purchaseEvents.orderId, orderId));
    expect(events.map((e) => e.type)).toEqual([
      'refund.requested',
      'refund.approved',
      'refund.executed',
    ]);
    const audit = await db
      .select({ action: auditLogs.action, actorId: auditLogs.actorId })
      .from(auditLogs)
      .where(eq(auditLogs.targetId, requested.id));
    expect(audit).toEqual([
      { action: 'refund.requested', actorId: SUPPORT.adminId },
      { action: 'refund.approved', actorId: FINANCE.adminId },
      { action: 'refund.executed', actorId: FINANCE.adminId },
    ]);

    // Done: nothing moves twice.
    expect(await codeOf(refunds.approve(requested.id, {}, FINANCE))).toBe('CONFLICT');
    expect(
      await codeOf(
        refunds.recordExecution(requested.id, { method: 'onchain', txHash: hex(32) }, FINANCE),
      ),
    ).toBe('CONFLICT');
  });

  it('the requester cannot approve their own refund', async () => {
    const { orderId } = await paidOrder();
    const r = await refunds.request({ orderId, reason: 'Duplicate purchase' }, SUPPORT);
    expect(await codeOf(refunds.approve(r.id, {}, SUPPORT))).toBe('FORBIDDEN');
  });

  it('spent gems: approval is refused until finance reverses what is left, or rejects', async () => {
    const { playerId, orderId } = await paidOrder();
    await ledger.spend({
      playerId,
      amount: 200n,
      idempotencyKey: randomUUID(),
      actor: { type: 'player', id: playerId },
    });
    const r = await refunds.request({ orderId, reason: 'Wants money back' }, SUPPORT);
    expect(await codeOf(refunds.approve(r.id, {}, FINANCE))).toBe('INSUFFICIENT_GEMS');
    // Nothing was written by the refused approval.
    expect((await refunds.get(r.id)).status).toBe('requested');
    expect((await ledger.balance(playerId)).purchased).toBe(350n);

    expect(await codeOf(refunds.approve(r.id, { gems: '551' }, FINANCE))).toBe('VALIDATION_FAILED');
    const partial = await refunds.approve(
      r.id,
      { gems: '350', note: 'partial: 200 spent' },
      FINANCE,
    );
    expect(partial).toMatchObject({ status: 'approved', gemsReversed: '350', gemsCredited: '550' });
    expect((await ledger.balance(playerId)).purchased).toBe(0n);
  });

  it('rejecting closes the request, and a new one may follow', async () => {
    const { playerId, orderId } = await paidOrder();
    const r = await refunds.request({ orderId, reason: 'First try' }, SUPPORT);
    expect(await codeOf(refunds.request({ orderId, reason: 'Again' }, SUPPORT))).toBe('CONFLICT');
    const rejected = await refunds.reject(r.id, 'Outside policy', FINANCE);
    expect(rejected).toMatchObject({ status: 'rejected', rejectedBy: FINANCE.adminId });
    expect((await ledger.balance(playerId)).purchased).toBe(550n);
    expect(await codeOf(refunds.approve(r.id, {}, FINANCE))).toBe('CONFLICT');
    const again = await refunds.request({ orderId, reason: 'New evidence' }, SUPPORT);
    expect(again.status).toBe('requested');
  });

  it('an order held in review (money in, no gems) refunds without a reversal', async () => {
    const { orderId } = await paidOrder('review');
    const r = await refunds.request({ orderId, reason: 'Underpaid, send it back' }, SUPPORT);
    expect(r.gemsCredited).toBe('0');
    const approved = await refunds.approve(r.id, {}, FINANCE);
    expect(approved.gemsReversed).toBe('0');
    const [row] = await db.select().from(refundRecords).where(eq(refundRecords.id, r.id));
    expect(row?.reversalTransactionId).toBeNull();
    await refunds.recordExecution(r.id, { method: 'onchain', txHash: hex(32) }, FINANCE);
    const [order] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, orderId));
    expect(order?.status).toBe('refunded');
  });

  it('refuses unpaid orders, unknown ids and a refund tx recorded twice', async () => {
    const unpaid = await paidOrder('created');
    expect(
      await codeOf(refunds.request({ orderId: unpaid.orderId, reason: 'Never paid' }, SUPPORT)),
    ).toBe('CONFLICT');
    expect(await codeOf(refunds.request({ orderId: randomUUID(), reason: 'Ghost' }, SUPPORT))).toBe(
      'NOT_FOUND',
    );
    expect(await codeOf(refunds.get(randomUUID()))).toBe('NOT_FOUND');

    const a = await paidOrder();
    const b = await paidOrder();
    const ra = await refunds.request({ orderId: a.orderId, reason: 'Refund A' }, SUPPORT);
    const rb = await refunds.request({ orderId: b.orderId, reason: 'Refund B' }, SUPPORT);
    await refunds.approve(ra.id, {}, FINANCE);
    await refunds.approve(rb.id, {}, FINANCE);
    const same = hex(32);
    await refunds.recordExecution(ra.id, { method: 'onchain', txHash: same }, FINANCE);
    expect(
      await codeOf(refunds.recordExecution(rb.id, { method: 'onchain', txHash: same }, FINANCE)),
    ).toBe('TX_ALREADY_USED');
    const none = await refunds.recordExecution(
      rb.id,
      { method: 'none', note: 'Player kept the stablecoins; gems only' },
      FINANCE,
    );
    expect(none).toMatchObject({ status: 'executed', method: 'none', refundTxHash: null });
  });

  it('lists the queue by status', async () => {
    const { orderId } = await paidOrder();
    const r = await refunds.request({ orderId, reason: 'Queue check' }, SUPPORT);
    const open = await refunds.list('requested', 500);
    expect(open.some((x) => x.id === r.id)).toBe(true);
    expect(open.every((x) => x.status === 'requested')).toBe(true);
  });
});
