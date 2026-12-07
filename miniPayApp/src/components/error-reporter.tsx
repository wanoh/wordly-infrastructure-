'use client';

import { useEffect } from 'react';
import { track } from '../analytics/track';

/** Counts uncaught errors and rejections. Only the kind is recorded, never the message. */
export function ErrorReporter() {
  useEffect(() => {
    const report = () => {
      track({ name: 'client_error', props: { kind: 'unhandled' } });
    };
    window.addEventListener('error', report);
    window.addEventListener('unhandledrejection', report);
    return () => {
      window.removeEventListener('error', report);
      window.removeEventListener('unhandledrejection', report);
    };
  }, []);
  return null;
}
