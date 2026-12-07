'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import { Button } from '@wordplay/ui';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import type messages from '../../messages/en.json';
import { useProfile } from '../data/profile';
import { queryClient } from '../data/query';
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
    case 'signed_out':
      return (
        <Panel title={labels.signedOutTitle}>
          <p>{labels.signedOutBody}</p>
          <Button onClick={authActions.retry}>{labels.signIn}</Button>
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

const ONBOARDING = '/onboarding';

/**
 * Gate for authenticated routes (MiniPay PRD §4). Outside a wallet → /unsupported; signed
 * in but not onboarded (no nickname, or Terms/Privacy not accepted in their current
 * version) → /onboarding; otherwise renders the page once authenticated.
 */
export function RequireAuth({ labels, children }: { labels: AuthLabels; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <Gate labels={labels}>{children}</Gate>
    </QueryClientProvider>
  );
}

function Gate({ labels, children }: { labels: AuthLabels; children: ReactNode }) {
  const state = useAuthState();
  const router = useRouter();
  const pathname = usePathname();
  const authenticated = state.status === 'authenticated';
  const onOnboarding = pathname === ONBOARDING;
  // The onboarding page loads the profile itself; elsewhere one cached request decides.
  const profile = useProfile({ enabled: authenticated && !onOnboarding });
  const needsOnboarding =
    authenticated &&
    !onOnboarding &&
    (state.player.nickname === null || profile.data?.onboarded === false);
  // If the profile can't load, show the page anyway: it reports its own errors.
  const decided = onOnboarding || profile.data !== undefined || profile.isError;

  useEffect(() => {
    if (state.status === 'unsupported') router.replace('/unsupported');
    else if (needsOnboarding) router.replace(ONBOARDING);
  }, [state.status, needsOnboarding, router]);

  if (authenticated && !needsOnboarding && decided) return <>{children}</>;
  // Signed in but the onboarding check is pending: the default spinner.
  return <AuthScreen state={state} labels={labels} />;
}
