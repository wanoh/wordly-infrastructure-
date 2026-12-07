import type { ReactNode } from 'react';
import { cx } from '../lib/cx.js';
import { Price } from './price.js';

export interface PlanCardProps {
  /** All text comes from the API and the app's translations; nothing is hardcoded here. */
  name: string;
  priceMinor: number | null;
  /** E.g. "30-day pass, does not auto-renew" (MiniPay PRD §8). */
  periodLabel?: string;
  features: readonly string[];
  /** E.g. "Current plan" or "Best value". */
  badge?: string;
  highlighted?: boolean;
  freeLabel?: string;
  unavailableLabel?: string;
  locale?: string;
  /** Call to action (a Button or Link), rendered at the bottom. */
  action?: ReactNode;
}

/** One plan in a comparison. Presentational only: entitlements come from the server. */
export function PlanCard({
  name,
  priceMinor,
  periodLabel,
  features,
  badge,
  highlighted = false,
  freeLabel,
  unavailableLabel,
  locale,
  action,
}: PlanCardProps) {
  return (
    <section
      aria-label={name}
      className={cx(
        'flex flex-col gap-3 rounded-card bg-surface p-5',
        highlighted ? 'border-2 border-brand shadow-md' : 'border border-line',
      )}
    >
      <header className="flex items-start justify-between gap-2">
        <h3 className="text-lg font-bold">{name}</h3>
        {badge && (
          <span className="rounded-full bg-brand px-2.5 py-0.5 text-xs font-semibold text-on-brand">
            {badge}
          </span>
        )}
      </header>
      <p>
        <Price
          priceMinor={priceMinor}
          className="text-2xl font-extrabold"
          {...(freeLabel !== undefined && { freeLabel })}
          {...(unavailableLabel !== undefined && { unavailableLabel })}
          {...(locale !== undefined && { locale })}
        />
        {periodLabel && <span className="mt-0.5 block text-sm text-ink-muted">{periodLabel}</span>}
      </p>
      <ul className="flex flex-col gap-1.5">
        {features.map((feature) => (
          <li key={feature} className="flex gap-2">
            <svg
              aria-hidden="true"
              viewBox="0 0 12 12"
              className="mt-1 size-3.5 shrink-0 text-tile-correct"
            >
              <path d="M2 6.5 5 9.5 10 3" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
            <span>{feature}</span>
          </li>
        ))}
      </ul>
      {action && <div className="mt-auto pt-1">{action}</div>}
    </section>
  );
}
