'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { cx } from '../lib/cx.js';
import {
  defaultDuration,
  toastReducer,
  type ToastItem,
  type ToastTone,
} from '../lib/toast-queue.js';

export interface ToastOptions {
  tone?: ToastTone;
  durationMs?: number;
}

interface ToastApi {
  show: (message: string, options?: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

/** Show short messages (e.g. "Not in word list"). Must be inside a `ToastProvider`. */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast must be used inside <ToastProvider>');
  return api;
}

const TONES: Record<ToastTone, string> = {
  info: 'bg-ink text-surface',
  success: 'bg-tile-correct text-on-tile',
  error: 'bg-danger text-on-danger',
};

function ToastView({
  toast,
  onDismiss,
  dismissLabel,
}: {
  toast: ToastItem;
  onDismiss: () => void;
  dismissLabel: string;
}) {
  const latest = useRef(onDismiss);
  useEffect(() => {
    latest.current = onDismiss;
  });
  useEffect(() => {
    const timer = setTimeout(() => {
      latest.current();
    }, toast.durationMs);
    return () => {
      clearTimeout(timer);
    };
  }, [toast.durationMs]);
  return (
    <div
      className={cx(
        'pointer-events-auto flex min-h-touch items-center gap-2 rounded-control py-1 pr-1 pl-4 shadow-lg motion-safe:animate-toast-in',
        TONES[toast.tone],
      )}
    >
      <p className="flex-1 text-sm font-medium">{toast.message}</p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={dismissLabel}
        className="inline-flex size-touch shrink-0 items-center justify-center rounded-full opacity-80 hover:opacity-100"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4">
          <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" />
        </svg>
      </button>
    </div>
  );
}

/**
 * Renders toasts at the top of the screen in two live regions that always exist (so screen
 * readers announce new messages): `status` for info/success, `alert` for errors.
 */
export function ToastProvider({
  children,
  dismissLabel = 'Dismiss',
}: {
  children: ReactNode;
  dismissLabel?: string;
}) {
  const [toasts, dispatch] = useReducer(toastReducer, []);
  const nextId = useRef(1);
  const dismiss = useCallback((id: number) => {
    dispatch({ type: 'dismiss', id });
  }, []);
  const show = useCallback((message: string, options: ToastOptions = {}) => {
    const tone = options.tone ?? 'info';
    const id = nextId.current++;
    dispatch({
      type: 'show',
      toast: { id, message, tone, durationMs: options.durationMs ?? defaultDuration(tone) },
    });
    return id;
  }, []);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  const region = (errors: boolean) =>
    toasts
      .filter((t) => (t.tone === 'error') === errors)
      .map((t) => (
        <ToastView
          key={t.id}
          toast={t}
          dismissLabel={dismissLabel}
          onDismiss={() => {
            dismiss(t.id);
          }}
        />
      ));
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-50 mx-auto flex max-w-md flex-col gap-2 p-3">
        <div role="alert" className="flex flex-col gap-2">
          {region(true)}
        </div>
        <div role="status" className="flex flex-col gap-2">
          {region(false)}
        </div>
      </div>
    </ToastContext.Provider>
  );
}
