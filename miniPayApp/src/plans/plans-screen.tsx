'use client';

import { ApiError, NetworkError, newIdempotencyKey } from '@wordplay/api-client';
import {
  quoteAmountUnits,
  type MySubscriptionView,
  type PaymentTokenView,
  type PlanId,
  type PlanVersionView,
  type SubscriptionCheckoutResponse,
} from '@wordplay/schemas';
import {
  Button,
  buttonClasses,
  fill,
  formatPriceMinor,
  PlanCard,
  Sheet,
  ToastProvider,
  useToast,
} from '@wordplay/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { QueryClientProvider } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api } from '../api/client';
import { useAuthState } from '../auth/store';
import { formatTokenAmount, pickToken } from '../checkout/model';
import { attemptKey, linkAttempt, requestAutopay } from '../checkout/storage';
import { TokenChoice } from '../checkout/token-choice';
import { queryClient } from '../data/query';
import { shopKeys, usePaymentOptions, useWalletBalances } from '../data/shop';
import { refreshPass, subscriptionKeys, useMySubscription, usePlans } from '../data/subscriptions';
import {
  dateFormat,
  displayPrice,
  featureLines,
  passLine,
  planAction,
  previewLine,
  queuedLines,
  type DateFormat,
  type PlansLabels,
} from './model';

type Problem = keyof PlansLabels['problems'];

function problemOf(err: unknown): Problem {
  if (err instanceof NetworkError) return 'unreachable';
  if (!(err instanceof ApiError)) return 'unknown';
  switch (err.code) {
    case 'RATE_LIMITED':
      return 'rate_limited';
    case 'CHAIN_UNAVAILABLE':
      return 'chain_unavailable';
    case 'MAINTENANCE':
      return 'maintenance';
    case 'NOT_FOUND':
      return 'not_on_sale';
    case 'CONFLICT':
      return err.details?.['reason'] === 'queue_full' ? 'queue_full' : 'unknown';
    default:
      return 'unknown';
  }
}

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * `/plans` (MiniPay PRD §4, §8): the comparison from the API, the player's pass and what is
 * queued, the renewal banner, "Stop reminders" and a refund request. Public: buying needs
 * a MiniPay session.
 */
export function PlansScreen({ labels, locale }: { labels: PlansLabels; locale: string }) {
  // A public route: outside the sign-in gate, so it brings its own query provider.
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Plans labels={labels} locale={locale} />
      </ToastProvider>
    </QueryClientProvider>
  );
}

function Plans({ labels, locale }: { labels: PlansLabels; locale: string }) {
  const auth = useAuthState();
  const signedIn = auth.status === 'authenticated';
  // Auto-connect is still running: no "open in MiniPay" hint until it has failed.
  const signInFailed = auth.status === 'unsupported' || auth.status === 'error';
  const plans = usePlans();
  const me = useMySubscription({ enabled: signedIn });
  const [buying, setBuying] = useState<PlanVersionView | null>(null);
  const date = dateFormat(locale);
  const list = plans.data?.plans ?? [];
  const planName = (id: PlanId) => list.find((p) => p.planId === id)?.name ?? id;

  return (
    <div className="flex flex-col gap-4 pb-4">
      <header className="flex items-center gap-2">
        <Link
          href="/home"
          className={buttonClasses({ variant: 'ghost', className: 'px-2' })}
          aria-label={labels.back}
        >
          <span aria-hidden="true">←</span>
        </Link>
        <h1 className="flex-1 text-2xl font-bold">{labels.title}</h1>
      </header>

      {me.data?.renewalReminder && (
        <RenewalBanner
          labels={labels}
          me={me.data}
          planName={planName}
          date={date}
          onRenew={(planId) => {
            const plan = list.find((p) => p.planId === planId);
            if (plan?.purchasable) setBuying(plan);
          }}
        />
      )}

      {signedIn && me.data && (
        <PassCard labels={labels} me={me.data} planName={planName} date={date} />
      )}

      {plans.isPending ? (
        <p role="status" className="text-ink-muted">
          {labels.loading}
        </p>
      ) : plans.isError ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p>{labels.loadError}</p>
          <Button
            variant="secondary"
            onClick={() => {
              void plans.refetch();
            }}
          >
            {labels.retry}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3" data-testid="plan-list">
          {list.map((plan) => (
            <PlanEntry
              key={plan.planVersionId}
              labels={labels}
              locale={locale}
              plan={plan}
              plans={list}
              me={me.data}
              signedIn={signedIn}
              signInFailed={signInFailed}
              onBuy={() => {
                setBuying(plan);
              }}
            />
          ))}
        </div>
      )}

      {buying && (
        <BuySheet
          key={buying.planVersionId}
          labels={labels}
          plan={buying}
          planName={planName}
          date={date}
          onClose={() => {
            setBuying(null);
          }}
        />
      )}
    </div>
  );
}

