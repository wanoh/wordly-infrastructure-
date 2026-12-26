import {
  toDecimalString,
  type CreatePurchaseRequest,
  type GemProductView,
  type PaymentChannel,
  type PaymentOptionsResponse,
  type PaymentTokenView,
  type PurchaseOrderView,
  type SessionChannel,
} from '@wordplay/schemas';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  gemProducts,
  planVersions,
  purchaseEvents,
  purchaseOrders,
  wallets,
} from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import { amountUnitsFor, type PaymentTokens } from './payment-tokens.ts';

/** Hands a submitted order to the verifier (BullMQ producer; the processor lands in M5-5). */
export interface PaymentVerifications {
  enqueue(orderId: string): Promise<void>;
}

export interface PurchaseServiceOptions {
  db: Database;
  chainId: number;
  tokens: PaymentTokens;
  treasury: `0x${string}` | undefined;
  confirmations: number;
  orderTtlSeconds: number;
  addCashDeeplink: string | undefined;
  verifications: PaymentVerifications;
  /** A failed enqueue is not fatal: the M5-5 sweep picks up `submitted` orders. */
  onEnqueueError?: (err: unknown) => void;
  now?: () => Date;
}

type OrderRow = typeof purchaseOrders.$inferSelect;

/** A MiniPay wallet counts as the payer once asserted or proven on-chain (Backend PRD §5.6). */
const PAYER_VERIFICATIONS = ['onchain_verified', 'asserted'] as const;

/**
 * Payment options and stablecoin orders (General PRD §11.1, Backend PRD §5.6).
 *
 * - The server quotes everything: token, amount in base units, treasury, payer, expiry.
 * - Only verified tokens are offered (`PaymentTokens`); otherwise `CHAIN_UNAVAILABLE`.
 * - The payer is the player's own MiniPay wallet, never an address from the request.
 * - Gems are credited on fulfilment (M5-5), never here.
 */
export class PurchaseService {
  readonly #db: Database;
  readonly #o: PurchaseServiceOptions;
  readonly #now: () => Date;

  constructor(options: PurchaseServiceOptions) {
    this.#db = options.db;
    this.#o = options;
    this.#now = options.now ?? (() => new Date());
  }

