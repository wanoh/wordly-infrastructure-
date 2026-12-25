import type {
  PaymentOptionsResponse,
  PaymentTokenView,
  PurchaseOrderView,
} from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import {
  canPay,
  checkOrder,
  checkoutStage,
  explorerTxUrl,
  formatTokenAmount,
  isTerminal,
  pickToken,
  pollDelayMs,
} from '../src/checkout/model';
import {
  addPending,
  attemptKey,
  endAttempt,
  flushPending,
  linkAttempt,
  pendingFor,
  readPending,
  removePending,
  requestAutopay,
  takeAutopay,
  type StorageLike,
} from '../src/checkout/storage';

const USDM: PaymentTokenView = {
  symbol: 'USDm',
  address: '0xde9e4c3ce781b4ba68120d6261cbad65ce0ab00b',
  decimals: 18,
  feeCurrency: '0xde9e4c3ce781b4ba68120d6261cbad65ce0ab00b',
};
const USDC: PaymentTokenView = {
  symbol: 'USDC',
  address: '0x01c5c0122039549ad1493b8220cabedd739bc44e',
  decimals: 6,
  feeCurrency: '0xbf1441ea57f43f35f713431001f35742c88071c7',
};
const TREASURY = '0x1111111111111111111111111111111111111111';
const PAYER = '0x2222222222222222222222222222222222222222';
const ORDER_ID = '00000000-0000-4000-8000-000000000001';
const HASH = `0x${'ab'.repeat(32)}` as const;

const options: PaymentOptionsResponse = {
  chainId: 11142220,
  tokens: [USDM, USDC],
  treasury: TREASURY,
  confirmations: 3,
  addCashDeeplink: null,
};

const order = (over: Partial<PurchaseOrderView> = {}): PurchaseOrderView => ({
  orderId: ORDER_ID,
  kind: 'gem_pack',
  status: 'created',
  chainId: 11142220,
  token: USDC,
  to: TREASURY,
  amountUnits: '1990000',
  priceMinor: 199,
  currency: 'USD',
  payer: PAYER,
  gems: '120',
  txHash: null,
  createdAt: '2026-12-25T10:00:00.000Z',
  expiresAt: '2026-12-25T10:15:00.000Z',
  paidAt: null,
  fulfilledAt: null,
  ...over,
});

const wallet = { address: PAYER.toUpperCase().replace('0X', '0x'), chainId: 11142220 };

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

describe('checkout stages', () => {
  it('follows the wallet while the order is created', () => {
    expect(checkoutStage('created', 'idle', null)).toBe('ready');
    expect(checkoutStage('created', 'awaiting_wallet', null)).toBe('awaiting_wallet');
    expect(checkoutStage('created', 'broadcasting', null)).toBe('broadcasting');
    expect(checkoutStage('created', 'cancelled', null)).toBe('cancelled');
    expect(checkoutStage('created', 'failed', null)).toBe('wallet_failed');
  });

  it('never offers to pay again once this device sent a transfer', () => {
    const stage = checkoutStage('created', 'idle', HASH);
    expect(stage).toBe('submitted');
    expect(canPay(stage)).toBe(false);
  });

  it('maps server statuses', () => {
    expect(checkoutStage('submitted', 'idle', null)).toBe('submitted');
    expect(checkoutStage('confirming', 'idle', null)).toBe('confirming');
    expect(checkoutStage('paid', 'idle', null)).toBe('confirming');
    for (const s of ['fulfilled', 'review', 'refunded', 'failed', 'expired'] as const) {
      expect(checkoutStage(s, 'cancelled', HASH)).toBe(s);
      expect(isTerminal(s)).toBe(true);
    }
    expect(isTerminal('confirming')).toBe(false);
  });

  it('lets a cancelled payment be retried', () => {
    expect(canPay('cancelled')).toBe(true);
    expect(canPay('wallet_failed')).toBe(true);
    expect(canPay('broadcasting')).toBe(false);
  });
});

describe('poll schedule', () => {
  it('starts at 2 s, backs off to 10 s and gives up at 5 min', () => {
    expect(pollDelayMs(0)).toBe(2_000);
    expect(pollDelayMs(14_999)).toBe(2_000);
    expect(pollDelayMs(15_000)).toBe(4_000);
    expect(pollDelayMs(60_000)).toBe(10_000);
    expect(pollDelayMs(299_999)).toBe(10_000);
    expect(pollDelayMs(300_000)).toBeNull();
  });
});

describe('token choice', () => {
  it('preselects the first token in server order that covers the price', () => {
    expect(pickToken([USDM, USDC], { USDm: 10n ** 18n, USDC: 5_000_000n }, 199)).toBe(USDC);
    expect(pickToken([USDM, USDC], { USDm: 2n * 10n ** 18n }, 199)).toBe(USDM);
    expect(pickToken([USDM, USDC], { USDm: 1_990_000_000_000_000_000n }, 199)).toBe(USDM);
  });

  it('returns null when nothing covers it (Add Cash)', () => {
    expect(pickToken([USDM, USDC], { USDC: 1_989_999n }, 199)).toBeNull();
    expect(pickToken([USDM, USDC], undefined, 199)).toBeNull();
  });

  it('formats token amounts without floats', () => {
    expect(formatTokenAmount(1_990_000n, 6)).toBe('1.99');
    expect(formatTokenAmount(10n ** 18n, 18)).toBe('1.00');
    expect(formatTokenAmount(1_234_567n, 6)).toBe('1.234567');
    expect(formatTokenAmount(500_000n, 6)).toBe('0.50');
  });
});

