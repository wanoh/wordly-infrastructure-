import { z } from 'zod';
import { PlanId } from './features.js';
import { Address, ChainId, DecimalString, IsoDateTime, TxHash, Uuid } from './primitives.js';

// ---------------------------------------------------------------------------------------
// Payments (General PRD §11.1 D-02, Backend PRD §4.5 / §5.6 / §10). The backend quotes every
// order; the client only sends the ERC-20 transfer it was told to and reports the hash.

/** A token symbol as the token contract reports it (e.g. `USDm`, `USDC`, `USD₮`). */
export const TokenSymbol = z.string().min(1).max(16);

/** One accepted stablecoin on the configured chain (`PAYMENT_TOKENS_JSON`). */
export const PaymentTokenView = z.object({
  symbol: TokenSymbol,
  address: Address,
  /** From config, asserted against the contract's `decimals()` at boot. Never assume 18. */
  decimals: z.int().min(2).max(36),
  /**
   * CIP-64 `feeCurrency` to send with the transfer (MiniPay PRD §1.7): the token itself for
   * USDm, its fee adapter for 6-decimal USDC/USD₮. Omitted: MiniPay chooses.
   */
  feeCurrency: Address.optional(),
});
export type PaymentTokenView = z.output<typeof PaymentTokenView>;

export const PAYMENT_CHANNELS = ['minipay', 'web'] as const;
export const PaymentChannel = z.enum(PAYMENT_CHANNELS);
export type PaymentChannel = z.output<typeof PaymentChannel>;

export const PaymentOptionsQuery = z.object({ channel: PaymentChannel.default('minipay') });

/** `GET /v1/payments/options`: tokens in preference order (MiniPay PRD §5 checkout). */
export const PaymentOptionsResponse = z.object({
  chainId: ChainId,
  /** Empty when this channel has no payment rail yet (web: D-03). */
  tokens: z.array(PaymentTokenView),
  treasury: Address.nullable(),
  confirmations: z.int().min(1),
  /** MiniPay Add Cash deeplink for an insufficient balance (config), if any. */
  addCashDeeplink: z.url().nullable(),
});
export type PaymentOptionsResponse = z.output<typeof PaymentOptionsResponse>;

/**
 * `price_minor × 10^(decimals − 2)`: US cents to token base units (General PRD §11.1). The
 * backend quotes every order with this; apps use it only to show amounts and compare with
 * balances before an order exists.
 */
export function quoteAmountUnits(priceMinor: number, decimals: number): bigint {
  if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) {
    throw new RangeError('priceMinor must be a positive integer');
  }
  if (!Number.isInteger(decimals) || decimals < 2) {
    throw new RangeError('token decimals must be at least 2');
  }
  return BigInt(priceMinor) * 10n ** BigInt(decimals - 2);
}

/** `GET /v1/shop/gem-products`. Prices in US cents. */
export const GemProductView = z.object({
  id: Uuid,
  sku: z.string().min(1),
  gems: DecimalString,
  bonusGems: DecimalString,
  priceMinor: z.int().min(1),
  currency: z.literal('USD'),
});
export type GemProductView = z.output<typeof GemProductView>;

export const GemProductsResponse = z.object({ products: z.array(GemProductView) });
export type GemProductsResponse = z.output<typeof GemProductsResponse>;

export const PURCHASE_KINDS = ['gem_pack', 'subscription'] as const;
export const PurchaseKind = z.enum(PURCHASE_KINDS);
export type PurchaseKind = z.output<typeof PurchaseKind>;

export const PURCHASE_STATUSES = [
  'created',
  'submitted',
  'confirming',
  'paid',
  'fulfilled',
  'failed',
  'expired',
  'review',
  'refunded',
] as const;
export const PurchaseStatus = z.enum(PURCHASE_STATUSES);
export type PurchaseStatus = z.output<typeof PurchaseStatus>;

/**
 * `POST /v1/purchases` (Idempotency-Key). Gem packs now; subscription passes join with M6
 * (`{kind: 'subscription', planVersionId}`).
 */
export const CreatePurchaseRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('gem_pack'), productId: Uuid, tokenSymbol: TokenSymbol }),
]);
export type CreatePurchaseRequest = z.output<typeof CreatePurchaseRequest>;

