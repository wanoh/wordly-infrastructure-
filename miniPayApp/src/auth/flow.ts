import type { PlayerSummary } from '@wordplay/schemas';
import type { Account, AuthErrorKind, AuthState, ProofFailure } from './state';

/** Wallet side, implemented with wagmi in `src/wallet` (loaded after first paint). */
export interface WalletPort {
  detect(): 'minipay' | 'injected-other' | 'none';
  connect(): Promise<Account>;
  /** Sends `WalletProof.prove(challenge)`; resolves with the tx hash once broadcast. */
  prove(input: {
    contract: `0x${string}`;
    challenge: `0x${string}`;
    chainId: number;
  }): Promise<`0x${string}`>;
  /** Account or chain changes in the wallet. `null` = disconnected. */
  watch(onChange: (account: Account | null) => void): () => void;
}

/** Normalized wallet failures (see `src/wallet/errors.ts`). */
export class WalletFailure extends Error {
  override readonly name = 'WalletFailure';
  constructor(readonly kind: 'rejected' | 'unavailable' | 'failed') {
    super(kind);
  }
}

export interface ProofChallenge {
  challengeId: string;
  challenge: `0x${string}`;
  contract: `0x${string}`;
  chainId: number;
}

/** Backend side, implemented with `@wordplay/api-client` in `src/wallet/runtime.ts`. */
export interface AuthApi {
  session(account: Account): Promise<{ player: PlayerSummary; isNewPlayer: boolean }>;
  challenge(account: Account): Promise<ProofChallenge>;
  complete(input: { challengeId: string; txHash: `0x${string}` }): Promise<void>;
  status(
    challengeId: string,
  ): Promise<{ status: 'pending' | 'confirmed' | 'failed'; reason?: string | undefined }>;
  /** Drop in-memory session state (CSRF token) before signing in as someone else. */
  forgetSession(): void;
}

/** Normalized backend failures (see `src/wallet/api-errors.ts`). */
export class ApiFailure extends Error {
  override readonly name = 'ApiFailure';
  constructor(
    readonly kind:
      | 'proof_required'
      | 'wrong_chain'
      | 'inactive'
      | 'rate_limited'
      | 'maintenance'
      | 'unreachable'
      | 'chain_unavailable'
      | 'conflict'
      | 'unknown',
    readonly retryAfterSeconds?: number,
  ) {
    super(kind);
  }
}

export interface FlowOptions {
  expectedChainId: number;
  /** Let non-MiniPay injected wallets in (desktop testing only; default false). */
  allowOtherInjected?: boolean;
  /** WalletProof address from the bundled manifest; throws if not deployed (PRD §11). */
  proofContract: (chainId: number) => `0x${string}`;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Poll delays for the proof status, the last one repeats (default 2 s → 5 s). */
  pollDelaysMs?: readonly number[];
  /** Give up waiting for a confirmation after this long (default 6 min). */
  proofTimeoutMs?: number;
}

const FAILURE_REASONS: ReadonlySet<string> = new Set(['expired', 'tx_failed', 'proof_mismatch']);

function errorKind(err: unknown): { kind: AuthErrorKind; retryAfterSeconds?: number } {
  if (err instanceof ApiFailure) {
    switch (err.kind) {
      case 'inactive':
        return { kind: 'account_inactive' };
      case 'rate_limited':
        return err.retryAfterSeconds === undefined
          ? { kind: 'rate_limited' }
          : { kind: 'rate_limited', retryAfterSeconds: err.retryAfterSeconds };
      case 'maintenance':
        return { kind: 'maintenance' };
      case 'unreachable':
        return { kind: 'backend_unreachable' };
      default:
        return { kind: 'unknown' };
    }
  }
  return { kind: 'unknown' };
}

/**
 * Drives the MiniPay auth state machine. Every async step re-checks that it still belongs
 * to the latest run (`#run`), so an account or chain change mid-flight never lets a stale
 * result overwrite the new state. It never sends a transaction on its own: the proof is
 * only sent from `confirmProof()`, which the UI calls on a tap (PRD §3.1).
 */
