// Branded button. Variants implemented inline (no `cva`) — Phase 1 only
// needs `default` (brand-red filled) and `ghost`. Phase 2+ can promote this
// to a full shadcn-style component with cva when the variant matrix grows.

import { forwardRef, type ButtonHTMLAttributes } from 'react';

import { cn } from '@/lib/utils';

type Variant = 'default' | 'ghost' | 'outline' | 'destructive';
type Size = 'default' | 'sm' | 'lg';

const VARIANT_CLASSES: Record<Variant, string> = {
  default:
    'bg-brand text-white hover:bg-brand-dark focus-visible:ring-brand/40 disabled:bg-brand/60',
  ghost:
    'bg-transparent text-text hover:bg-input focus-visible:ring-brand/40',
  outline:
    'bg-transparent text-text border border-border hover:bg-input focus-visible:ring-brand/40',
  // Solid danger — the confirmed-clear / destructive-confirm action (§7.7.4).
  destructive:
    'bg-danger text-white hover:bg-danger/90 focus-visible:ring-danger/40 disabled:bg-danger/60',
};

const SIZE_CLASSES: Record<Size, string> = {
  default: 'h-11 px-4 text-[14px]',
  sm: 'h-9 px-3 text-[13px]',
  lg: 'h-12 px-5 text-[15px]',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

/**
 * The classes of a `<Button>` — for a `<Link>` / `<a>` that must look like one
 * (there is no `asChild`, and a `<button>` inside an `<a>` is invalid). The
 * `<Button>` below renders exactly these.
 */
export function buttonClassName({
  variant = 'default',
  size = 'default',
  className,
}: { variant?: Variant; size?: Size; className?: string } = {}): string {
  return cn(
    'inline-flex items-center justify-center gap-2 rounded-[10px] font-bold transition-colors',
    'focus-visible:outline-none focus-visible:ring-[3px]',
    'disabled:cursor-not-allowed disabled:opacity-70',
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    className,
  );
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'default', className, children, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      className={buttonClassName({ variant, size, className })}
      {...props}
    >
      {children}
    </button>
  );
});
