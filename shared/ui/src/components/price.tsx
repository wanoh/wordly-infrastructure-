import { formatPriceMinor } from '../lib/price.js';

export interface PriceProps {
  /** USD cents for display (Shared PRD §3); null = not for sale yet. */
  priceMinor: number | null;
  locale?: string;
  currency?: string;
  /** Shown for 0 (e.g. "Free"). */
  freeLabel?: string;
  /** Shown for null (e.g. "Coming soon"). */
  unavailableLabel?: string;
  className?: string;
}

/** Display price. The amount actually charged always comes from the backend's order. */
export function Price({
  priceMinor,
  locale,
  currency,
  freeLabel = 'Free',
  unavailableLabel = '—',
  className,
}: PriceProps) {
  if (priceMinor === null) return <span className={className}>{unavailableLabel}</span>;
  if (priceMinor === 0) return <span className={className}>{freeLabel}</span>;
  return (
    <data value={String(priceMinor)} className={className}>
      {formatPriceMinor(priceMinor, {
        ...(locale !== undefined && { locale }),
        ...(currency !== undefined && { currency }),
      })}
    </data>
  );
}
