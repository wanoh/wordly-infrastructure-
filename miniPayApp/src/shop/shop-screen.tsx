'use client';

import { ApiError, NetworkError, newIdempotencyKey } from '@wordplay/api-client';
import {
  quoteAmountUnits,
  type CosmeticItemView,
  type GemProductView,
  type PaymentOptionsResponse,
  type PaymentTokenView,
} from '@wordplay/schemas';
import {
  Button,
  buttonClasses,
  cx,
  fill,
  formatPriceMinor,
  Sheet,
  ToastProvider,
  useToast,
} from '@wordplay/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type messages from '../../messages/en.json';
import { api } from '../api/client';
import { useAuthState } from '../auth/store';
import { canAfford, formatTokenAmount, pickToken } from '../checkout/model';
import { attemptKey, linkAttempt, requestAutopay } from '../checkout/storage';
import { flushPendingSubmits } from '../checkout/submit';
import { queryClient } from '../data/query';
import {
  refreshAfterPurchase,
  shopKeys,
  useGemBalance,
  useGemProducts,
  usePaymentOptions,
  useShopCosmetics,
  useWalletBalances,
} from '../data/shop';

export type ShopLabels = (typeof messages)['shop'];
type Problem = keyof ShopLabels['problems'];
type Tab = 'gems' | 'cosmetics';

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

/** `/shop` (MiniPay PRD §4, §7): gem packs paid in stablecoins, cosmetics paid in gems. */
export function ShopScreen({ labels }: { labels: ShopLabels }) {
  return (
    <ToastProvider>
      <Shop labels={labels} />
    </ToastProvider>
  );
}

function Shop({ labels }: { labels: ShopLabels }) {
  const balance = useGemBalance();
  const [tab, setTab] = useState<Tab>(() =>
    typeof window !== 'undefined' && window.location.hash === '#cosmetics' ? 'cosmetics' : 'gems',
  );

  // Hashes MiniPay returned that never reached the server (app closed mid-checkout).
  useEffect(() => {
    void flushPendingSubmits(api());
  }, []);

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
        <p className="text-sm font-medium" data-testid="gem-balance" aria-live="polite">
          {balance.data ? fill(labels.gemsBalance, { count: balance.data.total }) : ' '}
        </p>
      </header>

      <div role="tablist" aria-label={labels.title} className="grid grid-cols-2 gap-2">
        {(['gems', 'cosmetics'] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            onClick={() => {
              setTab(id);
            }}
            className={buttonClasses({
              variant: tab === id ? 'primary' : 'secondary',
              className: 'min-h-touch',
            })}
          >
            {labels.tabs[id]}
          </button>
        ))}
      </div>

      <section role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'gems' ? (
          <GemPacks labels={labels} />
        ) : (
          <Cosmetics
            labels={labels}
            onNeedGems={() => {
              setTab('gems');
            }}
          />
        )}
      </section>
    </div>
  );
}

function LoadError({ labels, onRetry }: { labels: ShopLabels; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      <p>{labels.loadError}</p>
      <Button variant="secondary" onClick={onRetry}>
        {labels.retry}
      </Button>
    </div>
  );
}

function GemPacks({ labels }: { labels: ShopLabels }) {
  const products = useGemProducts();
  const [selected, setSelected] = useState<GemProductView | null>(null);

  if (products.isPending) {
    return (
      <p role="status" className="text-ink-muted">
        {labels.loading}
      </p>
    );
  }
  if (products.isError) {
    return (
      <LoadError
        labels={labels}
        onRetry={() => {
          void products.refetch();
        }}
      />
    );
  }
  const list = products.data.products;
  if (list.length === 0) return <p className="text-ink-muted">{labels.noPacks}</p>;

  return (
    <>
      <ul className="flex flex-col gap-2">
        {list.map((p) => {
          const price = formatPriceMinor(p.priceMinor);
          return (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => {
                  setSelected(p);
                }}
                aria-label={fill(labels.pack.buy, { gems: p.gems, price })}
                className="flex min-h-touch w-full items-center justify-between gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
              >
                <span className="flex flex-col">
                  <span className="font-semibold">{fill(labels.pack.gems, { gems: p.gems })}</span>
                  {p.bonusGems !== '0' && (
                    <span className="text-sm text-ink-muted">
                      {fill(labels.pack.bonus, { bonus: p.bonusGems })}
                    </span>
                  )}
                </span>
                <data value={String(p.priceMinor)} className="font-semibold">
                  {price}
                </data>
              </button>
            </li>
          );
        })}
      </ul>
      {selected && (
        <PaySheet
          key={selected.id}
          labels={labels}
          product={selected}
          onClose={() => {
            setSelected(null);
          }}
        />
      )}
    </>
  );
}