/** `POST /v1/purchases/:id/submit`: the hash of the transfer MiniPay sent. */
export const SubmitPurchaseRequest = z.strictObject({ txHash: TxHash });
export type SubmitPurchaseRequest = z.output<typeof SubmitPurchaseRequest>;

/** An order as its owner sees it (create, submit and polling answers). */
export const PurchaseOrderView = z.object({
  orderId: Uuid,
  kind: PurchaseKind,
  status: PurchaseStatus,
  chainId: ChainId,
  token: PaymentTokenView,
  /** The treasury: `transfer(to, amountUnits)` on `token.address`. */
  to: Address,
  /** Base units of `token` (decimal string): `priceMinor × 10^(decimals − 2)`. */
  amountUnits: DecimalString,
  priceMinor: z.int().min(1),
  currency: z.literal('USD'),
  /** The wallet the transfer must come from. */
  payer: Address,
  /** Gems credited on fulfilment (gem packs: gems + bonus). */
  gems: DecimalString.optional(),
  /** The pass being bought (subscription orders). */
  plan: z
    .object({
      planId: PlanId,
      planVersionId: Uuid,
      periodDays: z.int().min(1),
    })
    .optional(),
  txHash: TxHash.nullable(),
  createdAt: IsoDateTime,
  /** Pay before this; a later payment is reviewed by support, never lost. */
  expiresAt: IsoDateTime,
  paidAt: IsoDateTime.nullable(),
  fulfilledAt: IsoDateTime.nullable(),
});
export type PurchaseOrderView = z.output<typeof PurchaseOrderView>;

// ---------------------------------------------------------------------------------------
// Refunds (Backend PRD §4.5 `refund_records`, §10; D-11). Support requests, finance approves
// (the gems are reversed), finance pays back from the treasury Safe outside the backend and
// records the tx. Admin endpoints arrive with M9; these shapes are shared with them.

export const REFUND_STATUSES = ['requested', 'approved', 'executed', 'rejected'] as const;
export const RefundStatus = z.enum(REFUND_STATUSES);
export type RefundStatus = z.output<typeof RefundStatus>;

export const REFUND_METHODS = ['onchain', 'psp', 'none'] as const;
export const RefundMethod = z.enum(REFUND_METHODS);
export type RefundMethod = z.output<typeof RefundMethod>;

export const RefundRequestInput = z.strictObject({
  orderId: Uuid,
  reason: z.string().trim().min(3).max(500),
});
export type RefundRequestInput = z.output<typeof RefundRequestInput>;

/**
 * `gems` lets finance reverse fewer gems than the pack credited when some were spent
 * (finance's decision, Backend PRD §10); omitted = all of them.
 */
export const ApproveRefundInput = z.strictObject({
  gems: DecimalString.optional(),
  note: z.string().trim().max(500).optional(),
});
export type ApproveRefundInput = z.output<typeof ApproveRefundInput>;

export const RejectRefundInput = z.strictObject({ note: z.string().trim().min(3).max(500) });
export type RejectRefundInput = z.output<typeof RejectRefundInput>;

/** `onchain` needs the treasury Safe's refund tx; `none` = nothing to pay back. */
export const RecordRefundExecutionInput = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('onchain'), txHash: TxHash }),
  z.strictObject({ method: z.literal('none'), note: z.string().trim().min(3).max(500) }),
]);
export type RecordRefundExecutionInput = z.output<typeof RecordRefundExecutionInput>;

export const RefundRecordView = z.object({
  id: Uuid,
  orderId: Uuid,
  status: RefundStatus,
  method: RefundMethod.nullable(),
  /** Gems taken back from the purchased bucket (0 until approved). */
  gemsReversed: DecimalString,
  /** What the order credited, for comparison. */
  gemsCredited: DecimalString,
  refundTxHash: TxHash.nullable(),
  reason: z.string(),
  decisionNote: z.string().nullable(),
  requestedBy: z.string(),
  approvedBy: z.string().nullable(),
  rejectedBy: z.string().nullable(),
  executedBy: z.string().nullable(),
  createdAt: IsoDateTime,
  decidedAt: IsoDateTime.nullable(),
  executedAt: IsoDateTime.nullable(),
});
export type RefundRecordView = z.output<typeof RefundRecordView>;
