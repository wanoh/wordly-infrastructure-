import {
  quoteAmountUnits,
  type PaymentOptionsResponse,
  type PaymentTokenView,
  type PurchaseOrderView,
  type PurchaseStatus,
} from '@wordplay/schemas';
import { formatUnits } from 'viem';

/**
 * Pure checkout rules (MiniPay PRD §7). The backend quotes and decides every outcome; the
 * app only picks a token, checks the order matches the server's payment options before
 * sending anything (PRD §11), and shows where the payment is.
 */

/** Local wallet step while the order is still `created` on the server. */
export type WalletStep = 'idle' | 'awaiting_wallet' | 'broadcasting' | 'cancelled' | 'failed';

export type CheckoutStage =
  | 'ready'
  | 'awaiting_wallet'
  | 'broadcasting'
  | 'cancelled'
  | 'wallet_failed'
  | 'submitted'
  | 'confirming'
  | 'fulfilled'
  | 'review'
  | 'refunded'
  | 'failed'
  | 'expired';

const TERMINAL: ReadonlySet<PurchaseStatus> = new Set([
  'fulfilled',
  'failed',
  'expired',
  'review',
  'refunded',
]);

/** The server has decided; polling stops. */
export function isTerminal(status: PurchaseStatus): boolean {
  return TERMINAL.has(status);
}

/**
 * What to show. `localTxHash` is a hash this device sent that the server may not have
 * accepted yet (it sits in the pending-submit queue): the payment is out, so never offer to
 * pay again.
 */
export function checkoutStage(
  status: PurchaseStatus,
  step: WalletStep,
  localTxHash: string | null,
): CheckoutStage {
  switch (status) {
    case 'created':
      if (localTxHash !== null) return 'submitted';
      switch (step) {
        case 'idle':
          return 'ready';
        case 'failed':
          return 'wallet_failed';
        default:
          return step;
      }
    case 'submitted':
      return 'submitted';
    case 'confirming':
    case 'paid':
      return 'confirming';
    case 'fulfilled':
    case 'review':
    case 'refunded':
    case 'failed':
    case 'expired':
      return status;
  }
}

/** The player may (still) start the transfer for an order in this state. */
export function canPay(stage: CheckoutStage): boolean {
  return stage === 'ready' || stage === 'cancelled' || stage === 'wallet_failed';
}

export const POLL_GIVE_UP_MS = 5 * 60_000;

/**
 * Poll every 2 s, slowing by 2 s every 15 s to a 10 s ceiling; null once 5 minutes have
 * passed ("we'll finish this in the background", PRD §7).
 */
export function pollDelayMs(elapsedMs: number): number | null {
  if (elapsedMs >= POLL_GIVE_UP_MS) return null;
  return Math.min(10_000, 2_000 + Math.floor(Math.max(0, elapsedMs) / 15_000) * 2_000);
}

/**
 * Preselect the first token, in the server's preference order, whose balance covers the
 * price; null when none does (offer Add Cash). Unknown balances count as zero.
 */
export function pickToken(
  tokens: readonly PaymentTokenView[],
  balances: Readonly<Record<string, bigint>> | undefined,
  priceMinor: number,
): PaymentTokenView | null {
  if (!balances) return null;
  return (
    tokens.find((t) => (balances[t.symbol] ?? 0n) >= quoteAmountUnits(priceMinor, t.decimals)) ??
    null
  );
}

export function canAfford(
  token: PaymentTokenView,
  balances: Readonly<Record<string, bigint>> | undefined,
  priceMinor: number,
): boolean {
  return (balances?.[token.symbol] ?? 0n) >= quoteAmountUnits(priceMinor, token.decimals);
}

/** Token amount for display, e.g. `1.99` (no float maths: viem's formatUnits on bigint). */
export function formatTokenAmount(units: bigint, decimals: number): string {
  const text = formatUnits(units, decimals);
  if (!text.includes('.')) return `${text}.00`;
  const [whole = '0', fraction = ''] = text.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}

export type OrderProblem =
  'wrong_chain' | 'token_mismatch' | 'treasury_mismatch' | 'amount_mismatch' | 'wrong_wallet';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Before any transaction (PRD §11): the order must be on the app's chain, for a token and
 * treasury the server's payment options list, for the quoted amount, and payable by the
 * wallet that is connected. Any mismatch blocks the payment.
 */
export function checkOrder(
  order: PurchaseOrderView,
  options: PaymentOptionsResponse,
  expected: { chainId: number; wallet: { address: string; chainId: number } },
): OrderProblem | null {
  if (
    order.chainId !== expected.chainId ||
    options.chainId !== expected.chainId ||
    expected.wallet.chainId !== expected.chainId
  ) {
    return 'wrong_chain';
  }
  const listed = options.tokens.find((t) => t.symbol === order.token.symbol);
  if (
    !listed ||
    !same(listed.address, order.token.address) ||
    listed.decimals !== order.token.decimals ||
    (listed.feeCurrency ?? '') !== (order.token.feeCurrency ?? '')
  ) {
    return 'token_mismatch';
  }
  if (options.treasury === null || !same(options.treasury, order.to)) return 'treasury_mismatch';
  if (BigInt(order.amountUnits) !== quoteAmountUnits(order.priceMinor, order.token.decimals)) {
    return 'amount_mismatch';
  }
  if (!same(order.payer, expected.wallet.address)) return 'wrong_wallet';
  return null;
}

/** Explorer link for a hash from a `{hash}` template; null when none is configured. */
export function explorerTxUrl(template: string | undefined, hash: string): string | null {
  if (template === undefined || template === '' || !template.includes('{hash}')) return null;
  if (!/^0x[0-9a-fA-F]{64}$/u.test(hash)) return null;
  return template.replace('{hash}', hash);
}