export class AuthFlow {
  readonly #set: (state: AuthState) => void;
  readonly #wallet: WalletPort;
  readonly #api: AuthApi;
  readonly #options: Required<Omit<FlowOptions, 'allowOtherInjected'>> & {
    allowOtherInjected: boolean;
  };
  #state: AuthState = { status: 'idle' };
  #run = 0;
  #unwatch: (() => void) | undefined;

  constructor(
    set: (state: AuthState) => void,
    wallet: WalletPort,
    api: AuthApi,
    options: FlowOptions,
  ) {
    this.#set = set;
    this.#wallet = wallet;
    this.#api = api;
    this.#options = {
      allowOtherInjected: false,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      pollDelaysMs: [2000, 2000, 3000, 3000, 5000],
      proofTimeoutMs: 6 * 60_000,
      ...options,
    };
  }

  get state(): AuthState {
    return this.#state;
  }

  #update(state: AuthState): void {
    this.#state = state;
    this.#set(state);
  }

  /** Detect, connect and sign in. Safe to call again (e.g. Retry). */
  async start(): Promise<void> {
    const run = ++this.#run;
    this.#update({ status: 'detecting' });
    const env = this.#wallet.detect();
    if (env === 'none' || (env === 'injected-other' && !this.#options.allowOtherInjected)) {
      this.#update({
        status: 'unsupported',
        reason: env === 'none' ? 'no_wallet' : 'other_wallet',
      });
      return;
    }
    this.#update({ status: 'connecting' });
    let account: Account;
    try {
      account = await this.#wallet.connect();
    } catch (err) {
      if (run !== this.#run) return;
      const rejected = err instanceof WalletFailure && err.kind === 'rejected';
      this.#update({ status: 'error', kind: rejected ? 'connect_rejected' : 'wallet_unavailable' });
      return;
    }
    if (run !== this.#run) return;
    this.#unwatch ??= this.#wallet.watch((next) => {
      this.#onWalletChange(next);
    });
    await this.#signIn(account, run);
  }

  /** Retry after an error (or anything else): starts over. */
  retry(): Promise<void> {
    return this.start();
  }

  /** Session expired while using the app (PRD §10: silent re-auth). */
  async reauthenticate(): Promise<void> {
    const s = this.#state;
    if (!('address' in s)) return this.start();
    const run = ++this.#run;
    this.#api.forgetSession();
    await this.#signIn({ address: s.address, chainId: s.chainId }, run);
  }

  /**
   * The player signed out (the caller has already revoked the session). Wallet changes are
   * ignored until `start()`/`retry()`, so the app does not sign straight back in.
   */
  signOut(): void {
    this.stop();
    this.#api.forgetSession();
    this.#update({ status: 'signed_out' });
  }

  stop(): void {
    this.#run++;
    this.#unwatch?.();
    this.#unwatch = undefined;
  }

  #onWalletChange(next: Account | null): void {
    const s = this.#state;
    if (s.status === 'signed_out') return;
    if (next === null) {
      void this.start();
      return;
    }
    if (
      'address' in s &&
      s.address.toLowerCase() === next.address.toLowerCase() &&
      s.chainId === next.chainId
    ) {
      return;
    }
    // PRD §3: account or chain change → drop session state, re-run auth.
    const run = ++this.#run;
    this.#api.forgetSession();
    void this.#signIn(next, run);
  }

  async #signIn(account: Account, run: number): Promise<void> {
    this.#update({ status: 'connected', ...account });
    if (account.chainId !== this.#options.expectedChainId) {
      this.#update({
        status: 'network_mismatch',
        expectedChainId: this.#options.expectedChainId,
        ...account,
      });
      return;
    }
    this.#update({ status: 'authenticating', ...account });
    try {
      const result = await this.#api.session(account);
      if (run !== this.#run) return;
      this.#update({ status: 'authenticated', ...account, ...result });
    } catch (err) {
      if (run !== this.#run) return;
      if (err instanceof ApiFailure && err.kind === 'proof_required') {
        this.#update({ status: 'proof_required', ...account });
      } else if (err instanceof ApiFailure && err.kind === 'wrong_chain') {
        this.#update({
          status: 'network_mismatch',
          expectedChainId: this.#options.expectedChainId,
          ...account,
        });
      } else {
        this.#update({ status: 'error', ...errorKind(err) });
      }
    }
  }

  /** The player tapped "Confirm" on the proof screen. Ignored in any other state. */
  async confirmProof(): Promise<void> {
    const s = this.#state;
    if (s.status !== 'proof_required') return;
    const run = ++this.#run;
    const account: Account = { address: s.address, chainId: s.chainId };
    const fail = (failure: ProofFailure) => {
      if (run === this.#run) this.#update({ status: 'proof_required', ...account, failure });
    };
    this.#update({ status: 'proof_sending', ...account });

    let challenge: ProofChallenge;
    let contract: `0x${string}`;
    try {
      challenge = await this.#api.challenge(account);
      if (run !== this.#run) return;
      contract = this.#options.proofContract(account.chainId);
    } catch (err) {
      if (run !== this.#run) return;
      if (err instanceof ApiFailure && err.kind === 'chain_unavailable') fail('unavailable');
      else if (err instanceof ApiFailure) this.#update({ status: 'error', ...errorKind(err) });
      else fail('unavailable'); // no WalletProof in the bundled manifest
      return;
    }
    // Never send a transaction to an address or chain the bundle does not know (PRD §11).
    if (
      challenge.chainId !== account.chainId ||
      challenge.contract.toLowerCase() !== contract.toLowerCase()
    ) {
      fail('unavailable');
      return;
    }

    let txHash: `0x${string}`;
    try {
      txHash = await this.#wallet.prove({
        contract,
        challenge: challenge.challenge,
        chainId: account.chainId,
      });
    } catch (err) {
      fail(err instanceof WalletFailure && err.kind === 'rejected' ? 'rejected' : 'wallet_error');
      return;
    }
    if (run !== this.#run) return;
    this.#update({ status: 'proof_confirming', ...account, txHash });

    const started = this.#options.now();
    const { sleep, pollDelaysMs, proofTimeoutMs } = this.#options;
    // Submit the hash; network blips are retried (the endpoint is idempotent per tx).
    for (let attempt = 0; ; attempt++) {
      try {
        await this.#api.complete({ challengeId: challenge.challengeId, txHash });
        break;
      } catch (err) {
        if (run !== this.#run) return;
        if (err instanceof ApiFailure && err.kind === 'conflict') {
          fail('expired');
          return;
        }
        if (!(err instanceof ApiFailure && err.kind === 'unreachable') || attempt >= 4) {
          fail('timeout');
          return;
        }
        await sleep(pollDelaysMs[Math.min(attempt, pollDelaysMs.length - 1)] ?? 5000);
        if (run !== this.#run) return;
      }
    }

    for (let poll = 0; ; poll++) {
      if (run !== this.#run) return;
      if (this.#options.now() - started > proofTimeoutMs) {
        fail('timeout');
        return;
      }
      await sleep(pollDelaysMs[Math.min(poll, pollDelaysMs.length - 1)] ?? 5000);
      if (run !== this.#run) return;
      let result: { status: 'pending' | 'confirmed' | 'failed'; reason?: string | undefined };
      try {
        result = await this.#api.status(challenge.challengeId);
      } catch {
        continue; // keep polling through blips until the timeout
      }
      if (run !== this.#run) return;
      if (result.status === 'confirmed') break;
      if (result.status === 'failed') {
        fail(
          result.reason !== undefined && FAILURE_REASONS.has(result.reason)
            ? (result.reason as ProofFailure)
            : 'tx_failed',
        );
        return;
      }
    }

    // The device is now verified: the same call that asked for a proof now succeeds.
    await this.#signIn(account, run);
    if (run === this.#run && this.#state.status === 'proof_required') {
      this.#update({ status: 'error', kind: 'unknown' }); // never loop back into a proof
    }
  }
}
