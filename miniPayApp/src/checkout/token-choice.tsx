'use client';

import { quoteAmountUnits, type PaymentTokenView } from '@wordplay/schemas';
import { cx, fill } from '@wordplay/ui';
import { canAfford, formatTokenAmount } from './model';

export interface TokenChoiceLabels {
  payWith: string;
  balance: string;
  notEnough: string;
  balancesUnavailable: string;
}

/**
 * Accepted stablecoins for a price, with the player's balances when MiniPay gave them
 * (shop packs and plan passes). Display only: the order's amount from the server is what
 * gets sent, and the server checks the transfer.
 */
export function TokenChoice({
  labels,
  tokens,
  priceMinor,
  balances,
  balancesFailed,
  selected,
  onSelect,
}: {
  labels: TokenChoiceLabels;
  tokens: readonly PaymentTokenView[];
  priceMinor: number;
  balances: Record<string, bigint> | undefined;
  balancesFailed: boolean;
  selected: string | undefined;
  onSelect: (symbol: string) => void;
}) {
  const known = balances !== undefined;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{labels.payWith}</legend>
      {tokens.map((tk) => {
        const units = quoteAmountUnits(priceMinor, tk.decimals);
        const enough = canAfford(tk, balances, priceMinor);
        const held = balances?.[tk.symbol];
        return (
          <label
            key={tk.symbol}
            className={cx(
              'flex min-h-touch cursor-pointer items-center gap-3 rounded-card border px-3 py-2',
              selected === tk.symbol ? 'border-brand' : 'border-line',
              known && !enough && 'opacity-60',
            )}
          >
            <input
              type="radio"
              name="token"
              value={tk.symbol}
              checked={selected === tk.symbol}
              disabled={known && !enough}
              onChange={() => {
                onSelect(tk.symbol);
              }}
              className="size-5"
            />
            <span className="flex flex-1 flex-col">
              <span className="font-medium">
                {formatTokenAmount(units, tk.decimals)} {tk.symbol}
              </span>
              {held !== undefined && (
                <span className="text-sm text-ink-muted">
                  {fill(labels.balance, { amount: formatTokenAmount(held, tk.decimals) })}
                  {!enough && ` · ${labels.notEnough}`}
                </span>
              )}
            </span>
          </label>
        );
      })}
      {balancesFailed && <p className="text-sm text-ink-muted">{labels.balancesUnavailable}</p>}
    </fieldset>
  );
}
