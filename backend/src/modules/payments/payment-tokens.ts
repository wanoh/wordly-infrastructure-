import type { PaymentTokenView } from '@wordplay/schemas';
import type { TokenReader } from '../../infra/chain.ts';

/** A configured token disagrees with its contract: payments must not run on that config. */
export class PaymentTokenMismatchError extends Error {
  readonly mismatches: readonly string[];
  constructor(mismatches: readonly string[]) {
    super(`payment token config does not match the chain: ${mismatches.join('; ')}`);
    this.name = 'PaymentTokenMismatchError';
    this.mismatches = mismatches;
  }
}

/**
 * Reads `symbol()` and `decimals()` of every configured token and compares them with config
 * (CLAUDE.md rule 6). Throws `PaymentTokenMismatchError` on a disagreement; an RPC failure
 * propagates as is, so the caller can tell "wrong config" from "chain unreachable".
 */
export async function assertPaymentTokens(
  tokens: readonly PaymentTokenView[],
  reader: TokenReader,
): Promise<void> {
  const onChain = await Promise.all(tokens.map((t) => reader.tokenMetadata(t.address)));
  const mismatches: string[] = [];
  tokens.forEach((t, i) => {
    const actual = onChain[i];
    if (actual === undefined) return;
    if (actual.symbol !== t.symbol) {
      mismatches.push(`${t.address} symbol is ${JSON.stringify(actual.symbol)}, not ${t.symbol}`);
    }
    if (actual.decimals !== t.decimals) {
      mismatches.push(`${t.address} decimals is ${actual.decimals}, not ${t.decimals}`);
    }
  });
  if (mismatches.length > 0) throw new PaymentTokenMismatchError(mismatches);
}

export type PaymentTokensState = 'disabled' | 'unverified' | 'verified' | 'mismatch';

/**
 * The accepted tokens on `CHAIN_ID`, usable only once asserted against the chain. Boot calls
 * `verify()` (a mismatch stops the process); a request that finds them unverified retries,
 * at most once per `retrySeconds`, so an RPC outage at boot heals without a restart.
 */
export class PaymentTokens {
  readonly #tokens: readonly PaymentTokenView[];
  readonly #reader: TokenReader | undefined;
  readonly #retryMs: number;
  readonly #now: () => number;
  #state: PaymentTokensState;
  #inFlight: Promise<PaymentTokensState> | undefined;
  #lastAttempt = Number.NEGATIVE_INFINITY;
  #mismatches: readonly string[] = [];

  constructor(options: {
    tokens: readonly PaymentTokenView[];
    /** Undefined when payments are not configured (no treasury or RPC). */
    reader: TokenReader | undefined;
    retrySeconds?: number;
    now?: () => number;
  }) {
    this.#tokens = options.tokens;
    this.#reader = options.reader;
    this.#retryMs = (options.retrySeconds ?? 30) * 1000;
    this.#now = options.now ?? Date.now;
    this.#state =
      options.reader === undefined || options.tokens.length === 0 ? 'disabled' : 'unverified';
  }

  get state(): PaymentTokensState {
    return this.#state;
  }

  /** What disagreed, once `state` is `mismatch` (addresses and values only; no secrets). */
  get mismatches(): readonly string[] {
    return this.#mismatches;
  }

  /** Configured tokens, in preference order, whatever their state. */
  get all(): readonly PaymentTokenView[] {
    return this.#tokens;
  }

  /**
   * Asserts the tokens now. Resolves to the new state; rejects with the RPC error when the
   * chain cannot be read (state stays `unverified`). A mismatch is final.
   */
  verify(): Promise<PaymentTokensState> {
    const reader = this.#reader;
    if (reader === undefined || this.#state !== 'unverified') return Promise.resolve(this.#state);
    this.#inFlight ??= (async () => {
      this.#lastAttempt = this.#now();
      try {
        await assertPaymentTokens(this.#tokens, reader);
        this.#state = 'verified';
      } catch (err) {
        if (!(err instanceof PaymentTokenMismatchError)) throw err;
        this.#mismatches = err.mismatches;
        this.#state = 'mismatch';
      }
      return this.#state;
    })().finally(() => {
      this.#inFlight = undefined;
    });
    return this.#inFlight;
  }

  /** The verified tokens, retrying a pending assertion when due; `null` if not usable. */
  async usable(): Promise<readonly PaymentTokenView[] | null> {
    if (this.#state === 'unverified' && this.#now() - this.#lastAttempt >= this.#retryMs) {
      await this.verify().catch(() => undefined);
    }
    return this.#state === 'verified' ? this.#tokens : null;
  }
}

/** `price_minor × 10^(decimals − 2)`: US cents to token base units (General PRD §11.1). */
export function amountUnitsFor(priceMinor: number, decimals: number): bigint {
  if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) {
    throw new RangeError('priceMinor must be a positive integer');
  }
  if (!Number.isInteger(decimals) || decimals < 2) {
    throw new RangeError('token decimals must be at least 2');
  }
  return BigInt(priceMinor) * 10n ** BigInt(decimals - 2);
}