  /** Web has no payment rail yet (D-03): it gets an empty list, not an error. */
  async options(channel: PaymentChannel): Promise<PaymentOptionsResponse> {
    const tokens = channel === 'minipay' ? await this.#o.tokens.usable() : null;
    const treasury = this.#o.treasury;
    const available = tokens !== null && treasury !== undefined;
    return {
      chainId: this.#o.chainId as PaymentOptionsResponse['chainId'],
      tokens: available ? [...tokens] : [],
      treasury: available ? treasury : null,
      confirmations: this.#o.confirmations,
      addCashDeeplink: channel === 'minipay' ? (this.#o.addCashDeeplink ?? null) : null,
    };
  }

  async gemProducts(): Promise<GemProductView[]> {
    const rows = await this.#db
      .select()
      .from(gemProducts)
      .where(eq(gemProducts.active, true))
      .orderBy(asc(gemProducts.sort), asc(gemProducts.priceMinor));
    return rows.map((p) => ({
      id: p.id,
      sku: p.sku,
      gems: toDecimalString(p.gems),
      bonusGems: toDecimalString(p.bonusGems),
      priceMinor: p.priceMinor,
      currency: 'USD',
    }));
  }

  /**
   * Resolves what a create needs from outside the transaction (token verification may call
   * the RPC; never hold a pooled connection across it).
   */
  async prepareCreate(
    sessionChannel: SessionChannel,
  ): Promise<{ tokens: readonly PaymentTokenView[]; treasury: `0x${string}` }> {
    if (sessionChannel !== 'minipay') {
      throw new AppError('FORBIDDEN', 'Purchases are only available in MiniPay for now');
    }
    const tokens = await this.#o.tokens.usable();
    const treasury = this.#o.treasury;
    if (tokens === null || treasury === undefined) {
      throw new AppError('CHAIN_UNAVAILABLE', 'Payments are unavailable right now; try again soon');
    }
    return { tokens, treasury };
  }

  /** Quotes and stores a `created` order. Runs inside the idempotency transaction. */
  async create(
    tx: Transaction,
    playerId: string,
    input: CreatePurchaseRequest,
    key: string,
    prepared: { tokens: readonly PaymentTokenView[]; treasury: `0x${string}` },
  ): Promise<PurchaseOrderView> {
    const token = this.#token(prepared, input.tokenSymbol);
    const [product] = await tx
      .select()
      .from(gemProducts)
      .where(and(eq(gemProducts.id, input.productId), eq(gemProducts.active, true)));
    if (product === undefined) throw new AppError('NOT_FOUND', 'That gem pack is not on sale');
    const order = await this.#insert(tx, playerId, prepared, token, {
      kind: 'gem_pack',
      productRef: product.id,
      priceMinor: product.priceMinor,
      gems: product.gems + product.bonusGems,
      idempotencyKey: key,
      event: { sku: product.sku },
    });
    return this.#view(order);
  }

  /**
   * A pass order (`POST /v1/subscriptions/checkout`, Backend PRD §5.7). The caller has
   * checked the version is on sale and computed the preview; the period is applied when the
   * payment is confirmed (`subscriptions.applyPaidPeriod`).
   */
  async createSubscription(
    tx: Transaction,
    playerId: string,
    input: { planVersionId: string; tokenSymbol: string; priceMinor: number },
    key: string,
    prepared: { tokens: readonly PaymentTokenView[]; treasury: `0x${string}` },
  ): Promise<PurchaseOrderView> {
    const token = this.#token(prepared, input.tokenSymbol);
    const order = await this.#insert(tx, playerId, prepared, token, {
      kind: 'subscription',
      productRef: input.planVersionId,
      priceMinor: input.priceMinor,
      gems: null,
      // Own key space: the same Idempotency-Key on a gem-pack create is another request.
      idempotencyKey: `sub:${key}`,
      event: { planVersionId: input.planVersionId },
    });
    return this.#view(order, await this.#planOf(tx, order));
  }

  #token(prepared: { tokens: readonly PaymentTokenView[] }, symbol: string): PaymentTokenView {
    const token = prepared.tokens.find((t) => t.symbol === symbol);
    if (token === undefined) {
      throw new AppError('VALIDATION_FAILED', 'That token is not accepted', {
        details: { accepted: prepared.tokens.map((t) => t.symbol) },
      });
    }
    return token;
  }

  async #insert(
    tx: Transaction,
    playerId: string,
    prepared: { treasury: `0x${string}` },
    token: PaymentTokenView,
    o: {
      kind: OrderRow['kind'];
      productRef: string;
      priceMinor: number;
      gems: bigint | null;
      idempotencyKey: string;
      event: Record<string, unknown>;
    },
  ): Promise<OrderRow> {
    const payer = await this.#payerOf(tx, playerId);
    const now = this.#now();
    const [order] = await tx
      .insert(purchaseOrders)
      .values({
        playerId,
        kind: o.kind,
        productRef: o.productRef,
        priceMinor: o.priceMinor,
        currency: 'USD',
        gems: o.gems,
        channel: 'minipay',
        rail: 'erc20',
        chainId: this.#o.chainId,
        tokenAddress: token.address,
        tokenSymbol: token.symbol,
        tokenDecimals: token.decimals,
        amountUnits: amountUnitsFor(o.priceMinor, token.decimals),
        treasuryAddress: prepared.treasury,
        payerAddress: payer,
        idempotencyKey: o.idempotencyKey,
        createdAt: now,
        expiresAt: new Date(now.getTime() + this.#o.orderTtlSeconds * 1000),
        updatedAt: now,
      })
      .returning();
    if (order === undefined) throw new Error('purchase order insert returned nothing');
    await tx.insert(purchaseEvents).values({
      orderId: order.id,
      type: 'created',
      data: { ...o.event, tokenSymbol: token.symbol },
      createdAt: now,
    });
    return order;
  }

  /**
   * Records the transfer's hash and queues verification. Idempotent: the same hash again
   * answers the current order. A late hash (after expiry) is still taken: the verifier sends
   * late payments to review rather than lose them (General PRD §11.1).
   */
  async submit(
    playerId: string,
    orderId: string,
    txHash: `0x${string}`,
  ): Promise<PurchaseOrderView> {
    const hash = txHash.toLowerCase() as `0x${string}`;
    const { order, enqueue } = await this.#db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.id, orderId), eq(purchaseOrders.playerId, playerId)))
        .for('update');
      if (current === undefined) throw new AppError('NOT_FOUND', 'Order not found');
      if (current.txHash !== null) {
        if (current.txHash === hash) return { order: current, enqueue: false };
        throw new AppError('CONFLICT', 'This order already has a different transaction');
      }
      if (current.rail !== 'erc20' || !['created', 'expired'].includes(current.status)) {
        throw new AppError('CONFLICT', 'This order can no longer take a transaction');
      }
      const [used] = await tx
        .select({ id: purchaseOrders.id })
        .from(purchaseOrders)
        .where(eq(purchaseOrders.txHash, hash));
      if (used !== undefined) {
        throw new AppError('TX_ALREADY_USED', 'That transaction belongs to another order');
      }
      const now = this.#now();
      const [updated] = await tx
        .update(purchaseOrders)
        .set({ txHash: hash, status: 'submitted', submittedAt: now, updatedAt: now })
        .where(eq(purchaseOrders.id, current.id))
        .returning();
      if (updated === undefined) throw new Error('purchase order update returned nothing');
      await tx.insert(purchaseEvents).values({
        orderId: current.id,
        type: 'submitted',
        data: { txHash: hash, late: now > current.expiresAt },
        createdAt: now,
      });
      return { order: updated, enqueue: true };
    });
    // Also on a repeat of a still-unverified submit: the queue dedupes by order id.
    if (enqueue || order.status === 'submitted') {
      await this.#o.verifications.enqueue(order.id).catch((err: unknown) => {
        this.#o.onEnqueueError?.(err);
      });
    }
    return this.#view(order, await this.#planOf(this.#db, order));
  }

  async get(playerId: string, orderId: string): Promise<PurchaseOrderView> {
    const [order] = await this.#db
      .select()
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.id, orderId), eq(purchaseOrders.playerId, playerId)));
    if (order === undefined) throw new AppError('NOT_FOUND', 'Order not found');
    return this.#view(order, await this.#planOf(this.#db, order));
  }

  /** The pass a subscription order buys (plan versions are immutable). */
  async #planOf(
    db: Database | Transaction,
    order: OrderRow,
  ): Promise<PurchaseOrderView['plan'] | undefined> {
    if (order.kind !== 'subscription') return undefined;
    const [v] = await db
      .select({ planId: planVersions.planId, periodDays: planVersions.periodDays })
      .from(planVersions)
      .where(eq(planVersions.id, order.productRef));
    if (v === undefined || v.periodDays === null) return undefined;
    return {
      planId: v.planId,
      planVersionId: order.productRef,
      periodDays: v.periodDays,
    };
  }

  async #payerOf(tx: Transaction, playerId: string): Promise<`0x${string}`> {
    const rows = await tx
      .select({ address: wallets.address, verification: wallets.verification })
      .from(wallets)
      .where(
        and(
          eq(wallets.playerId, playerId),
          eq(wallets.chainId, this.#o.chainId),
          eq(wallets.walletType, 'minipay_eoa'),
          inArray(wallets.verification, PAYER_VERIFICATIONS),
          isNull(wallets.unlinkedAt),
        ),
      )
      .orderBy(desc(wallets.linkedAt));
    const best = rows.find((w) => w.verification === 'onchain_verified') ?? rows.at(0) ?? undefined;
    if (best === undefined) {
      throw new AppError('FORBIDDEN', 'A MiniPay wallet is required to pay');
    }
    return best.address.toLowerCase() as `0x${string}`;
  }

  #view(o: OrderRow, plan?: PurchaseOrderView['plan']): PurchaseOrderView {
    if (
      o.chainId === null ||
      o.tokenAddress === null ||
      o.tokenSymbol === null ||
      o.tokenDecimals === null ||
      o.amountUnits === null ||
      o.treasuryAddress === null ||
      o.payerAddress === null
    ) {
      throw new Error(`order ${o.id} has no on-chain quote`);
    }
    // An unpaid order past its expiry reads as expired before any sweep marks it.
    const status = o.status === 'created' && this.#now() > o.expiresAt ? 'expired' : o.status;
    return {
      orderId: o.id,
      kind: o.kind,
      status,
      chainId: o.chainId as PurchaseOrderView['chainId'],
      token: {
        symbol: o.tokenSymbol,
        address: o.tokenAddress.toLowerCase() as `0x${string}`,
        decimals: o.tokenDecimals,
        // From today's config, so the app sends the same fee currency the options list.
        ...feeCurrencyOf(this.#o.tokens.all, o.tokenAddress),
      },
      to: o.treasuryAddress.toLowerCase() as `0x${string}`,
      amountUnits: toDecimalString(o.amountUnits),
      priceMinor: o.priceMinor,
      currency: 'USD',
      payer: o.payerAddress.toLowerCase() as `0x${string}`,
      ...(o.gems !== null && { gems: toDecimalString(o.gems) }),
      ...(plan !== undefined && { plan }),
      txHash: (o.txHash?.toLowerCase() as `0x${string}` | undefined) ?? null,
      createdAt: o.createdAt.toISOString(),
      expiresAt: o.expiresAt.toISOString(),
      paidAt: o.paidAt?.toISOString() ?? null,
      fulfilledAt: o.fulfilledAt?.toISOString() ?? null,
    };
  }
}

function feeCurrencyOf(
  tokens: readonly PaymentTokenView[],
  address: string,
): { feeCurrency?: `0x${string}` } {
  const t = tokens.find((x) => x.address.toLowerCase() === address.toLowerCase());
  return t?.feeCurrency === undefined
    ? {}
    : { feeCurrency: t.feeCurrency.toLowerCase() as `0x${string}` };
}
