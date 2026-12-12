// The page frame of the carrier portal (docs/14 §27.3, docs/42 stage 4): one
// left edge for the header, the tabs and every page — `max-w-screen-2xl` with
// the gutters of <CarrierTabs> and the `wide` <Header>. Every page under
// `app/(carrier)` renders it ONCE as its outer element and keeps no outer
// `mx-auto max-w-*` of its own (`carrierPageFrame.test.ts`). Narrow content
// sits in a column inside, pressed to the left edge (P1): the reading column
// `<div className="max-w-5xl">` (Wnioski, the claim detail, Porozumienie) or
// the form column `<div className="max-w-3xl">` (Nowy wyjazd).
//
// No hooks, no browser APIs: the server page «Dokumenty» renders it too.

import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export const CARRIER_PAGE_CLASS =
  'mx-auto w-full max-w-screen-2xl px-4 sm:px-6 lg:px-10 xl:px-12 py-6 md:py-8';

export function CarrierPage({
  children,
  className,
}: {
  children: ReactNode;
  /** Extra classes of the frame (e.g. `space-y-6` between its blocks). */
  className?: string;
}) {
  return <div className={cn(CARRIER_PAGE_CLASS, className)}>{children}</div>;
}
