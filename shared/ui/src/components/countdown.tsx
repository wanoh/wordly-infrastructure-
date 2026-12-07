'use client';

import { useEffect, useRef, useState } from 'react';
import { useHydrated } from '../hooks.js';
import { formatCountdown, isoDuration, remainingMs } from '../lib/time.js';

export interface CountdownProps {
  /** Server-provided instant (e.g. `nextResetAt`, `deadlineAt`), ISO 8601. */
  target: string;
  /** Server clock minus client clock, from a response's `serverTime` (MiniPay PRD §6). */
  serverOffsetMs?: number;
  /** Called once when it reaches zero. */
  onElapsed?: () => void;
  /** Accessible name, e.g. "Next puzzle in". */
  label: string;
  className?: string;
}

/**
 * Ticking countdown. Shows a placeholder until hydrated (the prebuilt HTML has no clock),
 * then updates on each second boundary. `role="timer"` is not announced on every tick.
 */
export function Countdown({
  target,
  serverOffsetMs = 0,
  onElapsed,
  label,
  className,
}: CountdownProps) {
  const hydrated = useHydrated();
  const targetMs = Date.parse(target);
  const [now, setNow] = useState(() => Date.now());
  const elapsed = useRef(false);
  const onElapsedRef = useRef(onElapsed);
  useEffect(() => {
    onElapsedRef.current = onElapsed;
  });

  useEffect(() => {
    elapsed.current = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      const left = remainingMs(targetMs, current, serverOffsetMs);
      if (left === 0) {
        if (!elapsed.current) {
          elapsed.current = true;
          onElapsedRef.current?.();
        }
        return;
      }
      timer = setTimeout(tick, (left % 1000) + 5);
    };
    tick();
    return () => {
      clearTimeout(timer);
    };
  }, [targetMs, serverOffsetMs]);

  const left = remainingMs(targetMs, now, serverOffsetMs);
  return (
    <time
      role="timer"
      aria-label={label}
      dateTime={hydrated ? isoDuration(left) : undefined}
      className={className ?? 'font-mono tabular-nums'}
    >
      {hydrated && !Number.isNaN(targetMs) ? formatCountdown(left) : '–:––'}
    </time>
  );
}
