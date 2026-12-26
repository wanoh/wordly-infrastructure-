'use client';

import { ApiError } from '@wordplay/api-client';
import type { PurchaseOrderView } from '@wordplay/schemas';
import { Button, buttonClasses, fill, formatPriceMinor, useHydrated } from '@wordplay/ui';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type messages from '../../messages/en.json';
import { api } from '../api/client';
import { WalletFailure } from '../auth/flow';
import { useAuthState } from '../auth/store';
import { queryClient } from '../data/query';
import { refreshAfterPurchase, shopKeys } from '../data/shop';
import { refreshPass, usePlans } from '../data/subscriptions';
import { segmentAt } from '../lib/path-segment';
import { paymentWallet } from '../wallet/runtime';
import {
  canPay,
  checkOrder,
  checkoutStage,
  explorerTxUrl,
  formatTokenAmount,
  isTerminal,
  pollDelayMs,
  POLL_GIVE_UP_MS,
  type OrderProblem,
  type WalletStep,
} from './model';
import { addPending, endAttempt, pendingFor, takeAutopay } from './storage';
import { dropPending, localStore, submitHash } from './submit';

export type CheckoutLabels = (typeof messages)['checkout'];
type Problem = OrderProblem | 'wallet_unavailable' | 'unreachable' | 'unknown';

const EXPECTED_CHAIN_ID = Number(process.env.NEXT_PUBLIC_CHAIN_ID);
const EXPLORER_TX_URL = process.env.NEXT_PUBLIC_EXPLORER_TX_URL;
/** An unpaid order is re-read now and then so expiry shows without a reload. */
const IDLE_REFRESH_MS = 15_000;

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** `/checkout/[orderId]` (MiniPay PRD §7): send the transfer, then follow the order. */
export function CheckoutScreen({ labels }: { labels: CheckoutLabels }) {
  // Static export: the id is read from the real URL after hydration (path-segment.ts).
  const pathname = usePathname();
  const hydrated = useHydrated();
  const orderId = hydrated ? segmentAt(pathname, 1) : null;
  if (orderId === null) {
    return (
      <p role="status" className="text-ink-muted">
        {labels.loading}
      </p>
    );
  }
  return <Checkout key={orderId} orderId={orderId} labels={labels} />;
}

