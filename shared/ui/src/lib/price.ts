/**
 * Formats a display price given in minor units (USD cents, Shared PRD §3). Display only:
 * what a player pays is decided by the backend's order, never by this number.
 */
export function formatPriceMinor(
  priceMinor: number,
  options: { locale?: string; currency?: string } = {},
): string {
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) {
    throw new RangeError('priceMinor must be a non-negative integer');
  }
  return new Intl.NumberFormat(options.locale ?? 'en', {
    style: 'currency',
    currency: options.currency ?? 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(priceMinor / 100);
}
