// The phone card of a carrier list (docs/14 §27.6 anatomy, also «Flota»
// §27.10): `relative rounded-lg border border-border bg-card p-4`. The card
// opens like the table row does — through ONE button (the title) whose
// `after:absolute after:inset-0` stretches its hit area over the whole card;
// its `aria-label` is the row's (`rowAriaLabel`). Controls of their own (a
// claim link, «Złóż wniosek», «Anuluj», a `tel:` link) sit above that area
// with `relative z-10` and are at least 44 px tall (`min-h-11`). No
// interactive element is nested in another.
//
// No hooks: layout only, the caller renders the content.

import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/** The card — an `<li>` of the caller's `<ul role="list">`. */
export function ListCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <li className={cn('relative rounded-lg border border-border bg-card p-4', className)}>
      {children}
    </li>
  );
}

/** The title that opens the card; its hit area covers the whole card. */
export function ListCardOpenButton({
  onClick,
  ariaLabel,
  children,
  className,
}: {
  onClick: () => void;
  ariaLabel: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className={cn(
        'min-w-0 text-left text-text',
        'after:absolute after:inset-0 after:rounded-lg',
        'focus-visible:outline-none focus-visible:after:ring-[3px] focus-visible:after:ring-brand/40',
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * A row of the card with controls of its own — above the stretched title.
 * `divided` draws the §27.6 hairline above it (the action row).
 */
export function ListCardActions({
  children,
  divided = false,
  className,
}: {
  children: ReactNode;
  divided?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'relative z-10 flex flex-wrap items-center gap-2',
        divided && 'mt-3 border-t border-border pt-3',
        className,
      )}
    >
      {children}
    </div>
  );
}
