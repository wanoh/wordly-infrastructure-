import { describe, expect, it, vi } from 'vitest';
import {
  ApiFailure,
  AuthFlow,
  WalletFailure,
  type AuthApi,
  type FlowOptions,
  type ProofChallenge,
  type WalletPort,
} from '../src/auth/flow';
import type { Account, AuthState } from '../src/auth/state';

const CHAIN = 11142220;
const ME: Account = { address: '0x1111111111111111111111111111111111111111', chainId: CHAIN };
const OTHER: Account = { address: '0x2222222222222222222222222222222222222222', chainId: CHAIN };
const CONTRACT = '0xabababababababababababababababababababab' as const;
const PLAYER = { handle: 'p_abc', nickname: null };
const TX = `0x${'cd'.repeat(32)}` as const;
const CHALLENGE: ProofChallenge = {
  challengeId: '0190a5c4-0000-7000-8000-000000000001',
  challenge: `0x${'01'.repeat(32)}`,
  contract: CONTRACT,
  chainId: CHAIN,
};

function setup(
  over: {
    wallet?: Partial<WalletPort>;
    api?: Partial<AuthApi>;
    options?: Partial<FlowOptions>;
  } = {},
) {
  const states: AuthState[] = [];
  let onChange: ((a: Account | null) => void) | undefined;
  let clock = 0;
  const wallet: WalletPort = {
    detect: () => 'minipay',
    connect: vi.fn(() => Promise.resolve(ME)),
    prove: vi.fn(() => Promise.resolve(TX)),
    watch: (cb) => {
      onChange = cb;
      return () => undefined;
    },
    ...over.wallet,
  };
  const api: AuthApi = {
    session: vi.fn(() => Promise.resolve({ player: PLAYER, isNewPlayer: true })),
    challenge: vi.fn(() => Promise.resolve(CHALLENGE)),
    complete: vi.fn(() => Promise.resolve()),
    status: vi.fn(() => Promise.resolve({ status: 'confirmed' as const })),
    forgetSession: vi.fn(),
    ...over.api,
  };
  const flow = new AuthFlow((s) => states.push(s), wallet, api, {
    expectedChainId: CHAIN,
    proofContract: () => CONTRACT,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
    ...over.options,
  });
  return { flow, states, wallet, api, change: (a: Account | null) => onChange?.(a) };
}

const statuses = (states: AuthState[]) => states.map((s) => s.status);
const proofRequired = () => Promise.reject(new ApiFailure('proof_required'));

describe('detection and connection (MINI-001, MINI-003)', () => {
  it('signs in automatically inside MiniPay', async () => {
    const { flow, states, api } = setup();
    await flow.start();
    expect(statuses(states)).toEqual([
      'detecting',
      'connecting',
      'connected',
      'authenticating',
      'authenticated',
    ]);
    expect(api.session).toHaveBeenCalledWith(ME);
    expect(flow.state).toMatchObject({
      status: 'authenticated',
      player: PLAYER,
      isNewPlayer: true,
    });
  });

  it('no wallet → unsupported, nothing else is attempted', async () => {
    const { flow, wallet } = setup({ wallet: { detect: () => 'none' } });
    await flow.start();
    expect(flow.state).toEqual({ status: 'unsupported', reason: 'no_wallet' });
    expect(wallet.connect).not.toHaveBeenCalled();
  });

  it('other injected wallets are unsupported unless allowed', async () => {
    const blocked = setup({ wallet: { detect: () => 'injected-other' } });
    await blocked.flow.start();
    expect(blocked.flow.state).toEqual({ status: 'unsupported', reason: 'other_wallet' });
    const allowed = setup({
      wallet: { detect: () => 'injected-other' },
      options: { allowOtherInjected: true },
    });
    await allowed.flow.start();
    expect(allowed.flow.state.status).toBe('authenticated');
  });

  it.each([
    [new WalletFailure('rejected'), 'connect_rejected'],
    [new WalletFailure('unavailable'), 'wallet_unavailable'],
    [new Error('boom'), 'wallet_unavailable'],
  ])('connect failure %o → error %s', async (err, kind) => {
    const { flow } = setup({ wallet: { connect: () => Promise.reject(err) } });
    await flow.start();
    expect(flow.state).toEqual({ status: 'error', kind });
  });

  it('wrong chain → network_mismatch without calling the backend', async () => {
    const { flow, api } = setup({
      wallet: { connect: () => Promise.resolve({ ...ME, chainId: 42220 }) },
    });
    await flow.start();
    expect(flow.state).toMatchObject({
      status: 'network_mismatch',
      chainId: 42220,
      expectedChainId: CHAIN,
    });
    expect(api.session).not.toHaveBeenCalled();
  });
});

