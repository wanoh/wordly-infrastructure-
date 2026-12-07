'use client';

import { useEffect } from 'react';
import { loadAuthRuntime } from './loader';

/**
 * Starts wallet auto-connect after the first paint, when the browser is idle (MiniPay PRD
 * §3, MINI-002/003): the landing paints without any wallet code, then connects by itself.
 * There is never a "Connect wallet" button.
 */
export function AuthBoot() {
  useEffect(() => {
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback === 'function') {
        idle = window.requestIdleCallback(() => void loadAuthRuntime(), { timeout: 2000 });
      } else {
        timer = setTimeout(() => void loadAuthRuntime(), 200);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      clearTimeout(timer);
    };
  }, []);
  return null;
}
