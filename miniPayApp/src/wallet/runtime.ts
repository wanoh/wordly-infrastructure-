import { getDeployment, isSupportedChainId } from '@wordplay/contracts';
import { api, setUnauthenticatedHandler } from '../api/client';
import { track } from '../analytics/track';
import { AuthFlow, type AuthApi } from '../auth/flow';
import type { AuthState } from '../auth/state';
import { authStore, setAuthControls } from '../auth/store';
import { MiniPayWalletAdapter } from './adapter';
import { mapped } from './api-errors';

let flow: AuthFlow | undefined;
let wallet: MiniPayWalletAdapter | undefined;

/**
 * The wallet the auth flow connected (checkout reads balances and sends the transfer
 * through it). Undefined before `startAuth` ran, i.e. outside MiniPay.
 */
export function paymentWallet(): MiniPayWalletAdapter | undefined {
  return wallet;
}

function supported(chainId: number) {
  if (!isSupportedChainId(chainId)) throw new Error('unsupported chain');
  return chainId;
}

/** Counts outcomes for the PRD metrics (wallet-connect success, proof completion). */
function report(prev: AuthState, next: AuthState): void {
  if (next.status === prev.status && next.status !== 'proof_required') return;
  switch (next.status) {
    case 'authenticated':
      if (prev.status === 'authenticating')
        track({ name: 'auth_result', props: { result: 'authenticated' } });
      return;
    case 'unsupported':
      track({ name: 'auth_result', props: { result: 'unsupported', detail: next.reason } });
      return;
    case 'network_mismatch':
      track({ name: 'auth_result', props: { result: 'network_mismatch' } });
      return;
    case 'error':
      track({ name: 'auth_result', props: { result: 'error', detail: next.kind } });
      return;
    case 'proof_required':
      if (next.failure) track({ name: 'proof_result', props: { result: next.failure } });
      else if (prev.status === 'authenticating')
        track({ name: 'auth_result', props: { result: 'proof_required' } });
      return;
    default:
      if (next.status === 'connected' && prev.status === 'proof_confirming') {
        track({ name: 'proof_result', props: { result: 'confirmed' } });
      }
  }
}

/** Wires wagmi + the API client into the auth flow and starts it (once). */
export function startAuth(): void {
  if (flow) return;
  const client = api();
  const authApi: AuthApi = {
    session: (account) =>
      mapped(() =>
        client.miniPaySession({
          body: { address: account.address, chainId: supported(account.chainId) },
        }),
      ),
    challenge: (account) =>
      mapped(() =>
        client.proofChallenge({
          body: {
            address: account.address,
            chainId: supported(account.chainId),
            purpose: 'device_proof',
          },
        }),
      ),
    complete: (input) => mapped(() => client.proofComplete({ body: input }).then(() => undefined)),
    status: (challengeId) => mapped(() => client.proofStatus({ params: { challengeId } })),
    forgetSession: () => {
      client.clearCsrfToken();
    },
  };
  const feeCurrency = process.env.NEXT_PUBLIC_PROOF_FEE_CURRENCY;
  const adapter = new MiniPayWalletAdapter(
    feeCurrency && /^0x[0-9a-fA-F]{40}$/u.test(feeCurrency)
      ? { feeCurrency: feeCurrency.toLowerCase() as `0x${string}` }
      : {},
  );
  wallet = adapter;
  let previous = authStore.get();
  const current = new AuthFlow(
    (state) => {
      report(previous, state);
      previous = state;
      authStore.set(state);
    },
    adapter,
    authApi,
    {
      expectedChainId: Number(process.env.NEXT_PUBLIC_CHAIN_ID),
      allowOtherInjected: process.env.NEXT_PUBLIC_ALLOW_INJECTED_WALLETS === 'true',
      // Only the bundled manifest decides where a proof may be sent (PRD §11).
      proofContract: (chainId) => getDeployment(chainId, 'WalletProof').address,
    },
  );
  flow = current;
  setAuthControls({
    retry: () => void current.retry(),
    confirmProof: () => void current.confirmProof(),
    reauthenticate: () => void current.reauthenticate(),
    signOut: async () => {
      // Best effort: if the request fails the cookie session simply expires; the player is
      // signed out on this device either way.
      await client.logout().catch(() => undefined);
      current.signOut();
    },
  });
  setUnauthenticatedHandler(() => {
    if (current.state.status === 'authenticated') void current.reauthenticate();
  });
  void current.start();
}