/** Token choice for one pack, then the order; the checkout page sends the transfer. */
function PaySheet({
  labels,
  product,
  onClose,
}: {
  labels: ShopLabels;
  product: GemProductView;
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

  const preselected = pickToken(tokens, balances.data, product.priceMinor);
  const token =
    tokens.find((x) => x.symbol === choice) ??
    preselected ??
    (balances.isError ? tokens[0] : undefined);
  const payable = options.data !== undefined && isPayable(options.data);
  const noneAffordable = balances.isSuccess && preselected === null;

  async function pay(selectedToken: PaymentTokenView) {
    setBusy(true);
    const storage = session();
    const key =
      storage === null
        ? newIdempotencyKey()
        : attemptKey(storage, product.id, selectedToken.symbol, newIdempotencyKey);
    try {
      const order = await api().createPurchase({
        body: { kind: 'gem_pack', productId: product.id, tokenSymbol: selectedToken.symbol },
        idempotencyKey: key,
      });
      queryClient.setQueryData(shopKeys.order(order.orderId), order);
      if (storage) {
        linkAttempt(storage, order.orderId, product.id, selectedToken.symbol);
        requestAutopay(storage, order.orderId);
      }
      router.push(`/checkout/${order.orderId}`);
    } catch (err) {
      setBusy(false);
      toast.show(labels.problems[problemOf(err)], { tone: 'error' });
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={fill(t.title, { gems: product.gems })}
      closeLabel={t.close}
    >
      <div className="flex flex-col gap-4">
        <p className="flex items-center justify-between">
          <span className="text-ink-muted">{t.price}</span>
          <data value={String(product.priceMinor)} className="font-semibold">
            {formatPriceMinor(product.priceMinor)}
          </data>
        </p>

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
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t.payWith}</legend>
            {tokens.map((tk) => {
              const units = quoteAmountUnits(product.priceMinor, tk.decimals);
              const enough = canAfford(tk, balances.data, product.priceMinor);
              const held = balances.data?.[tk.symbol];
              return (
                <label
                  key={tk.symbol}
                  className={cx(
                    'flex min-h-touch cursor-pointer items-center gap-3 rounded-card border px-3 py-2',
                    token?.symbol === tk.symbol ? 'border-brand' : 'border-line',
                    balances.isSuccess && !enough && 'opacity-60',
                  )}
                >
                  <input
                    type="radio"
                    name="token"
                    value={tk.symbol}
                    checked={token?.symbol === tk.symbol}
                    disabled={balances.isSuccess && !enough}
                    onChange={() => {
                      setChoice(tk.symbol);
                    }}
                    className="size-5"
                  />
                  <span className="flex flex-1 flex-col">
                    <span className="font-medium">
                      {formatTokenAmount(units, tk.decimals)} {tk.symbol}
                    </span>
                    {held !== undefined && (
                      <span className="text-sm text-ink-muted">
                        {fill(t.balance, { amount: formatTokenAmount(held, tk.decimals) })}
                        {!enough && ` · ${t.notEnough}`}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
            {balances.isError && <p className="text-sm text-ink-muted">{t.balancesUnavailable}</p>}
          </fieldset>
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
                void pay(token);
              }}
            >
              {busy
                ? t.preparing
                : fill(t.pay, {
                    amount: formatTokenAmount(
                      quoteAmountUnits(product.priceMinor, token.decimals),
                      token.decimals,
                    ),
                    symbol: token.symbol,
                  })}
            </Button>
          )
        )}
      </div>
    </Sheet>
  );
}

function isPayable(options: PaymentOptionsResponse): boolean {
  return options.treasury !== null && options.tokens.length > 0;
}

function Cosmetics({ labels, onNeedGems }: { labels: ShopLabels; onNeedGems: () => void }) {
  const t = labels.cosmetics;
  const toast = useToast();
  const items = useShopCosmetics();
  const [busy, setBusy] = useState<string | null>(null);
  // One Idempotency-Key per item until its buy is answered (a double tap buys once).
  const keys = useRef(new Map<string, string>());

  if (items.isPending) {
    return (
      <p role="status" className="text-ink-muted">
        {labels.loading}
      </p>
    );
  }
  if (items.isError) {
    return (
      <LoadError
        labels={labels}
        onRetry={() => {
          void items.refetch();
        }}
      />
    );
  }
  if (items.data.items.length === 0) return <p className="text-ink-muted">{t.empty}</p>;

  async function buy(item: CosmeticItemView) {
    const key = keys.current.get(item.id) ?? newIdempotencyKey();
    keys.current.set(item.id, key);
    setBusy(item.id);
    try {
      const result = await api().buyCosmetic({ params: { itemId: item.id }, idempotencyKey: key });
      keys.current.delete(item.id);
      queryClient.setQueryData(shopKeys.balance, result.balance);
      refreshAfterPurchase();
      toast.show(fill(t.bought, { name: item.name }), { tone: 'success' });
    } catch (err) {
      if (err instanceof ApiError) keys.current.delete(item.id);
      if (err instanceof ApiError && err.code === 'INSUFFICIENT_GEMS') {
        toast.show(t.insufficient, { tone: 'error' });
        onNeedGems();
      } else {
        toast.show(labels.problems[problemOf(err)], { tone: 'error' });
      }
    } finally {
      setBusy(null);
    }
  }

  async function equip(item: CosmeticItemView, on: boolean) {
    setBusy(item.id);
    try {
      const inventory = await api().equip({
        body: { slot: item.category, itemId: on ? item.id : null },
      });
      queryClient.setQueryData(shopKeys.inventory, inventory);
      void queryClient.invalidateQueries({ queryKey: shopKeys.cosmetics });
    } catch (err) {
      toast.show(labels.problems[problemOf(err)], { tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <ul className="flex flex-col gap-2">
      {items.data.items.map((item) => (
        <li
          key={item.id}
          className="flex min-h-touch items-center gap-3 rounded-card border border-line bg-surface px-4 py-3"
        >
          <span className="flex flex-1 flex-col">
            <span className="font-semibold">{item.name}</span>
            <span className="text-sm text-ink-muted">{t.category[item.category]}</span>
          </span>
          <CosmeticAction
            item={item}
            labels={labels}
            busy={busy === item.id}
            onBuy={() => void buy(item)}
            onEquip={(on) => void equip(item, on)}
          />
        </li>
      ))}
    </ul>
  );
}

function CosmeticAction({
  item,
  labels,
  busy,
  onBuy,
  onEquip,
}: {
  item: CosmeticItemView;
  labels: ShopLabels;
  busy: boolean;
  onBuy: () => void;
  onEquip: (on: boolean) => void;
}) {
  const t = labels.cosmetics;
  if (item.owned) {
    if (!item.usable) return <span className="text-sm text-ink-muted">{t.needsPlan}</span>;
    return (
      <Button
        variant={item.equipped ? 'secondary' : 'primary'}
        className="min-h-touch"
        disabled={busy}
        aria-pressed={item.equipped}
        onClick={() => {
          onEquip(!item.equipped);
        }}
      >
        {item.equipped ? t.equipped : t.equip}
      </Button>
    );
  }
  if (item.purchasable && item.priceGems !== null) {
    return (
      <Button className="min-h-touch" disabled={busy} onClick={onBuy}>
        {item.priceGems === '0' ? t.free : fill(t.buy, { gems: item.priceGems })}
      </Button>
    );
  }
  return (
    <span className="text-sm text-ink-muted">
      {item.priceGems === null ? t.notForSale : t.needsPlan}
    </span>
  );
}
