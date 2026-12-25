/**
 * Checkout state kept on the device (MiniPay PRD §7):
 *  - localStorage: the pending-submit queue, only `{orderId, txHash}` per entry, so a hash
 *    MiniPay returned reaches the server even if the app closes before submit succeeds;
 *  - sessionStorage: the Idempotency-Key of the current purchase attempt per (pack, token),
 *    so a retried create returns the same order instead of a second one, and a one-shot
 *    "pay on arrival" flag for the checkout page.
 * Nothing personal is stored; every read is validated (the storage is the player's).
 */

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface PendingSubmit {
  orderId: string;
  txHash: `0x${string}`;
}

const QUEUE_KEY = 'wordplay.checkout.pending';
const ATTEMPT_PREFIX = 'wordplay.checkout.attempt.';
const AUTOPAY_PREFIX = 'wordplay.checkout.autopay.';
const MAX_PENDING = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/u;

function isPending(value: unknown): value is PendingSubmit {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v['orderId'] === 'string' &&
    UUID.test(v['orderId']) &&
    typeof v['txHash'] === 'string' &&
    TX_HASH.test(v['txHash'])
  );
}

/** Storage can throw (private mode, quota, disabled): checkout must still work without it. */
function safely<T>(fallback: T, read: () => T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

export function readPending(storage: StorageLike): PendingSubmit[] {
  return safely([], () => {
    const raw = storage.getItem(QUEUE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isPending)
      .map((p) => ({ orderId: p.orderId, txHash: p.txHash }))
      .slice(-MAX_PENDING);
  });
}

function writePending(storage: StorageLike, entries: readonly PendingSubmit[]): void {
  safely(undefined, () => {
    if (entries.length === 0) storage.removeItem(QUEUE_KEY);
    else storage.setItem(QUEUE_KEY, JSON.stringify(entries.slice(-MAX_PENDING)));
  });
}

/** Queue (or replace) the hash for an order. */
export function addPending(storage: StorageLike, entry: PendingSubmit): void {
  if (!isPending(entry)) return;
  const rest = readPending(storage).filter((p) => p.orderId !== entry.orderId);
  writePending(storage, [...rest, { orderId: entry.orderId, txHash: entry.txHash }]);
}

export function removePending(storage: StorageLike, orderId: string): void {
  const entries = readPending(storage);
  const rest = entries.filter((p) => p.orderId !== orderId);
  if (rest.length !== entries.length) writePending(storage, rest);
}

export function pendingFor(storage: StorageLike, orderId: string): PendingSubmit | null {
  return readPending(storage).find((p) => p.orderId === orderId) ?? null;
}

/** `done`: the server has the hash (or will never take it): drop it. `retry`: keep it. */
export type SubmitOutcome = 'done' | 'retry';

/** Sends every queued hash once, in order; failures stay queued for the next flush. */
export async function flushPending(
  storage: StorageLike,
  submit: (entry: PendingSubmit) => Promise<SubmitOutcome>,
): Promise<void> {
  for (const entry of readPending(storage)) {
    let outcome: SubmitOutcome;
    try {
      outcome = await submit(entry);
    } catch {
      outcome = 'retry';
    }
    if (outcome === 'done') removePending(storage, entry.orderId);
  }
}

const attemptKeyName = (productId: string, tokenSymbol: string) =>
  `${ATTEMPT_PREFIX}${productId}.${encodeURIComponent(tokenSymbol)}`;

/** The Idempotency-Key for this purchase attempt: reused until the attempt ends. */
export function attemptKey(
  storage: StorageLike,
  productId: string,
  tokenSymbol: string,
  newKey: () => string,
): string {
  const name = attemptKeyName(productId, tokenSymbol);
  const existing = safely(null, () => storage.getItem(name));
  if (existing !== null && /^[\w-]{16,128}$/u.test(existing)) return existing;
  const key = newKey();
  safely(undefined, () => {
    storage.setItem(name, key);
  });
  return key;
}

const ORDER_ATTEMPT_PREFIX = 'wordplay.checkout.order-attempt.';

/** Remember which attempt created `orderId`, so the checkout page can end it. */
export function linkAttempt(
  storage: StorageLike,
  orderId: string,
  productId: string,
  tokenSymbol: string,
): void {
  safely(undefined, () => {
    storage.setItem(`${ORDER_ATTEMPT_PREFIX}${orderId}`, attemptKeyName(productId, tokenSymbol));
  });
}

/** The order was decided: the next buy of that pack creates a new order. */
export function endAttempt(storage: StorageLike, orderId: string): void {
  safely(undefined, () => {
    const link = `${ORDER_ATTEMPT_PREFIX}${orderId}`;
    const name = storage.getItem(link);
    if (name?.startsWith(ATTEMPT_PREFIX)) storage.removeItem(name);
    storage.removeItem(link);
  });
}

/** The shop asks the checkout page to open MiniPay on arrival, once. */
export function requestAutopay(storage: StorageLike, orderId: string): void {
  safely(undefined, () => {
    storage.setItem(`${AUTOPAY_PREFIX}${orderId}`, '1');
  });
}

export function takeAutopay(storage: StorageLike, orderId: string): boolean {
  return safely(false, () => {
    const name = `${AUTOPAY_PREFIX}${orderId}`;
    const wanted = storage.getItem(name) === '1';
    storage.removeItem(name);
    return wanted;
  });
}