describe('backend errors', () => {
  it.each([
    [new ApiFailure('inactive'), { status: 'error', kind: 'account_inactive' }],
    [
      new ApiFailure('rate_limited', 30),
      { status: 'error', kind: 'rate_limited', retryAfterSeconds: 30 },
    ],
    [new ApiFailure('maintenance'), { status: 'error', kind: 'maintenance' }],
    [new ApiFailure('unreachable'), { status: 'error', kind: 'backend_unreachable' }],
    [new ApiFailure('unknown'), { status: 'error', kind: 'unknown' }],
    [new Error('x'), { status: 'error', kind: 'unknown' }],
  ])('%o', async (err, expected) => {
    const { flow } = setup({ api: { session: () => Promise.reject(err) } });
    await flow.start();
    expect(flow.state).toEqual(expected);
  });

  it('backend says wrong chain → network_mismatch', async () => {
    const { flow } = setup({
      api: { session: () => Promise.reject(new ApiFailure('wrong_chain')) },
    });
    await flow.start();
    expect(flow.state.status).toBe('network_mismatch');
  });

  it('retry starts over', async () => {
    const session = vi
      .fn<AuthApi['session']>()
      .mockRejectedValueOnce(new ApiFailure('unreachable'))
      .mockResolvedValueOnce({ player: PLAYER, isNewPlayer: false });
    const { flow } = setup({ api: { session } });
    await flow.start();
    expect(flow.state.status).toBe('error');
    await flow.retry();
    expect(flow.state.status).toBe('authenticated');
  });
});

describe('wallet proof (MINI-011)', () => {
  function proofSetup(api: Partial<AuthApi> = {}, extra: Parameters<typeof setup>[0] = {}) {
    const session = vi
      .fn<AuthApi['session']>()
      .mockImplementationOnce(proofRequired)
      .mockResolvedValue({ player: PLAYER, isNewPlayer: false });
    return setup({ ...extra, api: { session, ...api } });
  }

  it('never sends a transaction without a tap', async () => {
    const { flow, wallet } = proofSetup();
    await flow.start();
    expect(flow.state).toEqual({ status: 'proof_required', ...ME });
    expect(wallet.prove).not.toHaveBeenCalled();
  });

  it('tap → challenge → prove → complete → poll → signed in with one tx', async () => {
    const status = vi
      .fn<AuthApi['status']>()
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'confirmed' });
    const { flow, states, wallet, api } = proofSetup({ status });
    await flow.start();
    await flow.confirmProof();
    expect(statuses(states).slice(-5)).toEqual([
      'proof_sending',
      'proof_confirming',
      'connected',
      'authenticating',
      'authenticated',
    ]);
    expect(states.find((s) => s.status === 'proof_confirming')).toMatchObject({ txHash: TX });
    expect(wallet.prove).toHaveBeenCalledTimes(1);
    expect(wallet.prove).toHaveBeenCalledWith({
      contract: CONTRACT,
      challenge: CHALLENGE.challenge,
      chainId: CHAIN,
    });
    expect(api.complete).toHaveBeenCalledWith({ challengeId: CHALLENGE.challengeId, txHash: TX });
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('confirmProof is ignored outside proof_required (no double send)', async () => {
    const { flow, wallet } = proofSetup();
    await flow.confirmProof();
    await flow.start();
    await Promise.all([flow.confirmProof(), flow.confirmProof()]);
    expect(wallet.prove).toHaveBeenCalledTimes(1);
  });

  it('rejecting in the wallet returns to the proof screen', async () => {
    const { flow } = proofSetup(
      {},
      { wallet: { prove: () => Promise.reject(new WalletFailure('rejected')) } },
    );
    await flow.start();
    await flow.confirmProof();
    expect(flow.state).toEqual({ status: 'proof_required', ...ME, failure: 'rejected' });
  });

  it.each([
    [
      'a contract the bundle does not know',
      {
        challenge: () =>
          Promise.resolve({
            ...CHALLENGE,
            contract: '0x9999999999999999999999999999999999999999' as const,
          }),
      },
    ],
    ['another chain', { challenge: () => Promise.resolve({ ...CHALLENGE, chainId: 42220 }) }],
    [
      'WalletProof unavailable on the backend',
      { challenge: () => Promise.reject(new ApiFailure('chain_unavailable')) },
    ],
  ])('refuses %s', async (_label, api) => {
    const { flow, wallet } = proofSetup(api);
    await flow.start();
    await flow.confirmProof();
    expect(flow.state).toMatchObject({ status: 'proof_required', failure: 'unavailable' });
    expect(wallet.prove).not.toHaveBeenCalled();
  });

  it('refuses when WalletProof is not in the bundled manifest', async () => {
    const { flow, wallet } = proofSetup(
      {},
      {
        options: {
          proofContract: () => {
            throw new Error('not deployed');
          },
        },
      },
    );
    await flow.start();
    await flow.confirmProof();
    expect(flow.state).toMatchObject({ failure: 'unavailable' });
    expect(wallet.prove).not.toHaveBeenCalled();
  });

  it.each([
    ['tx_failed', 'tx_failed'],
    ['proof_mismatch', 'proof_mismatch'],
    ['expired', 'expired'],
    ['something_new', 'tx_failed'],
  ])('server failure %s → %s', async (reason, failure) => {
    const { flow } = proofSetup({ status: () => Promise.resolve({ status: 'failed', reason }) });
    await flow.start();
    await flow.confirmProof();
    expect(flow.state).toMatchObject({ status: 'proof_required', failure });
  });

  it('gives up after the timeout (polling through errors)', async () => {
    const status = vi.fn<AuthApi['status']>(() => Promise.reject(new ApiFailure('unreachable')));
    const { flow } = proofSetup({ status }, { options: { proofTimeoutMs: 20_000 } });
    await flow.start();
    await flow.confirmProof();
    expect(flow.state).toMatchObject({ failure: 'timeout' });
    expect(status.mock.calls.length).toBeGreaterThan(3);
  });

  it('retries submitting the hash through network blips; a conflict means expired', async () => {
    const complete = vi
      .fn<AuthApi['complete']>()
      .mockRejectedValueOnce(new ApiFailure('unreachable'))
      .mockResolvedValueOnce(undefined);
    const ok = proofSetup({ complete });
    await ok.flow.start();
    await ok.flow.confirmProof();
    expect(ok.flow.state.status).toBe('authenticated');
    expect(complete).toHaveBeenCalledTimes(2);

    const conflict = proofSetup({ complete: () => Promise.reject(new ApiFailure('conflict')) });
    await conflict.flow.start();
    await conflict.flow.confirmProof();
    expect(conflict.flow.state).toMatchObject({ failure: 'expired' });
  });

  it('never loops: proof_required again after a confirmed proof is an error', async () => {
    const { flow } = setup({ api: { session: proofRequired } });
    await flow.start();
    await flow.confirmProof();
    expect(flow.state).toEqual({ status: 'error', kind: 'unknown' });
  });
});

