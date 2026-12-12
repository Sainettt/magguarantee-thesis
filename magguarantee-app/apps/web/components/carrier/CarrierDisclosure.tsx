// The carrier portal's fold-out card (docs/14 §27.8 «Jak liczymy», §27.14 the
// label legend; docs/42 stage 6): a NATIVE `<details>` — the keyboard (Enter /
// Space on the summary), the open state and the screen-reader «expanded /
// collapsed» come from the browser, no handlers of our own, no new primitive
// (§27: no Collapsible / Accordion). Closed by default.
//
// Anatomy (§27.8): `rounded-lg border border-border bg-card`; the `<summary>`
// `flex min-h-11 items-center … px-5 text-sm font-semibold cursor-pointer`
// with a `ChevronDown` 16 px that turns on open (`group-open:rotate-180`,
// only with motion allowed); the body `px-5 pb-5 space-y-4`. No hooks — it
// renders on the server too.

import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export interface CarrierDisclosureProps {
  /** What the summary row says (an icon may lead it). */
  summary: ReactNode;
  children: ReactNode;
  className?: string;
}

export function CarrierDisclosure({ summary, children, className }: CarrierDisclosureProps) {
  return (
    <details className={cn('group rounded-lg border border-border bg-card', className)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-5 text-sm font-semibold text-text hover:bg-input/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">{summary}</span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className="shrink-0 text-text-sub motion-safe:transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="space-y-4 px-5 pb-5">{children}</div>
    </details>
  );
}
