'use client';

import { useEffect } from 'react';
// Only the `errors` namespace: boundaries are client code on every page.
import errorMessages from '../../messages/en.errors.json';
import { track } from '../analytics/track';
import './globals.css';

/** Last-resort boundary (replaces the root layout, so no i18n provider is available). */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const t = errorMessages;
  useEffect(() => {
    track({ name: 'client_error', props: { kind: 'render' } });
  }, [error]);
  return (
    <html lang="en">
      <body>
        <main role="alert" className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-16">
          <h1 className="text-2xl font-bold">{t.title}</h1>
          <p className="text-ink-muted">{t.body}</p>
          {/* A full reload, not reset(): the root layout itself failed. */}
          <a
            href="/"
            className="inline-flex min-h-touch items-center justify-center rounded-control bg-brand px-6 font-semibold text-on-brand"
          >
            {t.retry}
          </a>
        </main>
      </body>
    </html>
  );
}