describe('order check before any transaction', () => {
  const expected = { chainId: 11142220, wallet };

  it('accepts an order that matches the payment options', () => {
    expect(checkOrder(order(), options, expected)).toBeNull();
  });

  it('blocks mismatches', () => {
    expect(checkOrder(order({ chainId: 42220 }), options, expected)).toBe('wrong_chain');
    expect(
      checkOrder(order(), options, { ...expected, wallet: { ...wallet, chainId: 42220 } }),
    ).toBe('wrong_chain');
    expect(
      checkOrder(
        order({ token: { ...USDC, address: '0x3333333333333333333333333333333333333333' } }),
        options,
        expected,
      ),
    ).toBe('token_mismatch');
    expect(
      checkOrder(order({ token: { ...USDC, feeCurrency: USDC.address } }), options, expected),
    ).toBe('token_mismatch');
    expect(checkOrder(order({ token: { ...USDC, decimals: 18 } }), options, expected)).toBe(
      'token_mismatch',
    );
    expect(checkOrder(order({ to: PAYER }), options, expected)).toBe('treasury_mismatch');
    expect(checkOrder(order(), { ...options, treasury: null }, expected)).toBe('treasury_mismatch');
    expect(checkOrder(order({ amountUnits: '1990001' }), options, expected)).toBe(
      'amount_mismatch',
    );
    expect(
      checkOrder(order(), options, { ...expected, wallet: { ...wallet, address: TREASURY } }),
    ).toBe('wrong_wallet');
  });
});

describe('explorer link', () => {
  it('fills a {hash} template', () => {
    expect(explorerTxUrl('https://celoscan.io/tx/{hash}', HASH)).toBe(
      `https://celoscan.io/tx/${HASH}`,
    );
    expect(explorerTxUrl(undefined, HASH)).toBeNull();
    expect(explorerTxUrl('https://celoscan.io/tx/', HASH)).toBeNull();
    expect(explorerTxUrl('https://celoscan.io/tx/{hash}', '0x1234')).toBeNull();
  });
});

describe('pending-submit queue', () => {
  it('keeps only valid {orderId, txHash} entries, one per order', () => {
    const s = memoryStorage();
    addPending(s, { orderId: ORDER_ID, txHash: HASH });
    addPending(s, { orderId: ORDER_ID, txHash: `0x${'cd'.repeat(32)}` });
    addPending(s, { orderId: 'nope', txHash: HASH });
    expect(readPending(s)).toEqual([{ orderId: ORDER_ID, txHash: `0x${'cd'.repeat(32)}` }]);
    expect(pendingFor(s, ORDER_ID)?.txHash).toBe(`0x${'cd'.repeat(32)}`);
    removePending(s, ORDER_ID);
    expect(readPending(s)).toEqual([]);
    expect(s.data.size).toBe(0);
  });

  it('ignores garbage and extra fields in storage', () => {
    const s = memoryStorage();
    s.setItem('wordplay.checkout.pending', '{not json');
    expect(readPending(s)).toEqual([]);
    s.setItem(
      'wordplay.checkout.pending',
      JSON.stringify([{ orderId: ORDER_ID, txHash: HASH, extra: 'x' }, { orderId: 1 }]),
    );
    expect(readPending(s)).toEqual([{ orderId: ORDER_ID, txHash: HASH }]);
  });

  it('flushes: done entries leave, failures stay for the next try', async () => {
    const s = memoryStorage();
    const other = '00000000-0000-4000-8000-000000000002';
    addPending(s, { orderId: ORDER_ID, txHash: HASH });
    addPending(s, { orderId: other, txHash: HASH });
    await flushPending(s, (entry) => {
      if (entry.orderId === other) return Promise.reject(new Error('offline'));
      return Promise.resolve('done');
    });
    expect(readPending(s).map((p) => p.orderId)).toEqual([other]);
  });

  it('survives a storage that throws', () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(() => {
      addPending(broken, { orderId: ORDER_ID, txHash: HASH });
    }).not.toThrow();
    expect(readPending(broken)).toEqual([]);
    expect(attemptKey(broken, 'p', 'USDC', () => 'k'.repeat(20))).toBe('k'.repeat(20));
  });
});

describe('attempt keys and autopay', () => {
  it('reuses the key per (pack, token) until the order is decided', () => {
    const s = memoryStorage();
    let n = 0;
    const fresh = () => `key-${String(++n).padStart(16, '0')}`;
    const first = attemptKey(s, 'pack-1', 'USDC', fresh);
    expect(attemptKey(s, 'pack-1', 'USDC', fresh)).toBe(first);
    expect(attemptKey(s, 'pack-1', 'USDm', fresh)).not.toBe(first);
    linkAttempt(s, ORDER_ID, 'pack-1', 'USDC');
    endAttempt(s, ORDER_ID);
    expect(attemptKey(s, 'pack-1', 'USDC', fresh)).not.toBe(first);
  });

  it('autopay is taken once', () => {
    const s = memoryStorage();
    requestAutopay(s, ORDER_ID);
    expect(takeAutopay(s, ORDER_ID)).toBe(true);
    expect(takeAutopay(s, ORDER_ID)).toBe(false);
  });
});
