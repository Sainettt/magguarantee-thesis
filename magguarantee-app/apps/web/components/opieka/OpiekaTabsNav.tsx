'use client';

// Phase 12 — secondary in-page nav for the opieka surface (docs/14 §12.4).
//
// A route-backed tab strip (Link-based, not the in-page <Tabs> state machine)
// shared by both `/employee/opieka` (Przewoźnicy — the carrier card grid) and
// `/employee/opieka/porozumienia` (the watchdog compliance board). Real routes
// keep the board deep-linkable and back-button friendly; the strip only styles
// the active/inactive pill off the current pathname.
//
// Rendered identically for opiekun and admin — both reach the same routes and
// the API scopes what each sees. No role branching here.
//
// docs/31 (2026-11-04, docs/14 §20.1) — third tab «Kontrola»
// (`/employee/opieka/kontrola`, prefix match like «Porozumienia»), in the
// order Przewoźnicy · Kontrola · Porozumienia. When A1 «Obsadzenie» or A2
// «Ciągniki z GPS» of the UNFILTERED scope is in alarm, its label carries a
// STATIC red dot (`h-1.5 w-1.5 rounded-full bg-danger`) plus an sr-only
// «— alarm» in the link name. The dot never blinks (§20.5). Data: the same
// query — and cache entry — as the landing strip (`useKontrola()`).

import { RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { useActiveNavRefresh } from '@/lib/hooks/useActiveNavRefresh';
import { useKontrola } from '@/lib/hooks/useKontrola';
import { ratioAlarm } from '@/lib/kontrola/metrics';
import { KONTROLA_PATH } from '@/lib/kontrola/url';
import { cn } from '@/lib/utils';

const TABS = [
  { key: 'tabCarriers', href: '/employee/opieka' },
  { key: 'tabKontrola', href: KONTROLA_PATH },
  { key: 'tabAgreements', href: '/employee/opieka/porozumienia' },
] as const;

export function OpiekaTabsNav() {
  const t = useTranslations('guarantee.board');
  const tCommon = useTranslations('common');
  const pathname = usePathname();

  // Повторный клик по активной вкладке = рефреш её данных (docs/14 §14).
  const { isRefreshing, onActiveNavClick } = useActiveNavRefresh();

  // A1 / A2 alarm of the whole scope — the strip's query (shared cache).
  const kontrolaQ = useKontrola();
  const totals = kontrolaQ.data?.totals;
  const kontrolaAlarm = totals
    ? ratioAlarm(totals.obsadzenie) || ratioAlarm(totals.gps)
    : false;

  return (
    <nav
      aria-label={t('tabsAriaLabel')}
      className="mb-6 flex items-center gap-1 border-b border-border"
    >
      {TABS.map((tab) => {
        // Exact match for the carriers root; prefix match for the other two so
        // any nested drill-down keeps the correct tab lit.
        const active =
          tab.href === '/employee/opieka'
            ? pathname === '/employee/opieka'
            : pathname.startsWith(tab.href);
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            title={active ? tCommon('refreshHint') : undefined}
            aria-busy={(active && isRefreshing) || undefined}
            onClick={active ? onActiveNavClick : undefined}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors border-b-2 -mb-px',
              'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40 rounded-sm',
              active
                ? 'border-brand text-brand'
                : 'border-transparent text-text-sub hover:text-text',
            )}
          >
            {active && isRefreshing ? (
              <RefreshCw size={14} className="animate-spin" aria-hidden />
            ) : null}
            {t(tab.key)}
            {tab.key === 'tabKontrola' && kontrolaAlarm ? (
              <>
                <span
                  aria-hidden
                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-danger"
                />
                <span className="sr-only">{` ${t('tabAlarmSr')}`}</span>
              </>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
