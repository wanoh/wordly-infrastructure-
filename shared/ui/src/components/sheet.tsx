'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cx } from '../lib/cx.js';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Accessible name of the close button. */
  closeLabel?: string;
  children: ReactNode;
  className?: string;
}

/**
 * Bottom sheet on the native `<dialog>` (modal: focus is trapped, the page is inert, Escape
 * closes). Tapping the backdrop closes it too. Controlled: the parent owns `open`.
 */
export function Sheet({
  open,
  onClose,
  title,
  closeLabel = 'Close',
  children,
  className,
}: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={cx(
        'm-0 mt-auto max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-card bg-surface p-0 text-ink',
        'backdrop:bg-black/40 open:motion-safe:animate-sheet-in',
        className,
      )}
    >
      <div className="mx-auto max-w-md px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between gap-2">
          <h2 id={titleId} className="text-lg font-bold">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="-mr-2 inline-flex size-touch items-center justify-center rounded-full text-ink-muted hover:bg-canvas focus-visible:outline-2 focus-visible:outline-brand"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5">
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
        </div>
        <div className="mt-2">{children}</div>
      </div>
    </dialog>
  );
}
