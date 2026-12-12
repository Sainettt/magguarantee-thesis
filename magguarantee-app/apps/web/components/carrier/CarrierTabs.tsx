'use client';

// The carrier portal's section strip (docs/14 §27.2, docs/42 stage 4) — from
// `md` up; below `md` the sections live in <CarrierBottomNav> (§27.4), so this
// `<nav>` is `hidden md:block` and only one of the two is ever in the
// accessibility tree. Sections, their order, conditions and the active rule
// come from `carrierTabsConfig.ts` via `useCarrierTabs` (shared with the phone
// bar): Start* · Wyjazdy · Wnioski · Flota · Porozumienie · Przebieg · Moja
// firma* · Dokumenty* (*by condition). «Wnioski» stays active on
// `/carrier/claims/new` (plain prefix — the «Nowy» tab is gone).
//
// Each section: a lucide icon (`h-4 w-4`, `aria-hidden`) before the label. A
// click on the ACTIVE section refreshes its data (§14); meanwhile its icon is a
// spinning `RefreshCw` of the same size. «Porozumienie» keeps its owed-vehicles
// count (§12.3.1), announced in the link's accessible name.

import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useActiveNavRefresh } from '@/lib/hooks/useActiveNavRefresh';
import { useCarrierTabs } from '@/lib/hooks/useCarrierTabs';
import { cn } from '@/lib/utils';

import { isCarrierTabActive } from './carrierTabsConfig';
import { NavCountBadge } from './NavCountBadge';

export function CarrierTabs() {
  const t = useTranslations('carrier.tabs');
  const tCommon = useTranslations('common');

  // Повторный клик по активной вкладке = рефреш её данных (docs/14 §14).
  const { isRefreshing, onActiveNavClick } = useActiveNavRefresh();
  const { pathname, tabs, badges, labelOf, badgeAriaOf } = useCarrierTabs();

  return (
    <nav
      aria-label={t('ariaLabel')}
      // App-chrome layer (`z-20`) — same family as the global <Header>, which
      // sits at `top-0 z-30` while this nav sits at `top-16`, so they never
      // vertically overlap. `z-10` would tie with the in-page DataTable's
      // sticky `<thead>`; later in DOM order, the scrolling table would paint
      // OVER the nav. `z-20` keeps app-chrome strictly above page content.
      // Below `md` the phone bottom bar takes over (§27.4).
      className="hidden md:block sticky top-16 z-20 bg-card/90 backdrop-blur border-b border-border"
    >
      {/* `overflow-y-hidden` pins the cross-axis: `overflow-x-auto` alone makes
          the browser compute `overflow-y: auto`, and the active tab's
          `border-b-2 -mb-px` spills 1px past the content box — enough to summon
          a stray vertical scrollbar on the nav. Horizontal tab-scroll on narrow
          viewports is preserved. */}
      <div className="mx-auto max-w-screen-2xl px-4 sm:px-6 lg:px-10 xl:px-12 flex items-center gap-1 overflow-x-auto overflow-y-hidden">
        {tabs.map((tab) => {
          const active = isCarrierTabActive(tab, pathname);
          const badge = badges[tab.key];
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? 'page' : undefined}
              // With a count, the accessible name says it in words — never
              // colour or a bare number alone.
              aria-label={badgeAriaOf(tab)}
              title={active ? tCommon('refreshHint') : undefined}
              aria-busy={(active && isRefreshing) || undefined}
              onClick={active ? onActiveNavClick : undefined}
              className={cn(
                'inline-flex items-center gap-2 px-4 py-3 text-sm font-semibold whitespace-nowrap',
                'border-b-2 -mb-px transition-colors',
                'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40 rounded-sm',
                active
                  ? 'text-brand border-brand'
                  : 'text-text-sub border-transparent hover:text-text',
              )}
            >
              {active && isRefreshing ? (
                <RefreshCw className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
              ) : (
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
              )}
              {labelOf(tab)}
              {badge ? <NavCountBadge badge={badge} className="ml-1" /> : null}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
