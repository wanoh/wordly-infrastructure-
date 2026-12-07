'use client';

import Link from 'next/link';
import { track } from '../analytics/track';

/** Primary call to action. Wallet connection starts on its own after first paint (M3-3). */
export function PlayCta({ label }: { label: string }) {
  return (
    <Link
      href="/home"
      onClick={() => {
        track({ name: 'play_cta_tapped', props: {} });
      }}
      className="inline-flex min-h-touch w-full items-center justify-center rounded-control bg-brand px-6 text-lg font-semibold text-on-brand hover:bg-brand-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
    >
      {label}
    </Link>
  );
}
