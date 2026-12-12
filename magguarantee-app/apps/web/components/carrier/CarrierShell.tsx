'use client';

// Phase 3 — carrier-specific shell. Like <RoleShell> but with the carrier's
// own navigation. Session handling (skeleton / redirect on confirmed 401 /
// error + retry on API failure) is <SessionGate>.
//
// docs/14 §27.3 / §27.4 (docs/42 stage 4):
//   - the header is `wide` — `max-w-screen-2xl`, on the left edge of the tabs
//     and of every page (<CarrierPage>); internal shells keep `max-w-7xl`;
//   - sections: the top strip <CarrierTabs> from `md`, the bottom bar
//     <CarrierBottomNav> below `md` (after `<main>` — the reading order is the
//     screen order);
//   - `<main>` is padded by the bar's height (+ the safe area) below `md`, so
//     the last control of any page («Pokaż więcej», form buttons) stays above
//     the bar. The padding lives here only, never on pages.

import { Header } from '@/components/layout/Header';
import { SessionGate } from '@/components/layout/SessionGate';
import { CarrierBottomNav } from '@/components/carrier/CarrierBottomNav';
import { CarrierTabs } from '@/components/carrier/CarrierTabs';

export function CarrierShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col">
      <Header width="wide" />
      <CarrierTabs />
      <main className="flex-1 pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">
        <SessionGate>{children}</SessionGate>
      </main>
      <CarrierBottomNav />
    </div>
  );
}
