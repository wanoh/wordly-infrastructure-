'use client';

import { Button } from '@wordplay/ui';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import type messages from '../../messages/en.json';
import { authActions } from './loader';
import type { AuthState } from './state';
import { useAuthState } from './store';

export type AuthLabels = (typeof messages)['auth'];

function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div role="status" className="flex flex-col items-center gap-4 py-12 text-center">
      {title && <h1 className="text-2xl font-bold">{title}</h1>}
      {children}
    </div>
  );
}

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="size-8 rounded-full border-4 border-line border-t-brand motion-safe:animate-spin"
    />
  );
}

/** What the player sees while not (yet) signed in. Never a "Connect wallet" button. */
export function AuthScreen({ state, labels }: { state: AuthState; labels: AuthLabels }) {
  switch (state.status) {
    case 'network_mismatch':
      return (
        <Panel title={labels.networkTitle}>
          <p>{state.expectedChainId === 42220 ? labels.networkMainnet : labels.networkTestnet}</p>
        </Panel>
      );
    case 'proof_required':
      return (
        <Panel title={labels.proofTitle}>
          <p>{labels.proofBody}</p>
          {state.failure && (
            <p role="alert" className="text-danger">
              {labels.proofFailures[state.failure]}
            </p>
          )}
          <Button block onClick={authActions.confirmProof} data-testid="proof-confirm">
            {labels.proofConfirm}
          </Button>
        </Panel>
      );
    case 'proof_sending':
      return (
        <Panel title={labels.proofTitle}>
          <Spinner />
          <p>{labels.proofSending}</p>
        </Panel>
      );
    case 'proof_confirming':
      return (
        <Panel title={labels.proofTitle}>
          <Spinner />
          <p>{labels.proofConfirming}</p>
          {/* PRD §1.10: show the transaction hash while it confirms. */}
          <p className="max-w-full text-sm text-ink-muted">
            {labels.proofTx}:{' '}
            <span className="font-mono break-all select-all" data-testid="proof-tx">
              {state.txHash}
            </span>
          </p>
        </Panel>
      );
    case 'error':
      return (
        <Panel>
          <p role="alert">{labels.errors[state.kind]}</p>
          <Button onClick={authActions.retry}>{labels.retry}</Button>
        </Panel>
      );
    default:
      return (
        <Panel>
          <Spinner />
          <p>{labels.connecting}</p>
        </Panel>
      );
  }
}

/**
 * Gate for authenticated routes (MiniPay PRD §4). Outside a wallet → /unsupported; signed
 * in without a nickname → /onboarding; otherwise renders the page once authenticated.
 */
export function RequireAuth({ labels, children }: { labels: AuthLabels; children: ReactNode }) {
  const state = useAuthState();
  const router = useRouter();
  const pathname = usePathname();
  const needsOnboarding =
    state.status === 'authenticated' &&
    state.player.nickname === null &&
    pathname !== '/onboarding';

  useEffect(() => {
    if (state.status === 'unsupported') router.replace('/unsupported');
    else if (needsOnboarding) router.replace('/onboarding');
  }, [state.status, needsOnboarding, router]);

  if (state.status === 'authenticated' && !needsOnboarding) return <>{children}</>;
  return <AuthScreen state={state} labels={labels} />;
}
