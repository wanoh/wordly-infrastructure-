'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { keyFromEvent, type GameKey } from './lib/keys.js';

const noopSubscribe = () => () => undefined;

/**
 * False during server rendering and hydration, true afterwards. Use it for values that only
 * exist in the browser (clock, URL) so the hydrated markup matches the prebuilt HTML.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia('(prefers-reduced-motion: reduce)');
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
}

/** The player's reduced-motion preference (false on the server). */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    () => false,
  );
}

/**
 * Physical keyboard support (MiniPay PRD §5): letters, Enter and Backspace go to `onKey`
 * while `enabled`. Handled keys are `preventDefault`ed so Enter never also "clicks" a
 * focused on-screen key.
 */
export function usePhysicalKeyboard(
  onKey: (key: GameKey) => void,
  options: { enabled?: boolean; alphabet: ReadonlySet<string> },
): void {
  const latest = useRef(onKey);
  useEffect(() => {
    latest.current = onKey;
  });
  const { enabled = true, alphabet } = options;
  useEffect(() => {
    if (!enabled) return;
    const handler = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const key = keyFromEvent(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          repeat: event.repeat,
          target: target && {
            tagName: target.tagName,
            isContentEditable: target.isContentEditable,
          },
        },
        alphabet,
      );
      if (key === null) return;
      event.preventDefault();
      latest.current(key);
    };
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
    };
  }, [enabled, alphabet]);
}