function PlanEntry({
  labels,
  locale,
  plan,
  plans,
  me,
  signedIn,
  signInFailed,
  onBuy,
}: {
  labels: PlansLabels;
  locale: string;
  plan: PlanVersionView;
  plans: readonly PlanVersionView[];
  me: MySubscriptionView | undefined;
  signedIn: boolean;
  signInFailed: boolean;
  onBuy: () => void;
}) {
  const action = planAction(plan, plans, me, signedIn);
  const current = (me?.plan ?? 'explorer') === plan.planId;
  const values = { plan: plan.name, days: plan.periodDays ?? 0 };
  const cta =
    action.kind === 'buy' ||
    action.kind === 'renew' ||
    action.kind === 'upgrade' ||
    action.kind === 'downgrade' ? (
      <Button className="min-h-touch w-full" onClick={onBuy}>
        {fill(labels.action[action.kind], values)}
      </Button>
    ) : action.kind === 'sign_in' && signInFailed ? (
      <p className="text-sm text-ink-muted">{labels.action.signIn}</p>
    ) : null;
  return (
    <PlanCard
      name={plan.name}
      priceMinor={displayPrice(plan)}
      {...(plan.periodDays !== null &&
        plan.planId !== 'explorer' && {
          periodLabel: fill(labels.period, { days: plan.periodDays }),
        })}
      features={featureLines(plan.features, labels.features)}
      {...(current && { badge: labels.current })}
      highlighted={current}
      freeLabel={labels.free}
      unavailableLabel={labels.comingSoon}
      locale={locale}
      action={cta}
    />
  );
}

function RenewalBanner({
  labels,
  me,
  planName,
  date,
  onRenew,
}: {
  labels: PlansLabels;
  me: MySubscriptionView;
  planName: (id: PlanId) => string;
  date: DateFormat;
  onRenew: (planId: PlanId) => void;
}) {
  const reminder = me.renewalReminder;
  const stop = useStopReminders(labels);
  if (reminder === null) return null;
  return (
    <section
      role="status"
      aria-labelledby="renewal-title"
      className="flex flex-col gap-2 rounded-card border-2 border-brand bg-surface p-4"
      data-testid="renewal-banner"
    >
      <h2 id="renewal-title" className="font-bold">
        {fill(labels.banner.title, {
          plan: planName(reminder.planId),
          date: date(reminder.periodEnd),
        })}
      </h2>
      <p className="text-sm">{labels.banner.body}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-touch"
          onClick={() => {
            onRenew(reminder.planId);
          }}
        >
          {labels.banner.renew}
        </Button>
        <Button
          variant="secondary"
          className="min-h-touch"
          disabled={stop.busy}
          onClick={() => void stop.run()}
        >
          {labels.banner.stop}
        </Button>
      </div>
    </section>
  );
}