function Checkout({ orderId, labels }: { orderId: string; labels: CheckoutLabels }) {
  const auth = useAuthState();
  const account = 'address' in auth ? { address: auth.address, chainId: auth.chainId } : undefined;
  const [step, setStep] = useState<WalletStep>('idle');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [localHash, setLocalHash] = useState<`0x${string}` | null>(() => {
    const storage = localStore();
    return storage ? (pendingFor(storage, orderId)?.txHash ?? null) : null;
  });
  const [pollStartedAt, setPollStartedAt] = useState<number | null>(null);
  const [gaveUp, setGaveUp] = useState(false);
  // The server answered our hash with a 4xx while the order is still unpaid: never pay
  // again from here (the money may be out); support resolves it from the hash.
  const [hashRefused, setHashRefused] = useState(false);

  const plans = usePlans();
  const order = useQuery({
    queryKey: shopKeys.order(orderId),
    queryFn: () => api().getPurchase({ params: { orderId } }),
    staleTime: 0,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === undefined || isTerminal(status) || gaveUp) return false;
      if (status === 'created' && localHash === null) return IDLE_REFRESH_MS;
      if (pollStartedAt === null) return 2_000;
      return pollDelayMs(Date.now() - pollStartedAt) ?? false;
    },
  });
  const status = order.data?.status;
  const isPass = order.data?.plan !== undefined;
  const stage = status === undefined ? null : checkoutStage(status, step, localHash);
  const waiting = stage === 'submitted' || stage === 'confirming' || stage === 'broadcasting';

  // Polling starts once a payment is out; after 5 minutes it stops (PRD §7).
  useEffect(() => {
    if (waiting && pollStartedAt === null) setPollStartedAt(Date.now());
  }, [waiting, pollStartedAt]);
  useEffect(() => {
    if (pollStartedAt === null || gaveUp) return;
    const timer = setTimeout(
      () => {
        setGaveUp(true);
      },
      Math.max(0, POLL_GIVE_UP_MS - (Date.now() - pollStartedAt)),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [pollStartedAt, gaveUp]);

  // A hash the server hasn't taken yet is offered again with every poll.
  const updatedAt = order.dataUpdatedAt;
  useEffect(() => {
    if (status !== 'created' || localHash === null || step === 'broadcasting' || hashRefused) {
      return;
    }
    void submitHash(api(), { orderId, txHash: localHash }).then((result) => {
      if (result.outcome !== 'done') return;
      dropPending(orderId);
      if (result.order) queryClient.setQueryData(shopKeys.order(orderId), result.order);
      else setHashRefused(true);
    });
  }, [updatedAt, status, localHash, orderId, step, hashRefused]);

  // The server decided: end the purchase attempt; gems moved, so reread balances.
  const settled = useRef(false);
  useEffect(() => {
    if (status === undefined || !isTerminal(status) || settled.current) return;
    settled.current = true;
    const storage = session();
    if (storage) endAttempt(storage, orderId);
    dropPending(orderId);
    if (status === 'fulfilled') {
      refreshAfterPurchase();
      if (isPass) refreshPass();
    }
  }, [status, orderId, isPass]);

  const pay = useCallback(
    async (current: PurchaseOrderView) => {
      setProblem(null);
      const wallet = paymentWallet();
      if (!wallet || !account) {
        setProblem('wallet_unavailable');
        return;
      }
      let options;
      try {
        options = await queryClient.query({
          queryKey: shopKeys.paymentOptions,
          queryFn: () => api().getPaymentOptions({ query: { channel: 'minipay' } }),
          staleTime: 60_000,
        });
      } catch {
        setProblem('unreachable');
        return;
      }
      const mismatch = checkOrder(current, options, {
        chainId: EXPECTED_CHAIN_ID,
        wallet: account,
      });
      if (mismatch !== null) {
        setProblem(mismatch);
        return;
      }

      setStep('awaiting_wallet');
      let hash: `0x${string}`;
      try {
        hash = await wallet.sendErc20Transfer({
          token: {
            symbol: current.token.symbol,
            address: current.token.address,
            decimals: current.token.decimals,
            ...(current.token.feeCurrency !== undefined && {
              feeCurrency: current.token.feeCurrency,
            }),
          },
          to: current.to,
          amountUnits: BigInt(current.amountUnits),
        });
      } catch (err) {
        // Rejected in MiniPay: "Payment cancelled"; the order stays payable until expiry.
        setStep(err instanceof WalletFailure && err.kind === 'rejected' ? 'cancelled' : 'failed');
        return;
      }

      // The transfer is out: queue the hash first so it survives the app closing.
      setStep('broadcasting');
      const storage = localStore();
      if (storage) addPending(storage, { orderId: current.orderId, txHash: hash });
      const result = await submitHash(api(), { orderId: current.orderId, txHash: hash });
      if (result.outcome === 'done') dropPending(current.orderId);
      if (result.order) queryClient.setQueryData(shopKeys.order(current.orderId), result.order);
      else void order.refetch();
      if (result.outcome === 'done' && result.order === null) setHashRefused(true);
      setLocalHash(hash);
      setStep('idle');
    },
    [account, order],
  );

  // Arriving from the shop's Pay button: open MiniPay once, without a second tap.
  const autopayed = useRef(false);
  useEffect(() => {
    if (autopayed.current || stage !== 'ready' || !order.data) return;
    autopayed.current = true;
    const storage = session();
    if (storage && takeAutopay(storage, orderId)) void pay(order.data);
  }, [stage, order.data, orderId, pay]);

  if (order.isPending) {
    return (
      <p role="status" className="text-ink-muted">
        {labels.loading}
      </p>
    );
  }
  if (order.isError) {
    const notFound = order.error instanceof ApiError && order.error.status === 404;
    return (
      <div role="alert" className="flex flex-col items-start gap-3">
        <p>{notFound ? labels.notFound : labels.loadError}</p>
        {!notFound && (
          <Button
            variant="secondary"
            onClick={() => {
              void order.refetch();
            }}
          >
            {labels.retry}
          </Button>
        )}
        <Link href="/shop" className={buttonClasses({ variant: 'ghost' })}>
          {labels.toShop}
        </Link>
      </div>
    );
  }

  const o = order.data;
  const shownStage = stage ?? 'ready';
  // Pass orders (M6-4) come from /plans; gem packs from the shop.
  const pass = o.plan;
  const passName = pass
    ? (plans.data?.plans.find((p) => p.planId === pass.planId)?.name ?? pass.planId)
    : '';
  const back = pass
    ? { href: '/plans' as const, label: labels.toPlans }
    : { href: '/shop' as const, label: labels.toShop };
  const stageText =
    pass && shownStage === 'fulfilled'
      ? fill(labels.stagePassFulfilled, { plan: passName })
      : pass && shownStage === 'expired'
        ? labels.stagePassExpired
        : fill(labels.stage[shownStage], { gems: o.gems ?? '' });
  const amount = formatTokenAmount(BigInt(o.amountUnits), o.token.decimals);
  const hash = o.txHash ?? localHash;
  const explorer = hash === null ? null : explorerTxUrl(EXPLORER_TX_URL, hash);
  const needsSupport =
    shownStage === 'review' ||
    shownStage === 'failed' ||
    (!isTerminal(o.status) && (gaveUp || hashRefused));

  return (
    <div className="flex flex-col gap-4 pb-4">
      <header className="flex items-center gap-2">
        <Link
          href={back.href}
          className={buttonClasses({ variant: 'ghost', className: 'px-2' })}
          aria-label={back.label}
        >
          <span aria-hidden="true">←</span>
        </Link>
        <h1 className="text-2xl font-bold">{labels.title}</h1>
      </header>

      <section className="flex flex-col gap-2 rounded-card bg-surface p-5 shadow-sm">
        {o.gems !== undefined && (
          <p className="text-lg font-semibold">{fill(labels.gems, { gems: o.gems })}</p>
        )}
        {pass && (
          <p className="text-lg font-semibold">
            {fill(labels.pass, { plan: passName, days: pass.periodDays })}
          </p>
        )}
        <p className="flex justify-between">
          <span className="text-ink-muted">{labels.price}</span>
          <data value={String(o.priceMinor)}>{formatPriceMinor(o.priceMinor)}</data>
        </p>
        <p className="flex justify-between">
          <span className="text-ink-muted">{labels.amount}</span>
          <span className="font-medium">
            {amount} {o.token.symbol}
          </span>
        </p>
        <p className="text-sm text-ink-muted">{labels.networkFee}</p>
      </section>

      <p role="status" aria-live="polite" data-testid="checkout-stage" data-stage={shownStage}>
        {stageText}
      </p>

      {problem !== null && (
        <p role="alert" className="text-danger">
          {labels.problems[problem]}
        </p>
      )}

      {hash !== null && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-ink-muted">{labels.transaction}</span>
          <code title={hash} className="font-mono">
            {`${hash.slice(0, 10)}…${hash.slice(-8)}`}
          </code>
          {explorer !== null && (
            <a
              href={explorer}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-touch items-center text-brand underline"
            >
              {labels.viewOnExplorer}
            </a>
          )}
        </p>
      )}

      {!isTerminal(o.status) && (gaveUp || hashRefused) && <p>{labels.background}</p>}

      {canPay(shownStage) && (
        <Button
          className="min-h-touch"
          onClick={() => {
            void pay(o);
          }}
        >
          {shownStage === 'ready'
            ? fill(labels.pay, { amount, symbol: o.token.symbol })
            : labels.payAgain}
        </Button>
      )}

      {needsSupport && (
        <Link
          href="/support"
          className={buttonClasses({ variant: 'secondary', className: 'min-h-touch' })}
        >
          {labels.support}
        </Link>
      )}

      {(isTerminal(o.status) || gaveUp) && (
        <div className="flex gap-2">
          <Link
            href={back.href}
            className={buttonClasses({ variant: 'secondary', className: 'min-h-touch flex-1' })}
          >
            {back.label}
          </Link>
          <Link
            href="/home"
            className={buttonClasses({ variant: 'ghost', className: 'min-h-touch flex-1' })}
          >
            {labels.toHome}
          </Link>
        </div>
      )}
    </div>
  );
}
