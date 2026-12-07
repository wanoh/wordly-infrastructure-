import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cx } from '../lib/cx.js';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-brand text-on-brand hover:bg-brand-strong',
  secondary: 'border border-line bg-surface text-ink hover:bg-canvas',
  ghost: 'text-brand hover:bg-canvas',
  danger: 'bg-danger text-on-danger hover:opacity-90',
};

/**
 * Classes for anything that should look like a button (e.g. a Next.js `Link`). Height is
 * at least 44 px (MiniPay PRD §1.12).
 */
export function buttonClasses({
  variant = 'primary',
  block = false,
  className,
}: { variant?: ButtonVariant; block?: boolean; className?: string } = {}): string {
  return cx(
    'inline-flex min-h-touch min-w-touch items-center justify-center gap-2 rounded-control px-5',
    'font-semibold transition-colors select-none',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
    'disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress',
    VARIANTS[variant],
    block && 'w-full',
    className,
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  block?: boolean;
  /** Shows a spinner, sets `aria-busy` and blocks presses (e.g. while a request runs). */
  loading?: boolean;
  children: ReactNode;
}

export function Button({
  variant,
  block,
  loading = false,
  disabled,
  className,
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled === true || loading}
      aria-busy={loading || undefined}
      className={buttonClasses({
        variant: variant ?? 'primary',
        block: block ?? false,
        ...(className !== undefined && { className }),
      })}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
        />
      )}
      {children}
    </button>
  );
}
