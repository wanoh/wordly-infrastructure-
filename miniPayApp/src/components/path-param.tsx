'use client';

import { usePathname } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { segmentAt } from '../lib/path-segment';

const noop = () => () => undefined;

/** False while hydrating the prebuilt HTML, true afterwards. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
}

/**
 * Renders a dynamic route parameter read from the real URL (see path-segment.ts). The
 * prebuilt page only knows the `_` placeholder, so the value appears after hydration;
 * rendering it earlier would mismatch the server HTML.
 */
export function PathParam({ index, prefix = '' }: { index: number; prefix?: string }) {
  const pathname = usePathname();
  const hydrated = useHydrated();
  const value = hydrated ? segmentAt(pathname, index) : null;
  if (value === null) return null;
  return (
    <p className="font-mono text-ink-muted" data-testid="path-param">
      {prefix}
      {value}
    </p>
  );
}
