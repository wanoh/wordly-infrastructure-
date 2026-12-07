'use client';

import type { AnalyticsEvent } from '@wordplay/schemas';
import { useEffect } from 'react';
import { track } from '../analytics/track';

/** Records one analytics event after the page mounts. */
export function TrackView({ event }: { event: AnalyticsEvent }) {
  useEffect(() => {
    track(event);
  }, [event]);
  return null;
}