function useStopReminders(labels: PlansLabels) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const view = await api().stopReminders({});
      queryClient.setQueryData(subscriptionKeys.mine, view);
      toast.show(labels.pass.stopped, { tone: 'success' });
    } catch (err) {
      toast.show(labels.problems[problemOf(err)], { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}

function PassCard({
  labels,
  me,
  planName,
  date,
}: {
  labels: PlansLabels;
  me: MySubscriptionView;
  planName: (id: PlanId) => string;
  date: DateFormat;
}) {
  const t = labels.pass;
  const stop = useStopReminders(labels);
  const [refunding, setRefunding] = useState(false);
  const line = passLine(me, t, planName, date);
  const queued = queuedLines(me, t, planName, date);
  const hasPass = line !== null;
  const refund = me.refundRequest;
  return (
    <section
      aria-labelledby="pass-title"
      className="flex flex-col gap-3 rounded-card bg-surface p-5 shadow-sm"
      data-testid="my-pass"
    >
      <h2 id="pass-title" className="text-lg font-bold">
        {t.title}
      </h2>
      <p>{line ?? t.none}</p>
      {queued.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{t.queuedTitle}</h3>
          <ul className="flex flex-col gap-1 text-sm" data-testid="queued-periods">
            {queued.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-sm text-ink-muted">{t.noAutoRenew}</p>
      {hasPass && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 text-sm">{me.remindersEnabled ? t.remindersOn : t.remindersOff}</p>
          {me.remindersEnabled && (
            <Button
              variant="secondary"
              className="min-h-touch"
              disabled={stop.busy}
              onClick={() => void stop.run()}
            >
              {stop.busy ? t.stopping : t.stopReminders}
            </Button>
          )}
        </div>
      )}
      {refund ? (
        <p className="text-sm" data-testid="refund-status">
          {fill(t.refund[refund.status], { date: date(refund.requestedAt) })}
        </p>
      ) : (
        hasPass && (
          <button
            type="button"
            className="inline-flex min-h-touch items-center self-start font-medium text-brand underline underline-offset-4"
            onClick={() => {
              setRefunding(true);
            }}
          >
            {t.refundLink}
          </button>
        )
      )}
      {refunding && (
        <RefundSheet
          labels={labels}
          onClose={() => {
            setRefunding(false);
          }}
        />
      )}
    </section>
  );
}

function RefundSheet({ labels, onClose }: { labels: PlansLabels; onClose: () => void }) {
  const t = labels.refundSheet;
  const toast = useToast();
  const id = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = reason.trim().length >= 3;

  async function send() {
    setBusy(true);
    try {
      await api().requestPassRefund({ body: { reason: reason.trim() } });
      refreshPass();
      toast.show(t.sent, { tone: 'success' });
      onClose();
    } catch (err) {
      const problem: Problem =
        err instanceof ApiError && err.code === 'CONFLICT'
          ? 'refund_open'
          : err instanceof ApiError && err.code === 'NOT_FOUND'
            ? 'no_pass'
            : problemOf(err);
      toast.show(labels.problems[problem], { tone: 'error' });
      setBusy(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={t.title} closeLabel={t.close}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) void send();
        }}
      >
        <p>{t.body}</p>
        <label htmlFor={id} className="text-sm font-medium">
          {t.reason}
        </label>
        <textarea
          id={id}
          value={reason}
          maxLength={500}
          rows={4}
          onChange={(e) => {
            setReason(e.target.value);
          }}
          className="rounded-card border border-line bg-surface p-3"
        />
        <Button type="submit" className="min-h-touch" disabled={!valid || busy}>
          {busy ? t.sending : t.submit}
        </Button>
      </form>
    </Sheet>
  );
}

/** Token choice, then the server's preview of what the pass will do, then checkout. */
function BuySheet({
  labels,
  plan,
  planName,
  date,
  onClose,
}: {
  labels: PlansLabels;
  plan: PlanVersionView;
  planName: (id: PlanId) => string;
  date: DateFormat;
  onClose: () => void;
}) {
  const t = labels.sheet;
  const router = useRouter();
  const toast = useToast();
  const auth = useAuthState();
  const address = 'address' in auth ? auth.address : undefined;
  const options = usePaymentOptions();
  const tokens = options.data?.tokens ?? [];
  const balances = useWalletBalances(address, tokens);
  const [choice, setChoice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [quote, setQuote] = useState<SubscriptionCheckoutResponse | null>(null);
  const price = plan.priceMinor ?? 0;

  const preselected = pickToken(tokens, balances.data, price);
  const token =
    tokens.find((x) => x.symbol === choice) ??
    preselected ??
    (balances.isError ? tokens[0] : undefined);
  const payable = options.data !== undefined && options.data.treasury !== null && tokens.length > 0;
  const noneAffordable = balances.isSuccess && preselected === null;
  const productKey = `plan:${plan.planVersionId}`;

  async function review(selected: PaymentTokenView) {
    setBusy(true);
    const storage = session();
    const key =
      storage === null
        ? newIdempotencyKey()
        : attemptKey(storage, productKey, selected.symbol, newIdempotencyKey);
    try {
      const result = await api().subscriptionCheckout({
        body: { planVersionId: plan.planVersionId, tokenSymbol: selected.symbol },
        idempotencyKey: key,
      });
      queryClient.setQueryData(shopKeys.order(result.order.orderId), result.order);
      if (storage) linkAttempt(storage, result.order.orderId, productKey, selected.symbol);
      setQuote(result);
    } catch (err) {
      toast.show(labels.problems[problemOf(err)], { tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  function toCheckout(orderId: string) {
    const storage = session();
    if (storage) requestAutopay(storage, orderId);
    router.push(`/checkout/${orderId}`);
  }

  return (
    <Sheet open onClose={onClose} title={fill(t.title, { plan: plan.name })} closeLabel={t.close}>
      <div className="flex flex-col gap-4">
        <p className="flex items-center justify-between">
          <span className="text-ink-muted">{t.price}</span>
          <data value={String(price)} className="font-semibold">
            {formatPriceMinor(price)}
          </data>
        </p>
        {plan.periodDays !== null && (
          <p className="text-sm text-ink-muted">{fill(labels.period, { days: plan.periodDays })}</p>
        )}

        {quote ? (
          <div className="flex flex-col gap-3" data-testid="pass-preview">
            <h3 className="font-semibold">{t.previewTitle}</h3>
            <p data-effect={quote.preview.effect}>
              {previewLine(quote.preview, plan.periodDays ?? 0, t.effect, planName, date)}
            </p>
            <p className="text-sm text-ink-muted">{t.previewNote}</p>
            <Button
              className="min-h-touch"
              onClick={() => {
                toCheckout(quote.order.orderId);
              }}
            >
              {fill(t.pay, {
                amount: formatTokenAmount(
                  BigInt(quote.order.amountUnits),
                  quote.order.token.decimals,
                ),
                symbol: quote.order.token.symbol,
              })}
            </Button>
          </div>
        ) : (
          <>
            {options.isPending && (
              <p role="status" className="text-ink-muted">
                {labels.loading}
              </p>
            )}
            {(options.isError || (options.data && !payable)) && (
              <p role="alert">
                {options.isError ? labels.problems[problemOf(options.error)] : t.unavailable}
              </p>
            )}
            {payable && (
              <TokenChoice
                labels={t}
                tokens={tokens}
                priceMinor={price}
                balances={balances.data}
                balancesFailed={balances.isError}
                selected={token?.symbol}
                onSelect={setChoice}
              />
            )}
            {payable && <p className="text-sm text-ink-muted">{t.networkFee}</p>}
            {payable && noneAffordable ? (
              <div className="flex flex-col gap-2">
                <p>{t.addCashHint}</p>
                {options.data.addCashDeeplink !== null && (
                  <a
                    href={options.data.addCashDeeplink}
                    className={buttonClasses({ variant: 'primary', className: 'min-h-touch' })}
                  >
                    {t.addCash}
                  </a>
                )}
              </div>
            ) : (
              payable &&
              token && (
                <Button
                  className="min-h-touch"
                  disabled={busy || balances.isPending}
                  onClick={() => {
                    void review(token);
                  }}
                >
                  {busy
                    ? t.preparing
                    : `${t.review} · ${formatTokenAmount(
                        quoteAmountUnits(price, token.decimals),
                        token.decimals,
                      )} ${token.symbol}`}
                </Button>
              )
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