describe('account and chain changes', () => {
  it('a new account mid-sign-in wins; the stale result is dropped', async () => {
    let resolveFirst: (v: { player: typeof PLAYER; isNewPlayer: boolean }) => void = () =>
      undefined;
    const session = vi
      .fn<AuthApi['session']>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ player: { handle: 'p_other', nickname: 'Bo' }, isNewPlayer: false });
    const { flow, change, api } = setup({ api: { session } });
    const started = flow.start();
    // Connected and watching; the first session call is still open.
    await vi.waitFor(() => {
      expect(session).toHaveBeenCalledTimes(1);
    });
    change(OTHER);
    await vi.waitFor(() => {
      expect(flow.state).toMatchObject({ status: 'authenticated', address: OTHER.address });
    });
    resolveFirst({ player: PLAYER, isNewPlayer: true });
    await started;
    expect(flow.state).toMatchObject({ address: OTHER.address, player: { handle: 'p_other' } });
    expect(api.forgetSession).toHaveBeenCalledTimes(1);
  });

  it('switching to a wrong chain shows the mismatch; switching back signs in again', async () => {
    const { flow, change, api } = setup();
    await flow.start();
    change({ ...ME, chainId: 42220 });
    expect(flow.state.status).toBe('network_mismatch');
    change(ME);
    await vi.waitFor(() => {
      expect(flow.state.status).toBe('authenticated');
    });
    expect(api.session).toHaveBeenCalledTimes(2);
  });

  it('the same account and chain again is a no-op', async () => {
    const { flow, change, api } = setup();
    await flow.start();
    change({ ...ME, address: ME.address.toUpperCase() as `0x${string}` });
    expect(api.session).toHaveBeenCalledTimes(1);
  });

  it('reauthenticate forgets the session and signs in again (silent re-auth)', async () => {
    const { flow, api } = setup();
    await flow.start();
    await flow.reauthenticate();
    expect(api.forgetSession).toHaveBeenCalledTimes(1);
    expect(api.session).toHaveBeenCalledTimes(2);
    expect(flow.state.status).toBe('authenticated');
  });
});

describe('sign out', () => {
  it('stops watching, drops the session and stays signed out until asked', async () => {
    const unwatch = vi.fn();
    let late: ((a: Account | null) => void) | undefined;
    const { flow, api } = setup({
      wallet: {
        watch: (cb) => {
          late = cb;
          return unwatch;
        },
      },
    });
    await flow.start();
    flow.signOut();
    expect(flow.state).toEqual({ status: 'signed_out' });
    expect(unwatch).toHaveBeenCalledTimes(1);
    expect(api.forgetSession).toHaveBeenCalledTimes(1);
    late?.(OTHER); // an event already queued before unwatch must not sign anyone in
    expect(api.session).toHaveBeenCalledTimes(1);
    await flow.retry();
    expect(flow.state.status).toBe('authenticated');
    expect(api.session).toHaveBeenCalledTimes(2);
  });

  it('a sign-in still in flight does not overwrite signed_out', async () => {
    let resolve: (v: { player: typeof PLAYER; isNewPlayer: boolean }) => void = () => undefined;
    const session = vi.fn<AuthApi['session']>(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const { flow } = setup({ api: { session } });
    const started = flow.start();
    await vi.waitFor(() => {
      expect(session).toHaveBeenCalled();
    });
    flow.signOut();
    resolve({ player: PLAYER, isNewPlayer: false });
    await started;
    expect(flow.state.status).toBe('signed_out');
  });
});
