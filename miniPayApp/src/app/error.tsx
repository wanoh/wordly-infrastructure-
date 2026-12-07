'use client';

import { Button } from '@wordplay/ui';
import { useEffect } from 'react';
// Only the `errors` namespace: boundaries are client code on every page.
import errorMessages from '../../messages/en.errors.json';
import { track } from '../analytics/track';

/**
 * Route error boundary: friendly retry, counted by digest only (never the message). Strings
 * come straight from the catalogue (no client i18n runtime; English only in the MVP).
 */
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = errorMessages;
  useEffect(() => {
    const digest = error.digest?.slice(0, 64).replace(/[^A-Za-z0-9_-]/gu, '');
    track({
      name: 'client_error',
      props: { kind: 'render', ...(digest ? { digest } : {}) },
    });
  }, [error]);
  return (
    <main role="alert" className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-16">
      <h1 className="text-2xl font-bold">{t.title}</h1>
      <p className="text-ink-muted">{t.body}</p>
      <Button onClick={reset}>{t.retry}</Button>
    </main>
  );
}
