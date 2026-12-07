'use client';

import { buttonClasses } from '@wordplay/ui';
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
      className={buttonClasses({ block: true, className: 'text-lg' })}
    >
      {label}
    </Link>
  );
}
